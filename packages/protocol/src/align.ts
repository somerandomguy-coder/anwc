import { z } from 'zod';
import { explainElementSchema } from './explain.js';

/**
 * Align 0.1: what `anwc align` puts in `data`. From one capture it infers the alignment
 * relations that hold exactly among siblings (shared edges, equal gaps, centring in the parent)
 * and reports near-misses: relations that almost hold, off by more than 0.5 px and at most the
 * tolerance. It is a heuristic over measured boxes: it never knows the designer's intent, so a
 * near-miss is a measured fact plus an inference ("almost aligned"), not a rule violation.
 */
export const ALIGN_SCHEMA_VERSION = '0.1' as const;

const count = z.number().int().nonnegative();
const px = z.number().finite();

export const NEAR_MISS_KINDS = ['edge', 'gap', 'centre'] as const;

export const nearMissSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(NEAR_MISS_KINDS),
  /** edge: left|right|top|bottom|text-left; gap: row|column; centre: horizontal|vertical. */
  axis: z.string().min(1),
  /** The parent whose children were compared. */
  container: explainElementSchema,
  /** The element that is off. Null when two values disagree and neither is the majority (a pair). */
  subject: explainElementSchema.nullable(),
  /** The elements that hold the relation the subject misses (for a pair: both elements). */
  reference: z.array(explainElementSchema).min(1),
  /** Every measured value in the group, in document or visual order, CSS px rounded to 0.1. */
  values: z.array(px).min(2),
  expected: px.nullable(),
  measured: px,
  offsetPx: px,
  sentence: z.string().min(1),
  /** The author allowed this through `data-anwc-allow="alignment"` on the subject or container. */
  acknowledged: z.boolean()
}).strict();

export const alignResultSchema = z.object({
  schemaVersion: z.literal(ALIGN_SCHEMA_VERSION),
  kind: z.literal('align'),
  url: z.string().min(1),
  viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
  captureId: z.string().min(1),
  captureScope: z.string().min(1).nullable(),
  evidence: z.object({ settled: z.boolean(), complete: z.boolean() }).strict(),
  tolerancePx: z.number().positive(),
  nearMisses: z.array(nearMissSchema),
  /** Relations that held exactly (within 0.5 px), so a reader can tell "nothing compared" from "all aligned". */
  held: z.object({ edgeGroups: count, gapRuns: count, centred: count, containersCompared: count }).strict(),
  summary: z.object({ nearMisses: count, acknowledged: count }).strict(),
  limitations: z.array(z.string())
}).strict().superRefine((result, context) => {
  if (result.summary.nearMisses !== result.nearMisses.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'summary.nearMisses must equal nearMisses.length', path: ['summary'] });
  if (result.summary.acknowledged !== result.nearMisses.filter((miss) => miss.acknowledged).length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'summary.acknowledged must match', path: ['summary'] });
});

export type NearMiss = z.infer<typeof nearMissSchema>;
export type AlignResult = z.infer<typeof alignResultSchema>;
