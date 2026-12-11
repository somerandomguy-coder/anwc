import { diagnose } from '@anwc/diagnostics';
import type { Finding, Measurement, RawCapture } from '@anwc/protocol';
import type { Intervention, Trial, TrialObservation } from '@anwc/protocol/intervene';
import { INTERVENE_SCHEMA_VERSION, trialSchema } from '@anwc/protocol/intervene';
import type { RemeasureOptions, RemeasureResult } from '@anwc/runtime';
import type { CDPSession, Page } from 'playwright';

declare global {
  interface Window {
    __ANWC__?: {
      explain?: {
        elementForNodeId(id: string): Element | null;
        remeasure(nodeIds: string[], options?: RemeasureOptions): RemeasureResult;
      };
    };
  }
}

type CdpProperty = { name: string; value: string; important?: boolean; implicit?: boolean; disabled?: boolean; parsedOk?: boolean; range?: { startLine: number; startColumn: number; endLine: number; endColumn: number } };
type CdpStyle = { styleSheetId?: string; cssText: string; range?: { startLine: number; startColumn: number; endLine: number; endColumn: number }; cssProperties: CdpProperty[] };
type CdpRule = { origin: string; selectorList: { text: string }; style: CdpStyle; styleSheetId?: string };
type CdpMatched = { matchedCSSRules?: Array<{ rule: CdpRule }> };

type StyleRollback = { nodeId: string; property: string; value: string; priority: string; hadStyleAttribute: boolean };
type ClassRollback = { nodeId: string; className: string };
type TextRollback = { nodeId: string; text: string | null };
type CloneRollback = { siteId: string; count: number };
type DeclarationRollback = { nodeId: number; selector: string; styleSheetId: string; cssText: string };

export type InterventionSession = {
  page: Page;
  cdp: CDPSession;
  rollback: RollbackState;
};

type RollbackState = {
  styles: StyleRollback[];
  classes: ClassRollback[];
  text: TextRollback[];
  clones: CloneRollback[];
  declarations: DeclarationRollback[];
};

function emptyRollback(): RollbackState {
  return { styles: [], classes: [], text: [], clones: [], declarations: [] };
}

export function observationFromNodes(baseline: RawCapture, nodes: Measurement[]): TrialObservation {
  const ids = new Set(nodes.map((node) => node.nodeId));
  const shell: RawCapture = { ...baseline, nodes };
  const findings = diagnose(shell).filter((finding) => ids.has(finding.nodeId));
  return { nodes, findings };
}

export function measurementsEqual(left: Measurement[], right: Measurement[]): boolean {
  if (left.length !== right.length) return false;
  const rightById = new Map(right.map((node) => [node.nodeId, node]));
  for (const node of left) {
    const other = rightById.get(node.nodeId);
    if (!other) return false;
    if (JSON.stringify(node) !== JSON.stringify(other)) return false;
  }
  return true;
}

