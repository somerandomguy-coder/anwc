import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { diagnose } from '../../packages/diagnostics/src/index.js';
import {
  ENVELOPE_COMMANDS,
  ERROR_CODES,
  envelopeSchema,
  errorEnvelopeSchema,
  looksLikeEnvelope,
  successEnvelopeSchema,
  unwrapEnvelope
} from '../../packages/protocol/src/index.js';
import {
  VERDICT_BY_REASON,
  VERDICT_REASONS,
  VERDICT_REASON_TEXT,
  findingComparisonSchema,
  findingComparisonStatusSchema,
  verdictFor,
  verdictSchema,
  createReport
} from '../../packages/report/src/index.js';
import { validSnapshotFixture } from '../../packages/protocol/test/fixtures.js';
import { check } from '../property/config.js';
import { rawCaptureArb, snapshotArb } from '../property/arbitraries.js';

const RULE_CODES = ['HORIZONTAL_OVERFLOW', 'CLIPPED_BY_ANCESTOR', 'TEXT_CLIPPED', 'TEXT_LINE_BUDGET_EXCEEDED', 'EXPECTED_VISIBLE_BUT_HIDDEN',
  'OUTSIDE_VIEWPORT', 'UNSUPPORTED_VISIBILITY', 'POINTER_BLOCKED_AT_SAMPLES', 'POINTER_PARTIALLY_BLOCKED'];

describe('Envelope 0.1 (INV-ENVELOPE)', () => {
  const command = fc.constantFrom(...ENVELOPE_COMMANDS);
  const error = fc.record({ code: fc.constantFrom(...ERROR_CODES), message: fc.string({ minLength: 1 }), retry: fc.constantFrom('safe', 'unsafe', 'unknown') });
  const data = fc.oneof(fc.constant(undefined), fc.constant(null), fc.jsonValue());
  const candidate = fc.record({ ok: fc.oneof(fc.boolean(), fc.constant('true')), command, data, error: fc.option(error), hasData: fc.boolean(), hasError: fc.boolean() })
    .map(({ ok, command, data, error, hasData, hasError }) => ({
      version: '0.1', ok, command,
      ...(hasData ? { data } : {}),
      ...(hasError && error ? { error } : {})
    }));

  test('ok and error are exclusive: a valid envelope is exactly {ok:true, data non-null} or {ok:false, error}', () => {
    check(500, fc.property(candidate, (env) => {
      const parsed = envelopeSchema.safeParse(env);
      const record = env as Record<string, unknown>;
      const expectedValid =
        (record.ok === true && 'data' in record && record.data !== undefined && record.data !== null && !('error' in record)) ||
        (record.ok === false && 'error' in record && !('data' in record));
      expect(parsed.success).toBe(expectedValid);
      if (parsed.success) expect(successEnvelopeSchema.safeParse(env).success !== errorEnvelopeSchema.safeParse(env).success).toBe(true);
    }));
  });

  test('unwrapEnvelope returns the payload of a success envelope and the error of a failure; bare payloads pass through', () => {
    check(300, fc.property(command, fc.jsonValue().filter((v) => v !== null), error, (cmd, payload, err) => {
      expect(unwrapEnvelope({ version: '0.1', ok: true, command: cmd, data: payload })).toEqual({ wrapped: true, command: cmd, value: payload });
      expect(unwrapEnvelope({ version: '0.1', ok: false, command: cmd, error: err })).toEqual({ wrapped: true, command: cmd, error: err });
    }));
    check(50, fc.property(snapshotArb(), (snapshot) => {
      expect(looksLikeEnvelope(snapshot)).toBe(false);
      expect(unwrapEnvelope(snapshot)).toEqual({ wrapped: false, value: snapshot });
      const report = createReport(snapshot);
      expect(unwrapEnvelope(report)).toEqual({ wrapped: false, value: report });
    }));
  });
});

