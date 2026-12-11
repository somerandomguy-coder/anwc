import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { buildSweepFindings, formatSweepText, gridWidths, magnitude, mediaChanges, parseSweepArguments, sweepExitCode, sweepWidths, type WidthObservation } from '../../packages/cli/src/sweep.js';
import { sweepResultSchema, type Finding, type SweepResult } from '../../packages/protocol/src/index.js';
import { check, params } from '../property/config.js';

function finding(code: string, nodeId: string, severity: Finding['severity'] = 'error'): Finding {
  return {
    findingId: `f_${nodeId}_${code.toLowerCase()}`, code, severity, nodeId, source: null, message: `${code} on ${nodeId}`,
    evidence: { kind: 'clipped-by-ancestor', boxFraction: 0.75, ancestorNodeIds: [] }, relatedNodeIds: [], limitations: [], acknowledged: false, suggestion: null
  };
}

/** A synthetic page: each finding key is present on the given inclusive width intervals. */
function fakePage(intervals: Record<string, Array<[number, number]>>, options: { unusable?: Set<number>; media?: Record<string, (width: number) => boolean>; incomplete?: { inspected: (width: number) => string[] } } = {}) {
  const measured: number[] = [];
  const measure = async (width: number): Promise<WidthObservation> => {
    measured.push(width);
    const findings = new Map<string, { finding: Finding; node: undefined }>();
    for (const [key, spans] of Object.entries(intervals)) {
      if (spans.some(([low, high]) => width >= low && width <= high)) findings.set(key, { finding: finding(key.split('|')[0]!, key.split(':')[1]!), node: undefined });
    }
    const media = new Map(Object.entries(options.media ?? {}).map(([query, matches]) => [query, matches(width)]));
    if (options.incomplete) return { width, settled: !options.unusable?.has(width), complete: false, findings, media, inspected: new Set(options.incomplete.inspected(width)) };
    return { width, settled: !options.unusable?.has(width), complete: true, findings, media };
  };
  return { measure, measured };
}

