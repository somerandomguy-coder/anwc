# ANWC

**A verifier for AI-made UI changes: it measures a React/Vite page in a real browser, points at the line of code behind each layout or click problem, and won't let an agent call a fake fix "fixed".**

[![CI](https://github.com/somerandomguy-coder/anwc/actions/workflows/ci.yml/badge.svg)](https://github.com/somerandomguy-coder/anwc/actions/workflows/ci.yml) ![version](https://img.shields.io/badge/version-0.1.0--alpha-blue) ![license](https://img.shields.io/badge/license-MIT-green)

![ANWC Studio: the live page, what ANWC measured, and a finding with its source lines](docs/media/studio.png)

## Why

Coding agents can change a page, but they can't tell whether it works:

- **The code can be right and the button still dead.** A banner, a fixed chat bubble or a fully transparent leftover overlay sits on top. A screenshot looks perfect; every tap hits the wrong element.
- **Screenshots lose the details that matter.** A vision model sees blurred patches, not "this box is 2 px inside its clipping parent", and pixels carry no source line.
- **An error can vanish without a fix.** Hide or delete the element and a check that only looks for the original error goes quiet.

ANWC asks the browser for exact geometry and runs the browser's own hit test, then reports in text an agent can act on.

## See it in ten seconds

```bash
git clone https://github.com/somerandomguy-coder/anwc.git
cd anwc
npm ci
npx playwright install chromium
npm run build
npm run demo:cheat
npm run demo
```

![The fake repair hides the button and is CONTRADICTED; the real repair is VERIFIED](docs/media/demo.png)

`npm run demo:cheat` "repairs" a covered checkout button by hiding it, and ANWC answers **CONTRADICTED**. `npm run demo` moves the cookie notice instead: the finding is gone, a click that did nothing before now opens the confirmation, and ANWC answers **VERIFIED**. Both run offline on a disposable copy of the example shop. The bug is planted and the repairs are scripted.

## What it finds

Every finding names the element, its source `file:line:column`, the measurement, and for blocked controls the source line of the element on top.

| Code | Meaning |
| --- | --- |
| `POINTER_BLOCKED_AT_SAMPLES` | Something covers a control: every sampled tap lands on another element |
| `POINTER_PARTIALLY_BLOCKED` | Part of a control is covered |
| `CLIPPED_BY_ANCESTOR` | A parent box cuts the element off |
| `TEXT_CLIPPED` | Text is cut off by its own box |
| `HORIZONTAL_OVERFLOW` | Content is wider than its box |
| `TEXT_LINE_BUDGET_EXCEEDED` | Text wraps past its declared line limit |
| `EXPECTED_VISIBLE_BUT_HIDDEN` | An element declared visible or interactive is hidden |
| `OUTSIDE_VIEWPORT` | An element declared visible or interactive is off screen |
| `UNSUPPORTED_VISIBILITY` | ANWC can't measure this case honestly, so it says so instead of passing it |

Intent is declared with plain attributes in JSX: `data-anwc-expect="interactive"`, `data-anwc-max-lines="2"`, and `data-anwc-allow="text-truncation"` for things that are deliberate.

## Tools that answer why, where and what if

Commands that answer questions a test runner or a screenshot can't. Status per tool is in [STATUS](docs/STATUS.md); `blame` and `capacity` have both an independent oracle and a hand-checked real-app run so far.

| Command | Question | Answer, as text |
| --- | --- | --- |
| `anwc explain URL` | Why is this button covered, and which fix would work? | The stacking contexts and the z-index or paint layer that put the blocker on top, the `styles.css` line of each deciding declaration, and measured what-ifs, checked against the browser's own hit test |
| `anwc sweep URL` | At which widths (or scroll positions, or text sizes) does the layout break? | Every finding's exact range to 1 px ("641-797 px"), each edge confirmed by the neighbouring position, and the media query that changes there; `--axis scroll` and `--axis text-scale` |
| `anwc align URL` | What is almost, but not quite, aligned? | Near-misses with numbers and source lines: "the gap before 'Audit log' is 12 px; the others are 16 px" |
| `anwc blame URL` | Which CSS line causes this finding? | Turns off one author declaration or class at a time in the page, re-measures, restores: decisive, contributing and protective causes with source lines, ranked by what else they break. On a real trading dashboard it named `min-h-[360px]` at `TradingChart.tsx:291` for four covered tabs |
| `anwc capacity URL` | How many characters or list items fit before it breaks? | Per width: characters of the slot's own words (or items in a `.map()` list) that still pass the nine rules, with the first finding code past the limit |
| `anwc try URL --edit …` | What would this fix do across widths, before I edit the file? | Findings resolved, introduced and unchanged as width ranges, and which elements move. A prediction; only `check --baseline` grades a real edit |
| `anwc contract learn\|check URL` | Did this build break a layout relation the last good build kept? | Relations learned from a healthy build (one per line, deletable), then the ones a later build breaks, with width ranges |

```bash
npm run demo:tools
```

runs all of them on a seeded lab app (`examples/tools-lab`) next to healthy controls, offline, and exits 0 only when every planted defect is found and every control is clean. What each can't measure is in [PROTOCOL §12-19](docs/PROTOCOL.md): paint is never measured, what-ifs and trials are not repairs, a sweep resizes one page rather than reloading it, and a near-miss is an inference, not a design check.

## How it works

```mermaid
flowchart LR
  A["Vite plugin<br/>stamps each JSX element<br/>with file:line:column"] --> B["Collector in Chromium<br/>boxes, clips, text lines,<br/>25-point tap test"]
  B --> C["Nine rules<br/>findings with<br/>source lines"]
  C --> D["Reports<br/>JSON for agents<br/>text, HTML, Studio"]
  C --> E["check --baseline<br/>replay, click, compare:<br/>verdict per finding"]
```

1. **Compile.** In development, the Vite plugin parses each JSX file and adds a source attribute to every element. Production builds are untouched.
2. **Measure.** Playwright opens the page in Chromium. The collector records every element's box, which ancestors clip it, its text line rectangles, whether it's hidden, and, for clickable elements, what `document.elementFromPoint` returns at up to 25 points inside it.
3. **Judge.** Nine deterministic rules turn measurements into findings. No model is involved.
4. **Report.** One JSON envelope per command for agents; text, offline HTML and Markdown, and the Studio for people.
5. **Verify.** `anwc check` replays declared steps. With `--baseline`, a finding is `verified` only if the same element is still there, its finding is gone, and an unforced click on that element turned an assertion from failing to passing. Hidden or deleted targets are `contradicted`, a disabled target is never `verified`, and anything short of proof is `unverified` with a reason.

## Use it

- **On your own React/Vite app:** follow [QUICKSTART](docs/QUICKSTART.md). ANWC isn't on npm yet; you pack local tarballs from this repository.
- **With a coding agent:** [TRY_WITH_AN_AGENT](docs/TRY_WITH_AN_AGENT.md) has instructions to paste into Claude Code, Codex CLI, Cursor or Gemini CLI, plus prompts for building demo apps.
- **Visually:** `npm run anwc -- studio --port 4180`, then paste a page URL and click Inspect.

Typical commands, from the repository root:

```bash
npm run anwc -- inspect "http://127.0.0.1:5173/" --viewport 390x844 --format text
npm run anwc -- inspect "http://127.0.0.1:5173/" --viewport 390x844,768x1024,1440x900 --format text
npm run anwc -- inspect "http://127.0.0.1:5173/" --viewport 390x844 --format json --output before.json
npm run anwc -- report before.json --format html --output report.html
npm run anwc -- check states.json --baseline artifacts/before --output artifacts/after
```

## How it compares

ANWC uses Playwright to drive Chromium, as many tools do. Playwright MCP gives an agent a browser to operate; test runners check the steps you wrote a test for; visual regression compares screenshots with an approved image. ANWC finds layout and click problems nobody wrote a test for, links them to source, sees invisible blockers that screenshots can't, explains why they happen, and grades repairs so cheating fails. Rendered-UI linters such as renderlint check more kinds of defect; ANWC adds the mechanism, the exact widths and the repair verdict. More in [POSITIONING](docs/POSITIONING.md).

## Limits

- React with Vite, Chromium, development builds. It doesn't scan arbitrary websites.
- One screen size and one state per capture; continuous animation is reported as unsettled, never clean.
- Paint isn't measured, canvas and closed shadow roots aren't inspected, and the 25-point tap test can miss a thin strip at a control's edge.
- It doesn't judge looks: no colour or contrast checks. `align` reports near-misses (almost-aligned edges, uneven gaps, off-centre children) by inference, not against a design.
- `verified` currently covers click-proven pointer findings only.
- No measured benefit for agents yet. "No findings" means nothing was found by these rules in this state, not that the page is correct.

## Status

Alpha, `0.2.0-alpha.0` ([CHANGELOG](CHANGELOG.md)); install from the tarballs on the GitHub release, not npm. CI runs on Windows and Linux with Node 20 and 22, including both demos. Current capability and evidence: [STATUS](docs/STATUS.md). Remaining work: [PHASE_4](docs/PHASE_4.md).

The name began as "AI-native web compiler", after the JSX instrumentation step; the product grew into the verifier built on top of it.

## Documentation

| Need | Read |
| --- | --- |
| What works now, with evidence | [STATUS](docs/STATUS.md) |
| Install in your app | [QUICKSTART](docs/QUICKSTART.md) |
| Contracts: snapshot, envelope, verdicts, references | [PROTOCOL](docs/PROTOCOL.md) |
| Vocabulary | [CONCEPTS](docs/CONCEPTS.md) |
| Example apps and fixtures | [TESTING](docs/TESTING.md) |
| Contributing, for people and agents | [AGENTS.md](AGENTS.md) |
| Decisions and dated evidence | [DECISIONS](docs/DECISIONS.md), [HISTORY](docs/HISTORY.md) |
| Evaluator for a paired agent study | [EVALUATOR_SETUP](docs/EVALUATOR_SETUP.md), [BENCHMARK](docs/BENCHMARK.md) |
| Archived plans, launch and pitch material | [docs/archive](docs/archive/) |

## License

[MIT](LICENSE)
