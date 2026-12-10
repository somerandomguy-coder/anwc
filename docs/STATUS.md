# ANWC status

Updated 2026-12-11. Version `0.1.0-alpha.0`, not published to npm. This page says what works now; dated evidence is in [HISTORY](HISTORY.md), and the full status log up to 2026-11-26 is archived in [archive/STATUS_THROUGH_2026-11-26](archive/STATUS_THROUGH_2026-11-26.md).

**2026-12-11 (T0).** The intervention engine exists for library use only: `remeasure` reuses the capture `measure` path on a node plus clip and stacking ancestors; `runTrial` applies `declaration-off`, `class-off`, `style-set`, `text-set` or `clone-instances`, proves restore against before measurements and scoped findings, and marks React clobbering (`disturbed`) and broken restore chains (`unknown`). Contract: Trial 0.1 ([PROTOCOL §15](PROTOCOL.md)); schema in `@anwc/protocol/intervene`. Evidence: fast-check restore property on tools-lab and shop (`tests/browser/intervene.property.spec.ts`, 3), remeasure budget on 50 lab nodes (`tests/browser/intervene.spec.ts`, 4 total), unit helpers (`tests/unit/intervene.test.ts`, 4; `tests/unit/intervene.property.test.ts`, 1 restore-chain guard). Still **built, not validated** until oracles on every intervention kind and real-app runs are recorded elsewhere.

## What works

ANWC is a development-only verifier for React/Vite UIs. A Vite plugin stamps each JSX element with its source location; a collector measures the rendered page in Chromium (driven by Playwright); nine rules turn the measurements into findings; reports go to agents (JSON) and people (text, offline HTML/Markdown, the Studio).

| Capability | Command or place | Notes |
| --- | --- | --- |
| Inspect a page | `anwc inspect URL` | Nine rules: overflow, ancestor clipping, text clipping, line budget, expected-visible-but-hidden, outside viewport, unsupported visibility, pointer fully and partially blocked. Findings name the source line of the element and of its blocker. |
| Several sizes or pages in one run | `anwc inspect URL --viewport 390x844,1440x900` | One browser for every URL × viewport target, each capture in its own context; `InspectBatch 0.1` ([§11](PROTOCOL.md)). Ten sizes: 2.3 s in one run (1.2 s with `--concurrency 4`) instead of 6.8 s as ten runs. |
| Agent output | `--format json` | One `Envelope 0.1` per command with closed error codes and retry safety ([PROTOCOL §7](PROTOCOL.md)). Capture-scoped references (`c_<hash>:n34`) refuse stale or ambiguous lookups ([§10](PROTOCOL.md)). |
| Reports | `anwc report` | Offline HTML and Markdown, compact summary and detail queries. |
| Replay declared states | `anwc check MANIFEST` | Navigate, click, fill, scroll, wait, capture; behaviour assertions. |
| Verdicts on a repair | `anwc diff`, `anwc check --baseline DIR` | Per-finding `verified`, `unverified` or `contradicted` with a closed reason ([§9](PROTOCOL.md)). Only `check --baseline` can reach `verified`: an unforced click on the same element must turn an assertion from failing to passing. Hiding or deleting the target is contradicted; disabling it is never verified (`unverified(measurement_unsupported)` for pointer findings). |
| Setup check | `anwc doctor` | Node, Chromium, localhost and project configuration. |
| Studio | `anwc studio` | Live page beside the measured overlay, findings with source lines, a copyable agent brief, before/after verdicts. Built-in examples are real recorded captures. |
| Demo | `npm run demo`, `npm run demo:cheat` | A real repair ends `VERIFIED`; a fake repair that hides the button ends `CONTRADICTED`. |
| Why a control is covered | `anwc explain URL` | Stacking contexts and the deciding z-index or paint layer, stylesheet lines of the deciding declarations, measured what-ifs; checked against the browser hit test ([§12](PROTOCOL.md)). |
| Exact ranges (width, scroll, text-scale) | `anwc sweep URL` | Width (default): findings to 1 px across `--from`..`--to` with media breakpoints ([§13](PROTOCOL.md)). `--axis scroll`: pointer and `OUTSIDE_VIEWPORT` by `scrollY` at fixed viewport. `--axis text-scale`: findings by root `font-size` percent (not browser zoom). |
| Near-miss alignment | `anwc align URL` | Edges, gaps and centring off by 0.5 to `--tolerance` px among siblings that otherwise line up ([§14](PROTOCOL.md)). |
| Tools demo | `npm run demo:tools` | `explain`, `sweep` and `align` on the seeded tools lab next to healthy controls. |
| Evaluator | `npm run bench` | Fixture pairs, subject export, grading and practice ledger for a future paired agent study ([EVALUATOR_SETUP](EVALUATOR_SETUP.md)). |

