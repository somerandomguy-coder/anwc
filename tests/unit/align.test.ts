import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { analyzeAlignment, arrangement, edgeMisses, exactCluster, formatAlignText, gapMisses, nearMissSentence, parseAlignArguments } from '../../packages/cli/src/align.js';
import { alignResultSchema, type AlignResult, type ExplainElement, type Measurement, type Snapshot } from '../../packages/protocol/src/index.js';
import { check } from '../property/config.js';

type Box = { x: number; y: number; width: number; height: number };

function node(nodeId: string, parentNodeId: string | null, box: Box, options: { tag?: string; textX?: number } = {}): Measurement {
  return {
    nodeId, siteId: null, source: null, parentNodeId, tag: options.tag ?? 'div', semanticKey: null, role: null, label: nodeId, labelMethod: 'text', textTruncated: false, box,
    render: { hasBox: true, cssHiddenReasons: [], effectiveOpacityZero: { status: 'known', value: false, method: 'm', limitations: [] } },
    viewport: { status: 'known', value: { intersection: box, boxFraction: 1 }, method: 'm', limitations: [] },
    clip: { status: 'known', value: { intersection: box, boxFraction: 1, ancestors: [] }, method: 'm', limitations: [] },
    overflow: null,
    text: options.textX === undefined
      ? { status: 'unknown', value: null, method: 'm', limitations: [] }
      : { status: 'known', value: { lineCount: 1, fragmentRects: [{ x: options.textX, y: box.y, width: 40, height: 16 }], clippedFragmentCount: 0 }, method: 'm', limitations: [] },
    pointer: { status: 'unknown', value: null, method: 'm', limitations: [] },
    interaction: { candidate: false, disabled: false, inert: false, pointerEvents: 'auto' },
    paintVisibility: { status: 'unknown', value: null, method: 'v0', limitations: [] },
    intent: { expectedCurrent: null, maxLines: null, allow: [] }
  };
}

function snapshot(nodes: Measurement[]): Snapshot {
  return { nodes } as unknown as Snapshot;
}

const container = node('n1', null, { x: 0, y: 0, width: 400, height: 400 });

describe('exactCluster and arrangement', () => {
  test('exactCluster takes the largest set within 0.5 px', () => {
    expect(exactCluster([{ id: 'a', value: 24 }, { id: 'b', value: 27 }, { id: 'c', value: 24.4 }, { id: 'd', value: 30 }]).map((entry) => entry.id)).toEqual(['a', 'c']);
  });

  test('arrangement: column, row, single, mixed', () => {
    const a = node('a', 'n1', { x: 0, y: 0, width: 100, height: 20 });
    expect(arrangement([a])).toBe('single');
    expect(arrangement([a, node('b', 'n1', { x: 0, y: 30, width: 100, height: 20 })])).toBe('column');
    expect(arrangement([a, node('b', 'n1', { x: 110, y: 0, width: 100, height: 20 })])).toBe('row');
    expect(arrangement([a, node('b', 'n1', { x: 50, y: 10, width: 100, height: 20 })])).toBe('mixed');
  });
});

describe('edgeMisses', () => {
  test('a majority group and one member off by more than 0.5 px and at most the tolerance', () => {
    const result = edgeMisses('n1', 'left', [{ id: 'a', value: 24 }, { id: 'b', value: 27 }, { id: 'c', value: 24 }], 4, true);
    expect(result.held).toBe(true);
    expect(result.misses).toEqual([expect.objectContaining({ subjectId: 'b', referenceIds: ['a', 'c'], expected: 24, measured: 27, offsetPx: 3 })]);
  });

  test('0.5 px or less is aligned; more than the tolerance is a different position', () => {
    expect(edgeMisses('n1', 'left', [{ id: 'a', value: 24 }, { id: 'b', value: 24.5 }, { id: 'c', value: 24 }], 4, true).misses).toEqual([]);
    expect(edgeMisses('n1', 'left', [{ id: 'a', value: 24 }, { id: 'b', value: 40 }, { id: 'c', value: 24 }], 4, true).misses).toEqual([]);
  });

  test('two members that disagree are a pair only when pairs are allowed', () => {
    expect(edgeMisses('n1', 'left', [{ id: 'a', value: 24 }, { id: 'b', value: 26 }], 4, true).misses).toEqual([expect.objectContaining({ subjectId: null, referenceIds: ['a', 'b'], offsetPx: 2 })]);
    expect(edgeMisses('n1', 'top', [{ id: 'a', value: 24 }, { id: 'b', value: 26 }], 4, false).misses).toEqual([]);
  });

  test('property: one offset member is reported exactly when 0.5 < |offset| <= tolerance, with that offset', () => {
    check(300, fc.property(fc.integer({ min: 2, max: 6 }), fc.double({ min: -10, max: 10, noNaN: true }), fc.integer({ min: 1, max: 8 }), (aligned, offset, tolerance) => {
      const members = [...Array.from({ length: aligned }, (_, index) => ({ id: `a${index}`, value: 100 })), { id: 'x', value: 100 + offset }];
      const { misses } = edgeMisses('n1', 'left', members, tolerance, true);
      const expected = Math.abs(offset) > 0.5 && Math.abs(offset) <= tolerance;
      expect(misses.length).toBe(expected ? 1 : 0);
      if (expected) expect(misses[0]!.offsetPx).toBeCloseTo(offset, 1);
    }));
  });
});

