import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';

const browserDir = fileURLToPath(new URL('../browser', import.meta.url));

describe('browser specs avoid hard-coded example ports', () => {
  test('no 127.0.0.1:41xx literals outside tests/browser/ports.ts', () => {
    const allow = new Set(['ports.ts']);
    const literal = /127\.0\.0\.1:41\d{2}/;
    const offenders: string[] = [];
    for (const name of readdirSync(browserDir)) {
      if (!name.endsWith('.ts') || allow.has(name)) continue;
      const text = readFileSync(join(browserDir, name), 'utf8');
      if (literal.test(text)) offenders.push(name);
    }
    expect(offenders, `use tests/browser/ports.ts helpers: ${offenders.join(', ')}`).toEqual([]);
  });
});