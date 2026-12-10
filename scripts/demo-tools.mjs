// Tools demo: explain, sweep, align and capacity on the seeded tools lab (examples/tools-lab), each next to
// its healthy control. Starts its own dev server; nothing is edited.
//   npm run demo:tools              all three
//   npm run demo:explain            why a button is covered, and which CSS change would work
//   npm run demo:sweep              the exact widths where a layout bug starts and stops
//   npm run demo:align              near-misses: 3 px off, a 4 px short gap
// Add -- --step to wait for Enter between steps. Exit 0 only when every broken case shows its
// planted defect and every healthy control shows none.
import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createServer } from 'vite';

const root = resolve(import.meta.dirname, '..');
const app = join(root, 'examples', 'tools-lab');
const step = process.argv.includes('--step');
const which = process.argv.slice(2).find((arg) => ['explain', 'sweep', 'align', 'blame', 'capacity', 'try', 'contract', 'all'].includes(arg)) ?? 'all';

function anwc(...args) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', join(root, 'packages/cli/src/main.ts'), ...args], { cwd: root });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolveRun({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}

async function heading(text) {
  if (step) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question('\nPress Enter to continue ');
    rl.close();
  }
  console.log(`\n${text}\n${'-'.repeat(text.length)}`);
}

async function json(...args) {
  const { stdout, stderr } = await anwc(...args, '--format', 'json');
  const envelope = JSON.parse(stdout);
  if (!envelope.ok) throw new Error(`anwc ${args[0]} failed: ${envelope.error.message}\n${stderr}`);
  return envelope.data;
}

const failures = [];
function expect(condition, message) {
  if (!condition) failures.push(message);
}

const server = await createServer({ root: app, configFile: join(app, 'vite.config.ts'), logLevel: 'error', server: { host: '127.0.0.1', port: 0 } });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;

