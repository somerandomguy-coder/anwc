import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { ENVELOPE_COMMANDS, envelopeSchema } from '@anwc/protocol';
import { MCP_TOOLS, SKILL_TOPICS, argumentsFor, createMcpHandler, inputSchemaFor, readSkill, run } from '../../packages/cli/src/index.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

async function cli(...args: string[]) {
  const stdout: string[] = []; const stderr: string[] = [];
  const exit = await run(args, { stdout: (m) => stdout.push(m), stderr: (m) => stderr.push(m) });
  return { exit, stdout: stdout.join(''), stderr: stderr.join('') };
}

describe('anwc skills (P06)', () => {
  test('skills get prints the bundled file byte for byte, for every topic', async () => {
    for (const topic of SKILL_TOPICS) {
      const file = topic === 'anwc' ? 'packages/cli/skills/anwc/SKILL.md' : `packages/cli/skills/anwc/references/${topic}.md`;
      const { exit, stdout } = await cli('skills', 'get', ...(topic === 'anwc' ? [] : [topic]));
      expect(exit).toBe(0);
      expect(stdout).toBe(readFileSync(`${root}${file}`, 'utf8'));
    }
  });

  test('the skill names only commands that exist, and every reference it points to exists', async () => {
    const commands = new Set<string>(ENVELOPE_COMMANDS.filter((c) => c !== 'unknown'));
    let total = 0;
    for (const topic of SKILL_TOPICS) {
      const { text } = await readSkill(topic);
      const named = [...text.matchAll(/\banwc ([a-z][a-z-]*)/g)].map((m) => m[1]!);
      total += named.length;
      for (const name of named) expect(commands.has(name), `${topic} names 'anwc ${name}'`).toBe(true);
      for (const [, ref] of text.matchAll(/anwc skills get ([a-z]+)/g)) expect(SKILL_TOPICS as readonly string[]).toContain(ref);
    }
    expect(total).toBeGreaterThan(10);
  });

  test('json form is an envelope with the version; unknown topics are usage errors', async () => {
    const ok = await cli('skills', 'get', 'tools', '--format', 'json');
    const envelope = envelopeSchema.parse(JSON.parse(ok.stdout)) as { ok: true; data: { topic: string; version: string; text: string } };
    expect(envelope.data).toMatchObject({ topic: 'tools' });
    expect(envelope.data.version).toMatch(/^\d+\.\d+\.\d+/);
    expect((await cli('skills', 'get', 'nope')).exit).toBe(2);
    expect((await cli('skills')).exit).toBe(2);
  });

  test('--help lists every command and --version prints the package version', async () => {
    const help = await cli('--help');
    expect(help.exit).toBe(0);
    for (const command of ENVELOPE_COMMANDS.filter((c) => c !== 'unknown')) expect(help.stdout).toContain(`  ${command}`);
    const version = JSON.parse(readFileSync(`${root}packages/cli/package.json`, 'utf8')).version as string;
    expect((await cli('--version')).stdout.trim()).toBe(version);
    const sweep = await cli('sweep', '--help');
    expect(sweep).toMatchObject({ exit: 0 });
    expect(sweep.stdout).toContain('--axis');
    expect((await cli()).exit).toBe(2);
  });
});

