// Paired repair study with a local model (Ollama): the same model, prompt and
// fixture, with and without ANWC's report. Graded by the evaluator's own
// independent grader (packages/benchmark grade), never by ANWC.
//
//   node --import tsx scripts/local-model-study.mjs --model qwen2.5-coder:1.5b [--fixtures a,b] [--seeds 0,1] [--rounds 2] [--out DIR]
//
// Arms:
//   ordinary  TASK.md + editable source + a Playwright accessibility snapshot of the page at each viewport
//   assisted  the same + `anwc inspect` text output at the same viewports
// Each round the model returns JSON edits; they are applied to a copy of the subject; the
// next round shows that arm's evidence for the edited page. The final edit is graded.
// Workspaces live outside the repository (the evaluator refuses overlapping folders).
import { spawn } from 'node:child_process';
import { rmdirSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const root = resolve(import.meta.dirname, '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, arg, index, all) => (arg.startsWith('--') ? [...pairs, [arg.slice(2), all[index + 1]?.startsWith('--') || all[index + 1] === undefined ? 'true' : all[index + 1]]] : pairs), []));
const model = args.model ?? 'qwen2.5-coder:1.5b';
const rounds = Number(args.rounds ?? 2);
const seeds = String(args.seeds ?? '0').split(',').map(Number);
const temperature = Number(args.temperature ?? (seeds.length > 1 ? 0.6 : 0));
const outDir = resolve(args.out ?? join(root, '..', 'anwc-lms', 'study'));
const arms = String(args.arms ?? 'ordinary,assisted').split(',');
const ollama = args.ollama ?? 'http://127.0.0.1:11434';
const { anwc } = await import(pathToFileURL(join(root, 'packages/vite-plugin/dist/index.js')).href);
const { allFixtures } = await import('../packages/benchmark/src/fixtures/registry.ts');
const fixtureIds = args.fixtures ? args.fixtures.split(',') : allFixtures().map((fixture) => fixture.id);
const viewports = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];
mkdirSync(outDir, { recursive: true });
// Pairs are prepared once from a clean checkout (the evaluator requires one) and shared by every model.
const pairsDir = resolve(args.pairs ?? join(root, '..', 'anwc-lms', 'pairs'));
const ledger = join(outDir, `results-${model.replace(/[^a-z0-9.]+/gi, '_')}.jsonl`);

// prepare-pair regenerates lockfiles through npm and needs npm_execpath, which only `npm run` sets.
const npmExecpath = process.env.npm_execpath ?? join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
function run(file, argv, cwd, input) {
  return new Promise((done, fail) => {
    const child = spawn(file, argv, { cwd, windowsHide: true, env: { ...process.env, npm_execpath: npmExecpath } });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
    if (input) child.stdin.end(input);
  });
}
const freePort = () => new Promise((done) => { const server = createNetServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)); }); });
const bench = (...argv) => run(process.execPath, ['--import', 'tsx', join(root, 'packages/benchmark/src/main.ts'), ...argv], root);
const cli = (...argv) => run(process.execPath, [join(root, 'packages/cli/dist/main.js'), ...argv], root);

function appDirOf(subject) {
  const examples = join(subject, 'examples');
  const [name] = readdirSync(examples);
  return { name, dir: join(examples, name) };
}
function editableFiles(appDir) {
  const src = join(appDir, 'src');
  return readdirSync(src).filter((file) => /\.(tsx|ts|css)$/.test(file) && !/HmrProbe|test-runtime|scenarios/.test(file)).map((file) => `src/${file}`);
}

/** A workspace that Vite can serve: the subject's app with the repository's node_modules linked in. */
function servable(subject, into) {
  rmSync(into, { recursive: true, force: true });
  cpSync(subject, into, { recursive: true, filter: (source) => !/[\\/]node_modules$/.test(source) });
  if (!existsSync(join(into, 'node_modules'))) symlinkSync(join(root, 'node_modules'), join(into, 'node_modules'), 'junction');
  return into;
}
async function serve(workspace) {
  const { dir } = appDirOf(workspace);
  const server = await createServer({ root: dir, configFile: false, logLevel: 'silent', plugins: [anwc({ sourceRoot: workspace }), react()], server: { host: '127.0.0.1', port: await freePort(), strictPort: true } });
  await server.listen();
  return { server, origin: `http://127.0.0.1:${server.httpServer.address().port}` };
}

