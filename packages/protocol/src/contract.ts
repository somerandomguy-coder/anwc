import { z } from 'zod';
import { sourceRefSchema } from './schema.js';

export const LAYOUT_CONTRACT_SCHEMA_VERSION = '0.1' as const;

const width = z.number().int().positive();

export const CONTRACT_RELATION_KINDS = [
  'stays-in-viewport',
  'stays-reachable',
  'inside',
  'no-overlap',
  'equal-width',
  'equal-gap',
  'left-aligned',
  'same-row'
] as const;

export const contractRelationKindSchema = z.enum(CONTRACT_RELATION_KINDS);

export const contractElementRefSchema = z.object({
  tag: z.string().min(1),
  label: z.string(),
  source: sourceRefSchema,
  semanticKey: z.string().min(1).nullable(),
  /** For equal-width / equal-gap lines learned from `.map()` instances. */
  instanceCount: z.number().int().positive().optional()
}).strict();

export const contractWidthRangeSchema = z.object({
  from: width,
  to: width
}).strict().refine((range) => range.from <= range.to, 'from must not exceed to');

export const layoutContractLineSchema = z.object({
  kind: contractRelationKindSchema,
  subjects: z.array(contractElementRefSchema).min(1),
  /** Child for `inside`; parent is subjects[1], child subjects[0]. */
  parent: contractElementRefSchema.optional(),
  range: contractWidthRangeSchema,
  state: z.string().min(1).default('default')
}).strict().superRefine((line, context) => {
  if (line.kind === 'inside' && !line.parent) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'inside requires parent', path: ['parent'] });
  }
  if (line.kind !== 'inside' && line.parent) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'parent is only for inside', path: ['parent'] });
  }
});

export const layoutContractSchema = z.object({
  schemaVersion: z.literal(LAYOUT_CONTRACT_SCHEMA_VERSION),
  kind: z.literal('layout-contract'),
  learnedFrom: z.string().min(1),
  learnedAt: z.string().min(1),
  range: contractWidthRangeSchema,
  step: width,
  height: width,
  states: z.array(z.string().min(1)).min(1),
  lines: z.array(layoutContractLineSchema)
}).strict();

export const contractBrokenRelationSchema = z.object({
  kind: contractRelationKindSchema,
  line: layoutContractLineSchema,
  ranges: z.array(contractWidthRangeSchema).min(1),
  message: z.string().min(1),
  state: z.string().min(1)
}).strict();

export const contractUnmatchedElementSchema = z.object({
  ref: contractElementRefSchema,
  reason: z.enum(['missing-semantic-key-and-site', 'not-in-page'])
}).strict();

export const contractLearnResultSchema = z.object({
  schemaVersion: z.literal(LAYOUT_CONTRACT_SCHEMA_VERSION),
  kind: z.literal('contract-learn'),
  url: z.string().min(1),
  contract: layoutContractSchema,
  summary: z.object({
    relations: z.number().int().nonnegative(),
    states: z.number().int().positive(),
    measuredWidths: z.number().int().positive(),
    evidenceComplete: z.boolean()
  }).strict(),
  limitations: z.array(z.string()),
  timingsMs: z.object({ total: z.number().nonnegative(), perCaptureMean: z.number().nonnegative() }).strict()
}).strict();

export const contractCheckResultSchema = z.object({
  schemaVersion: z.literal(LAYOUT_CONTRACT_SCHEMA_VERSION),
  kind: z.literal('contract-check'),
  url: z.string().min(1),
  contractFile: z.string().min(1),
  contract: layoutContractSchema,
  broken: z.array(contractBrokenRelationSchema),
  unmatched: z.array(contractUnmatchedElementSchema),
  summary: z.object({
    relations: z.number().int().nonnegative(),
    broken: z.number().int().nonnegative(),
    unmatched: z.number().int().nonnegative(),
    evidenceComplete: z.boolean()
  }).strict(),
  limitations: z.array(z.string()),
  timingsMs: z.object({ total: z.number().nonnegative(), perCaptureMean: z.number().nonnegative() }).strict()
}).strict();

export type ContractRelationKind = z.infer<typeof contractRelationKindSchema>;
export type ContractElementRef = z.infer<typeof contractElementRefSchema>;
export type LayoutContractLine = z.infer<typeof layoutContractLineSchema>;
export type LayoutContract = z.infer<typeof layoutContractSchema>;
export type ContractBrokenRelation = z.infer<typeof contractBrokenRelationSchema>;
export type ContractLearnResult = z.infer<typeof contractLearnResultSchema>;
export type ContractCheckResult = z.infer<typeof contractCheckResultSchema>;