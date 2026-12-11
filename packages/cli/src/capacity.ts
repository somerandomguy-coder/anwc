import { createReport } from '@anwc/report';
import {
  capacityResultSchema,
  captureScope,
  inspectOptionsSchema,
  parseNodeRef,
  rawCaptureSchema,
  type CapacityItemSlot,
  type CapacityResult,
  type CapacitySlot,
  type CapacityTextSlot,
  type CapacityTrial,
  type CapacityWidthResult,
  type ExplainElement,
  type Finding,
  type InspectOptions,
  type Measurement,
  type RawCapture,
  type Snapshot
} from '@anwc/protocol';
import type { Intervention } from '@anwc/protocol/intervene';
import {
  closeInterventionSession,
  openInterventionSession,
  TrialRunner,
  type InterventionSession
} from './intervene.js';
import { CliError } from './output.js';
import { launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, snapshotPage, unknownOption, viewport, viewportList } from './page-session.js';

export interface CapacityCommandOptions {
  inspect: InspectOptions;
  widths: number[];
  height: number;
  key?: string;
  nodeRef?: string;
}

export const CAPACITY_LIMITATIONS = [
  'Capacity edits the DOM (text and cloned siblings), not React state; components that measure their own text may behave differently from a real translation or list change.',
  'Character counts repeat the slot\'s own words; other languages and glyph widths are not modelled.',
  'Cloned list items carry no event handlers.',
  'Web fonts must be loaded; while fonts are still loading the width is reported unknown.',
  'The search assumes findings grow monotonically as content grows; a slot that cleans up again is reported non-monotonic, not as a number.',
  'When a trial cannot restore the page to the capture before it, later trials in the run are unknown.'
];

