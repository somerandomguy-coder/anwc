import { inspectBatchSchema } from '@anwc/protocol';
import type { EnvelopeError, InspectBatch, InspectBatchCapture, InspectOptions, Snapshot } from '@anwc/protocol';

export type InspectTarget = { url: string; viewport: { width: number; height: number } };

/**
 * Single-capture inspect exit code. Findings are data, so a capture is `ok:true` whatever it finds:
 * 3 = the evidence is incomplete or unsettled (takes precedence), 1 = `--fail-on` threshold met, 0 = otherwise.
 */
export function inspectExitCode(snapshot: Snapshot, failOn: InspectOptions['failOn']): 0 | 1 | 3 {
  if (!snapshot.coverage.complete || !snapshot.readiness.settled) return 3;
  if (failOn === 'error' && snapshot.findings.some((finding) => finding.severity === 'error')) return 1;
  if (failOn === 'warning' && snapshot.findings.some((finding) => finding.severity === 'error' || finding.severity === 'warning')) return 1;
  return 0;
}

/** Every URL with every viewport: URLs in argument order, then viewports in argument order. */
export function batchTargets(urls: readonly string[], viewports: readonly InspectTarget['viewport'][]): InspectTarget[] {
  return urls.flatMap((url) => viewports.map((viewport) => ({ url, viewport: { ...viewport } })));
}

export type BatchCaptureOutcome =
  | { target: InspectTarget; snapshot: Snapshot }
  | { target: InspectTarget; error: EnvelopeError; exitCode: 1 | 2 };

/** Assembles and validates InspectBatch 0.1 from per-target outcomes in target order. */
export function buildInspectBatch(outcomes: readonly BatchCaptureOutcome[], failOn: InspectOptions['failOn'], timingsMs: InspectBatch['timingsMs']): InspectBatch {
  const captures: InspectBatchCapture[] = outcomes.map((outcome, index) => 'snapshot' in outcome
    ? { index, url: outcome.target.url, viewport: outcome.target.viewport, ok: true, exitCode: inspectExitCode(outcome.snapshot, failOn), snapshot: outcome.snapshot }
    : { index, url: outcome.target.url, viewport: outcome.target.viewport, ok: false, exitCode: outcome.exitCode, error: outcome.error });
  const findings = { error: 0, warning: 0, info: 0 };
  let incomplete = 0;
  for (const capture of captures) {
    if (!capture.ok) continue;
    if (capture.exitCode === 3) incomplete += 1;
    for (const finding of capture.snapshot.findings) findings[finding.severity] += 1;
  }
  const succeeded = captures.filter((capture) => capture.ok).length;
  return inspectBatchSchema.parse({
    schemaVersion: '0.1',
    kind: 'inspect-batch',
    captures,
    summary: { captures: captures.length, succeeded, failed: captures.length - succeeded, incomplete, findings },
    timingsMs
  });
}

/**
 * Batch exit code: 1 when any capture failed (as a single run's structured error would), else 3 when
 * any capture is incomplete or unsettled, else 1 when any capture met `--fail-on`, else 0.
 */
export function inspectBatchExitCode(batch: InspectBatch): 0 | 1 | 3 {
  if (batch.captures.some((capture) => !capture.ok)) return 1;
  if (batch.captures.some((capture) => capture.exitCode === 3)) return 3;
  if (batch.captures.some((capture) => capture.exitCode === 1)) return 1;
  return 0;
}

/** Text for a batch: each capture's single-run text under a `[i/N] URL WxH` line, then one summary line. */
export function formatInspectBatchText(batch: InspectBatch, formatSnapshot: (snapshot: Snapshot) => string): string {
  const total = batch.captures.length;
  const blocks = batch.captures.map((capture) => {
    const heading = `[${capture.index + 1}/${total}] ${capture.url} ${capture.viewport.width}x${capture.viewport.height}`;
    if (capture.ok) return `${heading}\n${formatSnapshot(capture.snapshot)}`;
    const hint = capture.error.recovery?.hint ? `\n  Recovery: ${capture.error.recovery.hint}` : '';
    return `${heading}\nANWC ${capture.error.code}: ${capture.error.message}${hint}`;
  });
  const { summary } = batch;
  const footer = `inspect batch | ${summary.captures} captures | ${summary.succeeded} succeeded | ${summary.failed} failed | ${summary.incomplete} incomplete or unsettled | findings: ${summary.findings.error} error, ${summary.findings.warning} warning, ${summary.findings.info} info | one browser launch`;
  return `${blocks.join('\n\n')}\n\n${footer}`;
}
