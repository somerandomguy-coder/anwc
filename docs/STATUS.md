# ANWC status

Updated 2026-12-13. Version `0.2.0-alpha.0` (tarballs on the GitHub release `v0.2.0-alpha.0`), not published to npm. This page says what works now; dated evidence is in [HISTORY](HISTORY.md), and the full status log up to 2026-11-26 is archived in [archive/STATUS_THROUGH_2026-11-26](archive/STATUS_THROUGH_2026-11-26.md).

**2026-12-13 — P17 pilot stopped; no measured benefit.** 115 graded runs (58 under the final protocol: DeepSeek 18, luna 18, Grok 4, gpt-oss 18) with DeepSeek, OpenAI gpt-6-luna, Grok 4.7 and local gpt-oss:20b, same agent loop and prompt with and without ANWC, graded by the evaluator's own grader ([P17_PILOT](P17_PILOT.md)). Under the final protocol, pass rates with and without ANWC: DeepSeek 9/9 vs 9/9, luna 5/9 vs 5/9, Grok 2/2 vs 2/2, gpt-oss 5/9 vs 6/9. The fixtures name their defect in the source, so this is a ceiling, not evidence either way. Weak-model failures were edit mechanics (JSON-escaped rewrites, a missing `apply_patch` tool, dropped `data-anwc-*` attributes), not anything a UI measurement could catch. Two harness bugs fixed (BUG_LEDGER N26, N27). The maintainer stopped the project here.
**2026-12-13 — toward 0.3: agent surfaces and a verdict fix ([plans/0.3](plans/0.3.md)).** Three field-test agents ran overnight (a fresh `npm create vite` app on Vite 8, and the solar and Almond copies; the two real-app runs were cut off by a usage limit and are not evidence). The fresh-app test found both planted bugs with the right JSX lines, and a real hole in the verifier, now fixed: on a scrolling page Playwright's unforced click scrolls a covered button clear of a fixed banner, so the click worked in the broken baseline too and the repair was still graded `verified`. Such proofs are now `unverified(behavior_passed_before_repair)` ([BUG_LEDGER](BUG_LEDGER.md) N25). New: `anwc skills get|list` prints the usage skill bundled with the CLI (P06), `anwc mcp` serves every command as an MCP tool whose results are the CLI's own envelope (P07, [PROTOCOL §20](PROTOCOL.md)), `anwc --help` / `COMMAND --help` / `--version`; the Vite plugin accepts Vite 5–8 (8 field-tested). Not done: P06's acceptance run by a fresh agent from the tarball, and an MCP run from a real client (only a scripted stdio client is tested). A first local-model paired run (qwen2.5-coder 1.5B: 0/18 ordinary, 1/18 with ANWC) is directional only and is no evidence of benefit.

**2026-12-11 — tools round 2 on `main`; real-app runs recorded (V5).** Each item below has unit and browser tests. `blame` is validated; the others are built, with what is still missing named. A tool is **validated** only with both an independent oracle (D4) and a recorded real-app run (D5).

- **T0 intervention engine** — `remeasure`, `runTrial`, `TrialRunner` ([PROTOCOL §15](PROTOCOL.md)). **Built, not validated:** oracle recorded (V4: fast-check restore property on tools-lab and shop; `remeasure` of 50 lab nodes 4.8 ms); used by every V5 real-app run after fixes for live pages (restore compares geometry and findings, CSS transitions off during trials, `text-set` keeps icons).
- **`anwc blame`** ([PROTOCOL §16](PROTOCOL.md)). **Validated:** oracle (V1: 81/81 decisive causes agree with deleting the stylesheet line) and a real-app run (V5: on the solar dashboard it names `min-h-[360px]` at `TradingChart.tsx:291` for the four covered tabs; deleting that class in a copy removed all four findings). Slow on large pages (10–40 s per finding); `--pairs` reserves a budget but pair trials are not executed.
- **`anwc capacity`** ([PROTOCOL §17](PROTOCOL.md)). **Validated on one slot:** oracle (V2: `?len=N` / `?items=N` clean and N+1 reported at 390 and 768 px) and a real-app hand check (2026-12-12, Almond: "Import audio/video" fits 93 characters at 390 px; the real text at 93 was clean and at 94 clipped). A page that changes by itself during the run (a timed reminder, live data) makes later slots unknown, by design.
- **`anwc try`** ([PROTOCOL §18](PROTOCOL.md)). **Built, not validated:** lab oracle recorded (V3: 4/4 band-clip edits agree within 1 px); on a real app (V5, solar) the prediction agreed with a real edit at 1200 and 1440 px and **disagreed at 900 px**, where the chart sizes itself in JS.
- **`anwc sweep --axis scroll|text-scale`** (Sweep 0.2, [PROTOCOL §13](PROTOCOL.md)). **Built, not validated:** scroll end-edge and zoom equivalence not recorded; no real-app run on the new axes (D5).
- **`anwc contract learn|check`** (LayoutContract 0.1, [PROTOCOL §19](PROTOCOL.md)). **Built, not validated:** browser-tested on tools-lab `band-clip`; real-app hand check (2026-12-12, Almond, 50 relations): 0 broken on the unchanged build and on a colour-only edit, exactly 1 broken (the search input leaving its label) on a `min-w-[700px]` edit. No independent relation oracle yet.

