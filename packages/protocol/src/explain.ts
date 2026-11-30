import { z } from 'zod';
import { sourceRefSchema } from './schema.js';

/**
 * Explain 0.1: what `anwc explain` puts in `data`. For each covered control (a POINTER_* finding)
 * it states why the blocker is on top in paint order, names the CSS declarations that decide it
 * with their stylesheet lines, and reports measured what-ifs: single-declaration style overrides
 * applied in the page, followed by a fresh hit test at the finding's own sample points.
 *
 * The paint-order model is checked against the browser's hit test. When the two disagree the
 * finding is `unexplained`; the model is never reported in place of the measurement.
 */
export const EXPLAIN_SCHEMA_VERSION = '0.1' as const;

const nodeId = z.string().min(1);
const count = z.number().int().nonnegative();

/** One element named in an explanation. */
export const explainElementSchema = z.object({
  nodeId,
  tag: z.string().min(1),
  /** Short CSS-like description: `div.cookie-obstacle`, `button#pay`. */
  selector: z.string().min(1),
  label: z.string(),
  source: sourceRefSchema.nullable()
}).strict();

/** A stacking context on one side's path, with why the browser created it. */
export const stackingContextLinkSchema = z.object({
  element: explainElementSchema,
  reasons: z.array(z.string().min(1)).min(1)
}).strict();

/**
 * Paint layers inside one stacking context, back to front (CSS 2 Appendix E, simplified):
 * negative z-index contexts, in-flow non-positioned content (blocks, floats, inline content),
 * positioned content with z-index auto or 0, positive z-index contexts. The top layer
 * (modal dialogs, open popovers, fullscreen) is painted above every stacking context.
 */
export const paintLayerSchema = z.enum(['negative-z', 'in-flow', 'z-auto-or-zero', 'positive-z', 'top-layer']);

export const explainSideSchema = z.object({
  /** The element that takes part in paint order inside the shared stacking context on this side's behalf. */
  representative: explainElementSchema,
  layer: paintLayerSchema,
  /** The z-index used for ordering inside the layer (0 for auto). */
  zIndex: z.number().int(),
  /** Stacking contexts between this side's element and the shared context, innermost first. */
  contexts: z.array(stackingContextLinkSchema),
  /** True when the element itself is not the representative: its own z-index cannot lift it past the shared context. */
  trapped: z.boolean()
}).strict();

export const DECIDED_BY = ['top-layer', 'paint-layer', 'z-index', 'tree-order'] as const;

export const explainModelSchema = z.object({
  sharedContext: stackingContextLinkSchema,
  target: explainSideSchema,
  blocker: explainSideSchema,
  decidedBy: z.enum(DECIDED_BY),
  predictedTop: z.enum(['target', 'blocker']),
  /** `estimated` when the comparison relies on a simplification (in-flow content ordered by tree order). */
  certainty: z.enum(['known', 'estimated']),
  agreesWithHitTest: z.boolean(),
  sentence: z.string().min(1)
}).strict();

/** Where a declaration was written. `known` only when the stylesheet text the browser parsed equals the file on disk. */
export const stylesheetLocationSchema = z.object({
  file: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
  status: z.enum(['known', 'estimated']),
  method: z.string().min(1)
}).strict();

export const explainDeclarationSchema = z.object({
  nodeId,
  property: z.string().min(1),
  /** Computed value in the page. */
  value: z.string(),
  /** Which kind of declaration produced the value; `initial` means nothing declared it. */
  origin: z.enum(['author', 'inline', 'user-agent', 'initial', 'unknown']),
  selector: z.string().nullable(),
  location: stylesheetLocationSchema.nullable()
}).strict();

export const whatIfSchema = z.object({
  id: z.string().min(1),
  description: z.string().min(1),
  changes: z.array(z.object({ nodeId, declarations: z.record(z.string()) }).strict()).min(1),
  tested: count,
  blockedBefore: count,
  /** Null when the override could not be measured (the page did not return to its original state, or the element is gone). */
  blockedAfter: count.nullable(),
  outcome: z.enum(['unblocked', 'partly-unblocked', 'still-blocked', 'not-measured']),
  /** The page returned to the original hit-test result after the override was removed. */
  restored: z.boolean()
}).strict();

export const explanationSchema = z.object({
  findingId: z.string().min(1),
  findingRef: z.string().min(1).nullable(),
  code: z.string().min(1),
  target: explainElementSchema,
  blocker: explainElementSchema.nullable(),
  samples: z.object({ tested: count, blocked: count, byBlocker: count }).strict(),
  status: z.enum(['explained', 'unexplained', 'unsupported']),
  /** Why the finding is unexplained or unsupported. Null when explained. */
  reason: z.string().min(1).nullable(),
  model: explainModelSchema.nullable(),
  declarations: z.array(explainDeclarationSchema),
  whatIfs: z.array(whatIfSchema),
  limitations: z.array(z.string())
}).strict().superRefine((explanation, context) => {
  if (explanation.status === 'explained' && (!explanation.model || !explanation.model.agreesWithHitTest)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'an explained finding needs a model that agrees with the hit test', path: ['model'] });
  }
  if (explanation.status !== 'explained' && explanation.reason === null) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'unexplained and unsupported findings need a reason', path: ['reason'] });
  }
});

export const explainResultSchema = z.object({
  schemaVersion: z.literal(EXPLAIN_SCHEMA_VERSION),
  kind: z.literal('explain'),
  url: z.string().min(1),
  viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
  captureId: z.string().min(1),
  /** Scope for capture-scoped refs (`c_<8 hex>`), matching `anwc report --node-id`. */
  captureScope: z.string().min(1).nullable(),
  evidence: z.object({ settled: z.boolean(), complete: z.boolean() }).strict(),
  summary: z.object({ pointerFindings: count, explained: count, unexplained: count, unsupported: count }).strict(),
  explanations: z.array(explanationSchema),
  limitations: z.array(z.string()),
  timingsMs: z.object({ capture: z.number().nonnegative(), explain: z.number().nonnegative(), total: z.number().nonnegative() }).strict()
}).strict().superRefine((result, context) => {
  const counts = { explained: 0, unexplained: 0, unsupported: 0 };
  for (const explanation of result.explanations) counts[explanation.status] += 1;
  if (result.summary.pointerFindings !== result.explanations.length) context.addIssue({ code: z.ZodIssueCode.custom, message: 'pointerFindings must equal explanations.length', path: ['summary'] });
  for (const key of ['explained', 'unexplained', 'unsupported'] as const) {
    if (result.summary[key] !== counts[key]) context.addIssue({ code: z.ZodIssueCode.custom, message: `summary.${key} must match the explanations`, path: ['summary', key] });
  }
});

export type ExplainElement = z.infer<typeof explainElementSchema>;
export type StackingContextLink = z.infer<typeof stackingContextLinkSchema>;
export type PaintLayer = z.infer<typeof paintLayerSchema>;
export type ExplainSide = z.infer<typeof explainSideSchema>;
export type ExplainModel = z.infer<typeof explainModelSchema>;
export type StylesheetLocation = z.infer<typeof stylesheetLocationSchema>;
export type ExplainDeclaration = z.infer<typeof explainDeclarationSchema>;
export type WhatIf = z.infer<typeof whatIfSchema>;
export type Explanation = z.infer<typeof explanationSchema>;
export type ExplainResult = z.infer<typeof explainResultSchema>;
