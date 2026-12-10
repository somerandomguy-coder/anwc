import type { ContractElementRef, LayoutContract, LayoutContractLine } from './contract.js';
import type { contractWidthRangeSchema } from './contract.js';
import type { z } from 'zod';

type ContractWidthRange = z.infer<typeof contractWidthRangeSchema>;
import { layoutContractSchema } from './contract.js';
import type { SourceRef } from './schema.js';

const RANGE_RE = /^(\d+)(?:\u2013|-)(\d+)$/;

export function formatWidthRange(range: ContractWidthRange): string {
  return `${range.from}\u2013${range.to}`;
}

function parseWidthRange(token: string): ContractWidthRange {
  const match = token.trim().match(RANGE_RE);
  if (!match) throw new Error(`Expected width range like 320\u20131440, got ${JSON.stringify(token)}`);
  const from = Number(match[1]);
  const to = Number(match[2]);
  if (from > to) throw new Error(`Width range from ${from} to ${to} is inverted`);
  return { from, to };
}

function basename(file: string): string {
  const slash = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'));
  return slash >= 0 ? file.slice(slash + 1) : file;
}

/** Compact site line for reviewable contract files: `button main.tsx:27:7`. */
export function formatContractElement(ref: ContractElementRef, quotedLabel = false): string {
  const file = basename(ref.source.file);
  const loc = `${file}:${ref.source.line}:${ref.source.column}`;
  const tag = ref.tag.startsWith('.') ? ref.tag : ref.tag;
  const key = ref.semanticKey ? `[${ref.semanticKey}] ` : '';
  if (quotedLabel && ref.label) return `${key}${tag} "${ref.label.trim()}"  ${loc}`;
  return `${key}${tag} ${loc}`;
}

function parseSourceToken(token: string): { tag: string; label: string; source: SourceRef; semanticKey: string | null } {
  const keyed = token.match(/^\[([^\]]+)\]\s+(.+)$/);
  if (keyed) {
    const inner = parseSourceToken(keyed[2]!);
    return { ...inner, semanticKey: keyed[1]! };
  }
  const quoted = token.match(/^(\S+)\s+"([^"]+)"\s+(\S+:\d+:\d+)$/);
  if (quoted) {
    const [, tag, label, loc] = quoted;
    const source = parseSourceLoc(loc!, tag!);
    return { tag: tag!, label: label!, source, semanticKey: null };
  }
  const plain = token.match(/^(\S+)\s+(\S+:\d+:\d+)(?:\s+×(\d+))?$/);
  if (plain) {
    const [, tag, loc] = plain;
    const source = parseSourceLoc(loc!, tag!);
    return { tag: tag!.replace(/^\./, ''), label: '', source, semanticKey: null };
  }
  throw new Error(`Unrecognized element ${JSON.stringify(token)}`);
}

function parseSourceLoc(loc: string, tag: string): SourceRef {
  const match = loc.match(/^([^:]+):(\d+):(\d+)$/);
  if (!match) throw new Error(`Expected file:line:column, got ${JSON.stringify(loc)}`);
  return {
    siteId: `learned:${match[1]}:${match[2]}:${match[3]}`,
    file: match[1]!.replace(/\\/g, '/'),
    line: Number(match[2]),
    column: Number(match[3]),
    tag: tag.replace(/^\./, '')
  };
}

export function formatContractLine(line: LayoutContractLine): string {
  const range = formatWidthRange(line.range);
  const subjects = [...line.subjects];
  let body = '';
  if (line.kind === 'inside') {
    const child = subjects[0]!;
    const parent = line.parent!;
    body = `${formatContractElement(child)}  in  .${parent.tag} ${basename(parent.source.file)}:${parent.source.line}:${parent.source.column}`;
  } else if (line.kind === 'stays-reachable' && subjects[0]!.label) {
    body = `${formatContractElement(subjects[0]!, true)}`;
  } else if ((line.kind === 'equal-width' || line.kind === 'equal-gap') && subjects[0]!.instanceCount) {
    const ref = subjects[0]!;
    body = `.${ref.tag} ${basename(ref.source.file)}:${ref.source.line}:${ref.source.column} ×${ref.instanceCount}`;
  } else if (line.subjects.length === 2 && line.kind === 'no-overlap') {
    body = `${formatContractElement(line.subjects[0]!)}  ${formatContractElement(line.subjects[1]!)}`;
  } else {
    body = subjects.map((ref) => formatContractElement(ref)).join('  ');
  }
  return `${line.kind}  ${body}  ${range}`.replace(/\s+/g, ' ').trim();
}