describe('gridWidths', () => {
  test('starts at from, steps, and always ends at to', () => {
    expect(gridWidths(320, 400, 32)).toEqual([320, 352, 384, 400]);
    expect(gridWidths(320, 320, 16)).toEqual([320]);
    expect(gridWidths(1, 5, 1)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe('sweepWidths and buildSweepFindings', () => {
  test('property: any interval that contains a grid width is found exactly, to the pixel', async () => {
    const from = 320;
    const to = 1200;
    const step = 16;
    await fc.assert(fc.asyncProperty(
      fc.integer({ min: from, max: to }), fc.integer({ min: step, max: 500 }),
      async (start, length) => {
        const end = Math.min(to, start + length - 1);
        const page = fakePage({ 'CLIPPED_BY_ANCESTOR|node:n1': [[start, end]] });
        const observed = await sweepWidths(from, to, step, page.measure);
        const [result] = buildSweepFindings(observed, []);
        expect(result!.ranges).toHaveLength(1);
        const range = result!.ranges[0]!;
        expect([range.from, range.to]).toEqual([start, end]);
        expect(range.start.exact).toBe(start > from);
        expect(range.end.exact).toBe(end < to);
        // Bisection cost: the grid plus at most ~log2(step)+1 captures per edge.
        expect(page.measured.length).toBeLessThanOrEqual(gridWidths(from, to, step).length + 2 * 6);
      }
    ), params(200));
  });

  test('two disjoint ranges of one finding and several findings are kept apart', async () => {
    const page = fakePage({ 'TEXT_CLIPPED|node:n2': [[400, 450], [700, 760]], 'CLIPPED_BY_ANCESTOR|node:n1': [[641, 797]] });
    const findings = buildSweepFindings(await sweepWidths(320, 1000, 16, page.measure), []);
    expect(findings.map((entry) => [entry.key, entry.ranges.map((range) => [range.from, range.to])])).toEqual([
      ['TEXT_CLIPPED|node:n2', [[400, 450], [700, 760]]],
      ['CLIPPED_BY_ANCESTOR|node:n1', [[641, 797]]]
    ]);
  });

  test('a defect that lives only between two grid widths is missed (documented limitation)', async () => {
    const page = fakePage({ 'TEXT_CLIPPED|node:n2': [[401, 410]] });
    expect(buildSweepFindings(await sweepWidths(400, 432, 16, page.measure), [])).toEqual([]);
  });

  test('an unsettled neighbour leaves the edge inexact and never counts as clean', async () => {
    const page = fakePage({ 'TEXT_CLIPPED|node:n2': [[500, 600]] }, { unusable: new Set([496]) });
    const [result] = buildSweepFindings(await sweepWidths(320, 800, 16, page.measure), []);
    expect(result!.ranges[0]!.start).toMatchObject({ width: 512, outside: 496, exact: false, breakpoint: null });
    expect(result!.ranges[0]!.end).toMatchObject({ width: 600, outside: 601, exact: true });
  });

  test('an incomplete capture still proves its findings, and a measured node proves absence', async () => {
    // A large page: every capture hits the node budget, but n2 is always among the measured nodes.
    const page = fakePage({ 'TEXT_CLIPPED|node:n2': [[500, 600]] }, { incomplete: { inspected: () => ['n1', 'n2'] } });
    const [result] = buildSweepFindings(await sweepWidths(320, 800, 16, page.measure), []);
    expect(result!.ranges).toHaveLength(1);
    expect(result!.ranges[0]).toMatchObject({ from: 500, to: 600, start: { outside: 499, exact: true }, end: { outside: 601, exact: true } });
  });

  test('an incomplete capture that did not measure the node never counts as clean', async () => {
    // n2 fell outside the node budget at every width below 512, so its absence there is unknown.
    const page = fakePage({ 'TEXT_CLIPPED|node:n2': [[500, 600]] }, { incomplete: { inspected: (width) => width < 512 ? ['n1'] : ['n1', 'n2'] } });
    const [result] = buildSweepFindings(await sweepWidths(320, 800, 16, page.measure), []);
    expect(result!.ranges[0]!.start).toMatchObject({ width: 512, outside: 496, exact: false });
    expect(result!.ranges[0]!.end).toMatchObject({ width: 600, outside: 601, exact: true });
  });

  test('a media condition that changes at an exact edge is attributed to it', async () => {
    const page = fakePage({ 'CLIPPED_BY_ANCESTOR|node:n1': [[641, 797]] }, { media: { '(max-width: 640px)': (width) => width <= 640 } });
    const observed = await sweepWidths(320, 1000, 16, page.measure);
    const probed: number[] = [];
    const probe = async (width: number) => { probed.push(width); return new Map([['(max-width: 640px)', width <= 640]]); };
    expect((await mediaChanges(observed, probe)).get('(max-width: 640px)')).toEqual([641]);
    expect(probed).toEqual([]); // the finding edge already measured 640 and 641
    const breakpoint = { query: '(max-width: 640px)', changesAt: 641, location: null };
    const [result] = buildSweepFindings(observed, [breakpoint]);
    expect(result!.ranges[0]!.start.breakpoint).toEqual(breakpoint);
    expect(result!.ranges[0]!.end.breakpoint).toBeNull();
  });
});

test('media changes between two grid widths are narrowed without captures', async () => {
  const page = fakePage({}, { media: { '(min-width: 50em)': (width) => width >= 800 } });
  const observed = await sweepWidths(320, 1000, 16, page.measure);
  const probe = async (width: number) => new Map([['(min-width: 50em)', width >= 800]]);
  expect((await mediaChanges(observed, probe)).get('(min-width: 50em)')).toEqual([800]);
  expect(page.measured).toEqual(gridWidths(320, 1000, 16));
});

describe('magnitude', () => {
  test('gives each rule its own measure', () => {
    expect(magnitude(finding('CLIPPED_BY_ANCESTOR', 'n1'), undefined)).toEqual({ measure: 'percent of the box clipped', value: 25 });
    expect(magnitude({ ...finding('HORIZONTAL_OVERFLOW', 'n1'), evidence: { kind: 'horizontal-overflow', clientWidth: 200, scrollWidth: 246 } }, undefined)).toEqual({ measure: 'px of horizontal overflow', value: 46 });
    expect(magnitude({ ...finding('POINTER_PARTIALLY_BLOCKED', 'n1'), evidence: { kind: 'pointer-blocked', tested: 25, blocked: 5, blockerNodeIds: [] } }, undefined)).toEqual({ measure: 'of 25 tap samples blocked', value: 5 });
  });
});

describe('parseSweepArguments', () => {
  test('defaults to 320-1920 px every 16 px at height 900', () => {
    expect(parseSweepArguments(['sweep', 'http://x.test/'])).toMatchObject({ axis: 'width', from: 320, to: 1920, step: 16, height: 900, inspect: { viewport: { width: 320, height: 900 } } });
  });

  test('scroll axis defaults and text-scale percent range', () => {
    expect(parseSweepArguments(['sweep', 'http://x.test/', '--axis', 'scroll'])).toMatchObject({ axis: 'scroll', from: 0, to: 'auto', step: 32, viewportWidth: 390 });
    expect(parseSweepArguments(['sweep', 'http://x.test/', '--axis', 'text-scale', '--width', '400'])).toMatchObject({ axis: 'text-scale', from: 100, to: 300, step: 8, viewportWidth: 400 });
  });

  test.each([
    [['sweep', 'http://x.test/', '--from', '900', '--to', '400'], 'INVALID_OPTION_VALUE'],
    [['sweep', 'http://x.test/', '--step', '0'], 'INVALID_OPTION_VALUE'],
    [['sweep', 'http://x.test/', '--from', '1', '--to', '5000', '--step', '1'], 'INVALID_OPTION_VALUE'],
    [['sweep', 'http://x.test/', '--viewport', '390x844'], 'UNKNOWN_OPTION'],
    [['sweep'], 'USAGE']
  ])('%j is a usage error (%s)', (argv, kind) => {
    expect(() => parseSweepArguments(argv)).toThrow(expect.objectContaining({ code: 'INVALID_USAGE', kind }));
  });
});

describe('Sweep 0.1 result', () => {
  const base: SweepResult = {
    schemaVersion: '0.2', kind: 'sweep', axis: 'width', url: 'http://x.test/', height: 900, range: { from: 320, to: 400 }, step: 16,
    measuredWidths: [320, 336], unsettledWidths: [336], incompleteWidths: [], findings: [], breakpoints: [],
    summary: { captures: 2, findings: 0, evidenceComplete: false }, limitations: [], timingsMs: { total: 1, perCaptureMean: 1 }
  };

  test('evidenceComplete must reflect unsettled widths', () => {
    expect(sweepResultSchema.safeParse(base).success).toBe(true);
    expect(sweepResultSchema.safeParse({ ...base, summary: { ...base.summary, evidenceComplete: true } }).success).toBe(false);
  });

  test('incomplete evidence exits 3 and is never printed as clean', () => {
    expect(sweepExitCode(base, 'none')).toBe(3);
    const text = formatSweepText(base);
    expect(text).toContain('EVIDENCE INCOMPLETE');
  });

  test('property: exit code 1 only when --fail-on is met by a finding with complete evidence', () => {
    check(100, fc.property(fc.constantFrom('error', 'warning', 'none' as const), fc.constantFrom('error', 'warning', 'info' as const), (failOn, severity) => {
      const result = { ...base, unsettledWidths: [], summary: { captures: 2, findings: 1, evidenceComplete: true }, findings: [{ severity } as SweepResult['findings'][number]] };
      const expected = (failOn === 'error' && severity === 'error') || (failOn === 'warning' && severity !== 'info') ? 1 : 0;
      expect(sweepExitCode(result, failOn)).toBe(expected);
    }));
  });
});
