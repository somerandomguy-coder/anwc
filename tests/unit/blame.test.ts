import { describe, expect, test } from 'vitest';
import {
  classifyTrial,
  clipPx,
  collateralDelta,
  findingMagnitude,
  findingStillPresent,
  formatBlameText,
  isActionableFinding,
  nodeIdsForBlame,
  pairAttemptsReserved,
  parseBlameArguments,
  snapshotsRestored
} from '../../packages/cli/src/blame.js';
import { blameResultSchema, type Finding, type Snapshot } from '../../packages/protocol/src/index.js';
import { node } from '../../packages/protocol/test/fixtures.js';

const finding = (overrides: Partial<Finding> = {}): Finding => ({
  findingId: 'f_n1_clipped_by_ancestor',
  code: 'CLIPPED_BY_ANCESTOR',
  severity: 'error',
  nodeId: 'n2',
  source: null,
  message: 'clipped',
  evidence: { kind: 'clipped-by-ancestor', boxFraction: 0.5, ancestorNodeIds: ['n3'] },
  relatedNodeIds: [],
  limitations: [],
  acknowledged: false,
  suggestion: null,
  ...overrides
});

describe('pairAttemptsReserved', () => {
  test('reserves n-choose-2 slots when singles are not decisive', () => {
    expect(pairAttemptsReserved(0, 3, true)).toBe(3);
    expect(pairAttemptsReserved(1, 3, true)).toBe(0);
    expect(pairAttemptsReserved(0, 2, false)).toBe(0);
  });
});

describe('parseBlameArguments', () => {
  test('defaults', () => {
    const options = parseBlameArguments(['blame', 'http://127.0.0.1:4178/?case=blame']);
    expect(options).toMatchObject({ pairs: false, inspect: { format: 'text', url: 'http://127.0.0.1:4178/?case=blame' } });
  });

  test('reads options', () => {
    const options = parseBlameArguments(['blame', 'http://x.test/', '--viewport', '240x700', '--finding', 'f_n1_clipped', '--key', 'pro-annual', '--pairs', '--format', 'json']);
    expect(options).toMatchObject({ pairs: true, finding: 'f_n1_clipped', key: 'pro-annual', inspect: { viewport: { width: 240, height: 700 }, format: 'json' } });
  });
});

describe('classifyTrial', () => {
  test('decisive, contributing, protective and no-effect', () => {
    expect(classifyTrial(10, null, false)).toBe('decisive');
    expect(classifyTrial(10, 4, true)).toBe('contributing');
    expect(classifyTrial(10, 14, true)).toBe('protective');
    expect(classifyTrial(10, 10, true)).toBe('no-effect');
  });
});

describe('finding helpers', () => {
  test('actionable findings skip acknowledged info', () => {
    expect(isActionableFinding(finding())).toBe(true);
    expect(isActionableFinding(finding({ severity: 'info' }))).toBe(false);
    expect(isActionableFinding(finding({ acknowledged: true }))).toBe(false);
  });

  test('nodeIdsForBlame walks ancestors and siblings', () => {
    const snapshot = {
      nodes: [
        node({ nodeId: 'n1', parentNodeId: null }),
        node({ nodeId: 'n2', parentNodeId: 'n1', semanticKey: 'btn' }),
        node({ nodeId: 'n3', parentNodeId: 'n1' }),
        node({ nodeId: 'n4', parentNodeId: 'n1' })
      ],
      findings: []
    } as unknown as Snapshot;
    const ids = nodeIdsForBlame(snapshot, finding({ nodeId: 'n2', evidence: { kind: 'clipped-by-ancestor', boxFraction: 0.5, ancestorNodeIds: ['n3'] } }));
    expect(ids).toEqual(expect.arrayContaining(['n1', 'n2', 'n3', 'n4']));
  });

  test('clipPx and magnitude follow intersection', () => {
    const clipped = node({
      nodeId: 'n2',
      box: { x: 0, y: 0, width: 100, height: 40 },
      clip: { status: 'known', value: { intersection: { x: 0, y: 0, width: 70, height: 40 }, boxFraction: 0.7, ancestors: [] }, method: 'm', limitations: [] }
    });
    expect(clipPx(clipped)).toBe(30);
    const snapshot = { nodes: [clipped], findings: [finding()] } as unknown as Snapshot;
    expect(findingMagnitude(snapshot, finding())).toBe(30);
    expect(findingStillPresent(snapshot, finding())).toBe(true);
  });
});

describe('collateral and restore', () => {
  test('counts moved elements and finding churn', () => {
    const baseline = {
      nodes: [
        node({ nodeId: 'n1', box: { x: 0, y: 0, width: 10, height: 10 } }),
        node({ nodeId: 'n2', box: { x: 0, y: 0, width: 10, height: 10 } })
      ],
      findings: [finding({ nodeId: 'n1' })]
    } as unknown as Snapshot;
    const trial = {
      nodes: [
        node({ nodeId: 'n1', box: { x: 0, y: 0, width: 10, height: 10 } }),
        node({ nodeId: 'n2', box: { x: 5, y: 0, width: 10, height: 10 } })
      ],
      findings: [finding({ nodeId: 'n1', code: 'HORIZONTAL_OVERFLOW', evidence: { kind: 'horizontal-overflow', clientWidth: 1, scrollWidth: 2 } })]
    } as unknown as Snapshot;
    expect(collateralDelta(baseline, trial)).toEqual({ movedElements: 1, introducedFindingCodes: ['HORIZONTAL_OVERFLOW'], resolvedFindingCodes: ['CLIPPED_BY_ANCESTOR'] });
    expect(snapshotsRestored(baseline, baseline)).toBe(true);
  });
});

describe('formatBlameText', () => {
  test('matches schema fixture', () => {
    const result = blameResultSchema.parse({
      schemaVersion: '0.1',
      kind: 'blame',
      url: 'http://127.0.0.1:4178/?case=blame',
      viewport: { width: 240, height: 700 },
      captureId: 'c1',
      captureScope: 'c_abc',
      evidence: { settled: true, complete: true },
      reports: [{
        findingId: 'f1',
        findingRef: null,
        code: 'CLIPPED_BY_ANCESTOR',
        target: { nodeId: 'n2', tag: 'button', selector: 'button', label: 'Start', source: null },
        viewport: { width: 240, height: 700 },
        evidenceLine: 'clipped 12 px',
        decisive: [{
          candidate: { kind: 'declaration-off', nodeId: 'n2', property: 'white-space', value: 'nowrap', selector: '.nowrap-util', location: { file: 'styles.css', line: 1, column: 1, status: 'known', method: 'm' } },
          verdict: 'decisive',
          delta: null,
          magnitudeBefore: 12,
          magnitudeAfter: null,
          trial: { restored: true, disturbed: false, status: 'ok' },
          collateral: { movedElements: 0, introducedFindingCodes: [], resolvedFindingCodes: [] }
        }],
        contributing: [],
        protective: [],
        noEffectCount: 2,
        pairsAttempted: 0,
        evidenceUnsettled: false
      }],
      summary: { findings: 1, decisive: 1, trials: 1, unknownTrials: 0 },
      limitations: [],
      timingsMs: { capture: 1, blame: 2, total: 3 }
    });
    const text = formatBlameText(result);
    expect(text).toContain('CLIPPED_BY_ANCESTOR');
    expect(text).toContain('decisive');
    expect(text).toContain('2 declaration(s) had no effect');
  });
});