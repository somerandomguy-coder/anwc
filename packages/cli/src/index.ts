import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve } from 'node:path';
import { INSPECT_BATCH_MAX_TARGETS, inspectOptionsSchema, parseNodeRef, snapshotSchema, unwrapEnvelope } from '@anwc/protocol';
import type { Envelope, EnvelopeCommand, ErrorEnvelope, InspectBatch, InspectOptions, RawCapture, Snapshot } from '@anwc/protocol';
export type { Envelope, ErrorEnvelope, InspectBatch, InspectOptions, RawCapture, Snapshot };
import {
  createReport,
  formatReportText,
  renderReportHtml,
  renderReportMarkdown,
  compareRepairs,
  parseDiffInput,
  DiffInputError,
  type DiffInput,
  formatDiffText,
  renderDiffHtml,
  renderDiffMarkdown,
  queryReportSummary,
  queryFindingDetail,
  resolveFindingRef,
  resolveNodeRef,
  type RefResolution,
  formatAgentSummaryText,
  formatAgentDetailText,
  reportSchema,
  type Report
} from '@anwc/report';
import { inspectInBrowser, launchInspectBrowser, missingValue, parseUrl, positiveInteger, runtimeScript, unknownOption, viewportList } from './page-session.js';
export { inspectInBrowser, openInspectPage, runtimeScript, snapshotPage } from './page-session.js';
import { stateManifestSchema, type StateManifest } from './manifest.js';
import { runDoctor, formatDoctorText } from './doctor.js';
import { runCheckSuite } from './runner.js';
import { loadBaseline } from './baseline.js';
import { startStudioServer } from './studio.js';
import { batchTargets, buildInspectBatch, formatInspectBatchText, inspectBatchExitCode, inspectExitCode, type BatchCaptureOutcome, type InspectTarget } from './inspect-batch.js';
import { CliError, commandName, errorEnvelope, exitCodeForError, successEnvelope, toCliError } from './output.js';
import { explainExitCode, explainUrl, formatExplainText, parseExplainArguments } from './explain.js';
import { formatSweepText, parseSweepArguments, sweepExitCode, sweepUrl } from './sweep.js';
import { alignExitCode, alignUrl, formatAlignText, parseAlignArguments } from './align.js';
import { blameExitCode, blameUrl, formatBlameText, parseBlameArguments } from './blame.js';
import { capacityExitCode, capacityUrl, formatCapacityText, parseCapacityArguments } from './capacity.js';
import { formatTryText, parseTryArguments, tryExitCode, tryUrl } from './try.js';
import { formatSkillList, parseSkillsArguments, readSkill } from './skills.js';
import { serveMcp } from './mcp.js';
import { contractCheckUrl, contractExitCode, contractLearnUrl, formatContractCheckText, formatContractLearnText, parseContractCheckArguments, parseContractLearnArguments } from './contract.js';

export type CliIo = { stdout(message: string): void; stderr(message: string): void };

/**
 * Reads a saved payload that may be bare or wrapped in an Envelope 0.1 (for example stdout
 * redirected to a file). A wrapped error envelope is not evidence and is rejected.
 */
function unwrapSavedPayload(json: unknown, label: string): unknown {
  const unwrapped = unwrapEnvelope(json);
  if (unwrapped.wrapped && 'error' in unwrapped) {
    throw new CliError('INVALID_USAGE', `${label} contains an error envelope (${unwrapped.error.code}), not a capture.`, 'INPUT_IS_ERROR_ENVELOPE', {
      hint: 'Re-run the command that produced it and save a successful result.'
    });
  }
  return unwrapped.value;
}

/**
 * A parsed `inspect` invocation. `options` describes the first target (and every shared option);
 * `targets` is every URL with every viewport. `batch` is true when there is more than one target,
 * and only then does the output use InspectBatch 0.1 instead of a bare Snapshot.
 */
export interface InspectRequest {
  options: InspectOptions;
  targets: InspectTarget[];
  batch: boolean;
  /** Batch only: how many captures may run at once (`--concurrency`, 1 to 8, default 1). */
  concurrency: number;
}

export const INSPECT_MAX_CONCURRENCY = 8;

