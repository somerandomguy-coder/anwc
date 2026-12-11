import type { ExplainElement, Finding, Measurement, SweepBreakpoint, SweepEdge, SweepFinding, SweepRange } from '@anwc/protocol';

/**
 * Axis-neutral sweep grid and bisection shared by `anwc sweep` on every `--axis`:
 * viewport width (px), document scrollY (px), or root font-size (percent). Each capture is keyed
 * by its position along the axis in `WidthObservation.width`; `measuredWidths` in Sweep 0.2 uses
 * the same numbers regardless of axis.
 */

/** The coarse grid: `from`, every `step` after it, and always `to`. */
export function gridWidths(from: number, to: number, step: number): number[] {
  const widths: number[] = [];
  for (let width = from; width < to; width += step) widths.push(width);
  widths.push(to);
  return widths;
}

/** What one position along the sweep axis showed: findings by identity key, or nothing usable. */
export type WidthObservation = {
  /** Position on the axis: viewport width, scrollY, or root font-size percent (field name kept for Sweep 0.1 readers). */
  width: number;
  settled: boolean;
  complete: boolean;
  findings: Map<string, { finding: Finding; node: Measurement | undefined }>;
  /** Media query text -> whether it matched at this width. */
  media: Map<string, boolean>;
  /**
   * Nodes the capture measured in full (present and not truncated). Only needed when the capture
   * is incomplete: there, a finding's absence counts only for a node in this set.
   */
  inspected?: Set<string>;
  /** Layout boxes for movement comparison (`try` only; optional elsewhere). */
  boxes?: Map<string, { x: number; y: number; width: number; height: number }>;
};

/** What one width says about one finding key. */
export type KeyEvidence = 'present' | 'absent' | 'unknown';

/**
 * Presence needs a settled capture. Absence needs a settled capture that measured the finding's
 * node: every node when the capture is complete, otherwise only the nodes in `inspected`. An
 * incomplete capture (for example one that hit the node budget on a large page) still proves the
 * findings it reports; it just cannot prove the others away.
 */
export function evidenceFor(observation: WidthObservation | undefined, key: string): KeyEvidence {
  if (!observation || !observation.settled) return 'unknown';
  if (observation.findings.has(key)) return 'present';
  if (observation.complete) return 'absent';
  const nodeId = key.split('|node:')[1];
  return nodeId !== undefined && observation.inspected?.has(nodeId) === true ? 'absent' : 'unknown';
}

/** True when some finding is measured present at one width and measured absent at the other. */
function measuredDifference(a: WidthObservation, b: WidthObservation): boolean {
  for (const key of new Set([...a.findings.keys(), ...b.findings.keys()])) {
    const left = evidenceFor(a, key);
    const right = evidenceFor(b, key);
    if (left !== 'unknown' && right !== 'unknown' && left !== right) return true;
  }
  return false;
}

/**
 * Measures the grid, then bisects every interval whose two ends show different findings until
 * each change is between two neighbouring widths. Only a measured difference (present at one end,
 * measured absent at the other) is refined; an unsettled width, or one that did not measure the
 * finding's node, stops refinement, so the edges next to it stay inexact.
 */
export async function sweepWidths(from: number, to: number, step: number, measure: (width: number) => Promise<WidthObservation>): Promise<Map<number, WidthObservation>> {
  const observed = new Map<number, WidthObservation>();
  const at = async (width: number) => {
    const existing = observed.get(width);
    if (existing) return existing;
    const next = await measure(width);
    observed.set(width, next);
    return next;
  };
  const grid = gridWidths(from, to, step);
  for (const width of grid) await at(width);
  const bisect = async (low: number, high: number): Promise<void> => {
    if (high - low <= 1) return;
    const a = observed.get(low)!;
    const b = observed.get(high)!;
    if (!measuredDifference(a, b)) return;
    const middle = Math.floor((low + high) / 2);
    await at(middle);
    await bisect(low, middle);
    await bisect(middle, high);
  };
  for (let index = 1; index < grid.length; index += 1) await bisect(grid[index - 1]!, grid[index]!);
  return observed;
}

/**
 * Every width where a media condition's match differs from the width just below it. Between two
 * measured widths that disagree, the change is narrowed by bisection with `probe`, which only
 * resizes and asks `matchMedia` (no capture), so it costs a few milliseconds per step.
 */
