import { expect, test } from '@playwright/test';
import fc from 'fast-check';
import type { Page } from 'playwright';
import { inspectOptionsSchema, type Intervention, type RawCapture } from '@anwc/protocol';
import { capturePage } from '../../packages/cli/src/page-session.js';
import type { InterventionSession } from '../../packages/cli/src/intervene.js';
import {
  closeInterventionSession,
  openInterventionSession,
  runTrial,
  TrialRunner,
  observationsEqual
} from '../../packages/cli/src/intervene.js';
import { mountIsolated } from '../conformance/runner.js';
import { corpus } from '../property/config.js';
import { labOrigin, shopOrigin } from './ports.js';

test.describe.configure({ mode: 'serial' });

const labCases = ['stacking-trap', 'band-clip', 'near-miss', 'capacity', 'sticky', 'text-scale', 'blame'] as const;
const shopCases = ['clean', 'horizontal-overflow', 'line-budget', 'ancestor-clip'] as const;

const DECLARATION_PROPS = ['padding', 'margin', 'width', 'max-width', 'min-width', 'overflow', 'gap', 'white-space'] as const;

function labUrl(caseId: (typeof labCases)[number]): string {
  const base = `${labOrigin()}/?case=${caseId}&variant=healthy`;
  return caseId === 'capacity' ? `${base}&len=28&items=6` : base;
}

function shopUrl(caseId: (typeof shopCases)[number]): string {
  if (caseId === 'clean') return `${shopOrigin()}/?case=clean`;
  return `${shopOrigin()}/?scenario=${caseId}&variant=healthy`;
}

const pagePick = fc.oneof(
  ...labCases.map((caseId) => fc.constant({ kind: 'lab' as const, caseId })),
  ...shopCases.map((caseId) => fc.constant({ kind: 'shop' as const, caseId }))
);

const kindPick = fc.constantFrom<Intervention['kind']>(
  'style-set',
  'class-off',
  'clone-instances',
  'declaration-off'
);

const trialPick = fc.record({
  page: pagePick,
  kind: kindPick,
  extra: fc.integer({ min: 8, max: 240 }),
  textSeed: fc.string({ minLength: 4, maxLength: 40 }),
  cloneCount: fc.integer({ min: 1, max: 2 }),
  propIndex: fc.integer({ min: 0, max: DECLARATION_PROPS.length - 1 })
});

async function capture(page: Page, url: string): Promise<RawCapture> {
  await page.goto(url);
  return await capturePage(page, inspectOptionsSchema.parse({ url }), []);
}

async function cdpBackendNodeId(session: InterventionSession, nodeId: string): Promise<number | null> {
  const evaluated = await session.cdp.send('Runtime.evaluate', {
    expression: `(() => window.__ANWC__?.explain?.elementForNodeId(${JSON.stringify(nodeId)}))()`
  }) as { result: { objectId?: string } };
  const objectId = evaluated.result.objectId;
  if (!objectId) return null;
  const requested = await session.cdp.send('DOM.requestNode', { objectId }) as { nodeId: number };
  await session.cdp.send('Runtime.releaseObject', { objectId }).catch(() => undefined);
  return requested.nodeId || null;
}

type CdpProperty = { name: string; disabled?: boolean; parsedOk?: boolean; implicit?: boolean; range?: unknown };
type CdpRule = { selectorList: { text: string }; style: { styleSheetId?: string; cssProperties?: CdpProperty[] }; styleSheetId?: string };

async function declarationOffForNode(
  session: InterventionSession,
  nodeId: string,
  property: string
): Promise<Extract<Intervention, { kind: 'declaration-off' }> | null> {
  const backend = await cdpBackendNodeId(session, nodeId);
  if (!backend) return null;
  const matched = await session.cdp.send('CSS.getMatchedStylesForNode', { nodeId: backend }) as {
    matchedCSSRules?: Array<{ rule: CdpRule }>;
  };
  for (const { rule } of matched.matchedCSSRules ?? []) {
    const hits = (rule.style.cssProperties ?? []).filter(
      (entry) => entry.name === property && !entry.disabled && entry.parsedOk !== false && !entry.implicit && entry.range
    );
    if (hits.length === 0) continue;
    const sheetId = rule.style.styleSheetId ?? rule.styleSheetId;
    return {
      kind: 'declaration-off',
      nodeId,
      property,
      selector: rule.selectorList.text,
      styleSheetId: sheetId ?? null
    };
  }
  return null;
}

async function listClassOff(page: Page): Promise<Array<{ siteId: string; className: string }>> {
  return await page.evaluate(() => {
    const out: Array<{ siteId: string; className: string }> = [];
    for (const element of document.querySelectorAll('[data-anwc-site]')) {
      const siteId = element.getAttribute('data-anwc-site');
      if (!siteId) continue;
      for (const className of element.classList) out.push({ siteId, className });
    }
    return out;
  });
}