describe('gapMisses', () => {
  const li = (id: string, x: number) => node(id, 'n1', { x, y: 0, width: 50, height: 20 }, { tag: 'li' });

  test('16, 16, 12: the odd gap is reported against the others', () => {
    const result = gapMisses('n1', 'row', [li('a', 0), li('b', 66), li('c', 132), li('d', 194)], 4);
    expect(result.misses).toEqual([expect.objectContaining({ subjectId: 'd', measured: 12, expected: 16, offsetPx: -4, values: [16, 16, 12] })]);
  });

  test('unlike siblings and runs shorter than three are not judged', () => {
    const mixed = [li('a', 0), { ...li('b', 66), tag: 'p' }, li('c', 132), li('d', 194)];
    expect(gapMisses('n1', 'row', mixed, 4)).toEqual({ misses: [], held: false });
    expect(gapMisses('n1', 'row', [li('a', 0), li('b', 70)], 4)).toEqual({ misses: [], held: false });
  });
});

describe('analyzeAlignment', () => {
  test('finds a text start off by 3 px in an aligned column and counts what held', () => {
    const nodes = [
      container,
      node('t', 'n1', { x: 24, y: 0, width: 300, height: 20 }, { textX: 24 }),
      node('p', 'n1', { x: 24, y: 30, width: 300, height: 20 }, { textX: 27 }),
      node('c', 'n1', { x: 24, y: 60, width: 300, height: 20 }, { textX: 24 })
    ];
    const analysis = analyzeAlignment(snapshot(nodes), 4);
    expect(analysis.nearMisses).toEqual([expect.objectContaining({ kind: 'edge', axis: 'text-left', subjectId: 'p', offsetPx: 3 })]);
    expect(analysis.held.edgeGroups).toBe(2);
  });

  test('centring is checked only where the page asks for it', () => {
    const nodes = [container, node('h', 'n1', { x: 103, y: 10, width: 200, height: 30 })];
    expect(analyzeAlignment(snapshot(nodes), 4).nearMisses).toEqual([]);
    const analysis = analyzeAlignment(snapshot(nodes), 4, new Map([['h', { horizontal: 'margin-left and margin-right: auto', vertical: null }]]));
    expect(analysis.nearMisses).toEqual([expect.objectContaining({ kind: 'centre', axis: 'horizontal', subjectId: 'h', offsetPx: 3, values: [103, 97] })]);
  });

  test('a centred row of unequal heights is not a top-edge near-miss; an off-centre one still is', () => {
    // From a real app: an `items-center` row where the active "5m" button is 2 px taller.
    const row = (activeY: number) => [
      container,
      node('a', 'n1', { x: 0, y: activeY, width: 30, height: 22 }),
      node('b', 'n1', { x: 40, y: 135, width: 30, height: 20 }),
      node('c', 'n1', { x: 80, y: 135, width: 30, height: 20 }),
      node('d', 'n1', { x: 120, y: 135, width: 30, height: 20 })
    ];
    expect(analyzeAlignment(snapshot(row(134)), 4).nearMisses).toEqual([]); // centres all at 145
    expect(analyzeAlignment(snapshot(row(132)), 4).nearMisses).toEqual([expect.objectContaining({ kind: 'edge', axis: 'top', subjectId: 'a', offsetPx: -3 })]);
  });

  test('a centred column of unequal widths is not a left-edge near-miss', () => {
    const nodes = [
      container,
      node('a', 'n1', { x: 100, y: 0, width: 200, height: 20 }),
      node('b', 'n1', { x: 100, y: 30, width: 200, height: 20 }),
      node('c', 'n1', { x: 102, y: 60, width: 196, height: 20 })
    ];
    expect(analyzeAlignment(snapshot(nodes), 4).nearMisses).toEqual([]);
  });

  test('hidden children are ignored', () => {
    const hidden = { ...node('p', 'n1', { x: 27, y: 30, width: 300, height: 20 }), render: { hasBox: true, cssHiddenReasons: ['visibility:hidden'], effectiveOpacityZero: { status: 'known' as const, value: false, method: 'm', limitations: [] } } };
    const nodes = [container, node('a', 'n1', { x: 24, y: 0, width: 300, height: 20 }), hidden, node('c', 'n1', { x: 24, y: 60, width: 300, height: 20 })];
    expect(analyzeAlignment(snapshot(nodes), 4).nearMisses).toEqual([]);
  });
});

