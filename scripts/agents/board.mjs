#!/usr/bin/env node
// Agent board: a file-based task board and message inbox shared by every worktree and agent
// (Claude Code sessions, headless `claude -p` workers, Cursor agents, people). No server, no
// dependencies. Usage: `npm run board -- help`. Docs: docs/AGENT_BOARD.md.
//
// Where it lives: $ANWC_BOARD, else `<main checkout>/.agents/board` (found through
// `git rev-parse --git-common-dir`, so every worktree of the repository shares one board).
// Files: tasks.json (definitions, copied in by `init`), state.json (task states),
// events.jsonl (append-only log of every change and message). All writes hold a lock directory.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STATES = ['todo', 'claimed', 'review', 'changes', 'done', 'blocked'];
// Allowed moves. `--force` skips this table (coordinator only, recorded in the event).
const MOVES = {
  todo: ['claimed', 'blocked'],
  claimed: ['review', 'blocked', 'todo'],
  review: ['done', 'changes'],
  changes: ['claimed', 'blocked'],
  blocked: ['todo'],
  done: []
};
export const STALE_MINUTES = 45;

export function boardDir(cwd = process.cwd()) {
  if (process.env.ANWC_BOARD) return resolve(process.env.ANWC_BOARD);
  const common = execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd, encoding: 'utf8' }).trim();
  return join(dirname(resolve(cwd, common)), '.agents', 'board');
}