describe('verdict reasons (PROTOCOL §9, INV-VERDICT-1), exhaustively checked', () => {
  test('every reason has exactly one verdict and a text; the schema accepts exactly that pairing, and verified-fixed iff verified', () => {
    expect(Object.keys(VERDICT_REASON_TEXT).sort()).toEqual([...VERDICT_REASONS].sort());
    const base = { comparisonId: 'c', targetKey: 'k', ruleCode: 'R', target: { nodeId: 'n1', tag: 'button', label: '', semanticKey: null, role: null, source: null, box: null }, beforeFinding: null, afterFinding: null, explanation: 'e', targetRetained: true, coverageAdequate: true };
    let combinations = 0;
    for (const reason of VERDICT_REASONS) {
      expect(verdictFor(reason)).toEqual({ verdict: VERDICT_BY_REASON[reason], reason });
      for (const verdict of verdictSchema.options) for (const status of findingComparisonStatusSchema.options) {
        combinations++;
        const ok = findingComparisonSchema.safeParse({ ...base, reason, verdict, status }).success;
        expect(ok, `${reason}/${verdict}/${status}`).toBe(VERDICT_BY_REASON[reason] === verdict && ((status === 'verified-fixed') === (verdict === 'verified')));
      }
    }
    expect(combinations).toBe(VERDICT_REASONS.length * 3 * 5);
    // Exactly one reason means verified.
    expect(VERDICT_REASONS.filter((r) => VERDICT_BY_REASON[r] === 'verified')).toEqual(['finding_absent_target_retained']);
  });

  test("'verified' needs a retained target and adequate coverage in the schema", () => {
    const base = { comparisonId: 'c', targetKey: 'k', ruleCode: 'R', target: { nodeId: 'n1', tag: 'button', label: '', semanticKey: null, role: null, source: null, box: null }, beforeFinding: null, afterFinding: null, explanation: 'e', status: 'verified-fixed', ...verdictFor('finding_absent_target_retained') };
    for (const targetRetained of [true, false]) for (const coverageAdequate of [true, false]) {
      expect(findingComparisonSchema.safeParse({ ...base, targetRetained, coverageAdequate }).success).toBe(targetRetained && coverageAdequate);
    }
  });
});

describe('diagnose (INV-FINDINGS)', () => {
  test('finding ids are injective: no rule code is an underscore-suffix of another (exhaustive over the 9 codes)', () => {
    for (const a of RULE_CODES) for (const b of RULE_CODES) {
      if (a === b) continue;
      expect(`_${a.toLowerCase()}`.endsWith(`_${b.toLowerCase()}`), `${a} ends with ${b}`).toBe(false);
    }
  });

  test('findings are unique per (node, code), refer to captured nodes, use only known codes, and acknowledged ones are info', () => {
    check(300, fc.property(rawCaptureArb(), (raw) => {
      const findings = diagnose(raw);
      const ids = new Set(raw.nodes.map((n) => n.nodeId));
      expect(new Set(findings.map((f) => f.findingId)).size).toBe(findings.length);
      expect(new Set(findings.map((f) => `${f.nodeId}|${f.code}`)).size).toBe(findings.length);
      for (const f of findings) {
        expect(ids.has(f.nodeId)).toBe(true);
        expect(RULE_CODES).toContain(f.code);
        if (f.acknowledged) expect(f.severity).toBe('info');
        for (const id of f.relatedNodeIds) expect(ids.has(id)).toBe(true);
      }
      // At most one of the two pointer codes per node.
      for (const node of raw.nodes) {
        expect(findings.filter((f) => f.nodeId === node.nodeId && f.code.startsWith('POINTER_')).length).toBeLessThanOrEqual(1);
      }
    }));
  });

  test('zero-area and boxless nodes are never CLIPPED_BY_ANCESTOR; disabled or inert controls are never pointer-blocked', () => {
    check(300, fc.property(rawCaptureArb(), (raw) => {
      const findings = diagnose(raw);
      for (const node of raw.nodes) {
        const own = findings.filter((f) => f.nodeId === node.nodeId).map((f) => f.code);
        if (node.box === null || node.box.width === 0 || node.box.height === 0) expect(own).not.toContain('CLIPPED_BY_ANCESTOR');
        if (node.interaction.disabled || node.interaction.inert) {
          expect(own).not.toContain('POINTER_BLOCKED_AT_SAMPLES');
          expect(own).not.toContain('POINTER_PARTIALLY_BLOCKED');
        }
      }
    }));
  });

  test('diagnose is deterministic and order-preserving over nodes', () => {
    check(100, fc.property(rawCaptureArb(), (raw) => {
      expect(diagnose(raw)).toEqual(diagnose(structuredClone(raw)));
      expect(diagnose({ ...raw, nodes: [...raw.nodes].reverse() }).map((f) => f.findingId).sort()).toEqual(diagnose(raw).map((f) => f.findingId).sort());
    }));
  });

  test('the fixture snapshot stays valid input for every property file', () => {
    expect(createReport(validSnapshotFixture).summary.totalFindings).toBe(1);
  });
});