Explain, align and width `sweep` on the tools lab remain as before ([§12–14](PROTOCOL.md)); their 2026-12-01 evidence is historical until re-run on this branch.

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
| CSS cause by ablation | `anwc blame URL` | Trial-backed `declaration-off` / `class-off` per finding ([§16](PROTOCOL.md)). |
| How much fits | `anwc capacity URL` | Text and list slots per width ([§17](PROTOCOL.md)). |
| Hypothetical edit | `anwc try URL --edit …` | Resolved / introduced findings across widths ([§18](PROTOCOL.md)). |
| Learned layout contract | `anwc contract learn|check` | Width-sweep relations on a healthy build, then broken relations on a later build ([§19](PROTOCOL.md)). |
| Tools demo | `npm run demo:tools` | `explain`, `sweep` (width, scroll, text-scale), `align`, `blame`, `capacity`, `try` and `contract` on the seeded tools lab next to healthy controls. |
| Evaluator | `npm run bench` | Fixture pairs, subject export, grading and practice ledger for a future paired agent study ([EVALUATOR_SETUP](EVALUATOR_SETUP.md)). |

## Evidence

- CI on every push to `main`: Windows and Ubuntu 24.04, Node 20 and 22, typecheck, build, package audit, unit tests, browser tests, and both demos.
- Last full local run (Windows, Node 24.18, 2026-11-30, after merging the cleanup, property-test and speed branches): 485 unit tests in 104 s (258 s before the speed work) and 63 browser tests passed, plus both demos.
- Each of the nine rules is checked against an independent browser oracle with a planted defect, a healthy control and edge cases; disabling a rule fails the suite.
- 2026-11-30 cleanup (branch `cleanup/smaller`): the studio's recorded examples are one JSON file instead of two identical 366 KB modules, dead studio code and the 7 tests that only covered it are gone, copy-pasted report and studio helpers are shared, and the CLI bundle is built from source so it cannot keep stale modules. Behaviour and output formats are unchanged. Windows, Node 24.18: 409 unit tests (was 418; 9 removed, listed in [HISTORY](HISTORY.md)) and 57 browser tests passed, both demos passed.
- Dependencies were updated within their major versions on 2026-11-30 (Vite 6.4.6, Vitest 3.2.7, Playwright 1.65.1); `npm audit` still lists Vitest and Zod advisories that need major upgrades (Vitest 5, Zod 4). They affect development tooling only.

**2026-11-30, property tests.** Every fixed bug we could find is in [BUG_LEDGER](BUG_LEDGER.md) (60: 32 guarded by property tests or exhaustive checks, 21 by examples only, 7 not automatable), and the invariants the code relies on are in [INVARIANTS](INVARIANTS.md) with their evidence level (fast-check, fixed seed by default; nothing is formally proved). The property tests found and this change fixed four bugs: a false `TEXT_LINE_BUDGET_EXCEEDED` on one line of mixed font sizes, a false `CLIPPED_BY_ANCESTOR` in CSS-zoomed scrollers with a border, `diff` calling an unchanged unkeyed finding a regression (every `--runtime-only` re-capture), and page text with Unicode line breaks escaping its line in agent text output. A 32-bit ref-scope collision is recorded, not fixed.

