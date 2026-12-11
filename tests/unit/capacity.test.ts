import { describe, expect, test } from 'vitest';
import {
  discoverSlots,
  formatCapacityText,
  hasFindingAtLength,
  parseCapacityArguments,
  repeatWordsToLength,
  scopeNodeIds,
  firstScopedFinding,
  capacityExitCode,
  slotEvidence
} from '../../packages/cli/src/capacity.js';
import { capacityResultSchema, type Finding, type Measurement } from '../../packages/protocol/src/index.js';

function node(overrides: Partial<Measurement> & Pick<Measurement, 'nodeId'>): Measurement {
  return {
    siteId: null,
    source: { siteId: 's1', file: 'main.tsx', line: 1, column: 1, tag: 'button' },
    parentNodeId: 'n0',
    tag: 'button',
    semanticKey: 'cta',
    role: null,
    label: 'Start Team',
    labelMethod: 'text',
    textTruncated: false,
    box: { x: 0, y: 0, width: 100, height: 40 },
    render: { hasBox: true, cssHiddenReasons: [], effectiveOpacityZero: { status: 'known', value: false, method: 'm', limitations: [] } },
    viewport: { status: 'known', value: { intersection: { x: 0, y: 0, width: 100, height: 40 }, boxFraction: 1 }, method: 'm', limitations: [] },
    clip: { status: 'known', value: { intersection: { x: 0, y: 0, width: 100, height: 40 }, boxFraction: 1, ancestors: [] }, method: 'm', limitations: [] },
    overflow: null,
    text: { status: 'known', value: { lineCount: 1, fragmentRects: [{ x: 0, y: 0, width: 80, height: 16 }], clippedFragmentCount: 0 }, method: 'm', limitations: [] },
    pointer: { status: 'unknown', value: null, method: 'm', limitations: [] },
    paintVisibility: { status: 'unknown', value: null, method: 'm', limitations: [] },
    intent: { expectedCurrent: 'interactive', maxLines: null, allow: [] },
    truncated: false,
    ...overrides
  } as Measurement;
}

describe('repeatWordsToLength', () => {
  test('repeats words and trims to the length', () => {
    expect(repeatWordsToLength(['Start', 'Team'], 12)).toBe('Start Team S');
    expect(repeatWordsToLength(['a'], 5)).toBe('a a a');
  });
});

describe('discoverSlots', () => {
  test('finds text and item slots', () => {
    const nodes = [
      node({ nodeId: 'n0', tag: 'section', parentNodeId: null, source: null, label: '', labelMethod: 'none', semanticKey: null }),
      node({ nodeId: 'n1', parentNodeId: 'n0', tag: 'h2', label: 'Team', labelMethod: 'text', intent: { expectedCurrent: null, maxLines: null, allow: [] } }),
      node({ nodeId: 'n2', parentNodeId: 'n0' }),
      node({ nodeId: 'n3', siteId: 'site-li', parentNodeId: 'n0', tag: 'li', label: 'One', labelMethod: 'text', intent: { expectedCurrent: null, maxLines: null, allow: [] } }),
      node({ nodeId: 'n4', siteId: 'site-li', parentNodeId: 'n0', tag: 'li', label: 'Two', labelMethod: 'text', intent: { expectedCurrent: null, maxLines: null, allow: [] } })
    ];
    const slots = discoverSlots(nodes);
    expect(slots.some((slot) => slot.kind === 'text' && slot.element.nodeId === 'n1')).toBe(true);
    expect(slots.some((slot) => slot.kind === 'text' && slot.element.nodeId === 'n2')).toBe(true);
    expect(slots.some((slot) => slot.kind === 'items')).toBe(true);
  });
});