export function findingsEqual(left: Finding[], right: Finding[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** The parts of a measurement restore must reproduce: geometry and visibility, not live text or raw hit-test samples. */
function restoreShape(node: Measurement): unknown {
  return {
    nodeId: node.nodeId,
    box: node.box,
    hasBox: node.render.hasBox,
    cssHiddenReasons: node.render.cssHiddenReasons,
    viewport: node.viewport.status === 'known' ? node.viewport.value : node.viewport.status,
    clip: node.clip.status === 'known' ? node.clip.value : node.clip.status,
    overflow: node.overflow,
    text: node.text.status === 'known' ? node.text.value : node.text.status
  };
}

/**
 * Whether the page returned to its before state, in the terms of Trial 0.1: the same geometry and
 * the same findings (code and node). Label text and pointer samples of untouched nodes are left
 * out: on a live page (a price ticker, a streaming chart) they change on their own, and comparing
 * them made every trial on a real trading dashboard restore-failed. A node whose text the
 * intervention set must also get its label back.
 */
export function restoreMatches(before: TrialObservation, restored: TrialObservation, intervention?: Intervention): boolean {
  if (before.nodes.length !== restored.nodes.length) return false;
  const restoredById = new Map(restored.nodes.map((node) => [node.nodeId, node]));
  for (const node of before.nodes) {
    const other = restoredById.get(node.nodeId);
    if (!other) return false;
    if (JSON.stringify(restoreShape(node)) !== JSON.stringify(restoreShape(other))) return false;
    if (intervention?.kind === 'text-set' && intervention.nodeId === node.nodeId && node.label !== other.label) return false;
  }
  const identity = (findings: Finding[]) => findings.map((finding) => `${finding.code}@${finding.nodeId}`).sort().join('|');
  return identity(before.findings) === identity(restored.findings);
}

export function observationsEqual(left: TrialObservation, right: TrialObservation): boolean {
  return measurementsEqual(left.nodes, right.nodes) && findingsEqual(left.findings, right.findings);
}

/** tsx/esbuild injects `__name` into serialized page functions; define it in the page before any evaluate from Node. */
async function ensurePageEvaluateShim(page: Page): Promise<void> {
  await page.evaluate(() => {
    const globalWithName = globalThis as typeof globalThis & { __name?: (target: unknown, _value: string) => unknown };
    if (!globalWithName.__name) globalWithName.__name = (target) => target;
  });
}

async function frames(page: Page, count: number): Promise<void> {
  await page.evaluate(async (frameCount) => {
    for (let index = 0; index < frameCount; index += 1) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }, count);
}

async function cdpNodeId(session: CDPSession, nodeId: string): Promise<number | null> {
  const evaluated = await session.send('Runtime.evaluate', {
    expression: `(() => window.__ANWC__?.explain?.elementForNodeId(${JSON.stringify(nodeId)}))()`
  }) as { result: { objectId?: string } };
  const objectId = evaluated.result.objectId;
  if (!objectId) return null;
  let requested = await session.send('DOM.requestNode', { objectId }) as { nodeId: number };
  if (!requested.nodeId) {
    // DOM.requestNode returns 0 until the client has requested the document (and again after a
    // documentUpdated reset). Found on a real app where every declaration-off fell back to style-set.
    await session.send('DOM.getDocument', { depth: 0 });
    requested = await session.send('DOM.requestNode', { objectId }) as { nodeId: number };
  }
  await session.send('Runtime.releaseObject', { objectId }).catch(() => undefined);
  return requested.nodeId || null;
}

export async function openInterventionSession(page: Page): Promise<InterventionSession> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  await cdp.send('DOM.getDocument', { depth: 0 });
  await setTransitionsFrozen(page, true);
  return { page, cdp, rollback: emptyRollback() };
}

export async function closeInterventionSession(session: InterventionSession): Promise<void> {
  await setTransitionsFrozen(session.page, false).catch(() => undefined);
  await session.cdp.detach().catch(() => undefined);
}

const FREEZE_STYLE_ID = '__anwc_trial_no_transitions';

/**
 * Trials compare end states, so CSS transitions are switched off while a session is open. With
 * Tailwind's `transition-all`, removing and restoring a padding animated for ~150 ms and the
 * restore was measured mid-animation (found on a real app: every trial restore-failed).
 */
async function setTransitionsFrozen(page: Page, frozen: boolean): Promise<void> {
  await page.evaluate(({ id, on }) => {
    const existing = document.getElementById(id);
    if (!on) { existing?.remove(); return; }
    if (existing) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = '*, *::before, *::after { transition: none !important; }';
    document.head.append(style);
  }, { id: FREEZE_STYLE_ID, on: frozen });
}

export async function remeasureOnPage(page: Page, nodeIds: string[], options: RemeasureOptions = {}): Promise<RemeasureResult> {
  return await page.evaluate(({ nodeIds: ids, options: opts }) => {
    const remeasure = window.__ANWC__?.explain?.remeasure;
    if (!remeasure) throw new Error('ANWC_REMEASURE_API_MISSING');
    return remeasure(ids, opts);
  }, { nodeIds, options });
}

export type ReactWatch = { disturbed: () => Promise<boolean>; clear: () => Promise<void>; stop: () => Promise<void> };

export type ReactWatchOptions = { rootSelector?: string; ignoreStyle?: boolean; ignoreChildList?: boolean };

export async function startReactWatch(page: Page, options: ReactWatchOptions = {}): Promise<ReactWatch> {
  const handle = await page.evaluateHandle(({ selector, ignoreStyle, ignoreChildList }) => {
    const root = document.querySelector(selector) ?? document.body;
    let disturbed = false;
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (!ignoreChildList && (record.type === 'childList' || record.type === 'characterData')) disturbed = true;
        if (record.type === 'characterData' && ignoreChildList) disturbed = true;
        if (record.type === 'attributes') {
          const name = record.attributeName;
          if (name === 'data-anwc-site' || name === 'data-anwc-key') continue;
          if (ignoreStyle && name === 'style') continue;
          disturbed = true;
        }
      }
    });
    observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
    return {
      getDisturbed: () => disturbed,
      clearDisturbed: () => { disturbed = false; },
      stop: () => observer.disconnect()
    };
  }, {
    selector: options.rootSelector ?? 'body',
    ignoreStyle: options.ignoreStyle ?? true,
    ignoreChildList: options.ignoreChildList ?? false
  });
  return {
    disturbed: async () => await handle.evaluate((state) => state.getDisturbed()),
    clear: async () => { await handle.evaluate((state) => state.clearDisturbed()); },
    stop: async () => {
      await handle.evaluate((state) => state.stop());
      await handle.dispose();
    }
  };
}

