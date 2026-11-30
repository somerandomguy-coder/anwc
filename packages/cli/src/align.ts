import { createReport } from '@anwc/report';
import { alignResultSchema, captureScope, inspectOptionsSchema } from '@anwc/protocol';
import type { AlignResult, ExplainElement, InspectOptions, Measurement, NearMiss, Snapshot } from '@anwc/protocol';
import type { Page } from 'playwright';
import { CliError } from './output.js';
import { launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, snapshotPage, unknownOption, viewport } from './page-session.js';

/**
 * Near-miss alignment. Among the visible children of each captured element it looks for three
 * relations and reports those that hold within 0.5 px for most members but miss by a little
 * (more than 0.5 px, at most the tolerance) for one:
 *
 * - edges: left, text-left (where the text starts) and, for rows, top, of siblings stacked in a
 *   column or laid out in a row;
 * - gaps: the spaces between consecutive siblings in a row or a column (at least three siblings);
 * - centring: a child the author asked to centre (auto margins, or a parent that centres its
 *   items) whose space on the two sides differs.
 *
 * It infers intent from what is almost true, so a near-miss is a measured offset plus an
 * inference, not a rule violation; `data-anwc-allow="alignment"` acknowledges one.
 */

export interface AlignCommandOptions {
  inspect: InspectOptions;
  tolerance: number;
}

export const ALIGN_LIMITATIONS = [
  'A near-miss is inferred from what is almost aligned; the tool does not know the design, so an intended 2 px offset is reported too (acknowledge it with data-anwc-allow="alignment").',
  'Only siblings are compared (children of one element), in one viewport and one state; elements in different containers are not compared.',
  'Siblings that overlap in both directions (grids with several rows, absolutely placed layers) are skipped.',
  'Gaps are compared only within a run of three or more siblings with the same tag; spacing between unlike sections is not judged.',
  'Edges are layout boxes and text-line boxes, not painted pixels: an icon\'s transparent padding or a glyph\'s side bearing is not seen.'
];

