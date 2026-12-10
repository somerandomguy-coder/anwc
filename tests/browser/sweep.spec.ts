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
  const snapshot = await inspect(inspectOptionsSchema.parse({ url, viewport: { width, height: 900 } }));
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
    expect(range!.start.breakpoint).toEqual({
      query: '(max-width: 640px)', changesAt: 641,
      location: { file: 'examples/tools-lab/src/styles.css', line: cssLines.findIndex((line) => line.startsWith('@media (max-width: 640px)')) + 1, column: 1, status: 'known', method: 'media rule text found in the file' }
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
    // The breakpoint is still found: the sweep crossed it and nothing broke there.
    expect(result.breakpoints.map((breakpoint) => [breakpoint.query, breakpoint.changesAt])).toEqual([['(max-width: 640px)', 641]]);
  });
});
