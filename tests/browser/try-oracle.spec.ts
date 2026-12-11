import { expect, test } from '@playwright/test';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { createServer, type ViteDevServer } from 'vite';
import { parseSweepArguments, sweepUrl } from '../../packages/cli/src/sweep.js';
import { compareTryFindings, mergeWidthIntervals, type TryFindingDelta, type WidthInterval } from '../../packages/cli/src/sweep-range.js';
import { applyTryEditOnDisk } from '../../packages/cli/src/try-file-edit.js';
import { parseTryArguments, tryUrl } from '../../packages/cli/src/try.js';
import { tryResultSchema } from '../../packages/protocol/src/index.js';
import { labOrigin } from './ports.ts';

const root = resolve(import.meta.dirname, '../..');

const SWEEP_OPTS = { from: 480, to: 1100, step: 16 };

const BAND_CLIP_EDITS = [
  'css:"examples/tools-lab/src/styles.css:28 white-space: normal"',
  'css-off:examples/tools-lab/src/styles.css:27',
  'add-css:".tier button { min-width: 0 }"',
  'class-off:examples/tools-lab/src/main.tsx:25 band',
] as const;

function rangesFromDeltas(deltas: TryFindingDelta[]): WidthInterval[] {
  return mergeWidthIntervals(deltas.flatMap((entry) => entry.ranges));
}

function intervalsAgreeWithinPx(predicted: WidthInterval[], oracle: WidthInterval[], tolerancePx = 1): { ok: boolean; detail: string } {
  const left = mergeWidthIntervals(predicted);
  const right = mergeWidthIntervals(oracle);
  if (left.length !== right.length) {
    return { ok: false, detail: `interval count ${left.length} vs ${right.length}: ${JSON.stringify(left)} vs ${JSON.stringify(right)}` };
  }
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]!;
    const b = right[index]!;
    if (Math.abs(a.from - b.from) > tolerancePx || Math.abs(a.to - b.to) > tolerancePx) {
      return { ok: false, detail: `edge mismatch: ${JSON.stringify(a)} vs ${JSON.stringify(b)}` };
    }
  }
  return { ok: true, detail: '' };
}

function compareBucket(label: string, edit: string, predicted: TryFindingDelta[], oracle: TryFindingDelta[], mismatches: string[]) {
  const codes = new Set([...predicted.map((e) => e.code), ...oracle.map((e) => e.code)]);
  for (const code of [...codes].sort()) {
    const tryRanges = rangesFromDeltas(predicted.filter((e) => e.code === code));
    const sweepRanges = rangesFromDeltas(oracle.filter((e) => e.code === code));
    const check = intervalsAgreeWithinPx(tryRanges, sweepRanges);
    if (!check.ok) mismatches.push(`${edit} ${label} ${code}: ${check.detail}`);
  }
}

async function startLabCopy(): Promise<{ dir: string; server: ViteDevServer; origin: string }> {
  mkdirSync(join(root, 'artifacts'), { recursive: true });
  const dir = mkdtempSync(join(root, 'artifacts', 'try-oracle-'));
  cpSync(join(root, 'tsconfig.base.json'), join(dir, 'tsconfig.base.json'));
  cpSync(join(root, 'examples/tools-lab'), join(dir, 'examples', 'tools-lab'), {
    recursive: true,
    filter: (source) => !/[\\/](node_modules|dist)$/.test(source),
  });
  const app = join(dir, 'examples', 'tools-lab');
  const server = await createServer({ root: app, configFile: join(app, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  const origin = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}`;
  return { dir, server, origin };
}

test.describe('try oracle: band-clip predictions vs disposable sweep', () => {
  test('resolved and introduced ranges match within 1 px', async () => {
    test.setTimeout(900_000);
    const labUrl = (origin: string) => `${origin}/?case=band-clip`;
    const mismatches: string[] = [];

    for (const edit of BAND_CLIP_EDITS) {
      const predicted = tryResultSchema.parse(await tryUrl(parseTryArguments([
        'try', labUrl(labOrigin()),
        '--edit', edit,
        '--from', String(SWEEP_OPTS.from), '--to', String(SWEEP_OPTS.to),
      ])));
      expect(predicted.summary.restoreProven, edit).toBe(true);

      const { dir, server, origin } = await startLabCopy();
      try {
        const url = labUrl(origin);
        const sweepArgs = ['sweep', url, '--from', String(SWEEP_OPTS.from), '--to', String(SWEEP_OPTS.to)] as const;
        const before = await sweepUrl(parseSweepArguments([...sweepArgs]));
        applyTryEditOnDisk(dir, edit);
        await expect.poll(async () => (await fetch(`${origin}/src/main.tsx`)).ok, { timeout: 15_000 }).toBe(true);
        await new Promise((done) => setTimeout(done, 800));
        const after = await sweepUrl(parseSweepArguments([...sweepArgs]));
        const oracle = compareTryFindings(before.findings, after.findings);
        compareBucket('resolved', edit, predicted.resolved, oracle.resolved, mismatches);
        compareBucket('introduced', edit, predicted.introduced, oracle.introduced, mismatches);
      } finally {
        await server.close();
        rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
      }
    }

    if (mismatches.length > 0) {
      test.info().annotations.push({ type: 'try-oracle-mismatches', description: mismatches.join(' | ') });
    }
    expect(mismatches, mismatches.join('\n')).toEqual([]);
  });
});

test.describe('try CLASS_NOT_GENERATED', () => {
  test('class-on for a class absent from generated CSS is refused', async () => {
    test.setTimeout(120_000);
    const url = `${labOrigin()}/?case=band-clip`;
    await expect(tryUrl(parseTryArguments([
      'try', url,
      '--edit', 'class-on:examples/tools-lab/src/main.tsx:29 __anwc_not_generated__',
      '--from', '640', '--to', '800',
    ]))).rejects.toMatchObject({ code: 'INVALID_USAGE', kind: 'CLASS_NOT_GENERATED' });
  });
});