export function parseCapacityArguments(arguments_: string[]): CapacityCommandOptions {
  if (arguments_[0] !== 'capacity' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc capacity URL [options]', arguments_[0] === 'capacity' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc capacity http://127.0.0.1:5173/ [options]'. Options: --widths 390,768,1440, --from/--to, --key KEY, --node REF, --format text|json, --output FILE, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let widths = [390, 768, 1440];
  let from: number | undefined;
  let to: number | undefined;
  let height = 900;
  let key: string | undefined;
  let nodeRef: string | undefined;
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--viewport') {
      const [first] = viewportList(value);
      widths = [first!.width];
      height = first!.height;
    } else if (option === '--widths') {
      const parts = value.split(',').map((part) => part.trim()).filter(Boolean);
      widths = parts.map((part) => {
        if (/^\d+$/.test(part)) return positiveInteger(part, '--widths');
        const parsed = viewport(part);
        height = parsed.height;
        return parsed.width;
      });
    } else if (option === '--from') from = positiveInteger(value, option);
    else if (option === '--to') to = positiveInteger(value, option);
    else if (option === '--height') height = positiveInteger(value, option);
    else if (option === '--key') key = value;
    else if (option === '--node') nodeRef = value;
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else if (option === '--fail-on' && (value === 'error' || value === 'warning' || value === 'none')) input.failOn = value;
    else throw unknownOption(option);
  }
  if (from !== undefined && to !== undefined) {
    if (from > to) throw new CliError('INVALID_USAGE', `--from (${from}) must not exceed --to (${to}).`, 'INVALID_OPTION_VALUE');
    widths = [from, to];
  }
  widths = [...new Set(widths)].sort((a, b) => a - b);
  if (widths.length === 0) throw new CliError('INVALID_USAGE', 'At least one width is required.', 'INVALID_OPTION_VALUE');
  try {
    return { inspect: inspectOptionsSchema.parse({ ...input, viewport: { width: widths[0]!, height } }), widths, height, key, nodeRef };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

/** Repeat the slot's own words until the string is at least `length` characters (then trim to exactly `length`). */
export function repeatWordsToLength(words: readonly string[], length: number): string {
  if (length <= 0) return '';
  const seed = words.join(' ').trim() || words[0] || 'x';
  const units = seed.split(/\s+/).filter(Boolean);
  const pool = units.length > 0 ? units : [seed];
  let text = '';
  let index = 0;
  while (text.length < length) {
    if (text.length > 0) text += ' ';
    text += pool[index % pool.length]!;
    index += 1;
  }
  return text.slice(0, length);
}

const HEADING = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function elementFromMeasurement(node: Measurement): ExplainElement {
  const key = node.semanticKey ? `[data-anwc-key="${node.semanticKey}"]` : '';
  return { nodeId: node.nodeId, tag: node.tag, selector: `${node.tag}${key}`, label: node.label.slice(0, 60), source: node.source };
}

export function discoverSlots(nodes: Measurement[]): CapacitySlot[] {
  const textSlots: CapacityTextSlot[] = [];
  for (const node of nodes) {
    if (!node.source) continue;
    const heading = HEADING.has(node.tag);
    const interactive = node.intent.expectedCurrent === 'interactive' || (node.tag === 'button' || node.tag === 'a');
    const hasIntent = node.intent.maxLines !== null || node.intent.expectedCurrent !== null;
    const hasOwnText = node.labelMethod === 'text' && node.label.trim().length > 0;
    if (!hasOwnText && !heading) continue;
    if (!interactive && !hasIntent && !heading) continue;
    const words = node.label.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    textSlots.push({
      kind: 'text',
      id: `text:${node.nodeId}`,
      element: elementFromMeasurement(node),
      words
    });
  }
  const itemSlots: CapacityItemSlot[] = [];
  const bySite = new Map<string, Measurement[]>();
  for (const node of nodes) {
    if (!node.siteId) continue;
    bySite.set(node.siteId, [...(bySite.get(node.siteId) ?? []), node]);
  }
  for (const [siteId, instances] of bySite) {
    if (instances.length < 2) continue;
    const parent = instances[0]!.parentNodeId;
    if (!parent || !instances.every((node) => node.parentNodeId === parent)) continue;
    const anchor = instances[instances.length - 1]!;
    itemSlots.push({
      kind: 'items',
      id: `items:${siteId}`,
      element: elementFromMeasurement(anchor),
      siteId,
      instanceNodeIds: instances.map((node) => node.nodeId)
    });
  }
  const slots: CapacitySlot[] = [...textSlots, ...itemSlots];
  for (const slot of textSlots) {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    slots.push({
      kind: 'unbreakable-word',
      id: `word:${slot.id}`,
      parentSlotId: slot.id,
      element: slot.element,
      alphabet: letters
    });
  }
  return slots;
}

function scrollAncestor(nodeId: string, byId: Map<string, Measurement>): string | null {
  let current: string | undefined = nodeId;
  while (current) {
    const node = byId.get(current);
    if (!node) return null;
    if (node.overflow && (node.overflow.scrollableX || node.overflow.scrollableY)) return node.nodeId;
    current = node.parentNodeId ?? undefined;
  }
  return null;
}

export function scopeNodeIds(slotNodeId: string, nodes: Measurement[]): Set<string> {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]));
  const scope = new Set<string>();
  const stopAt = scrollAncestor(slotNodeId, byId);
  let walk: string | null = slotNodeId;
  while (walk) {
    scope.add(walk);
    if (walk === stopAt) break;
    walk = byId.get(walk)?.parentNodeId ?? null;
  }
  return scope;
}

/** Ancestors for clipping context plus descendants so remeasure sees findings on child nodes. */
export function trialScopeNodeIds(slotNodeId: string, nodes: Measurement[]): Set<string> {
  const scope = scopeNodeIds(slotNodeId, nodes);
  const stack = [slotNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    scope.add(id);
    for (const node of nodes) {
      if (node.parentNodeId === id) stack.push(node.nodeId);
    }
  }
  return scope;
}

/** Findings on the slot, its descendants, or clipping of those nodes (not ancestor overflow from siblings). */
export function firstScopedFinding(findings: Finding[], slotNodeId: string, nodes: Measurement[]): Finding | null {
  const descendants = new Set<string>();
  const stack = [slotNodeId];
  while (stack.length > 0) {
    const id = stack.pop()!;
    descendants.add(id);
    for (const node of nodes) {
      if (node.parentNodeId === id) stack.push(node.nodeId);
    }
  }
  for (const finding of findings) {
    if (descendants.has(finding.nodeId)) return finding;
  }
  for (const finding of findings) {
    if (finding.code === 'CLIPPED_BY_ANCESTOR' || finding.code === 'TEXT_CLIPPED') {
      if (descendants.has(finding.nodeId) || finding.relatedNodeIds.some((id) => descendants.has(id))) return finding;
    }
  }
  return null;
}

