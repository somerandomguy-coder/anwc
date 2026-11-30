# Next session: new agent-native tools

A brief for starting a fresh session. Finish the in-flight work first, then start the new-tools prompt below.

## First: finish the in-flight work (logged 2026-11-30)

Three branches were started on 2026-11-30 from `main` at `40f0e27`. All are pushed to GitHub and none is merged.

| Branch | State | What's in it | What's left |
| --- | --- | --- | --- |
| `cleanup/smaller` | **Done and verified** by its agent: typecheck, build, unit 409/409, Playwright 57/57, both demos, doc-drift 5/5 (Windows, Node 24) | One shared recorded-captures JSON instead of two identical 366 KB files; dead studio code removed (knip); shared report escape helpers; CLI bundle built from `src` (fixes stale modules in the bundle); unused root devDependency removed. −17% bytes, −2.5% lines. 9 tests removed: 7 only covered deleted code, 2 duplicated `studio-server.test.ts`. | Merge. Also add `zod` to `packages/cli/package.json` dependencies (the CLI imports it but doesn't declare it). |
| `perf/faster` | **Partly done, last commit unverified** | Committed: `inspect` takes several URLs and a viewport list (`--viewport 390x844,1440x900`, `--concurrency N`) with one browser, `InspectBatch 0.1` in the envelope (PROTOCOL §11); captures transferred as JSON text; Playwright imported only by commands that need a browser; new `tests/unit/inspect-batch.test.ts`. WIP commit: test-suite speedups (`maxConcurrency: 2`, shared setup in `benchmark.test.ts` and `check-baseline.test.ts`, faster benchmark prepare/subject), QUICKSTART and PROTOCOL text. | Run the full suite; produce the before/after timing table (baseline: full Vitest ~250 s, `benchmark.test.ts` ~247 s, `inspect` ~580 ms warm with ~34 ms of capture work); measure N=10 batch captures against 10 separate runs; finish QUICKSTART's "several screen sizes" section; STATUS and HISTORY. |
| `test/properties` | **Mostly written, unverified** | `fast-check` added; `docs/BUG_LEDGER.md` (every fixed bug, with the property that catches it) and `docs/INVARIANTS.md` (invariants with an honest evidence level each); six `tests/unit/*.property.test.ts` files and `tests/browser/geometry.property.spec.ts`; shared arbitraries in `tests/property/`. Fixes for bugs the properties found, see below. | Run the property files, the full suite and the browser spec; check the run counts in INVARIANTS match the tests; finish STATUS, HISTORY and the AGENTS.md links. |

**Bugs the property tests found** (fixed on `test/properties`, not yet verified by a full run):

- **N1 `lineCount`:** one line of mixed font sizes (a large `$9` inside smaller text) counted as 2 lines, giving a false `TEXT_LINE_BUDGET_EXCEEDED`.
- **N2 clip box under CSS `zoom`:** a rounded `clientLeft` was taken for a left scrollbar, so 14 of 40 generated zoomed scrollers were falsely `CLIPPED_BY_ANCESTOR`.
- **N3 `diff`:** comparing a capture with an unchanged re-capture reported `new_finding` and `regressions-introduced` when the target had no author key and no source (every `--runtime-only` capture).
- **N4 agent text:** Unicode line breaks such as NEL (U+0085) in page text could start a new line in text reports and the studio agent brief, breaking the "untrusted text stays on one quoted line" rule.
- **N5, N6:** doc drift. STATUS and README said a disabled target is `contradicted` (it is `unverified(measurement_unsupported)`), and PROTOCOL §10 still said the studio SHA-256 shim isn't SHA-256.
- **N7, recorded, not fixed:** two captures whose hashes share the first 8 hex digits accept each other's capture-scoped refs. The refs need more hash digits.

**Merge order suggestion:** `cleanup/smaller`, then `test/properties`, then `perf/faster`. Expect conflicts in `packages/cli/scripts/bundle.js` (cleanup and perf made the same fix), `docs/STATUS.md`, `docs/HISTORY.md` and `docs/PROTOCOL.md`. After merging, run `npm ci`, `npm run build`, `npm run typecheck`, the full `npx vitest run` and `$env:CI='1'; npx playwright test` from PowerShell, plus both demos, then push and check CI.

**Decision for you:** the only way to get near "half the codebase" is removing the evaluator (`packages/benchmark`, ~2.9k lines of code, ~1.2k lines of tests, ~190 KB of `bench/` data, two docs), which is the tooling for ever measuring agent benefit. Smaller optional cuts listed by the cleanup agent: studio overlay blend modes (~120 lines), the no-URL blueprint fallback (~110), `diff` renderers (324 plus tests), HTML/Markdown reports (417).

Resume prompt for this step:

```text
You're working on ANWC. Read AGENTS.md and docs/NEXT_SESSION.md ("First: finish the in-flight work").
Three branches are pushed and unmerged: cleanup/smaller (verified), test/properties and perf/faster
(both unverified WIP). Fetch them, finish what the table says is left on each, then merge them into main
in the suggested order, resolving conflicts. Run npm ci, build, typecheck, the full unit suite and the
full Playwright suite from PowerShell with CI=1, and both demos. Record before/after timings and the
property-test results honestly in STATUS and HISTORY, and push to main only when everything passes.
I'm the only developer: you may push tested work straight to main.
```

## Then: new agent-native tools

Paste the prompt below into a new chat in this repository.

## Prompt

```text
You're working on ANWC, a development-only verifier for React/Vite UIs built for AI coding agents. Start by
reading, in order: README.md, AGENTS.md (binding rules: commands, Windows notes, definition of done,
honesty rules), docs/STATUS.md, docs/POSITIONING.md, docs/CONCEPTS.md. The git log has the full history;
docs/archive/ is historical only.

Where we are: v0.1 alpha works and is on main with green CI (Windows and Linux). It stamps JSX with source
locations, measures the rendered page in Chromium via Playwright, runs nine layout and pointer rules,
reports findings with source lines, and grades repairs as verified / unverified / contradicted
(`check --baseline`). At the first pitch, people read it as "like Playwright MCP" or "a UI testing tool".
The differences weren't obvious enough.

Goal of this round: invent and build small tools that don't exist yet, that browser automation, test
runners, visual-regression and accessibility checkers miss or do poorly, and whose output is native text an
agent can act on (facts with numbers and source lines, not screenshots). Each tool should be demoable in
30 seconds in a way that makes someone say "Playwright doesn't do that". We want to create, not glue
existing tools together.

How to work:
1. Research first. Check docs/NEXT_SESSION.md for seed ideas. For each candidate, search for prior art
   (Playwright, Cypress, axe-core and Lighthouse, Polypane and responsive testers, Chrome DevTools features,
   visual-regression tools, agent browser tools). Drop or reshape anything that already exists in a good
   form. Report what you found, with sources.
2. Propose the 2–3 strongest ideas with a one-paragraph spec each: input, exact text output (show an
   example), how it's measured, what it can't do, and the 30-second demo. Wait for my pick before building
   if the choice isn't obvious.
3. Build each as a CLI subcommand or flag in the existing packages, with JSON (inside the existing envelope)
   and a short text format, unit tests, a browser test against a planted defect AND a healthy control, and
   an independent oracle where possible. Add a seeded case to an example app and a demo script.
4. Keep the honesty rules: no claims of agent benefit without measurement, never report incomplete
   evidence as clean, say what each tool can't measure.

I'm the only developer: you may commit and push tested work straight to main. Run typecheck and the
relevant tests before each push; CI must stay green. Keep a dated entry in docs/HISTORY.md and update
docs/STATUS.md when a tool lands.
```

## Seed ideas

Starting points, not decisions. Each needs a prior-art check.

1. **Breakpoint finder.** Sweep the viewport width continuously (binary search between 320 and 1920 px) and report the exact widths where each finding starts and stops: "TEXT_CLIPPED on the plan description from 412 to 447 px (examples/landing/src/main.tsx:32)". Tests and screenshots check a few fixed sizes; bugs live between them.
2. **Stacking explainer.** For a covered control, explain in words why the blocker is on top: the chain of stacking contexts, `z-index`, positioning and paint order, each with the CSS rule and its source line. Agents routinely get `z-index` fixes wrong; DevTools shows layers but doesn't explain them.
3. **CSS cause tracing.** For a clipped or overflowing element, name the CSS declaration responsible (`styles.css:55 height: 4.5rem` on the clipping parent) using the CSSOM and Vite's source maps, so the fix points at the stylesheet line, not only the JSX.
4. **Geometry relations and near-misses.** A text map of how elements relate: aligned, centred, evenly spaced. It flags near-misses: "price is 2 px off the title's left edge", "hero title is 3 px right of centre", "card gaps are 16, 16, 12 px". This is the "off centre, not symmetric" problem from the original idea, measured instead of judged by eye.
5. **Layout diff in words.** Compare two captures and describe the geometric change: "Checkout moved 34 px down and now overlaps the footer by 12 px; the card grid went from 3 to 2 columns". Visual regression gives a pixel diff; this gives sentences with source lines.
6. **Dead-click finder.** Click every safe interactive element in an isolated copy and report the ones that change nothing (no DOM change, navigation, network request or focus change), with source lines.
7. **Focus walk.** Press Tab through the page and report the order, elements that receive focus without a visible indicator, focused elements hidden under sticky headers, and traps, each with a source line. Check overlap with axe-core first; it covers some of this statically.
8. **State explorer.** Discover reachable UI states (menus, drawers, dialogs) by interacting, then run the nine rules in each, so bugs that exist only inside an opened mobile menu are found without a hand-written state manifest.

The strongest demos are probably 1, 2 and 4: each produces an answer nothing else gives in one command.
