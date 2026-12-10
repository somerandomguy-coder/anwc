import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { blameExitCode, blameUrl, formatBlameText, parseBlameArguments } from '../../packages/cli/src/blame.js';
import { blameResultSchema } from '../../packages/protocol/src/index.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const app = join(root, 'examples', 'tools-lab');
let server: ViteDevServer;
let base: string;

test.describe('anwc blame', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async () => {
    server = await createServer({
      root: app,
      configFile: join(app, 'vite.config.ts'),
      logLevel: 'error',
      server: { host: '127.0.0.1', port: 0 }
    });
    await server.listen();
    const address = server.httpServer!.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    base = `http://127.0.0.1:${port}`;
  });

  test.afterAll(async () => {
    await server.close();
  });

  test('planted blame case: names nowrap utility and overflow, with a contributing padding', async () => {
    test.setTimeout(180_000);
    const url = `${base}/?case=blame`;
    const result = blameResultSchema.parse(await blameUrl(parseBlameArguments(['blame', url, '--viewport', '240x700', '--key', 'pro-annual'])));
    expect(blameExitCode(result)).toBe(0);
    const report = result.reports.find((entry) => entry.code === 'CLIPPED_BY_ANCESTOR');
    expect(report, 'CLIPPED_BY_ANCESTOR report').toBeTruthy();
    expect(report!.target.source?.file).toBe('examples/tools-lab/src/main.tsx');
    const kinds = [...report!.decisive, ...report!.contributing].map((cause) => cause.candidate.kind === 'class-off' ? `class:${cause.candidate.className}` : `${cause.candidate.property}`);
    expect(kinds).toEqual(expect.arrayContaining(['class:nowrap-util', 'overflow']));
    expect(report!.decisive.length).toBeGreaterThanOrEqual(2);
    expect(report!.contributing.length).toBeGreaterThanOrEqual(1);
    expect(report!.decisive.every((cause) => cause.trial.restored)).toBe(true);
    const text = formatBlameText(result);
    expect(text).toContain('Not a repair');
  });

  test('healthy control: no actionable findings to blame', async () => {
    test.setTimeout(60_000);
    const result = blameResultSchema.parse(await blameUrl(parseBlameArguments(['blame', `${base}/?case=blame&variant=healthy`, '--viewport', '240x700'])));
    expect(result.summary.findings).toBe(0);
    expect(blameExitCode(result)).toBe(0);
  });
});