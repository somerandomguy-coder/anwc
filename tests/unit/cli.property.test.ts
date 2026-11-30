import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, test } from 'vitest';
import { checkpointVerdict, findingVerdicts } from '../../packages/cli/src/check-verdicts.js';
import { captureNameProblem, computeStatesHash, type StateManifest } from '../../packages/cli/src/manifest.js';
import { resolveCaptureFile, summarizeCaptureState } from '../../packages/cli/src/runner.js';
import { STUDIO_PRESETS as CLI_PRESETS } from '../../packages/cli/src/studio-presets.js';
import { STUDIO_PRESETS } from '../../packages/studio/src/data/presets.js';
import { EXAMPLE_TARGETS } from '../../packages/studio/src/data/targets.js';
import { rawCaptureSchema, type RawCapture } from '../../packages/protocol/src/index.js';
import { check } from '../property/config.js';
import { rawCaptureArb, snapshotArb, toSnapshot } from '../property/arbitraries.js';

const root = fileURLToPath(new URL('../..', import.meta.url));

/** The same page replayed in a new browser: new ids, other node numbering and order, other timings. */
function replay(raw: RawCapture, order: number[], session: number): RawCapture {
  const rename = new Map(raw.nodes.map((n, i) => [n.nodeId, `n${100 + order[i]!}`]));
  const id = (value: string | null) => (value === null ? null : rename.get(value) ?? value);
  const nodes = raw.nodes.map((n) => {
    const copy = structuredClone(n);
    copy.nodeId = id(copy.nodeId)!;
    copy.parentNodeId = id(copy.parentNodeId);
    if (copy.clip.status === 'known') copy.clip.value.ancestors = copy.clip.value.ancestors.map((a) => ({ ...a, nodeId: id(a.nodeId)! }));
    if (copy.pointer.status === 'known') copy.pointer.value.samples = copy.pointer.value.samples.map((s) => ({ ...s, blockerNodeId: id(s.blockerNodeId) }));
    return copy;
  });
  const reordered = order.map((_, i) => nodes[order.indexOf(i)]!);
  return rawCaptureSchema.parse({
    ...raw, sessionId: `session_${session}`, captureId: `session_${session}:capture-1`, capturedAt: '2026-11-30T10:00:00.000Z',
    readiness: raw.readiness.settled ? { ...raw.readiness, waitMs: raw.readiness.waitMs + 17 } : raw.readiness,
    timingsMs: { capture: 99, serialize: 3 }, nodes: reordered
  });
}

describe('check replay compares reproducible state, not raw hashes (bug 2026-11-13 L1)', () => {
  const replayArb = rawCaptureArb().chain((raw) => fc.record({
    raw: fc.constant(raw),
    order: fc.shuffledSubarray(raw.nodes.map((_, i) => i), { minLength: raw.nodes.length, maxLength: raw.nodes.length }),
    session: fc.integer({ min: 1, max: 99999 })
  }));

  test('a faithful replay has the same captureState although its bytes, ids and node order differ', () => {
    check(200, fc.property(replayArb, ({ raw, order, session }) => {
      const first = toSnapshot(raw);
      const second = toSnapshot(replay(raw, order, session));
      const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
      expect(sha(second)).not.toBe(sha(first));
      expect(summarizeCaptureState(second)).toEqual(summarizeCaptureState(first));
    }));
  });

  test('a changed label, hidden state or disabled state of a keyed or sourced node changes captureState', () => {
    check(200, fc.property(snapshotArb(), fc.nat(), fc.constantFrom('label', 'hidden', 'disabled'), (snapshot, i, what) => {
      const index = i % snapshot.nodes.length;
      const node = snapshot.nodes[index]!;
      fc.pre(Boolean(node.semanticKey || node.siteId));
      // A boxless node already counts as hidden, so toggling a CSS reason does not change it.
      fc.pre(what !== 'hidden' || node.render.hasBox);
      const nodes = structuredClone(snapshot.nodes);
      if (what === 'label') nodes[index]!.label = `${node.label} changed`;
      if (what === 'hidden') nodes[index]!.render.cssHiddenReasons = node.render.cssHiddenReasons.length ? [] : ['display:none'];
      if (what === 'disabled') nodes[index]!.interaction.disabled = !node.interaction.disabled;
      expect(summarizeCaptureState({ ...snapshot, nodes })).not.toEqual(summarizeCaptureState(snapshot));
    }));
  });
});

