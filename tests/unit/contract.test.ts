import { describe, expect, test } from 'vitest';
import { checkLayoutContract, contractExitCode, elementRef, formatContractCheckText, formatContractLearnText, inferLayoutRelations, matchContractElement, parseContractCheckArguments, parseContractLearnArguments, type ContractFrame } from '../../packages/cli/src/contract.js';
import { contractLearnResultSchema, type Measurement } from '../../packages/protocol/src/index.js';
import { formatContractLine, parseLayoutContractText, serializeLayoutContract } from '../../packages/protocol/src/contract-text.js';

function node(partial: Partial<Measurement> & { nodeId: string }): Measurement {
  return {
    siteId: 's_tier',
    source: { siteId: 's_tier', file: 'examples/tools-lab/src/main.tsx', line: 26, column: 28, tag: 'article' },
    parentNodeId: null,
    tag: 'article',
    semanticKey: null,
    role: null,
    label: 'Team',
    labelMethod: 'text',
    textTruncated: false,
    box: { x: 0, y: 0, width: 200, height: 120 },
    render: { hasBox: true, cssHiddenReasons: [], effectiveOpacityZero: { status: 'known', value: false, method: 'test', limitations: [] } },
    viewport: { status: 'known', value: { intersection: { x: 0, y: 0, width: 200, height: 120 }, boxFraction: 1 }, method: 'test', limitations: [] },
    clip: { status: 'known', value: { intersection: { x: 0, y: 0, width: 200, height: 120 }, boxFraction: 1, ancestors: [] }, method: 'test', limitations: [] },
    overflow: null,
    text: { status: 'known', value: { lineCount: 1, fragmentRects: [], clippedFragmentCount: 0 }, method: 'test', limitations: [] },
    pointer: { status: 'known', value: { samples: [], tested: 1, blocked: 0, noTarget: 0, blockedSampleFraction: 0 }, method: 'test', limitations: [] },
    truncated: false,
    ...partial
  };
}

describe('contract text round trip', () => {
  test('serializes and parses a line with inside and width range', () => {
    const meta = {
      schemaVersion: '0.1' as const,
      kind: 'layout-contract' as const,
      learnedFrom: 'http://127.0.0.1:4178/?case=band-clip&variant=healthy',
      learnedAt: '2026-12-11T00:00:00.000Z',
      range: { from: 320, to: 1440 },
      step: 16,
      height: 900,
      states: ['default']
    };
    const line = {
      kind: 'inside' as const,
      subjects: [elementRef(node({ nodeId: 'n1', tag: 'button', semanticKey: 'team-annual', source: { siteId: 's_btn', file: 'examples/tools-lab/src/main.tsx', line: 27, column: 7, tag: 'button' }, parentNodeId: 'n0' }))],
      parent: elementRef(node({ nodeId: 'n0' })),
      range: { from: 320, to: 1440 },
      state: 'default'
    };
    const text = serializeLayoutContract({ ...meta, lines: [line] });
    const parsed = parseLayoutContractText(text, meta);
    expect(parsed.lines[0]!.kind).toBe('inside');
    expect(formatContractLine(parsed.lines[0]!)).toContain('inside');
  });
});

describe('infer and check', () => {
  test('flags inside violation across widths', () => {
    const parent = node({ nodeId: 'n0', box: { x: 0, y: 0, width: 200, height: 120 } });
    const childOk = node({ nodeId: 'n1', tag: 'button', semanticKey: 'team-annual', parentNodeId: 'n0', box: { x: 10, y: 10, width: 80, height: 40 } });
    const childBad = node({ ...childOk, box: { x: 10, y: 10, width: 220, height: 40 } });
    const frames: ContractFrame[] = [
      { state: 'default', width: 640, settled: true, complete: true, nodes: [parent, childOk] },
      { state: 'default', width: 800, settled: true, complete: true, nodes: [parent, childBad] }
    ];
    const contract = {
      schemaVersion: '0.1' as const, kind: 'layout-contract' as const, learnedFrom: 'url', learnedAt: 't', range: { from: 640, to: 800 }, step: 16, height: 900, states: ['default'],
      lines: [{ kind: 'inside' as const, subjects: [elementRef(childOk)], parent: elementRef(parent), range: { from: 640, to: 800 }, state: 'default' }]
    };
    const { broken } = checkLayoutContract(contract, frames);
    expect(broken[0]?.ranges.some((range) => range.from <= 800)).toBe(true);
  });
});

