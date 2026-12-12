import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CliError } from './output.js';

/**
 * The usage skill ships inside the CLI package (`packages/cli/skills/anwc`), so `anwc skills get`
 * always prints the text that matches the installed version. Both `src/` and the bundled `dist/`
 * sit one level below the package root, so the same relative URL works for each.
 */
const skillRoot = new URL('../skills/anwc/', import.meta.url);

export const SKILL_TOPICS = ['anwc', 'verify', 'findings', 'tools'] as const;
export type SkillTopic = typeof SKILL_TOPICS[number];

export interface SkillText { schemaVersion: '0.1'; kind: 'skill'; topic: SkillTopic; file: string; text: string; topics: readonly SkillTopic[] }

function fileFor(topic: SkillTopic): URL {
  return topic === 'anwc' ? new URL('SKILL.md', skillRoot) : new URL(`references/${topic}.md`, skillRoot);
}

export function parseSkillsArguments(arguments_: readonly string[]): { action: 'get' | 'list'; topic: SkillTopic; format: 'text' | 'json' } {
  const rest = arguments_.slice(1);
  const formatIndex = rest.indexOf('--format');
  const format = formatIndex >= 0 ? rest[formatIndex + 1] : 'text';
  if (format !== 'text' && format !== 'json') throw new CliError('INVALID_USAGE', `Unknown --format '${format}'.`, 'USAGE', { hint: 'Use --format text or --format json.' });
  const positional = rest.filter((value, index) => !value.startsWith('--') && rest[index - 1] !== '--format');
  const unknown = rest.find((value, index) => value.startsWith('--') && value !== '--format' && rest[index - 1] !== '--format');
  if (unknown) throw new CliError('INVALID_USAGE', `Unknown option '${unknown}'.`, 'USAGE', { hint: "Run 'anwc skills get [topic]' or 'anwc skills list'." });
  const [action, topic = 'anwc', extra] = positional;
  if ((action !== 'get' && action !== 'list') || extra !== undefined || (action === 'list' && positional.length > 1)) {
    throw new CliError('INVALID_USAGE', 'Usage: anwc skills get [anwc|verify|findings|tools] | anwc skills list', 'USAGE', { hint: "Run 'anwc skills get' first; it says which reference to load and when." });
  }
  if (!(SKILL_TOPICS as readonly string[]).includes(topic)) {
    throw new CliError('INVALID_USAGE', `Unknown skill topic '${topic}'.`, 'USAGE', { hint: `Topics: ${SKILL_TOPICS.join(', ')}.` });
  }
  return { action, topic: topic as SkillTopic, format };
}

export async function readSkill(topic: SkillTopic): Promise<SkillText> {
  const url = fileFor(topic);
  const text = await readFile(url, 'utf8');
  return { schemaVersion: '0.1', kind: 'skill', topic, file: fileURLToPath(url), text, topics: SKILL_TOPICS };
}

export function formatSkillList(): string {
  return [
    'ANWC skill topics (print one with: anwc skills get TOPIC)',
    '  anwc      the loop, the rules, and when to load each reference (start here)',
    '  verify    prove a repair with a state manifest and check --baseline',
    '  findings  the nine finding codes and their usual causes',
    '  tools     explain, blame, sweep, try, capacity, contract, align'
  ].join('\n');
}
