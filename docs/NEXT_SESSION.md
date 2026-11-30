# Next session: new agent-native tools

A brief for starting a fresh session. Paste the prompt below into a new chat in this repository.

## Done before this round (2026-11-30)

The cleanup, property-test and speed branches are merged into `main` and verified (see HISTORY, 2026-11-30). Useful for the new tools:

- `anwc inspect` can capture many URLs and viewports with one browser (`--viewport 390x844,1440x900`, `--concurrency N`, `InspectBatch 0.1` in PROTOCOL §11). A breakpoint finder can build on it.
- Property tests use fast-check with shared arbitraries in `tests/property/`; follow the same seed and scale policy (`tests/property/config.ts`).
- Known open item: capture-scoped refs use 8 hex digits, so two captures whose hashes share them accept each other's refs (BUG_LEDGER N7).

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

**2026-12-01 outcome** (prior art in [POSITIONING](POSITIONING.md), evidence in [HISTORY](HISTORY.md)): 1 became `anwc sweep`, 2 became `anwc explain` (with measured what-ifs and stylesheet lines, which covers the clipping half of 3 only for pointer findings), 4 became `anwc align`. 6 and 7 were dropped: renderlint and production analytics already do them. 3 (for clipping), 5 and 8 remain open.

1. **Breakpoint finder.** Sweep the viewport width continuously (binary search between 320 and 1920 px) and report the exact widths where each finding starts and stops: "TEXT_CLIPPED on the plan description from 412 to 447 px (examples/landing/src/main.tsx:32)". Tests and screenshots check a few fixed sizes; bugs live between them.
2. **Stacking explainer.** For a covered control, explain in words why the blocker is on top: the chain of stacking contexts, `z-index`, positioning and paint order, each with the CSS rule and its source line. Agents routinely get `z-index` fixes wrong; DevTools shows layers but doesn't explain them.
3. **CSS cause tracing.** For a clipped or overflowing element, name the CSS declaration responsible (`styles.css:55 height: 4.5rem` on the clipping parent) using the CSSOM and Vite's source maps, so the fix points at the stylesheet line, not only the JSX.
4. **Geometry relations and near-misses.** A text map of how elements relate: aligned, centred, evenly spaced. It flags near-misses: "price is 2 px off the title's left edge", "hero title is 3 px right of centre", "card gaps are 16, 16, 12 px". This is the "off centre, not symmetric" problem from the original idea, measured instead of judged by eye.
5. **Layout diff in words.** Compare two captures and describe the geometric change: "Checkout moved 34 px down and now overlaps the footer by 12 px; the card grid went from 3 to 2 columns". Visual regression gives a pixel diff; this gives sentences with source lines.
6. **Dead-click finder.** Click every safe interactive element in an isolated copy and report the ones that change nothing (no DOM change, navigation, network request or focus change), with source lines.
7. **Focus walk.** Press Tab through the page and report the order, elements that receive focus without a visible indicator, focused elements hidden under sticky headers, and traps, each with a source line. Check overlap with axe-core first; it covers some of this statically.
8. **State explorer.** Discover reachable UI states (menus, drawers, dialogs) by interacting, then run the nine rules in each, so bugs that exist only inside an opened mobile menu are found without a hand-written state manifest.

The strongest demos are probably 1, 2 and 4: each produces an answer nothing else gives in one command.
