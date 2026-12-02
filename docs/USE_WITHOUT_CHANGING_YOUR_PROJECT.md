# Use ANWC without changing your project

How to try ANWC on an existing or company React/Vite app so nothing your teammates pull changes, and exactly what ANWC does and doesn't touch. Tested on 2026-12-03 against a stand-in app with its own git repository (details at the end).

## Why this matters

ANWC isn't published to npm yet. Installing it the usual way puts a path to a `.tgz` file on *your* disk into `package.json`, and an `import` of `@anwc/vite-plugin` into `vite.config.ts`. Anyone who pulls that gets a failing `npm install` or `npm run dev`. The recipe below avoids both.

## What ANWC touches

| Question | Answer | Where to check |
| --- | --- | --- |
| Does it change my source files? | No. The Vite plugin transforms code in memory while the dev server runs; the plugin and the compiler never write to disk. | `packages/vite-plugin/src`, `packages/compiler/src` |
| Does anything reach production? | No. The plugin only works in development; a production build has no source stamps and no ANWC runtime. In the test below, the built JavaScript contained neither `data-anwc-site` nor `__ANWC__`. | `options.mode === 'production'` in `packages/compiler/src/index.ts` |
| Does it send data anywhere? | ANWC's packages make no network calls of their own and have no telemetry. They open only the URL you give them (usually your local dev server); the page itself may make its own requests, as it would in any browser. Installing Chromium (`npx playwright install chromium`) downloads it once. | search the packages for `fetch(` and `https://` |
| What does it write? | Only what you ask for: `--output` files and `check`'s output folder. Captures contain page text, URLs and source file paths, so treat them as confidential and keep them out of commits. | `packages/cli/src/index.ts`, `packages/cli/src/runner.ts` |
| Do I need to annotate my code? | No. Five of the nine checks work on unannotated code: covered or partly covered controls, clipping, cut-off text and horizontal overflow. The `data-anwc-*` hints add the other four, and they are a visible change to shared code, so leave them out when you want zero footprint. | [CONCEPTS](CONCEPTS.md) |

## The recipe (works today)

From a clone of ANWC, build the packages once:

```bash
npm ci
npm run build
npm run pack:packages
```

Then, in your app's folder:

**1. Install ANWC without recording it.** `--no-save` leaves `package.json` and the lockfile untouched:

```bash
npm install --no-save /path/to/anwc/dist/packages/*.tgz
npx playwright install chromium
```

**2. Add a private config next to your own.** It reuses your `vite.config.ts` unchanged and adds the plugin, which runs before React's on its own:

```ts
// vite.anwc.config.ts: local only, never commit
import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';
import { anwc } from '@anwc/vite-plugin';

export default mergeConfig(base, defineConfig({ plugins: [anwc()] }));
```

If your `vite.config.ts` exports a function instead of an object, call it first, for example `base({ command: 'serve', mode: 'development' })`.

**3. Hide your local files from git, privately.** `.git/info/exclude` works like `.gitignore` but is never committed:

```bash
printf 'vite.anwc.config.ts\nanwc-artifacts/\n' >> .git/info/exclude
```

**4. Run your app with ANWC and inspect it:**

```bash
npx vite --config vite.anwc.config.ts --host 127.0.0.1 --port 5190 --strictPort
npx anwc inspect "http://127.0.0.1:5190/" --viewport 390x844 --format text
```

Keep outputs in `anwc-artifacts/`, for example `--output anwc-artifacts/report.json`.

**5. Check nothing leaked:** `git status` should list nothing from ANWC.

**Things to know:**
- A plain `npm install`, or switching branches and reinstalling, removes `--no-save` packages. Run step 1 again afterwards.
- Your normal `npm run dev` and `vite build` are unaffected; only the `--config vite.anwc.config.ts` command uses ANWC.
- Check your employer's rules before running unpublished tools on company code.

## Tested on 2026-12-03

A stand-in app (`react` 19, `vite` 6.4.6, `@vitejs/plugin-react` 4.3.4, its own git repository with a committed lockfile) and tarballs packed from `main` at `a1fae06`:

- after steps 1–3, `git status --short` and `git diff --stat` printed nothing;
- `inspect` at 390×844 reported `POINTER_BLOCKED_AT_SAMPLES` on a button covered by a fully transparent layer, with its source line `src/main.tsx:5:7`;
- after the run, `git status --short` still printed nothing;
- `vite build` with the app's own config succeeded, and no built JavaScript file contained `data-anwc-site` or `__ANWC__`;
- a plain `npm install` removed `@anwc/vite-plugin` and left `git status` clean.

Windows 11 and Node 24.18 only; macOS and Linux were not tried for this recipe.

## Proposed, not built yet

These would make the recipe unnecessary or more trustworthy. They're recorded here for when work on them starts.

1. **`anwc dev <app folder>`:** ANWC starts the app's own dev server through Vite's API, adding its plugin in memory only. No private config file, no exclude entry; stop the command and nothing remains.
2. **A tested no-network guarantee:** run the demos in CI with outbound network blocked, so "nothing leaves your machine" is checked on every push rather than stated.
3. **Hints outside the source:** let `data-anwc-*` intent live in a separate local file keyed by selector or source line, so even the four intent-based checks need no change to shared code.
4. **Publishing with provenance:** when ANWC goes public, publish to npm with provenance, linking each package to the commit and CI run that built it, and add a `SECURITY.md` for reporting problems. Then a normal dev-dependency install is safe for teams.
