import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { inspect } from '../../packages/cli/src/index.js';
import { formatSweepText, parseSweepArguments, sweepExitCode, sweepUrl } from '../../packages/cli/src/sweep.js';
import { inspectOptionsSchema, sweepResultSchema } from '../../packages/protocol/src/index.js';
import { labOrigin } from './ports.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const url = `${labOrigin()}/?case=band-clip`;

/** Independent of the sweep: a fresh browser context and navigation at exactly this width. */
async function freshCodes(width: number, key: string): Promise<Set<string>> {
  return freshCodesAtViewport(width, key);
}

async function freshCodesAtViewport(width: number, key: string, pageUrl = url, height = 900): Promise<Set<string>> {
  const snapshot = await inspect(inspectOptionsSchema.parse({ url: pageUrl, viewport: { width, height } }));
  const node = snapshot.nodes.find((candidate) => candidate.semanticKey === key)!;
  return new Set(snapshot.findings.filter((finding) => finding.nodeId === node.nodeId).map((finding) => finding.code));
}

test.describe('anwc sweep', () => {
  test.describe.configure({ mode: 'serial' });

  test('planted band defect: exact range, the media query that starts it, confirmed by fresh loads at each edge', async () => {
    test.setTimeout(120_000);
    const result = sweepResultSchema.parse(await sweepUrl(parseSweepArguments(['sweep', url, '--from', '480', '--to', '1100'])));
    expect(result.summary.evidenceComplete).toBe(true);
    expect(sweepExitCode(result, 'error')).toBe(1);
    const clipped = result.findings.find((finding) => finding.code === 'CLIPPED_BY_ANCESTOR' && finding.target.selector.includes('team-annual'))!;
    expect(clipped.severity).toBe('error');
    expect(clipped.target.source?.file).toBe('examples/tools-lab/src/main.tsx');
    expect(clipped.ranges).toHaveLength(1);
    const [range] = clipped.ranges;
    expect(range!.from).toBe(641);
    expect(range!.start).toMatchObject({ exact: true, outside: 640 });
    const cssLines = readFileSync(`${root}examples/tools-lab/src/styles.css`, 'utf8').split(/\r?\n/);
    expect(range!.start.breakpoint).toMatchObject({
      query: '(max-width: 640px)', changesAt: 641,
      location: { file: expect.stringContaining('examples/tools-lab/src/styles.css'), line: cssLines.findIndex((line) => line.startsWith('@media (max-width: 640px)')) + 1, column: 1, status: 'known', method: 'media rule text found in the file' }
    });
    expect(range!.end.exact).toBe(true);
    expect(range!.end.breakpoint).toBeNull();
    expect(range!.to).toBeGreaterThan(700);

    // Oracle: a fresh load on each side of each edge.
    expect(await freshCodes(range!.from - 1, 'team-annual')).not.toContain('CLIPPED_BY_ANCESTOR');
    expect(await freshCodes(range!.from, 'team-annual')).toContain('CLIPPED_BY_ANCESTOR');
    expect(await freshCodes(range!.to, 'team-annual')).toContain('CLIPPED_BY_ANCESTOR');
    expect(await freshCodes(range!.to + 1, 'team-annual')).not.toContain('CLIPPED_BY_ANCESTOR');

    // Measured widths include both sides of every edge, so the presence claim is measurement, not inference, at the edges.
    for (const width of [range!.from - 1, range!.from, range!.to, range!.to + 1]) expect(result.measuredWidths).toContain(width);
    const text = formatSweepText(result);
    expect(text).toContain(`CLIPPED_BY_ANCESTOR (error)  641-${range!.to} px`);
    expect(text).toContain('where (max-width: 640px) changes (examples/tools-lab/src/styles.css:');
  });

  test('healthy control: no findings at any width, exit 0', async () => {
    test.setTimeout(120_000);
    const result = await sweepUrl(parseSweepArguments(['sweep', url.replace('band-clip', 'band-clip&variant=healthy'), '--from', '480', '--to', '1100']));
    expect(result.findings).toEqual([]);
    expect(result.summary.evidenceComplete).toBe(true);
    expect(sweepExitCode(result, 'warning')).toBe(0);
    // The band-clip breakpoint is still found: the sweep crossed it and nothing broke there.
    // Other lab cases share this stylesheet (capacity adds max-width: 500px), so check membership, not the whole list.
    expect(result.breakpoints.map((breakpoint) => [breakpoint.query, breakpoint.changesAt])).toContainEqual(['(max-width: 640px)', 641]);
  });

  test('sticky header: pointer block band on scrollY, confirmed by fresh load at each edge', async () => {
    test.setTimeout(180_000);
    const stickyUrl = `${labOrigin()}/?case=sticky`;
    const result = sweepResultSchema.parse(await sweepUrl(parseSweepArguments(['sweep', stickyUrl, '--axis', 'scroll', '--width', '390', '--height', '700', '--step', '48'])));
    expect(result.axis).toBe('scroll');
    expect(result.summary.evidenceComplete).toBe(true);
    const blocked = result.findings.find((finding) =>
      (finding.code === 'POINTER_BLOCKED_AT_SAMPLES' || finding.code === 'POINTER_PARTIALLY_BLOCKED')
      && finding.target.selector.includes('save-form'))!;
    expect(blocked).toBeDefined();
    expect(blocked.ranges[0]!.from).toBeLessThan(blocked.ranges[0]!.to);

    const pointerCodes = async (scrollY: number) => freshCodesAtViewport(390, 'save-form', `${stickyUrl}&scrollY=${scrollY}`, 700);
    const isBlocked = async (scrollY: number) => {
      const codes = await pointerCodes(scrollY);
      return codes.has('POINTER_BLOCKED_AT_SAMPLES') || codes.has('POINTER_PARTIALLY_BLOCKED');
    };
    const [range] = blocked.ranges;
    const mid = Math.floor((range!.from + range!.to) / 2);
    expect(await isBlocked(mid)).toBe(true);
    if (range!.start.outside !== null && range!.start.exact) expect(await isBlocked(range!.start.outside)).toBe(false);
  });

  test('sticky healthy control: no pointer findings on scroll axis', async () => {
    test.setTimeout(120_000);
    const result = await sweepUrl(parseSweepArguments(['sweep', `${labOrigin()}/?case=sticky&variant=healthy`, '--axis', 'scroll', '--width', '390', '--height', '700']));
    const pointer = result.findings.filter((finding) => finding.code === 'POINTER_BLOCKED_AT_SAMPLES' || finding.code === 'POINTER_PARTIALLY_BLOCKED');
    expect(pointer).toEqual([]);
    expect(result.summary.evidenceComplete).toBe(true);
  });

  test('text-scale: TEXT_CLIPPED range in percent, confirmed by fresh root font-size style', async () => {
    test.setTimeout(180_000);
    const scaleUrl = `${labOrigin()}/?case=text-scale`;
    const result = sweepResultSchema.parse(await sweepUrl(parseSweepArguments(['sweep', scaleUrl, '--axis', 'text-scale', '--width', '360', '--height', '700', '--from', '100', '--to', '200', '--step', '8'])));
    expect(result.axis).toBe('text-scale');
    expect(result.summary.evidenceComplete).toBe(true);
    const clipped = result.findings.find((finding) => finding.code === 'TEXT_CLIPPED' && finding.target.label === 'Docs')!;
    expect(clipped).toBeDefined();
    // Seeded to fit at 100% and clip once the root font grows (about 123% with the lab's 0.6em monospace nav).
    expect(clipped.ranges[0]!.from).toBeGreaterThan(100);

    const hasTextClip = async (percent: number) => {
      const codes = await freshCodesAtViewport(360, 'nav-docs', `${scaleUrl}&rootFont=${percent}`, 700);
      return codes.has('TEXT_CLIPPED');
    };
    const [range] = clipped.ranges;
    expect(await hasTextClip(range!.from)).toBe(true);
    expect(await hasTextClip(range!.to)).toBe(true);
    if (range!.start.outside !== null && range!.start.exact) expect(await hasTextClip(range!.start.outside)).toBe(false);
    if (range!.end.outside !== null && range!.end.exact) expect(await hasTextClip(range!.end.outside)).toBe(false);
  });

  test('text-scale healthy control: no findings across the sweep', async () => {
    test.setTimeout(120_000);
    const result = await sweepUrl(parseSweepArguments(['sweep', `${labOrigin()}/?case=text-scale&variant=healthy`, '--axis', 'text-scale', '--from', '100', '--to', '200']));
    expect(result.findings).toEqual([]);
    expect(result.summary.evidenceComplete).toBe(true);
  });
});
