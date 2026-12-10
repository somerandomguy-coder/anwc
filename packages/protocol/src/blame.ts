import { z } from 'zod';
import { explainElementSchema, stylesheetLocationSchema } from './explain.js';
import { sourceRefSchema } from './schema.js';

/**
 * Blame 0.1: what `anwc blame` puts in `data`. For each actionable finding it runs
 * declaration-off or class-off trials (intervene → re-measure → restore), classifies each
 * candidate as decisive, contributing, protective or no-effect, and reports collateral when a
 * removal would fix the finding.
 */
export const BLAME_SCHEMA_VERSION = '0.1' as const;

const px = z.number().finite();
const count = z.number().int().nonnegative();

export const blameCandidateKindSchema = z.enum(['declaration-off', 'class-off']);

export const blameCandidateRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('declaration-off'),
    nodeId: z.string().min(1),
    property: z.string().min(1),
    value: z.string(),
    selector: z.string().nullable(),
    location: stylesheetLocationSchema.nullable()
  }).strict(),
  z.object({
    kind: z.literal('class-off'),
    siteId: z.string().min(1),
    className: z.string().min(1),
    location: sourceRefSchema
  }).strict()
]);

export const blameVerdictSchema = z.enum(['decisive', 'contributing', 'protective']);

export const blamedCauseSchema = z.object({
  candidate: blameCandidateRefSchema,
  verdict: blameVerdictSchema,
  /** Signed change in the finding's magnitude (px or blocked samples); absent when decisive. */
  delta: px.nullable(),
  magnitudeBefore: px,
  magnitudeAfter: px.nullable(),
  trial: z.object({
    restored: z.boolean(),
    disturbed: z.boolean(),
    /** When restore failed or React disturbed the trial, later causes are unknown. */
    status: z.enum(['ok', 'disturbed', 'restore-failed', 'unknown'])
  }).strict(),
  collateral: z.object({
    movedElements: count,
    introducedFindingCodes: z.array(z.string().min(1)),
    resolvedFindingCodes: z.array(z.string().min(1))
  }).strict()
}).strict();

export const blameReportSchema = z.object({
  findingId: z.string().min(1),
  findingRef: z.string().min(1).nullable(),
  code: z.string().min(1),
  target: explainElementSchema,
  viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
  evidenceLine: z.string().min(1),
  decisive: z.array(blamedCauseSchema),
  contributing: z.array(blamedCauseSchema),
  protective: z.array(blamedCauseSchema),
  noEffectCount: count,
  pairsAttempted: count,
  evidenceUnsettled: z.boolean()
}).strict();

export const blameResultSchema = z.object({
  schemaVersion: z.literal(BLAME_SCHEMA_VERSION),
  kind: z.literal('blame'),
  url: z.string().min(1),
  viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).strict(),
  captureId: z.string().min(1),
  captureScope: z.string().min(1).nullable(),
  evidence: z.object({ settled: z.boolean(), complete: z.boolean() }).strict(),
  reports: z.array(blameReportSchema),
  summary: z.object({
    findings: count,
    decisive: count,
    trials: count,
    unknownTrials: count
  }).strict(),
  limitations: z.array(z.string()),
  timingsMs: z.object({ capture: count, blame: count, total: count }).strict()
}).strict().superRefine((result, context) => {
  let decisive = 0;
  let trials = 0;
  let unknownTrials = 0;
  for (const report of result.reports) {
    for (const bucket of [report.decisive, report.contributing, report.protective]) {
      for (const cause of bucket) {
        trials += 1;
        if (cause.verdict === 'decisive') decisive += 1;
        if (cause.trial.status !== 'ok') unknownTrials += 1;
      }
    }
  }
  if (result.summary.findings !== result.reports.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'summary.findings must equal reports.length', path: ['summary'] });
  }
  if (result.summary.decisive !== decisive || result.summary.trials !== trials || result.summary.unknownTrials !== unknownTrials) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'summary counts must match reports', path: ['summary'] });
  }
});

export type BlameVerdict = z.infer<typeof blameVerdictSchema>;
export type BlameCandidateRef = z.infer<typeof blameCandidateRefSchema>;
export type BlameCause = z.infer<typeof blamedCauseSchema>;
export type BlameReport = z.infer<typeof blameReportSchema>;
export type BlameResult = z.infer<typeof blameResultSchema>;