export function parseInspectArguments(arguments_: string[]): InspectRequest {
  if (arguments_[0] !== 'inspect' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError(
      'INVALID_USAGE',
      'Usage: anwc inspect URL [URL...] [options]',
      arguments_[0] === 'inspect' ? 'USAGE' : 'UNKNOWN_COMMAND',
      { hint: "Run 'anwc inspect http://127.0.0.1:5173/ [options]'. Options: --viewport WIDTHxHEIGHT[,WIDTHxHEIGHT...], --concurrency N, --format text|json, --fail-on error|warning|none, --runtime-only." }
    );
  }
  const urls = [parseUrl(arguments_[1])];
  let viewports: Array<{ width: number; height: number }> | undefined;
  let concurrency = 1;
  const input: Record<string, unknown> = {};
  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (!option.startsWith('-')) { urls.push(parseUrl(option)); continue; }
    if (option === '--runtime-only') { input.runtimeOnly = true; continue; }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--viewport') viewports = viewportList(value);
    else if (option === '--concurrency') {
      concurrency = positiveInteger(value, option);
      if (concurrency > INSPECT_MAX_CONCURRENCY) throw new CliError('INVALID_USAGE', `--concurrency must be from 1 to ${INSPECT_MAX_CONCURRENCY}.`, 'INVALID_OPTION_VALUE');
    }
    else if (option === '--format' && (value === 'text' || value === 'json')) input.format = value;
    else if (option === '--output') input.output = value;
    else if (option === '--limit') input.limit = positiveInteger(value, option);
    else if (option === '--max-chars') input.maxChars = positiveInteger(value, option);
    else if (option === '--timeout-ms') input.timeoutMs = positiveInteger(value, option);
    else if (option === '--ready-selector') input.readySelector = value;
    else if (option === '--fail-on' && (value === 'error' || value === 'warning' || value === 'none')) input.failOn = value;
    else throw unknownOption(option);
  }
  const targetCount = urls.length * (viewports?.length ?? 1);
  if (targetCount > INSPECT_BATCH_MAX_TARGETS) {
    throw new CliError('INVALID_USAGE', `One inspect run captures at most ${INSPECT_BATCH_MAX_TARGETS} URL x viewport targets; ${targetCount} were requested.`, 'INVALID_OPTION_VALUE', {
      hint: 'Split the URLs or viewports over several runs.'
    });
  }
  const parseOptions = (url: string, size: { width: number; height: number } | undefined): InspectOptions => {
    try {
      return inspectOptionsSchema.parse({ ...input, url, ...(size ? { viewport: size } : {}) });
    } catch (error) {
      throw new CliError('INVALID_USAGE', error instanceof Error ? error.message : 'Invalid options.', 'INVALID_OPTIONS');
    }
  };
  const options = parseOptions(urls[0]!, viewports?.[0]);
  // Every target is validated like a single run, so a bad second URL is a usage error before any browser starts.
  const targets = batchTargets(urls, viewports ?? [options.viewport]).map((target) => {
    const parsed = parseOptions(target.url, target.viewport);
    return { url: parsed.url, viewport: parsed.viewport };
  });
  return { options, targets, batch: targets.length > 1, concurrency };
}

/** Parses a single-target `inspect`. A batch (several URLs or viewports) is refused; use `parseInspectArguments`. */
export function parseArguments(arguments_: string[]): InspectOptions {
  const request = parseInspectArguments(arguments_);
  if (request.batch) {
    throw new CliError('INVALID_USAGE', 'parseArguments accepts one URL and one viewport; use parseInspectArguments for a batch.', 'INVALID_OPTIONS');
  }
  return request.options;
}

export interface ReportCommandOptions {
  captureFile: string;
  format: 'html' | 'markdown' | 'text' | 'json';
  output?: string;
  redact: boolean;
  query?: 'summary' | 'detail';
  findingId?: string;
  code?: string;
  severity?: 'error' | 'warning' | 'info';
  file?: string;
  nodeId?: string;
  actionableOnly?: boolean;
  limit?: number;
}

export function parseReportArguments(arguments_: string[]): ReportCommandOptions {
  if (arguments_[0] !== 'report' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError(
      'INVALID_USAGE',
      'Usage: anwc report CAPTURE_FILE [options]',
      'USAGE',
      { hint: "Run 'anwc report capture.json [--query summary|detail] [--finding-id <id>] [--node-id <ref>] [--format html|markdown|text|json] [--output path] [--redact]'." }
    );
  }
  const captureFile = arguments_[1];
  let format: 'html' | 'markdown' | 'text' | 'json' = 'html';
  let output: string | undefined;
  let redact = false;
  let query: 'summary' | 'detail' | undefined;
  let findingId: string | undefined;
  let code: string | undefined;
  let severity: 'error' | 'warning' | 'info' | undefined;
  let file: string | undefined;
  let nodeId: string | undefined;
  let actionableOnly: boolean | undefined;
  let limit: number | undefined;

  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    if (option === '--redact') {
      redact = true;
      continue;
    }
    if (option === '--actionable-only') {
      actionableOnly = true;
      continue;
    }
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--format') {
      if (value === 'html' || value === 'markdown' || value === 'text' || value === 'json') {
        format = value;
      } else {
        throw new CliError('INVALID_USAGE', `Invalid --format '${value}'. Supported formats: html, markdown, text, json.`, 'INVALID_OPTION_VALUE');
      }
    } else if (option === '--output') {
      output = value;
    } else if (option === '--query') {
      if (value === 'summary' || value === 'detail') {
        query = value;
      } else {
        throw new CliError('INVALID_USAGE', `Invalid --query '${value}'. Supported queries: summary, detail.`, 'INVALID_OPTION_VALUE');
      }
    } else if (option === '--finding-id' || option === '--finding') {
      findingId = value;
    } else if (option === '--code' || option === '--filter-code') {
      code = value;
    } else if (option === '--severity' || option === '--filter-severity') {
      if (value === 'error' || value === 'warning' || value === 'info') {
        severity = value;
      } else {
        throw new CliError('INVALID_USAGE', `Invalid --severity '${value}'. Supported: error, warning, info.`, 'INVALID_OPTION_VALUE');
      }
    } else if (option === '--file' || option === '--filter-file') {
      file = value;
    } else if (option === '--node-id' || option === '--filter-node') {
      nodeId = value;
    } else if (option === '--limit') {
      limit = positiveInteger(value, option);
    } else {
      throw unknownOption(option);
    }
  }

  const hasFormatArg = arguments_.includes('--format');
  if (query && !hasFormatArg) {
    format = 'text';
  }

  if (query === 'detail' && !findingId && !nodeId) {
    throw new CliError('INVALID_USAGE', '--query detail requires --finding-id <id> or --node-id <ref>.', 'MISSING_OPTION');
  }
  if (nodeId !== undefined && !parseNodeRef(nodeId)) {
    throw new CliError('INVALID_USAGE', `--node-id '${nodeId}' is not a capture-scoped reference.`, 'UNSCOPED_NODE_ID', {
      details: { nodeId },
      hint: "Node ids are only valid inside one capture. Pass the full ref (c_<8 hex>:<nodeId>) printed by 'anwc report CAPTURE_FILE --query summary'."
    });
  }

  return { captureFile, format, output, redact, query, findingId, code, severity, file, nodeId, actionableOnly, limit };
}

