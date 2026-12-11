import { z } from 'zod';
import { findingSchema, measurementSchema } from './schema.js';

export const INTERVENE_SCHEMA_VERSION = '0.1' as const;

export const interventionKindSchema = z.enum(['declaration-off', 'class-off', 'style-set', 'text-set', 'clone-instances']);

export const declarationOffInterventionSchema = z.object({
  kind: z.literal('declaration-off'),
  nodeId: z.string().min(1),
  property: z.string().min(1),
  selector: z.string().min(1).nullable(),
  styleSheetId: z.string().min(1).nullable()
}).strict();

export const classOffInterventionSchema = z.object({
  kind: z.literal('class-off'),
  siteId: z.string().min(1),
  className: z.string().min(1)
}).strict();

export const styleSetInterventionSchema = z.object({
  kind: z.literal('style-set'),
  nodeId: z.string().min(1),
  declarations: z.record(z.string().min(1))
}).strict();

export const textSetInterventionSchema = z.object({
  kind: z.literal('text-set'),
  nodeId: z.string().min(1),
  text: z.string()
}).strict();

export const cloneInstancesInterventionSchema = z.object({
  kind: z.literal('clone-instances'),
  siteId: z.string().min(1),
  count: z.number().int().positive()
}).strict();

export const interventionSchema = z.discriminatedUnion('kind', [
  declarationOffInterventionSchema,
  classOffInterventionSchema,
  styleSetInterventionSchema,
  textSetInterventionSchema,
  cloneInstancesInterventionSchema
]);

export const trialObservationSchema = z.object({
  nodes: z.array(measurementSchema),
  findings: z.array(findingSchema)
}).strict();

/** One scoped intervention with before/after measurements, restore proof, and React safety. */
export const trialSchema = z.object({
  schemaVersion: z.literal(INTERVENE_SCHEMA_VERSION),
  intervention: interventionSchema,
  nodeIds: z.array(z.string().min(1)).min(1),
  before: trialObservationSchema,
  after: trialObservationSchema.nullable(),
  restored: trialObservationSchema.nullable(),
  /** False when geometry or findings after restore differ from `before`. */
  restoreVerified: z.boolean().nullable(),
  /** React or another framework re-rendered and undid the DOM change during the trial. */
  disturbed: z.boolean(),
  /** `unknown` when an earlier trial in the run failed restore verification. */
  status: z.enum(['measured', 'disturbed', 'restore-failed', 'unknown', 'apply-failed']),
  timingsMs: z.object({
    before: z.number().nonnegative(),
    apply: z.number().nonnegative(),
    after: z.number().nonnegative(),
    restore: z.number().nonnegative(),
    verify: z.number().nonnegative(),
    total: z.number().nonnegative()
  }).strict(),
  limitations: z.array(z.string())
}).strict();

export type InterventionKind = z.infer<typeof interventionKindSchema>;
export type Intervention = z.infer<typeof interventionSchema>;
export type TrialObservation = z.infer<typeof trialObservationSchema>;
export type Trial = z.infer<typeof trialSchema>;