const el = (nodeId: string, selector: string, label = ''): ExplainElement => ({ nodeId, tag: selector.split('.')[0]!, selector, label, source: null });

test('sentences carry the numbers', () => {
  expect(nearMissSentence({ id: 'x', kind: 'edge', axis: 'text-left', container: el('n1', 'section.card'), subject: el('p', 'p.price', '$24 per seat'), reference: [el('t', 'h3'), el('c', 'p')], values: [24, 27, 24], expected: 24, measured: 27, offsetPx: 3 }))
    .toBe('p.price "$24 per seat": text start is 3 px right of the text start shared by h3, p (24 px) in section.card.');
  expect(nearMissSentence({ id: 'x', kind: 'centre', axis: 'horizontal', container: el('n1', 'div'), subject: el('h', 'h2.hero'), reference: [el('n1', 'div')], values: [103, 97], expected: 0, measured: 3, offsetPx: 3 }, 'margin-left and margin-right: auto'))
    .toBe('h2.hero is 3 px right of centre in div (left space 103 px, right 97 px); centred by margin-left and margin-right: auto.');
});

describe('parseAlignArguments', () => {
  test('defaults to a 4 px tolerance', () => {
    expect(parseAlignArguments(['align', 'http://x.test/'])).toMatchObject({ tolerance: 4, inspect: { viewport: { width: 1440, height: 900 } } });
  });
  test.each([
    [['align', 'http://x.test/', '--tolerance', '0'], 'INVALID_OPTION_VALUE'],
    [['align', 'http://x.test/', '--tolerance', '40'], 'INVALID_OPTION_VALUE'],
    [['align', 'http://x.test/', '--step', '4'], 'UNKNOWN_OPTION']
  ])('%j is a usage error (%s)', (argv, kind) => {
    expect(() => parseAlignArguments(argv)).toThrow(expect.objectContaining({ code: 'INVALID_USAGE', kind }));
  });
});

describe('Align 0.1 result', () => {
  const result: AlignResult = {
    schemaVersion: '0.1', kind: 'align', url: 'http://x.test/', viewport: { width: 390, height: 844 }, captureId: 'c', captureScope: null,
    evidence: { settled: true, complete: false }, tolerancePx: 4, nearMisses: [], held: { edgeGroups: 0, gapRuns: 0, centred: 0, containersCompared: 0 },
    summary: { nearMisses: 0, acknowledged: 0 }, limitations: []
  };
  test('summary must match and incomplete evidence is flagged in text', () => {
    expect(alignResultSchema.safeParse(result).success).toBe(true);
    expect(alignResultSchema.safeParse({ ...result, summary: { nearMisses: 1, acknowledged: 0 } }).success).toBe(false);
    expect(formatAlignText(result)).toContain('EVIDENCE INCOMPLETE');
    expect(formatAlignText(result)).toContain('0 edge groups, 0 even gap runs, 0 centred children, in 0 containers compared');
  });
});
