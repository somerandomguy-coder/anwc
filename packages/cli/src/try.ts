import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { diagnose } from '@anwc/diagnostics';
import { inspectOptionsSchema, rawCaptureSchema, SWEEP_MAX_CAPTURES, sweepResultSchema, tryResultSchema, unwrapEnvelope } from '@anwc/protocol';
import type { ExplainElement, InspectOptions, Measurement, SweepFinding, SweepResult, TryEdit, TryResult } from '@anwc/protocol';
import type { Intervention } from '@anwc/protocol/intervene';
import type { Page } from 'playwright';
import { applyIntervention, closeInterventionSession, openInterventionSession, restoreIntervention, type InterventionSession } from './intervene.js';
import { CliError } from './output.js';
import { capturePage, launchInspectBrowser, missingValue, openInspectPage, parseUrl, positiveInteger, unknownOption } from './page-session.js';
import {
  buildSweepFindings,
  compareTryFindings,
  compareTryMovement,
  gridWidths,
  sweepWidths,
  type WidthObservation
} from './sweep-range.js';

export interface TryCommandOptions {
  inspect: InspectOptions;
  from: number;
  to: number;
  step: number;
  height: number;
  edits: TryEdit[];
  beforeFile: string | null;
}

export const TRY_LIMITATIONS = [
  'Predictions apply edits in this throwaway page through DevTools; build transforms (PostCSS, Tailwind JIT for a class not yet generated) can make the real file edit behave differently.',
  'Only one page state and width axis are measured; reload-only layout is not compared.',
  'Not a repair verdict: grade a real edit with check --baseline.',
  'class-on refuses a class that does not appear in readable stylesheet text (CLASS_NOT_GENERATED).'
];

export function parseTryEdit(raw: string): TryEdit {
  const css = raw.match(/^css:"([^"]+):(\d+)\s+([^"]+)"$/);
  if (css) return { raw, kind: 'css' };
  const cssOff = raw.match(/^css-off:([^:]+):(\d+)$/);
  if (cssOff) return { raw, kind: 'css-off' };
  const addCss = raw.match(/^add-css:"([^"]+)"$/);
  if (addCss) return { raw, kind: 'add-css' };
  const classOff = raw.match(/^class-off:([^:]+):(\d+)\s+(\S+)$/);
  if (classOff) return { raw, kind: 'class-off' };
  const classOn = raw.match(/^class-on:([^:]+):(\d+)\s+(\S+)$/);
  if (classOn) return { raw, kind: 'class-on' };
  throw new CliError('INVALID_USAGE', `Unrecognized --edit ${JSON.stringify(raw)}.`, 'INVALID_OPTION_VALUE', {
    hint: 'Forms: css:"file:line prop: value", css-off:file:line, add-css:".sel { decl }", class-off:file:line class, class-on:file:line class.'
  });
}

export function parseTryArguments(arguments_: string[]): TryCommandOptions {
  if (arguments_[0] !== 'try' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc try URL [options]', arguments_[0] === 'try' ? 'USAGE' : 'UNKNOWN_COMMAND', {
      hint: "Run 'anwc try http://127.0.0.1:5173/ --edit EDIT [options]'. Options: --edit, --before FILE, --from, --to, --step, --height, --format text|json, --output FILE, --timeout-ms N, --ready-selector CSS, --runtime-only."
    });
  }
  const input: Record<string, unknown> = { url: parseUrl(arguments_[1]) };
  let from = 320;
  let to = 1920;
  let step = 16;
  let height = 900;
  let beforeFile: string | null = null;
  const edits: TryEdit[] = [];
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--edit') edits.push(parseTryEdit(value));
    else if (option === '--before') beforeFile = value;
    else if (option === '--from') from = positiveInteger(value, option);
    else if (option === '--to') to = positiveInteger(value, option);
    else if (option === '--step') step = positiveInteger(value, option);
    else if (option === '--height') height = positiveInteger(value, option);
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else throw unknownOption(option);
  }
  if (edits.length === 0 && !beforeFile) {
    throw new CliError('INVALID_USAGE', 'try needs at least one --edit or --before SWEEP.json.', 'MISSING_OPTION');
  }
  if (from > to) throw new CliError('INVALID_USAGE', `--from (${from}) must not exceed --to (${to}).`, 'INVALID_OPTION_VALUE');
  if (gridWidths(from, to, step).length > SWEEP_MAX_CAPTURES / 2) {
    throw new CliError('INVALID_USAGE', `--step ${step} from ${from} to ${to} needs too many grid captures.`, 'INVALID_OPTION_VALUE', {
      hint: 'Use a larger --step or a narrower --from/--to range.'
    });
  }
  try {
    return { inspect: inspectOptionsSchema.parse({ ...input, viewport: { width: from, height } }), from, to, step, height, edits, beforeFile };
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
  }
}