type CaptureEvidence = { settled: boolean; complete: boolean };

/**
 * Evidence for one slot. A capture over the node budget is incomplete as a whole, but the slot's
 * own result is still measured when every node in its trial scope (ancestors up to the scroll
 * container, plus descendants) was captured: the runtime marks `truncated` on the nearest captured
 * ancestor of any skipped node, so no truncated node in scope means nothing in scope was skipped.
 */
export function slotEvidence(
  snapshot: { readiness: { settled: boolean }; coverage: { complete: boolean }; nodes: Measurement[] },
  slotNodeId: string
): CaptureEvidence {
  const settled = snapshot.readiness.settled;
  if (snapshot.coverage.complete) return { settled, complete: true };
  const byId = new Map(snapshot.nodes.map((node) => [node.nodeId, node]));
  if (!byId.has(slotNodeId)) return { settled, complete: false };
  const scope = trialScopeNodeIds(slotNodeId, snapshot.nodes);
  return { settled, complete: [...scope].every((id) => byId.has(id) && !byId.get(id)!.truncated) };
}

function rawCaptureFromSnapshot(snapshot: Snapshot): RawCapture {
  const { findings: _findings, timingsMs, ...capture } = snapshot;
  return rawCaptureSchema.parse({
    ...capture,
    timingsMs: { capture: timingsMs.capture, serialize: timingsMs.serialize }
  });
}

type TrialOutcome = { trial: CapacityTrial; findings: Finding[] };

export function capacityTrialFromRun(
  label: CapacityTrial['intervention'],
  captureEvidence: CaptureEvidence,
  run: Awaited<ReturnType<TrialRunner['run']>>
): CapacityTrial {
  return {
    intervention: label,
    restored: run.restoreVerified === true,
    disturbed: run.disturbed,
    evidenceComplete: captureEvidence.settled && captureEvidence.complete && run.after !== null
      && run.status !== 'apply-failed' && run.status !== 'unknown'
  };
}

/**
 * After an edit was undone, the page did not measure the same as before it. Either the undo failed
 * or the page changed on its own during the trial (found on a real app: a meeting reminder slid
 * over the header ten seconds after load). Both make later numbers untrustworthy.
 */
const RESTORE_REASON = 'The page did not measure the same after a trial was undone: the undo failed, or the page changed on its own (a timer, a toast, live data).';

async function runCapacityTrial(
  runner: TrialRunner,
  scope: Set<string>,
  label: CapacityTrial['intervention'],
  captureEvidence: CaptureEvidence,
  intervention: Intervention
): Promise<TrialOutcome> {
  const run = await runner.run([...scope], intervention);
  return {
    trial: capacityTrialFromRun(label, captureEvidence, run),
    findings: run.after?.findings ?? []
  };
}

export function hasFindingAtLength(checks: Array<{ length: number; finding: boolean }>): boolean {
  const sorted = [...checks].sort((a, b) => a.length - b.length);
  for (let index = 1; index < sorted.length; index += 1) {
    const prev = sorted[index - 1]!;
    const curr = sorted[index]!;
    if (!prev.finding && curr.finding && index + 1 < sorted.length && !sorted[index + 1]!.finding) return true;
  }
  return false;
}

