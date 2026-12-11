# Positioning: what ANWC is next to the tools people compare it with

Written 2026-11-30 after the first pitch; updated 2026-12-01 with the prior-art check and the explain, sweep and align tools. Capability facts belong to [STATUS](STATUS.md); this page is about how ANWC is perceived and where it is, and isn't, different.

## What happened at the pitch (2026-11-26)

The demo ran. Reception was quiet, and two questions show how people file ANWC on first sight:

1. **"Is this like Playwright MCP?"** The answer given on the day was "yes, I use it under the hood". Half right, see below.
2. **"This looks exactly like a UI testing tool."** After the questioner described the tool they had in mind, the answer given was that it is probably the same as ANWC.

Lesson: in a short demo, ANWC reads as **"a browser automation tool"** or **"a UI test runner"**. The parts that differ (source lines, the tap test, verdicts that reject cheating repairs) didn't come through as different enough. That's the starting point for the next round of work: build the things those tools can't do, so the difference is obvious without explanation.

## The accurate answers

**Playwright and Playwright MCP.**
- ANWC uses **Playwright, the library**, to start and drive Chromium. It does not use Playwright MCP.
- Playwright MCP gives an AI agent a browser to operate: it navigates, clicks and reads an accessibility snapshot. It's a pair of hands and eyes.
- ANWC gives a judgement: it measures the rendered page, runs nine layout and pointer rules, maps each finding to its JSX source line, and grades a repair as verified, unverified or contradicted.
- They stack. An agent could drive a page with Playwright MCP and ask ANWC whether the result is actually usable.
- Better answer next time: "We use Playwright to drive the browser, like many tools. Playwright MCP lets an agent use a page; ANWC tells the agent whether the page works and which line to fix."

**UI testing tools** (Playwright Test, Cypress, Testing Library, end-to-end suites).
- They check what you wrote a test for: "click Checkout, expect the confirmation".
- ANWC finds layout and pointer defects nobody wrote a test for (a covered button, a clipped Save, text cut off), on any page it captures, with the source line of both the victim and the culprit.
- The overlap is real: ANWC's `check` replays declared steps and assertions, which is what a UI test does. The verdict rules on top (same element, unforced click, a result that changed because of it, cheating rejected) are not standard in test runners.

**Visual regression testing** (Percy, Applitools, Chromatic, Argos).
- They compare screenshots against an approved baseline image.
- ANWC needs no baseline and sees things pixels can't, such as an invisible overlay that eats clicks. They see colour, font and spacing changes ANWC doesn't.

**Agent browser tools** (Chrome DevTools for agents, browser-use agents).
- They give an agent access to the page.
- ANWC gives it measured, source-linked findings and a verdict.