describe('capture names and files (INV-CAPTURE-FILE)', () => {
  const nameArb = fc.oneof(
    fc.string({ maxLength: 20 }),
    fc.string({ unit: 'binary', maxLength: 12 }),
    fc.stringMatching(/^[A-Za-z0-9._\\/:-]{1,12}$/),
    fc.constantFrom('..', '.', 'a/..', '..\\x', 'CON', 'con.json', 'Check-Summary', 'nul.', 'a.', 'C:x', 'ok-name', 'ok.name_2')
  );

  test('any accepted name resolves to <outputDir>/<name>.json and nothing else; anything else is refused', () => {
    const outDir = resolve(root, 'artifacts', 'property-out');
    check(1000, fc.property(nameArb, (name) => {
      let file: string | null = null;
      try { file = resolveCaptureFile(outDir, name); } catch { file = null; }
      expect(file !== null).toBe(captureNameProblem(name) === undefined);
      if (file) {
        expect(dirname(file)).toBe(outDir);
        expect(basename(file)).toBe(`${name}.json`);
        expect(name).not.toMatch(/[\\/:]|^\.|\.$/);
        expect(['check-summary', 'con', 'nul', 'prn', 'aux']).not.toContain(name.toLowerCase().split('.')[0]);
      }
    }));
  });

  test('statesHash ignores key order and baseUrl but not steps', () => {
    const manifest = (url: string, selector: string): StateManifest => ({
      schemaVersion: '0.1', baseUrl: url,
      scenarios: [{ id: 's', viewport: { width: 390, height: 844 }, checkpoints: [{ name: 'c', steps: [{ action: 'navigate', url: '/' }, { action: 'click', selector }, { action: 'capture', name: 'cap' }], assertions: [] }] }]
    } as unknown as StateManifest);
    check(100, fc.property(fc.webUrl(), fc.webUrl(), fc.stringMatching(/^[a-z#.][a-z0-9-]{0,10}$/), (a, b, selector) => {
      expect(computeStatesHash(manifest(a, selector))).toBe(computeStatesHash(manifest(b, selector)));
      const reordered = JSON.parse(JSON.stringify(manifest(a, selector), (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse()) : v)));
      expect(computeStatesHash(reordered)).toBe(computeStatesHash(manifest(a, selector)));
      expect(computeStatesHash(manifest(a, `${selector}x`))).not.toBe(computeStatesHash(manifest(a, selector)));
    }));
  });
});