async function ariaEvidence(browser, url) {
  const parts = [];
  for (const viewport of viewports) {
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: 'networkidle' });
      parts.push(`### Accessibility snapshot at ${viewport.width}x${viewport.height}\n${await page.locator('body').ariaSnapshot()}`);
    } catch (error) { parts.push(`### ${viewport.width}x${viewport.height}: page failed to load: ${error.message}`); }
    await context.close();
  }
  return parts.join('\n\n');
}
async function anwcEvidence(url) {
  const { stdout, stderr, code } = await cli('inspect', url, '--viewport', viewports.map((v) => `${v.width}x${v.height}`).join(','));
  return `### anwc inspect (exit ${code})\n${(stdout || stderr).trim()}`;
}

const system = `You repair layout and interaction defects in a small React + CSS web page.
Reply with one JSON object and nothing else:
{"diagnosis": "<one sentence>", "edits": [{"file": "<one of the editable files>", "find": "<exact text copied from that file>", "replace": "<new text>"}]}
Rules: "find" must appear exactly once in the file, copied character for character. Keep edits small. Do not remove or hide content or controls: the page must keep all its text and actions. If you believe nothing is wrong, return "edits": [].`;

function userPrompt(task, files, evidence, history) {
  const sources = files.map(({ path, text }) => `### ${path}\n\`\`\`\n${text}\n\`\`\``).join('\n\n');
  const previous = history.length ? `\n\n## Your previous attempt\n${history.map((h, i) => `Round ${i + 1}: ${h.diagnosis ?? ''} — ${h.applied} edit(s) applied${h.rejected ? `, ${h.rejected} rejected (find text not found exactly once)` : ''}.`).join('\n')}\nThe evidence below is for the page after your edits. Fix anything still wrong, or return "edits": [] if it is fine.` : '';
  return `## Task\n${task}\n\n## Editable files\n${sources}${previous}\n\n## Evidence from the running page\n${evidence}`;
}