type SourceLineRef = { file: string; line: number };
type ClassOnRollback = { siteId: string; className: string; removed: boolean };

function representativeNodeId(nodes: Measurement[]): string | null {
  const candidate = nodes.find((node) => node.box && !node.truncated) ?? nodes[0];
  return candidate?.nodeId ?? null;
}

function fileKey(cwd: string, file: string): string {
  const absolute = isAbsolute(file) ? file : resolve(cwd, file);
  return relative(cwd, absolute).split('\\').join('/');
}

function parseSourceLine(spec: string): SourceLineRef {
  const match = spec.match(/^(.+):(\d+)$/);
  if (!match) throw new CliError('INVALID_USAGE', `Expected file:line, got ${JSON.stringify(spec)}.`, 'INVALID_OPTION_VALUE');
  return { file: match[1]!.replace(/\\/g, '/'), line: Number(match[2]) };
}

class TryEditSession {
  private readonly headers = new Map<string, { styleSheetId: string; sourceURL: string; ownerNode?: number; startLine: number; isInline: boolean }>();
  private readonly applied: Intervention[] = [];
  private readonly classOnRollbacks: ClassOnRollback[] = [];
  private readonly siteBySource = new Map<string, string>();

  private constructor(
    private readonly session: InterventionSession,
    private readonly page: Page,
    private readonly cwd: string,
    private readonly catalogNodes: Measurement[]
  ) {
    session.cdp.on('CSS.styleSheetAdded', (event: { header: { styleSheetId: string; sourceURL: string; ownerNode?: number; startLine: number; isInline: boolean } }) => {
      this.headers.set(event.header.styleSheetId, event.header);
    });
  }

  static async open(page: Page, cwd: string, nodes: Measurement[]): Promise<TryEditSession> {
    const interventionSession = await openInterventionSession(page);
    const opened = new TryEditSession(interventionSession, page, cwd, nodes);
    try {
      const all = await interventionSession.cdp.send('CSS.getAllStyleSheets' as 'CSS.enable') as { headers?: Array<{ styleSheetId: string; sourceURL: string; ownerNode?: number; startLine: number; isInline: boolean }> };
      for (const header of all.headers ?? []) opened.headers.set(header.styleSheetId, header);
    } catch { /* older CDP: rely on styleSheetAdded */ }
    for (const node of nodes) {
      if (node.source && node.siteId) opened.siteBySource.set(`${node.source.file}:${node.source.line}`, node.siteId);
    }
    return opened;
  }

  async close(): Promise<void> {
    await closeInterventionSession(this.session);
  }