/** Turns a P02 ref into a plain id, or throws the matching refusal. `--finding-id` also accepts a bare id. */
function resolveRef(resolution: RefResolution, ref: string, option: '--node-id' | '--finding-id'): string {
  switch (resolution.status) {
    case 'resolved':
      return resolution.id;
    case 'malformed': // --node-id is checked while parsing; a bare --finding-id never reaches here
      throw new CliError('INVALID_USAGE', `${option} '${ref}' is not a capture-scoped reference.`, 'UNSCOPED_NODE_ID');
    case 'stale':
      throw new CliError('CAPTURE_STALE', `${option} '${ref}' belongs to another capture (this file is ${resolution.captureScope ?? 'unscoped'}).`, 'REF_FROM_OTHER_CAPTURE', {
        details: { ref, refScope: resolution.refScope, captureScope: resolution.captureScope },
        // Re-reading the same saved file cannot succeed; the caller needs refs from this capture or a new one.
        recovery: { retryable: false },
        hint: "The page was captured again since this ref was issued. List current refs with 'anwc report CAPTURE_FILE --query summary'."
      });
    case 'ambiguous':
      throw new CliError('AMBIGUOUS_TARGET', `${option} '${ref}' matches ${resolution.candidates.length} live instances.`, 'REF_MATCHES_MULTIPLE_INSTANCES', {
        details: { ref, candidates: resolution.candidates },
        hint: 'Pass one of the candidate refs in details.candidates.'
      });
    case 'not-found':
      throw option === '--finding-id'
        ? findingNotFound(ref)
        : new CliError('INVALID_USAGE', `Node '${ref}' is not in this file.`, 'NODE_NOT_FOUND', {
          details: { ref },
          hint: 'Reports list only nodes related to findings; query the Snapshot to reach any inspected node.'
        });
  }
}

function findingNotFound(findingId: string): CliError {
  return new CliError('INVALID_USAGE', `Finding '${findingId}' was not found in report.`, 'FINDING_NOT_FOUND', {
    details: { findingId },
    hint: "List finding ids with 'anwc report CAPTURE_FILE --query summary'."
  });
}

/** The one finding `--query detail` addresses. A node with several findings is refused, not guessed. */
function selectFinding(input: Snapshot | Report, findingId: string | undefined, nodeId: string | undefined): string {
  const onNode = nodeId === undefined ? [] : queryReportSummary(input, { nodeId }).findings;
  if (findingId !== undefined) {
    if (nodeId !== undefined && !onNode.some((f) => f.findingId === findingId)) {
      throw new CliError('INVALID_USAGE', `Finding '${findingId}' is not on node '${nodeId}'.`, 'FINDING_NOT_FOUND', { details: { findingId, nodeId } });
    }
    return findingId;
  }
  if (onNode.length === 0) throw new CliError('INVALID_USAGE', `No finding on node '${nodeId}'.`, 'FINDING_NOT_FOUND', { details: { nodeId } });
  if (onNode.length > 1) {
    throw new CliError('AMBIGUOUS_TARGET', `Node '${nodeId}' has ${onNode.length} findings.`, 'NODE_HAS_MULTIPLE_FINDINGS', {
      details: { nodeId, candidates: onNode.map((f) => ({ ref: f.findingRef ?? f.findingId, code: f.code, severity: f.severity })) },
      hint: 'Pass one of the candidate refs with --finding-id.'
    });
  }
  return onNode[0]!.findingId;
}

export interface CheckCommandOptions {
  manifestFile: string;
  outputDir?: string;
  baselineDir?: string;
}

export function parseCheckArguments(arguments_: string[]): CheckCommandOptions {
  if (arguments_[0] !== 'check' || !arguments_[1] || arguments_[1].startsWith('-')) {
    throw new CliError(
      'INVALID_USAGE',
      'Usage: anwc check MANIFEST_FILE [--output DIR] [--baseline DIR]',
      'USAGE',
      { hint: "Run 'anwc check anwc.checks.json [--output artifacts/ui] [--baseline artifacts/ui-before]'." }
    );
  }
  const manifestFile = arguments_[1];
  let outputDir: string | undefined;
  let baselineDir: string | undefined;

  for (let index = 2; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--output' || option === '--output-dir') {
      outputDir = value;
    } else if (option === '--baseline') {
      baselineDir = value;
    } else if (option === '--format' && value === 'json') {
      // check only emits JSON; '--format json' is accepted for symmetry with the other commands.
    } else {
      throw unknownOption(option);
    }
  }

  if (baselineDir && outputDir && relative(resolve(baselineDir), resolve(outputDir)) === '') {
    throw new CliError('INVALID_USAGE', 'The baseline directory cannot also be the output directory.', 'USAGE', { hint: 'Write this run to another directory so the baseline stays intact.' });
  }
  return { manifestFile, outputDir, ...(baselineDir ? { baselineDir } : {}) };
}

