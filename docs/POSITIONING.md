# Positioning: what ANWC is next to the tools people compare it with

Written 2026-11-30 after the first pitch. Capability facts belong to [STATUS](STATUS.md); this page is about how ANWC is perceived and where it is, and isn't, different.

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

## Where ANWC is genuinely different today

1. **Source-linked findings.** A dev-time JSX transform stamps every element with file, line and column, so a finding names the code of the blocked element and of the element covering it.
2. **The tap test.** The browser's own hit testing at up to 25 points per control, so invisible blockers are caught. Screenshots can't show them.
3. **Verdicts that resist cheating.** Hiding, deleting or disabling the target is contradicted. `verified` needs an executed, unforced click on the same element that changed an assertion from failing to passing.
4. **Honest coverage.** Incomplete or unsettled captures are never reported as clean; rules that can't measure say so.
5. **Deterministic and offline.** No model in the loop, so the same page gives the same answer.

## Where it isn't (yet)

- To an onlooker, the output looks like a test report, and the demo is a single seeded bug.
- Nine rules is a narrow set; everything else people care about (spacing, alignment, focus, contrast, motion, state changes) is out of scope.
- The measured benefit for agents is unproven.

## Direction for the next round

Make tools that only make sense for an agent reading text, and that browser automation and test runners don't offer. Each should be obviously different in a 30-second demo. Candidate seeds are in [NEXT_SESSION](NEXT_SESSION.md).
