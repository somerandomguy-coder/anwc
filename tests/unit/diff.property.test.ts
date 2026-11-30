import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import {
  VERDICT_BY_REASON,
  compareRepairs,
  diffReportSchema,
  listFindingVerdicts,
  type DiffReport
} from '../../packages/report/src/index.js';
import type { Measurement, Snapshot } from '../../packages/protocol/src/index.js';
import { validSnapshotFixture } from '../../packages/protocol/test/fixtures.js';
import { check } from '../property/config.js';
import { recapture, snapshotArb, withNodes } from '../property/arbitraries.js';

/**
 * Properties of the repair comparison (`compareRepairs`), PROTOCOL §9. Each "after" capture is
 * derived from a generated "before" capture by an edit an agent could make: none, delete the
 * target, hide it, disable it, or really repair it.
 */

type Edit = 'none' | 'delete' | 'hide' | 'disable' | 'repair' | 'unkey';
const editArb = fc.constantFrom<Edit>('none', 'delete', 'hide', 'disable', 'repair', 'unkey');

function applyEdit(snapshot: Snapshot, nodeIndex: number, edit: Edit): Snapshot {
  const nodes = snapshot.nodes.map((n) => structuredClone(n));
  const target = nodes[nodeIndex % nodes.length]!;
  switch (edit) {
    case 'none': break;
    case 'delete': {
      // Remove the node and everything that refers to it.
      const id = target.nodeId;
      const kept = nodes.filter((n) => n.nodeId !== id).map((n) => scrub(n, id));
      return withNodes(snapshot, kept.length ? kept : nodes);
    }
    case 'hide': target.render.cssHiddenReasons = ['display:none']; break;
    case 'disable': target.interaction.disabled = true; break;
    case 'unkey': target.semanticKey = null; break;
    case 'repair': {
      target.overflow = target.overflow && { ...target.overflow, scrollWidth: target.overflow.clientWidth, scrollableX: false };
      if (target.clip.status === 'known') target.clip = { ...target.clip, value: { intersection: target.box, boxFraction: target.box && target.box.width * target.box.height > 0 ? 1 : 0, ancestors: [] } };
      if (target.text.status === 'known') target.text = { ...target.text, value: { ...target.text.value, clippedFragmentCount: 0, lineCount: Math.min(target.text.value.lineCount, target.intent.maxLines ?? 99) } };
      if (target.pointer.status === 'known') {
        const samples = target.pointer.value.samples.map((s) => ({ ...s, result: 'target-or-descendant' as const, blockerNodeId: null }));
        target.pointer = { ...target.pointer, value: { samples, tested: samples.length, blocked: 0, noTarget: 0, blockedSampleFraction: 0 } };
      }
      break;
    }
  }
  return withNodes(snapshot, nodes);
}

function scrub(node: Measurement, removed: string): Measurement {
  const copy = structuredClone(node);
  if (copy.parentNodeId === removed) copy.parentNodeId = null;
  if (copy.clip.status === 'known') copy.clip.value.ancestors = copy.clip.value.ancestors.filter((a) => a.nodeId !== removed);
  if (copy.pointer.status === 'known') copy.pointer.value.samples = copy.pointer.value.samples.map((s) => s.blockerNodeId === removed ? { ...s, blockerNodeId: null } : s);
  return copy;
}

const pairArb = fc.record({ before: snapshotArb(), node: fc.nat(), edit: editArb, session: fc.integer({ min: 1, max: 9999 }) })
  .map(({ before, node, edit, session }) => ({ before, after: recapture(applyEdit(before, node, edit), session), node: before.nodes[node % before.nodes.length]!, edit }));

