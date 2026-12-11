import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import fc from 'fast-check';
import { blameExitCode, blameUrl, pairAttemptsReserved, parseBlameArguments } from '../../packages/cli/src/blame.js';
import { blameResultSchema } from '../../packages/protocol/src/index.js';
import { clipCause, pairsRedundantCase, renderBlameCase } from '../property/blame-cases.js';
import { DEFAULT_SEED, runs } from '../property/config.js';
import { oracleDecisiveCause, oracleNoEffectLine, waitForCssPresence } from './blame-oracle.js';
import { createServer, type ViteDevServer } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixture = join(root, 'tests/fixtures/blame-corpus');
const cssFile = join(fixture, 'src/case.css');
/** The committed fixture text; every generated case overwrites the file, so afterAll puts it back. */
const committedCss = readFileSync(cssFile, 'utf8');

test.describe('blame oracle (generated corpus)', () => {
  test.describe.configure({ mode: 'serial' });
  let server: ViteDevServer;
  let base: string;

  test.beforeAll(async () => {
    server = await createServer({
      root: fixture,
      configFile: join(fixture, 'vite.config.ts'),
      logLevel: 'error'
    });
    await server.listen();
    const address = server.httpServer!.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    base = `http://127.0.0.1:${port}`;
  });

  test.afterAll(async () => {
    writeFileSync(cssFile, committedCss, 'utf8');
    await server.close();
  });

  test('in-page decisive causes agree with deleting the stylesheet line (50 cases)', async () => {
    test.setTimeout(3_600_000);
    const sampled = fc.sample(clipCause, { numRuns: runs(50), seed: DEFAULT_SEED });
    const cases = sampled.map((value, index) => renderBlameCase(index, value));
    const disagreements: unknown[] = [];
    let decisiveTotal = 0;
    let agreed = 0;
    let casesWithFinding = 0;
    const decoyChecks: Array<{ caseIndex: number; ok: boolean }> = [];

    for (const [index, generated] of cases.entries()) {
      writeFileSync(cssFile, generated.css, 'utf8');
      await waitForCssPresence(`${base}/src/case.css`, generated.marker);
      const url = generated.grid ? `${base}/?grid=1` : `${base}/`;
      const inspect = { url, viewport: generated.viewport, format: 'json' as const };
      const result = blameResultSchema.parse(await blameUrl(parseBlameArguments([
        'blame', url, '--viewport', `${generated.viewport.width}x${generated.viewport.height}`, '--key', 'cta'
      ])));
      if (blameExitCode(result) !== 0) {
        disagreements.push({ caseIndex: index, marker: generated.marker, issue: 'unsettled-blame', summary: result.summary });
        continue;
      }
      const report = result.reports.find((entry) => entry.code === 'CLIPPED_BY_ANCESTOR');
      if (!report) continue;
      casesWithFinding += 1;

      for (const cause of report.decisive) {
        decisiveTotal += 1;
        const oracle = await oracleDecisiveCause(root, base, inspect, 'cta', cause.candidate);
        if (oracle.ok) agreed += 1;
        else disagreements.push({ caseIndex: index, marker: generated.marker, cause: cause.candidate, oracle });
      }

      for (const line of generated.decoyLines.slice(0, 1)) {
        const held = await oracleNoEffectLine(root, base, inspect, 'cta', generated.cssPath, line);
        decoyChecks.push({ caseIndex: index, ok: held });
        if (!held) disagreements.push({ caseIndex: index, marker: generated.marker, decoyLine: line, issue: 'decoy-removed-finding' });
      }
    }

    expect(cases.length).toBeGreaterThanOrEqual(50);
    expect(casesWithFinding).toBeGreaterThanOrEqual(40);
    const sampledDecoys = decoyChecks.filter((entry) => entry.ok !== undefined).slice(0, 5);
    expect(sampledDecoys.every((entry) => entry.ok)).toBe(true);
    expect(disagreements, JSON.stringify(disagreements.slice(0, 5), null, 2)).toEqual([]);
    test.info().annotations.push({
      type: 'agreement',
      description: `${agreed}/${decisiveTotal} decisive (${cases.length} generated, ${casesWithFinding} with clip finding)`
    });
    // Exposed for HISTORY hand-back via annotation; the parent agent records the measured rate.
    test.info().attachments.push({
      name: 'blame-oracle-agreement',
      contentType: 'text/plain',
      body: Buffer.from(`${agreed}/${decisiveTotal}`, 'utf8')
    });
  });

  test('redundant nowrap plus --pairs budget on a contributing-only pool', async () => {
    test.setTimeout(240_000);
    const generated = pairsRedundantCase();
    writeFileSync(cssFile, generated.css, 'utf8');
    await waitForCssPresence(`${base}/src/case.css`, generated.marker);
    const url = `${base}/?pairs=1`;
    const width = 200;
    const inspect = { url, viewport: { width, height: 700 }, format: 'json' as const };
    const withoutPairs = blameResultSchema.parse(await blameUrl(parseBlameArguments(['blame', url, '--viewport', `${width}x700`, '--key', 'cta'])));
    expect(blameExitCode(withoutPairs)).toBe(0);
    const report = withoutPairs.reports.find((entry) => entry.code === 'CLIPPED_BY_ANCESTOR');
    expect(report).toBeTruthy();
    const nowrap = report!.contributing.find((cause) => cause.candidate.kind === 'declaration-off' && cause.candidate.property === 'white-space');
    expect(nowrap, 'white-space should contribute while overflow stays decisive at this width').toBeTruthy();

    const nowrapLine = nowrap!.candidate.kind === 'declaration-off' ? nowrap!.candidate.location?.line : null;
    expect(nowrapLine).toBeTruthy();
    expect(await oracleNoEffectLine(root, base, inspect, 'cta', generated.cssPath, nowrapLine!)).toBe(true);

    const withPairs = blameResultSchema.parse(await blameUrl(parseBlameArguments(['blame', url, '--viewport', `${width}x700`, '--key', 'cta', '--pairs'])));
    expect(withPairs.reports[0]!.pairsAttempted).toBe(0);
    expect(withPairs.reports[0]!.decisive.length).toBeGreaterThan(0);

    expect(pairAttemptsReserved(0, report!.contributing.length, true)).toBeGreaterThan(0);
  });
});