export interface DiffCommandOptions {
  beforeFile: string;
  afterFile: string;
  format: 'html' | 'markdown' | 'text' | 'json';
  output?: string;
}

export function parseDiffArguments(arguments_: string[]): DiffCommandOptions {
  if (arguments_[0] !== 'diff' || !arguments_[1] || arguments_[1].startsWith('-') || !arguments_[2] || arguments_[2].startsWith('-')) {
    throw new CliError(
      'INVALID_USAGE',
      'Usage: anwc diff BEFORE_CAPTURE AFTER_CAPTURE [options]',
      'USAGE',
      { hint: "Run 'anwc diff before.json after.json [--format html|markdown|text|json] [--output path]'." }
    );
  }
  const beforeFile = arguments_[1];
  const afterFile = arguments_[2];
  let format: 'html' | 'markdown' | 'text' | 'json' = 'html';
  let output: string | undefined;

  for (let index = 3; index < arguments_.length; index += 1) {
    const option = arguments_[index]!;
    const value = arguments_[index + 1];
    if (!value || value.startsWith('--')) throw missingValue(option);
    index += 1;
    if (option === '--format') {
      if (value !== 'html' && value !== 'markdown' && value !== 'text' && value !== 'json') {
        throw new CliError('INVALID_USAGE', `Unsupported diff format '${value}'. Use 'html', 'markdown', 'text', or 'json'.`, 'INVALID_OPTION_VALUE');
      }
      format = value;
    } else if (option === '--output') {
      output = value;
    } else {
      throw unknownOption(option);
    }
  }

  return { beforeFile, afterFile, format, output };
}

export interface StudioCliOptions {
  url?: string;
  port?: number;
  capture?: string;
  open: boolean;
}

export function parseStudioArguments(arguments_: string[]): StudioCliOptions {
  if (arguments_[0] !== 'studio') {
    throw new CliError(
      'INVALID_USAGE',
      'Usage: anwc studio [url] [--port <n>] [--capture <path>] [--no-open]',
      'USAGE',
      { hint: "Run 'anwc studio [url] [--port 4180] [--capture path] [--no-open]'." }
    );
  }
  let url: string | undefined;
  let port: number | undefined;
  let capture: string | undefined;
  let open = true;

  for (let i = 1; i < arguments_.length; i++) {
    const arg = arguments_[i]!;
    if (arg === '--port') {
      const next = arguments_[++i];
      if (!next || !/^\d+$/.test(next)) throw new CliError('INVALID_USAGE', '--port must be a positive integer.', 'INVALID_OPTION_VALUE');
      port = Number(next);
    } else if (arg === '--capture') {
      const next = arguments_[++i];
      if (!next) throw new CliError('INVALID_USAGE', '--capture requires a file path.', 'MISSING_OPTION_VALUE');
      capture = next;
    } else if (arg === '--no-open') {
      open = false;
    } else if (!arg.startsWith('-') && !url) {
      url = parseUrl(arg);
    } else {
      throw new CliError('INVALID_USAGE', `Unknown studio argument '${arg}'.`, 'UNKNOWN_OPTION');
    }
  }

  return { url, port, capture, open };
}

export async function inspect(options: InspectOptions): Promise<Snapshot> {
  const browser = await launchInspectBrowser();
  try {
    return await inspectInBrowser(browser, options);
  } finally {
    await browser.close();
  }
}

/**
 * Captures every target with one browser launch. Captures run one after another, each in its own
 * context with a fresh navigation, so each Snapshot equals what a single-target run would produce.
 * A failure in one capture is recorded for that target and the run continues; only a browser that
 * cannot be launched fails the whole command.
 */
export async function inspectBatch(options: InspectOptions, targets: readonly InspectTarget[], { concurrency = 1 }: { concurrency?: number } = {}): Promise<InspectBatch> {
  const started = performance.now();
  const browser = await launchInspectBrowser();
  const browserLaunch = Math.round(performance.now() - started);
  const outcomes: BatchCaptureOutcome[] = new Array(targets.length);
  const captureOne = async (index: number): Promise<void> => {
    const target = targets[index]!;
    try {
      outcomes[index] = { target, snapshot: await inspectInBrowser(browser, { ...options, url: target.url, viewport: target.viewport }) };
    } catch (error) {
      const cliError = toCliError(error);
      outcomes[index] = { target, error: errorEnvelope('inspect', cliError).error, exitCode: exitCodeForError(cliError) };
    }
  };
  try {
    // With --concurrency above 1, that many captures run at once, each in its own context.
    let next = 0;
    const workers = Array.from({ length: Math.max(1, Math.min(concurrency, targets.length)) }, async () => {
      while (next < targets.length) await captureOne(next++);
    });
    await Promise.all(workers);
  } finally {
    await browser.close();
  }
  return buildInspectBatch(outcomes, options.failOn, { browserLaunch, total: Math.round(performance.now() - started) });
}