**2026-12-11, `anwc capacity` (tools round 2, T2 on T0).** `anwc capacity URL` discovers text and `.map()` list slots, then at each width binary-searches how many characters (repeating the slot’s own words) or cloned list items fit before a scoped finding appears, with N clean and N+1 not ([PROTOCOL §17](PROTOCOL.md)). Trials use `TrialRunner` from the intervention engine ([§15](PROTOCOL.md)). Seeded case `examples/tools-lab/?case=capacity` with `?len=` and `?items=` for the React oracle (`?case=blame` reserved for T1); `npm run demo:capacity`. Not verified: real-app run or full item-capacity oracle.

## Evidence

- CI on every push to `main`: Windows and Ubuntu 24.04, Node 20 and 22, typecheck, build, package audit, unit tests, browser tests, and both demos.
- Last full local run (Windows, Node 24.18, 2026-11-30, after merging the cleanup, property-test and speed branches): 485 unit tests in 104 s (258 s before the speed work) and 63 browser tests passed, plus both demos.
- Each of the nine rules is checked against an independent browser oracle with a planted defect, a healthy control and edge cases; disabling a rule fails the suite.
- 2026-11-30 cleanup (branch `cleanup/smaller`): the studio's recorded examples are one JSON file instead of two identical 366 KB modules, dead studio code and the 7 tests that only covered it are gone, copy-pasted report and studio helpers are shared, and the CLI bundle is built from source so it cannot keep stale modules. Behaviour and output formats are unchanged. Windows, Node 24.18: 409 unit tests (was 418; 9 removed, listed in [HISTORY](HISTORY.md)) and 57 browser tests passed, both demos passed.
- Dependencies were updated within their major versions on 2026-11-30 (Vite 6.4.6, Vitest 3.2.7, Playwright 1.65.1); `npm audit` still lists Vitest and Zod advisories that need major upgrades (Vitest 5, Zod 4). They affect development tooling only.

**2026-11-30, property tests.** Every fixed bug we could find is in [BUG_LEDGER](BUG_LEDGER.md) (60: 32 guarded by property tests or exhaustive checks, 21 by examples only, 7 not automatable), and the invariants the code relies on are in [INVARIANTS](INVARIANTS.md) with their evidence level (fast-check, fixed seed by default; nothing is formally proved). The property tests found and this change fixed four bugs: a false `TEXT_LINE_BUDGET_EXCEEDED` on one line of mixed font sizes, a false `CLIPPED_BY_ANCESTOR` in CSS-zoomed scrollers with a border, `diff` calling an unchanged unkeyed finding a regression (every `--runtime-only` re-capture), and page text with Unicode line breaks escaping its line in agent text output. A 32-bit ref-scope collision is recorded, not fixed.

**2026-12-11, anwc try (tools round 2 T3).** `anwc try` sweeps a width range, applies each `--edit` in the live page, sweeps again, restores and reports resolved, introduced and unchanged findings by width range plus elements that moved more than 1 px ([PROTOCOL §18](PROTOCOL.md)). Shared width bisection and range comparison live in `packages/cli/src/sweep-range.ts` (re-exported from `sweep.ts` without behaviour change). Predict-mode `class-off` and `css-off` edits go through the Trial 0.1 intervention engine ([§15](PROTOCOL.md)); `css:`, `add-css` and `class-on` use try-local helpers. Evidence: `tests/unit/try.test.ts` (4), `tests/unit/sweep.test.ts` (19), `tests/browser/try.spec.ts` (1). Seeded checks: `white-space: normal` on tools-lab `band-clip` resolves `CLIPPED_BY_ANCESTOR` without introducing findings; `overflow: visible` resolves the clip but introduces `HORIZONTAL_OVERFLOW` in the band. `npm run demo:try` compares both fixes.

**2026-12-01, explain, sweep and align.** Three new commands, each with JSON in the envelope and a short text format ([PROTOCOL §12–14](PROTOCOL.md)), a seeded case and a healthy control in `examples/tools-lab`, and `npm run demo:tools` (also in CI). `anwc explain` states why a covered control's blocker is on top (shared stacking context, paint layer or z-index, `trapped`), names each deciding declaration's stylesheet `file:line:column` (Vite-injected CSS; `known` only when the parsed text equals the file), and measures what-ifs by overriding a style and re-running the hit test. Its paint-order model must agree with `elementFromPoint` or the finding is `unexplained`; 156 of 160 generated stacking trees gave a `known` answer, all agreeing with Chromium. `anwc sweep` resizes one page across a width range and narrows every change to 1 px; edges are confirmed by fresh loads in the browser test, and the media condition that changes at an edge is named (seeded band: clipped from 641 to 797 px on Windows, starting where `(max-width: 640px)` stops applying; the end edge depends on fonts). `anwc align` reports near-misses (an edge, gap or centring that is off by 0.5 to 4 px when its siblings line up exactly); it found the 3 seeded near-misses and none on 10 other example page and viewport combinations, which is a small sample. Not measured: paint (all three), what-ifs are not repairs, a sweep does not reload per width, and a near-miss is an inference from geometry, not a design check. Windows, Node 24.18: 537 unit and 74 browser tests passed, plus `demo`, `demo:cheat` and `demo:tools`. The prior-art check behind the choice of tools (renderlint is the closest competitor) is in [POSITIONING](POSITIONING.md).

