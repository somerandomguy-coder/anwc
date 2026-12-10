import { z } from 'zod';
import { explainElementSchema } from './explain.js';

export const TRY_SCHEMA_VERSION = '0.1' as const;

const width = z.number().int().positive();

export const tryEditSchema = z.object({
  raw: z.string().min(1),
  kind: z.enum(['css', 'css-off', 'add-css', 'class-off', 'class-on'])
}).strict();

export const tryWidthRangeSchema = z.object({
  from: width,
  to: width
}).strict().refine((range) => range.from <= range.to, 'from must not exceed to');

export const tryFindingDeltaSchema = z.object({
  key: z.string().min(1),
  code: z.string().min(1),
  severity: z.enum(['error', 'warning', 'info']),
  target: explainElementSchema,
  ranges: z.array(tryWidthRangeSchema).min(1),
  message: z.string().min(1)
}).strict();

export const tryMovementSchema = z.object({
  nodeId: z.string().min(1),
  target: explainElementSchema,
  ranges: z.array(tryWidthRangeSchema).min(1),
  deltaWidthPx: z.number().int(),
  deltaHeightPx: z.number().int(),
  description: z.string().min(1)
}).strict();

export const tryResultSchema = z.object({
  schemaVersion: z.literal(TRY_SCHEMA_VERSION),
  kind: z.literal('try'),
  url: z.string().min(1),
  height: width,
  range: z.object({ from: width, to: width }).strict(),
  step: width,
  mode: z.enum(['predict', 'compare']),
  edits: z.array(tryEditSchema),
  beforeFile: z.string().min(1).nullable(),
  measuredWidths: z.array(width),
  unsettledWidths: z.array(width),
  incompleteWidths: z.array(width),
  resolved: z.array(tryFindingDeltaSchema),
  introduced: z.array(tryFindingDeltaSchema),
  unchanged: z.array(tryFindingDeltaSchema),
  moved: z.array(tryMovementSchema),
  summary: z.object({
    resolved: z.number().int().nonnegative(),
    introduced: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    movedElements: z.number().int().nonnegative(),
    evidenceComplete: z.boolean(),
    restoreProven: z.boolean()
  }).strict(),
  limitations: z.array(z.string()),
  timingsMs: z.object({ total: z.number().nonnegative(), perCaptureMean: z.number().nonnegative() }).strict()
}).strict();

export type TryEdit = z.infer<typeof tryEditSchema>;
export type TryWidthRange = z.infer<typeof tryWidthRangeSchema>;
export type TryFindingDelta = z.infer<typeof tryFindingDeltaSchema>;
export type TryMovement = z.infer<typeof tryMovementSchema>;
export type TryResult = z.infer<typeof tryResultSchema>;