function paths(dir) {
  return { tasks: join(dir, 'tasks.json'), state: join(dir, 'state.json'), events: join(dir, 'events.jsonl'), lock: join(dir, '.lock') };
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function withLock(dir, fn) {
  const { lock } = paths(dir);
  mkdirSync(dir, { recursive: true });
  for (let attempt = 0; ; attempt += 1) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // A lock older than 30 s belongs to a crashed writer.
      try { if (Date.now() - statSync(lock).mtimeMs > 30_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (attempt > 400) throw new Error(`board is locked: ${lock}`);
      sleep(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

function readJson(file, fallback) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
}

function writeJson(file, value) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

function now() {
  return new Date().toISOString();
}

function record(dir, event) {
  const line = { at: now(), ...event };
  appendFileSync(paths(dir).events, `${JSON.stringify(line)}\n`);
  return line;
}

export function load(dir) {
  const p = paths(dir);
  if (!existsSync(p.tasks)) throw new Error(`no board at ${dir}; run: npm run board -- init --tasks <file>`);
  return { tasks: readJson(p.tasks, { tasks: [] }).tasks, state: readJson(p.state, { tasks: {} }) };
}

export function init(dir, tasksFile) {
  const definitions = JSON.parse(readFileSync(tasksFile, 'utf8'));
  if (!Array.isArray(definitions.tasks)) throw new Error('tasks file needs { "tasks": [...] }');
  const ids = new Set(definitions.tasks.map((task) => task.id));
  for (const task of definitions.tasks) for (const dep of task.depends ?? []) if (!ids.has(dep)) throw new Error(`${task.id} depends on unknown task ${dep}`);
  return withLock(dir, () => {
    const p = paths(dir);
    writeJson(p.tasks, definitions);
    const state = readJson(p.state, { tasks: {} });
    let added = 0;
    for (const task of definitions.tasks) if (!state.tasks[task.id]) { state.tasks[task.id] = { state: 'todo', updated: now() }; added += 1; }
    writeJson(p.state, state);
    record(dir, { type: 'init', note: `${definitions.tasks.length} tasks (${added} new) from ${tasksFile}` });
    return { total: definitions.tasks.length, added };
  });
}

export function isReady(task, state) {
  const own = state.tasks[task.id]?.state ?? 'todo';
  return (own === 'todo' || own === 'changes') && (task.depends ?? []).every((dep) => state.tasks[dep]?.state === 'done');
}

export function view(dir) {
  const { tasks, state } = load(dir);
  return tasks.map((task) => {
    const entry = state.tasks[task.id] ?? { state: 'todo' };
    const stale = entry.state === 'claimed' && entry.heartbeat && Date.now() - Date.parse(entry.heartbeat) > STALE_MINUTES * 60_000;
    return { id: task.id, title: task.title, depends: task.depends ?? [], ready: isReady(task, state), stale: Boolean(stale), ...entry };
  });
}

export function setState(dir, id, to, options = {}) {
  if (!STATES.includes(to)) throw new Error(`unknown state ${to}; one of ${STATES.join(', ')}`);
  return withLock(dir, () => {
    const p = paths(dir);
    const { tasks, state } = load(dir);
    const task = tasks.find((entry) => entry.id === id);
    if (!task) throw new Error(`unknown task ${id}`);
    const current = state.tasks[id] ?? { state: 'todo' };
    if (!options.force) {
      if (!MOVES[current.state].includes(to)) throw new Error(`${id}: cannot move ${current.state} -> ${to}`);
      if (to === 'claimed' && !isReady(task, state)) throw new Error(`${id}: not ready (depends on ${(task.depends ?? []).filter((dep) => state.tasks[dep]?.state !== 'done').join(', ')})`);
      if (to === 'claimed' && !options.agent) throw new Error('claim needs --agent NAME');
      if (current.state === 'claimed' && current.agent && options.agent && current.agent !== options.agent && to !== 'todo') throw new Error(`${id} is claimed by ${current.agent}`);
    }
    const next = { ...current, state: to, updated: now() };
    if (to === 'claimed') { next.agent = options.agent; next.heartbeat = now(); }
    for (const key of ['branch', 'commit', 'note']) if (options[key]) next[key] = options[key];
    state.tasks[id] = next;
    writeJson(p.state, state);
    return record(dir, { type: 'state', id, from: current.state, to, agent: options.agent ?? next.agent ?? null, note: options.note ?? null, commit: options.commit ?? null, forced: Boolean(options.force) });
  });
}

export function heartbeat(dir, id, agent) {
  return withLock(dir, () => {
    const p = paths(dir);
    const { state } = load(dir);
    const entry = state.tasks[id];
    if (!entry || entry.state !== 'claimed') throw new Error(`${id} is not claimed`);
    if (entry.agent !== agent) throw new Error(`${id} is claimed by ${entry.agent}`);
    entry.heartbeat = now();
    writeJson(p.state, state);
    return entry;
  });
}

/** Claim the first ready task (definition order), or return null. */
export function next(dir, agent) {
  for (const task of view(dir)) {
    if (!task.ready) continue;
    try {
      setState(dir, task.id, 'claimed', { agent });
      return load(dir).tasks.find((entry) => entry.id === task.id);
    } catch {
      // Someone else claimed it between view and claim; try the next one.
    }
  }
  return null;
}

/** Append a free-form event (dispatch, review notes) under the lock. */
export function logEvent(dir, event) {
  return withLock(dir, () => record(dir, event));
}

export function send(dir, from, to, text) {
  return withLock(dir, () => record(dir, { type: 'message', from, to, note: text }));
}

export function events(dir, fromLine = 0) {
  const file = paths(dir).events;
  if (!existsSync(file)) return { lines: [], total: 0 };
  const all = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  return { lines: all.slice(fromLine).map((line) => JSON.parse(line)), total: all.length };
}

/** Does this event concern `agent` (a message to it or to everyone) or match the state filter? */
export function matches(event, filter) {
  if (filter.agent && event.type === 'message' && (event.to === filter.agent || event.to === '*')) return true;
  if (filter.states && event.type === 'state' && filter.states.includes(event.to)) return true;
  return !filter.agent && !filter.states;
}

export function describe(event) {
  const time = event.at.slice(11, 16);
  if (event.type === 'message') return `${time} message ${event.from} -> ${event.to}: ${event.note}`;
  if (event.type === 'state') return `${time} ${event.id} ${event.from} -> ${event.to}${event.agent ? ` (${event.agent})` : ''}${event.commit ? ` @${event.commit}` : ''}${event.note ? `: ${event.note}` : ''}`;
  return `${time} ${event.type}${event.note ? `: ${event.note}` : ''}`;
}

function parse(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--')) { positional.push(arg); continue; }
    const key = arg.slice(2);
    if (key === 'force' || key === 'json' || key === 'from-start') { flags[key] = true; continue; }
    flags[key] = argv[index + 1];
    index += 1;
  }
  return { positional, flags };
}

const HELP = `agent board (docs/AGENT_BOARD.md)
  init --tasks FILE                 load or refresh task definitions (keeps states)
  list [--json]                     every task with state, agent, readiness
  next --agent NAME                 claim the first ready task and print its brief
  claim ID --agent NAME             claim one task (its depends must be done)
  heartbeat ID --agent NAME         keep a claim fresh (stale after ${STALE_MINUTES} min)
  set ID STATE [--agent N] [--note T] [--commit SHA] [--branch B] [--force]
                                    states: ${STATES.join(', ')}
  send --from NAME --to NAME|* TEXT leave a message in an agent's inbox
  inbox --agent NAME                messages to NAME (or *)
  watch [--agent N] [--states a,b] [--from-start]
                                    print matching events as they happen (runs until killed)
  wait  [--agent N] [--states a,b] [--timeout SECONDS]
                                    exit 0 at the first new matching event, 1 on timeout
  dir                               print the board directory`;

function main(argv) {
  const { positional, flags } = parse(argv);
  const [command, ...rest] = positional;
  const dir = boardDir();
  const filter = { agent: flags.agent, states: flags.states ? flags.states.split(',') : undefined };
  switch (command) {
    case 'dir': console.log(dir); return 0;
    case 'init': { const result = init(dir, resolve(flags.tasks ?? 'docs/plans/tools-round-2-tasks.json')); console.log(`board ${dir}: ${result.total} tasks, ${result.added} new`); return 0; }
    case 'list': {
      const rows = view(dir);
      if (flags.json) { console.log(JSON.stringify(rows, null, 2)); return 0; }
      for (const row of rows) console.log(`${row.id.padEnd(5)} ${row.state.padEnd(8)} ${(row.ready ? 'ready' : '').padEnd(6)}${row.stale ? 'STALE ' : ''}${(row.agent ?? '').padEnd(14)} ${row.title}${row.note ? `  [${row.note}]` : ''}`);
      return 0;
    }
    case 'next': {
      if (!flags.agent) throw new Error('next needs --agent NAME');
      const task = next(dir, flags.agent);
      if (!task) { console.log('no ready task'); return 1; }
      console.log(`claimed ${task.id}: ${task.title}\n\n${task.brief ?? ''}`);
      return 0;
    }
    case 'claim': setState(dir, rest[0], 'claimed', { agent: flags.agent }); console.log(`claimed ${rest[0]}`); return 0;
    case 'heartbeat': heartbeat(dir, rest[0], flags.agent); return 0;
    case 'set': console.log(describe(setState(dir, rest[0], rest[1], { ...flags, force: Boolean(flags.force) }))); return 0;
    case 'send': if (!flags.from || !flags.to || rest.length === 0) throw new Error('send needs --from, --to and text'); console.log(describe(send(dir, flags.from, flags.to, rest.join(' ')))); return 0;
    case 'inbox': {
      if (!flags.agent) throw new Error('inbox needs --agent NAME');
      for (const event of events(dir).lines) if (event.type === 'message' && (event.to === flags.agent || event.to === '*')) console.log(describe(event));
      return 0;
    }
    case 'watch':
    case 'wait': {
      let seen = flags['from-start'] ? 0 : events(dir).total;
      const deadline = flags.timeout ? Date.now() + Number(flags.timeout) * 1000 : Infinity;
      for (;;) {
        const { lines, total } = events(dir, seen);
        seen = total;
        for (const event of lines) {
          if (!matches(event, filter)) continue;
          console.log(describe(event));
          if (command === 'wait') return 0;
        }
        if (Date.now() > deadline) return 1;
        sleep(1000);
      }
    }
    case undefined:
    case 'help': console.log(HELP); return 0;
    default: throw new Error(`unknown command ${command}\n${HELP}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`board: ${error.message}`);
    process.exitCode = 2;
  }
}
