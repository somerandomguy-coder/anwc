import { diagnose } from '@anwc/diagnostics';
import { inspectOptionsSchema, rawCaptureSchema, SWEEP_MAX_CAPTURES, sweepResultSchema } from '@anwc/protocol';
import type { ExplainElement, Finding, InspectOptions, Measurement, SweepBreakpoint, SweepEdge, SweepFinding, SweepRange, SweepResult } from '@anwc/protocol';
import type { Page } from 'playwright';
import { CssSourceResolver } from './css-source.js';
import { CliError } from './output.js';
import { capturePage, launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, unknownOption } from './page-session.js';

export interface SweepCommandOptions {
  inspect: InspectOptions;
  from: number;
  to: number;
  step: number;
  height: number;
}

export const SWEEP_LIMITATIONS = [
  'One page is resized, not reloaded: layout that script computes only on load can differ from a fresh load at that width.',
  'A defect that appears and disappears entirely between two neighbouring grid widths is missed; --step 1 measures every width.',
  'Widths between two measured widths with the same findings are inferred to share them; only edges are measured to 1 px.',
  'Only the width changes; the height stays fixed. Container queries are not attributed (only @media width conditions are).',
  'Each width is one capture with the nine rules and their limits (paint is not measured; no findings means none found by these rules).'
];

