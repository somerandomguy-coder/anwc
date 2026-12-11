import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { inspectOptionsSchema, rawCaptureSchema, SWEEP_MAX_CAPTURES, contractCheckResultSchema, contractLearnResultSchema, layoutContractSchema } from '@anwc/protocol';
import type { ContractBrokenRelation, ContractCheckResult, ContractElementRef, ContractLearnResult, ContractRelationKind, LayoutContract, LayoutContractLine, Measurement } from '@anwc/protocol';
import { formatContractElement, formatContractLine, parseContractHeader, parseLayoutContractText, serializeLayoutContract } from '@anwc/protocol';
import type { Page } from 'playwright';
import { arrangement } from './align.js';
import { CliError } from './output.js';
import { capturePage, launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, unknownOption } from './page-session.js';
import { gridWidths, mergeWidthIntervals, sweepWidths, type WidthInterval, type WidthObservation } from './sweep-range.js';

const EXACT = 0.5;

export const CONTRACT_LIMITATIONS = [
  'Relations are inferred from one healthy build; a line a reviewer deletes is intentional, but accidental relations break on legitimate layout changes until removed.',
  'Elements match by author key first, then source site; unmatched elements are reported, never as broken relations.',
  'Not a repair verdict: only check --baseline grades a real edit.',
  'One URL and width axis; reload-only layout and unexplored states are not compared.',
  'left-aligned and same-row are emitted only for whole ranges between measured breakpoints.'
];

export interface ContractLearnOptions {
  inspect: ReturnType<typeof inspectOptionsSchema.parse>;
  from: number;
  to: number;
  step: number;
  height: number;
  output: string;
}

export interface ContractCheckOptions {
  inspect: ReturnType<typeof inspectOptionsSchema.parse>;
  from: number;
  to: number;
  step: number;
  height: number;
  contractFile: string;
}