export async function mediaChanges(observed: Map<number, WidthObservation>, probe: (width: number) => Promise<Map<string, boolean>>): Promise<Map<string, number[]>> {
  const known = new Map<number, Map<string, boolean>>([...observed.values()].map((observation) => [observation.width, observation.media]));
  const at = async (width: number) => {
    const existing = known.get(width);
    if (existing) return existing;
    const next = await probe(width);
    known.set(width, next);
    return next;
  };
  const widths = [...observed.keys()].sort((a, b) => a - b);
  const changes = new Map<string, number[]>();
  for (let index = 1; index < widths.length; index += 1) {
    const lowWidth = widths[index - 1]!;
    const highWidth = widths[index]!;
    for (const [query, matchesLow] of known.get(lowWidth)!) {
      const matchesHigh = known.get(highWidth)!.get(query);
      if (matchesHigh === undefined || matchesHigh === matchesLow) continue;
      let low = lowWidth;
      let high = highWidth;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if ((await at(middle)).get(query) === matchesLow) low = middle;
        else high = middle;
      }
      changes.set(query, [...(changes.get(query) ?? []), high]);
    }
  }
  return changes;
}

export function magnitude(finding: Finding, node: Measurement | undefined): { measure: string; value: number } | null {
  const evidence = finding.evidence;
  switch (evidence.kind) {
    case 'horizontal-overflow': return { measure: 'px of horizontal overflow', value: Math.round(evidence.scrollWidth - evidence.clientWidth) };
    case 'clipped-by-ancestor': return { measure: 'percent of the box clipped', value: Math.round((1 - evidence.boxFraction) * 100) };
    case 'text-clipped': return { measure: 'clipped text fragment(s)', value: evidence.clippedFragmentCount };
    case 'text-line-budget-exceeded': return { measure: 'lines over budget', value: evidence.observedLines - evidence.maxLines };
    case 'pointer-blocked': return { measure: `of ${evidence.tested} tap samples blocked`, value: evidence.blocked };
    default: return node?.viewport.status === 'known' ? { measure: '% of the box outside the viewport', value: Math.round((1 - node.viewport.value.boxFraction) * 100) } : null;
  }
}

function elementFrom(node: Measurement | undefined, nodeId: string): ExplainElement {
  if (!node) return { nodeId, tag: 'unknown', selector: nodeId, label: '', source: null };
  const key = node.semanticKey ? `[data-anwc-key="${node.semanticKey}"]` : '';
  return { nodeId: node.nodeId, tag: node.tag, selector: `${node.tag}${key}`, label: node.label.slice(0, 60), source: node.source };
}

const SEVERITY_RANK = { info: 0, warning: 1, error: 2 } as const;

/** Builds per-finding ranges from the measured widths. Pure: everything comes from `observed`. */
export function buildSweepFindings(observed: Map<number, WidthObservation>, breakpoints: SweepBreakpoint[]): SweepFinding[] {
  const widths = [...observed.keys()].sort((a, b) => a - b);
  const keys = new Set<string>();
  for (const observation of observed.values()) if (observation.settled) for (const key of observation.findings.keys()) keys.add(key);
  const breakpointAt = (width: number) => breakpoints.find((breakpoint) => breakpoint.changesAt === width) ?? null;
  const findings: SweepFinding[] = [];
  for (const key of [...keys].sort()) {
    const ranges: SweepRange[] = [];
    let start: number | null = null;
    let last: number | null = null;
    let worst: SweepFinding['worst'] = null;
    let severity: Finding['severity'] = 'info';
    let latest: { finding: Finding; node: Measurement | undefined } | undefined;
    let presentAt = 0;
    const edge = (width: number, outside: number | null, side: 'start' | 'end'): SweepEdge => {
      const neighbour = outside === null ? undefined : observed.get(outside);
      const exact = outside !== null && Math.abs(outside - width) === 1 && evidenceFor(neighbour, key) === 'absent';
      const changesAt = side === 'start' ? width : outside;
      return { width, outside, exact, breakpoint: exact && changesAt !== null ? breakpointAt(changesAt) : null };
    };
    const close = (index: number) => {
      if (start === null || last === null) return;
      const before = widths[widths.indexOf(start) - 1] ?? null;
      const after = widths[index] ?? null;
      ranges.push({ from: start, to: last, start: edge(start, before, 'start'), end: edge(last, after, 'end') });
      start = null;
      last = null;
    };
    widths.forEach((width, index) => {
      const observation = observed.get(width)!;
      const entry = evidenceFor(observation, key) === 'present' ? observation.findings.get(key) : undefined;
      if (!entry) { close(index); return; }
      presentAt += 1;
      latest = entry;
      if (SEVERITY_RANK[entry.finding.severity] > SEVERITY_RANK[severity]) severity = entry.finding.severity;
      const size = magnitude(entry.finding, entry.node);
      if (size && (!worst || size.value > worst.value)) worst = { width, ...size };
      if (start === null) start = width;
      last = width;
    });
    close(widths.length);
    const shown = latest as { finding: Finding; node: Measurement | undefined } | undefined;
    if (!shown || ranges.length === 0) continue;
    findings.push({
      key, code: shown.finding.code, severity, target: elementFrom(shown.node, shown.finding.nodeId), ranges, presentAt, worst, message: shown.finding.message
    });
  }
  return findings.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.ranges[0]!.from - b.ranges[0]!.from || a.key.localeCompare(b.key));
}

