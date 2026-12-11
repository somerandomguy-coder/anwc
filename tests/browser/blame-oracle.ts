import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { inspect, parseArguments } from '../../packages/cli/src/index.js';
import type { BlameCandidateRef, InspectOptions } from '@anwc/protocol';

const delay = (ms: number) => new Promise((done) => setTimeout(done, ms));

export async function waitForCssPresence(cssUrl: string, present: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await (await fetch(`${cssUrl}?bust=${Date.now()}`)).text();
    if (text.includes(present)) return;
    await delay(50);
  }
  throw new Error(`stylesheet never contained ${present}`);
}

export function deleteCssLine(repoRoot: string, file: string, line: number): () => void {
  const path = join(repoRoot, file);
  const original = readFileSync(path, 'utf8');
  const lines = original.split(/\r?\n/);
  lines.splice(line - 1, 1);
  writeFileSync(path, lines.join('\n'));
  return () => writeFileSync(path, original);
}

export function lineText(repoRoot: string, file: string, line: number): string {
  return readFileSync(join(repoRoot, file), 'utf8').split(/\r?\n/)[line - 1] ?? '';
}

export async function inspectHasClipFinding(options: InspectOptions, key: string, code = 'CLIPPED_BY_ANCESTOR'): Promise<boolean> {
  const snapshot = await inspect(parseArguments(['inspect', options.url, '--viewport', `${options.viewport.width}x${options.viewport.height}`, '--format', 'json']));
  const node = snapshot.nodes.find((entry) => entry.semanticKey === key);
  if (!node) return false;
  return snapshot.findings.some((finding) => finding.nodeId === node.nodeId && finding.code === code && (finding.severity === 'error' || finding.severity === 'warning'));
}

export async function oracleDecisiveCause(
  repoRoot: string,
  _base: string,
  options: InspectOptions,
  key: string,
  candidate: BlameCandidateRef
): Promise<{ ok: boolean; reason: string }> {
  if (candidate.kind !== 'declaration-off' || !candidate.location || candidate.location.status !== 'known') {
    return { ok: false, reason: 'missing-known-location' };
  }
  const restore = deleteCssLine(repoRoot, candidate.location.file, candidate.location.line);
  let outcome: { ok: boolean; reason: string } = { ok: false, reason: 'finding-still-present' };
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (!(await inspectHasClipFinding(options, key))) {
        outcome = { ok: true, reason: 'ok' };
        break;
      }
      await delay(200);
    }
  } finally {
    restore();
  }
  return outcome;
}

export async function oracleNoEffectLine(
  repoRoot: string,
  _base: string,
  options: InspectOptions,
  key: string,
  file: string,
  line: number
): Promise<boolean> {
  const removed = lineText(repoRoot, file, line).trim();
  if (!removed) return true;
  const restore = deleteCssLine(repoRoot, file, line);
  try {
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      if (await inspectHasClipFinding(options, key)) return true;
      await delay(200);
    }
    return false;
  } finally {
    restore();
    await delay(400);
  }
}