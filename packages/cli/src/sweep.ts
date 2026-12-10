import { diagnose } from '@anwc/diagnostics';
import { inspectOptionsSchema, rawCaptureSchema, SWEEP_MAX_CAPTURES, sweepAxisSchema, sweepResultSchema } from '@anwc/protocol';
import type { ExplainElement, Finding, InspectOptions, Measurement, SweepAxis, SweepBreakpoint, SweepEdge, SweepFinding, SweepResult } from '@anwc/protocol';
import type { Page } from 'playwright';
import { CssSourceResolver } from './css-source.js';
import { CliError } from './output.js';
import { capturePage, launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, unknownOption } from './page-session.js';
import { buildSweepFindings, gridWidths, mediaChanges, sweepWidths, type WidthObservation } from './sweep-range.js';

export {
  buildSweepFindings,
  gridWidths,
  magnitude,
  mediaChanges,
  sweepWidths,
  evidenceFor,
  type KeyEvidence,
  type WidthObservation
} from './sweep-range.js';

export interface SweepCommandOptions {
  inspect: InspectOptions;
  axis: SweepAxis;
  from: number;
  /** Scroll axis: `auto` resolves to the document's maximum scrollY after load. */
  to: number | 'auto';
  step: number;
  height: number;
  viewportWidth: number;
}

export const SWEEP_LIMITATIONS = [
  'One page is resized, not reloaded: layout that script computes only on load can differ from a fresh load at that width.',
  'A defect that appears and disappears entirely between two neighbouring grid widths is missed; --step 1 measures every width.',
  'Widths between two measured widths with the same findings are inferred to share them; only edges are measured to 1 px.',
  'Only the width changes; the height stays fixed. Container queries are not attributed (only @media width conditions are).',
  'Each width is one capture with the nine rules and their limits (paint is not measured; no findings means none found by these rules).'
];

export const SWEEP_SCROLL_LIMITATIONS = [
  'Document scroller only: nested scroll containers are not swept.',
  'The viewport stays fixed; only scrollY changes. Pointer findings and OUTSIDE_VIEWPORT are reported; other rules are omitted on this axis.',
  'A defect that appears only between two grid scroll positions is missed unless --step 1 is used.',
  'Scroll changes without reload: layout that script computes only on load can differ from a fresh load at that scroll position.'
];

export const SWEEP_TEXT_SCALE_LIMITATIONS = [
  'Root font-size on html only (WCAG 1.4.4-style text scaling), not browser zoom; px-sized text can diverge from real zoom.',
  'The viewport stays fixed; only the root font-size percentage changes between captures.',
  'A defect that appears only between two grid percentages is missed unless --step 1 is used.'
];

const SCROLL_AXIS_CODES = new Set(['POINTER_BLOCKED_AT_SAMPLES', 'POINTER_PARTIALLY_BLOCKED', 'OUTSIDE_VIEWPORT']);