  private async ruleAtDiskLine(file: string, line: number): Promise<{ selector: string; property: string; value: string }> {
    const lines = (await readFile(resolve(this.cwd, file), 'utf8')).split(/\r?\n/);
    const ruleLine = lines[line - 1] ?? '';
    const singleLine = ruleLine.match(/^\s*([^{]+)\{\s*([\w-]+)\s*:\s*([^;]+);?\s*\}/);
    if (singleLine) return { selector: singleLine[1]!.trim(), property: singleLine[2]!, value: singleLine[3]!.trim() };
    const selectorLine = lines.slice(0, line).reverse().find((text) => text.includes('{'));
    const selectorMatch = selectorLine?.match(/^\s*([^{]+)\{/);
    const propertyMatch = ruleLine.match(/^\s*([\w-]+)\s*:\s*([^;]+);?/);
    if (!selectorMatch || !propertyMatch) throw new CliError('INVALID_USAGE', `Could not parse a rule at ${file}:${line}.`, 'INVALID_OPTION_VALUE');
    return { selector: selectorMatch[1]!.trim(), property: propertyMatch[1]!, value: propertyMatch[2]!.trim() };
  }

  private async injectOverride(selector: string, declaration: string): Promise<void> {
    await this.page.evaluate(({ selector: sel, body }) => {
      const style = document.createElement('style');
      style.setAttribute('data-anwc-try', '1');
      style.textContent = `${sel} { ${body} !important; }`;
      document.head.appendChild(style);
    }, { selector, body: declaration });
  }

  private async editDeclarationAtLine(file: string, line: number, replaceWith: string | null): Promise<void> {
    const { selector, property } = await this.ruleAtDiskLine(file, line);
  if (replaceWith === null) await this.injectOverride(selector, `${property}: initial`);
    else await this.injectOverride(selector, replaceWith.includes(':') ? replaceWith : `${property}: ${replaceWith}`);
  }

  private async appendRule(cssText: string): Promise<void> {
    await this.page.evaluate((rule) => {
      const style = document.createElement('style');
      style.setAttribute('data-anwc-try', '1');
      style.textContent = rule;
      document.head.appendChild(style);
    }, cssText);
  }

  private async classExists(className: string): Promise<boolean> {
    for (const styleSheetId of this.headers.keys()) {
      try {
        const { text } = await this.session.cdp.send('CSS.getStyleSheetText', { styleSheetId }) as { text: string };
        if (new RegExp(`\\.${className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|[\\s{:,])`).test(text)) return true;
      } catch { /* unreadable sheet */ }
    }
    return false;
  }

  private async toggleClass(source: SourceLineRef, className: string, add: boolean): Promise<void> {
    const siteId = this.siteBySource.get(`${source.file}:${source.line}`);
    if (!siteId) throw new CliError('INVALID_USAGE', `No stamped source site for ${source.file}:${source.line}.`, 'INVALID_OPTION_VALUE');
    if (add && !(await this.classExists(className))) {
      throw new CliError('INVALID_USAGE', `Class ${className} is not in generated CSS (CLASS_NOT_GENERATED).`, 'CLASS_NOT_GENERATED');
    }
    await this.page.evaluate(({ site, token, enable }) => {
      for (const element of document.querySelectorAll(`[data-anwc-site="${site}"]`)) {
        if (enable) element.classList.add(token);
        else element.classList.remove(token);
      }
    }, { site: siteId, token: className, enable: add });
    this.classOnRollbacks.push({ siteId, className, removed: !add });
  }

  private async applyDeclarationOff(source: SourceLineRef): Promise<void> {
    const { selector, property } = await this.ruleAtDiskLine(source.file, source.line);
    const nodeId = representativeNodeId(this.catalogNodes);
    if (!nodeId) {
      throw new CliError('INVALID_USAGE', 'No measured nodes to apply a stylesheet edit.', 'INVALID_OPTION_VALUE');
    }
    const intervention: Intervention = { kind: 'declaration-off', nodeId, property, selector, styleSheetId: null };
    try {
      await applyIntervention(this.session, intervention);
      this.applied.push(intervention);
    } catch {
      await this.injectOverride(selector, `${property}: initial`);
    }
  }

  private async applyClassOff(source: SourceLineRef, className: string): Promise<void> {
    const siteId = this.siteBySource.get(`${source.file}:${source.line}`);
    if (!siteId) throw new CliError('INVALID_USAGE', `No stamped source site for ${source.file}:${source.line}.`, 'INVALID_OPTION_VALUE');
    const intervention: Intervention = { kind: 'class-off', siteId, className };
    await applyIntervention(this.session, intervention);
    this.applied.push(intervention);
  }

  async apply(edit: TryEdit): Promise<void> {
    if (edit.kind === 'css') {
      const match = edit.raw.match(/^css:"([^"]+):(\d+)\s+([^"]+)"$/)!;
      const source = parseSourceLine(`${match[1]}:${match[2]}`);
      await this.editDeclarationAtLine(source.file, source.line, match[3]!);
      return;
    }
    if (edit.kind === 'css-off') {
      const match = edit.raw.match(/^css-off:([^:]+):(\d+)$/)!;
      await this.applyDeclarationOff(parseSourceLine(`${match[1]}:${match[2]}`));
      return;
    }
    if (edit.kind === 'add-css') {
      const match = edit.raw.match(/^add-css:"([^"]+)"$/)!;
      await this.appendRule(match[1]!);
      return;
    }
    if (edit.kind === 'class-off') {
      const match = edit.raw.match(/^class-off:([^:]+):(\d+)\s+(\S+)$/)!;
      await this.applyClassOff(parseSourceLine(`${match[1]}:${match[2]}`), match[3]!);
      return;
    }
    const match = edit.raw.match(/^class-on:([^:]+):(\d+)\s+(\S+)$/)!;
    await this.toggleClass(parseSourceLine(`${match[1]}:${match[2]}`), match[3]!, true);
  }

  async restoreAll(): Promise<void> {
    for (const intervention of [...this.applied].reverse()) await restoreIntervention(this.session, intervention);
    this.applied.length = 0;
    for (const undo of [...this.classOnRollbacks].reverse()) {
      await this.page.evaluate(({ siteId, className, removed }) => {
        for (const element of document.querySelectorAll(`[data-anwc-site="${siteId}"]`)) {
          if (removed) element.classList.add(className);
          else element.classList.remove(className);
        }
      }, undo);
    }
    this.classOnRollbacks.length = 0;
    await this.page.evaluate(() => { document.querySelectorAll('style[data-anwc-try]').forEach((node) => node.remove()); });
  }
}

function elementFrom(node: Measurement): ExplainElement {
  const key = node.semanticKey ? `[data-anwc-key="${node.semanticKey}"]` : '';
  return { nodeId: node.nodeId, tag: node.tag, selector: `${node.tag}${key}`, label: node.label.slice(0, 60), source: node.source };
}

function observationFindings(raw: Awaited<ReturnType<typeof capturePage>>, width: number, media: Map<string, boolean>): WidthObservation {
  const nodes = new Map(raw.nodes.map((node) => [node.nodeId, node]));
  const findings = new Map<string, { finding: ReturnType<typeof diagnose>[number]; node: Measurement | undefined }>();
  for (const finding of diagnose(raw)) findings.set(`${finding.code}|node:${finding.nodeId}`, { finding, node: nodes.get(finding.nodeId) });
  const boxes = new Map<string, { x: number; y: number; width: number; height: number }>();
  for (const node of raw.nodes) if (node.box) boxes.set(node.nodeId, node.box);
  const inspected = new Set(raw.nodes.filter((node) => !node.truncated).map((node) => node.nodeId));
  return { width, settled: raw.readiness.settled, complete: raw.coverage.complete, findings, media, inspected, boxes };
}

async function loadBeforeSweep(path: string, cwd: string): Promise<SweepResult> {
  let json: unknown;
  try {
    json = JSON.parse(await readFile(resolve(cwd, path), 'utf8'));
  } catch {
    throw new CliError('INVALID_USAGE', `Could not read --before file ${path}.`, 'INPUT_UNREADABLE');
  }
  const unwrapped = unwrapEnvelope(json);
  if (unwrapped.wrapped && 'error' in unwrapped) throw new CliError('INVALID_USAGE', '--before file is an error envelope.', 'INPUT_IS_ERROR_ENVELOPE');
  try {
    return sweepResultSchema.parse(unwrapped.value);
  } catch (error) {
    throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid sweep payload.', 'INPUT_SCHEMA_MISMATCH');
  }
}

function flattenSweepFindings(result: SweepResult): SweepFinding[] {
  return result.findings;
}

export async function tryUrl(options: TryCommandOptions): Promise<TryResult> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  try {
    const opened = await openInspectPage(browser, options.inspect);
    try {
      const queries: string[] = await opened.page.evaluate(() => {
        const found = new Set<string>();
        for (const sheet of document.styleSheets) {
          try {
            for (const rule of sheet.cssRules) if (rule instanceof CSSMediaRule && /width/i.test(rule.media.mediaText)) found.add(rule.media.mediaText);
          } catch { /* cross-origin */ }
        }
        return [...found];
      });
      const mediaAt = async () => new Map(Object.entries(await opened.page.evaluate((list) => Object.fromEntries(list.map((query) => [query, matchMedia(query).matches])), queries)));
      let captureTime = 0;
      let captures = 0;
      let catalogNodes: Measurement[] = [];
      const measure = async (width: number): Promise<WidthObservation> => {
        const begun = performance.now();
        await opened.page.setViewportSize({ width, height: options.height });
        const raw = rawCaptureSchema.parse(await capturePage(opened.page, options.inspect, opened.cspViolations));
        catalogNodes = raw.nodes;
        const observation = observationFindings(raw, width, await mediaAt());
        captureTime += performance.now() - begun;
        captures += 1;
        return observation;
      };
      const predict = options.edits.length > 0;
      const beforeObserved = predict ? await sweepWidths(options.from, options.to, options.step, measure) : new Map<number, WidthObservation>();
      const session = predict ? await TryEditSession.open(opened.page, process.cwd(), catalogNodes) : null;
      const nodeCatalog = new Map<string, ExplainElement>();
      for (const observation of beforeObserved.values()) {
        for (const entry of observation.findings.values()) if (entry.node) nodeCatalog.set(entry.node.nodeId, elementFrom(entry.node));
      }
      if (predict && session) {
        for (const edit of options.edits) await session.apply(edit);
        await opened.page.waitForTimeout(250);
      }
      const afterObserved = await sweepWidths(options.from, options.to, options.step, measure);
      let restoreProven = true;
      if (predict && session) {
        await session.restoreAll();
        const restoreCheck = await measure(options.from);
        const baseline = beforeObserved.get(options.from);
        restoreProven = baseline !== undefined && [...baseline.findings.keys()].sort().join() === [...restoreCheck.findings.keys()].sort().join();
        await session.close();
      }

      const mode = options.beforeFile ? 'compare' : 'predict';
      const comparedBefore = options.beforeFile
        ? flattenSweepFindings(await loadBeforeSweep(options.beforeFile, process.cwd()))
        : buildSweepFindings(beforeObserved, []);
      const comparedAfter = buildSweepFindings(afterObserved, []);
      if (nodeCatalog.size === 0) {
        for (const observation of afterObserved.values()) {
          for (const entry of observation.findings.values()) if (entry.node) nodeCatalog.set(entry.node.nodeId, elementFrom(entry.node));
        }
      }
      const delta = compareTryFindings(comparedBefore, comparedAfter);
      const moved = predict ? compareTryMovement(beforeObserved, afterObserved, nodeCatalog) : [];
      const widths = [...new Set([...beforeObserved.keys(), ...afterObserved.keys()])].sort((a, b) => a - b);
      const afterWidths = [...afterObserved.keys()].sort((a, b) => a - b);
      const unsettledWidths = afterWidths.filter((width) => !afterObserved.get(width)?.settled);
      const incompleteWidths = afterWidths.filter((width) => !afterObserved.get(width)?.complete);
      const total = performance.now() - started;
      return tryResultSchema.parse({
        schemaVersion: '0.1',
        kind: 'try',
        url: options.inspect.url,
        height: options.height,
        range: { from: options.from, to: options.to },
        step: options.step,
        mode,
        edits: options.edits,
        beforeFile: options.beforeFile,
        measuredWidths: widths,
        unsettledWidths,
        incompleteWidths,
        resolved: delta.resolved,
        introduced: delta.introduced,
        unchanged: delta.unchanged,
        moved,
        summary: {
          resolved: delta.resolved.length,
          introduced: delta.introduced.length,
          unchanged: delta.unchanged.length,
          movedElements: moved.length,
          evidenceComplete: unsettledWidths.length === 0 && incompleteWidths.length === 0 && restoreProven,
          restoreProven
        },
        limitations: TRY_LIMITATIONS,
        timingsMs: { total: Math.round(total), perCaptureMean: captures === 0 ? 0 : Math.round(captureTime / captures) }
      });
    } finally {
      await opened.context.close();
    }
  } finally {
    await browser.close();
  }
}

function rangeText(ranges: Array<{ from: number; to: number }>, nowhere = 'nowhere'): string {
  if (ranges.length === 0) return nowhere;
  return ranges.map((range) => range.from === range.to ? `${range.from}` : `${range.from}–${range.to}`).join(', ') + ' px';
}

function sourceText(element: ExplainElement): string {
  return element.source ? `${element.source.file}:${element.source.line}:${element.source.column}` : '(no source)';
}

function deltaLine(prefix: string, item: TryResult['resolved'][number], verb: string): string {
  const label = item.target.label ? ` "${item.target.label.replace(/\s+/g, ' ')}"` : '';
  return `  ${prefix}  ${item.code}  ${item.target.selector}${label}  ${sourceText(item.target)}    ${verb} ${rangeText(item.ranges)}`;
}

export function formatTryText(result: TryResult): string {
  const head = result.edits.map((edit) => edit.raw).join(', ') || `compare ${result.beforeFile}`;
  const lines = [`try  ${head}   ${result.range.from}–${result.range.to} px`];
  if (!result.summary.restoreProven) lines.push('RESTORE NOT PROVEN: later widths are treated as incomplete.');
  if (!result.summary.evidenceComplete) lines.push(`EVIDENCE INCOMPLETE: unsettled ${result.unsettledWidths.length}, incomplete ${result.incompleteWidths.length}.`);
  if (result.resolved.length === 0) lines.push('  resolved    none');
  else for (const item of result.resolved) lines.push(deltaLine('resolved', item, 'was'));
  if (result.introduced.length === 0) lines.push('  introduced  none');
  else for (const item of result.introduced) lines.push(deltaLine('introduced', item, 'now'));
  for (const item of result.unchanged) lines.push(deltaLine('unchanged', item, 'still'));
  for (const move of result.moved) {
    const label = move.target.label ? ` "${move.target.label.replace(/\s+/g, ' ')}"` : '';
    lines.push(`  moved       ${move.target.selector}${label}  ${sourceText(move.target)}      ${move.description}  ${rangeText(move.ranges)}`);
  }
  lines.push(`  ${result.summary.movedElements} element${result.summary.movedElements === 1 ? '' : 's'} moved, nothing else changed. Predicted in the page; the real edit can differ (PostCSS, HMR). Grade it with check --baseline.`);
  return lines.join('\n');
}

export function tryExitCode(result: TryResult): 0 | 3 {
  return result.summary.evidenceComplete ? 0 : 3;
}