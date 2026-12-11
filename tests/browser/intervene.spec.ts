import { expect, test } from '@playwright/test';

test.describe.configure({ mode: 'serial' });
import fc from 'fast-check';
import { mountIsolated } from '../conformance/runner.js';
import { corpus } from '../property/config.js';
import { inspectOptionsSchema } from '@anwc/protocol';
import { closeInterventionSession, openInterventionSession, runTrial, observationsEqual } from '../../packages/cli/src/intervene.js';
import { capturePage } from '../../packages/cli/src/page-session.js';
import { labOrigin } from './ports.js';

async function capture(page: import('@playwright/test').Page) {
  await page.evaluate(async () => { await import('/src/test-runtime.ts'); });
  return await page.evaluate(() => window.__ANWC_TEST__!.capture());
}

async function remeasureNodes(page: import('@playwright/test').Page, nodeIds: string[]) {
  return await page.evaluate((ids) => window.__ANWC__!.explain!.remeasure(ids), nodeIds);
}

test('remeasure matches capture on the same nodes field for field', async ({ page }) => {
  await mountIsolated(page, {
    html: `<style>body{margin:0}.wrap{overflow:hidden;width:120px;height:40px}.pad{padding:8px}</style>
      <div class="wrap pad" data-anwc-key="card"><button data-anwc-key="btn" data-anwc-expect="interactive">Checkout</button></div>`
  });
  const full = await capture(page);
  const target = full.nodes.find((node) => node.semanticKey === 'btn')!;
  const scoped = await remeasureNodes(page, [target.nodeId]);
  for (const node of scoped.nodes) {
    expect(node).toEqual(full.nodes.find((entry) => entry.nodeId === node.nodeId));
  }
});

test('style-set trials restore measurements and findings', async ({ page }) => {
  const cases = corpus(fc.record({
    width: fc.integer({ min: 80, max: 220 }),
    extra: fc.integer({ min: 10, max: 80 })
  }), 4);
  for (const entry of cases) {
    await mountIsolated(page, {
      html: `<style>body{margin:0} button{font:16px sans-serif}</style>
        <button data-anwc-key="btn" data-anwc-site="s_btn" style="width:${entry.width}px">Pay ${entry.extra}</button>`
    });
    const baseline = await capture(page);
    const target = baseline.nodes.find((node) => node.semanticKey === 'btn')!;
    const session = await openInterventionSession(page);
  const trial = await runTrial({
      page,
      baseline,
      nodeIds: [target.nodeId],
      intervention: { kind: 'style-set', nodeId: target.nodeId, declarations: { width: `${entry.width + entry.extra}px` } },
      session
    });
    await closeInterventionSession(session);
    expect(trial.restoreVerified).toBe(true);
    expect(trial.status).toBe('measured');
    expect(observationsEqual(trial.before, trial.restored!)).toBe(true);
  }
});

test('remeasure for 50 tools-lab nodes stays within budget', async ({ page }) => {
  const url = `${labOrigin()}/?case=band-clip&variant=healthy`;
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__ANWC__?.explain?.remeasure));
  await page.evaluate(() => {
    const host = document.querySelector('.lab') ?? document.body;
    for (let index = 0; index < 80; index += 1) {
      const line = document.createElement('p');
      line.textContent = `Bench line ${index}`;
      line.setAttribute('data-anwc-key', `bench-line-${index}`);
      host.appendChild(line);
    }
  });
  const full = await capturePage(page, inspectOptionsSchema.parse({ url }), []);
  expect(full.nodes.length).toBeGreaterThanOrEqual(50);
  const nodeIds = full.nodes.slice(0, 50).map((node) => node.nodeId);
  const measured = await page.evaluate((ids) => window.__ANWC__!.explain!.remeasure(ids).nodes.length, nodeIds);
  expect(measured).toBeGreaterThanOrEqual(50);
  const samples: number[] = [];
  for (let index = 0; index < 5; index += 1) {
    const elapsed = await page.evaluate((ids) => {
      const start = performance.now();
      window.__ANWC__!.explain!.remeasure(ids);
      return performance.now() - start;
    }, nodeIds);
    samples.push(elapsed);
  }
  const ms = Math.min(...samples);
  console.log(`ANWC_REMEASURE_50_NODES_MS=${ms.toFixed(2)}`);
  expect(ms).toBeLessThanOrEqual(50);
});

test('detects React-style re-renders that clobber DOM interventions', async ({ page }) => {
  await mountIsolated(page, {
    html: `<main id="root"><button id="btn" class="on" data-anwc-site="s_btn" data-anwc-key="btn">Save</button></main>`
  });
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('#btn')!;
    window.setInterval(() => { button.className = 'on'; }, 20);
  });
  const baseline = await capture(page);
  const target = baseline.nodes.find((node) => node.semanticKey === 'btn')!;
  const session = await openInterventionSession(page);
  const trial = await runTrial({
    page,
    baseline,
    nodeIds: [target.nodeId],
    intervention: { kind: 'class-off', siteId: 's_btn', className: 'on' },
    session
  });
  await closeInterventionSession(session);
  expect(trial.disturbed).toBe(true);
  expect(trial.status).toBe('disturbed');
});