export function parseSweepArguments(arguments_: string[]): SweepCommandOptions {
  if (arguments_[0] !== 'sweep' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc sweep URL [options]', arguments_[0] === 'sweep' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc sweep http://127.0.0.1:5173/ [options]'. Options: --from PX, --to PX, --step PX, --height PX, --format text|json, --output FILE, --fail-on error|warning|none, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let from = 320;
  let to = 1920;
  let step = 16;
  let height = 900;
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--from') from = positiveInteger(value, option);
    else if (option === '--to') to = positiveInteger(value, option);
    else if (option === '--step') step = positiveInteger(value, option);
    else if (option === '--height') height = positiveInteger(value, option);
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else if (option === '--fail-on' && (value === 'error' || value === 'warning' || value === 'none')) input.failOn = value;
    else throw unknownOption(option);
  }
  if (from > to) throw new CliError('INVALID_USAGE', `--from (${from}) must not exceed --to (${to}).`, 'INVALID_OPTION_VALUE');
  if (gridWidths(from, to, step).length > SWEEP_MAX_CAPTURES / 2) {
    throw new CliError('INVALID_USAGE', `--step ${step} from ${from} to ${to} needs ${gridWidths(from, to, step).length} grid captures; at most ${SWEEP_MAX_CAPTURES / 2} are allowed.`, 'INVALID_OPTION_VALUE', {
      hint: 'Use a larger --step or a narrower --from/--to range.'
    });
  }
  try {
    return { inspect: inspectOptionsSchema.parse({ ...input, viewport: { width: from, height } }), from, to, step, height };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

/** The coarse grid: `from`, every `step` after it, and always `to`. */
export function gridWidths(from: number, to: number, step: number): number[] {
  const widths: number[] = [];
  for (let width = from; width < to; width += step) widths.push(width);
  widths.push(to);
  return widths;
}

/** What one width showed: the findings by identity key, or nothing usable. */
export type WidthObservation = {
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

async function widthMediaQueries(page: Page): Promise<string[]> {
  // No named inner functions: tsx compiles them with a `__name` helper that does not exist in the page.
  return await page.evaluate(() => {
    const queries = new Set<string>();
    const pending: CSSRuleList[] = [];
    for (const sheet of document.styleSheets) {
      try { pending.push(sheet.cssRules); } catch { /* cross-origin stylesheet: its rules cannot be read */ }
    }
    while (pending.length > 0) {
      for (const rule of pending.pop()!) {
        if (rule instanceof CSSMediaRule && /width/i.test(rule.media.mediaText)) queries.add(rule.media.mediaText);
        if ('cssRules' in rule && rule.cssRules) pending.push((rule as CSSGroupingRule).cssRules);
      }
    }
    return [...queries];
  });
}

function normaliseQuery(query: string): string {
  return query.toLowerCase().replace(/\s+/g, '');
}

export async function sweepUrl(options: SweepCommandOptions): Promise<SweepResult> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      const queries = await widthMediaQueries(opened.page);
      let captureTime = 0;
      let captures = 0;
      const mediaAt = async () => new Map(Object.entries(await opened.page.evaluate((list) => Object.fromEntries(list.map((query) => [query, matchMedia(query).matches])), queries)));
      const measure = async (width: number): Promise<WidthObservation> => {
        const begun = performance.now();
        await opened.page.setViewportSize({ width, height: options.height });
        const raw = rawCaptureSchema.parse(await capturePage(opened.page, options.inspect, opened.cspViolations));
        const media = await mediaAt();
        const nodes = new Map(raw.nodes.map((node) => [node.nodeId, node]));
        const findings = new Map<string, { finding: Finding; node: Measurement | undefined }>();
        for (const finding of diagnose(raw)) findings.set(`${finding.code}|node:${finding.nodeId}`, { finding, node: nodes.get(finding.nodeId) });
        captureTime += performance.now() - begun;
        captures += 1;
        const inspected = new Set(raw.nodes.filter((node) => !node.truncated).map((node) => node.nodeId));
        return { width, settled: raw.readiness.settled, complete: raw.coverage.complete, findings, media, inspected };
      };
      const observed = await sweepWidths(options.from, options.to, options.step, measure);

      // Media conditions: name their source lines (Vite CSS only) and where each was seen to change.
      const resolver = await CssSourceResolver.open(opened.page);
      let sourceRules: Awaited<ReturnType<CssSourceResolver['mediaRules']>> = [];
      try {
        sourceRules = await resolver.mediaRules();
      } finally {
        await resolver.close();
      }
      const breakpoints: SweepBreakpoint[] = [];
      const probeMedia = async (width: number) => {
        await opened.page.setViewportSize({ width, height: options.height });
        return await mediaAt();
      };
      for (const [query, changes] of await mediaChanges(observed, probeMedia)) {
        const rule = sourceRules.find((candidate) => normaliseQuery(candidate.query) === normaliseQuery(query));
        for (const changesAt of changes) {
          breakpoints.push({ query, changesAt, location: rule ? { file: rule.file, line: rule.line, column: 1, status: rule.status, method: 'media rule text found in the file' } : null });
        }
      }
      breakpoints.sort((a, b) => a.changesAt - b.changesAt);

      const widths = [...observed.keys()].sort((a, b) => a - b);
      const findings = buildSweepFindings(observed, breakpoints);
      // Better element descriptions where the runtime offers them (class names).
      for (const finding of findings) {
        const described = await opened.page.evaluate((id) => (window as Window & { __ANWC__?: { explain?: { describeNode(id: string): unknown } } }).__ANWC__?.explain?.describeNode(id) ?? null, finding.target.nodeId) as ExplainElement | null;
        if (described) finding.target = { ...described, selector: finding.target.selector.includes('[data-anwc-key') ? `${described.selector}${finding.target.selector.slice(finding.target.tag.length)}` : described.selector };
      }
      const unsettledWidths = widths.filter((width) => !observed.get(width)!.settled);
      const incompleteWidths = widths.filter((width) => !observed.get(width)!.complete);
      const total = performance.now() - started;
      return sweepResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'sweep',
        url: options.inspect.url,
        height: options.height,
        range: { from: options.from, to: options.to },
        step: options.step,
        measuredWidths: widths,
        unsettledWidths,
        incompleteWidths,
        findings,
        breakpoints,
        summary: { captures: widths.length, findings: findings.length, evidenceComplete: unsettledWidths.length === 0 && incompleteWidths.length === 0 },
        limitations: SWEEP_LIMITATIONS,
        timingsMs: { total: Math.round(total), perCaptureMean: captures === 0 ? 0 : Math.round(captureTime / captures) }
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

/** 3 when any width was unsettled or incomplete, 1 when a finding meets --fail-on, else 0. */
export function sweepExitCode(result: SweepResult, failOn: InspectOptions['failOn']): 0 | 1 | 3 {
  if (!result.summary.evidenceComplete) return 3;
  if (failOn === 'error' && result.findings.some((finding) => finding.severity === 'error')) return 1;
  if (failOn === 'warning' && result.findings.some((finding) => finding.severity !== 'info')) return 1;
  return 0;
}

function edgeText(edge: SweepEdge, side: 'start' | 'end', limit: number): string {
  const verb = side === 'start' ? 'starts' : 'ends';
  if (edge.outside === null) return side === 'start' ? `already present at the sweep start (${limit} px)` : `still present at the sweep end (${limit} px)`;
  if (!edge.exact) return `${verb} between ${Math.min(edge.width, edge.outside)} and ${Math.max(edge.width, edge.outside)} px (not narrowed: a neighbouring capture was unsettled or incomplete)`;
  const cause = edge.breakpoint
    ? `where ${edge.breakpoint.query} changes${edge.breakpoint.location ? ` (${edge.breakpoint.location.file}:${edge.breakpoint.location.line})` : ''}`
    : 'no media condition changes there (content-driven)';
  return `${verb} at ${edge.width} px, clean at ${edge.outside} px, ${cause}`;
}

function sourceText(element: ExplainElement): string {
  return element.source ? `${element.source.file}:${element.source.line}:${element.source.column}` : '(no source)';
}

export function formatSweepText(result: SweepResult): string {
  const seconds = (result.timingsMs.total / 1000).toFixed(1);
  const lines = [`sweep ${result.url}  ${result.range.from}-${result.range.to} px (grid ${result.step} px, edges to 1 px)  height ${result.height} | ${result.summary.findings} finding${result.summary.findings === 1 ? '' : 's'} | ${result.summary.captures} captures, ${seconds} s`];
  if (!result.summary.evidenceComplete) {
    lines.push(`EVIDENCE INCOMPLETE: unsettled at ${result.unsettledWidths.length} width(s), incomplete at ${result.incompleteWidths.length}; those widths are never counted as clean.`);
  }
  if (result.findings.length === 0 && result.summary.evidenceComplete) lines.push(`No findings at any measured width (${result.summary.captures} captures). That covers these nine rules at the measured widths, not every width or state.`);
  else if (result.findings.length === 0) lines.push(`No findings in the measured nodes (${result.summary.captures} captures), but the evidence is incomplete, so this is not a clean result.`);
  // Grouped by element, in the order findings are ranked (errors first).
  const groups = new Map<string, SweepFinding[]>();
  for (const finding of result.findings) groups.set(finding.target.nodeId, [...(groups.get(finding.target.nodeId) ?? []), finding]);
  for (const findings of groups.values()) {
    const target = findings[0]!.target;
    const label = target.label ? ` "${target.label.replace(/\s+/g, ' ')}"` : '';
    lines.push('');
    lines.push(`${target.selector}${label}  ${sourceText(target)}`);
    for (const finding of findings) {
      for (const range of finding.ranges) {
        const worst = finding.worst ? `; worst at ${finding.worst.width} px: ${finding.worst.value} ${finding.worst.measure}` : '';
        lines.push(`  ${finding.code} (${finding.severity})  ${range.from}-${range.to} px${worst}`);
        lines.push(`    ${edgeText(range.start, 'start', result.range.from)}; ${edgeText(range.end, 'end', result.range.to)}`);
      }
    }
  }
  if (result.breakpoints.length > 0) {
    lines.push('');
    lines.push(`media conditions seen changing: ${result.breakpoints.map((breakpoint) => `${breakpoint.query} at ${breakpoint.changesAt} px${breakpoint.location ? ` (${breakpoint.location.file}:${breakpoint.location.line})` : ''}`).join('; ')}`);
  }
  lines.push('');
  lines.push(`coverage: ${result.summary.captures} captures, ${result.unsettledWidths.length} unsettled, ${result.incompleteWidths.length} incomplete; mean ${result.timingsMs.perCaptureMean} ms per width.`);
  lines.push('Limits: one page resized, not reloaded; a defect living only between two grid widths is missed (--step 1 checks every width); height fixed.');
  return lines.join('\n');
}