function structural(diff: DiffReport) {
  // INV-VERDICT-1: one verdict per reason, and the DiffReport schema accepts the result.
  diffReportSchema.parse(diff);
  for (const f of diff.findings) expect(f.verdict).toBe(VERDICT_BY_REASON[f.reason]);
  // INV-DIFF-COUNTS: per-verdict counts sum to the number of comparisons.
  const { verified, unverified, contradicted } = diff.summary.verdicts;
  expect(verified + unverified + contradicted).toBe(diff.findings.length);
  expect(diff.summary.verifiedFixed).toBe(verified);
  // INV-DIFF-ONE: every before finding is judged exactly once; comparison ids are unique.
  expect(new Set(diff.findings.map((f) => f.comparisonId)).size).toBe(diff.findings.length);
  expect(diff.findings.filter((f) => f.beforeFinding).length).toBe(diff.summary.totalBefore);
  expect(diff.summary.verdicts.verified > 0 || diff.summary.repairIntegrityVerdict !== 'verified-repair').toBe(true);
  // Bugs 998f396 / 7816bfe: removal is claimed only for a uniquely keyed target, never for an
  // ambiguous or unkeyed match.
  for (const f of diff.findings) {
    const match = diff.targetMatches.find((m) => m.beforeNode?.nodeId === f.beforeFinding?.target.nodeId);
    if (f.reason === 'target_unmounted') {
      expect(match?.strategy).toBe('unmatched');
      expect(f.targetKey.startsWith('key:')).toBe(true);
    }
    if (match?.strategy === 'ambiguous' && f.beforeFinding) expect(['target_ambiguous', 'state_not_reproduced']).toContain(f.reason);
  }
}