export function formatText(snapshot: Snapshot, limit: number, maxChars: number): string {
  const report = createReport(snapshot);
  return formatReportText(report, { limit, maxChars });
}

function formatOption(arguments_: readonly string[]): string | undefined {
  const index = arguments_.indexOf('--format');
  return index >= 0 ? arguments_[index + 1] : undefined;
}

/** JSON mode is decided from the raw arguments so a parse failure still prints an envelope. */
function wantsJsonOutput(command: EnvelopeCommand, arguments_: readonly string[]): boolean {
  if (command === 'check') return true; // check only emits JSON
  if (command === 'doctor' && arguments_.includes('--json')) return true;
  return formatOption(arguments_) === 'json';
}

async function readJsonInput(file: string, label: string, unreadable: string): Promise<{ content: string; json: unknown }> {
  let content: string;
  try {
    content = await readFile(file, 'utf8');
  } catch (error) {
    throw new CliError('INVALID_USAGE', `${unreadable} '${file}': ${error instanceof Error ? error.message : String(error)}`, 'INPUT_UNREADABLE', { details: { file } });
  }
  try {
    return { content, json: JSON.parse(content) };
  } catch {
    throw new CliError('INVALID_USAGE', `${label} '${file}' is not valid JSON.`, 'INPUT_NOT_JSON', { details: { file } });
  }
}

async function writeOutput(path: string, content: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, 'utf8');
}