**2026-12-11, sweep axes (T4).** `anwc sweep` accepts `--axis scroll` and `--axis text-scale` ([PROTOCOL §13](PROTOCOL.md), Sweep 0.2). Scroll sweeps fix the viewport and step document `scrollY`, reporting pointer findings and `OUTSIDE_VIEWPORT`; text-scale sweeps set the root `font-size` percentage from 100–300% and report all nine rules. Seeded cases `?case=sticky` (sticky header blocking Save over a scroll band; healthy control uses `scroll-padding-top`) and `?case=text-scale` (nav clips when the root font grows) sit in `examples/tools-lab` with healthy controls; `npm run demo:tools` runs both. Browser oracles: fresh `scrollTo` plus `elementFromPoint` for scroll edges, fresh load with a root font style for text-scale. Nested document scrollers beyond the viewport are out of scope. Not verified: real-app run (T5), browser zoom equivalence. Evidence: focused unit and browser sweep tests (counts in [HISTORY](HISTORY.md)).

**2026-12-01, first real app.** The three tools ran on a real 1,707-node Vite, React 18 and Tailwind dashboard (details in [HISTORY](HISTORY.md)). They found a real defect: a chart that overflows its slot by 35 px and covers four tabs from 768 to 1529 px. `explain` said why the chart is on top and `sweep` gave both edges; all four edges were checked by hand on fresh loads. The run exposed three tool bugs, now fixed ([BUG_LEDGER](BUG_LEDGER.md) N9–N11): `sweep` discarded every capture that hit the node budget and reported 0 findings; `align` mistook centred items of different heights for near-misses; hand-written `<svg>` roots had no source line. Tailwind utility rules now point at the element's JSX line (`estimated`). Still true: `explain` explains paint order, not why the blocker reaches the target (here, the chart's height), and its what-ifs are not repairs. One app is not a sample. Windows, Node 24.18: `npm run test:integration` exit 0 (543 unit, 74 browser, 160 s), `demo:tools` exit 0.

## Limits

- React with Vite, Chromium, development builds. Arbitrary websites are out of scope; `--runtime-only` is experimental and has no source lines.
- One state per capture; several screen sizes need a batch run, which samples the sizes you list rather than every width. Continuous animation gives an unsettled capture, never a clean one.
- Paint isn't measured (white on white counts as visible); canvas and closed shadow roots aren't inspected; pages with visible iframes or open shadow roots are marked incomplete (`inspect` exits 3).
- The tap test samples up to 25 interior points, so a thin strip at a control's edge can be missed. Clips under about 2 px inside a CSS-zoomed scroller can be missed.
- `verified` covers pointer findings proven by a click; other rule kinds stay `unverified(behavior_not_provable)`.
- No measured benefit for agents. The paired study ([PHASE_4](PHASE_4.md) P17) hasn't run.

## Open decisions and next work

- Keep exit code 3 for incomplete or unsettled `inspect` captures (current behaviour) or fold it into 1.
- Remaining [PHASE_4](PHASE_4.md) cards: P04 skeleton-first output, P06 built-in skill, P07 MCP server, P08 watch loop, P09 pull-request action, P13 timeline, P16 redaction, P17 paired study.
- Next tools (planned 2026-12-11, not built): `blame`, `capacity`, `try` ([TOOLS_ROUND_2](TOOLS_ROUND_2.md)); they cover CSS cause tracing and layout diff in words. `sweep --axis` landed (T4, 2026-12-11). State explorer is still open. One real app has been run (2026-12-01); more are needed before claiming more than that.

## Where to read next

| Need | Read |
| --- | --- |
| Commands, ports, rules for contributors | [AGENTS.md](../AGENTS.md) |
| Install in your own app | [QUICKSTART](QUICKSTART.md) |
| Try it with a coding agent | [TRY_WITH_AN_AGENT](TRY_WITH_AN_AGENT.md) |
| Example apps and fixtures | [TESTING](TESTING.md) |
| Contracts | [PROTOCOL](PROTOCOL.md) |
| Vocabulary | [CONCEPTS](CONCEPTS.md) |
| How ANWC compares with other tools | [POSITIONING](POSITIONING.md) |
| Decisions and evidence | [DECISIONS](DECISIONS.md), [HISTORY](HISTORY.md) |
| Reference studies | [agent-desktop](reference/AGENT_DESKTOP.md), [Omarchy agentic QA](reference/OMARCHY_AGENTIC_QA.md) |
| Archived plans, launch and pitch material | [archive/](archive/) |