try {
  if (which === 'explain' || which === 'all') {
    await heading('1. explain: why is "Pay now" covered, and which fix would work?');
    const url = `${base}/?case=stacking-trap`;
    const shown = await anwc('explain', url, '--viewport', '1024x768');
    console.log(shown.stdout);
    const broken = await json('explain', url, '--viewport', '1024x768');
    const outcomes = Object.fromEntries((broken.explanations[0]?.whatIfs ?? []).map((whatIf) => [whatIf.id, whatIf.outcome]));
    expect(broken.summary.explained === 1, 'explain: the planted covered button was not explained');
    expect(outcomes['target-z-index'] === 'still-blocked' && outcomes['target-context-z-index'] === 'unblocked', 'explain: the measured what-ifs did not show the trap');
    const healthy = await json('explain', `${url}&variant=healthy`, '--viewport', '1024x768');
    console.log(`\nHealthy control: ${healthy.summary.pointerFindings} pointer findings.`);
    expect(healthy.summary.pointerFindings === 0, 'explain: the healthy control has a pointer finding');
  }

  if (which === 'sweep' || which === 'all') {
    await heading('2. sweep: at which exact widths does the plan card break?');
    const url = `${base}/?case=band-clip`;
    const shown = await anwc('sweep', url, '--from', '480', '--to', '1100');
    console.log(shown.stdout.split('\n').slice(0, 9).join('\n'));
    console.log('  ... (full list: same command)');
    const broken = await json('sweep', url, '--from', '480', '--to', '1100');
    const clipped = broken.findings.find((finding) => finding.code === 'CLIPPED_BY_ANCESTOR' && finding.target.selector.includes('team-annual'));
    expect(clipped?.ranges[0]?.from === 641 && clipped.ranges[0].start.breakpoint?.query === '(max-width: 640px)', 'sweep: the band did not start at the 640px media query');
    const healthy = await json('sweep', `${url}&variant=healthy`, '--from', '480', '--to', '1100');
    console.log(`\nHealthy control: ${healthy.summary.findings} findings across ${healthy.summary.captures} widths.`);
    expect(healthy.summary.findings === 0, 'sweep: the healthy control has findings');

    await heading('2b. sweep --axis scroll: when is Save blocked by the sticky header?');
    const sticky = `${base}/?case=sticky`;
  const scrollBroken = await json('sweep', sticky, '--axis', 'scroll', '--width', '390', '--height', '700', '--step', '48');
    const blocked = scrollBroken.findings.find((finding) => (finding.code === 'POINTER_BLOCKED_AT_SAMPLES' || finding.code === 'POINTER_PARTIALLY_BLOCKED') && finding.target.selector.includes('save-form'));
    expect(blocked?.ranges?.[0]?.from < blocked?.ranges?.[0]?.to, 'sweep scroll: Save was not blocked over a scroll band');
    const scrollHealthy = await json('sweep', `${sticky}&variant=healthy`, '--axis', 'scroll', '--width', '390', '--height', '700');
    expect(!scrollHealthy.findings.some((finding) => finding.code.startsWith('POINTER_')), 'sweep scroll: the healthy control has pointer findings');

    await heading('2c. sweep --axis text-scale: from which root font-size does the nav clip?');
    const scaleUrl = `${base}/?case=text-scale`;
    const scaleBroken = await json('sweep', scaleUrl, '--axis', 'text-scale', '--width', '360', '--from', '100', '--to', '200', '--step', '8');
    const textClip = scaleBroken.findings.find((finding) => finding.code === 'TEXT_CLIPPED' && finding.target.label === 'Docs');
    expect(textClip?.ranges?.[0]?.from >= 112, 'sweep text-scale: Docs text clip did not start at the seeded percent');
    const scaleHealthy = await json('sweep', `${scaleUrl}&variant=healthy`, '--axis', 'text-scale', '--from', '100', '--to', '200');
    expect(scaleHealthy.summary.findings === 0, 'sweep text-scale: the healthy control has findings');
  }

  if (which === 'blame' || which === 'all') {
    await heading('4. blame: which CSS lines cause the clip?');
    const url = `${base}/?case=blame`;
    const shown = await anwc('blame', url, '--viewport', '240x700', '--key', 'pro-annual');
    console.log(shown.stdout);
    const broken = await json('blame', url, '--viewport', '240x700', '--key', 'pro-annual');
    const report = broken.reports.find((entry) => entry.code === 'CLIPPED_BY_ANCESTOR');
    expect(report?.decisive.length >= 2, 'blame: expected at least two decisive causes (nowrap + overflow)');
    expect(report?.contributing.length >= 1, 'blame: expected a contributing padding declaration');
    const healthy = await json('blame', `${url}&variant=healthy`, '--viewport', '240x700');
    expect(healthy.summary.findings === 0, 'blame: the healthy control should have no actionable findings');
  }

  if (which === 'capacity' || which === 'all') {
    await heading('5. capacity: how many characters fit before the layout breaks?');
    const url = `${base}/?case=capacity`;
    const shown = await anwc('capacity', url, '--widths', '390,768', '--key', 'capacity-cta');
    console.log(shown.stdout);
    const broken = await json('capacity', url, '--widths', '390,768', '--key', 'capacity-cta');
    const at390 = broken.results[0]?.byWidth.find((entry) => entry.width === 390);
    expect(at390?.status === 'known' && at390.alreadyOver, 'capacity: the planted CTA should already be over at 390 px');
    const healthy = await json('capacity', `${url}&variant=healthy&len=30`, '--widths', '390,768', '--key', 'capacity-cta');
    const healthy390 = healthy.results[0]?.byWidth.find((entry) => entry.width === 390);
    expect(healthy390?.status !== 'known' || !healthy390.alreadyOver, 'capacity: the healthy control should not already be over its limit at 390 px');
  }

  if (which === 'contract' || which === 'all') {
    await heading('6. contract: learn layout relations, then catch the band defect');
    const url = `${base}/?case=band-clip&variant=healthy`;
    const contractPath = join(root, 'artifacts', 'demo', 'tools-lab-band-clip.contract');
    const learned = await json('contract', 'learn', url, '--output', contractPath, '--from', '480', '--to', '1100', '--step', '32');
    expect(learned.summary.relations > 0, 'contract learn: expected relations on the healthy band');
    const clean = await json('contract', 'check', url, contractPath, '--from', '480', '--to', '1100', '--step', '32');
    expect(clean.summary.broken === 0, `contract check healthy: ${clean.summary.broken} broken`);
    const regressed = await json('contract', 'check', `${base}/?case=band-clip`, contractPath, '--from', '480', '--to', '1100', '--step', '32');
    expect(regressed.summary.broken >= 1, 'contract check broken: expected at least one broken relation');
    console.log(`Learned ${learned.summary.relations} relations; broken build broke ${regressed.summary.broken}.`);
  }

  if (which === 'try' || which === 'all') {
    await heading('7. try: what would each fix do across widths?');
    const url = `${base}/?case=band-clip`;
    const nowrap = await json('try', url, '--edit', 'css:"examples/tools-lab/src/styles.css:28 white-space: normal"', '--from', '480', '--to', '1100');
    const overflow = await json('try', url, '--edit', 'css:"examples/tools-lab/src/styles.css:27 overflow: visible"', '--from', '480', '--to', '1100');
    const nowrapClip = nowrap.resolved.find((entry) => entry.code === 'CLIPPED_BY_ANCESTOR');
    expect(Boolean(nowrapClip), 'try: nowrap fix should resolve the clip');
    expect(nowrap.introduced.length === 0, 'try: nowrap fix should introduce nothing');
    expect(overflow.introduced.some((entry) => entry.code === 'HORIZONTAL_OVERFLOW'), 'try: overflow visible should introduce horizontal overflow');
    console.log(`nowrap fix: ${nowrap.summary.resolved} resolved, ${nowrap.summary.introduced} introduced; overflow visible: ${overflow.summary.introduced} introduced.`);
  }

  if (which === 'align' || which === 'all') {
    await heading('3. align: what is almost, but not quite, aligned?');
    const url = `${base}/?case=near-miss`;
    const shown = await anwc('align', url, '--viewport', '1024x768');
    console.log(shown.stdout);
    const broken = await json('align', url, '--viewport', '1024x768');
    expect(broken.nearMisses.length === 3, `align: expected the 3 planted near-misses, got ${broken.nearMisses.length}`);
    const healthy = await json('align', `${url}&variant=healthy`, '--viewport', '1024x768');
    console.log(`\nHealthy control: ${healthy.nearMisses.length} near-misses.`);
    expect(healthy.nearMisses.length === 0, 'align: the healthy control has near-misses');
  }
} finally {
  await server.close();
}

if (failures.length > 0) {
  console.error(`\nDEMO FAILED:\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log('\nDemo passed: every planted defect was found and every healthy control was clean.');
