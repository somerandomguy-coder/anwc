import { z } from 'zod';
import { explainElementSchema } from './explain.js';
import { sourceRefSchema } from './schema.js';

/**
 * Capacity 0.1: what `anwc capacity` puts in `data`. For each text or list slot it reports how many
 * characters or `.map()` instances fit at each width before the first scoped finding appears.
 * Trials summarise Trial 0.1 (`packages/protocol/src/intervene.ts`) fields used in capacity results.
 */
export const CAPACITY_SCHEMA_VERSION = '0.1' as const;

const count = z.number().int().nonnegative();

/** Subset of Intervene 0.1 Trial recorded on each measured step. */
export const capacityTrialSchema = z.object({
  intervention: z.enum(['text-set', 'clone-instances', 'text-set-word']),
  restored: z.boolean(),
  disturbed: z.boolean(),
  evidenceComplete: z.boolean()
}).strict();

export const capacityWidthResultSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('known'),
    width: z.number().int().positive(),
    now: count,
    fits: count,
    findingCode: z.string().min(1),
    alreadyOver: z.boolean(),
    trial: capacityTrialSchema
  }).strict(),
  z.object({
    status: z.literal('unknown'),
    width: z.number().int().positive(),
    reason: z.string().min(1),
    trial: capacityTrialSchema.nullable()
  }).strict(),
  z.object({
    status: z.literal('non-monotonic'),
    width: z.number().int().positive(),
    trial: capacityTrialSchema
  }).strict()
]);

export const capacitySlotSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('text'),
    id: z.string().min(1),
    element: explainElementSchema,
    words: z.array(z.string().min(1)).min(1)
  }).strict(),
  z.object({
    kind: z.literal('items'),
    id: z.string().min(1),
    element: explainElementSchema,
    siteId: z.string().min(1),
    instanceNodeIds: z.array(z.string().min(1)).min(2)
  }).strict(),
  z.object({
    kind: z.literal('unbreakable-word'),
    id: z.string().min(1),
    parentSlotId: z.string().min(1),
    element: explainElementSchema,
    /** Character without spaces (URLs, compounds). */
    alphabet: z.string().min(1)
  }).strict()
]);

export const capacityResultSchema = z.object({
  schemaVersion: z.literal(CAPACITY_SCHEMA_VERSION),
  kind: z.literal('capacity'),
  url: z.string().min(1),
  widths: z.array(z.number().int().positive()).min(1),
  height: z.number().int().positive(),
  captureId: z.string().min(1),
  captureScope: z.string().min(1).nullable(),
  evidence: z.object({ settled: z.boolean(), complete: z.boolean() }).strict(),
  slots: z.array(capacitySlotSchema),
  results: z.array(z.object({
    slotId: z.string().min(1),
    byWidth: z.array(capacityWidthResultSchema)
  }).strict()),
  summary: z.object({
    slots: count,
    known: count,
    unknown: count,
    nonMonotonic: count
  }).strict(),
  limitations: z.array(z.string()),
  timingsMs: z.object({ capture: count, measure: count, total: count }).strict()
}).strict();

export type CapacityTrial = z.infer<typeof capacityTrialSchema>;
export type CapacityWidthResult = z.infer<typeof capacityWidthResultSchema>;
export type CapacitySlot = z.infer<typeof capacitySlotSchema>;
export type CapacityResult = z.infer<typeof capacityResultSchema>;

export type CapacityTextSlot = Extract<CapacitySlot, { kind: 'text' }>;
export type CapacityItemSlot = Extract<CapacitySlot, { kind: 'items' }>;