// --- Width-interval helpers shared by `try` (and future contract check). ---

export type WidthInterval = { from: number; to: number };

export function mergeWidthIntervals(intervals: WidthInterval[]): WidthInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: WidthInterval[] = [{ ...sorted[0]! }];
  for (let index = 1; index < sorted.length; index += 1) {
    const current = sorted[index]!;
    const last = merged[merged.length - 1]!;
    if (current.from <= last.to + 1) last.to = Math.max(last.to, current.to);
    else merged.push({ ...current });
  }
  return merged;
}

export function subtractWidthIntervals(base: WidthInterval[], remove: WidthInterval[]): WidthInterval[] {
  let parts = mergeWidthIntervals(base);
  for (const gap of mergeWidthIntervals(remove)) {
    const next: WidthInterval[] = [];
    for (const part of parts) {
      if (gap.to < part.from || gap.from > part.to) { next.push(part); continue; }
      if (gap.from > part.from) next.push({ from: part.from, to: gap.from - 1 });
      if (gap.to < part.to) next.push({ from: gap.to + 1, to: part.to });
    }
    parts = next;
  }
  return parts;
}

export function intersectWidthIntervals(a: WidthInterval[], b: WidthInterval[]): WidthInterval[] {
  const out: WidthInterval[] = [];
  for (const left of mergeWidthIntervals(a)) {
    for (const right of mergeWidthIntervals(b)) {
      const from = Math.max(left.from, right.from);
      const to = Math.min(left.to, right.to);
      if (from <= to) out.push({ from, to });
    }
  }
  return mergeWidthIntervals(out);
}

function intervalsFromFinding(finding: SweepFinding | undefined): WidthInterval[] {
  return finding?.ranges.map((range) => ({ from: range.from, to: range.to })) ?? [];
}

export type TryFindingDelta = {
  key: string;
  code: string;
  severity: Finding['severity'];
  target: ExplainElement;
  ranges: WidthInterval[];
  message: string;
};

/** Compare two sweep finding lists into resolved, introduced and unchanged width ranges. */
export function compareTryFindings(before: SweepFinding[], after: SweepFinding[]): {
  resolved: TryFindingDelta[];
  introduced: TryFindingDelta[];
  unchanged: TryFindingDelta[];
} {
  const keys = new Set([...before.map((finding) => finding.key), ...after.map((finding) => finding.key)]);
  const resolved: TryFindingDelta[] = [];
  const introduced: TryFindingDelta[] = [];
  const unchanged: TryFindingDelta[] = [];
  for (const key of [...keys].sort()) {
    const left = before.find((finding) => finding.key === key);
    const right = after.find((finding) => finding.key === key);
    const leftRanges = intervalsFromFinding(left);
    const rightRanges = intervalsFromFinding(right);
    const base = left ?? right!;
    const push = (bucket: TryFindingDelta[], ranges: WidthInterval[]) => {
      if (ranges.length === 0) return;
      bucket.push({ key, code: base.code, severity: base.severity, target: base.target, ranges: mergeWidthIntervals(ranges), message: base.message });
    };
    push(resolved, subtractWidthIntervals(leftRanges, rightRanges));
    push(introduced, subtractWidthIntervals(rightRanges, leftRanges));
    push(unchanged, intersectWidthIntervals(leftRanges, rightRanges));
  }
  return { resolved, introduced, unchanged };
}

