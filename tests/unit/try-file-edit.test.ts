import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { applyTryEditOnDisk } from '../../packages/cli/src/try-file-edit.js';

const root = resolve(import.meta.dirname, '../..');

describe('applyTryEditOnDisk', () => {
  test('rewrites band-clip CSS the oracle expects', () => {
    mkdirSync(join(root, 'artifacts'), { recursive: true });
    const dir = mkdtempSync(join(root, 'artifacts', 'try-file-edit-'));
    cpSync(join(root, 'examples/tools-lab'), join(dir, 'examples', 'tools-lab'), { recursive: true });
    try {
      applyTryEditOnDisk(dir, 'css:"examples/tools-lab/src/styles.css:28 white-space: normal"');
      const css = readFileSync(join(dir, 'examples/tools-lab/src/styles.css'), 'utf8');
      expect(css).toContain('white-space: normal');
      applyTryEditOnDisk(dir, 'css-off:examples/tools-lab/src/styles.css:27');
      expect(readFileSync(join(dir, 'examples/tools-lab/src/styles.css'), 'utf8')).toMatch(/\.band \.tier \{ \}/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});