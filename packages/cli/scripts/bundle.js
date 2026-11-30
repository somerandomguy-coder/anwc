import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Bundle from source, not from dist/index.js: incremental `tsc --build` does not re-emit an
// unchanged index.js, so bundling the previous output in place would keep stale copies of
// every module it inlined.
await build({
  entryPoints: [join(root, 'src/index.ts')],
  outfile: join(root, 'dist/index.js'),
  allowOverwrite: true,
  bundle: true,
  format: 'esm',
  platform: 'node',
  external: [
    '@anwc/protocol',
    '@anwc/diagnostics',
    '@anwc/runtime',
    'playwright',
    'esbuild'
  ]
});