export function parseSweepArguments(arguments_: string[]): SweepCommandOptions {
  if (arguments_[0] !== 'sweep' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc sweep URL [options]', arguments_[0] === 'sweep' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc sweep http://127.0.0.1:5173/ [options]'. Options: --axis width|scroll|text-scale, --from N, --to N, --step N, --width PX, --height PX, --format text|json, --output FILE, --fail-on error|warning|none, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let axis: SweepAxis = 'width';
  let from = 320;
  let to: number | 'auto' = 1920;
  let step = 16;
  let height = 900;
  let viewportWidth = 390;
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--axis') {
      const parsed = sweepAxisSchema.safeParse(value);
      if (!parsed.success) throw new CliError('INVALID_USAGE', `--axis must be width, scroll or text-scale (got ${value}).`, 'INVALID_OPTION_VALUE');
      axis = parsed.data;
    } else if (option === '--from') from = positiveInteger(value, option);
    else if (option === '--to') to = value === 'auto' ? 'auto' : positiveInteger(value, option);
    else if (option === '--step') step = positiveInteger(value, option);
    else if (option === '--height') height = positiveInteger(value, option);
    else if (option === '--width') viewportWidth = positiveInteger(value, option);
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else if (option === '--fail-on' && (value === 'error' || value === 'warning' || value === 'none')) input.failOn = value;
    else throw unknownOption(option);
  }
  if (axis === 'scroll') {
    from = arguments_.includes('--from') ? from : 0;
    if (!arguments_.includes('--to')) to = 'auto';
    if (!arguments_.includes('--step')) step = 32;
  } else if (axis === 'text-scale') {
    from = arguments_.includes('--from') ? from : 100;
    to = arguments_.includes('--to') ? to : 300;
    if (!arguments_.includes('--step')) step = 8;
  }
  if (typeof to === 'number' && from > to) throw new CliError('INVALID_USAGE', `--from (${from}) must not exceed --to (${to}).`, 'INVALID_OPTION_VALUE');
  if (typeof to === 'number' && gridWidths(from, to, step).length > SWEEP_MAX_CAPTURES / 2) {
    throw new CliError('INVALID_USAGE', `--step ${step} from ${from} to ${to} needs ${gridWidths(from, to, step).length} grid captures; at most ${SWEEP_MAX_CAPTURES / 2} are allowed.`, 'INVALID_OPTION_VALUE', {
      hint: 'Use a larger --step or a narrower --from/--to range.'
    });
  }
  const initialWidth = axis === 'width' ? from : viewportWidth;
  try {
    return {
      inspect: inspectOptionsSchema.parse({ ...input, viewport: { width: initialWidth, height } }),
      axis, from, to, step, height, viewportWidth: initialWidth
    };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

function findingsFromRaw(raw: ReturnType<typeof rawCaptureSchema.parse>, axis: SweepAxis): Map<string, { finding: Finding; node: Measurement | undefined }> {
  const nodes = new Map(raw.nodes.map((node) => [node.nodeId, node]));
  const findings = new Map<string, { finding: Finding; node: Measurement | undefined }>();
  for (const finding of diagnose(raw)) {
    if (axis === 'scroll' && !SCROLL_AXIS_CODES.has(finding.code)) continue;
    findings.set(`${finding.code}|node:${finding.nodeId}`, { finding, node: nodes.get(finding.nodeId) });
  }
  return findings;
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

async function documentMaxScrollY(page: Page): Promise<number> {
  return await page.evaluate(() => Math.max(0, Math.round(document.documentElement.scrollHeight - window.innerHeight)));
}

async function applyRootFontScale(page: Page, percent: number): Promise<void> {
  await page.evaluate((value) => {
    let tag = document.getElementById('anwc-text-scale');
    if (!tag) {
      tag = document.createElement('style');
      tag.id = 'anwc-text-scale';
      document.head.appendChild(tag);
    }
    tag.textContent = `html { font-size: ${value}% !important; }`;
  }, percent);
}

async function enrichTargets(page: Page, findings: SweepFinding[]): Promise<void> {
  for (const finding of findings) {
    const described = await page.evaluate((id) => (window as Window & { __ANWC__?: { explain?: { describeNode(id: string): unknown } } }).__ANWC__?.explain?.describeNode(id) ?? null, finding.target.nodeId) as ExplainElement | null;
    if (described) finding.target = { ...described, selector: finding.target.selector.includes('[data-anwc-key') ? `${described.selector}${finding.target.selector.slice(finding.target.tag.length)}` : described.selector };
  }
}

function buildResult(
  options: SweepCommandOptions,
  rangeTo: number,
  observed: Map<number, WidthObservation>,
  findings: SweepFinding[],
  breakpoints: SweepBreakpoint[],
  limitations: string[],
  started: number,
  captureTime: number,
  captures: number
): SweepResult {
  const widths = [...observed.keys()].sort((a, b) => a - b);
  const unsettledWidths = widths.filter((width) => !observed.get(width)!.settled);
  const incompleteWidths = widths.filter((width) => !observed.get(width)!.complete);
  const total = performance.now() - started;
  return sweepResultSchema.parse({
    schemaVersion: '0.2',
    kind: 'sweep',
    axis: options.axis,
    viewportWidth: options.axis === 'width' ? undefined : options.viewportWidth,
    url: options.inspect.url,
    height: options.height,
    range: { from: options.from, to: rangeTo },
    step: options.step,
    measuredWidths: widths,
    unsettledWidths,
    incompleteWidths,
    findings,
    breakpoints,
    summary: { captures: widths.length, findings: findings.length, evidenceComplete: unsettledWidths.length === 0 && incompleteWidths.length === 0 },
    limitations,
    timingsMs: { total: Math.round(total), perCaptureMean: captures === 0 ? 0 : Math.round(captureTime / captures) }
  });
}

async function sweepWidthAxis(opened: Awaited<ReturnType<typeof openInspectPage>>, options: SweepCommandOptions, started: number): Promise<SweepResult> {
  const rangeTo = options.to as number;
  const queries = await widthMediaQueries(opened.page);
  let captureTime = 0;
  let captures = 0;
  const mediaAt = async () => new Map(Object.entries(await opened.page.evaluate((list) => Object.fromEntries(list.map((query) => [query, matchMedia(query).matches])), queries)));
  const measure = async (width: number): Promise<WidthObservation> => {
    const begun = performance.now();
    await opened.page.setViewportSize({ width, height: options.height });
    const raw = rawCaptureSchema.parse(await capturePage(opened.page, options.inspect, opened.cspViolations));
    const media = await mediaAt();
    const findings = findingsFromRaw(raw, 'width');
    captureTime += performance.now() - begun;
    captures += 1;
    const inspected = new Set(raw.nodes.filter((node) => !node.truncated).map((node) => node.nodeId));
    return { width, settled: raw.readiness.settled, complete: raw.coverage.complete, findings, media, inspected };
  };
  const observed = await sweepWidths(options.from, rangeTo, options.step, measure);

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

  const findings = buildSweepFindings(observed, breakpoints);
  await enrichTargets(opened.page, findings);
  return buildResult(options, rangeTo, observed, findings, breakpoints, SWEEP_LIMITATIONS, started, captureTime, captures);
}

async function sweepScrollAxis(opened: Awaited<ReturnType<typeof openInspectPage>>, options: SweepCommandOptions, started: number): Promise<SweepResult> {
  await opened.page.setViewportSize({ width: options.viewportWidth, height: options.height });
  const maxScroll = await documentMaxScrollY(opened.page);
  const rangeTo = options.to === 'auto' ? maxScroll : Math.min(options.to as number, maxScroll);
  if (gridWidths(options.from, rangeTo, options.step).length > SWEEP_MAX_CAPTURES / 2) {
    throw new CliError('INVALID_USAGE', `Scroll sweep needs more than ${SWEEP_MAX_CAPTURES / 2} grid captures; narrow --from/--to or raise --step.`, 'INVALID_OPTION_VALUE');
  }
  let captureTime = 0;
  let captures = 0;
  const emptyMedia = new Map<string, boolean>();
  const measure = async (scrollY: number): Promise<WidthObservation> => {
    const begun = performance.now();
    await opened.page.evaluate((y) => window.scrollTo(0, y), scrollY);
    const raw = rawCaptureSchema.parse(await capturePage(opened.page, options.inspect, opened.cspViolations));
    const findings = findingsFromRaw(raw, 'scroll');
    captureTime += performance.now() - begun;
    captures += 1;
    const inspected = new Set(raw.nodes.filter((node) => !node.truncated).map((node) => node.nodeId));
    return { width: scrollY, settled: raw.readiness.settled, complete: raw.coverage.complete, findings, media: emptyMedia, inspected };
  };
  const observed = await sweepWidths(options.from, rangeTo, options.step, measure);
  const findings = buildSweepFindings(observed, []);
  await enrichTargets(opened.page, findings);
  const result = buildResult(options, rangeTo, observed, findings, [], SWEEP_SCROLL_LIMITATIONS, started, captureTime, captures);
  if (options.to === 'auto' && result.range.to < maxScroll) {
    result.limitations = [...result.limitations, `Scroll range ended at ${result.range.to} px scrollY (readable max was ${maxScroll} px).`];
  }
  return result;
}

async function sweepTextScaleAxis(opened: Awaited<ReturnType<typeof openInspectPage>>, options: SweepCommandOptions, started: number): Promise<SweepResult> {
  const rangeTo = options.to as number;
  await opened.page.setViewportSize({ width: options.viewportWidth, height: options.height });
  let captureTime = 0;
  let captures = 0;
  const emptyMedia = new Map<string, boolean>();
  const measure = async (percent: number): Promise<WidthObservation> => {
    const begun = performance.now();
    await applyRootFontScale(opened.page, percent);
    const raw = rawCaptureSchema.parse(await capturePage(opened.page, options.inspect, opened.cspViolations));
    const findings = findingsFromRaw(raw, 'text-scale');
    captureTime += performance.now() - begun;
    captures += 1;
    const inspected = new Set(raw.nodes.filter((node) => !node.truncated).map((node) => node.nodeId));
    return { width: percent, settled: raw.readiness.settled, complete: raw.coverage.complete, findings, media: emptyMedia, inspected };
  };
  const observed = await sweepWidths(options.from, rangeTo, options.step, measure);
  const findings = buildSweepFindings(observed, []);
  await enrichTargets(opened.page, findings);
  return buildResult(options, rangeTo, observed, findings, [], SWEEP_TEXT_SCALE_LIMITATIONS, started, captureTime, captures);
}

export async function sweepUrl(options: SweepCommandOptions): Promise<SweepResult> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      if (options.axis === 'scroll') return await sweepScrollAxis(opened, options, started);
      if (options.axis === 'text-scale') return await sweepTextScaleAxis(opened, options, started);
      return await sweepWidthAxis(opened, options, started);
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

function axisPositionLabel(axis: SweepAxis): string {
  if (axis === 'scroll') return 'scrollY';
  if (axis === 'text-scale') return '% root font-size';
  return 'px';
}

function edgeText(edge: SweepEdge, side: 'start' | 'end', limit: number, axis: SweepAxis): string {
  const unit = axisPositionLabel(axis);
  const verb = side === 'start' ? 'starts' : 'ends';
  if (edge.outside === null) return side === 'start' ? `already present at the sweep start (${limit} ${unit})` : `still present at the sweep end (${limit} ${unit})`;
  if (!edge.exact) return `${verb} between ${Math.min(edge.width, edge.outside)} and ${Math.max(edge.width, edge.outside)} ${unit} (not narrowed: a neighbouring capture was unsettled or incomplete)`;
  const cause = edge.breakpoint
    ? `where ${edge.breakpoint.query} changes${edge.breakpoint.location ? ` (${edge.breakpoint.location.file}:${edge.breakpoint.location.line})` : ''}`
    : axis === 'width' ? 'no media condition changes there (content-driven)' : 'content or scroll-driven';
  return `${verb} at ${edge.width} ${unit}, clean at ${edge.outside} ${unit}, ${cause}`;
}

function sourceText(element: ExplainElement): string {
  return element.source ? `${element.source.file}:${element.source.line}:${element.source.column}` : '(no source)';
}

function sweepHeader(result: SweepResult): string {
  const seconds = (result.timingsMs.total / 1000).toFixed(1);
  const unit = axisPositionLabel(result.axis);
  const viewport = result.axis === 'width'
    ? `height ${result.height}`
    : `viewport ${result.viewportWidth}x${result.height}`;
  const axisNote = result.axis === 'width' ? '' : `  axis ${result.axis}`;
  return `sweep ${result.url}${axisNote}  ${result.range.from}-${result.range.to} ${unit} (grid ${result.step} ${unit}, edges to 1 ${result.axis === 'text-scale' ? 'unit' : 'px'})  ${viewport} | ${result.summary.findings} finding${result.summary.findings === 1 ? '' : 's'} | ${result.summary.captures} captures, ${seconds} s`;
}

export function formatSweepText(result: SweepResult): string {
  const unit = axisPositionLabel(result.axis);
  const lines = [sweepHeader(result)];
  if (!result.summary.evidenceComplete) {
    lines.push(`EVIDENCE INCOMPLETE: unsettled at ${result.unsettledWidths.length} position(s), incomplete at ${result.incompleteWidths.length}; those positions are never counted as clean.`);
  }
  if (result.findings.length === 0 && result.summary.evidenceComplete) {
    const scope = result.axis === 'scroll' ? 'pointer and viewport rules at the measured scroll positions' : 'these nine rules at the measured positions';
    lines.push(`No findings at any measured position (${result.summary.captures} captures). That covers ${scope}, not every position or state.`);
  } else if (result.findings.length === 0) lines.push(`No findings in the measured nodes (${result.summary.captures} captures), but the evidence is incomplete, so this is not a clean result.`);
  const groups = new Map<string, SweepFinding[]>();
  for (const finding of result.findings) groups.set(finding.target.nodeId, [...(groups.get(finding.target.nodeId) ?? []), finding]);
  for (const findings of groups.values()) {
    const target = findings[0]!.target;
    const label = target.label ? ` "${target.label.replace(/\s+/g, ' ')}"` : '';
    lines.push('');
    lines.push(`${target.selector}${label}  ${sourceText(target)}`);
    for (const finding of findings) {
      for (const range of finding.ranges) {
        const worst = finding.worst ? `; worst at ${finding.worst.width} ${unit}: ${finding.worst.value} ${finding.worst.measure}` : '';
        lines.push(`  ${finding.code} (${finding.severity})  ${range.from}-${range.to} ${unit}${worst}`);
        lines.push(`    ${edgeText(range.start, 'start', result.range.from, result.axis)}; ${edgeText(range.end, 'end', result.range.to, result.axis)}`);
      }
    }
  }
  if (result.breakpoints.length > 0) {
    lines.push('');
    lines.push(`media conditions seen changing: ${result.breakpoints.map((breakpoint) => `${breakpoint.query} at ${breakpoint.changesAt} px${breakpoint.location ? ` (${breakpoint.location.file}:${breakpoint.location.line})` : ''}`).join('; ')}`);
  }
  lines.push('');
  lines.push(`coverage: ${result.summary.captures} captures, ${result.unsettledWidths.length} unsettled, ${result.incompleteWidths.length} incomplete; mean ${result.timingsMs.perCaptureMean} ms per position.`);
  if (result.axis === 'text-scale') lines.push('Limits: root font-size only, not browser zoom; viewport fixed.');
  else if (result.axis === 'scroll') lines.push('Limits: document scrollY only; pointer and OUTSIDE_VIEWPORT only; nested scrollers not swept.');
  else lines.push('Limits: one page resized, not reloaded; a defect living only between two grid widths is missed (--step 1 checks every width); height fixed.');
  return lines.join('\n');
}