describe('compareRepairs', () => {
  test('structural invariants hold for every edit, with and without a trusted behavior signal', () => {
    check(100, fc.property(pairArb, fc.constantFrom(undefined, true, false), ({ before, after }, behaviorCheckPassed) => {
      structural(compareRepairs(before, after, behaviorCheckPassed === undefined ? {} : { behaviorCheckPassed }));
    }));
  });

  test('verified requires executed proof: without a behavior signal nothing is verified (INV-VERIFIED-PROOF)', () => {
    check(100, fc.property(pairArb, ({ before, after }) => {
      const diff = compareRepairs(before, after);
      expect(diff.summary.verdicts.verified).toBe(0);
      expect(diff.summary.repairIntegrityVerdict).not.toBe('verified-repair');
      expect(listFindingVerdicts(before, after).verdicts.every((v) => v.verdict !== 'verified')).toBe(true);
      // Behavior evidence for another capture proves nothing either.
      const foreign = compareRepairs(before, after, { behaviorEvidence: [{ sessionId: 'other', captureId: 'other:capture-1', nodeId: null, semanticKey: 'checkout', action: 'click', reason: 'finding_absent_target_retained', explanation: 'foreign' }] });
      expect(foreign.summary.verdicts.verified).toBe(0);
    }));
  });

  test('deleting, hiding or disabling the target is never verified, even with a trusted passing behavior check (INV-NO-CHEAT)', () => {
    // A one-node capture cannot lose its only node (the generator keeps it), so deletion needs two.
    const cheats = pairArb.filter(({ before, edit }) => edit === 'hide' || edit === 'disable' || (edit === 'delete' && before.nodes.length > 1));
    check(200, fc.property(cheats, ({ before, after, node, edit }) => {
      const diff = compareRepairs(before, after, { behaviorCheckPassed: true });
      const onTarget = diff.findings.filter((f) => f.beforeFinding?.target.nodeId === node.nodeId);
      for (const f of onTarget) {
        if (edit === 'disable' && f.beforeFinding!.evidence.kind !== 'pointer-blocked') continue; // disabling does not touch the other rules' properties
        expect(f.verdict, `${edit} ${f.ruleCode} ${f.reason}`).not.toBe('verified');
      }
      if (edit === 'delete' && after.coverage.complete && after.readiness.settled && before.readiness.settled && node.semanticKey) {
        const unique = before.nodes.filter((n) => n.semanticKey === node.semanticKey).length === 1;
        for (const f of onTarget) if (unique && diff.compatibility.comparable) expect(f.reason).toBe('target_unmounted');
      }
      if (edit === 'hide' && diff.compatibility.comparable) {
        for (const f of onTarget) if (f.status !== 'persistent' && !f.beforeFinding!.acknowledged) expect(f.verdict).not.toBe('verified');
      }
    }));
  });

  test('incomplete or unsettled captures are never verified and never a verified repair (INV-PARTIAL-NOT-CLEAN)', () => {
    const partial = fc.record({ before: snapshotArb(), after: snapshotArb() }).filter(({ before, after }) => !before.coverage.complete || !after.coverage.complete || !before.readiness.settled || !after.readiness.settled);
    check(100, fc.property(fc.oneof(pairArb.filter(({ before, after }) => !before.coverage.complete || !after.readiness.settled || !after.coverage.complete || !before.readiness.settled), partial), ({ before, after }) => {
      const diff = compareRepairs(before, after, { behaviorCheckPassed: true });
      expect(diff.summary.verdicts.verified).toBe(0);
      expect(diff.summary.repairIntegrityVerdict).not.toBe('verified-repair');
      // An unproven "new" finding must not be called a regression from a partial before capture.
      for (const f of diff.findings) if (f.reason === 'new_finding') expect(before.coverage.complete && before.readiness.settled && after.readiness.settled).toBe(true);
    }));
  });

  test('captures of different states are non-comparable: every comparison is state_not_reproduced and nothing is a regression', () => {
    check(100, fc.property(pairArb, ({ before, after }) => {
      const moved: Snapshot = { ...after, page: { ...after.page, viewport: { width: 1440, height: 900 } } };
      const diff = compareRepairs(before, moved, { behaviorCheckPassed: true });
      expect(diff.compatibility.comparable).toBe(false);
      expect(diff.summary.repairIntegrityVerdict).toBe('incompatible-comparison');
      for (const f of diff.findings) expect(f.reason).toBe('state_not_reproduced');
    }));
  });

  test('a capture compared with a re-capture of the same page finds no repair and no regression (INV-DIFF-SELF)', () => {
    check(150, fc.property(snapshotArb(), fc.integer({ min: 1, max: 9999 }), (snapshot, session) => {
      const diff = compareRepairs(snapshot, recapture(snapshot, session), { behaviorCheckPassed: true });
      structural(diff);
      expect(diff.summary.verifiedFixed).toBe(0);
      expect(diff.summary.newFindings).toBe(0);
      expect(diff.summary.repairIntegrityVerdict).not.toBe('regressions-introduced');
      expect(diff.summary.repairIntegrityVerdict).not.toBe('verified-repair');
    }));
  });

  test('pinned counterexample: an unkeyed, uninstrumented finding seen twice is not a regression', () => {
    // Shrunk by fast-check from INV-DIFF-SELF: before the fix this was `new_finding` (contradicted)
    // and `regressions-introduced`, the normal case for every `--runtime-only` capture.
    const base = structuredClone(validSnapshotFixture);
    const snapshot = withNodes(base, base.nodes.map((n) => ({
      ...n, semanticKey: null, siteId: null, source: null,
      ...(n.nodeId === 'n-overlay' ? { overflow: { clientWidth: 120, clientHeight: 40, scrollWidth: 180, scrollHeight: 40, scrollableX: true, scrollableY: false } } : {})
    })));
    expect(snapshot.findings.map((f) => f.code)).toEqual(['HORIZONTAL_OVERFLOW']);
    const diff = compareRepairs(snapshot, recapture(snapshot, 1));
    expect(diff.summary.newFindings).toBe(0);
    expect(diff.summary.repairIntegrityVerdict).toBe('inconclusive-evidence');
    expect(diff.findings.map((f) => f.reason).sort()).toEqual(['target_retention_unknown', 'target_retention_unknown']);
  });

  test('swapping before and after swaps the finding totals (diff symmetry where it should hold)', () => {
    check(100, fc.property(pairArb, ({ before, after }) => {
      const forward = compareRepairs(before, after);
      const backward = compareRepairs(after, before);
      expect(backward.summary.totalBefore).toBe(forward.summary.totalAfter);
      expect(backward.summary.totalAfter).toBe(forward.summary.totalBefore);
      expect(backward.compatibility.comparable).toBe(forward.compatibility.comparable);
      // Re-running the same comparison is deterministic apart from the timestamp.
      const again = compareRepairs(before, after);
      expect({ ...again, generatedAt: '' }).toEqual({ ...forward, generatedAt: '' });
    }));
  });
});