async function applyStyleSet(session: InterventionSession, intervention: Extract<Intervention, { kind: 'style-set' }>): Promise<void> {
  const saved = await session.page.evaluate(({ nodeId, declarations }) => {
    const element = window.__ANWC__?.explain?.elementForNodeId(nodeId) as HTMLElement | SVGElement | null;
    if (!element || !('style' in element)) throw new Error('STYLE_TARGET_MISSING');
    const hadStyleAttribute = element.hasAttribute('style');
    const rollback = Object.keys(declarations).map((property) => ({
      nodeId,
      property,
      value: element.style.getPropertyValue(property),
      priority: element.style.getPropertyPriority(property),
      hadStyleAttribute
    }));
    for (const [property, value] of Object.entries(declarations)) element.style.setProperty(property, value, 'important');
    return rollback;
  }, intervention);
  session.rollback.styles.push(...saved);
  await frames(session.page, 2);
}

async function restoreStyleSet(session: InterventionSession, intervention: Extract<Intervention, { kind: 'style-set' }>): Promise<void> {
  const styles = session.rollback.styles.filter((entry) => entry.nodeId === intervention.nodeId);
  session.rollback.styles = session.rollback.styles.filter((entry) => entry.nodeId !== intervention.nodeId);
  await session.page.evaluate(({ entries }) => {
    if (entries.length === 0) return;
    const element = window.__ANWC__?.explain?.elementForNodeId(entries[0]!.nodeId) as HTMLElement | SVGElement | null;
    if (!element || !('style' in element)) return;
    for (const entry of [...entries].reverse()) {
      if (entry.value === '') element.style.removeProperty(entry.property);
      else element.style.setProperty(entry.property, entry.value, entry.priority);
    }
    if (!entries[0]!.hadStyleAttribute && element.getAttribute('style') === '') element.removeAttribute('style');
  }, { entries: styles });
  await frames(session.page, 2);
}

async function applyClassOff(session: InterventionSession, intervention: Extract<Intervention, { kind: 'class-off' }>): Promise<void> {
  const removed = await session.page.evaluate(({ siteId, className }) => {
    const explain = window.__ANWC__?.explain;
    const changed: Array<{ nodeId: string; className: string }> = [];
    for (const element of document.querySelectorAll(`[data-anwc-site="${CSS.escape(siteId)}"]`)) {
      if (!element.classList.contains(className)) continue;
      element.classList.remove(className);
      if (!explain?.elementForNodeId) continue;
      for (let index = 1; index < 10_000; index += 1) {
        const nodeId = `n${index}`;
        if (explain.elementForNodeId(nodeId) === element) {
          changed.push({ nodeId, className });
          break;
        }
      }
    }
    return changed;
  }, intervention);
  session.rollback.classes.push(...removed);
  await frames(session.page, 2);
}

