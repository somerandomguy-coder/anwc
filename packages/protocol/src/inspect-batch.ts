import { z } from 'zod';
import { envelopeErrorSchema } from './envelope.js';
import { snapshotSchema } from './schema.js';

/**
 * InspectBatch 0.1: what `anwc inspect` puts in `data` when one run captures more than one
 * URL x viewport target (`--viewport 390x844,1440x900`, or several URLs). One browser is launched
 * for the whole run; every capture still gets its own browser context and a fresh navigation, so
 * each Snapshot is what a separate single-target `inspect` would have produced.
 * A single-target run keeps printing a bare Snapshot 0.1 in `data`.
 */
export const INSPECT_BATCH_MAX_TARGETS = 50;

const batchViewportSchema = z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict();

const batchCaptureTargetSchema = {
  /** 0-based position in the run: URLs in argument order, then viewports in argument order. */
  index: z.number().int().nonnegative(),
  url: z.string().min(1),
  viewport: batchViewportSchema
};

/** One capture that produced a Snapshot. `exitCode` is what a single-target `inspect` would have exited with. */
export const inspectBatchCaptureSuccessSchema = z.object({
  ...batchCaptureTargetSchema,
  ok: z.literal(true),
  exitCode: z.union([z.literal(0), z.literal(1), z.literal(3)]),
  snapshot: snapshotSchema
}).strict();

/** One capture that failed. `error` is the `error` a single-target `inspect --format json` would have printed. */
export const inspectBatchCaptureFailureSchema = z.object({
  ...batchCaptureTargetSchema,
  ok: z.literal(false),
  exitCode: z.union([z.literal(1), z.literal(2)]),
  error: envelopeErrorSchema
}).strict();

export const inspectBatchCaptureSchema = z.discriminatedUnion('ok', [inspectBatchCaptureSuccessSchema, inspectBatchCaptureFailureSchema]);

export const inspectBatchSchema = z.object({
  schemaVersion: z.literal('0.1'),
  kind: z.literal('inspect-batch'),
  captures: z.array(inspectBatchCaptureSchema).min(1).max(INSPECT_BATCH_MAX_TARGETS),
  summary: z.object({
    captures: z.number().int().positive(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    /** Succeeded captures whose coverage is incomplete or whose readiness is unsettled (single-target exit 3). */
    incomplete: z.number().int().nonnegative(),
    findings: z.object({ error: z.number().int().nonnegative(), warning: z.number().int().nonnegative(), info: z.number().int().nonnegative() }).strict()
  }).strict(),
  /** Wall-clock milliseconds for the shared browser launch and for the whole run. */
  timingsMs: z.object({ browserLaunch: z.number().nonnegative(), total: z.number().nonnegative() }).strict()
}).strict().superRefine((batch, context) => {
  const { summary, captures } = batch;
  const succeeded = captures.filter((capture) => capture.ok).length;
  if (summary.captures !== captures.length) context.addIssue({ code: z.ZodIssueCode.custom, path: ['summary', 'captures'], message: 'summary.captures must equal captures.length' });
  if (summary.succeeded !== succeeded || summary.failed !== captures.length - succeeded) context.addIssue({ code: z.ZodIssueCode.custom, path: ['summary'], message: 'summary.succeeded and summary.failed must count the captures' });
  captures.forEach((capture, index) => {
    if (capture.index !== index) context.addIssue({ code: z.ZodIssueCode.custom, path: ['captures', index, 'index'], message: 'captures are listed in index order' });
  });
});

export type InspectBatchCapture = z.infer<typeof inspectBatchCaptureSchema>;
export type InspectBatch = z.infer<typeof inspectBatchSchema>;
