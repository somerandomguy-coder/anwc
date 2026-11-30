import { describe, expect, test } from 'vitest';
import { declarationRequests, explainSentence, formatExplainText, parseExplainArguments, utilityClassLocation, whatIfPlans } from '../../packages/cli/src/explain.js';
import { explainResultSchema, explanationSchema, type ExplainElement, type ExplainResult } from '../../packages/protocol/src/index.js';

const el = (nodeId: string, selector: string, tag = selector.split(/[.#[]/)[0]!): ExplainElement => ({ nodeId, tag, selector, label: '', source: null });
const button = el('n10', 'button');
const card = el('n8', 'section.summary-card');
const banner = el('n12', 'aside.promo-banner');
const html = el('n1', 'html');

function runtimeModel(overrides: { trapped?: boolean; targetLayer?: 'in-flow' | 'positive-z' | 'z-auto-or-zero'; blockerZ?: number } = {}) {
  const trapped = overrides.trapped ?? true;
  const blockerZ = overrides.blockerZ ?? 2;
  return {
    sharedContext: { element: html, reasons: [{ text: 'root element', properties: [] }] },
    target: {
      representative: trapped ? card : button, layer: overrides.targetLayer ?? 'positive-z', zIndex: 1, trapped,
      contexts: trapped ? [{ element: card, reasons: [{ text: 'position: relative with z-index: 1', properties: ['position', 'z-index'] }] }] : []
    },
    blocker: {
      representative: banner, layer: blockerZ > 0 ? 'positive-z' as const : 'z-auto-or-zero' as const, zIndex: blockerZ, trapped: false,
      contexts: [{ element: banner, reasons: [{ text: `position: absolute with z-index: ${blockerZ}`, properties: ['position', 'z-index'] }, { text: 'opacity: 0.9', properties: ['opacity'] }] }]
    },
    decidedBy: 'z-index' as const, predictedTop: 'blocker' as const, certainty: 'known' as const
  };
}

describe('parseExplainArguments', () => {
  test('defaults: what-ifs on, all pointer findings, text format', () => {
    const options = parseExplainArguments(['explain', 'http://127.0.0.1:4178/']);
    expect(options).toMatchObject({ whatIfs: true, finding: undefined, inspect: { format: 'text', url: 'http://127.0.0.1:4178/' } });
  });

  test('reads every option', () => {
    const options = parseExplainArguments(['explain', 'http://x.test/', '--viewport', '390x844', '--finding', 'f_n2_pointer_blocked_at_samples', '--no-what-ifs', '--format', 'json', '--output', 'e.json', '--timeout-ms', '5000', '--ready-selector', '#app', '--runtime-only']);
    expect(options).toMatchObject({ whatIfs: false, finding: 'f_n2_pointer_blocked_at_samples', inspect: { viewport: { width: 390, height: 844 }, format: 'json', output: 'e.json', timeoutMs: 5000, readySelector: '#app', runtimeOnly: true } });
  });

  test.each([
    [['explain'], 'USAGE'],
    [['explain', 'http://x.test/', '--bogus', '1'], 'UNKNOWN_OPTION'],
    [['explain', 'http://x.test/', '--viewport'], 'MISSING_OPTION_VALUE'],
    [['explain', 'http://x.test/', '--viewport', 'wide'], 'INVALID_OPTION_VALUE'],
    [['explain', 'ftp://x.test/'], 'INVALID_URL']
  ])('%j is a usage error (%s)', (argv, kind) => {
    expect(() => parseExplainArguments(argv)).toThrow(expect.objectContaining({ code: 'INVALID_USAGE', kind }));
  });
});

describe('explainSentence', () => {
  test('z-index with a trapped target says the target z-index cannot help', () => {
    const sentence = explainSentence({ ...runtimeModel(), sharedContext: { element: html, reasons: ['root element'] }, target: { ...runtimeModel().target, contexts: [] }, blocker: { ...runtimeModel().blocker, contexts: [] } });
    expect(sentence).toBe('Inside html, aside.promo-banner (z-index 2) paints above section.summary-card (z-index 1). The target\'s own z-index cannot lift it past aside.promo-banner: it paints as part of section.summary-card.');
  });

  test('top layer, paint layer and tree order each have their own sentence', () => {
    const base = runtimeModel({ trapped: false });
    const plain = { ...base, sharedContext: { element: html, reasons: ['root element'] }, target: { ...base.target, contexts: [] }, blocker: { ...base.blocker, contexts: [] } };
    expect(explainSentence({ ...plain, decidedBy: 'top-layer' })).toContain('is in the top layer');
    expect(explainSentence({ ...plain, decidedBy: 'paint-layer', target: { ...plain.target, layer: 'in-flow' } })).toBe('Inside html, aside.promo-banner paints in the positive z-index layer, above button in the in-flow content layer.');
    expect(explainSentence({ ...plain, decidedBy: 'tree-order', blocker: { ...plain.blocker, layer: 'in-flow', zIndex: 0 } })).toContain('so the one later in the document (aside.promo-banner) paints on top');
  });
});

describe('whatIfPlans', () => {
  test('a trapped target gets a context what-if; a blocker with z-index gets a lowering what-if', () => {
    const plans = whatIfPlans(runtimeModel(), button);
    expect(plans.map((plan) => plan.id)).toEqual(['target-z-index', 'target-positioned-z-index', 'target-context-z-index', 'blocker-z-index-auto']);
    expect(plans[0]!.changes).toEqual([{ nodeId: 'n10', declarations: { 'z-index': '3' } }]);
    expect(plans[2]!.changes).toEqual([{ nodeId: 'n8', declarations: { 'z-index': '3' } }]);
  });

  test('an untrapped target and a z-index 0 blocker get only the two target what-ifs', () => {
    expect(whatIfPlans(runtimeModel({ trapped: false, blockerZ: 0 }), button).map((plan) => plan.id)).toEqual(['target-z-index', 'target-positioned-z-index']);
  });

  test('an in-flow trapping context is also positioned by its what-if', () => {
    const plans = whatIfPlans(runtimeModel({ targetLayer: 'in-flow' }), button);
    expect(plans.find((plan) => plan.id === 'target-context-z-index')!.changes[0]!.declarations).toEqual({ 'z-index': '3', position: 'relative' });
  });

  test('never proposes pointer-events', () => {
    for (const plan of whatIfPlans(runtimeModel(), button)) for (const change of plan.changes) expect(Object.keys(change.declarations)).not.toContain('pointer-events');
  });
});

test('declarationRequests names each representative, its context reasons and the target, once each', () => {
  expect(declarationRequests(runtimeModel(), 'n10')).toEqual([
    { nodeId: 'n12', property: 'position' }, { nodeId: 'n12', property: 'z-index' }, { nodeId: 'n12', property: 'opacity' },
    { nodeId: 'n8', property: 'position' }, { nodeId: 'n8', property: 'z-index' },
    { nodeId: 'n10', property: 'position' }, { nodeId: 'n10', property: 'z-index' }
  ]);
});

describe('Explain 0.1 schema', () => {
  const explanation = {
    findingId: 'f_n10_pointer_blocked_at_samples', findingRef: null, code: 'POINTER_BLOCKED_AT_SAMPLES', target: button, blocker: banner,
    samples: { tested: 25, blocked: 25, byBlocker: 25 }, status: 'unexplained' as const, reason: 'The model does not cover this case.',
    model: null, declarations: [], whatIfs: [], limitations: []
  };

  test('an explained finding needs a model that agrees with the hit test', () => {
    expect(explanationSchema.safeParse({ ...explanation, status: 'explained', reason: null }).success).toBe(false);
  });

  test('an unexplained finding needs a reason', () => {
    expect(explanationSchema.safeParse({ ...explanation, reason: null }).success).toBe(false);
    expect(explanationSchema.safeParse(explanation).success).toBe(true);
  });

  const result: ExplainResult = {
    schemaVersion: '0.1', kind: 'explain', url: 'http://x.test/', viewport: { width: 390, height: 844 }, captureId: 'c', captureScope: 'c_00000000',
    evidence: { settled: false, complete: true }, summary: { pointerFindings: 1, explained: 0, unexplained: 1, unsupported: 0 },
    explanations: [explanation], limitations: [], timingsMs: { capture: 1, explain: 1, total: 2 }
  };

  test('summary counts must match the explanations', () => {
    expect(explainResultSchema.safeParse(result).success).toBe(true);
    expect(explainResultSchema.safeParse({ ...result, summary: { ...result.summary, explained: 1, unexplained: 0 } }).success).toBe(false);
  });

  test('text output flags incomplete evidence and unexplained findings, never as clean', () => {
    const text = formatExplainText(result);
    expect(text).toContain('EVIDENCE INCOMPLETE');
    expect(text).toContain('UNEXPLAINED: The model does not cover this case.');
    expect(text).not.toContain('why (agrees');
  });
});

describe('utilityClassLocation', () => {
  const source = { file: 'src/Chart.tsx', line: 291, column: 7 };

  test('a single-class rule the element carries points at the element line, estimated', () => {
    expect(utilityClassLocation('.relative', ['relative', 'flex-1'], source)).toMatchObject({ file: 'src/Chart.tsx', line: 291, column: 7, status: 'estimated' });
    expect(utilityClassLocation(String.raw`.z-\[3\]`, ['z-[3]'], source)?.method).toContain('"z-[3]"');
    expect(utilityClassLocation(String.raw`.md\:flex`, ['md:flex'], source)).not.toBeNull();
    expect(utilityClassLocation(String.raw`.\31 0`, ['10'], source)).not.toBeNull();
  });

  test('anything else gets no location rather than a guess', () => {
    expect(utilityClassLocation('.relative', ['flex-1'], source)).toBeNull(); // the element lacks the class
    expect(utilityClassLocation('.card .relative', ['relative'], source)).toBeNull(); // not one class
    expect(utilityClassLocation(String.raw`.hover\:z-10:hover`, ['hover:z-10'], source)).toBeNull(); // pseudo-class
    expect(utilityClassLocation('div.relative', ['relative'], source)).toBeNull();
    expect(utilityClassLocation('.relative', ['relative'], null)).toBeNull(); // uninstrumented element
    expect(utilityClassLocation(null, ['relative'], source)).toBeNull();
  });
});