describe('scope and monotonicity helpers', () => {
  test('scope walks ancestors toward the scroll container', () => {
    const nodes = [
      node({ nodeId: 'p', parentNodeId: null, source: null, label: '', labelMethod: 'none' }),
      node({ nodeId: 'a', parentNodeId: 'p' })
    ];
    const scope = scopeNodeIds('a', nodes);
    expect(scope.has('a')).toBe(true);
    expect(scope.has('p')).toBe(true);
  });

  test('detects non-monotonic coarse scans', () => {
    expect(hasFindingAtLength([{ length: 10, finding: false }, { length: 20, finding: true }, { length: 30, finding: false }])).toBe(true);
    expect(hasFindingAtLength([{ length: 10, finding: false }, { length: 20, finding: true }])).toBe(false);
    expect(hasFindingAtLength([{ length: 12, finding: false }, { length: 64, finding: true }, { length: 128, finding: false }])).toBe(true);
  });

  test('firstScopedFinding respects scope', () => {
    const finding: Finding = {
      findingId: 'f1', code: 'TEXT_CLIPPED', severity: 'error', nodeId: 'n9', source: null, message: 'm',
      evidence: { kind: 'text-clipped', clippedFragmentCount: 1 }, relatedNodeIds: [], limitations: [], acknowledged: false, suggestion: null
    };
    const nodes = [node({ nodeId: 'n9' })];
    expect(firstScopedFinding([finding], 'n9', nodes)?.code).toBe('TEXT_CLIPPED');
    expect(firstScopedFinding([finding], 'n1', nodes)).toBeNull();
  });
});

describe('parseCapacityArguments and formatting', () => {
  test('defaults to three widths', () => {
    const parsed = parseCapacityArguments(['capacity', 'http://127.0.0.1:4178/']);
    expect(parsed.widths).toEqual([390, 768, 1440]);
  });

  test('formatCapacityText mentions widths', () => {
    const sample = capacityResultSchema.parse({
      schemaVersion: '0.1', kind: 'capacity', url: 'http://x/', widths: [390, 768], height: 900,
      captureId: 'c1', captureScope: null, evidence: { settled: true, complete: true }, slots: [],
      results: [], summary: { slots: 0, known: 0, unknown: 0, nonMonotonic: 0 },
      limitations: [], timingsMs: { capture: 1, measure: 2, total: 3 }
    });
    expect(formatCapacityText(sample)).toContain('@390 / @768');
    expect(capacityExitCode(sample)).toBe(0);
  });
});
describe('slotEvidence (real apps over the node budget)', () => {
  const tree = (truncatedId: string | null) => [
    node({ nodeId: 'n0', parentNodeId: null, tag: 'main' }),
    node({ nodeId: 'n1', parentNodeId: 'n0', tag: 'nav' }),
    node({ nodeId: 'n2', parentNodeId: 'n1' }),
    node({ nodeId: 'n3', parentNodeId: 'n2', tag: 'span' }),
    node({ nodeId: 'n9', parentNodeId: 'n0', tag: 'section' })
  ].map((entry) => entry.nodeId === truncatedId ? { ...entry, truncated: true as const } : entry);
  const snap = (complete: boolean, settled: boolean, truncatedId: string | null) =>
    ({ readiness: { settled }, coverage: { complete }, nodes: tree(truncatedId) });

  test('a complete capture is complete for every slot', () => {
    expect(slotEvidence(snap(true, true, null), 'n2')).toEqual({ settled: true, complete: true });
  });
  test('an incomplete capture is still complete for a slot whose scope was fully captured', () => {
    expect(slotEvidence(snap(false, true, 'n9'), 'n2')).toEqual({ settled: true, complete: true });
  });
  test('a truncated ancestor or descendant in scope makes the slot incomplete', () => {
    expect(slotEvidence(snap(false, true, 'n1'), 'n2').complete).toBe(false);
    expect(slotEvidence(snap(false, true, 'n3'), 'n2').complete).toBe(false);
  });
  test('a slot missing from the capture is incomplete, and unsettled stays unsettled', () => {
    expect(slotEvidence(snap(false, true, null), 'n42').complete).toBe(false);
    expect(slotEvidence(snap(false, false, 'n9'), 'n2')).toEqual({ settled: false, complete: true });
  });
});