function parseContractSweepArguments(arguments_: string[], subcommand: 'learn' | 'check', trailingArgIndex: number): {
  input: Record<string, unknown>; from: number; to: number; step: number; height: number; output: string | null;
} {
  if (arguments_[0] !== 'contract' || arguments_[1] !== subcommand || !arguments_[2] || arguments_[2].startsWith('-')) {
    throw new CliError('INVALID_USAGE', `Usage: anwc contract ${subcommand} URL [options]`, 'USAGE', {
      hint: subcommand === 'learn'
        ? "Run 'anwc contract learn http://127.0.0.1:4178/ --output layout.contract [--from 320 --to 1440]'."
        : "Run 'anwc contract check http://127.0.0.1:4178/ layout.contract [--from 320 --to 1440]'."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[2]) };
  let from = 320;
  let to = 1440;
  let step = 16;
  let height = 900;
  let output: string | null = null;
  for (let index = trailingArgIndex; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--from') from = positiveInteger(value, option);
    else if (option === '--to') to = positiveInteger(value, option);
    else if (option === '--step') step = positiveInteger(value, option);
    else if (option === '--height') height = positiveInteger(value, option);
    else if (option === '--output') output = value;
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else throw unknownOption(option);
  }
  if (from > to) throw new CliError('INVALID_USAGE', `--from (${from}) must not exceed --to (${to}).`, 'INVALID_OPTION_VALUE');
  if (gridWidths(from, to, step).length > SWEEP_MAX_CAPTURES / 2) {
    throw new CliError('INVALID_USAGE', `--step ${step} from ${from} to ${to} needs too many grid captures.`, 'INVALID_OPTION_VALUE');
  }
  return { input, from, to, step, height, output };
}

export function parseContractLearnArguments(arguments_: string[]): ContractLearnOptions {
  const { input, from, to, step, height, output } = parseContractSweepArguments(arguments_, 'learn', 3);
  if (!output) throw new CliError('INVALID_USAGE', 'contract learn requires --output FILE.', 'MISSING_OPTION');
  try {
    return { inspect: inspectOptionsSchema.parse({ ...input, viewport: { width: from, height } }), from, to, step, height, output };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

export function parseContractCheckArguments(arguments_: string[]): ContractCheckOptions {
  if (arguments_[0] !== 'contract' || arguments_[1] !== 'check' || !arguments_[2] || arguments_[2].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc contract check URL layout.contract [options]', 'USAGE');
  }
  const contractFile = arguments_[3];
  if (!contractFile || contractFile.startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'contract check needs a layout.contract path after the URL.', 'MISSING_ARGUMENT');
  }
  const { input, from, to, step, height } = parseContractSweepArguments(arguments_, 'check', 4);
  try {
    return { inspect: inspectOptionsSchema.parse({ ...input, viewport: { width: from, height } }), from, to, step, height, contractFile };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

export type ContractFrame = {
  state: string;
  width: number;
  settled: boolean;
  complete: boolean;
  nodes: Measurement[];
};

export function stampedVisible(node: Measurement): boolean {
  return node.siteId !== null && node.source !== null && node.box !== null && node.box.width > 0 && node.box.height > 0
    && node.render.cssHiddenReasons.length === 0 && !node.truncated;
}

export function interactive(node: Measurement): boolean {
  if (!stampedVisible(node)) return false;
  if (node.tag === 'button' || node.tag === 'a' || node.tag === 'input' || node.tag === 'select' || node.tag === 'textarea') return true;
  return node.role === 'button' || node.role === 'link';
}

export function elementRef(node: Measurement): ContractElementRef {
  if (!node.source) throw new Error('elementRef needs source');
  return {
    tag: node.tag,
    label: node.label.slice(0, 80),
    source: node.source,
    semanticKey: node.semanticKey
  };
}

function rectsOverlap(a: NonNullable<Measurement['box']>, b: NonNullable<Measurement['box']>): boolean {
  return a.x < b.x + b.width - EXACT && b.x < a.x + a.width - EXACT && a.y < b.y + b.height - EXACT && b.y < a.y + a.height - EXACT;
}

function insideBox(child: NonNullable<Measurement['box']>, parent: NonNullable<Measurement['box']>): boolean {
  return child.x >= parent.x - EXACT && child.y >= parent.y - EXACT
    && child.x + child.width <= parent.x + parent.width + EXACT
    && child.y + child.height <= parent.y + parent.height + EXACT;
}

function insideSlack(child: NonNullable<Measurement['box']>, parent: NonNullable<Measurement['box']>): number {
  const sides = [child.x - parent.x, parent.x + parent.width - (child.x + child.width), child.y - parent.y, parent.y + parent.height - (child.y + child.height)];
  return Math.max(0, ...sides.map((value) => -value));
}

function pointerReachable(node: Measurement): boolean {
  if (node.pointer.status === 'unknown') return false;
  return node.pointer.value.blocked === 0;
}

function inViewport(node: Measurement): boolean {
  if (node.viewport.status === 'unknown') return false;
  return node.viewport.value.boxFraction >= 1 - 1e-6;
}

function instancesBySite(nodes: Measurement[]): Map<string, Measurement[]> {
  const map = new Map<string, Measurement[]>();
  for (const node of nodes) {
    if (!node.siteId || !stampedVisible(node)) continue;
    map.set(node.siteId, [...(map.get(node.siteId) ?? []), node]);
  }
  return map;
}

function betweenBreakpoints(widths: number[], breakpoints: number[]): Array<{ from: number; to: number }> {
  const cuts = [widths[0]!, ...breakpoints.filter((width) => width > widths[0]! && width < widths[widths.length - 1]!), widths[widths.length - 1]!];
  const segments: Array<{ from: number; to: number }> = [];
  for (let index = 1; index < cuts.length; index += 1) {
    segments.push({ from: cuts[index - 1]!, to: cuts[index]! });
  }
  if (segments.length === 0 && widths.length > 0) segments.push({ from: widths[0]!, to: widths[widths.length - 1]! });
  return segments;
}

/**
 * Learning needs a settled frame where the relation holds. An incomplete frame (a page over the
 * node budget) still counts: every predicate needs its elements present and visible, and the runtime
 * marks the nearest captured ancestor of skipped nodes `truncated`, which `stampedVisible` excludes.
 */
function holdsForAllWidths(frames: ContractFrame[], predicate: (frame: ContractFrame) => boolean): boolean {
  return frames.length > 0 && frames.every((frame) => frame.settled && predicate(frame));
}

type FrameVerdict = 'ok' | 'fail' | 'unknown';

function failureRanges(frames: ContractFrame[], range: { from: number; to: number }, predicate: (frame: ContractFrame) => FrameVerdict): WidthInterval[] {
  const widths = [...new Set(frames.map((frame) => frame.width))].sort((a, b) => a - b).filter((width) => width >= range.from && width <= range.to);
  const failing: WidthInterval[] = [];
  let start: number | null = null;
  let last: number | null = null;
  const flush = () => {
    if (start !== null && last !== null) failing.push({ from: start, to: last });
    start = null;
    last = null;
  };
  for (const width of widths) {
    const slice = frames.filter((frame) => frame.width === width);
    const verdicts = slice.map(predicate);
    if (verdicts.length === 0 || verdicts.includes('unknown')) {
      // No trustworthy evidence at this width: neither broken nor clean, and it ends any open range.
      flush();
      continue;
    }
    if (verdicts.includes('fail')) {
      if (start === null) start = width;
      last = width;
    } else flush();
  }
  flush();
  return mergeWidthIntervals(failing);
}

export function inferLayoutRelations(frames: ContractFrame[], breakpoints: number[], fullRange: { from: number; to: number }): LayoutContractLine[] {
  const lines: LayoutContractLine[] = [];
  const defaultFrames = frames.filter((frame) => frame.state === 'default');
  if (defaultFrames.length === 0) return lines;

  const byWidth = new Map<number, ContractFrame[]>();
  for (const frame of defaultFrames) {
    byWidth.set(frame.width, [...(byWidth.get(frame.width) ?? []), frame]);
  }

  const nodesAt = (width: number) => byWidth.get(width)?.[0]?.nodes ?? [];
  const firstWidth = [...byWidth.keys()].sort((a, b) => a - b)[0]!;

  for (const node of nodesAt(firstWidth).filter(interactive)) {
    if (!node.semanticKey) continue;
    const ref = elementRef(node);
    const pick = (width: number) => nodesAt(width).find((candidate) => candidate.semanticKey === node.semanticKey) ?? null;
    const viewportOk = (width: number) => {
      const match = pick(width);
      return match ? inViewport(match) : false;
    };
    const reachableOk = (width: number) => {
      const match = pick(width);
      return match ? pointerReachable(match) : false;
    };
    if (holdsForAllWidths(defaultFrames, (frame) => viewportOk(frame.width))) {
      lines.push({ kind: 'stays-in-viewport', subjects: [ref], range: fullRange, state: 'default' });
    }
    if (holdsForAllWidths(defaultFrames, (frame) => reachableOk(frame.width))) {
      lines.push({ kind: 'stays-reachable', subjects: [ref], range: fullRange, state: 'default' });
    }
  }

  for (const width of [...byWidth.keys()].sort((a, b) => a - b)) {
    const nodes = nodesAt(width);
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    for (const child of nodes.filter(stampedVisible)) {
      if (!child.semanticKey && !uniqueAtAllWidths(defaultFrames, width, nodes, child)) continue;
      if (!child.parentNodeId) continue;
      const parent = byId.get(child.parentNodeId);
      if (!parent || !stampedVisible(parent)) continue;
      const holds = holdsForAllWidths(defaultFrames, (frame) => {
        const current = nodesAt(frame.width);
        const left = child.semanticKey
          ? current.find((node) => node.semanticKey === child.semanticKey)
          : current.filter((node) => node.siteId === child.siteId).length === 1 ? current.find((node) => node.siteId === child.siteId) : undefined;
        const par = left?.parentNodeId ? current.find((node) => node.nodeId === left.parentNodeId) : null;
        return Boolean(left?.box && par?.box && stampedVisible(left) && stampedVisible(par) && insideBox(left.box, par.box));
      });
      if (!holds) continue;
      // Dedupe by author key, else by source site: unkeyed elements all have semanticKey null.
      const identity = child.semanticKey ?? child.siteId;
      if (lines.some((line) => line.kind === 'inside' && (line.subjects[0]?.semanticKey ?? line.subjects[0]?.source.siteId) === identity)) continue;
      lines.push({
        kind: 'inside',
        subjects: [elementRef(child)],
        parent: elementRef(parent),
        range: fullRange,
        state: 'default'
      });
    }
  }

  for (const width of [...byWidth.keys()].sort((a, b) => a - b)) {
    const nodes = nodesAt(width);
    const byParent = new Map<string, Measurement[]>();
    for (const node of nodes.filter(interactive)) {
      if (!node.parentNodeId) continue;
      byParent.set(node.parentNodeId, [...(byParent.get(node.parentNodeId) ?? []), node]);
    }
    for (const siblings of byParent.values()) {
      if (siblings.length < 2) continue;
      for (let i = 0; i < siblings.length; i += 1) {
        for (let j = i + 1; j < siblings.length; j += 1) {
          const a = siblings[i]!;
          const b = siblings[j]!;
          const key = [a.semanticKey ?? a.siteId, b.semanticKey ?? b.siteId].sort().join('|');
          if (lines.some((line) => line.kind === 'no-overlap' && line.subjects.map((ref) => ref.semanticKey ?? ref.source.siteId).sort().join('|') === key)) continue;
          const holds = holdsForAllWidths(defaultFrames, (frame) => {
            const current = nodesAt(frame.width);
            const left = current.find((node) => node.semanticKey === a.semanticKey) ?? current.find((node) => node.siteId === a.siteId);
            const right = current.find((node) => node.semanticKey === b.semanticKey) ?? current.find((node) => node.siteId === b.siteId);
            return Boolean(left?.box && right?.box && !rectsOverlap(left.box, right.box));
          });
          if (holds) lines.push({ kind: 'no-overlap', subjects: [elementRef(a), elementRef(b)], range: fullRange, state: 'default' });
        }
      }
    }
  }

  const siteGroups = instancesBySite(nodesAt(firstWidth));
  for (const group of siteGroups.values()) {
    if (group.length < 2 || new Set(group.map((node) => node.tag)).size !== 1) continue;
    const ref = elementRef(group[0]!);
    ref.instanceCount = group.length;
    const widthEqual = holdsForAllWidths(defaultFrames, (frame) => {
      const inst = instancesBySite(nodesAt(frame.width)).get(group[0]!.siteId!) ?? [];
      if (inst.length !== group.length) return false;
      const widths = inst.map((node) => node.box?.width ?? -1);
      return widths.every((value) => Math.abs(value - widths[0]!) <= EXACT);
    });
    if (widthEqual) lines.push({ kind: 'equal-width', subjects: [{ ...ref, instanceCount: group.length }], range: fullRange, state: 'default' });

    const sameParent = group.every((node) => node.parentNodeId === group[0]!.parentNodeId);
    const ordered = [...group].sort((a, b) => (a.box?.x ?? 0) - (b.box?.x ?? 0));
    if (sameParent && ordered.length >= 3 && arrangement(ordered) === 'row') {
      const gapsEqual = holdsForAllWidths(defaultFrames, (frame) => {
        const inst = [...(instancesBySite(nodesAt(frame.width)).get(group[0]!.siteId!) ?? [])].sort((a, b) => (a.box?.x ?? 0) - (b.box?.x ?? 0));
        if (inst.length !== group.length) return false;
        const gaps = inst.slice(1).map((node, index) => node.box!.x - (inst[index]!.box!.x + inst[index]!.box!.width));
        return gaps.every((gap) => Math.abs(gap - gaps[0]!) <= EXACT);
      });
      if (gapsEqual) lines.push({ kind: 'equal-gap', subjects: [{ ...ref, tag: ref.tag, instanceCount: group.length }], range: fullRange, state: 'default' });
    }
  }

  for (const group of siteGroups.values()) {
    if (group.length < 2 || new Set(group.map((node) => node.tag)).size !== 1) continue;
    const ref = elementRef(group[0]!);
    const leftAligned = holdsForAllWidths(defaultFrames, (frame) => {
      const inst = instancesBySite(nodesAt(frame.width)).get(group[0]!.siteId!) ?? [];
      if (inst.length !== group.length) return false;
      const xs = inst.map((node) => node.box?.x ?? NaN);
      return xs.every((value) => Math.abs(value - xs[0]!) <= EXACT);
    });
    const sameRow = holdsForAllWidths(defaultFrames, (frame) => {
      const inst = instancesBySite(nodesAt(frame.width)).get(group[0]!.siteId!) ?? [];
      if (inst.length !== group.length) return false;
      const ys = inst.map((node) => node.box?.y ?? NaN);
      return ys.every((value) => Math.abs(value - ys[0]!) <= EXACT);
    });
    if (leftAligned) lines.push({ kind: 'left-aligned', subjects: [{ ...ref, instanceCount: group.length }], range: fullRange, state: 'default' });
    if (sameRow) lines.push({ kind: 'same-row', subjects: [{ ...ref, instanceCount: group.length }], range: fullRange, state: 'default' });
  }

  return uniqueLines(lines).sort((a, b) => a.kind.localeCompare(b.kind) || a.range.from - b.range.from);
}

export function matchContractElement(ref: ContractElementRef, nodes: Measurement[]): Measurement[] {
  if (ref.semanticKey) {
    const keyed = nodes.filter((node) => node.semanticKey === ref.semanticKey);
    if (keyed.length > 0) return keyed;
  }
  const bySource = nodes.filter((node) => node.source && node.source.line === ref.source.line && node.source.column === ref.source.column
    && basename(node.source.file) === basename(ref.source.file) && node.tag === ref.tag);
  if (ref.instanceCount !== undefined && ref.instanceCount > 1) return bySource;
  return bySource.length === 1 ? bySource : [];
}

/** Whether every element the relation reads was captured whole in this frame (see holdsForAllWidths). */
export function relationCaptured(line: LayoutContractLine, frame: ContractFrame): boolean {
  for (const ref of line.subjects) {
    const matches = matchContractElement(ref, frame.nodes);
    if (matches.length !== (ref.instanceCount ?? 1) || matches.some((node) => node.truncated)) return false;
    if (line.kind === 'inside') {
      const parent = frame.nodes.find((node) => node.nodeId === matches[0]!.parentNodeId);
      if (!parent || parent.truncated) return false;
    }
  }
  return true;
}

/** `unknown` when the frame is unsettled, or incomplete and missing part of this relation. */
export function relationVerdict(line: LayoutContractLine, frame: ContractFrame): FrameVerdict {
  if (!frame.settled) return 'unknown';
  if (!frame.complete && !relationCaptured(line, frame)) return 'unknown';
  return evaluateRelation(line, frame).ok ? 'ok' : 'fail';
}

function evaluateRelation(line: LayoutContractLine, frame: ContractFrame): { ok: boolean; message?: string } {
  const nodes = frame.nodes;
  const kind = line.kind;
  if (kind === 'stays-in-viewport') {
    const matches = matchContractElement(line.subjects[0]!, nodes);
    if (matches.length !== 1) return { ok: false, message: 'unmatched element' };
    return { ok: inViewport(matches[0]!), message: 'outside viewport' };
  }
  if (kind === 'stays-reachable') {
    const matches = matchContractElement(line.subjects[0]!, nodes);
    if (matches.length !== 1) return { ok: false, message: 'unmatched element' };
    return { ok: pointerReachable(matches[0]!), message: 'pointer samples blocked' };
  }
  if (kind === 'inside') {
    const childMatches = matchContractElement(line.subjects[0]!, nodes);
    if (childMatches.length !== 1) return { ok: false, message: 'unmatched element' };
    const child = childMatches[0]!;
    const parent = child.parentNodeId ? nodes.find((node) => node.nodeId === child.parentNodeId) ?? null : null;
    if (!parent) return { ok: false, message: 'unmatched parent' };
    if (!child.box || !parent.box) return { ok: false, message: 'no box' };
    const slack = insideSlack(child.box, parent.box);
    return { ok: slack <= EXACT, message: `leaves .${parent.tag} ${basename(parent.source!.file)}:${parent.source!.line}:${parent.source!.column} by up to ${slack.toFixed(1)} px` };
  }
  if (kind === 'no-overlap') {
    const left = matchContractElement(line.subjects[0]!, nodes);
    const right = matchContractElement(line.subjects[1]!, nodes);
    if (left.length !== 1 || right.length !== 1) return { ok: false, message: 'unmatched element' };
    if (!left[0]!.box || !right[0]!.box) return { ok: false, message: 'no box' };
    return { ok: !rectsOverlap(left[0]!.box, right[0]!.box), message: 'interactive siblings overlap' };
  }
  if (kind === 'equal-width' || kind === 'equal-gap' || kind === 'left-aligned' || kind === 'same-row') {
    const ref = line.subjects[0]!;
    const inst = matchContractElement(ref, nodes);
    const expected = ref.instanceCount ?? inst.length;
    if (inst.length !== expected) return { ok: false, message: `expected ${expected} instances, saw ${inst.length}` };
    if (kind === 'equal-width') {
      const widths = inst.map((node) => node.box?.width ?? -1);
      const spread = Math.max(...widths) - Math.min(...widths);
      return { ok: spread <= EXACT, message: `width spread ${spread.toFixed(1)} px` };
    }
    if (kind === 'left-aligned') {
      const xs = inst.map((node) => node.box?.x ?? NaN);
      const spread = Math.max(...xs) - Math.min(...xs);
      return { ok: spread <= EXACT, message: `left edge spread ${spread.toFixed(1)} px` };
    }
    if (kind === 'same-row') {
      const ys = inst.map((node) => node.box?.y ?? NaN);
      const spread = Math.max(...ys) - Math.min(...ys);
      return { ok: spread <= EXACT, message: `top edge spread ${spread.toFixed(1)} px` };
    }
    const ordered = [...inst].sort((a, b) => (a.box?.x ?? 0) - (b.box?.x ?? 0));
    const gaps = ordered.slice(1).map((node, index) => node.box!.x - (ordered[index]!.box!.x + ordered[index]!.box!.width));
    const spread = Math.max(...gaps) - Math.min(...gaps);
    return { ok: spread <= EXACT, message: `gap spread ${spread.toFixed(1)} px` };
  }
  return { ok: true };
}

export function checkLayoutContract(contract: LayoutContract, frames: ContractFrame[]): { broken: ContractBrokenRelation[]; unmatched: ContractCheckResult['unmatched'] } {
  const broken: ContractBrokenRelation[] = [];
  const unmatched: ContractCheckResult['unmatched'] = [];
  const seen = new Set<string>();
  for (const line of contract.lines) {
    let lineResolvable = true;
    for (const ref of [...line.subjects, ...(line.parent && line.kind !== 'inside' ? [line.parent] : [])]) {
      const key = ref.semanticKey ?? `${ref.source.file}:${ref.source.line}:${ref.source.column}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const anyFrame = frames.find((frame) => frame.state === line.state);
      if (!anyFrame) continue;
      const matches = matchContractElement(ref, anyFrame.nodes);
      const need = ref.instanceCount ?? 1;
      if (matches.length !== need) {
        unmatched.push({ ref, reason: ref.semanticKey ? 'not-in-page' : 'missing-semantic-key-and-site' });
        lineResolvable = false;
      }
    }
  if (!lineResolvable) continue;
    const slice = frames.filter((frame) => frame.state === line.state);
    const ranges = failureRanges(slice, line.range, (frame) => relationVerdict(line, frame));
    if (ranges.length === 0) continue;
    const sample = evaluateRelation(line, slice.find((frame) => frame.width === ranges[0]!.from) ?? slice[0]!);
    broken.push({
      kind: line.kind,
      line,
      ranges,
      message: sample.message ?? line.kind,
      state: line.state
    });
  }
  return { broken, unmatched };
}

async function collectFrames(
  page: Page,
  options: { inspect: ContractLearnOptions['inspect']; from: number; to: number; step: number; height: number },
  cspViolations: string[]
): Promise<{ frames: ContractFrame[]; observed: Map<number, WidthObservation>; captureTime: number; captures: number }> {
  let captureTime = 0;
  let captures = 0;
  const measure = async (width: number): Promise<WidthObservation> => {
    const begun = performance.now();
    await page.setViewportSize({ width, height: options.height });
    const raw = rawCaptureSchema.parse(await capturePage(page, options.inspect, cspViolations));
    captureTime += performance.now() - begun;
    captures += 1;
    return { width, settled: raw.readiness.settled, complete: raw.coverage.complete, findings: new Map(), media: new Map() };
  };
  const observed = await sweepWidths(options.from, options.to, options.step, measure);
  const frames: ContractFrame[] = [];
  for (const [width, observation] of observed) {
    await page.setViewportSize({ width, height: options.height });
    const raw = rawCaptureSchema.parse(await capturePage(page, options.inspect, cspViolations));
    frames.push({ state: 'default', width, settled: observation.settled, complete: observation.complete, nodes: raw.nodes });
  }
  return { frames, observed, captureTime, captures };
}

function lineKey(line: LayoutContractLine): string {
  const subject = line.subjects.map((ref) => ref.semanticKey ?? `${ref.source.file}:${ref.source.line}:${ref.source.column}`).join('|');
  const parent = line.parent ? line.parent.semanticKey ?? `${line.parent.source.file}:${line.parent.source.line}` : '';
  return `${line.kind}|${subject}|${parent}|${line.range.from}-${line.range.to}`;
}

function uniqueLines(lines: LayoutContractLine[]): LayoutContractLine[] {
  const seen = new Set<string>();
  return lines.filter((line) => {
    const key = lineKey(line);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function uniqueAtAllWidths(frames: ContractFrame[], width: number, nodes: Measurement[], node: Measurement): boolean {
  const matches = frames.every((frame) => {
    const current = nodesAtWidth(frames, frame.width);
    const list = node.semanticKey
      ? current.filter((candidate) => candidate.semanticKey === node.semanticKey)
      : current.filter((candidate) => candidate.siteId === node.siteId);
    return list.length === 1;
  });
  return matches;
}

function nodesAtWidth(frames: ContractFrame[], width: number): Measurement[] {
  return frames.find((frame) => frame.width === width)?.nodes ?? [];
}

export async function contractLearnUrl(options: ContractLearnOptions): Promise<ContractLearnResult> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      const { frames, observed, captureTime, captures } = await collectFrames(opened.page, options, opened.cspViolations);
      const evidenceComplete = frames.every((frame) => frame.settled && frame.complete);
      const lines = inferLayoutRelations(frames, [], { from: options.from, to: options.to });
      const contract = layoutContractSchema.parse({
        schemaVersion: '0.1',
        kind: 'layout-contract',
        learnedFrom: options.inspect.url,
        learnedAt: new Date().toISOString(),
        range: { from: options.from, to: options.to },
        step: options.step,
        height: options.height,
        states: ['default'],
        lines
      });
      await writeFile(options.output, serializeLayoutContract(contract), 'utf8');
      return contractLearnResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'contract-learn',
        url: options.inspect.url,
        contract,
        summary: { relations: lines.length, states: 1, measuredWidths: frames.length, evidenceComplete },
        limitations: CONTRACT_LIMITATIONS,
        timingsMs: { total: Math.round(performance.now() - started), perCaptureMean: Math.round(captureTime / Math.max(1, captures)) }
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

export async function contractCheckUrl(options: ContractCheckOptions): Promise<ContractCheckResult> {
  const started = performance.now();
  const rawText = await readFile(options.contractFile, 'utf8');
  const header = parseContractHeader(rawText);
  const sweep = {
    ...options,
    from: header.range?.from ?? options.from,
    to: header.range?.to ?? options.to
  };
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, sweep.inspect);
    try {
      const { frames, captureTime, captures } = await collectFrames(opened.page, sweep, opened.cspViolations);
      const contract = parseLayoutContractText(rawText, {
        schemaVersion: '0.1',
        kind: 'layout-contract',
        learnedFrom: header.learnedFrom ?? options.inspect.url,
        learnedAt: new Date().toISOString(),
        range: { from: sweep.from, to: sweep.to },
        step: options.step,
        height: options.height,
        states: ['default']
      });
      const { broken, unmatched } = checkLayoutContract(contract, frames);
      const evidenceComplete = frames.every((frame) => frame.settled && frame.complete);
      return contractCheckResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'contract-check',
        url: options.inspect.url,
        contractFile: options.contractFile,
        contract,
        broken,
        unmatched,
        summary: { relations: contract.lines.length, broken: broken.length, unmatched: unmatched.length, evidenceComplete },
        limitations: CONTRACT_LIMITATIONS,
        timingsMs: { total: Math.round(performance.now() - started), perCaptureMean: Math.round(captureTime / Math.max(1, captures)) }
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

export function contractExitCode(result: ContractLearnResult | ContractCheckResult): 0 | 3 {
  return result.summary.evidenceComplete ? 0 : 3;
}

export function formatContractLearnText(result: ContractLearnResult): string {
  const lines = [`contract learn ${result.url} | ${result.summary.relations} relation${result.summary.relations === 1 ? '' : 's'} | ${result.summary.measuredWidths} widths`];
  if (!result.summary.evidenceComplete) lines.push('EVIDENCE INCOMPLETE: at least one width was unsettled or incomplete.');
  for (const relation of result.contract.lines.slice(0, 12)) lines.push(`  ${formatContractLine(relation)}`);
  if (result.contract.lines.length > 12) lines.push(`  ... ${result.contract.lines.length - 12} more`);
  return lines.join('\n');
}

export function formatContractCheckText(result: ContractCheckResult): string {
  const lines = [`contract check ${result.url} | ${result.summary.broken} broken | ${result.summary.unmatched} unmatched`];
  if (!result.summary.evidenceComplete) lines.push('EVIDENCE INCOMPLETE: at least one width was unsettled or incomplete.');
  for (const entry of result.broken) {
    const rangeText = entry.ranges.map((range) => `${range.from}\u2013${range.to}`).join(', ');
    lines.push(`${entry.kind}: ${entry.message} at ${rangeText} px`);
  }
  for (const entry of result.unmatched) lines.push(`unmatched: ${formatContractElement(entry.ref)} (${entry.reason})`);
  return lines.join('\n');
}