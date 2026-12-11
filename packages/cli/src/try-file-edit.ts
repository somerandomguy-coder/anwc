import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseTryEdit } from './try.js';

function readLines(root: string, rel: string): { file: string; lines: string[] } {
  const file = resolve(root, rel);
  return { file, lines: readFileSync(file, 'utf8').split(/\r?\n/) };
}

function writeLines(file: string, lines: string[]): void {
  writeFileSync(file, lines.join('\n'));
}

/** Apply one `anwc try --edit` to sources under `root` (paths match the live repo, e.g. `examples/tools-lab/...`). */
export function applyTryEditOnDisk(root: string, editRaw: string): void {
  const edit = parseTryEdit(editRaw);
  if (edit.kind === 'css') {
    const match = edit.raw.match(/^css:"([^"]+):(\d+)\s+([^"]+)"$/)!;
    const { file, lines } = readLines(root, match[1]!);
    const lineIndex = Number(match[2]) - 1;
    const declaration = match[3]!;
    const declMatch = declaration.match(/^([\w-]+)\s*:\s*(.+)$/);
    const ruleLine = lines[lineIndex] ?? '';
    if (!declMatch) throw new Error(`Expected decl at ${match[1]}:${match[2]}`);
    const [, prop, value] = declMatch;
    lines[lineIndex] = ruleLine.replace(new RegExp(`(${prop})\\s*:\\s*[^;]+`), `$1: ${value}`);
    writeLines(file, lines);
    return;
  }
  if (edit.kind === 'css-off') {
    const match = edit.raw.match(/^css-off:([^:]+):(\d+)$/)!;
    const { file, lines } = readLines(root, match[1]!);
    const lineIndex = Number(match[2]) - 1;
    const ruleLine = lines[lineIndex] ?? '';
    const single = ruleLine.match(/^(\s*[^{]+)\{\s*([\w-]+)\s*:\s*[^;]+;?\s*\}\s*$/);
    if (!single) throw new Error(`css-off expects one declaration on ${match[1]}:${match[2]}`);
    lines[lineIndex] = `${single[1]!.trim()} { }`;
    writeLines(file, lines);
    return;
  }
  if (edit.kind === 'add-css') {
    const match = edit.raw.match(/^add-css:"([^"]+)"$/)!;
    const { file, lines } = readLines(root, 'examples/tools-lab/src/styles.css');
    writeLines(file, [...lines, match[1]!]);
    return;
  }
  if (edit.kind === 'class-off') {
    const match = edit.raw.match(/^class-off:([^:]+):(\d+)\s+(\S+)$/)!;
    const className = match[3]!;
    const { file, lines } = readLines(root, match[1]!);
    const lineIndex = Number(match[2]) - 1;
    const line = lines[lineIndex] ?? '';
    if (line.includes(`broken ? '${className}'`)) {
      lines[lineIndex] = line.replace(new RegExp(`\\$\\{broken \\? '${className}' : ''\\}`), "''");
    } else if (line.includes(`className={broken ? 'nowrap-util' : ''}`) && className === 'nowrap-util') {
      lines[lineIndex] = line.replace(/className=\{broken \? 'nowrap-util' : ''\}/, "className=''");
    } else {
      lines[lineIndex] = line.replace(new RegExp(`\\b${className}\\b`, 'g'), '').replace(/\s+/g, ' ').trimEnd();
    }
    writeLines(file, lines);
    return;
  }
  throw new Error(`applyTryEditOnDisk does not handle ${edit.kind}`);
}