async function restoreClassOff(session: InterventionSession): Promise<void> {
  const classes = [...session.rollback.classes];
  session.rollback.classes = [];
  await session.page.evaluate((entries) => {
    for (const entry of entries) {
      const element = window.__ANWC__?.explain?.elementForNodeId(entry.nodeId);
      if (element) element.classList.add(entry.className);
    }
  }, classes);
  await frames(session.page, 2);
}

/**
 * Sets the element's own text and keeps its element children (an icon next to a label). The
 * original child nodes are kept in the page and put back on restore, so React's references to
 * them stay valid. Setting `textContent` deleted icons, and restore could not recreate them
 * (found on a real app: every capacity slot after the first icon button was unknown).
 */
async function applyTextSet(session: InterventionSession, intervention: Extract<Intervention, { kind: 'text-set' }>): Promise<void> {
  const saved = await session.page.evaluate(({ nodeId, text }) => {
    const element = window.__ANWC__?.explain?.elementForNodeId(nodeId);
    if (!element) throw new Error('TEXT_TARGET_MISSING');
    const store = ((window as unknown as { __anwcTextRollback?: Map<string, Node[]> }).__anwcTextRollback ??= new Map());
    const original = [...element.childNodes];
    store.set(nodeId, original);
    const replacement = document.createTextNode(text);
    const firstText = original.find((child) => child.nodeType === Node.TEXT_NODE && (child.textContent ?? '').trim() !== '');
    const kept = original.filter((child) => child.nodeType !== Node.TEXT_NODE);
    if (!firstText) element.replaceChildren(...kept, replacement);
    else {
      const position = original.indexOf(firstText);
      const before = original.slice(0, position).filter((child) => child.nodeType !== Node.TEXT_NODE);
      const after = original.slice(position + 1).filter((child) => child.nodeType !== Node.TEXT_NODE);
      element.replaceChildren(...before, replacement, ...after);
    }
    return { nodeId, text: original.map((child) => child.textContent ?? '').join('') };
  }, intervention);
  session.rollback.text.push(saved);
  await frames(session.page, 2);
}

async function restoreTextSet(session: InterventionSession): Promise<void> {
  const entries = [...session.rollback.text];
  session.rollback.text = [];
  await session.page.evaluate((rolled) => {
    const store = (window as unknown as { __anwcTextRollback?: Map<string, Node[]> }).__anwcTextRollback;
    for (const entry of rolled.reverse()) {
      const element = window.__ANWC__?.explain?.elementForNodeId(entry.nodeId);
      const original = store?.get(entry.nodeId);
      store?.delete(entry.nodeId);
      if (!element) continue;
      if (original) element.replaceChildren(...original);
      else element.textContent = entry.text;
    }
  }, entries);
  await frames(session.page, 2);
}

async function applyCloneInstances(session: InterventionSession, intervention: Extract<Intervention, { kind: 'clone-instances' }>): Promise<void> {
  await session.page.evaluate(({ siteId, count }) => {
    const elements = [...document.querySelectorAll(`[data-anwc-site="${CSS.escape(siteId)}"]`)];
    const last = elements.at(-1);
    if (!last?.parentElement) throw new Error('CLONE_SOURCE_MISSING');
    for (let index = 0; index < count; index += 1) last.insertAdjacentElement('afterend', last.cloneNode(true) as Element);
  }, intervention);
  session.rollback.clones.push({ siteId: intervention.siteId, count: intervention.count });
  await frames(session.page, 2);
}

async function restoreCloneInstances(session: InterventionSession): Promise<void> {
  const entry = session.rollback.clones.pop();
  if (!entry) return;
  await session.page.evaluate(({ siteId, count }) => {
    const elements = [...document.querySelectorAll(`[data-anwc-site="${CSS.escape(siteId)}"]`)];
    for (const node of elements.slice(-count)) node.remove();
  }, entry);
  await frames(session.page, 2);
}

function declaresProperty(style: CdpStyle, property: string): CdpProperty[] {
  return (style.cssProperties ?? []).filter((entry) => entry.name === property && !entry.disabled && entry.parsedOk !== false && !entry.implicit && entry.range);
}

