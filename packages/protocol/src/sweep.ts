import { z } from 'zod';
import { explainElementSchema, stylesheetLocationSchema } from './explain.js';

/**
 * Sweep 0.1: what `anwc sweep` puts in `data`. One page is resized across a width range; the
 * nine rules run at every grid width, and every width where a finding appears or disappears is
 * narrowed to 1 px by bisection. Each finding gets the exact width ranges where it is present.
 *
 * A range edge is `exact` only when the neighbouring width was measured and the finding was
 * absent there. Widths whose capture was unsettled or incomplete are listed and never count as
 * clean: an unsettled capture proves nothing, and an incomplete one proves the findings it reports
 * but a finding's absence only for nodes it measured, so an edge next to an unmeasured node is not
 * exact.
 */
export const SWEEP_SCHEMA_VERSION = '0.1' as const;
export const SWEEP_MAX_CAPTURES = 2_000;

const width = z.number().int().positive();
const count = z.number().int().nonnegative();

export const sweepBreakpointSchema = z.object({
  /** The media condition as written, e.g. `(max-width: 560px)`. */
  query: z.string().min(1),
  /** The first width where the condition's truth value differs from the width just below it. */
  changesAt: width,
  location: stylesheetLocationSchema.nullable()
}).strict();

export const sweepEdgeSchema = z.object({
  /** First (start edge) or last (end edge) width where the finding is present. */
  width,
  /** The neighbouring width on the outside of the range, or null at the sweep limit. */
  outside: width.nullable(),
  /** The outside neighbour was measured, settled and complete, and the finding was absent there. */
  exact: z.boolean(),
  /** A width-based media condition whose truth value changes exactly at this edge, if any. */
  breakpoint: sweepBreakpointSchema.nullable()
}).strict();

export const sweepRangeSchema = z.object({
  from: width,
  to: width,
  start: sweepEdgeSchema,
  end: sweepEdgeSchema
}).strict().refine((range) => range.from <= range.to, 'from must not exceed to');

export const sweepFindingSchema = z.object({
  /** Identity across widths: `code|key:<semantic key>` or `code|node:<node id>` (node ids are stable inside one document). */
  key: z.string().min(1),
  code: z.string().min(1),
  severity: z.enum(['error', 'warning', 'info']),
  target: explainElementSchema,
  ranges: z.array(sweepRangeSchema).min(1),
  /** Widths in the measured set where the finding was present. */
  presentAt: count,
  /** The measured width with the largest magnitude, when the rule has a numeric measure. */
  worst: z.object({ width, measure: z.string().min(1), value: z.number() }).strict().nullable(),
  message: z.string().min(1)
}).strict();

export const sweepResultSchema = z.object({
  schemaVersion: z.literal(SWEEP_SCHEMA_VERSION),
  kind: z.literal('sweep'),
  url: z.string().min(1),
  height: width,
  range: z.object({ from: width, to: width }).strict(),
  step: width,
  /** Every width that was captured, ascending. */
  measuredWidths: z.array(width),
  unsettledWidths: z.array(width),
  incompleteWidths: z.array(width),
  findings: z.array(sweepFindingSchema),
  breakpoints: z.array(sweepBreakpointSchema),
  summary: z.object({
    captures: count,
    findings: count,
    /** Every captured width was settled and complete. */
    evidenceComplete: z.boolean()
  }).strict(),
  limitations: z.array(z.string()),
  timingsMs: z.object({ total: z.number().nonnegative(), perCaptureMean: z.number().nonnegative() }).strict()
}).strict().superRefine((result, context) => {
  if (result.range.from > result.range.to) context.addIssue({ code: z.ZodIssueCode.custom, message: 'range.from must not exceed range.to', path: ['range'] });
  if (result.summary.captures !== result.measuredWidths.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'summary.captures must equal measuredWidths.length', path: ['summary'] });
  if (result.summary.findings !== result.findings.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'summary.findings must equal findings.length', path: ['summary'] });
  const complete = result.unsettledWidths.length === 0 && result.incompleteWidths.length === 0;
  if (result.summary.evidenceComplete !== complete) context.addIssue({ code: z.ZodIssueCode.custom, message: 'evidenceComplete must reflect unsettled and incomplete widths', path: ['summary', 'evidenceComplete'] });
});

export type SweepBreakpoint = z.infer<typeof sweepBreakpointSchema>;
export type SweepEdge = z.infer<typeof sweepEdgeSchema>;
export type SweepRange = z.infer<typeof sweepRangeSchema>;
export type SweepFinding = z.infer<typeof sweepFindingSchema>;
export type SweepResult = z.infer<typeof sweepResultSchema>;