async function ask(messages, seed) {
  const started = Date.now();
  const response = await fetch(`${ollama}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model, messages, stream: false, format: 'json', think: false, keep_alive: '30m', options: { temperature, seed, num_ctx: 16384, num_predict: 2048 } }) });
  const body = await response.json();
  // A model failure (for example Ollama's token repeat limit) is that run's answer: no edits.
  if (!response.ok) return { parsed: { diagnosis: `model error: ${String(body.error ?? response.status).slice(0, 200)}`, edits: [] }, raw: '', ms: Date.now() - started, promptTokens: null, outputTokens: null };
  let parsed;
  try { parsed = JSON.parse(body.message.content); } catch { parsed = { diagnosis: 'unparseable reply', edits: [] }; }
  return { parsed, raw: body.message.content, ms: Date.now() - started, promptTokens: body.prompt_eval_count ?? null, outputTokens: body.eval_count ?? null };
}

/** Exact match first; otherwise a match that ignores differences in whitespace. Must be unique either way. */
function locate(text, find) {
  const first = text.indexOf(find);
  if (first >= 0) return text.indexOf(find, first + 1) >= 0 ? null : { start: first, end: first + find.length };
  const tokens = find.trim().split(/\s+/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (tokens.length === 0 || tokens[0] === '') return null;
  const matches = [...text.matchAll(new RegExp(tokens.join('\\s*'), 'g'))];
  return matches.length === 1 ? { start: matches[0].index, end: matches[0].index + matches[0][0].length } : null;
}
function applyEdits(appDir, files, edits) {
  let applied = 0; let rejected = 0;
  for (const edit of Array.isArray(edits) ? edits : []) {
    const file = String(edit?.file ?? '').replace(/^.*?(src\/)/, '$1');
    if (!files.includes(file) || typeof edit.find !== 'string' || typeof edit.replace !== 'string' || edit.find.length === 0) { rejected += 1; continue; }
    const path = join(appDir, file);
    const text = readFileSync(path, 'utf8');
    const span = locate(text, edit.find);
    if (!span) { rejected += 1; continue; }
    writeFileSync(path, text.slice(0, span.start) + edit.replace + text.slice(span.end));
    applied += 1;
  }
  return { applied, rejected };
}

const revision = (await run('git', ['rev-parse', 'HEAD'], root)).stdout.trim();
const browser = await chromium.launch();
try {
  for (const fixtureId of fixtureIds) {
    const pair = join(pairsDir, fixtureId);
    if (!existsSync(join(pair, 'receipt.json'))) {
      rmSync(pair, { recursive: true, force: true });
      mkdirSync(dirname(pair), { recursive: true });
      const prepared = await bench('prepare-pair', '.', '--fixture', fixtureId, '--out', pair, '--source-revision', revision, '--detector-revision', revision, '--ordinary-port', String(await freePort()), '--assisted-port', String(await freePort()));
      if (prepared.code !== 0) { console.error(`prepare ${fixtureId} failed: ${prepared.stderr}`); continue; }
    }
    if (args['prepare-only']) { console.log(`prepared ${fixtureId}`); continue; }
    const subject = join(pair, 'ordinary');
    const task = readFileSync(join(subject, 'TASK.md'), 'utf8').replace(/\nhttp:\/\/127\.0\.0\.1:PORT\//, '');
    for (const arm of arms) for (const seed of seeds) {
      const runId = `${fixtureId}--${arm}--s${seed}`;
      if (existsSync(ledger) && readFileSync(ledger, 'utf8').includes(`"runId":"${runId}"`)) continue;
      const work = servable(subject, join(outDir, 'work', model.replace(/[^a-z0-9.]+/gi, '_'), runId));
      const { dir: appDir } = appDirOf(work);
      const files = editableFiles(appDir);
      const history = []; const turns = [];
      const messages = [{ role: 'system', content: system }];
      for (let round = 0; round < rounds; round += 1) {
        const { server, origin } = await serve(work);
        let evidence;
        try {
          const aria = await ariaEvidence(browser, `${origin}/`);
          evidence = arm === 'assisted' ? `${aria}\n\n${await anwcEvidence(`${origin}/`)}` : aria;
        } finally { await server.close(); }
        const current = files.map((path) => ({ path, text: readFileSync(join(appDir, path), 'utf8') }));
        const reply = await ask([...messages, { role: 'user', content: userPrompt(task, current, evidence, history) }], seed);
        const edits = Array.isArray(reply.parsed.edits) ? reply.parsed.edits : [];
        const result = applyEdits(appDir, files, edits);
        history.push({ diagnosis: String(reply.parsed.diagnosis ?? '').slice(0, 300), ...result });
        turns.push({ round, evidenceChars: evidence.length, ms: reply.ms, promptTokens: reply.promptTokens, outputTokens: reply.outputTokens, diagnosis: history.at(-1).diagnosis, edits: edits.length, ...result });
        if (edits.length === 0) break;
      }
      // The grader refuses symbolic links (the node_modules junction), and installs its own copy anyway.
      if (existsSync(join(work, 'node_modules'))) rmdirSync(join(work, 'node_modules'));
      const gradeFile = join(outDir, 'grades', model.replace(/[^a-z0-9.]+/gi, '_'), `${runId}.json`);
      rmSync(gradeFile, { force: true });
      mkdirSync(dirname(gradeFile), { recursive: true });
      const graded = await bench('grade', '--receipt', join(pair, 'receipt.json'), '--subject', work, '--condition', 'ordinary', '--port', String(await freePort()), '--output', gradeFile);
      let grade = { status: 'infrastructure-failed', repairVerified: false, checks: [] };
      try { grade = JSON.parse(readFileSync(gradeFile, 'utf8')); } catch { grade.error = graded.stderr.slice(-400); }
      const row = { runId, model, fixtureId, arm, seed, temperature, rounds: turns.length, status: grade.status, repairVerified: grade.repairVerified, failedChecks: grade.checks.filter((c) => c.status !== 'pass').map((c) => `${c.id}@${c.viewport.width}`), turns, revision, at: new Date().toISOString() };
      appendFileSync(ledger, `${JSON.stringify(row)}\n`);
      console.log(`${runId}: ${grade.status}${grade.repairVerified ? ' (verified)' : ''} [${turns.map((t) => `${t.applied}/${t.edits}`).join(' ')}] ${Math.round(turns.reduce((s, t) => s + t.ms, 0) / 1000)}s`);
    }
  }
} finally { await browser.close(); }
