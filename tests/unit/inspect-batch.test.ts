import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envelopeOf, errorEnvelopeSchema, inspectBatchSchema, snapshotSchema, type InspectBatch, type Snapshot } from '@anwc/protocol';
import { batchTargets, inspect, inspectBatchExitCode, parseArguments, parseInspectArguments, run } from '../../packages/cli/src/index.js';

/** Hosted CI machines are several times slower; only the time limits change there. */
const CI_SLOWDOWN = process.env.CI ? 4 : 1;

const PAGES: Record<string, string> = {
  '/ok': '<!doctype html><title>ok</title><main><h1>Fine</h1><button style="width:120px">Go</button></main>',
  '/blocked': '<!doctype html><title>blocked</title><div style="position:relative;width:200px;height:60px"><button data-anwc-expect="interactive" style="width:160px;height:40px">Pay</button><div style="position:absolute;inset:0;background:#333">Cookies</div></div>',
  '/framed': '<!doctype html><title>framed</title><button>Go</button><iframe style="width:200px;height:100px" srcdoc="<p>inside</p>"></iframe>'
};

let server: Server;
let base: string;
let closedPortUrl: string;

beforeAll(async () => {
  server = createServer((request, response) => { response.setHeader('content-type', 'text/html'); response.end(PAGES[request.url ?? ''] ?? PAGES['/ok']); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  // A port that was just free: navigation to it is refused.
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  closedPortUrl = `http://127.0.0.1:${(probe.address() as AddressInfo).port}/`;
  await new Promise((resolve) => probe.close(resolve));
});
afterAll(async () => { await new Promise((resolve) => server.close(resolve)); });

async function cli(args: string[]): Promise<{ exit: number; stdout: string; stderr: string }> {
  const out: string[] = []; const err: string[] = [];
  const exit = await run(args, { stdout: (message) => out.push(message), stderr: (message) => err.push(message) });
  return { exit, stdout: out.join(''), stderr: err.join('') };
}

/** Removes what differs between two captures of the same page: ids, clock time and durations. */
function comparable(snapshot: Snapshot): unknown {
  return JSON.parse(JSON.stringify(snapshot, (key, value) => ['sessionId', 'captureId', 'capturedAt', 'timingsMs', 'waitMs'].includes(key) ? undefined : value));
}

describe('inspect batch: arguments', () => {
  test('one URL and one viewport stay a single run with the same options as before', () => {
    const request = parseInspectArguments(['inspect', `${base}/ok`, '--viewport', '390x844', '--format', 'json']);
    expect(request.batch).toBe(false);
    expect(request.targets).toEqual([{ url: `${base}/ok`, viewport: { width: 390, height: 844 } }]);
    expect(request.options).toEqual(parseArguments(['inspect', `${base}/ok`, '--viewport', '390x844', '--format', 'json']));
    expect(parseInspectArguments(['inspect', `${base}/ok`]).targets[0]!.viewport).toEqual({ width: 1440, height: 900 });
  });

  test('a viewport list and several URLs give every URL with every viewport, URLs first', () => {
    const request = parseInspectArguments(['inspect', `${base}/ok`, `${base}/blocked`, '--viewport', '390x844, 1440x900', '--concurrency', '2']);
    expect(request.batch).toBe(true);
    expect(request.concurrency).toBe(2);
    expect(request.targets.map((target) => `${target.url} ${target.viewport.width}x${target.viewport.height}`)).toEqual([
      `${base}/ok 390x844`, `${base}/ok 1440x900`, `${base}/blocked 390x844`, `${base}/blocked 1440x900`
    ]);
    expect(batchTargets(['a', 'b'], [{ width: 1, height: 2 }])).toEqual([{ url: 'a', viewport: { width: 1, height: 2 } }, { url: 'b', viewport: { width: 1, height: 2 } }]);
    // Options after or between URLs are fine; a URL may follow an option.
    expect(parseInspectArguments(['inspect', `${base}/ok`, '--format', 'json', `${base}/blocked`]).targets).toHaveLength(2);
  });

  test('bad batches are usage errors before a browser starts', () => {
    expect(() => parseInspectArguments(['inspect', `${base}/ok`, '--viewport', '390x844,bad'])).toThrow('WIDTHxHEIGHT');
    expect(() => parseInspectArguments(['inspect', `${base}/ok`, '--viewport', '390x844,'])).toThrow('WIDTHxHEIGHT');
    expect(() => parseInspectArguments(['inspect', `${base}/ok`, '[link](http://127.0.0.1:1/)'])).toThrow(/Markdown/);
    expect(() => parseInspectArguments(['inspect', `${base}/ok`, '--concurrency', '9'])).toThrow(/--concurrency/);
    expect(() => parseInspectArguments(['inspect', `${base}/ok`, '--concurrency', '0'])).toThrow(/positive integer/);
    const sizes = Array.from({ length: 26 }, (_, index) => `${300 + index}x800`).join(',');
    expect(() => parseInspectArguments(['inspect', `${base}/ok`, `${base}/blocked`, '--viewport', sizes])).toThrow(/at most 50/);
    expect(() => parseArguments(['inspect', `${base}/ok`, '--viewport', '390x844,1440x900'])).toThrow(/parseInspectArguments/);
  });

  test('a usage error in a batch prints one error envelope with exit 2', async () => {
    const result = await cli(['inspect', `${base}/ok`, '--viewport', '390x844,0x1', '--format', 'json']);
    expect(result.exit).toBe(2);
    expect(errorEnvelopeSchema.parse(JSON.parse(result.stdout))).toMatchObject({ ok: false, command: 'inspect', error: { code: 'INVALID_USAGE' } });
  });
});

describe('inspect batch: captures', () => {
  let batch: InspectBatch;
  let batchExit: number;

  beforeAll(async () => {
    const result = await cli(['inspect', `${base}/ok`, `${base}/blocked`, '--viewport', '390x844,1024x768', '--runtime-only', '--format', 'json']);
    batchExit = result.exit;
    const envelope = envelopeOf(inspectBatchSchema).parse(JSON.parse(result.stdout));
    if (!envelope.ok) throw new Error(`batch failed: ${envelope.error.code}`);
    batch = envelope.data;
  }, CI_SLOWDOWN * 30_000);

  test('JSON output is one envelope holding InspectBatch 0.1 with every capture in order', () => {
    expect(batch.kind).toBe('inspect-batch');
    expect(batch.captures.map((capture) => [capture.index, capture.url, capture.viewport.width, capture.ok])).toEqual([
      [0, `${base}/ok`, 390, true], [1, `${base}/ok`, 1024, true], [2, `${base}/blocked`, 390, true], [3, `${base}/blocked`, 1024, true]
    ]);
    for (const capture of batch.captures) {
      if (!capture.ok) throw new Error('unexpected failure');
      expect(snapshotSchema.parse(capture.snapshot).page.viewport).toEqual(capture.viewport);
      expect(capture.snapshot.page.url).toBe(capture.url);
    }
    expect(batch.summary).toEqual({ captures: 4, succeeded: 4, failed: 0, incomplete: 0, findings: expect.objectContaining({ error: 2 }) });
    expect(batch.timingsMs.total).toBeGreaterThanOrEqual(batch.timingsMs.browserLaunch);
    // Every capture is its own session: nothing is shared between contexts.
    expect(new Set(batch.captures.map((capture) => capture.ok && capture.snapshot.sessionId)).size).toBe(4);
    expect(batchExit).toBe(0);
  });

  test('each batch capture equals a separate single-target inspect of the same target', async () => {
    for (const capture of batch.captures) {
      if (!capture.ok) throw new Error('unexpected failure');
      const single = await inspect(parseArguments(['inspect', capture.url, '--viewport', `${capture.viewport.width}x${capture.viewport.height}`, '--runtime-only']));
      expect(comparable(capture.snapshot)).toEqual(comparable(single));
    }
  }, CI_SLOWDOWN * 60_000);

  test('captures running concurrently give the same results as captures one after another', async () => {
    const result = await cli(['inspect', `${base}/ok`, `${base}/blocked`, '--viewport', '390x844,1024x768', '--runtime-only', '--format', 'json', '--concurrency', '4']);
    const envelope = envelopeOf(inspectBatchSchema).parse(JSON.parse(result.stdout));
    if (!envelope.ok) throw new Error('batch failed');
    expect(envelope.data.captures.map((capture) => capture.ok && comparable(capture.snapshot))).toEqual(batch.captures.map((capture) => capture.ok && comparable(capture.snapshot)));
  }, CI_SLOWDOWN * 30_000);

  test('a failed capture is recorded for its target, the others still run, and the run exits 1', async () => {
    const result = await cli(['inspect', `${base}/ok`, closedPortUrl, '--viewport', '390x844,800x600', '--runtime-only', '--format', 'json']);
    expect(result.exit).toBe(1);
    const envelope = envelopeOf(inspectBatchSchema).parse(JSON.parse(result.stdout));
    if (!envelope.ok) throw new Error('batch failed');
    expect(envelope.data.captures.map((capture) => capture.ok)).toEqual([true, true, false, false]);
    const failed = envelope.data.captures[2]!;
    expect(failed).toMatchObject({ ok: false, exitCode: 1, url: closedPortUrl, error: { code: 'TARGET_UNREACHABLE', retry: 'safe', details: { kind: 'NAVIGATION_FAILED' } } });
    expect(envelope.data.summary).toMatchObject({ captures: 4, succeeded: 2, failed: 2 });
  }, CI_SLOWDOWN * 30_000);

  test('exit codes follow the single-run precedence: failure, then incomplete (3), then --fail-on (1)', async () => {
    const incomplete = await cli(['inspect', `${base}/ok`, `${base}/framed`, '--runtime-only', '--format', 'json', '--fail-on', 'error']);
    expect(incomplete.exit).toBe(3);
    const parsed = envelopeOf(inspectBatchSchema).parse(JSON.parse(incomplete.stdout));
    if (!parsed.ok) throw new Error('batch failed');
    expect(parsed.data.captures.map((capture) => capture.exitCode)).toEqual([0, 3]);
    expect(parsed.data.summary.incomplete).toBe(1);
    const failOn = await cli(['inspect', `${base}/ok`, `${base}/blocked`, '--runtime-only', '--format', 'json', '--fail-on', 'error']);
    expect(failOn.exit).toBe(1);
    const gated = envelopeOf(inspectBatchSchema).parse(JSON.parse(failOn.stdout));
    if (!gated.ok) throw new Error('batch failed');
    expect(gated.data.captures.map((capture) => capture.exitCode)).toEqual([0, 1]);
    expect(inspectBatchExitCode({ ...gated.data, captures: [...gated.data.captures, { index: 2, url: closedPortUrl, viewport: { width: 1, height: 1 }, ok: false, exitCode: 1, error: { code: 'TARGET_UNREACHABLE', message: 'x', retry: 'safe' } }] })).toBe(1);
  }, CI_SLOWDOWN * 30_000);

  test('text output prints each capture under its URL and viewport, then one summary line', async () => {
    const result = await cli(['inspect', `${base}/ok`, closedPortUrl, '--viewport', '390x844', '--runtime-only']);
    expect(result.exit).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain(`[1/2] ${base}/ok 390x844\nANWC 0.1 | 390x844 |`);
    expect(result.stdout).toContain(`[2/2] ${closedPortUrl} 390x844\nANWC TARGET_UNREACHABLE:`);
    expect(result.stdout).toContain('  Recovery: ');
    expect(result.stdout.trimEnd().split('\n').at(-1)).toBe('inspect batch | 2 captures | 1 succeeded | 1 failed | 0 incomplete or unsettled | findings: 0 error, 0 warning, 0 info | one browser launch');
  }, CI_SLOWDOWN * 30_000);

  test('--output writes the bare InspectBatch and leaves stdout empty', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'anwc-batch-'));
    try {
      const file = join(dir, 'nested', 'batch.json');
      const result = await cli(['inspect', `${base}/ok`, '--viewport', '390x844,800x600', '--runtime-only', '--format', 'json', '--output', file]);
      expect(result).toMatchObject({ exit: 0, stdout: '' });
      const saved = JSON.parse(await readFile(file, 'utf8'));
      expect(saved).not.toHaveProperty('ok');
      expect(inspectBatchSchema.parse(saved).captures).toHaveLength(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, CI_SLOWDOWN * 30_000);

  test('the schema rejects summaries that do not count the captures', () => {
    expect(() => inspectBatchSchema.parse({ ...batch, summary: { ...batch.summary, failed: 1 } })).toThrow(/count the captures/);
    expect(() => inspectBatchSchema.parse({ ...batch, captures: [...batch.captures].reverse() })).toThrow(/index order/);
  });
});
