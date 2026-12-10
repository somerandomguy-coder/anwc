# Next session: new agent-native tools

A brief for starting a fresh session. Paste the prompt below into a new chat in this repository. Updated 2026-12-11.

## Where things stand

- v0.1.0 is tagged and released; CI is green on Windows and Linux.
- Since then `main` gained `anwc explain` (why a blocker is on top: stacking chain, paint order, the CSS rule and its stylesheet line, measured what-ifs), `anwc sweep` (exact widths where findings start and stop) and `anwc align` (off-centre, misaligned edges, uneven gaps), all run once on a real app. Seeds 1–4 of the earlier list below are therefore built.
- `inspect` batches many URLs × viewports with one browser (PROTOCOL §11). Property tests use `tests/property/`.
- Closest prior art found so far: renderlint (more rule types; no why, no exact widths, no repair verdicts).
- Known open items: capture-scoped refs use 8 hex digits (BUG_LEDGER N7); the 1,500-node budget makes large pages exit 3; `overflow-x-auto` ribbons cause noise; `explain` covers paint order but not why the blocker geometrically reaches the target.

## Round 2 plan (2026-12-11)

Research and plan for this brief: [TOOLS_ROUND_2](TOOLS_ROUND_2.md). It proposes `blame` (which declarations cause a finding; answers "why the blocker reaches its target"), `capacity` (how much text or how many list items fit), `try` (an edit's findings diff at every width before it is made; covers the safe-fix finder and layout diff in words), `sweep --axis scroll|text-scale` and learned layout contracts, on a shared intervention engine, with cards for parallel agents. Plain-language checks, dead clicks and focus walk were checked and deferred or dropped (reasons in the plan).

## Prompt

```text
Goal: invent and build small, genuinely new tools for ANWC that only make sense for an AI agent reading
text, and that Playwright, test runners, visual-regression and accessibility checkers miss or do poorly.
Each should be demoable in about 30 seconds in a way that makes someone say "Playwright doesn't do that."
Create, don't glue existing tools together.

Start by reading, in order: README.md, AGENTS.md (binding: commands, Windows/PowerShell notes, worktree
npm install, definition of done, honesty rules), docs/STATUS.md, docs/POSITIONING.md, docs/CONCEPTS.md and
docs/NEXT_SESSION.md. `sweep`, `explain` and `align` already exist: read PROTOCOL §11–14 and the
2026-12-01 HISTORY entries for how they work. docs/reference/OMARCHY_AGENTIC_QA.md has lessons from
ThePrimeagen's agent QA harness. docs/archive/ is historical only.

Background: ANWC stamps JSX with source locations in development, measures the rendered page in Chromium
via Playwright, runs nine deterministic layout and pointer rules with source lines, and grades repairs as
verified / unverified / contradicted (`check --baseline`). At the first pitch people read it as "like
Playwright MCP" or "a UI testing tool"; this round is about making the difference obvious.

Candidates (prior-art check each; add your own ideas):
- Learned layout contracts: run a healthy build across widths and states, infer geometric invariants
  ("Checkout stays fully on screen and reachable at every width from 320 to 1440", "these three cards stay
  equal width"), save them as a text contract, and check later builds against it. Regression detection
  without screenshots or baseline images.
- Plain-language checks that compile: "Press Checkout. The confirmation opens." compiled into an ANWC state
  manifest with a proof, so the "AI-native web compiler" name becomes literally true.
- Safe-fix finder: for a finding, try candidate CSS changes in the live page and report the smallest change
  that clears it without new findings at any swept width (extends `explain`'s what-ifs; never edit files).
- Layout diff in words: how geometry changed between two captures, with source lines.
- Dead-click finder: clicks that change nothing (no DOM change, navigation, request or focus change).
- Focus walk: tab order, invisible focus, focus hidden under sticky headers, traps (check axe-core overlap).
- State explorer: discover menus, drawers and dialogs by interacting, then run the rules in each state
  without a hand-written manifest.
- Open problems from the real-app run: why a blocker geometrically reaches its target, noise from
  overflow-x-auto ribbons, the 1,500-node budget.

How to work:
1. Research first: for each candidate check prior art (Playwright, Cypress, axe-core, Lighthouse, Polypane
   and responsive testers, Chrome DevTools, visual-regression tools, renderlint, agent browser tools). Drop
   or reshape anything that already exists in good form. Report what you found, with sources.
2. Propose the 2–3 strongest ideas, each with a one-paragraph spec: input, an example of the exact text
   output, how it's measured, what it can't do, and the 30-second demo. Wait for my pick before building if
   the choice isn't obvious.
3. Build each as a CLI subcommand or flag in the existing packages, with JSON inside the existing envelope
   and a short text format, unit tests (property tests where natural), a browser test against a planted
   defect AND a healthy control, an independent oracle where possible, a seeded case in
   examples/tools-lab, and a demo script entry.
4. Try each new tool on a real app as well as the seeded lab; never modify the real app's repository.
5. Honesty rules from AGENTS.md apply: no claims of agent benefit without measurement, never report
   incomplete evidence as clean, say what each tool can't measure.

I'm the only developer: commit and push tested work straight to main (rebase on origin/main first). Run
npm run typecheck and the relevant tests from PowerShell before each push; keep CI green on Windows and
Linux. Add a dated HISTORY entry and update STATUS, PROTOCOL and the AGENTS.md command list (the doc-drift
test checks it) when a tool lands. Done = the chosen tools are on main with green CI, demos that run, and
docs that describe them honestly.
```

## Earlier seed list (2026-11-30)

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
