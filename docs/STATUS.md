# ANWC status

Updated 2026-11-30. Version `0.1.0-alpha.0`, not published to npm. This page says what works now; dated evidence is in [HISTORY](HISTORY.md), and the full status log up to 2026-11-26 is archived in [archive/STATUS_THROUGH_2026-11-26](archive/STATUS_THROUGH_2026-11-26.md).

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
| Evaluator | `npm run bench` | Fixture pairs, subject export, grading and practice ledger for a future paired agent study ([EVALUATOR_SETUP](EVALUATOR_SETUP.md)). |

## Evidence

- CI on every push to `main`: Windows and Ubuntu 24.04, Node 20 and 22, typecheck, build, package audit, unit tests, browser tests, and both demos.
- Last full local run (Windows, Node 24.18, 2026-11-30, after merging the cleanup, property-test and speed branches): 485 unit tests in 104 s (258 s before the speed work) and 63 browser tests passed, plus both demos.
- Each of the nine rules is checked against an independent browser oracle with a planted defect, a healthy control and edge cases; disabling a rule fails the suite.
- 2026-11-30 cleanup (branch `cleanup/smaller`): the studio's recorded examples are one JSON file instead of two identical 366 KB modules, dead studio code and the 7 tests that only covered it are gone, copy-pasted report and studio helpers are shared, and the CLI bundle is built from source so it cannot keep stale modules. Behaviour and output formats are unchanged. Windows, Node 24.18: 409 unit tests (was 418; 9 removed, listed in [HISTORY](HISTORY.md)) and 57 browser tests passed, both demos passed.
- Dependencies were updated within their major versions on 2026-11-30 (Vite 6.4.6, Vitest 3.2.7, Playwright 1.65.1); `npm audit` still lists Vitest and Zod advisories that need major upgrades (Vitest 5, Zod 4). They affect development tooling only.

**2026-11-30, property tests.** Every fixed bug we could find is in [BUG_LEDGER](BUG_LEDGER.md) (60: 32 guarded by property tests or exhaustive checks, 21 by examples only, 7 not automatable), and the invariants the code relies on are in [INVARIANTS](INVARIANTS.md) with their evidence level (fast-check, fixed seed by default; nothing is formally proved). The property tests found and this change fixed four bugs: a false `TEXT_LINE_BUDGET_EXCEEDED` on one line of mixed font sizes, a false `CLIPPED_BY_ANCESTOR` in CSS-zoomed scrollers with a border, `diff` calling an unchanged unkeyed finding a regression (every `--runtime-only` re-capture), and page text with Unicode line breaks escaping its line in agent text output. A 32-bit ref-scope collision is recorded, not fixed.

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
- The next round is new, agent-native tools that browser automation and test runners don't offer; see [POSITIONING](POSITIONING.md) and [NEXT_SESSION](NEXT_SESSION.md).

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