describe('anwc mcp (P07)', () => {
  /** The usage text each command prints when called without arguments: the CLI parser's own list. */
  async function usageOf(command: readonly string[]): Promise<string> {
    const { stdout, stderr } = await cli(command[0]!);
    return `${stdout}${stderr}`;
  }

  test('drift: every tool flag appears in its command usage, and every tool maps to a real command', async () => {
    for (const tool of MCP_TOOLS) {
      expect(ENVELOPE_COMMANDS as readonly string[]).toContain(tool.command[0]);
      const usage = await usageOf(tool.command);
      for (const param of tool.params.filter((p) => p.flag)) expect(usage, `${tool.name} ${param.flag}`).toContain(param.flag!);
    }
  });

  test('schemas mark required inputs and refuse unknown ones; arguments always ask for JSON', () => {
    const inspect = MCP_TOOLS.find((t) => t.name === 'anwc_inspect')!;
    expect(inputSchemaFor(inspect)).toMatchObject({ required: ['urls'], additionalProperties: false });
    expect(argumentsFor(inspect, { urls: ['http://a/', 'http://b/'], viewport: '390x844', runtimeOnly: true })).toEqual(['inspect', 'http://a/', 'http://b/', '--viewport', '390x844', '--runtime-only', '--format', 'json']);
    const tryTool = MCP_TOOLS.find((t) => t.name === 'anwc_try')!;
    expect(argumentsFor(tryTool, { url: 'http://a/', edit: ['class-off:a.tsx:1 x', 'add-css:.y{}'], from: 320 })).toEqual(['try', 'http://a/', '--edit', 'class-off:a.tsx:1 x', '--edit', 'add-css:.y{}', '--from', '320', '--format', 'json']);
    expect(argumentsFor(MCP_TOOLS.find((t) => t.name === 'anwc_check')!, { manifest: 'm.json', baseline: 'b' })).toEqual(['check', 'm.json', '--baseline', 'b']);
    expect(() => argumentsFor(inspect, {})).toThrow(/required/);
    expect(() => argumentsFor(inspect, { urls: ['x'], shell: 'rm' })).toThrow(/Unknown property/);
    expect(() => argumentsFor(MCP_TOOLS.find((t) => t.name === 'anwc_sweep')!, { url: 'x', axis: 'depth' })).toThrow(/one of/);
  });

  test('handler: tool results are the CLI envelope, a failed gate is not a tool error', async () => {
    const calls: string[][] = [];
    const handle = createMcpHandler({ version: '9.9.9', spawner: async (args) => {
      calls.push(args);
      return { code: 1, stdout: JSON.stringify({ version: '0.1', ok: true, command: 'check', data: { passedAll: false } }), stderr: '' };
    } });
    const answer = await handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'anwc_check', arguments: { manifest: 'm.json' } } }) as { result: { isError: boolean; content: Array<{ text: string }> } };
    expect(calls).toEqual([['check', 'm.json']]);
    expect(answer.result.isError).toBe(false);
    expect(JSON.parse(answer.result.content[0]!.text)).toMatchObject({ ok: true, command: 'check' });
    expect(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await handle({ jsonrpc: '2.0', id: 8, method: 'resources/list' })).toMatchObject({ error: { code: -32601 } });
    expect(await handle({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'anwc_rm' } })).toMatchObject({ error: { code: -32602 } });
  });

  test('protocol: a scripted client over stdio initializes, lists tools and calls two of them', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', `${root}packages/cli/src/main.ts`, 'mcp'], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    const answers = new Map<number, any>();
    let buffer = '';
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, end); buffer = buffer.slice(end + 1); if (line.trim()) { const msg = JSON.parse(line); answers.set(msg.id, msg); } }
    });
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } });
    send({ method: 'notifications/initialized' });
    send({ id: 2, method: 'tools/list' });
    send({ id: 3, method: 'tools/call', params: { name: 'anwc_skills_get', arguments: {} } });
    send({ id: 4, method: 'tools/call', params: { name: 'anwc_diff', arguments: { before: 'missing-a.json', after: 'missing-b.json' } } });
    child.stdin.end();
    const code = await new Promise<number | null>((done) => child.on('close', done));
    expect(code).toBe(0);
    expect(answers.get(1).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { name: 'anwc' }, capabilities: { tools: {} } });
    expect(answers.get(1).result.instructions).toContain('anwc_skills_get');
    expect(answers.get(2).result.tools.map((t: { name: string }) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name));
    expect(answers.get(3).result.content[0].text).toBe(readFileSync(`${root}packages/cli/skills/anwc/SKILL.md`, 'utf8'));
    const diff = answers.get(4).result;
    expect(diff.isError).toBe(true);
    expect(envelopeSchema.parse(JSON.parse(diff.content[0].text))).toMatchObject({ ok: false, command: 'diff', error: { code: 'INVALID_USAGE' } });
  }, 60_000);
});