async function measureTextCapacity(
  runner: TrialRunner,
  captureEvidence: CaptureEvidence,
  slot: CapacityTextSlot,
  nodes: Measurement[],
  width: number,
  useWord: string | null,
  runBroken: { value: boolean }
): Promise<CapacityWidthResult> {
  const scope = trialScopeNodeIds(slot.element.nodeId, nodes);
  const node = nodes.find((entry) => entry.nodeId === slot.element.nodeId);
  const now = node?.label.length ?? repeatWordsToLength(slot.words, 1).length;
  const label: CapacityTrial['intervention'] = useWord ? 'text-set-word' : 'text-set';
  const buildText = (length: number) => useWord ? useWord.repeat(length) : repeatWordsToLength(slot.words, length);

  const probe = async (length: number) => {
    const outcome = await runCapacityTrial(runner, scope, label, captureEvidence, {
      kind: 'text-set',
      nodeId: slot.element.nodeId,
      text: buildText(length)
    });
    if (!outcome.trial.restored) runBroken.value = true;
    const finding = firstScopedFinding(outcome.findings, slot.element.nodeId, nodes);
    return { finding: Boolean(finding), code: finding?.code ?? null, outcome };
  };

  const baseline = await probe(now);
  if (!baseline.outcome.trial.evidenceComplete) {
    return { status: 'unknown', width, reason: 'The capture was unsettled, or nodes around this slot were not captured (node budget).', trial: baseline.outcome.trial };
  }
  const alreadyOver = baseline.finding;
  if (runBroken.value) return { status: 'unknown', width, reason: RESTORE_REASON, trial: baseline.outcome.trial };

  let high = Math.max(now + 1, 64);
  let coarse: Array<{ length: number; finding: boolean }> = [{ length: now, finding: baseline.finding }];
  let firstFindingAt: number | null = null;
  while (high <= 4096) {
    const sample = await probe(high);
    coarse.push({ length: high, finding: sample.finding });
    if (hasFindingAtLength(coarse)) {
      return { status: 'non-monotonic', width, trial: sample.outcome.trial };
    }
    if (sample.finding) {
      if (firstFindingAt !== null) {
        high *= 2;
        continue;
      }
      firstFindingAt = high;
      high *= 2;
      continue;
    }
    if (firstFindingAt !== null) break;
    high *= 2;
  }
  if (high > 4096 && !coarse[coarse.length - 1]!.finding) {
    return { status: 'unknown', width, reason: 'No finding below 4096 characters.', trial: coarse[coarse.length - 1] ? (await probe(high / 2)).outcome.trial : null };
  }

  // Search between the longest length measured clean and the first length measured with a finding.
  // Starting at 0 let a finding at some very short text (a narrower button under an overlay) pull
  // `fits` below the slot's current, clean text (found on a real app: "New note" fits 0 of 8).
  let low = baseline.finding ? 0 : now;
  let hi = baseline.finding ? now : (firstFindingAt ?? high);
  while (low + 1 < hi) {
    const mid = Math.floor((low + hi) / 2);
    const sample = await probe(mid);
    if (!sample.outcome.trial.restored) return { status: 'unknown', width, reason: RESTORE_REASON, trial: sample.outcome.trial };
    if (sample.finding) hi = mid;
    else low = mid;
  }
  const atN = await probe(low);
  const atN1 = await probe(low + 1);
  if (!atN.outcome.trial.restored || !atN1.outcome.trial.restored) {
    return { status: 'unknown', width, reason: RESTORE_REASON, trial: atN1.outcome.trial };
  }
  const code = firstScopedFinding(atN1.outcome.findings, slot.element.nodeId, nodes)?.code ?? firstScopedFinding(baseline.outcome.findings, slot.element.nodeId, nodes)?.code ?? 'FINDING';
  return { status: 'known', width, now, fits: low, findingCode: code, alreadyOver, trial: atN1.outcome.trial };
}