export function serializeLayoutContract(contract: LayoutContract): string {
  const header = `# layout.contract — learned ${contract.learnedAt.slice(0, 10)} from ${contract.learnedFrom}, ${formatWidthRange(contract.range)} px`;
  const lines = contract.lines.map((line) => formatContractLine(line));
  return `${header}\n${lines.join('\n')}\n`;
}

export function parseContractHeader(text: string): { learnedFrom: string | null; range: ContractWidthRange | null } {
  const header = text.split(/\r?\n/).find((line) => line.startsWith('# layout.contract'));
  if (!header) return { learnedFrom: null, range: null };
  const fromUrl = header.match(/from\s+(\S+?),/);
  const range = header.match(/,\s*(\d+\u2013\d+|\d+-\d+)\s*px/);
  return {
    learnedFrom: fromUrl?.[1] ?? null,
    range: range ? parseWidthRange(range[1]!) : null
  };
}

export function parseLayoutContractText(text: string, meta: Omit<LayoutContract, 'lines'>): LayoutContract {
  const lines: LayoutContractLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const rangeMatch = line.match(/\s(\d+\u2013\d+|\d+-\d+)\s*$/);
    if (!rangeMatch) throw new Error(`Contract line missing width range: ${line}`);
    const range = parseWidthRange(rangeMatch[1]!);
    const head = line.slice(0, rangeMatch.index).trim();
    const space = head.indexOf(' ');
    if (space < 0) throw new Error(`Contract line missing relation kind: ${line}`);
    const kind = head.slice(0, space) as LayoutContractLine['kind'];
    const rest = head.slice(space + 1).trim();
    if (kind === 'inside') {
      const parts = rest.split(/\s+in\s+/);
      if (parts.length !== 2) throw new Error(`inside line needs child in parent: ${line}`);
      const child = parseSourceToken(parts[0]!.trim());
      const parentPart = parts[1]!.trim();
      const parent = parseSourceToken(parentPart.startsWith('.') ? parentPart : `.${parentPart}`);
      lines.push({
        kind,
        subjects: [{ tag: child.tag, label: child.label, source: child.source, semanticKey: child.semanticKey }],
        parent: { tag: parent.tag, label: parent.label, source: parent.source, semanticKey: parent.semanticKey },
        range,
        state: 'default'
      });
      continue;
    }
  if (kind === 'equal-width' || kind === 'equal-gap') {
      const match = rest.match(/^\.?(\S+)\s+(\S+:\d+:\d+)\s+×(\d+)$/);
      if (!match) throw new Error(`Expected .tag file:line:col ×N: ${line}`);
      const parsed = parseSourceToken(`${match[1]} ${match[2]}`);
      lines.push({
        kind,
        subjects: [{ tag: parsed.tag, label: '', source: parsed.source, semanticKey: parsed.semanticKey, instanceCount: Number(match[3]) }],
        range,
        state: 'default'
      });
      continue;
    }
    const tokens = rest.split(/\s{2,}/).filter(Boolean);
    if (tokens.length === 0) throw new Error(`Contract line missing elements: ${line}`);
    lines.push({
      kind,
      subjects: tokens.map((token) => {
        const parsed = parseSourceToken(token);
        return { tag: parsed.tag, label: parsed.label, source: parsed.source, semanticKey: parsed.semanticKey };
      }),
      range,
      state: 'default'
    });
  }
  return layoutContractSchema.parse({ ...meta, lines });
}