export function parseAlignArguments(arguments_: string[]): AlignCommandOptions {
  if (arguments_[0] !== 'align' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc align URL [options]', arguments_[0] === 'align' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc align http://127.0.0.1:5173/ [options]'. Options: --viewport WIDTHxHEIGHT, --tolerance PX, --format text|json, --output FILE, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let tolerance = 4;
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--viewport') input.viewport = viewport(value);
    else if (option === '--tolerance') {
      tolerance = positiveInteger(value, option);
      if (tolerance > 16) throw new CliError('INVALID_USAGE', '--tolerance must be from 1 to 16 px.', 'INVALID_OPTION_VALUE');
    }
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else throw unknownOption(option);
  }
  try {
    return { inspect: inspectOptionsSchema.parse(input), tolerance };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

const EXACT = 0.5;
const round = (value: number) => Math.round(value * 10) / 10;

/** Why the author is taken to want a child centred, per axis, read from the page. */
export type CentringIntent = { horizontal: string | null; vertical: string | null };

export type AlignAnalysis = {
  nearMisses: Array<Omit<NearMiss, 'container' | 'subject' | 'reference' | 'sentence' | 'acknowledged'> & { containerId: string; subjectId: string | null; referenceIds: string[] }>;
  held: AlignResult['held'];
};

function visible(node: Measurement): boolean {
  return node.box !== null && node.box.width > 0 && node.box.height > 0 && node.render.cssHiddenReasons.length === 0
    && !(node.render.effectiveOpacityZero.status !== 'unknown' && node.render.effectiveOpacityZero.value) && !node.truncated;
}

function textLeft(node: Measurement): number | null {
  if (node.text.status === 'unknown' || node.text.value.fragmentRects.length === 0) return null;
  return Math.min(...node.text.value.fragmentRects.map((rect) => rect.x));
}

export type Arrangement = 'column' | 'row' | 'single' | 'mixed';

export function arrangement(children: Measurement[]): Arrangement {
  if (children.length === 1) return 'single';
  const byY = [...children].sort((a, b) => a.box!.y - b.box!.y);
  if (byY.every((node, index) => index === 0 || node.box!.y >= byY[index - 1]!.box!.y + byY[index - 1]!.box!.height - EXACT)) return 'column';
  const byX = [...children].sort((a, b) => a.box!.x - b.box!.x);
  if (byX.every((node, index) => index === 0 || node.box!.x >= byX[index - 1]!.box!.x + byX[index - 1]!.box!.width - EXACT)) return 'row';
  return 'mixed';
}

/** Largest set of values within EXACT of each other (ties: the earliest). */
export function exactCluster(values: Array<{ id: string; value: number }>): Array<{ id: string; value: number }> {
  const sorted = [...values].sort((a, b) => a.value - b.value);
  let best: typeof sorted = [];
  for (let start = 0; start < sorted.length; start += 1) {
    let end = start;
    while (end + 1 < sorted.length && sorted[end + 1]!.value - sorted[start]!.value <= EXACT) end += 1;
    if (end - start + 1 > best.length) best = sorted.slice(start, end + 1);
  }
  return best;
}

type Miss = AlignAnalysis['nearMisses'][number];

/** Edge near-misses for one value kind among siblings. Pairs (two members, no majority) only when `pairs`. */
export function edgeMisses(containerId: string, axis: string, members: Array<{ id: string; value: number }>, tolerance: number, pairs: boolean): { misses: Miss[]; held: boolean } {
  if (members.length < 2) return { misses: [], held: false };
  const cluster = exactCluster(members);
  const values = members.map((member) => round(member.value));
  if (cluster.length >= 2) {
    const reference = cluster.reduce((sum, member) => sum + member.value, 0) / cluster.length;
    const misses = members
      .filter((member) => !cluster.includes(member))
      .filter((member) => Math.abs(member.value - reference) > EXACT && Math.abs(member.value - reference) <= tolerance)
      .map((member): Miss => ({
        id: `${axis}:${containerId}:${member.id}`, kind: 'edge', axis, containerId, subjectId: member.id, referenceIds: cluster.map((entry) => entry.id),
        values, expected: round(reference), measured: round(member.value), offsetPx: round(member.value - reference)
      }));
    return { misses, held: true };
  }
  if (pairs && members.length === 2) {
    const [a, b] = members as [{ id: string; value: number }, { id: string; value: number }];
    const offset = b.value - a.value;
    if (Math.abs(offset) > EXACT && Math.abs(offset) <= tolerance) {
      return { misses: [{ id: `${axis}:${containerId}:${a.id}+${b.id}`, kind: 'edge', axis, containerId, subjectId: null, referenceIds: [a.id, b.id], values, expected: null, measured: round(b.value), offsetPx: round(offset) }], held: false };
    }
  }
  return { misses: [], held: false };
}

/**
 * Gap near-misses between consecutive siblings in visual order. Only a run of like siblings
 * (one tag: list items, cards, links) is compared; gaps between unlike sections (a header, a nav,
 * a paragraph) vary by design and are not a repeated pattern.
 */
export function gapMisses(containerId: string, axis: 'row' | 'column', ordered: Measurement[], tolerance: number): { misses: Miss[]; held: boolean } {
  if (ordered.length < 3 || new Set(ordered.map((node) => node.tag)).size !== 1) return { misses: [], held: false };
  const gaps = ordered.slice(1).map((node, index) => {
    const previous = ordered[index]!.box!;
    const value = axis === 'row' ? node.box!.x - (previous.x + previous.width) : node.box!.y - (previous.y + previous.height);
    return { id: node.nodeId, value };
  });
  const values = gaps.map((gap) => round(gap.value));
  const cluster = exactCluster(gaps);
  if (cluster.length >= 2) {
    const reference = cluster.reduce((sum, gap) => sum + gap.value, 0) / cluster.length;
    const misses = gaps
      .filter((gap) => !cluster.includes(gap) && Math.abs(gap.value - reference) > EXACT && Math.abs(gap.value - reference) <= tolerance)
      .map((gap): Miss => ({
        id: `gap-${axis}:${containerId}:${gap.id}`, kind: 'gap', axis, containerId, subjectId: gap.id,
        referenceIds: ordered.filter((node) => cluster.some((entry) => entry.id === node.nodeId)).map((node) => node.nodeId),
        values, expected: round(reference), measured: round(gap.value), offsetPx: round(gap.value - reference)
      }));
    return { misses, held: misses.length === 0 };
  }
  return { misses: [], held: false };
}

/**
 * Drops an edge near-miss whose subject is centred with its reference elements on the same axis
 * (centres within 0.5 px): in an `align-items: center` row, a taller button's top edge differs by
 * design. Found on a real app, where every top-edge near-miss was this case.
 */
export function withoutCentredEdges(result: { misses: Miss[]; held: boolean }, boxes: Map<string, { start: number; size: number }>): { misses: Miss[]; held: boolean } {
  const centre = (id: string) => { const box = boxes.get(id); return box ? box.start + box.size / 2 : null; };
  const misses = result.misses.filter((miss) => {
    if (miss.subjectId === null) return true;
    const own = centre(miss.subjectId);
    if (own === null || miss.referenceIds.length === 0) return true;
    return !miss.referenceIds.every((id) => { const other = centre(id); return other !== null && Math.abs(other - own) <= EXACT; });
  });
  return { misses, held: result.held };
}

/** Pure analysis of one snapshot. `intent` says which children the page asks to centre. */
export function analyzeAlignment(snapshot: Snapshot, tolerance: number, intent: Map<string, CentringIntent> = new Map()): AlignAnalysis {
  const children = new Map<string, Measurement[]>();
  for (const node of snapshot.nodes) {
    if (!node.parentNodeId || !visible(node)) continue;
    children.set(node.parentNodeId, [...(children.get(node.parentNodeId) ?? []), node]);
  }
  const byId = new Map(snapshot.nodes.map((node) => [node.nodeId, node]));
  const nearMisses: Miss[] = [];
  const held = { edgeGroups: 0, gapRuns: 0, centred: 0, containersCompared: 0 };
  for (const [containerId, kids] of children) {
    const container = byId.get(containerId);
    if (!container || !visible(container)) continue;
    const layout = arrangement(kids);
    if (layout === 'mixed') continue;
    held.containersCompared += 1;
    const collect = (result: { misses: Miss[]; held: boolean }) => {
      nearMisses.push(...result.misses);
      if (result.held) held.edgeGroups += 1;
    };
    if (layout === 'column') {
      const horizontal = new Map(kids.map((node) => [node.nodeId, { start: node.box!.x, size: node.box!.width }]));
      collect(withoutCentredEdges(edgeMisses(containerId, 'left', kids.map((node) => ({ id: node.nodeId, value: node.box!.x })), tolerance, true), horizontal));
      const texts = kids.map((node) => ({ id: node.nodeId, value: textLeft(node) })).filter((entry): entry is { id: string; value: number } => entry.value !== null);
      // Text-left only when the boxes themselves line up: otherwise the box edge is the finding.
      const boxesAligned = exactCluster(kids.map((node) => ({ id: node.nodeId, value: node.box!.x }))).length === kids.length;
      if (boxesAligned) collect(edgeMisses(containerId, 'text-left', texts, tolerance, true));
      const ordered = [...kids].sort((a, b) => a.box!.y - b.box!.y);
      const gaps = gapMisses(containerId, 'column', ordered, tolerance);
      nearMisses.push(...gaps.misses);
      if (gaps.held) held.gapRuns += 1;
    }
    if (layout === 'row') {
      const vertical = new Map(kids.map((node) => [node.nodeId, { start: node.box!.y, size: node.box!.height }]));
      collect(withoutCentredEdges(edgeMisses(containerId, 'top', kids.map((node) => ({ id: node.nodeId, value: node.box!.y })), tolerance, false), vertical));
      const ordered = [...kids].sort((a, b) => a.box!.x - b.box!.x);
      const gaps = gapMisses(containerId, 'row', ordered, tolerance);
      nearMisses.push(...gaps.misses);
      if (gaps.held) held.gapRuns += 1;
    }
    for (const kid of kids) {
      const wanted = intent.get(kid.nodeId);
      if (!wanted) continue;
      const parent = container.box!;
      const box = kid.box!;
      const checks: Array<{ axis: 'horizontal' | 'vertical'; reason: string | null; before: number; after: number }> = [
        { axis: 'horizontal', reason: layout === 'row' ? null : wanted.horizontal, before: box.x - parent.x, after: parent.x + parent.width - (box.x + box.width) },
        { axis: 'vertical', reason: layout === 'column' ? null : wanted.vertical, before: box.y - parent.y, after: parent.y + parent.height - (box.y + box.height) }
      ];
      for (const check of checks) {
        if (!check.reason) continue;
        const offset = (check.before - check.after) / 2;
        if (Math.abs(offset) <= EXACT) { held.centred += 1; continue; }
        if (Math.abs(offset) > tolerance) continue;
        nearMisses.push({
          id: `centre-${check.axis}:${containerId}:${kid.nodeId}`, kind: 'centre', axis: check.axis, containerId, subjectId: kid.nodeId, referenceIds: [containerId],
          values: [round(check.before), round(check.after)], expected: 0, measured: round(offset), offsetPx: round(offset)
        });
      }
    }
  }
  return { nearMisses: nearMisses.sort((a, b) => Math.abs(b.offsetPx) - Math.abs(a.offsetPx) || a.id.localeCompare(b.id)), held };
}

type AlignWindow = Window & { __ANWC__?: { explain?: { describeNode(id: string): ExplainElement | null; elementForNodeId(id: string): Element | null; centringIntent?(ids: string[]): Array<[string, CentringIntent]> } } };

/** Centring intent for every captured child, read by the runtime from computed styles. */
async function readCentringIntent(page: Page, nodeIds: string[]): Promise<Map<string, CentringIntent> | null> {
  const entries = await page.evaluate((ids) => {
    const api = (window as AlignWindow).__ANWC__?.explain;
    return api && typeof api.centringIntent === 'function' ? api.centringIntent(ids) : null;
  }, nodeIds);
  return entries ? new Map(entries) : null;
}

const AXIS_WORDS: Record<string, string> = { left: 'left edge', 'text-left': 'text start', top: 'top edge' };

function quoted(element: ExplainElement): string {
  return element.label ? `${element.selector} "${element.label.replace(/\s+/g, ' ').slice(0, 40)}"` : element.selector;
}

export function nearMissSentence(miss: Omit<NearMiss, 'sentence' | 'acknowledged'>, centringReason?: string | null): string {
  const px = (value: number) => `${Math.abs(value)} px`;
  if (miss.kind === 'edge') {
    const what = AXIS_WORDS[miss.axis] ?? miss.axis;
    if (!miss.subject) return `${quoted(miss.reference[0]!)} and ${quoted(miss.reference[1]!)} have ${what}s ${px(miss.offsetPx)} apart (${miss.values.join(', ')} px) in ${miss.container.selector}.`;
    const direction = miss.axis === 'top' ? (miss.offsetPx > 0 ? 'below' : 'above') : (miss.offsetPx > 0 ? 'right of' : 'left of');
    const others = miss.reference.map((element) => element.selector).join(', ');
    return `${quoted(miss.subject)}: ${what} is ${px(miss.offsetPx)} ${direction} the ${what} shared by ${others} (${miss.expected} px) in ${miss.container.selector}.`;
  }
  if (miss.kind === 'gap') {
    return `In ${miss.container.selector}, the gap before ${quoted(miss.subject!)} is ${miss.measured} px; the others are ${miss.expected} px (gaps: ${miss.values.join(', ')}).`;
  }
  const direction = miss.axis === 'horizontal' ? (miss.offsetPx > 0 ? 'right of' : 'left of') : (miss.offsetPx > 0 ? 'below' : 'above');
  const sides = miss.axis === 'horizontal' ? `left space ${miss.values[0]} px, right ${miss.values[1]} px` : `top space ${miss.values[0]} px, bottom ${miss.values[1]} px`;
  return `${quoted(miss.subject!)} is ${px(miss.offsetPx)} ${direction} centre in ${miss.container.selector} (${sides})${centringReason ? `; centred by ${centringReason}` : ''}.`;
}

function fallbackElement(node: Measurement | undefined, id: string): ExplainElement {
  if (!node) return { nodeId: id, tag: 'unknown', selector: id, label: '', source: null };
  return { nodeId: node.nodeId, tag: node.tag, selector: node.tag, label: node.label.slice(0, 60), source: node.source };
}

export async function alignUrl(options: AlignCommandOptions): Promise<AlignResult> {
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      const snapshot = await snapshotPage(opened, options.inspect);
      const intent = await readCentringIntent(opened.page, snapshot.nodes.filter((node) => node.parentNodeId).map((node) => node.nodeId));
      const analysis = analyzeAlignment(snapshot, options.tolerance, intent ?? new Map());
      const byId = new Map(snapshot.nodes.map((node) => [node.nodeId, node]));
      const ids = new Set<string>();
      for (const miss of analysis.nearMisses) [miss.containerId, ...(miss.subjectId ? [miss.subjectId] : []), ...miss.referenceIds].forEach((id) => ids.add(id));
      const described = new Map<string, { element: ExplainElement; allowed: boolean }>();
      for (const id of ids) {
        const found = await opened.page.evaluate((nodeId) => {
          const api = (window as AlignWindow).__ANWC__?.explain;
          const element = api?.elementForNodeId(nodeId);
          const allowed = Boolean(element?.closest('[data-anwc-allow~="alignment"]'));
          return { element: api?.describeNode(nodeId) ?? null, allowed };
        }, id);
        described.set(id, { element: found.element ?? fallbackElement(byId.get(id), id), allowed: found.allowed });
      }
      const nearMisses: NearMiss[] = analysis.nearMisses.map((miss) => {
        const { containerId, subjectId, referenceIds, ...rest } = miss;
        const base = { ...rest, container: described.get(containerId)!.element, subject: subjectId ? described.get(subjectId)!.element : null, reference: referenceIds.map((id) => described.get(id)!.element) };
        const centringReason = miss.kind === 'centre' && subjectId ? (miss.axis === 'horizontal' ? intent?.get(subjectId)?.horizontal : intent?.get(subjectId)?.vertical) : null;
        const acknowledged = subjectId ? described.get(subjectId)!.allowed : referenceIds.every((id) => described.get(id)!.allowed);
        return { ...base, sentence: nearMissSentence(base, centringReason), acknowledged };
      });
      const limitations = intent ? ALIGN_LIMITATIONS : [...ALIGN_LIMITATIONS, 'This page runs an ANWC runtime without the explain API, so centring was not checked (no intent could be read).'];
      return alignResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'align',
        url: options.inspect.url,
        viewport: snapshot.page.viewport,
        captureId: snapshot.captureId,
        captureScope: captureScope(createReport(snapshot).input.captureHash),
        evidence: { settled: snapshot.readiness.settled, complete: snapshot.coverage.complete },
        tolerancePx: options.tolerance,
        nearMisses,
        held: analysis.held,
        summary: { nearMisses: nearMisses.length, acknowledged: nearMisses.filter((miss) => miss.acknowledged).length },
        limitations
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

/** 3 when the capture was incomplete or unsettled, else 0. Near-misses are inferences, never a failed gate. */
export function alignExitCode(result: AlignResult): 0 | 3 {
  return result.evidence.settled && result.evidence.complete ? 0 : 3;
}

export function formatAlignText(result: AlignResult): string {
  const open = result.nearMisses.filter((miss) => !miss.acknowledged);
  const lines = [`align ${result.url} ${result.viewport.width}x${result.viewport.height} | tolerance ${result.tolerancePx} px | ${open.length} near-miss${open.length === 1 ? '' : 'es'}${result.summary.acknowledged ? `, ${result.summary.acknowledged} acknowledged` : ''}`];
  if (!result.evidence.settled || !result.evidence.complete) lines.push('EVIDENCE INCOMPLETE: the capture was unsettled or incomplete; relations were checked only among measured elements.');
  for (const miss of result.nearMisses) {
    const source = miss.subject?.source ?? miss.reference[0]?.source ?? null;
    lines.push('');
    lines.push(`${miss.acknowledged ? '[acknowledged] ' : ''}${miss.kind.toUpperCase()} ${miss.axis}  off by ${Math.abs(miss.offsetPx)} px${source ? `  ${source.file}:${source.line}:${source.column}` : ''}`);
    lines.push(`  ${miss.sentence}`);
  }
  lines.push('');
  lines.push(`held exactly (within 0.5 px): ${result.held.edgeGroups} edge group${result.held.edgeGroups === 1 ? '' : 's'}, ${result.held.gapRuns} even gap run${result.held.gapRuns === 1 ? '' : 's'}, ${result.held.centred} centred child${result.held.centred === 1 ? '' : 'ren'}, in ${result.held.containersCompared} containers compared.`);
  lines.push('Limits: inferred from what is almost aligned, not from a design; siblings only; boxes and text lines, not pixels.');
  return lines.join('\n');
}