async function measureItemCapacity(
  runner: TrialRunner,
  captureEvidence: CaptureEvidence,
  slot: CapacityItemSlot,
  nodes: Measurement[],
  baselineFindings: Finding[],
  width: number,
  runBroken: { value: boolean }
): Promise<CapacityWidthResult> {
  const scope = trialScopeNodeIds(slot.element.nodeId, nodes);
  const now = slot.instanceNodeIds.length;
  const itemFinding = (findings: Finding[]) => {
    const scope = scopeNodeIds(slot.element.nodeId, nodes);
    for (const finding of findings) {
      if (slot.instanceNodeIds.includes(finding.nodeId)) return finding;
      if (scope.has(finding.nodeId) && (finding.code === 'HORIZONTAL_OVERFLOW' || finding.code === 'CLIPPED_BY_ANCESTOR' || finding.code === 'TEXT_CLIPPED')) {
        return finding;
      }
    }
    return firstScopedFinding(findings, slot.element.nodeId, nodes);
  };
  const captureTrial: CapacityTrial = {
    intervention: 'clone-instances',
    restored: true,
    disturbed: false,
    evidenceComplete: captureEvidence.settled && captureEvidence.complete
  };
  if (!captureTrial.evidenceComplete) return { status: 'unknown', width, reason: 'The capture was unsettled, or nodes around this slot were not captured (node budget).', trial: captureTrial };
  const alreadyOver = Boolean(itemFinding(baselineFindings));

  const probeExtra = async (extra: number) => {
    const sample = await runCapacityTrial(runner, scope, 'clone-instances', captureEvidence, {
      kind: 'clone-instances',
      siteId: slot.siteId,
      count: extra
    });
    if (!sample.trial.restored) runBroken.value = true;
    return { finding: Boolean(itemFinding(sample.findings)), sample };
  };

  const coarseTotals = [...new Set(
    [now, now + 1, now + 2, now + 4, now + 8, now + 16, now + 32].filter((total) => total > 0 && total <= now + 32)
  )].sort((a, b) => a - b);
  const coarse: Array<{ length: number; finding: boolean }> = [{ length: now, finding: alreadyOver }];
  for (const total of coarseTotals.filter((count) => count > now)) {
    const stepped = await probeExtra(total - now);
    if (runBroken.value) {
      return { status: 'unknown', width, reason: RESTORE_REASON, trial: stepped.sample.trial };
    }
    coarse.push({ length: total, finding: stepped.finding });
    if (hasFindingAtLength(coarse)) {
      return { status: 'non-monotonic', width, trial: stepped.sample.trial };
    }
  }

  let high = now + 1;
  while (high <= now + 32) {
    const stepped = await probeExtra(high - now);
    if (runBroken.value) {
      return { status: 'unknown', width, reason: RESTORE_REASON, trial: stepped.sample.trial };
    }
    if (stepped.finding) {
      const fits = Math.max(now, high - 1);
      const code = itemFinding(stepped.sample.findings)?.code ?? 'FINDING';
      if (fits <= now) {
        return { status: 'known', width, now, fits, findingCode: code, alreadyOver, trial: captureTrial };
      }
      const confirm = await probeExtra(fits - now);
      if (runBroken.value) {
        return { status: 'unknown', width, reason: RESTORE_REASON, trial: confirm.sample.trial };
      }
      return { status: 'known', width, now, fits, findingCode: code, alreadyOver, trial: confirm.sample.trial };
    }
    high += 1;
  }
  return { status: 'unknown', width, reason: 'No finding after 32 extra items.', trial: captureTrial };
}

function filterSlots(slots: CapacitySlot[], key?: string, nodeRef?: string, captureScopeValue?: string | null): CapacitySlot[] {
  let selected = slots.filter((slot) => slot.kind !== 'unbreakable-word');
  if (key) selected = selected.filter((slot) => slot.element.selector.includes(`data-anwc-key="${key}"`) || slot.id.includes(key));
  if (nodeRef) {
    const parsed = parseNodeRef(nodeRef);
    if (!parsed) {
      throw new CliError('INVALID_USAGE', `--node must be a capture-scoped ref (c_<8 hex>:n34).`, 'UNSCOPED_NODE_ID');
    }
    if (parsed.scope !== captureScopeValue) {
      throw new CliError('CAPTURE_STALE', `Node ref ${nodeRef} is from another capture.`, 'REF_FROM_OTHER_CAPTURE', { details: { refScope: parsed.scope, captureScope: captureScopeValue } });
    }
    selected = selected.filter((slot) => slot.element.nodeId === parsed.id || slot.id.endsWith(parsed.id));
  }
  return selected;
}