async function applyDeclarationOff(session: InterventionSession, intervention: Extract<Intervention, { kind: 'declaration-off' }>): Promise<void> {
  const node = await cdpNodeId(session.cdp, intervention.nodeId);
  if (!node) throw new Error('DECLARATION_NODE_MISSING');
  const matched = await session.cdp.send('CSS.getMatchedStylesForNode', { nodeId: node }) as CdpMatched;
  for (const { rule } of matched.matchedCSSRules ?? []) {
    if (intervention.selector && rule.selectorList.text !== intervention.selector) continue;
    const hits = declaresProperty(rule.style, intervention.property);
    if (hits.length === 0) continue;
    const property = hits[0]!;
    const original = rule.style.cssText;
    const sheetId = rule.style.styleSheetId ?? rule.styleSheetId;
    if (!sheetId || !rule.style.range || !property.range) throw new Error('DECLARATION_RANGE_MISSING');
    const { text: sheetText } = await session.cdp.send('CSS.getStyleSheetText', { styleSheetId: sheetId }) as { text: string };
    const lines = sheetText.split('\n');
    const declText = lines[property.range.startLine]!.slice(
      property.range.startColumn,
      property.range.endLine === property.range.startLine ? property.range.endColumn : undefined
    );
    const without = original.replace(declText, '');
    await session.cdp.send('CSS.setStyleTexts', { edits: [{ styleSheetId: sheetId, range: rule.style.range, text: without }] });
    session.rollback.declarations.push({ nodeId: node, selector: rule.selectorList.text, styleSheetId: sheetId, cssText: original });
    await frames(session.page, 2);
    return;
  }
  throw new Error('DECLARATION_NOT_FOUND');
}

async function restoreDeclarationOff(session: InterventionSession): Promise<void> {
  const entry = session.rollback.declarations.pop();
  if (!entry) return;
  const matched = await session.cdp.send('CSS.getMatchedStylesForNode', { nodeId: entry.nodeId }) as CdpMatched;
  const rule = matched.matchedCSSRules?.find(({ rule: candidate }) => candidate.selectorList.text === entry.selector && (candidate.style.styleSheetId ?? candidate.styleSheetId) === entry.styleSheetId)?.rule;
  if (!rule?.style.range) throw new Error('DECLARATION_RESTORE_RANGE_MISSING');
  await session.cdp.send('CSS.setStyleTexts', { edits: [{ styleSheetId: entry.styleSheetId, range: rule.style.range, text: entry.cssText }] });
  await frames(session.page, 2);
}

export async function applyIntervention(session: InterventionSession, intervention: Intervention): Promise<void> {
  switch (intervention.kind) {
    case 'style-set': await applyStyleSet(session, intervention); return;
    case 'class-off': await applyClassOff(session, intervention); return;
    case 'text-set': await applyTextSet(session, intervention); return;
    case 'clone-instances': await applyCloneInstances(session, intervention); return;
    case 'declaration-off': await applyDeclarationOff(session, intervention); return;
    default: {
      const never: never = intervention;
      throw new Error(`Unsupported intervention ${(never as Intervention).kind}`);
    }
  }
}

export async function restoreIntervention(session: InterventionSession, intervention: Intervention): Promise<void> {
  switch (intervention.kind) {
    case 'style-set': await restoreStyleSet(session, intervention); return;
    case 'class-off': await restoreClassOff(session); return;
    case 'text-set': await restoreTextSet(session); return;
    case 'clone-instances': await restoreCloneInstances(session); return;
    case 'declaration-off': await restoreDeclarationOff(session); return;
    default: {
      const never: never = intervention;
      throw new Error(`Unsupported intervention ${(never as Intervention).kind}`);
    }
  }
}

export type TrialRunOptions = {
  page: Page;
  baseline: RawCapture;
  nodeIds: string[];
  intervention: Intervention;
  session?: InterventionSession;
  remeasureOptions?: RemeasureOptions;
};