/** The installed package version, read from the CLI's own package.json (src/ and dist/ sit one level below it). */
export async function cliVersion(): Promise<string> {
  try { return (JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version; } catch { return 'unknown'; }
}

const COMMAND_SUMMARY: ReadonlyArray<[string, string]> = [
  ['inspect URL...', 'measure pages at one or more viewports: findings with JSX source lines'],
  ['report CAPTURE', 'offline HTML/Markdown report, or query one finding or node'],
  ['check MANIFEST', 'replay declared states; with --baseline DIR, grade a repair'],
  ['diff BEFORE AFTER', 'compare two saved captures finding by finding'],
  ['explain URL', 'why a covered control is under its blocker'],
  ['blame URL', 'which CSS declaration or class causes a finding'],
  ['sweep URL', 'exact widths, scroll positions or text scales where findings start and stop'],
  ['try URL --edit E', 'predict an edit across widths before making it'],
  ['capacity URL', 'how much text or how many items each slot holds'],
  ['contract learn|check', 'learn layout relations on a healthy build; check a later build'],
  ['align URL', 'near-miss edges, gaps and centring'],
  ['doctor', 'check Node, Chromium and project setup'],
  ['studio', 'local UI: live page beside the measured overlay'],
  ['skills get [TOPIC]', 'how to use ANWC, for coding agents (start here)'],
  ['mcp', 'serve every command as an MCP tool over stdio']
];

function helpText(version: string): string {
  const width = Math.max(...COMMAND_SUMMARY.map(([name]) => name.length));
  return [`anwc ${version}: verify React/Vite UI layout and repairs in Chromium`, '', 'Usage: anwc COMMAND [options]', '',
    ...COMMAND_SUMMARY.map(([name, text]) => `  ${name.padEnd(width)}  ${text}`), '',
    "Run 'anwc COMMAND --help' for a command's options. Add --format json for one Envelope 0.1 on stdout.", 'Agents: run \'anwc skills get\' first.'].join('\n');
}

/** `anwc COMMAND --help`: the command's own usage, taken from what it prints when called without arguments. */
async function commandHelp(command: string): Promise<string> {
  const lines: string[] = [];
  await run([command], { stdout: (m) => lines.push(m), stderr: (m) => lines.push(m) });
  const text = lines.join('');
  try {
    const envelope = JSON.parse(text) as { error?: { message?: string; recovery?: { hint?: string } } };
    return [envelope.error?.message, envelope.error?.recovery?.hint].filter(Boolean).join('\n');
  } catch {
    return text.replace(/^ANWC INVALID_USAGE: /, '').replace(/^\s*Recovery: /m, '').trim();
  }
}

/**
 * Runs one CLI command. In JSON mode stdout carries exactly one Envelope 0.1. Files written with
 * --output keep the bare payload (Snapshot, Report, DiffReport, ...) so saved artifacts stay
 * readable by report, diff and the studio; in that case stdout stays empty on success.
 * Exit codes: 0 ok; 1 structured error, or ok with a failed verdict gate; 2 usage error;
 * 3 (inspect only) ok but evidence incomplete or unsettled.
 */
export async function run(arguments_: string[], io: CliIo = { stdout: (message) => process.stdout.write(message), stderr: (message) => process.stderr.write(message) }): Promise<number> {
  const command = commandName(arguments_);
  const json = wantsJsonOutput(command, arguments_);
  const printEnvelope = (envelope: Envelope, indent?: number) => io.stdout(`${JSON.stringify(envelope, null, indent)}\n`);
  try {
    const first = arguments_[0];
    if (first === undefined || first === '--help' || first === '-h' || first === 'help') {
      const text = `${helpText(await cliVersion())}\n`;
      if (first === undefined) { io.stderr(text); return 2; }
      io.stdout(text);
      return 0;
    }
    if (first === '--version' || first === '-v') { io.stdout(`${await cliVersion()}\n`); return 0; }
    if (arguments_.length === 2 && (arguments_[1] === '--help' || arguments_[1] === '-h') && command !== 'unknown' && command !== 'skills' && command !== 'mcp' && command !== 'doctor' && command !== 'studio') {
      io.stdout(`${await commandHelp(first)}\n`);
      return 0;
    }

    if (command === 'skills') {
      const skillOptions = parseSkillsArguments(arguments_);
      if (skillOptions.action === 'list') {
        if (skillOptions.format === 'json') printEnvelope(successEnvelope('skills', { schemaVersion: '0.1', kind: 'skill-list', topics: ['anwc', 'verify', 'findings', 'tools'] }), 2);
        else io.stdout(`${formatSkillList()}\n`);
        return 0;
      }
      const skill = await readSkill(skillOptions.topic);
      if (skillOptions.format === 'json') printEnvelope(successEnvelope('skills', { ...skill, version: await cliVersion() }), 2);
      else io.stdout(skill.text.endsWith('\n') ? skill.text : `${skill.text}\n`);
      return 0;
    }

    if (command === 'mcp') {
      if (arguments_.length > 1) throw new CliError('INVALID_USAGE', 'Usage: anwc mcp', 'USAGE', { hint: "Run 'anwc mcp' from an MCP client configuration; it speaks JSON-RPC on stdin and stdout." });
      return await serveMcp(await cliVersion());
    }

    if (command === 'doctor') {
      const result = await runDoctor();
      if (json) printEnvelope(successEnvelope('doctor', result), 2);
      else io.stdout(`${formatDoctorText(result)}\n`);
      return result.ok ? 0 : 1;
    }

    if (command === 'report') {
      const reportOptions = parseReportArguments(arguments_);
      const { json: parsedJson } = await readJsonInput(reportOptions.captureFile, 'Capture file', 'Cannot read capture file');
      const payload = unwrapSavedPayload(parsedJson, `Capture file '${reportOptions.captureFile}'`);
      let snapshot: Snapshot | null = null;
      let report: Report | null = null;
      const snapResult = snapshotSchema.safeParse(payload);
      if (snapResult.success) {
        snapshot = snapResult.data;
        report = createReport(snapshot);
      } else {
        const repResult = reportSchema.safeParse(payload);
        if (repResult.success) {
          report = repResult.data;
        } else {
          throw new CliError('INVALID_USAGE', `Capture file '${reportOptions.captureFile}' does not match Snapshot 0.1 or Report 0.1 schema.`, 'INPUT_SCHEMA_MISMATCH', {
            details: { file: reportOptions.captureFile },
            hint: "Pass a Snapshot written by 'anwc inspect --format json' or a Report 0.1 JSON file."
          });
        }
      }

      let data: unknown;
      let output: string;
      const inputObj = snapshot ?? report!;
      const nodeId = reportOptions.nodeId === undefined ? undefined
        : resolveRef(resolveNodeRef(inputObj, reportOptions.nodeId), reportOptions.nodeId, '--node-id');
      // A bare finding id keeps working, unscoped; a scoped one is checked against this capture.
      const findingId = reportOptions.findingId === undefined || !parseNodeRef(reportOptions.findingId) ? reportOptions.findingId
        : resolveRef(resolveFindingRef(inputObj, reportOptions.findingId), reportOptions.findingId, '--finding-id');
      if (reportOptions.query === 'detail') {
        const selected = selectFinding(inputObj, findingId, nodeId);
        const detail = queryFindingDetail(inputObj, selected);
        if (!detail) throw findingNotFound(selected);
        data = detail;
        output = reportOptions.format === 'json' ? JSON.stringify(detail, null, 2) : formatAgentDetailText(detail);
      } else if (reportOptions.query === 'summary' || reportOptions.code || reportOptions.severity || reportOptions.file || reportOptions.nodeId || reportOptions.actionableOnly) {
        const summary = queryReportSummary(inputObj, {
          code: reportOptions.code,
          severity: reportOptions.severity,
          file: reportOptions.file,
          nodeId,
          findingId,
          actionableOnly: reportOptions.actionableOnly,
          limit: reportOptions.limit
        });
        data = summary;
        output = reportOptions.format === 'json' ? JSON.stringify(summary, null, 2) : formatAgentSummaryText(summary);
      } else if (reportOptions.format === 'html') {
        output = renderReportHtml(report!, { redact: reportOptions.redact });
      } else if (reportOptions.format === 'markdown') {
        output = renderReportMarkdown(report!, { redact: reportOptions.redact });
      } else if (reportOptions.format === 'text') {
        output = formatReportText(report!);
      } else {
        data = report!;
        output = JSON.stringify(report!, null, 2);
      }

      if (reportOptions.output) await writeOutput(reportOptions.output, output);
      else if (reportOptions.format === 'json') printEnvelope(successEnvelope('report', data), 2);
      else io.stdout(`${output}\n`);
      return 0;
    }

    if (command === 'check') {
      const checkOptions = parseCheckArguments(arguments_);
      const { content, json: parsedJson } = await readJsonInput(checkOptions.manifestFile, 'Manifest file', 'Cannot read manifest file');
      let manifest: StateManifest;
      try {
        manifest = stateManifestSchema.parse(parsedJson);
      } catch (error) {
        throw new CliError('INVALID_USAGE', `Manifest file '${checkOptions.manifestFile}' does not match StateManifest 0.1 schema: ${error instanceof Error ? error.message : String(error)}`, 'INPUT_SCHEMA_MISMATCH', {
          details: { file: checkOptions.manifestFile }
        });
      }

      // Read and verified before the replay, so nothing written during it can become the baseline.
      const baseline = checkOptions.baselineDir ? await loadBaseline(checkOptions.baselineDir, manifest) : undefined;
      const runResult = await runCheckSuite({
        manifest,
        baseline,
        manifestRaw: content,
        outputDir: checkOptions.outputDir,
        runtimeScriptProvider: runtimeScript
      });

      printEnvelope(successEnvelope('check', runResult), 2);
      if (runResult.baseline) return runResult.baseline.repairVerified ? 0 : 1;
      return runResult.passedAll ? 0 : 1;
    }

    if (command === 'diff') {
      const diffOptions = parseDiffArguments(arguments_);
      const before = await readJsonInput(diffOptions.beforeFile, 'Before capture file', 'Cannot read before capture file');
      const after = await readJsonInput(diffOptions.afterFile, 'After capture file', 'Cannot read after capture file');

      const parseSide = (json: unknown, side: 'Before' | 'After', file: string): DiffInput => {
        const payload = unwrapSavedPayload(json, `${side} capture file '${file}'`);
        try {
          return parseDiffInput(payload);
        } catch (error) {
          if (!(error instanceof DiffInputError)) throw error;
          throw new CliError(
            'INVALID_USAGE',
            `${side} capture file '${file}' does not match Snapshot 0.1 or Report 0.1 schema.${error.issues[0] ? ` First issue: ${error.issues[0]}` : ''}`,
            'INPUT_SCHEMA_MISMATCH',
            {
              details: { file, issues: error.issues },
              hint: "Pass a Snapshot written by 'anwc inspect --format json' or a Report 0.1 JSON file."
            }
          );
        }
      };
      const beforeInput = parseSide(before.json, 'Before', diffOptions.beforeFile);
      const afterInput = parseSide(after.json, 'After', diffOptions.afterFile);

      // Two saved captures carry no executed behavior, so `diff` never reaches `verified`.
      // `check --baseline` is the only CLI path that executes and binds it.
      const diffResult = compareRepairs(beforeInput, afterInput);
      let diffOutput: string;
      if (diffOptions.format === 'html') {
        diffOutput = renderDiffHtml(diffResult);
      } else if (diffOptions.format === 'markdown') {
        diffOutput = renderDiffMarkdown(diffResult);
      } else if (diffOptions.format === 'text') {
        diffOutput = formatDiffText(diffResult);
      } else {
        diffOutput = JSON.stringify(diffResult, null, 2);
      }

      if (diffOptions.output) await writeOutput(diffOptions.output, diffOutput);
      else if (diffOptions.format === 'json') printEnvelope(successEnvelope('diff', diffResult), 2);
      else io.stdout(diffOutput.endsWith('\n') ? diffOutput : `${diffOutput}\n`);

      // A diff that is not a verified repair is data (ok:true), but fails the verdict gate.
      return diffResult.summary.repairIntegrityVerdict === 'verified-repair' ? 0 : 1;
    }

    if (command === 'studio') {
      const studioOpts = parseStudioArguments(arguments_);
      const handle = await startStudioServer({
        port: studioOpts.port,
        openBrowser: studioOpts.open,
        capturePath: studioOpts.capture
      });
      io.stdout(`ANWC Studio running at ${handle.url}\n`);
      if (studioOpts.url) {
        io.stdout(`Target URL: ${studioOpts.url}\n`);
      }
      if (process.env.VITEST || process.env.NODE_ENV === 'test') {
        await handle.close();
        return 0;
      }

      await new Promise<void>((resolve) => {
        const onShutdown = async () => {
          process.off('SIGINT', onShutdown);
          process.off('SIGTERM', onShutdown);
          try {
            await handle.close();
          } catch {
            // ignore
          }
          resolve();
        };
        process.on('SIGINT', onShutdown);
        process.on('SIGTERM', onShutdown);
      });
      return 0;
    }

    if (command === 'explain') {
      const explainOptions = parseExplainArguments(arguments_);
      const result = await explainUrl(explainOptions);
      const { format, output } = explainOptions.inspect;
      const text = format === 'json' ? `${JSON.stringify(result, null, 2)}\n` : `${formatExplainText(result)}\n`;
      if (output) await writeOutput(output, text);
      else if (format === 'json') printEnvelope(successEnvelope('explain', result), 2);
      else io.stdout(text);
      return explainExitCode(result);
    }

    if (command === 'align') {
      const alignOptions = parseAlignArguments(arguments_);
      const result = await alignUrl(alignOptions);
      const { format, output } = alignOptions.inspect;
      const text = format === 'json' ? `${JSON.stringify(result, null, 2)}
` : `${formatAlignText(result)}
`;
      if (output) await writeOutput(output, text);
      else if (format === 'json') printEnvelope(successEnvelope('align', result), 2);
      else io.stdout(text);
      return alignExitCode(result);
    }

    if (command === 'blame') {
      const blameOptions = parseBlameArguments(arguments_);
      const result = await blameUrl(blameOptions);
      const { format, output } = blameOptions.inspect;
      const text = format === 'json' ? `${JSON.stringify(result, null, 2)}\n` : `${formatBlameText(result)}\n`;
      if (output) await writeOutput(output, text);
      else if (format === 'json') printEnvelope(successEnvelope('blame', result), 2);
      else io.stdout(text);
      return blameExitCode(result);
    }

    if (command === 'sweep') {
      const sweepOptions = parseSweepArguments(arguments_);
      const result = await sweepUrl(sweepOptions);
      const { format, output, failOn } = sweepOptions.inspect;
      const text = format === 'json' ? `${JSON.stringify(result, null, 2)}
` : `${formatSweepText(result)}
`;
      if (output) await writeOutput(output, text);
      else if (format === 'json') printEnvelope(successEnvelope('sweep', result), 2);
      else io.stdout(text);
      return sweepExitCode(result, failOn);
    }

    if (command === 'capacity') {
      const capacityOptions = parseCapacityArguments(arguments_);
      const result = await capacityUrl(capacityOptions);
      const { format, output } = capacityOptions.inspect;
      const text = format === 'json' ? `${JSON.stringify(result, null, 2)}
` : `${formatCapacityText(result)}
`;
      if (output) await writeOutput(output, text);
      else if (format === 'json') printEnvelope(successEnvelope('capacity', result), 2);
      else io.stdout(text);
      return capacityExitCode(result);
    }

    if (command === 'try') {
      const tryOptions = parseTryArguments(arguments_);
      const result = await tryUrl(tryOptions);
      const { format, output } = tryOptions.inspect;
      const text = format === 'json' ? `${JSON.stringify(result, null, 2)}\n` : `${formatTryText(result)}\n`;
      if (output) await writeOutput(output, text);
      else if (format === 'json') printEnvelope(successEnvelope('try', result), 2);
      else io.stdout(text);
      return tryExitCode(result);
    }

    if (command === 'contract') {
      const sub = arguments_[1];
      if (sub === 'learn') {
        const learnOptions = parseContractLearnArguments(arguments_);
        const result = await contractLearnUrl(learnOptions);
        const { format, output } = learnOptions.inspect;
        const text = format === 'json' ? `${JSON.stringify(result, null, 2)}\n` : `${formatContractLearnText(result)}\n`;
        if (output) await writeOutput(output, text);
        else if (format === 'json') printEnvelope(successEnvelope('contract', result), 2);
        else io.stdout(text);
        return contractExitCode(result);
      }
      if (sub === 'check') {
        const checkOptions = parseContractCheckArguments(arguments_);
        const result = await contractCheckUrl(checkOptions);
        const { format, output } = checkOptions.inspect;
        const text = format === 'json' ? `${JSON.stringify(result, null, 2)}\n` : `${formatContractCheckText(result)}\n`;
        if (output) await writeOutput(output, text);
        else if (format === 'json') printEnvelope(successEnvelope('contract', result), 2);
        else io.stdout(text);
        return contractExitCode(result);
      }
      throw new CliError('INVALID_USAGE', 'Usage: anwc contract learn|check ...', 'USAGE', {
        hint: "Run 'anwc contract learn URL --output layout.contract' or 'anwc contract check URL layout.contract'."
      });
    }

    const request = parseInspectArguments(arguments_);
    const inspectOptions = request.options;
    if (request.batch) {
      const batch = await inspectBatch(inspectOptions, request.targets, { concurrency: request.concurrency });
      if (inspectOptions.format === 'json') {
        if (inspectOptions.output) await writeOutput(inspectOptions.output, `${JSON.stringify(batch)}\n`);
        else printEnvelope(successEnvelope('inspect', batch));
      } else {
        const text = `${formatInspectBatchText(batch, (snapshot) => formatText(snapshot, inspectOptions.limit, inspectOptions.maxChars))}\n`;
        if (inspectOptions.output) await writeOutput(inspectOptions.output, text);
        else io.stdout(text);
      }
      return inspectBatchExitCode(batch);
    }
    const snapshot = await inspect(inspectOptions);
    if (inspectOptions.format === 'json') {
      if (inspectOptions.output) await writeOutput(inspectOptions.output, `${JSON.stringify(snapshot)}\n`);
      else printEnvelope(successEnvelope('inspect', snapshot));
    } else {
      const text = `${formatText(snapshot, inspectOptions.limit, inspectOptions.maxChars)}\n`;
      if (inspectOptions.output) await writeOutput(inspectOptions.output, text);
      else io.stdout(text);
    }
    return inspectExitCode(snapshot, inspectOptions.failOn);
  } catch (error) {
    const cliError = toCliError(error);
    const envelope = errorEnvelope(command, cliError);
    if (json) {
      printEnvelope(envelope);
    } else {
      io.stderr(`ANWC ${envelope.error.code}: ${envelope.error.message}\n`);
      const hint = envelope.error.recovery?.hint;
      if (hint) io.stderr(`  Recovery: ${hint}\n`);
    }
    return exitCodeForError(cliError);
  }
}

export * from './manifest.js';
export * from './runner.js';
export * from './check-verdicts.js';
export * from './baseline.js';
export * from './doctor.js';
export * from './studio.js';
export * from './inspect-batch.js';
export { CliError, errorEnvelope, successEnvelope, retryFor, exitCodeForError } from './output.js';
export * from './explain.js';
export * from './sweep.js';
export * from './align.js';
export * from './blame.js';
export * from './contract.js';
export * from './skills.js';
export * from './mcp.js';