export async function capacityUrl(options: CapacityCommandOptions): Promise<CapacityResult> {
  const started = performance.now();
  let captureMs = 0;
  let measureMs = 0;
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    const session: InterventionSession = await openInterventionSession(opened.page);
    try {
      const initial = await snapshotPage(opened, options.inspect);
      captureMs += initial.timingsMs.capture;
      const slotsAll = discoverSlots(initial.nodes);
      const captureScopeValue = captureScope(createReport(initial).input.captureHash);
      const chosen = filterSlots(slotsAll, options.key, options.nodeRef, captureScopeValue);
      const runBroken = { value: false };
      const bySlot: CapacityResult['results'] = [];
      for (const slot of chosen) {
        const byWidth: CapacityWidthResult[] = [];
        for (const width of options.widths) {
          const widthStarted = performance.now();
          await opened.page.setViewportSize({ width, height: options.height });
          const snapshot = await snapshotPage(opened, options.inspect);
          const baseline = rawCaptureFromSnapshot(snapshot);
          const runner = new TrialRunner(opened.page, baseline, session);
          if (slot.kind === 'text') {
            byWidth.push(await measureTextCapacity(runner, slotEvidence(snapshot, slot.element.nodeId), slot, snapshot.nodes, width, null, runBroken));
          } else if (slot.kind === 'items') {
            byWidth.push(await measureItemCapacity(runner, slotEvidence(snapshot, slot.element.nodeId), slot, snapshot.nodes, snapshot.findings, width, runBroken));
          }
          measureMs += Math.round(performance.now() - widthStarted);
          if (runBroken.value) break;
        }
        bySlot.push({ slotId: slot.id, byWidth });
        if (runBroken.value) break;
      }
      // Unbreakable word rows for text slots that succeeded
      for (const slot of chosen.filter((entry): entry is CapacityTextSlot => entry.kind === 'text')) {
        const wordSlot: CapacityTextSlot = { ...slot, id: `word:${slot.id}`, kind: 'text' };
        const byWidth: CapacityWidthResult[] = [];
        for (const width of options.widths) {
          await opened.page.setViewportSize({ width, height: options.height });
          const snapshot = await snapshotPage(opened, options.inspect);
          const baseline = rawCaptureFromSnapshot(snapshot);
          const runner = new TrialRunner(opened.page, baseline, session);
          const letters = 'a';
          byWidth.push(await measureTextCapacity(runner, slotEvidence(snapshot, wordSlot.element.nodeId), wordSlot, snapshot.nodes, width, letters, runBroken));
          if (runBroken.value) break;
        }
        bySlot.push({ slotId: wordSlot.id, byWidth });
      }

      const flat = bySlot.flatMap((entry) => entry.byWidth);
      const summary = {
        slots: bySlot.length,
        known: flat.filter((entry) => entry.status === 'known').length,
        unknown: flat.filter((entry) => entry.status === 'unknown').length,
        nonMonotonic: flat.filter((entry) => entry.status === 'non-monotonic').length
      };
      const total = Math.round(performance.now() - started);
      return capacityResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'capacity',
        url: options.inspect.url,
        widths: options.widths,
        height: options.height,
        captureId: initial.captureId,
        captureScope: captureScopeValue,
        evidence: { settled: initial.readiness.settled, complete: initial.coverage.complete },
        slots: chosen,
        results: bySlot,
        summary,
        limitations: CAPACITY_LIMITATIONS,
        timingsMs: { capture: Math.round(captureMs), measure: Math.round(measureMs), total }
      });
    } finally {
      await closeInterventionSession(session);
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

export function capacityExitCode(result: CapacityResult): 0 | 3 {
  if (!result.evidence.settled || !result.evidence.complete) return 3;
  if (result.summary.unknown > 0 && result.results.some((entry) => entry.byWidth.some((row) => row.status === 'unknown' && row.reason.includes('restore')))) return 3;
  return 0;
}

export function formatCapacityText(result: CapacityResult): string {
  const header = `capacity  @${result.widths.join(' / @')}  (characters of the slot's own words unless noted; first finding past the limit)`;
  const lines = [header];
  if (!result.evidence.settled || !result.evidence.complete) {
    lines.push('EVIDENCE INCOMPLETE: the baseline capture was unsettled or incomplete.');
  }
  for (const row of result.results) {
    const slot = result.slots.find((entry) => entry.id === row.slotId) ?? result.slots[0];
    const label = row.slotId.startsWith('word:') ? 'longest unbreakable word' : slot?.element.label ?? row.slotId;
    const source = slot?.element.source;
    const sourceText = source ? `  ${source.file}:${source.line}:${source.column}` : '';
    const cols = row.byWidth.map((entry) => {
      if (entry.status === 'known') return entry.fits;
      if (entry.status === 'non-monotonic') return 'non-monotonic';
      return 'unknown';
    });
    const codes = row.byWidth.map((entry) => entry.status === 'known' ? entry.findingCode : entry.status.toUpperCase());
    const over = row.byWidth.some((entry) => entry.status === 'known' && entry.alreadyOver);
    lines.push(`  ${label}${sourceText}   ${cols.join(' / ')}     → ${codes.join(' / ')}${over ? '   already over at some widths' : ''}`);
  }
  lines.push('');
  lines.push('Limits: DOM edits only; monotonic search; restores must match the capture before each trial.');
  return lines.join('\n');
}