export async function runTrial(options: TrialRunOptions): Promise<Trial> {
  await ensurePageEvaluateShim(options.page);
  const session = options.session ?? await openInterventionSession(options.page);
  const ownsSession = !options.session;
  const limitations: string[] = [];
  const timings = { before: 0, apply: 0, after: 0, restore: 0, verify: 0, total: 0 };
  const started = performance.now();
  let disturbed = false;
  let before: TrialObservation = { nodes: [], findings: [] };
  let after: TrialObservation | null = null;
  let restored: TrialObservation | null = null;
  let restoreVerified: boolean | null = null;
  let status: Trial['status'] = 'measured';

  try {
    const beforeStart = performance.now();
    const beforeMeasure = await remeasureOnPage(options.page, options.nodeIds, options.remeasureOptions);
    before = observationFromNodes(options.baseline, beforeMeasure.nodes);
    timings.before = Math.round(performance.now() - beforeStart);

    const watch = await startReactWatch(options.page, {
      ignoreChildList: options.intervention.kind === 'clone-instances'
    });
    const applyStart = performance.now();
    try {
      await applyIntervention(session, options.intervention);
    } catch {
      await watch.stop();
      return trialSchema.parse({
        schemaVersion: INTERVENE_SCHEMA_VERSION, intervention: options.intervention, nodeIds: options.nodeIds,
        before, after: null, restored: null, restoreVerified: null, disturbed: false, status: 'apply-failed',
        timingsMs: { ...timings, total: Math.round(performance.now() - started) }, limitations
      });
    }
    timings.apply = Math.round(performance.now() - applyStart);
    await watch.clear();

    const afterStart = performance.now();
    const afterMeasure = await remeasureOnPage(options.page, options.nodeIds, options.remeasureOptions);
    after = observationFromNodes(options.baseline, afterMeasure.nodes);
    timings.after = Math.round(performance.now() - afterStart);
    await frames(options.page, 4);
    disturbed = await watch.disturbed();
    await watch.stop();

    const restoreStart = performance.now();
    await restoreIntervention(session, options.intervention);
    timings.restore = Math.round(performance.now() - restoreStart);

    const verifyStart = performance.now();
    const restoredMeasure = await remeasureOnPage(options.page, options.nodeIds, options.remeasureOptions);
    restored = observationFromNodes(options.baseline, restoredMeasure.nodes);
    restoreVerified = restoreMatches(before, restored, options.intervention);
    timings.verify = Math.round(performance.now() - verifyStart);
  } finally {
    if (ownsSession) await closeInterventionSession(session);
  }

  if (disturbed) status = 'disturbed';
  else if (restoreVerified === false) status = 'restore-failed';
  timings.total = Math.round(performance.now() - started);

  return trialSchema.parse({
    schemaVersion: INTERVENE_SCHEMA_VERSION,
    intervention: options.intervention,
    nodeIds: options.nodeIds,
    before,
    after,
    restored,
    restoreVerified,
    disturbed,
    status,
    timingsMs: timings,
    limitations
  });
}

export class TrialRunner {
  private restoreChainBroken = false;

  constructor(
    private readonly page: Page,
    private readonly baseline: RawCapture,
    private readonly session: InterventionSession,
    private readonly remeasureOptions: RemeasureOptions = {}
  ) {}

  async run(nodeIds: string[], intervention: Intervention): Promise<Trial> {
    if (this.restoreChainBroken) {
      return trialSchema.parse({
        schemaVersion: INTERVENE_SCHEMA_VERSION,
        intervention,
        nodeIds,
        before: { nodes: [], findings: [] },
        after: null,
        restored: null,
        restoreVerified: null,
        disturbed: false,
        status: 'unknown',
        timingsMs: { before: 0, apply: 0, after: 0, restore: 0, verify: 0, total: 0 },
        limitations: ['An earlier trial in this run did not restore cleanly; later trials are unknown.']
      });
    }
    const trial = await runTrial({
      page: this.page,
      baseline: this.baseline,
      nodeIds,
      intervention,
      session: this.session,
      remeasureOptions: this.remeasureOptions
    });
    if (trial.restoreVerified === false) this.restoreChainBroken = true;
    return trial;
  }

  get chainBroken(): boolean {
    return this.restoreChainBroken;
  }
}

export {};