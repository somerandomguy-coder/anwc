import { describe, expect, it } from 'vitest';
import { sourceEntryManifest } from '../../packages/benchmark/src/subject.js';

describe('assisted subject package manifests', () => {
  it('point main, types and every export at the TypeScript sources instead of dist', () => {
    const manifest = JSON.parse(sourceEntryManifest(JSON.stringify({
      name: '@anwc/runtime', main: './dist/index.js', types: './dist/index.d.ts',
      exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' }, './browser-entry': { types: './dist/browser-entry.d.ts', import: './dist/browser-entry.js' } },
      files: ['dist']
    })));
    expect(manifest.main).toBe('./src/index.ts');
    expect(manifest.types).toBe('./src/index.ts');
    expect(manifest.exports).toEqual({ '.': { types: './src/index.ts', import: './src/index.ts' }, './browser-entry': { types: './src/browser-entry.ts', import: './src/browser-entry.ts' } });
    expect(manifest.files).toEqual(['dist']);
  });
});
