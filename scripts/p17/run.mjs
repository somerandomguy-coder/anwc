// P17 agentic pilot: the same agent, model, prompt and limits, with and without ANWC.
// For each fixture and repeat: prepare a fresh pair with the evaluator's kit, install each arm,
// start the app for the agent, run the agent, stop the app, grade with the evaluator's own grader
// (never ANWC), append one line to results.jsonl. Budgets are enforced from recorded costs.
//
//   node scripts/p17/run.mjs --agent deepseek --reps 3 [--fixtures a,b] [--budget 10] [--port-base 4410]
//
// Agents: deepseek, luna (OpenAI gpt-6-luna), local (Ollama gpt-oss:20b) via mini-swe-agent;
// grok via the Grok CLI. Keys come from ~/.anwc-bench/keys.env and are never written anywhere.
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { NEUTRAL_BRIEFS } from '../../packages/benchmark/src/practice.ts';

const root = resolve(import.meta.dirname, '..', '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, index, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[index + 1] && !all[index + 1].startsWith('--') ? all[index + 1] : 'true']] : pairs), []));
const agentName = args.agent;
const reps = Number(args.reps ?? 3);
const budget = Number(args.budget ?? 10);
const portBase = Number(args['port-base'] ?? 4410);
const fixtures = String(args.fixtures ?? NEUTRAL_BRIEFS.map((brief) => brief.fixtureId).join(',')).split(',');
const runsRoot = resolve(args.out ?? join(homedir(), 'anwc-p17', 'runs'));
const results = join(runsRoot, 'results.jsonl');
const PY = join(process.env.APPDATA, 'uv', 'tools', 'mini-swe-agent', 'Scripts', 'python.exe');
const GROK = join(homedir(), '.grok', 'bin', 'grok.exe');
const WALL_SECONDS = Number(args.wall ?? 1500);
// Protocol 1: the first batch (2026-12-13). Protocol 2 adds one symmetric line to the prompt that
// states two evaluator rules the agents could not know (data-anwc-* attributes are frozen; no
// scratch files in the subject); in protocol 1 they caused most failures in both arms.
const PROTOCOL = Number(args.protocol ?? 2);
const spentOffset = Number(args['spent-offset'] ?? 0);

const AGENTS = {
  deepseek: { kind: 'mini', model: 'deepseek/deepseek-flash', perRun: 0.6 },
  luna: { kind: 'mini', model: 'openai/gpt-6-luna', perRun: 0.6 },
  local: { kind: 'mini', model: 'ollama_chat/gpt-oss:20b', apiBase: 'http://127.0.0.1:11434', perRun: 0, toolCalls: true },
  grok: { kind: 'grok', model: 'grok-4.7', perRun: 1.6, maxTurns: 60 }
};
const agent = AGENTS[agentName];
if (!agent) throw new Error(`--agent must be one of ${Object.keys(AGENTS).join(', ')}`);
// --local-model gemma4:12b runs another Ollama model through the same local setup.
if (agentName === 'local' && args['local-model']) agent.model = `ollama_chat/${args['local-model']}`;
// Arms: ordinary (no tool), assisted (ANWC) and, for models that take images, vision: an ordinary
// subject plus a `screenshot` command whose images are shown to the model on its next turn.
const ARMS = String(args.arms ?? 'ordinary,assisted').split(',');
for (const arm of ARMS) if (!['ordinary', 'assisted', 'vision'].includes(arm)) throw new Error(`unknown arm ${arm}`);

const keys = Object.fromEntries(readFileSync(join(homedir(), '.anwc-bench', 'keys.env'), 'utf8').split(/\r?\n/).filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
// Isolation: this machine has a global `anwc` command (npm global folder) and a global ANWC skill
// that the Grok CLI loads in every session, so the "ordinary" Grok arm read ANWC's skill and ran
// `anwc doctor` (found 2026-12-13). Agents get a PATH without the npm global folder, and Grok runs
// with its own GROK_HOME whose config ignores the ANWC skill (junctions to the real install).
const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ?? 'PATH';
const isolatedPath = (process.env[pathKey] ?? '').split(';').filter((entry) => !/\\AppData\\Roaming\\npm\\?$/i.test(entry)).join(';');
const childEnv = { ...process.env, ...keys, [pathKey]: isolatedPath, MSWEA_SILENT_STARTUP: '1', MSWEA_COST_TRACKING: 'default' };
const GROK_HOME = args['grok-home'] ?? join(homedir(), 'anwc-p17', 'grok-home');
const ISOLATION = 2;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const log = (...parts) => console.log(new Date().toISOString().slice(11, 19), ...parts);
function sh(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, { encoding: 'utf8', shell: process.platform === 'win32', env: childEnv, maxBuffer: 64 * 1024 * 1024, ...options });
  return { code: result.status, out: `${result.stdout ?? ''}${result.stderr ?? ''}` };
}
function killTree(pid) { if (pid) spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' }); }
async function waitForPort(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try { const response = await fetch(`http://127.0.0.1:${port}/`); if (response.ok) return true; } catch {}
    await new Promise((done) => setTimeout(done, 500));
  }
  return false;
}
function gpuTemperature() {
  const result = spawnSync('nvidia-smi', ['--query-gpu=temperature.gpu', '--format=csv,noheader,nounits'], { encoding: 'utf8' });
  return Number((result.stdout ?? '').trim().split('\n')[0]) || 0;
}
// The maintainer asked to watch the heat on local runs: never start a run at 80 C or above.
async function coolDown() {
  for (let temperature = gpuTemperature(); temperature >= 80; temperature = gpuTemperature()) {
    log(`GPU at ${temperature} C; waiting to cool below 80 C`);
    await new Promise((done) => setTimeout(done, 60_000));
  }
}
function spent() {
  if (!existsSync(results)) return spentOffset;
  return spentOffset + readFileSync(results, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((row) => row.agent === agentName).reduce((sum, row) => sum + (row.cost ?? 0), 0);
}
function grokCost(usage) {
  // xAI list price for grok-4.7: $2 in, $0.50 cached in, $6 out per million. Counting all input as
  // uncached and cached reads on top over-counts, which keeps the budget on the safe side.
  const input = usage.input_tokens ?? usage.inputTokens ?? 0;
  const cached = usage.cache_read_input_tokens ?? usage.cacheReadTokens ?? usage.cacheReadInputTokens ?? 0;
  const output = usage.output_tokens ?? usage.outputTokens ?? 0;
  return (input * 2 + cached * 0.5 + output * 6) / 1e6;
}

function promptFor(brief, receipt, arm, port, subject) {
  return [
    `You are fixing a web app in this folder: ${subject}`,
    `The app is already running with hot reload at http://127.0.0.1:${port}/ . Do not start another dev server; saved edits reload it.`,
    `Task: ${brief.taskText}`,
    `Read TASK.md first for the constraints. Edit only files under ${receipt.editablePaths.join(', ')}. Work only inside this folder.`,
    ...(PROTOCOL >= 2 ? ['Keep every data-anwc-* attribute exactly as written (the evaluation reads them), and keep scratch files such as screenshots or notes outside this folder.'] : []),
    ...(arm === 'assisted' ? ['ANWC.md describes a tool in this folder that measures the running page.'] : []),
    ...(arm === 'vision' ? ['You can run the command `screenshot` to see the running page at phone (390x844) and desktop (1440x900) size; the images are shown to you on your next turn.'] : []),
    'When the repair is done, finish.'
  ].join('\n');
}

async function runAgent(subject, prompt, runDir, port, arm) {
  writeFileSync(join(runDir, 'prompt.txt'), prompt);
  const started = Date.now();
  if (agent.kind === 'mini') {
    const commandArgs = [join(root, 'scripts', 'p17', 'agent_mini.py'), '--model', agent.model, '--cwd', subject, '--task-file', join(runDir, 'prompt.txt'), '--out', join(runDir, 'trajectory.json'), '--registry', join(root, 'scripts', 'p17', 'prices.json'), '--step-limit', '60', '--cost-limit', String(agent.perRun || 0), '--wall', String(WALL_SECONDS)];
    if (agent.apiBase) commandArgs.push('--api-base', agent.apiBase);
    if (agent.toolCalls) commandArgs.push('--tool-calls');
    let env = childEnv;
    if (arm === 'vision') {
      commandArgs.push('--images');
      env = { ...childEnv, [pathKey]: `${screenshotBin()};${childEnv[pathKey]}`, P17_APP_URL: `http://127.0.0.1:${port}/`, P17_SHOTS: join(runDir, 'shots') };
    }
    const result = spawnSync(PY, commandArgs, { encoding: 'utf8', env, cwd: subject, timeout: (WALL_SECONDS + 300) * 1000, maxBuffer: 64 * 1024 * 1024 });
    writeFileSync(join(runDir, 'agent.log'), `${result.stdout ?? ''}\n${result.stderr ?? ''}`);
    const last = (result.stdout ?? '').trim().split('\n').reverse().find((line) => line.startsWith('{'));
    const parsed = last ? JSON.parse(last) : { exit_status: `no result (exit ${result.status}, ${result.error?.message ?? ''})`, cost: agent.perRun, calls: null, tokens: null };
    return { exitStatus: parsed.exit_status, cost: parsed.cost ?? 0, calls: parsed.calls, tokens: parsed.tokens, seconds: Math.round((Date.now() - started) / 1000) };
  }
  const result = spawnSync(GROK, ['-p', prompt, '--cwd', subject, '--always-approve', '--output-format', 'stream-json', '--no-memory', '--disable-web-search', '--no-subagents', '--max-turns', String(agent.maxTurns)], { encoding: 'utf8', env: { ...childEnv, GROK_HOME }, cwd: subject, timeout: WALL_SECONDS * 1000, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(runDir, 'agent.log'), `${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  let parsed = null;
  for (const line of (result.stdout ?? '').split('\n')) { try { const event = JSON.parse(line); if (event.type === 'result') parsed = event; } catch {} }
  const usage = parsed?.usage ?? {};
  return { exitStatus: parsed ? `${parsed.subtype}${result.error ? ' (timeout)' : ''}` : `no result (exit ${result.status}, ${result.error?.message ?? ''})`, cost: parsed ? grokCost(usage) : agent.perRun, calls: parsed?.num_turns ?? null, tokens: parsed ? { prompt: usage.input_tokens ?? usage.inputTokens, completion: usage.output_tokens ?? usage.outputTokens, cached: usage.cache_read_input_tokens ?? usage.cacheReadTokens } : null, seconds: Math.round((Date.now() - started) / 1000) };
}

function screenshotBin() {
  const bin = join(runsRoot, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'screenshot'), `#!/bin/sh\nexec node "${join(root, 'scripts', 'p17', 'screenshot.mjs').replaceAll('\\', '/')}" "$@"\n`);
  return bin;
}

async function runArm({ pairDir, receipt, brief, arm, port, runId, order }) {
  // The vision arm works on an ordinary subject (from its own pair) and is graded as ordinary.
  const side = arm === 'assisted' ? 'assisted' : 'ordinary';
  const subject = join(pairDir, side);
  const runDir = join(runsRoot, agentName, runId);
  mkdirSync(runDir, { recursive: true });
  log(runId, 'install');
  const install = sh(npm, ['ci', '--no-audit', '--no-fund', '--loglevel=error'], { cwd: subject });
  if (install.code !== 0) throw new Error(`npm ci failed in ${subject}: ${install.out.slice(-800)}`);
  // Start the app the way the grader does: the assisted arm loads ANWC's TypeScript packages through tsx.
  const serverEnv = { ...childEnv };
  if (arm === 'assisted') serverEnv.NODE_OPTIONS = `${serverEnv.NODE_OPTIONS ?? ''} --import tsx`.trim(); else delete serverEnv.NODE_OPTIONS;
  const server = spawn(process.execPath, [join(subject, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: join(subject, 'examples', receipt.appId), env: serverEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.on('data', (chunk) => appendFileSync(join(runDir, 'dev-server.log'), chunk));
  server.stderr.on('data', (chunk) => appendFileSync(join(runDir, 'dev-server.log'), chunk));
  if (!(await waitForPort(port, 60_000))) { killTree(server.pid); throw new Error(`dev server did not start on ${port}`); }
  log(runId, `agent ${agentName} (${arm})`);
  let outcome;
  try { outcome = await runAgent(subject, promptFor(brief, receipt, arm, port, subject), runDir, port, arm); }
  finally { killTree(server.pid); }
  await new Promise((done) => setTimeout(done, 2000));
  // `npm run typecheck` (tsc --build) writes dist/ output, which the grader rejects as possible
  // prebuilt content. It is never the repair, so it is removed and the removal is recorded.
  const distRemoved = removeDist(subject);
  const artifactsDir = join(subject, 'artifacts');
  const artifactsRemoved = existsSync(artifactsDir);
  if (artifactsRemoved && PROTOCOL >= 2) rmSync(artifactsDir, { recursive: true, force: true });
  const condition = side === 'ordinary' ? 'ordinary' : 'anwc-assisted';
  const gradePath = join(runDir, 'grade.json');
  log(runId, 'grade');
  const graded = sh(npm, ['run', '-s', 'bench', '--', 'grade', '--receipt', join(pairDir, 'receipt.json'), '--subject', subject, '--condition', condition, '--port', String(port), '--output', gradePath, '--run', runId, '--evaluator-root', root], { cwd: root });
  let grade = null;
  try { grade = JSON.parse(readFileSync(gradePath, 'utf8')); } catch {}
  const diff = sh('git', ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--stat', join(pairDir, '..', '..', 'pristine', receipt.fixtureId, side, 'examples', receipt.appId, 'src'), join(subject, 'examples', receipt.appId, 'src')]);
  const row = {
    agent: agentName, model: agent.model, protocol: PROTOCOL, isolation: ISOLATION, runId, fixtureId: receipt.fixtureId, arm, order, port,
    gradeStatus: grade?.status ?? `grade error (exit ${graded.code})`, repairVerified: grade?.repairVerified ?? false,
    failingChecks: grade?.checks?.filter((check) => check.required && check.status !== 'pass').map((check) => check.id) ?? null,
    ...outcome, distRemoved, artifactsRemoved, usedAnwc: arm === 'assisted' ? usedAnwc(runDir) : null, screenshots: arm === 'vision' ? usedCommand(runDir, /(^|[\s;&|(])screenshot(\s|$|")/) : null, diffStat: diff.out.trim().split('\n').slice(-1)[0] ?? '',
    sourceRevision: receipt.source?.revision ?? null, finishedAt: new Date().toISOString()
  };
  appendFileSync(results, `${JSON.stringify(row)}\n`);
  log(runId, `${row.gradeStatus} verified=${row.repairVerified} cost=$${row.cost.toFixed(4)} ${row.seconds}s ${row.exitStatus}`);
  rmSync(join(subject, 'node_modules'), { recursive: true, force: true });
  return row;
}

function removeDist(directory) {
  const removed = [];
  const walk = (folder) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === 'node_modules') continue;
      const path = join(folder, entry.name);
      if (entry.name === 'dist') { rmSync(path, { recursive: true, force: true }); removed.push(path); } else walk(path);
    }
  };
  walk(directory);
  return removed.length;
}

// Counts ANWC commands the agent ran (not mentions: reading ANWC.md mentions them too).
function usedAnwc(runDir) {
  return usedCommand(runDir, /npm run anwc|anwc (inspect|explain|blame|sweep|try|align|capacity|contract)|packages\/cli\/src\/main/);
}
function usedCommand(runDir, pattern) {
  const commands = [];
  const trajectory = join(runDir, 'trajectory.json');
  if (existsSync(trajectory)) {
    for (const message of JSON.parse(readFileSync(trajectory, 'utf8')).messages ?? []) {
      if (message.role !== 'assistant') continue;
      const match = String(message.content ?? '').match(/```mswea_bash_command\n([\s\S]*?)```/);
      if (match) commands.push(match[1]);
      for (const call of message.tool_calls ?? []) commands.push(String(call.function?.arguments ?? ''));
    }
  } else if (existsSync(join(runDir, 'agent.log'))) {
    for (const line of readFileSync(join(runDir, 'agent.log'), 'utf8').split('\n')) {
      try { const event = JSON.parse(line); if (event.type === 'tool_call' && event.subtype === 'started') commands.push(JSON.stringify(event.tool_call)); } catch {}
    }
  }
  return commands.filter((command) => pattern.test(command)).length;
}

mkdirSync(runsRoot, { recursive: true });
const revision = sh('git', ['rev-parse', 'HEAD'], { cwd: root }).out.trim();
log(`agent=${agentName} model=${agent.model} arms=${ARMS.join(',')} reps=${reps} fixtures=${fixtures.join(',')} budget=$${budget} spent=$${spent().toFixed(4)} revision=${revision}`);
let index = 0;
for (let rep = 0; rep < reps; rep += 1) {
  for (const fixtureId of fixtures) {
    const brief = NEUTRAL_BRIEFS.find((entry) => entry.fixtureId === fixtureId);
    if (!brief) throw new Error(`unknown fixture ${fixtureId}`);
    // Counterbalance: rotate which arm goes first across fixtures and repeats.
    const shift = (rep + fixtures.indexOf(fixtureId)) % ARMS.length;
    const arms = [...ARMS.slice(shift), ...ARMS.slice(0, shift)];
    for (const [position, arm] of arms.entries()) {
      const pairDir = join(runsRoot, agentName, `pairs`, `${fixtureId}-r${rep}${arm === 'vision' ? '-vision' : ''}`);
      const runId = `${fixtureId}-r${rep}-${arm}`;
      if (existsSync(results) && readFileSync(results, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).some((row) => row.agent === agentName && row.model === agent.model && row.runId === runId)) { log(runId, 'already recorded, skipped'); continue; }
      if (agentName === 'local') await coolDown();
      if (spent() + agent.perRun > budget) { log(`budget: spent $${spent().toFixed(4)} of $${budget}; stopping before ${runId}`); process.exit(0); }
      if (!existsSync(join(pairDir, 'receipt.json'))) {
        rmSync(pairDir, { recursive: true, force: true });
        mkdirSync(join(pairDir, '..'), { recursive: true });
        const ports = [portBase + (index % 10) * 2, portBase + (index % 10) * 2 + 1];
        const prepared = sh(npm, ['run', '-s', 'bench', '--', 'prepare-pair', '.', '--fixture', fixtureId, '--out', pairDir, '--source-revision', revision, '--detector-revision', revision, '--ordinary-port', String(ports[0]), '--assisted-port', String(ports[1]), '--practice'], { cwd: root });
        if (prepared.code !== 0) throw new Error(`prepare-pair failed: ${prepared.out.slice(-800)}`);
        const pristine = join(runsRoot, agentName, 'pristine', fixtureId);
        if (!existsSync(pristine)) for (const side of ['ordinary', 'assisted']) cpSync(join(pairDir, side, 'examples'), join(pristine, side, 'examples'), { recursive: true });
      }
      const receipt = JSON.parse(readFileSync(join(pairDir, 'receipt.json'), 'utf8'));
      await runArm({ pairDir, receipt, brief, arm, port: receipt.ports[arm === 'assisted' ? 'assisted' : 'ordinary'], runId, order: position });
      index += 1;
    }
  }
}
log(`done. spent $${spent().toFixed(4)} of $${budget}`);