describe('real apps over the node budget (V5 solar run)', () => {
  const contractFor = (lines: unknown[]) => ({
    schemaVersion: '0.1' as const, kind: 'layout-contract' as const, learnedFrom: 'url', learnedAt: 't', range: { from: 640, to: 960 }, step: 16, height: 900, states: ['default'],
    lines: lines as never
  });
  const parent = node({ nodeId: 'n0', siteId: 's_main', source: { siteId: 's_main', file: 'App.tsx', line: 22, column: 5, tag: 'div' }, tag: 'div' });
  const child = node({ nodeId: 'n1', siteId: 's_head', parentNodeId: 'n0', tag: 'header', source: { siteId: 's_head', file: 'TopNav.tsx', line: 56, column: 5, tag: 'header' }, box: { x: 0, y: 0, width: 200, height: 60 } });
  const insideLine = { kind: 'inside', subjects: [elementRef(child)], parent: elementRef(parent), range: { from: 640, to: 960 }, state: 'default' };

  test('an incomplete frame that captured the relation whole is checked, not counted as broken', () => {
    const frames: ContractFrame[] = [640, 800, 960].map((width) => ({ state: 'default', width, settled: true, complete: false, nodes: [parent, child] }));
    expect(checkLayoutContract(contractFor([insideLine]), frames).broken).toEqual([]);
  });

  test('an incomplete frame that truncated the relation is unknown, never broken', () => {
    const frames: ContractFrame[] = [640, 800, 960].map((width) => ({ state: 'default', width, settled: true, complete: false, nodes: [{ ...parent, truncated: true as const }, child] }));
    expect(checkLayoutContract(contractFor([insideLine]), frames).broken).toEqual([]);
  });

  test('learning keeps every unkeyed inside relation, and learns from incomplete frames', () => {
    const other = node({ nodeId: 'n2', siteId: 's_foot', parentNodeId: 'n0', tag: 'footer', source: { siteId: 's_foot', file: 'Footer.tsx', line: 3, column: 5, tag: 'footer' }, box: { x: 0, y: 60, width: 200, height: 40 } });
    const frames: ContractFrame[] = [640, 960].map((width) => ({ state: 'default', width, settled: true, complete: false, nodes: [parent, child, other] }));
    const inside = inferLayoutRelations(frames, [], { from: 640, to: 960 }).filter((line) => line.kind === 'inside');
    expect(inside.map((line) => line.subjects[0]!.source.siteId).sort()).toEqual(['s_foot', 's_head']);
  });

  test('stays-in-viewport is learned only when it holds at every width', () => {
    const button = (width: number, fraction: number) => node({
      nodeId: 'b1', tag: 'button', semanticKey: 'save', siteId: 's_btn', source: { siteId: 's_btn', file: 'App.tsx', line: 9, column: 7, tag: 'button' },
      viewport: { status: 'known', value: { intersection: { x: 0, y: 0, width: 80, height: 40 }, boxFraction: fraction }, method: 'test', limitations: [] },
      box: { x: width - 100, y: 0, width: 80, height: 40 }
    });
    const frames: ContractFrame[] = [
      { state: 'default', width: 640, settled: true, complete: true, nodes: [button(640, 1)] },
      { state: 'default', width: 960, settled: true, complete: true, nodes: [button(960, 0.5)] }
    ];
    expect(inferLayoutRelations(frames, [], { from: 640, to: 960 }).some((line) => line.kind === 'stays-in-viewport')).toBe(false);
  });
});

describe('CLI parsing and exit code', () => {
  test('learn requires --output', () => {
    expect(() => parseContractLearnArguments(['contract', 'learn', 'http://127.0.0.1:4178/'])).toThrow(/output/i);
    const parsed = parseContractLearnArguments(['contract', 'learn', 'http://127.0.0.1:4178/', '--output', 'layout.contract', '--from', '640', '--to', '800']);
    expect(parsed.output).toBe('layout.contract');
  });

  test('check needs contract path', () => {
    expect(() => parseContractCheckArguments(['contract', 'check', 'http://127.0.0.1:4178/'])).toThrow(/layout.contract/);
    parseContractCheckArguments(['contract', 'check', 'http://127.0.0.1:4178/', 'layout.contract']);
  });

  test('exit 3 when evidence incomplete', () => {
    const result = contractLearnResultSchema.parse({
      schemaVersion: '0.1', kind: 'contract-learn', url: 'http://127.0.0.1:4178/', contract: {
        schemaVersion: '0.1', kind: 'layout-contract', learnedFrom: 'u', learnedAt: 't', range: { from: 320, to: 1440 }, step: 16, height: 900, states: ['default'], lines: []
      },
      summary: { relations: 0, states: 1, measuredWidths: 3, evidenceComplete: false },
      limitations: [], timingsMs: { total: 1, perCaptureMean: 1 }
    });
    expect(formatContractLearnText(result)).toContain('EVIDENCE INCOMPLETE');
    expect(contractExitCode(result)).toBe(3);
    result.summary.evidenceComplete = true;
    expect(contractExitCode(result)).toBe(0);
    expect(formatContractCheckText({ ...result, kind: 'contract-check', contractFile: 'layout.contract', broken: [], unmatched: [], summary: { relations: 0, broken: 0, unmatched: 0, evidenceComplete: true } })).toContain('0 broken');
  });
});

describe('noise rate measurement plan', () => {
  test('documents harmless-edit protocol (not tuned away)', () => {
    // Measure on a real app copy under artifacts/real-apps/: learn on healthy shop, edit only hero
    // heading text, check again, record broken.length / relations as the headline noise rate in HISTORY.
    expect(matchContractElement(elementRef(node({ nodeId: 'n1', semanticKey: 'hero' })), [node({ nodeId: 'n1', semanticKey: 'hero' })])).toHaveLength(1);
  });
});