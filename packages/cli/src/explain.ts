import { createReport } from '@anwc/report';
import { captureScope, explainResultSchema, inspectOptionsSchema, parseNodeRef } from '@anwc/protocol';
import type { ExplainDeclaration, ExplainElement, ExplainModel, ExplainResult, ExplainSide, Explanation, InspectOptions, Measurement, Snapshot, WhatIf } from '@anwc/protocol';
import type { Page } from 'playwright';
import { CssSourceResolver } from './css-source.js';
import { CliError } from './output.js';
import { launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, snapshotPage, unknownOption, viewport } from './page-session.js';

export interface ExplainCommandOptions {
  inspect: InspectOptions;
  /** A finding id (`f_n12_pointer_blocked_at_samples`) or a capture-scoped ref; all pointer findings when absent. */
  finding?: string;
  whatIfs: boolean;
}

const POINTER_CODES = new Set(['POINTER_BLOCKED_AT_SAMPLES', 'POINTER_PARTIALLY_BLOCKED']);

export const EXPLAIN_LIMITATIONS = [
  'Paint is not measured: a what-if that unblocks the hit test can still leave the blocker painted over the target, and its effect on the rest of the page is not measured.',
  'What-ifs are inline !important overrides applied in this throwaway page and removed again; they are not edits to your source and do not prove a repair (use check --baseline for that).',
  'The paint-order model orders in-flow (non-positioned) content by tree order; a comparison that depends on that is marked estimated.',
  'Stylesheet lines are found for CSS files the Vite dev server injects; CSS-in-JS, <link> stylesheets and <style> blocks in index.html get no file line.',
  'pointer-events: none is never offered as a what-if: it unblocks clicks while the blocker still covers the target.'
];