describe('check without a baseline never says verified (INV-VERIFIED-PROOF)', () => {
  test('finding verdicts of any capture are contradicted or unverified', () => {
    check(150, fc.property(fc.array(snapshotArb(), { minLength: 1, maxLength: 3 }), (snapshots) => {
      const verdicts = findingVerdicts(snapshots.map((snapshot, i) => ({ name: `cap${i}`, snapshot })));
      expect(verdicts).toHaveLength(snapshots.reduce((n, s) => n + s.findings.length, 0));
      for (const v of verdicts) {
        expect(v.verdict).not.toBe('verified');
        const snapshot = snapshots[Number(v.capture.slice(3))]!;
        const finding = snapshot.findings.find((f) => f.findingId === v.findingId)!;
        if (!finding.acknowledged && snapshot.readiness.settled) expect(v.verdict).toBe('contradicted');
      }
    }));
  });

  test('checkpoint verdicts, exhaustively over the evidence shape: never verified; a failed executed assertion is always contradicted', () => {
    let cases = 0;
    const capture = (complete: boolean, settled: boolean) => ({ name: 'cap', snapshot: { coverage: { complete }, readiness: { settled } } as never });
    for (const stepsPassed of [true, false]) for (const assertion of ['none', 'held', 'failed', 'error'] as const)
      for (const finding of ['none', 'present', 'acknowledged'] as const) for (const captures of [[], [capture(true, true)], [capture(false, true)], [capture(true, false)]]) {
        cases++;
        const assertions = assertion === 'none' ? [] : [{ id: 'a', passed: assertion === 'held', ...(assertion === 'error' ? { error: 'boom' } : {}) }] as never;
        const findings = finding === 'none' ? [] : [{ reason: finding === 'present' ? 'finding_present' : 'finding_acknowledged' }] as never;
        const verdict = checkpointVerdict({ name: 'c', stepsPassed, ...(stepsPassed ? {} : { stepError: 'step failed' }), assertions, captures, findings });
        expect(verdict.verdict).not.toBe('verified');
        if (assertion === 'failed') expect(verdict.reason).toBe('behavior_assertion_failed');
        if (finding === 'present' && assertion !== 'failed') expect(verdict.reason).toBe('finding_present');
        if (verdict.reason === 'no_baseline') expect(stepsPassed && assertion === 'held' && finding !== 'present' && captures.length > 0).toBe(true);
      }
    expect(cases).toBe(2 * 4 * 3 * 4);
  });
});

describe('repository wiring (exhaustively checked over the repository itself)', () => {
  test('fresh-clone build order (bug 2026-11-25 c0de5a0): the root tsconfig lists every package after the @anwc packages it imports', () => {
    const order = (JSON.parse(readFileSync(resolve(root, 'tsconfig.json'), 'utf8')).references as Array<{ path: string }>).map((r) => r.path.replace(/^\.\//, ''));
    const nameOf = new Map<string, string>();
    const deps = new Map<string, string[]>();
    for (const path of order) {
      const pkg = JSON.parse(readFileSync(resolve(root, path, 'package.json'), 'utf8'));
      nameOf.set(pkg.name, path);
      deps.set(path, Object.keys({ ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies }).filter((d) => d.startsWith('@anwc/') && d !== pkg.name));
    }
    for (const [path, list] of deps) for (const dep of list) {
      const depPath = nameOf.get(dep);
      expect(depPath, `${path} depends on ${dep}, which tsc --build does not build`).toBeDefined();
      expect(order.indexOf(depPath!), `${path} builds before its dependency ${dep}`).toBeLessThan(order.indexOf(path));
    }
  });

  test('lockfile (bugs 480b233, 467d612): every workspace and each of its @anwc dependencies is in package-lock.json, so npm ci works', () => {
    const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8')).packages as Record<string, { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }>;
    const workspaces = ['packages', 'examples'].flatMap((dir) => readdirSync(resolve(root, dir), { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(resolve(root, dir, d.name, 'package.json'))).map((d) => `${dir}/${d.name}`));
    expect(workspaces.length).toBeGreaterThan(8);
    for (const ws of workspaces) {
      expect(lock[ws], `${ws} missing from package-lock.json`).toBeDefined();
      const pkg = JSON.parse(readFileSync(resolve(root, ws, 'package.json'), 'utf8'));
      const locked = { ...lock[ws]!.dependencies, ...lock[ws]!.devDependencies };
      for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        expect(locked[dep], `${ws}: ${dep} is not in the lockfile entry`).toBe({ ...pkg.dependencies, ...pkg.devDependencies }[dep]);
      }
    }
  });

  test('studio presets (bug cea99eb): every built-in example points at a documented example port, never the Playwright port 4173', () => {
    const origins = new Set(Object.values(EXAMPLE_TARGETS).map((t) => t.origin));
    for (const preset of [...STUDIO_PRESETS, ...CLI_PRESETS]) {
      const url = new URL(preset.snapshot.page.url);
      expect(url.port, preset.id).not.toBe('4173');
      expect(origins.has(url.origin), `${preset.id}: ${url.origin}`).toBe(true);
    }
    expect([...origins].map((o) => new URL(o).port).sort()).toEqual(['4175', '4176', '4177']);
  });
});
