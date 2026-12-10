#!/usr/bin/env node
// Launch a headless agent on a board task: claim it, give it its own worktree and ports, start
// the worker command from the workers config, and log its output. Docs: docs/AGENT_BOARD.md.
//
//   node scripts/agents/dispatch.mjs --worker claude [--task V1] [--base main] [--dry-run]
//
// Worker commands come from `<main checkout>/.agents/workers.json` (git-ignored; copy
// scripts/agents/workers.example.json and review its permission flags first). This script never
// chooses permissions itself: no config, no launch.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { boardDir, describe, load, logEvent, setState, view } from './board.mjs';

function parse(argv) {
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index].replace(/^--/, '');
    if (key === 'dry-run') { flags[key] = true; continue; }
    flags[key] = argv[index + 1];
    index += 1;
  }
  return flags;
}

const PORT_BASE = { ANWC_SHOP_PORT: 4173, ANWC_LANDING_PORT: 4176, ANWC_DASHBOARD_PORT: 4177, ANWC_LAB_PORT: 4178 };

/** Ports for the n-th task: 100 apart per task, so worktrees never share a dev server. */
export function portsFor(index) {
  return Object.fromEntries(Object.entries(PORT_BASE).map(([name, port]) => [name, String(port + 100 * (index + 1))]));
}

export function workerPrompt(task, agent, ports) {
  return [
    `You are ${agent}, a headless agent working on ANWC task ${task.id}: ${task.title}.`,
    `Read AGENTS.md (binding), docs/plans/tools-round-2-review.md (sections 2 and 3 bind you; your task is in section 4) and docs/AGENT_BOARD.md.`,
    `Task brief: ${task.brief}`,
    `You are in your own git worktree on branch ${task.branch}. First run npm install and npm run build here.`,
    `Your ports are already in the environment (${Object.entries(ports).map(([key, value]) => `${key}=${value}`).join(', ')}). Never stop a process you did not start.`,
    `Board commands (run from this worktree): node scripts/agents/board.mjs heartbeat ${task.id} --agent ${agent} about every 20 minutes;`,
    `node scripts/agents/board.mjs inbox --agent ${agent} before each commit, and follow messages from the coordinator.`,
    `When done: commit, push your branch (never main unless your brief says you may), add your row to docs/plans/tools-round-2-swarm.md, then`,
    `node scripts/agents/board.mjs set ${task.id} review --agent ${agent} --commit <sha> --note "<one line: what passed, with counts; what was not verified>".`,
    `If you cannot finish under the standing decisions: node scripts/agents/board.mjs set ${task.id} blocked --agent ${agent} --note "<the exact question>" and stop.`
  ].join('\n');
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function main() {
  const flags = parse(process.argv.slice(2));
  const dir = boardDir();
  const root = dirname(dirname(dir));
  const configFile = join(root, '.agents', 'workers.json');
  if (!flags.worker) throw new Error('--worker NAME is required (a key in .agents/workers.json)');
  if (!existsSync(configFile)) throw new Error(`no ${configFile}; copy scripts/agents/workers.example.json there and review its permission flags`);
  const worker = JSON.parse(readFileSync(configFile, 'utf8')).workers?.[flags.worker];
  if (!worker?.command) throw new Error(`worker ${flags.worker} not found in ${configFile}`);

  const rows = view(dir);
  const row = flags.task ? rows.find((entry) => entry.id === flags.task) : rows.find((entry) => entry.ready);
  if (!row) throw new Error(flags.task ? `unknown task ${flags.task}` : 'no ready task');
  const task = load(dir).tasks.find((entry) => entry.id === row.id);
  const name = `${flags.worker}-${task.id}`;
  if (!flags['dry-run']) setState(dir, task.id, 'claimed', { agent: name, note: `dispatched to ${name}` });

  const index = load(dir).tasks.findIndex((entry) => entry.id === task.id);
  const ports = portsFor(index);
  const worktree = join(root, '.worktrees', task.id.toLowerCase());
  const branch = task.branch ?? `tools2/${task.id.toLowerCase()}`;
  const prompt = workerPrompt({ ...task, branch }, name, ports);
  const args = worker.args.map((arg) => arg.replace('{prompt}', prompt));
  const logs = join(dir, 'logs');
  const log = join(logs, `${task.id}.log`);

  if (flags['dry-run']) {
    console.log(JSON.stringify({ task: task.id, agent: name, worktree, branch, ports, command: worker.command, args: worker.args, log }, null, 2));
    console.log(`\n--- prompt ---\n${prompt}`);
    return;
  }

  if (!existsSync(worktree)) {
    const exists = git(['branch', '--list', branch], root) !== '';
    git(['worktree', 'add', ...(exists ? [worktree, branch] : ['-b', branch, worktree, flags.base ?? 'main'])], root);
  }
  mkdirSync(logs, { recursive: true });
  const out = openSync(log, 'a');
  const child = spawn(worker.command, args, {
    cwd: worktree,
    env: { ...process.env, ...ports, ANWC_BOARD: dir, ANWC_AGENT: name },
    detached: true,
    stdio: ['ignore', out, out],
    windowsHide: true
  });
  child.unref();
  console.log(describe(logEvent(dir, { type: 'dispatch', id: task.id, agent: name, note: `${task.id} -> ${name} pid ${child.pid}, worktree ${worktree}, log ${log}` })));
}

try {
  main();
} catch (error) {
  console.error(`dispatch: ${error.message}`);
  process.exitCode = 2;
}