export type TryMovement = {
  nodeId: string;
  target: ExplainElement;
  ranges: WidthInterval[];
  deltaWidthPx: number;
  deltaHeightPx: number;
  description: string;
};

const MOVEMENT_THRESHOLD_PX = 1;

function boxDelta(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }): { moved: boolean; deltaWidth: number; deltaHeight: number } {
  const deltaWidth = Math.round(b.width - a.width);
  const deltaHeight = Math.round(b.height - a.height);
  const moved = Math.abs(b.x - a.x) > MOVEMENT_THRESHOLD_PX || Math.abs(b.y - a.y) > MOVEMENT_THRESHOLD_PX
    || Math.abs(deltaWidth) > MOVEMENT_THRESHOLD_PX || Math.abs(deltaHeight) > MOVEMENT_THRESHOLD_PX;
  return { moved, deltaWidth, deltaHeight };
}

/** Elements whose layout box changed more than 1 px between before and after sweeps. */
export function compareTryMovement(
  before: Map<number, WidthObservation>,
  after: Map<number, WidthObservation>,
  nodeCatalog: Map<string, ExplainElement>
): TryMovement[] {
  const widths = [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a - b);
  const nodeIds = new Set<string>();
  for (const width of widths) {
    for (const id of before.get(width)?.boxes?.keys() ?? []) nodeIds.add(id);
    for (const id of after.get(width)?.boxes?.keys() ?? []) nodeIds.add(id);
  }
  const movements: TryMovement[] = [];
  for (const nodeId of [...nodeIds].sort()) {
    const widthMoves: Array<{ width: number; deltaWidth: number; deltaHeight: number }> = [];
    let target: ExplainElement | null = null;
    for (const width of widths) {
      const left = before.get(width)?.boxes?.get(nodeId);
      const right = after.get(width)?.boxes?.get(nodeId);
      if (!left || !right) continue;
      const delta = boxDelta(left, right);
      if (!delta.moved) continue;
      widthMoves.push({ width, deltaWidth: delta.deltaWidth, deltaHeight: delta.deltaHeight });
      if (!target) target = nodeCatalog.get(nodeId) ?? elementFrom(undefined, nodeId);
    }
    if (widthMoves.length === 0) continue;
    let start = widthMoves[0]!.width;
    let last = widthMoves[0]!.width;
    let maxWidth = Math.abs(widthMoves[0]!.deltaWidth);
    let maxHeight = Math.abs(widthMoves[0]!.deltaHeight);
    let signWidth = widthMoves[0]!.deltaWidth;
    let signHeight = widthMoves[0]!.deltaHeight;
    const ranges: WidthInterval[] = [];
    const flush = () => {
      ranges.push({ from: start, to: last });
      start = last;
    };
    for (let index = 1; index < widthMoves.length; index += 1) {
      const entry = widthMoves[index]!;
      if (entry.width === last + 1) {
        last = entry.width;
        if (Math.abs(entry.deltaWidth) > maxWidth) { maxWidth = Math.abs(entry.deltaWidth); signWidth = entry.deltaWidth; }
        if (Math.abs(entry.deltaHeight) > maxHeight) { maxHeight = Math.abs(entry.deltaHeight); signHeight = entry.deltaHeight; }
      } else {
        flush();
        start = entry.width;
        last = entry.width;
        maxWidth = Math.abs(entry.deltaWidth);
        maxHeight = Math.abs(entry.deltaHeight);
        signWidth = entry.deltaWidth;
        signHeight = entry.deltaHeight;
      }
    }
    flush();
    const parts: string[] = [];
    if (maxHeight > MOVEMENT_THRESHOLD_PX) parts.push(`height ${signHeight > 0 ? '+' : ''}${signHeight} px`);
    if (maxWidth > MOVEMENT_THRESHOLD_PX) parts.push(`width ${signWidth > 0 ? '+' : ''}${signWidth} px`);
    movements.push({
      nodeId,
      target: target ?? elementFrom(undefined, nodeId),
      ranges: mergeWidthIntervals(ranges),
      deltaWidthPx: signWidth,
      deltaHeightPx: signHeight,
      description: parts.join(', ') || 'moved'
    });
  }
  return movements.sort((a, b) => a.ranges[0]!.from - b.ranges[0]!.from || a.target.selector.localeCompare(b.target.selector));
}