**2026-12-01, explain, sweep and align.** Three new commands, each with JSON in the envelope and a short text format ([PROTOCOL §12–14](PROTOCOL.md)), a seeded case and a healthy control in `examples/tools-lab`, and `npm run demo:tools` (also in CI). `anwc explain` states why a covered control's blocker is on top (shared stacking context, paint layer or z-index, `trapped`), names each deciding declaration's stylesheet `file:line:column` (Vite-injected CSS; `known` only when the parsed text equals the file), and measures what-ifs by overriding a style and re-running the hit test. Its paint-order model must agree with `elementFromPoint` or the finding is `unexplained`; 156 of 160 generated stacking trees gave a `known` answer, all agreeing with Chromium. `anwc sweep` resizes one page across a width range and narrows every change to 1 px; edges are confirmed by fresh loads in the browser test, and the media condition that changes at an edge is named (seeded band: clipped from 641 to 797 px on Windows, starting where `(max-width: 640px)` stops applying; the end edge depends on fonts). `anwc align` reports near-misses (an edge, gap or centring that is off by 0.5 to 4 px when its siblings line up exactly); it found the 3 seeded near-misses and none on 10 other example page and viewport combinations, which is a small sample. Not measured: paint (all three), what-ifs are not repairs, a sweep does not reload per width, and a near-miss is an inference from geometry, not a design check. Windows, Node 24.18: 537 unit and 74 browser tests passed, plus `demo`, `demo:cheat` and `demo:tools`. The prior-art check behind the choice of tools (renderlint is the closest competitor) is in [POSITIONING](POSITIONING.md).

**2026-12-01, first real app.** The three tools ran on a real 1,707-node Vite, React 18 and Tailwind dashboard (details in [HISTORY](HISTORY.md)). They found a real defect: a chart that overflows its slot by 35 px and covers four tabs from 768 to 1529 px. `explain` said why the chart is on top and `sweep` gave both edges; all four edges were checked by hand on fresh loads. The run exposed three tool bugs, now fixed ([BUG_LEDGER](BUG_LEDGER.md) N9–N11): `sweep` discarded every capture that hit the node budget and reported 0 findings; `align` mistook centred items of different heights for near-misses; hand-written `<svg>` roots had no source line. Tailwind utility rules now point at the element's JSX line (`estimated`). Still true: `explain` explains paint order, not why the blocker reaches the target (here, the chart's height), and its what-ifs are not repairs. One app is not a sample. Windows, Node 24.18: `npm run test:integration` exit 0 (543 unit, 74 browser, 160 s), `demo:tools` exit 0.

## Limits

- React with Vite, Chromium, development builds. Arbitrary websites are out of scope; `--runtime-only` is experimental and has no source lines.
- One state per capture; several screen sizes need a batch run, which samples the sizes you list rather than every width. Continuous animation gives an unsettled capture, never a clean one.
- Paint isn't measured (white on white counts as visible); canvas and closed shadow roots aren't inspected; pages with visible iframes or open shadow roots are marked incomplete (`inspect` exits 3).
- The tap test samples up to 25 interior points, so a thin strip at a control's edge can be missed. Clips under about 2 px inside a CSS-zoomed scroller can be missed.
- `verified` covers pointer findings proven by a click; other rule kinds stay `unverified(behavior_not_provable)`.
- No measured benefit for agents. The P17 pilot ran (2026-12-13, [P17_PILOT](P17_PILOT.md)) and found none: on the three practice fixtures every agent passed at about the same rate with and without ANWC, and the fixtures name their defect in the source, so they can't show one. The study was stopped there.

## Open decisions and next work

- Keep exit code 3 for incomplete or unsettled `inspect` captures (current behaviour) or fold it into 1.
- Remaining [PHASE_4](PHASE_4.md) cards: P04 skeleton-first output, P06 acceptance run (the skill is built), P07 real-client run (the server is built), P08 watch loop, P09 pull-request action, P13 timeline, P16 redaction, P17 paired study.
- 0.3 backlog from the 2026-12-13 field tests (scroll-reachable `OUTSIDE_VIEWPORT` noise, controls behind an open modal, `check --format text`): [plans/0.3](plans/0.3.md).
- Tools round 2 experiment commands are integrated (**built, not validated**); validation tasks V1–V5 and real-app reruns are in [plans/tools-round-2-review.md](plans/tools-round-2-review.md). State explorer is still open. One real app was run for explain/sweep/align only (2026-12-01); round-2 tools still need their own real-app evidence.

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