async function listCloneSites(page: Page): Promise<string[]> {
  return await page.evaluate(() => {
    const counts = new Map<string, number>();
    for (const element of document.querySelectorAll('[data-anwc-site]')) {
      const siteId = element.getAttribute('data-anwc-site');
      if (siteId) counts.set(siteId, (counts.get(siteId) ?? 0) + 1);
    }
    return [...counts.keys()];
  });
}

function keyedNodes(capture: RawCapture) {
  return capture.nodes.filter((node) => node.semanticKey && node.box);
}

async function buildIntervention(
  page: Page,
  session: InterventionSession,
  capture: RawCapture,
  pick: typeof trialPick extends fc.Arbitrary<infer T> ? T : never
): Promise<{ intervention: Intervention; nodeIds: string[] } | null> {
  const nodes = keyedNodes(capture);
  if (nodes.length === 0) return null;
  const target = nodes[pick.extra % nodes.length]!;
  const nodeIds = [target.nodeId];

  switch (pick.kind) {
    case 'style-set':
      return {
        nodeIds,
        intervention: {
          kind: 'style-set',
          nodeId: target.nodeId,
          declarations: { width: `${pick.extra}px`, 'min-width': `${Math.max(8, pick.extra - 20)}px` }
        }
      };
    case 'class-off': {
      const classes = await listClassOff(page);
      if (classes.length === 0) return null;
      const entry = classes[pick.extra % classes.length]!;
      return { nodeIds, intervention: { kind: 'class-off', siteId: entry.siteId, className: entry.className } };
    }
    case 'clone-instances': {
      const sites = await listCloneSites(page);
      if (sites.length === 0) return null;
      const siteId = sites[pick.extra % sites.length]!;
      return { nodeIds, intervention: { kind: 'clone-instances', siteId, count: pick.cloneCount } };
    }
    case 'declaration-off': {
      const property = DECLARATION_PROPS[pick.propIndex]!;
      const intervention = await declarationOffForNode(session, target.nodeId, property);
      if (!intervention) return null;
      return { nodeIds, intervention };
    }
    default:
      return null;
  }
}

function urlForPick(pick: { kind: 'lab' | 'shop'; caseId: string }): string {
  return pick.kind === 'lab'
    ? labUrl(pick.caseId as (typeof labCases)[number])
    : shopUrl(pick.caseId as (typeof shopCases)[number]);
}

test('random interventions on lab and shop restore measurements and findings', async ({ page }) => {
  test.setTimeout(180_000);
  const picks = corpus(trialPick, 32);
  let exercised = 0;
  for (const pick of picks) {
    const url = urlForPick(pick.page);
    const baseline = await capture(page, url);
    const session = await openInterventionSession(page);
    try {
      const built = await buildIntervention(page, session, baseline, pick);
      if (!built) continue;
      const trial = await runTrial({
        page,
        baseline,
        nodeIds: built.nodeIds,
        intervention: built.intervention,
        session
      });
      if (trial.status === 'apply-failed') continue;
      expect(trial.restoreVerified, JSON.stringify({ pick, built, status: trial.status })).toBe(true);
      expect(observationsEqual(trial.before, trial.restored!)).toBe(true);
      exercised += 1;
    } finally {
      await closeInterventionSession(session);
    }
  }
  expect(exercised).toBeGreaterThanOrEqual(18);
});

test('text-set trials restore on isolated markup', async ({ page }) => {
  const cases = corpus(fc.record({ suffix: fc.integer({ min: 1, max: 99 }) }), 6);
  for (const entry of cases) {
    await mountIsolated(page, {
      html: `<style>body{margin:0}</style><p data-anwc-key="copy" data-anwc-site="s_copy">Team plan ${entry.suffix}</p>`
    });
    await page.evaluate(async () => { await import('/src/test-runtime.ts'); });
    const baseline = await page.evaluate(() => window.__ANWC_TEST__!.capture());
    const target = baseline.nodes.find((node) => node.semanticKey === 'copy')!;
    const session = await openInterventionSession(page);
    try {
      const trial = await runTrial({
        page,
        baseline,
        nodeIds: [target.nodeId],
        intervention: { kind: 'text-set', nodeId: target.nodeId, text: `Probe ${entry.suffix}` },
        session
      });
      expect(trial.restoreVerified).toBe(true);
    } finally {
      await closeInterventionSession(session);
    }
  }
});

test('TrialRunner chains consecutive restoring trials on the same page', async ({ page }) => {
  const url = labUrl('band-clip');
  const baseline = await capture(page, url);
  const target = keyedNodes(baseline)[0]!;
  const session = await openInterventionSession(page);
  try {
    const runner = new TrialRunner(page, baseline, session);
    const trials = await Promise.all([
      runner.run([target.nodeId], { kind: 'style-set', nodeId: target.nodeId, declarations: { width: '180px' } }),
      runner.run([target.nodeId], { kind: 'style-set', nodeId: target.nodeId, declarations: { width: '200px' } })
    ]);
    for (const trial of trials) {
      expect(trial.restoreVerified).toBe(true);
      expect(trial.status).not.toBe('unknown');
    }
    expect(runner.chainBroken).toBe(false);
  } finally {
    await closeInterventionSession(session);
  }
});