**Rendered-UI linters for agents** (renderlint, and small MCP servers such as layout-lint and agnt).
- Found during the 2026-12-01 prior-art check. [renderlint](https://github.com/ngocanhnckh/renderlint) (created 2026-10-25, about 800 GitHub stars on 2026-12-01) is the closest tool to ANWC: it renders pages at several widths, checks overflow, clipping, overlap, contrast, focus visibility, obscured focus and dead controls, links findings to a source file through a Vite plugin, suggests fixes and says it is built for AI coding agents. It also reports measured agent results. We read its README; we have not run it.
- It overlaps with ANWC's nine rules and covers more ground (contrast, focus, `--ux` click-through). Checking more things is therefore not where ANWC differs.
- What it does not do, by its README: grade a repair (verified, unverified, contradicted), explain why a defect happens, name the CSS declaration's own stylesheet line, or find the exact widths where a defect starts and stops (it samples 13 widths plus both sides of each breakpoint).
- Honest answer next time: "renderlint finds more kinds of UI defects. ANWC tells the agent why a defect happens, which CSS line decides it, at exactly which widths it lives, and whether the repair really worked."

## Where ANWC is genuinely different today

1. **Source-linked findings.** A dev-time JSX transform stamps every element with file, line and column, so a finding names the code of the blocked element and of the element covering it.
2. **The tap test.** The browser's own hit testing at up to 25 points per control, so invisible blockers are caught. Screenshots can't show them.
3. **Verdicts that resist cheating.** Hiding, deleting or disabling the target is contradicted. `verified` needs an executed, unforced click on the same element that changed an assertion from failing to passing.
4. **Mechanisms, not only symptoms (2026-12-01).** `anwc explain` states why a blocker is on top (the stacking contexts, the paint layer or z-index that decides it, the stylesheet line of each deciding declaration) and measures which style changes would unblock the control, checked against the browser's own hit test. `anwc sweep` gives the exact widths, to 1 px, where each finding starts and stops and names the media query that changes there. `anwc align` reports what is almost aligned (3 px off a shared edge, one gap 4 px short). The prior-art check found no tool that writes any of these out as text; the closest are DevTools extensions that show stacking contexts one element at a time and the ReDeCheck research prototype for width ranges.
5. **Experiments on the page (2026-12-11).** `anwc blame` turns off one author CSS declaration or class at a time in the live page, re-measures with the same nine rules, restores, proves the restore, and reports which lines are decisive, contributing or protective for a finding, with what else each removal breaks. On the solar dashboard it named the cause `explain` could not: `min-h-[360px]` on the chart container (`TradingChart.tsx:291`); deleting that class in a copy removed all four tab findings. `capacity` (how much text or how many items fit per width), `try` (what a proposed edit would resolve or introduce across widths) and `contract` (layout relations learned from a good build) use the same engine. Closest prior art: Ply (UIST 2018) deletes CSS properties one at a time to show novices which ones change the pixels, and Firefox's inactive-CSS hints grew out of it; neither aims at a defect, measures a rule, gives magnitudes or reports collateral. Repair-search research (XFix, IFix, Layout Dr) searches for fixes; ANWC only reports causes and predictions and leaves grading to `check --baseline`.
6. **Honest coverage.** Incomplete or unsettled captures are never reported as clean; rules that can't measure say so.
7. **Deterministic and offline.** No model in the loop, so the same page gives the same answer.

## Where it isn't (yet)

- The 2026-12-11 experiment tools have been run on two real apps (V5 in HISTORY); `blame` and `capacity` were checked against real edits and passed, and `contract` flagged exactly the relation a real edit broke. `try`'s prediction disagreed with a real edit at one width on the trading dashboard, where the chart sizes itself in JavaScript.
- The 2026-12-01 tools have been run on one real app (2026-12-01: a 1,707-node Vite, React 18 and Tailwind trading dashboard, details in HISTORY). It found a real defect, a chart that overflows its 430 px slot and covers four tabs from 768 to 1529 px, and it exposed three bugs in the tools, now fixed. One app is not a sample.
- `explain` explains the paint order, not the geometry: on that app the blocker is on top because the chart overflows its slot, and the what-ifs it measures (`z-index` on the tab) would unblock clicks while the chart still covers the tab bar. `anwc blame` now names that cause (above).
- Tailwind and other generated CSS get the element's JSX line as an `estimated` location for single-class utility rules, not a stylesheet line.
- Rule coverage is narrower than renderlint's: no contrast, focus or dead-click checks.
- The measured benefit for agents is unproven, for the old rules and for the new tools.

## The 30-second demos

- `npm run demo:explain`: a Playwright click on "Pay now" retries with `<aside class="promo-banner" …>Spring offer: free returns</aside> intercepts pointer events` (checked 2026-12-01, Playwright 1.65.1) and names nothing else. ANWC says why (the button is trapped in a `z-index: 1` card; the banner has `z-index: 2`, `styles.css:20`) and that the obvious fix, `z-index` on the button, measurably does nothing.
- `npm run demo:sweep`: clean at 390 px and at 1440 px, broken from exactly 641 px to 797 px, starting where `(max-width: 640px)` stops applying.
- `npm run demo:align`: "the gap before 'Audit log' is 12 px; the others are 16 px", "title 3 px right of centre", each with its source line.

## Direction

The remaining seeds in [NEXT_SESSION](NEXT_SESSION.md) (layout diff in words, state explorer) are still open. Focus walk and dead-click detection were dropped: renderlint and production analytics already cover them.
