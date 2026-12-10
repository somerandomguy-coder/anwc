import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

const script = resolve('scripts/agents/board.mjs');
let dir: string;

function board(...args: string[]): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [script, ...args], { env: { ...process.env, ANWC_BOARD: join(dir, 'board') }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (error) {
    const failed = error as { status: number; stdout: string; stderr: string };
    return { code: failed.status, out: `${failed.stdout}${failed.stderr}` };
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'anwc-board-'));
  writeFileSync(join(dir, 'tasks.json'), JSON.stringify({ tasks: [
    { id: 'A', title: 'first', depends: [], brief: 'do A' },
    { id: 'B', title: 'second', depends: ['A'], brief: 'do B' },
    { id: 'C', title: 'third', depends: [], brief: 'do C' }
  ] }));
  expect(board('init', '--tasks', join(dir, 'tasks.json')).code).toBe(0);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('agent board', () => {
  test('next claims ready tasks in order and respects depends', () => {
    expect(board('next', '--agent', 'w1').out).toContain('claimed A');
    expect(board('next', '--agent', 'w2').out).toContain('claimed C');
    expect(board('next', '--agent', 'w3')).toMatchObject({ code: 1 });
    expect(board('claim', 'B', '--agent', 'w3').out).toContain('not ready');
  });

  test('state moves follow the table; done unlocks dependants', () => {
    board('claim', 'A', '--agent', 'w1');
    expect(board('set', 'A', 'done', '--agent', 'w1').out).toContain('cannot move claimed -> done');
    expect(board('set', 'A', 'review', '--agent', 'w2').out).toContain('claimed by w1');
    expect(board('set', 'A', 'review', '--agent', 'w1', '--commit', 'abc123').code).toBe(0);
    expect(board('set', 'A', 'done', '--agent', 'coordinator').code).toBe(0);
    expect(board('next', '--agent', 'w2').out).toContain('claimed B');
  });

  test('re-init keeps states and adds new tasks', () => {
    board('claim', 'A', '--agent', 'w1');
    writeFileSync(join(dir, 'tasks.json'), JSON.stringify({ tasks: [{ id: 'A', title: 'first', depends: [] }, { id: 'D', title: 'new', depends: ['A'] }] }));
    expect(board('init', '--tasks', join(dir, 'tasks.json')).out).toContain('1 new');
    const rows = JSON.parse(board('list', '--json').out) as Array<{ id: string; state: string }>;
    expect(rows.find((row) => row.id === 'A')?.state).toBe('claimed');
    expect(rows.find((row) => row.id === 'D')?.state).toBe('todo');
  });

  test('messages reach the inbox and wake a waiting agent', async () => {
    const waiter = spawn(process.execPath, [script, 'wait', '--agent', 'w1', '--timeout', '20'], { env: { ...process.env, ANWC_BOARD: join(dir, 'board') } });
    let out = '';
    waiter.stdout.on('data', (chunk) => { out += chunk; });
    const exited = new Promise<number | null>((done) => waiter.on('close', done));
    await new Promise((done) => setTimeout(done, 1500));
    board('send', '--from', 'coordinator', '--to', 'w2', 'not for w1');
    board('send', '--from', 'coordinator', '--to', 'w1', 'rebase on main');
    expect(await exited).toBe(0);
    expect(out).toContain('coordinator -> w1: rebase on main');
    expect(board('inbox', '--agent', 'w1').out).not.toContain('not for w1');
  });

  test('parallel claims of one task: exactly one wins', async () => {
    const run = () => new Promise<number | null>((done) => {
      spawn(process.execPath, [script, 'claim', 'C', '--agent', `w${Math.random()}`], { env: { ...process.env, ANWC_BOARD: join(dir, 'board') } }).on('close', done);
    });
    const codes = await Promise.all(Array.from({ length: 6 }, run));
    expect(codes.filter((code) => code === 0)).toHaveLength(1);
  });
});