export function parseExplainArguments(arguments_: string[]): ExplainCommandOptions {
  if (arguments_[0] !== 'explain' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc explain URL [options]', arguments_[0] === 'explain' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc explain http://127.0.0.1:5173/ [options]'. Options: --viewport WIDTHxHEIGHT, --finding ID, --no-what-ifs, --format text|json, --output FILE, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let finding: string | undefined;
  let whatIfs = true;
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    if (option === '--no-what-ifs') { whatIfs = false; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--viewport') input.viewport = viewport(value);
    else if (option === '--finding') finding = value;
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else throw unknownOption(option);
  }
  try {
    return { inspect: inspectOptionsSchema.parse(input), finding, whatIfs };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

type Point = { x: number; y: number };
type HitSummary = { tested: number; blocked: number; results: Array<{ result: string; blockerNodeId: string | null }> };
type RuntimeSide = Omit<ExplainSide, 'contexts'> & { contexts: Array<{ element: ExplainElement; reasons: Array<{ text: string; properties: string[] }> }> };
type RuntimeModel = {
  sharedContext: { element: ExplainElement; reasons: Array<{ text: string; properties: string[] }> };
  target: RuntimeSide;
  blocker: RuntimeSide;
  decidedBy: ExplainModel['decidedBy'];
  predictedTop: 'target' | 'blocker';
  certainty: 'known' | 'estimated';
};
type RuntimeOcclusion = { status: 'modelled'; model: RuntimeModel } | { status: 'unsupported'; reason: string };

type ExplainWindow = Window & { __ANWC__?: { explain?: {
  explainOcclusion(target: string, blocker: string): RuntimeOcclusion;
  hitTestNode(id: string, points: Point[]): HitSummary | null;
  probeStyles(overrides: Array<{ nodeId: string; declarations: Record<string, string> }>, target: string, points: Point[]): Promise<{ after: HitSummary | null; restored: HitSummary | null }>;
  computedValues(id: string, properties: string[]): Record<string, string> | null;
  describeNode(id: string): ExplainElement | null;
} } };

async function runtimeCall<T>(page: Page, method: string, args: unknown[]): Promise<T> {
  return await page.evaluate(async ({ method: name, args: values }) => {
    const api = (window as ExplainWindow).__ANWC__?.explain as Record<string, (...input: unknown[]) => unknown> | undefined;
    if (!api || typeof api[name] !== 'function') throw new Error('ANWC_EXPLAIN_API_MISSING');
    return await api[name]!(...values);
  }, { method, args }) as T;
}

function sameHits(a: HitSummary | null, b: HitSummary | null): boolean {
  if (!a || !b || a.tested !== b.tested) return false;
  return a.results.every((entry, index) => entry.result === b.results[index]!.result && entry.blockerNodeId === b.results[index]!.blockerNodeId);
}

function elementFromMeasurement(node: Measurement): ExplainElement {
  const key = node.semanticKey ? `[data-anwc-key="${node.semanticKey}"]` : '';
  return { nodeId: node.nodeId, tag: node.tag, selector: `${node.tag}${key}`, label: node.label.slice(0, 60), source: node.source };
}

const LAYER_WORDS: Record<ExplainSide['layer'], string> = {
  'negative-z': 'negative z-index',
  'in-flow': 'in-flow content',
  'z-auto-or-zero': 'positioned (z-index auto or 0)',
  'positive-z': 'positive z-index',
  'top-layer': 'top layer'
};

/** Undoes CSS identifier escapes: `z-\[3\]` -> `z-[3]`, `md\:flex` -> `md:flex`, `\31 0` -> `10`. */
function unescapeCssIdentifier(text: string): string {
  return text.replace(/\\([0-9a-fA-F]{1,6}) ?|\\(.)/g,(_match, hex: string | undefined, char: string | undefined) => hex ? String.fromCodePoint(parseInt(hex, 16)) : char!);
}

/**
 * Utility-class CSS (Tailwind and similar) is generated, so its rule has no line in any file on
 * disk. When the winning rule's selector is exactly one class and the element carries that class,
 * the place to change it is the element's class attribute: point at the element's JSX line,
 * marked `estimated` (the class may be written on another line or built by a helper).
 */
export function utilityClassLocation(selector: string | null, classNames: string[], source: { file: string; line: number; column: number } | null): ExplainDeclaration['location'] {
  if (!selector || !source) return null;
  const match = /^\.((?:\\[0-9a-fA-F]{1,6} ?|\\.|[^\s.#:[\],>+~()\\])+)$/.exec(selector.trim());
  if (!match) return null;
  const name = unescapeCssIdentifier(match[1]!);
  if (!classNames.includes(name)) return null;
  return { file: source.file, line: source.line, column: source.column, status: 'estimated', method: `utility class "${name}" in the element's class attribute; the rule comes from a generated stylesheet` };
}

export function explainSentence(model: Omit<ExplainModel, 'sentence' | 'agreesWithHitTest'>): string {
  const shared = model.sharedContext.element.selector;
  const blocker = model.blocker.representative.selector;
  const target = model.target.representative.selector;
  let sentence: string;
  if (model.decidedBy === 'top-layer') {
    sentence = model.predictedTop === 'blocker'
      ? `${blocker} is in the top layer, which paints above every stacking context.`
      : `${target} is in the top layer, which paints above every stacking context.`;
  } else if (model.decidedBy === 'paint-layer') {
    const [above, below] = model.predictedTop === 'blocker' ? [model.blocker, model.target] : [model.target, model.blocker];
    sentence = `Inside ${shared}, ${above.representative.selector} paints in the ${LAYER_WORDS[above.layer]} layer, above ${below.representative.selector} in the ${LAYER_WORDS[below.layer]} layer.`;
  } else if (model.decidedBy === 'z-index') {
    const [above, below] = model.predictedTop === 'blocker' ? [model.blocker, model.target] : [model.target, model.blocker];
    sentence = `Inside ${shared}, ${above.representative.selector} (z-index ${above.zIndex}) paints above ${below.representative.selector} (z-index ${below.zIndex}).`;
  } else {
    const later = model.predictedTop === 'blocker' ? blocker : target;
    sentence = `Inside ${shared}, both sides are in the ${LAYER_WORDS[model.blocker.layer]} layer with z-index ${model.blocker.zIndex}, so the one later in the document (${later}) paints on top.`;
  }
  if (model.target.trapped && model.predictedTop === 'blocker') {
    sentence += ` The target's own z-index cannot lift it past ${blocker}: it paints as part of ${target}.`;
  }
  return sentence;
}

/** The declarations worth naming: what puts each side's representative where it is, and the target's own position and z-index. */
export function declarationRequests(model: RuntimeModel, targetId: string): Array<{ nodeId: string; property: string }> {
  const requests: Array<{ nodeId: string; property: string }> = [];
  const add = (nodeId: string, property: string) => { if (!requests.some((entry) => entry.nodeId === nodeId && entry.property === property)) requests.push({ nodeId, property }); };
  for (const side of [model.blocker, model.target]) {
    const rep = side.representative.nodeId;
    add(rep, 'position');
    add(rep, 'z-index');
    for (const link of side.contexts) if (link.element.nodeId === rep) for (const reason of link.reasons) for (const property of reason.properties) add(rep, property);
  }
  add(targetId, 'position');
  add(targetId, 'z-index');
  if (model.sharedContext.element.tag !== 'html') for (const reason of model.sharedContext.reasons) for (const property of reason.properties) add(model.sharedContext.element.nodeId, property);
  return requests;
}

/** The style overrides worth measuring for one modelled occlusion, most common first. */
export function whatIfPlans(model: RuntimeModel, target: ExplainElement): Array<{ id: string; description: string; changes: Array<{ nodeId: string; declarations: Record<string, string> }> }> {
  const above = String(Math.max(model.blocker.zIndex, 0) + 1);
  const plans: Array<{ id: string; description: string; changes: Array<{ nodeId: string; declarations: Record<string, string> }> }> = [];
  plans.push({ id: 'target-z-index', description: `${target.selector} { z-index: ${above} }`, changes: [{ nodeId: target.nodeId, declarations: { 'z-index': above } }] });
  plans.push({ id: 'target-positioned-z-index', description: `${target.selector} { position: relative; z-index: ${above} }`, changes: [{ nodeId: target.nodeId, declarations: { position: 'relative', 'z-index': above } }] });
  if (model.target.trapped) {
    const rep = model.target.representative;
    const declarations: Record<string, string> = { 'z-index': above };
    if (model.target.layer === 'in-flow') declarations.position = 'relative';
    plans.push({ id: 'target-context-z-index', description: `${rep.selector} { ${Object.entries(declarations).map(([key, value]) => `${key}: ${value}`).join('; ')} }`, changes: [{ nodeId: rep.nodeId, declarations }] });
  }
  if (model.blocker.zIndex !== 0) {
    plans.push({ id: 'blocker-z-index-auto', description: `${model.blocker.representative.selector} { z-index: auto }`, changes: [{ nodeId: model.blocker.representative.nodeId, declarations: { 'z-index': 'auto' } }] });
  }
  return plans;
}

function outcomeFor(before: number, after: number): WhatIf['outcome'] {
  if (after === 0) return 'unblocked';
  if (after < before) return 'partly-unblocked';
  return 'still-blocked';
}

function selectFindings(snapshot: Snapshot, scope: string | null, requested: string | undefined) {
  const pointer = snapshot.findings.filter((finding) => POINTER_CODES.has(finding.code));
  if (requested === undefined) return pointer;
  const parsed = parseNodeRef(requested);
  if (parsed && parsed.scope !== scope) {
    throw new CliError('CAPTURE_STALE', `--finding ${requested} belongs to another capture (${parsed.scope}); this capture is ${scope ?? 'unscoped'}.`, 'REF_FROM_OTHER_CAPTURE', {
      details: { ref: requested, refScope: parsed.scope, captureScope: scope },
      recovery: { retryable: false },
      hint: 'Every explain run captures the page again, so a scoped ref from an earlier run cannot match. Pass the bare finding id (f_n12_pointer_blocked_at_samples) instead.'
    });
  }
  const id = parsed ? parsed.id : requested;
  const match = snapshot.findings.find((finding) => finding.findingId === id);
  if (!match) throw new CliError('INVALID_USAGE', `No finding '${id}' in this capture.`, 'FINDING_NOT_FOUND', { hint: 'Run without --finding to explain every pointer finding.' });
  if (!POINTER_CODES.has(match.code)) {
    throw new CliError('INVALID_USAGE', `Finding '${id}' is ${match.code}; explain covers POINTER_BLOCKED_AT_SAMPLES and POINTER_PARTIALLY_BLOCKED.`, 'FINDING_NOT_EXPLAINABLE');
  }
  return [match];
}

async function explainOne(page: Page, resolver: CssSourceResolver, snapshot: Snapshot, finding: Snapshot['findings'][number], scope: string | null, runWhatIfs: boolean): Promise<Explanation> {
  const node = snapshot.nodes.find((candidate) => candidate.nodeId === finding.nodeId)!;
  const targetElement = await runtimeCall<ExplainElement | null>(page, 'describeNode', [node.nodeId]) ?? elementFromMeasurement(node);
  const samples = node.pointer.status === 'unknown' ? [] : node.pointer.value.samples;
  const points = samples.map((sample) => ({ x: sample.x, y: sample.y }));
  const counts = new Map<string, number>();
  for (const sample of samples) if (sample.result === 'blocked' && sample.blockerNodeId) counts.set(sample.blockerNodeId, (counts.get(sample.blockerNodeId) ?? 0) + 1);
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const blocked = samples.filter((sample) => sample.result === 'blocked').length;
  const base = {
    findingId: finding.findingId,
    findingRef: scope ? `${scope}:${finding.findingId}` : null,
    code: finding.code,
    target: targetElement,
    limitations: [] as string[]
  };
  if (ranked.length === 0) {
    return { ...base, blocker: null, samples: { tested: samples.length, blocked, byBlocker: 0 }, status: 'unsupported', reason: 'The element on top was not captured (node cap reached, or it is inside an uninspected frame or shadow root).', model: null, declarations: [], whatIfs: [] };
  }
  const [blockerId, byBlocker] = ranked[0]!;
  const blockerElement = await runtimeCall<ExplainElement | null>(page, 'describeNode', [blockerId]);
  if (ranked.length > 1) base.limitations.push(`${ranked.length} different elements block the samples; this explains the most frequent one (${byBlocker} of ${blocked}).`);
  const sampleCounts = { tested: samples.length, blocked, byBlocker };
  const baseline = await runtimeCall<HitSummary | null>(page, 'hitTestNode', [node.nodeId, points]);
  if (!baseline || baseline.blocked !== blocked) {
    return { ...base, blocker: blockerElement, samples: sampleCounts, status: 'unexplained', reason: 'The page changed between the capture and the explanation: the hit test no longer gives the captured result.', model: null, declarations: [], whatIfs: [] };
  }
  const occlusion = await runtimeCall<RuntimeOcclusion>(page, 'explainOcclusion', [node.nodeId, blockerId]);
  if (occlusion.status === 'unsupported') {
    return { ...base, blocker: blockerElement, samples: sampleCounts, status: 'unsupported', reason: occlusion.reason, model: null, declarations: [], whatIfs: [] };
  }
  const runtimeModel = occlusion.model;
  const agrees = runtimeModel.predictedTop === 'blocker';
  const toLink = (link: RuntimeModel['sharedContext']) => ({ element: link.element, reasons: link.reasons.map((reason) => reason.text) });
  const toSide = (side: RuntimeSide): ExplainSide => ({ ...side, contexts: side.contexts.map(toLink) });
  const partial = {
    sharedContext: toLink(runtimeModel.sharedContext), target: toSide(runtimeModel.target), blocker: toSide(runtimeModel.blocker),
    decidedBy: runtimeModel.decidedBy, predictedTop: runtimeModel.predictedTop, certainty: runtimeModel.certainty
  };
  const model: ExplainModel = { ...partial, agreesWithHitTest: agrees, sentence: explainSentence(partial) };

  const declarations: ExplainDeclaration[] = [];
  for (const request of declarationRequests(runtimeModel, node.nodeId)) {
    const values = await runtimeCall<Record<string, string> | null>(page, 'computedValues', [request.nodeId, [request.property]]);
    const declaration = await resolver.resolve(request, values?.[request.property] ?? '');
    if (declaration.origin === 'author' && !declaration.location) {
      const owner = snapshot.nodes.find((candidate) => candidate.nodeId === request.nodeId);
      const classNames = await page.evaluate((id) => {
        const explain = (window as Window & { __ANWC__?: { explain?: { elementForNodeId(id: string): Element | null } } }).__ANWC__?.explain;
        const element = explain?.elementForNodeId(id);
        return element ? [...element.classList] : [];
      }, request.nodeId);
      declaration.location = utilityClassLocation(declaration.selector, classNames, owner?.source ?? null);
    }
    declarations.push(declaration);
  }
  if (!agrees) {
    const pointerEvents = node.interaction.pointerEvents;
    const reason = pointerEvents === 'none'
      ? 'The target has pointer-events: none, so the hit test skips it whatever the paint order.'
      : 'The paint-order model puts the target on top, but the browser hit test lands on the blocker. The model does not cover this case.';
    return { ...base, blocker: blockerElement, samples: sampleCounts, status: 'unexplained', reason, model, declarations, whatIfs: [] };
  }

  const whatIfs: WhatIf[] = [];
  if (runWhatIfs) {
    let reliable = true;
    for (const plan of whatIfPlans(runtimeModel, targetElement)) {
      if (!reliable) {
        whatIfs.push({ ...plan, tested: points.length, blockedBefore: blocked, blockedAfter: null, outcome: 'not-measured', restored: false });
        continue;
      }
      const probe = await runtimeCall<{ after: HitSummary | null; restored: HitSummary | null }>(page, 'probeStyles', [plan.changes, node.nodeId, points]);
      const restored = sameHits(probe.restored, baseline);
      if (!restored) reliable = false;
      whatIfs.push({
        ...plan,
        tested: points.length,
        blockedBefore: blocked,
        blockedAfter: probe.after ? probe.after.blocked : null,
        outcome: probe.after ? outcomeFor(blocked, probe.after.blocked) : 'not-measured',
        restored
      });
    }
    if (!reliable) base.limitations.push('The page did not return to its original hit-test result after a what-if; later what-ifs were not measured.');
  }
  if (model.certainty === 'estimated') base.limitations.push('The deciding comparison orders in-flow content by tree order, which is a simplification.');
  return { ...base, blocker: blockerElement, samples: sampleCounts, status: 'explained', reason: null, model, declarations, whatIfs };
}

export async function explainUrl(options: ExplainCommandOptions): Promise<ExplainResult> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      const snapshot = await snapshotPage(opened, options.inspect);
      const captured = performance.now();
      const scope = captureScope(createReport(snapshot).input.captureHash);
      const findings = selectFindings(snapshot, scope, options.finding);
      const hasApi = await opened.page.evaluate(() => Boolean((window as ExplainWindow).__ANWC__?.explain));
      if (!hasApi && findings.length > 0) {
        throw new CliError('RUNTIME_MISSING', 'This page runs an ANWC runtime without the explain API.', 'EXPLAIN_API_MISSING', {
          hint: 'Rebuild and restart the dev server so it loads the current @anwc/vite-plugin and @anwc/runtime (npm run build).'
        });
      }
      const resolver = await CssSourceResolver.open(opened.page);
      const explanations: Explanation[] = [];
      try {
        for (const finding of findings) explanations.push(await explainOne(opened.page, resolver, snapshot, finding, scope, options.whatIfs));
      } finally {
        await resolver.close();
      }
      const finished = performance.now();
      const summary = { pointerFindings: explanations.length, explained: 0, unexplained: 0, unsupported: 0 };
      for (const explanation of explanations) summary[explanation.status] += 1;
      return explainResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'explain',
        url: options.inspect.url,
        viewport: snapshot.page.viewport,
        captureId: snapshot.captureId,
        captureScope: scope,
        evidence: { settled: snapshot.readiness.settled, complete: snapshot.coverage.complete },
        summary,
        explanations,
        limitations: EXPLAIN_LIMITATIONS,
        timingsMs: { capture: Math.round(captured - started), explain: Math.round(finished - captured), total: Math.round(finished - started) }
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

/** 3 when the capture behind the explanation was incomplete or unsettled, else 0. Explanations are data. */
export function explainExitCode(result: ExplainResult): 0 | 3 {
  return result.evidence.settled && result.evidence.complete ? 0 : 3;
}

function where(element: ExplainElement | null): string {
  if (!element) return '(not captured)';
  const label = element.label ? ` "${element.label.replace(/\s+/g, ' ')}"` : '';
  const source = element.source ? `  ${element.source.file}:${element.source.line}:${element.source.column}` : '  (no source)';
  return `${element.selector}${label}${source}`;
}

function declarationLine(declaration: ExplainDeclaration, elements: Map<string, ExplainElement>): string {
  const element = elements.get(declaration.nodeId)?.selector ?? declaration.nodeId;
  const head = `${element} { ${declaration.property}: ${declaration.value} }`;
  let from: string;
  if (declaration.origin === 'initial') from = 'not declared (initial value)';
  else if (declaration.origin === 'user-agent') from = 'browser default style';
  else if (declaration.origin === 'inline') from = 'inline style attribute';
  else if (declaration.origin === 'unknown') from = 'source unknown';
  else if (declaration.location) from = `${declaration.location.file}:${declaration.location.line}:${declaration.location.column}${declaration.selector ? `  (${declaration.selector})` : ''}${declaration.location.status === 'estimated' ? '  [estimated]' : ''}`;
  else from = `author rule${declaration.selector ? ` ${declaration.selector}` : ''}, no file line`;
  return `    ${head.padEnd(52)} ${from}`;
}

function sideLine(label: string, element: ExplainElement | null, side: ExplainSide): string {
  const rep = side.representative.selector;
  const own = element?.selector ?? rep;
  const why = side.contexts.find((link) => link.element.nodeId === side.representative.nodeId)?.reasons.join('; ');
  const subject = side.representative.nodeId === element?.nodeId ? own
    : side.trapped ? `${own} is inside stacking context ${rep}` : `${own} paints with positioned ancestor ${rep}`;
  return `    ${label}: ${subject}: ${LAYER_WORDS[side.layer]} layer, z-index ${side.zIndex}${why ? ` (${why})` : ''}`;
}

function decidedLine(model: ExplainModel): string {
  const detail = model.decidedBy === 'z-index' ? ` (${model.blocker.zIndex} vs ${model.target.zIndex})`
    : model.decidedBy === 'paint-layer' ? ` (${LAYER_WORDS[model.blocker.layer]} vs ${LAYER_WORDS[model.target.layer]})` : '';
  return `    decided by: ${model.decidedBy}${detail}${model.certainty === 'estimated' ? ' [estimated]' : ''}`;
}

export function formatExplainText(result: ExplainResult): string {
  const { summary } = result;
  const lines = [`explain ${result.url} ${result.viewport.width}x${result.viewport.height} | ${summary.pointerFindings} pointer finding${summary.pointerFindings === 1 ? '' : 's'}: ${summary.explained} explained, ${summary.unexplained} unexplained, ${summary.unsupported} unsupported`];
  if (!result.evidence.settled || !result.evidence.complete) lines.push('EVIDENCE INCOMPLETE: the capture was unsettled or incomplete; these explanations cover only what was measured.');
  if (summary.pointerFindings === 0) lines.push('No pointer findings in this capture, so there is nothing to explain. This says nothing about other rules or other states.');
  for (const explanation of result.explanations) {
    lines.push('');
    lines.push(`${explanation.code}  ${where(explanation.target)}${explanation.findingRef ? `  [${explanation.findingRef}]` : ''}`);
    if (explanation.blocker) lines.push(`  covered by ${where(explanation.blocker)}  (${explanation.samples.byBlocker} of ${explanation.samples.tested} samples)`);
    if (explanation.status !== 'explained') {
      lines.push(`  ${explanation.status.toUpperCase()}: ${explanation.reason}`);
    }
    const model = explanation.model;
    if (model) {
      lines.push(`  why${model.agreesWithHitTest ? ' (agrees with the browser hit test)' : ' (model DISAGREES with the hit test; not an explanation)'}: ${model.sentence}`);
      const shared = model.sharedContext;
      lines.push(`    shared stacking context: ${shared.element.selector} (${shared.reasons.join('; ')})`);
      lines.push(sideLine('blocker', explanation.blocker, model.blocker));
      lines.push(sideLine('target ', explanation.target, model.target));
      lines.push(decidedLine(model));
    }
    if (explanation.declarations.length > 0) {
      const elements = new Map<string, ExplainElement>();
      for (const element of [explanation.target, explanation.blocker, model?.sharedContext.element, model?.target.representative, model?.blocker.representative]) if (element) elements.set(element.nodeId, element);
      lines.push('  declarations:');
      for (const declaration of explanation.declarations) lines.push(declarationLine(declaration, elements));
    }
    if (explanation.whatIfs.length > 0) {
      lines.push(`  measured what-ifs (inline override, hit test at the same ${explanation.samples.tested} points, then removed):`);
      for (const whatIf of explanation.whatIfs) {
        const result_ = whatIf.blockedAfter === null ? 'not measured' : `${whatIf.blockedAfter}/${whatIf.tested} blocked: ${whatIf.outcome}`;
        lines.push(`    ${whatIf.description.padEnd(52)} ${result_}${whatIf.restored ? '' : ' (page not restored)'}`);
      }
    }
    for (const limitation of explanation.limitations) lines.push(`  note: ${limitation}`);
  }
  lines.push('');
  lines.push('Limits: paint is not measured; what-ifs are measured overrides, not repairs; see --format json for all limitations.');
  return lines.join('\n');
}
