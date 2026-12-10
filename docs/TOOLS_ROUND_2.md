# Tools round 2: ANWC runs experiments on the page

Written 2026-12-11. A plan, not a status. T0–T4 were then built on local branches; the review, fix list and plan through 0.2 are in [plans/tools-round-2-review.md](plans/tools-round-2-review.md). [STATUS](STATUS.md) stays the source of truth for what works. Cards follow the rules of [PHASE_4 §0](PHASE_4.md) and the definition of done in [AGENTS.md](../AGENTS.md).

## The idea in one line

**Playwright, test runners and screenshot tools observe a page. ANWC should experiment on it**: change one thing (a CSS declaration, a class, the text, the item count, the scroll position), measure again with the same rules, put the page back, and report what changed, with numbers and source lines.

That one capability, *intervene → re-measure → restore → confirm restored*, gives answers that observing tools can't:

| Question an agent has | Tool | Experiment |
| --- | --- | --- |
| Which lines of code cause this bug? | `anwc blame` (T1) | Disable each candidate declaration or class, one at a time |
| How much text, or how many items, fit before it breaks? | `anwc capacity` (T2) | Grow the text or the list until a finding appears |
| What would my edit do, at every width, before I make it? | `anwc try` (T3) | Apply the edit in the page and sweep the widths before and after |
| At which scroll positions, or text sizes, does it break? | `anwc sweep --axis` (T4) | The existing sweep, along a different axis |

Pitch answer to "is this like Playwright?": *"Playwright tells you what happened. ANWC runs experiments: which line causes the bug, how much text fits, and what your edit will break at every width before you make it."*

`explain`'s what-ifs (2026-12-01) were the first experiment. This round makes the experiment a general engine.

## Spike evidence (2026-12-11)

Before writing this plan, a throwaway script (`artifacts/spike-blame.mjs`, git-ignored, not product code) tested the riskiest mechanism on the tools lab's `band-clip` case at 700 px. It removed one matched declaration at a time from its rule with CDP `CSS.setStyleTexts`, measured the Team button's clip, and restored the rule.

```text
width 700: clipped by 32.8 px
  line 28 .band .tier button { white-space: nowrap }   CLIP GONE
  line 27 .band .tier { overflow: hidden }             CLIP GONE
  line 25 .tiers { display: grid }                     CLIP GONE
  line 25 .tiers { grid-template-columns: repeat(3…) } CLIP GONE
  line 7  button { font: inherit }                     clip 32.8 -> 4.1 px
  line 26 .tier { padding: 22px }                      clip 32.8 -> 10.8 px
  line 7  button { padding: 10px 14px }                clip 32.8 -> 16.8 px
  line 25 .tiers { gap: 18px }                         clip 32.8 -> 20.8 px
  line 7  button { border: 0 }                         clip 32.8 -> 36.8 px   (protective)
  7 declarations: no effect
16 trials in 141 ms, every rule restored (re-measured equal to before)
```

What it shows: the mechanism works on Vite-injected CSS, costs about 9 ms per trial, restores cleanly, and the answer is already useful: four decisive causes, four contributing ones with their size, one protective. It also shows the trap T1 must handle: removing `display: grid` "fixes" the clip by wrecking the layout. That is why T1 reports **collateral** (how many other elements move) for every decisive cause. One case on one machine is not evidence of anything beyond feasibility.

## Prior art, by idea

Searched 2026-12-11. Plus the 2026-12-01 check recorded in [POSITIONING](POSITIONING.md) (renderlint, ReDeCheck, DevTools stacking extensions).

**Blame (cause of a layout defect, by ablation).**
- [Ply](https://github.com/sarahlim/ply) (Lim et al., [UIST 2018](https://par.nsf.gov/biblio/10109034-ply-visual-web-inspector-learning-from-professional-webpages)) is the closest. It deletes CSS properties one at a time and tests for a *visual* change, to show novices which properties matter on a page they want to copy. Parts of it became Firefox's Inactive CSS. It is a learning aid: it is not aimed at a defect, measures pixels rather than a rule, and gives no magnitudes and no collateral.
- Chrome DevTools greys out *inactive* properties from static rules ([docs](https://developer.chrome.com/docs/devtools/css/issues)), and the Firefox Flexbox Inspector explains grow and shrink ([docs](https://firefox-source-docs.mozilla.org/devtools-user/page_inspector/how_to/examine_flexbox_layouts/index.html)), with known wrong explanations when min or max clamping decides ([bug 1501263](https://bugzilla.mozilla.org/show_bug.cgi?id=1501263)). Both say what a property does in general, not what causes this defect.
- Repair research searches for fixes rather than causes: Layout Dr ([Althomali et al., ICST 2022](https://eprints.whiterose.ac.uk/id/eprint/230094)), XFix and IFix (Mahajan et al.), and ReDeFix, an LLM-based tool ([arXiv 2511.00678](https://arxiv.org/abs/2511.00678v1)). Delta debugging is the general technique for minimal causes ([Regehr et al.](https://users.cs.utah.edu/~regehr/papers/mintest.pdf)).
- Verdict: **build it.** We found no tool that names the declarations behind a specific layout or pointer defect, with measured effect sizes, stylesheet or JSX lines and collateral.

**Capacity (how much content fits).**
- [Polypane Content chaos](https://polypane.app/blog/polypane-6-1-readability-content-chaos-and-rewritten-event-sync-engine/) randomly halves, doubles or triples every text node, for a person to look at. The [Storybook Range Controls](https://storybook.js.org/addons/storybook-addon-range-controls) addon gives a slider for string length that a person drags. [Pseudo-localization](https://cdn.jsdelivr.net/npm/pseudo-localization@3.1.2/README.md) applies a fixed expansion. Translation guides say to stress at 30–70% expansion ([frontendchecklist](https://frontendchecklist.io/rules/i18n/text-expansion)).
- None of them measures the limit. The search found no tool that reports "this slot holds N characters at this width".
- Verdict: **build it.** The number per slot and width, and item capacity for `.map()` lists (which ANWC can find because their instances share a source site), are new.

**Try (an edit's consequences across widths, before making it) and layout diff in words.**
- [SeeSS](https://api.crossref.org/works/10.1145%2F2501988.2502006) (UIST 2013) visualised the impact of a CSS change for people. [CILLA](https://github.com/saltlab/cilla/) maps rules to the elements they style. Visual regression compares screenshots at a few fixed sizes after the edit.
- [ReDeCheck](https://www.cs.allegheny.edu/sites/gkapfham/research/papers/Walsh2017a)'s regression mode compares the responsive layout graphs of two versions across widths. It is the closest to a layout diff, but it is a research tool with no source lines and no hypothetical edits.
- Verdict: **build it.** A text diff of findings and movement, by width range, for an edit not yet made, is new. The "two saved sweeps" mode overlaps ReDeCheck, so that mode is not the selling point.

**Sweep on other axes.**
- WCAG F110 (sticky content hiding focus) is tested by hand ([W3C](https://www.w3.org/WAI/WCAG22/Techniques/failures/F110.html)). Reflow and zoom testing is manual at 200% and 400%, and one automated check was called unreliable ([WAI-IG thread](https://lists.w3.org/Archives/Public/w3c-wai-ig/2024JanMar/0212.html)).
- [VizAssert](https://homes.cs.washington.edu/~mernst/pubs/verify-layout-pldi2018-abstract.html) (PLDI 2018) proves assertions over ranges of widths and font sizes, but its CSS model covers CSS 2.1 floats and boxes, not flex or grid.
- Verdict: **build it, small.** Exact scroll and text-scale ranges, measured in Chromium on modern CSS, are not available as a tool.

**Learned layout contracts** (from the 2026-12-11 brief: infer the relations a healthy build keeps across widths, commit them as text, check later builds).
- [Galen](https://www.galenframework.com) checks relational layout specs ("below", "inside", "aligned") across viewports, but people write the specs by hand ([Smashing, 2016](https://smashingmagazine.com/2016/06/the-art-of-layout-testing-with-galen-framework)). ReDeCheck needs the old version running next to the new one. [Mockdown](https://cseweb.ucsd.edu/~lerner/papers/mockdown-fse2021.pdf) (FSE 2021) infers constraints from examples at several sizes, to synthesise a layout, not to test one.
- Verdict: **build it after T3, reshaped as T6.** What is new is a contract that is *learned*, *committed as reviewable text* with source lines, and checked without a baseline build or screenshots. The risk is noise: like `align`'s near-misses, an inferred relation is a guess about intent, so the false-positive rate must be measured before it is pitched.

**Considered and dropped.**
- *Plain-language checks that compile* ("Press Checkout. The confirmation opens." compiled to a manifest). The space is crowded: Gherkin is controlled English already, and [Windup](https://unpkg.com/windupjs@0.22.0/README.md) plans plain English once with an LLM and replays it deterministically. [WebPilot](https://unpkg.com/@qubiqlabs/webpilot@1.4.0/docs/FRAMEWORK_GUIDE.md) generates Playwright code from text specs, Playwright 1.56 ships Planner, Generator and Healer agents, and Cypress has `cy.prompt()` ([overview](https://dev.to/manavshiplightai/how-to-implement-natural-language-test-automation-nlta-a-5-step-engineering-guide-1g1d)). The only part that would be ANWC's own is compiling to a manifest whose assertions carry `proves`, so a check can grade a repair. That is a small feature, not a headline tool. Deferred.
- *Dead-click finder, focus walk.* Dropped on 2026-12-01 (renderlint covers them); nothing new found.
- *Open problems from the real-app run.* "Why the blocker geometrically reaches its target" is T1. Noise from `overflow-x-auto` ribbons and the 1,500-node budget are rule and runtime work, not tools; they stay in STATUS.
- *Time axis* ("the Pay button is blocked for the first 420 ms of the dialog's fade-in"). Real, but rare, and flaky to measure. Keep it as a T4 follow-up only if scroll and text-scale prove cheap.
- *State explorer* (seed 8). Still open, and larger than this round. Crawljax-style crawlers are prior art for the discovery half.

## Cards

Branch per card: `tools2/tNN-short-name`, one agent each, in its own worktree (run `npm install` and `npm run build` inside it, see AGENTS.md). Size: S under a day, M one to three days.

```text
T0 intervention engine ──┬── T1 blame
                         ├── T2 capacity
                         └── T3 try
T4 sweep axes (independent; can start now)
T6 learned layout contracts (after T3)
T5 demo + docs + pitch (after T1–T3; T6 joins if it lands)
```

### T0. Intervention engine (M)

**Goal.** One shared, tested way to change the page, re-measure a scoped set of nodes with the real rules, restore, and prove the restore.

- **Runtime** (`packages/runtime`): `remeasure(nodeIds, options)` returns the measurements for those nodes and their clip and stacking ancestors, plus the findings that `diagnose` gives for them. It must use the same code paths as `capture`, with no second implementation of any rule. Budget: under 15 ms for 50 nodes on the tools lab.
- **Interventions** (`packages/cli/src/intervene.ts`), each with `apply()` and `restore()`:
  - `declaration-off`: remove one declaration from its rule through CDP `CSS.setStyleTexts`. Re-read the rule's range after the edit; the spike showed it moves. Applies to every element the rule matches, which is what deleting the line would do.
  - `class-off`: remove one class token from **every instance of the same source site** (`data-anwc-site`), which is what editing that JSX line would do.
  - `style-set`: the existing what-if override.
  - `text-set`: set a text node's data.
  - `clone-instances`: append N clones of a `.map()` instance after the last one.
- **Restore proof.** After `restore()`, re-measure. If geometry and findings differ from the before state, the trial is marked `restored: false`, and every later trial in that run is `unknown`. Never report it as clean.
- **React safety.** A `MutationObserver` reports whether React re-rendered and undid a DOM intervention during a trial; that trial becomes `disturbed`.
- **Own:** `packages/runtime/src/remeasure.ts` (new), `packages/runtime/src/index.ts` (export only), `packages/cli/src/intervene.ts` (new), `packages/protocol/src/intervene.ts` (new, the `Trial` shape), `tests/unit/intervene*.test.ts`, `tests/browser/intervene.spec.ts`.
- **Evidence:**
  - A property test: for random interventions on the existing fixtures, the measurements after restore equal those before.
  - `remeasure` equals a full `capture` on the same nodes, field for field (the oracle).
  - React clobbering is detected on a fixture that re-renders on a timer.
- **Not in scope:** any user-facing command.

### T1. `anwc blame` — which code causes this finding (M)

**Input.** `anwc blame URL [--finding ID | --key KEY] [--viewport WxH] [--pairs] [--format text|json]`. Default: every actionable finding.

**Candidates.** Author declarations matched on:
- the finding's node and its ancestors up to the deciding box: the clipping ancestor for clips, the scroll container for overflow, the shared stacking context for pointer findings;
- the blocker and its ancestors, for pointer findings;
- the deciding box's other children, which share its flex or grid space;
- class tokens on those elements whose rules are single-class utilities (Tailwind), located at the JSX line as in `explain`.

**Measured.** For each candidate, one `declaration-off` or `class-off` trial and the finding's own evidence afterwards (clip px, overflow px, blocked samples out of N, lines over budget). The candidate is then classed as:
- `decisive`: the finding is gone;
- `contributing`: the magnitude changes, reported as signed px or samples;
- `protective`: the finding gets worse;
- `no-effect`: counted, not listed.

With `--pairs`, if nothing is decisive, it tries pairs of contributing candidates (budget 200 trials), in the spirit of delta debugging. For every decisive cause it also reports **collateral**: how many other captured elements moved more than 1 px, and which findings appeared or disappeared elsewhere when that one declaration was removed.

**Text output (shape only: the clip sizes are the spike's; columns and collateral counts are illustrative, not measured):**

```text
CLIPPED_BY_ANCESTOR  Team button "Start the annual Team plan"  main.tsx:27:7   clipped 32.8 px by .tier (main.tsx:24:28)  @700x900
  decisive (removing it removes the finding)
    styles.css:28:23  .band .tier button { white-space: nowrap }      collateral: 3 elements move, no new findings
    styles.css:27:16  .band .tier { overflow: hidden }                collateral: 0 elements move; text now overflows visibly (HORIZONTAL_OVERFLOW new)
    styles.css:25:10  .tiers { grid-template-columns: repeat(3, …) }  collateral: 14 elements move
    styles.css:25:10  .tiers { display: grid }                        collateral: 14 elements move
  contributing
    styles.css:7:47   button { font: inherit }        32.8 → 4.1 px
    styles.css:26:9   .tier { padding: 22px }         32.8 → 10.8 px
  protective
    styles.css:7:30   button { border: 0 }            32.8 → 36.8 px
  7 declarations had no effect. Not a repair: removing a line is not the same as fixing it; grade a real edit with check --baseline.
```

**Can't do.** It tests only the removal of something that exists. It cannot say "add `min-width: 0` here"; that is T3's job, given a candidate. Ignored:
- inherited values from above the deciding box;
- JavaScript-set inline styles (reported as `inline, not located`);
- CSS-in-JS without a stylesheet file;
- `@layer` and `@scope` ordering (named as an unsupported feature if present).

Removal is not the only fix, and blame says so.

**Demo (30 s).** `npm run demo:blame`. Playwright's click error names the element that intercepted it. ANWC names the line of CSS that causes it, and warns that the line that looks most obvious to delete (`display: grid`) moves 14 elements.

**Oracle.** For each decisive cause on the seeded cases, make a disposable copy (like `demo-repair.mjs`), really delete that line, let Vite reload, run `inspect`, and the finding must be gone. Record the agreement rate of in-page prediction against the real edit, as `explain` did (156/160), over generated cases.

**Seeded case.** tools-lab `?case=blame`: a card whose button clips because of `nowrap` plus `overflow: hidden` (two decisive causes) and a padding that contributes; a healthy control without `nowrap`. Also add a Tailwind-style utility case, so `class-off` is covered.

**Real-app check.** Re-run on the solar dashboard copy (see the memory of 2026-12-01; `artifacts/real-apps/solar`). The expected decisive cause is the `min-h-[360px]` class at `TradingChart.tsx:291`. That is the question `explain` could not answer ([STATUS](STATUS.md) 2026-12-01).

- **Own:** `packages/cli/src/blame.ts`, `packages/protocol/src/blame.ts` (`Blame 0.1`), wiring in `packages/cli/src/index.ts`, `tests/unit/blame*.test.ts`, `tests/browser/blame.spec.ts`, the tools-lab blame case, the `demo-tools.mjs` blame step, and PROTOCOL §15.
- **Depends:** T0.

### T2. `anwc capacity` — how much content fits (M)

**Input.** `anwc capacity URL [--key KEY | --node REF] [--widths 390,768,1440 | --from 320 --to 1920] [--format text|json]`. The default slots are:
- every element with its own text and a source line, that is either an interactive label, declared with intent (`max-lines`, `expect`), or a heading;
- every source site rendered two or more times as siblings (a `.map()` list).

**Measured.**
- **Text capacity.** Lengthen the slot's text by repeating its own words (same script and font) and binary search the character count until any finding appears on the slot, its ancestors up to the nearest scroll container, or the controls that share its flex or grid line. Then confirm at N and N+1: N clean, N+1 not. Also scan coarsely, because the search assumes monotonic behaviour; a non-monotonic slot is reported as such, not as a number.
- **Unbreakable word.** The longest single word (no spaces) that fits: URLs, emails, German compounds.
- **Item capacity.** Clone the last instance of a `.map()` site until a finding appears. Report the first wrap to a new row as an observation, not a finding.

Each answer is a `Trial` from T0, and is `unknown` if React re-rendered during it.

**Text output (shape only; every number is illustrative):**

```text
capacity  @390 / @768 / @1440  (characters of the slot's own words; first finding past the limit)
  Plan name "Team"                       main.tsx:31:7   now 4    fits 19 / 34 / 52     → TEXT_CLIPPED
  Button "Start the annual Team plan"    main.tsx:33:7   now 26   fits 24 / 41 / 58     → CLIPPED_BY_ANCESTOR   already over at 390
  Price "$24 per seat"                   main.tsx:32:7   now 12   fits 30 / 30 / 30     → TEXT_LINE_BUDGET_EXCEEDED (max-lines 1)
  longest unbreakable word               plan name       fits 14 / 27 / 40 characters
  Feature list <li>                      main.tsx:42:9   now 4 items  fits 5 / 9 / 14 items  → HORIZONTAL_OVERFLOW
```

**Can't do.**
- It edits the DOM, not React state, so components that measure their own text (auto-fit, truncation libraries) may react differently.
- Character counts use the slot's own words; real translations have other glyph widths.
- Cloned items carry no event handlers.
- Web fonts must be loaded. If they are still loading, the result is `unknown`.

**Demo (30 s).** "The button fits 24 characters at 390 px; its label already has 26." Or, in the pricing example, "the card holds 5 features at 390 px; the Company plan lists 6." No other tool gives the number.

**Oracle.** The tools-lab capacity case takes `?len=N` and `?items=N`, so React really renders the text and the list. The browser test checks that `inspect` is clean at the reported N and finds the reported code at N+1, at two widths.

- **Own:** `packages/cli/src/capacity.ts`, `packages/protocol/src/capacity.ts` (`Capacity 0.1`), CLI wiring, tests, the tools-lab capacity case, the demo step, and PROTOCOL §16.
- **Depends:** T0.

### T3. `anwc try` — what an edit would do, at every width, before you make it (M)

**Input.** `anwc try URL --edit EDIT [--edit EDIT…] [--from 320 --to 1920] [--format text|json]`, where `EDIT` is one of:
- `css:"styles.css:28 white-space: normal"` (replace the declaration at that line);
- `css-off:styles.css:28` (remove it);
- `add-css:".tier button { min-width: 0 }"` (append a rule);
- `class-off:main.tsx:27 whitespace-nowrap`;
- `class-on:main.tsx:27 truncate`.

Edits address source lines; T0 maps them to rules and source sites.

**Measured.** Sweep the width range on the page as it is (reusing `sweep`'s grid and 1 px bisection), apply the edits, sweep again, restore, and confirm. Then report, by width range:
- findings **resolved** (in before, not after), **introduced** and **unchanged**;
- **movement**: elements whose box changed more than 1 px, summarised per element with the largest change and its range.

`anwc try --before sweep.json` compares a saved sweep with the page as it is now, after a real file edit: the "layout diff in words" seed.

**Text output (shape only; every number is illustrative):**

```text
try  css:"styles.css:28 white-space: normal"   320–1920 px
  resolved    CLIPPED_BY_ANCESTOR  Team button  main.tsx:27:7    was 641–797 px, now nowhere
  introduced  none
  unchanged   TEXT_CLIPPED  footer note  main.tsx:60:5   320–359 px
  moved       Team button  main.tsx:27:7      height +22 px (wraps to 2 lines)  641–797 px
              .tier cards  main.tsx:24:28 ×3  height +22 px                     641–797 px
  2 elements moved, nothing else changed. Predicted in the page; the real edit can differ (PostCSS, HMR). Grade it with check --baseline.
```

**Can't do.**
- Predictions are made in the page, not from the file. Build transforms (PostCSS, Tailwind's JIT for a class not yet generated) can make the real edit behave differently. `class-on` for a class absent from the generated CSS is refused with `CLASS_NOT_GENERATED`.
- One state, and widths only.
- Not a verdict, and never evidence for `verified`.

**Demo (30 s).** Two candidate fixes for the band clip, side by side. `overflow: visible` resolves the clip but introduces `HORIZONTAL_OVERFLOW` at 641–797 px. `white-space: normal` resolves it, introduces nothing, and moves 2 elements. The agent picks before editing a file.

**Oracle.** For each `try` on the seeded case, apply the same edit to a disposable copy, run a real `sweep`, and the resolved and introduced ranges must match within 1 px. Record disagreements and do not hide them.

- **Own:** `packages/cli/src/try.ts`, `packages/protocol/src/try.ts` (`Try 0.1`), shared range helpers extracted from `sweep.ts` (exports only, no behaviour change; an existing sweep test must prove it), CLI wiring, tests, the demo step, and PROTOCOL §17.
- **Depends:** T0.

### T4. `anwc sweep --axis scroll|text-scale` (S–M)

- **`--axis scroll`.** At one width, step the page's scroll position over its scroll range and bisect to 1 px every change in pointer findings and `OUTSIDE_VIEWPORT`, for example: "Save (Form.tsx:88) blocked by the sticky header (Header.tsx:12) for scrollY 340–612; `scroll-padding-top` is not set".
  - Scope: the document scroller first. Nested scrollers are `unsupported`.
- **`--axis text-scale`.** Set the root font-size from 100% to 300% (WCAG 1.4.4 resize text) and give each finding's exact range in percent, for example: "TEXT_CLIPPED on the nav from 137%".
  - Limit: this is root font scaling, not browser zoom. They differ for px-sized text, and the output says so.
- **Oracle.** For scroll, `scrollTo(y)` on a fresh load at both edges, with an independent `elementFromPoint` check. For text scale, a fresh load with the root font size set in a style tag.
- **Seeded cases.** tools-lab `?case=sticky` (a sticky header covering a Save button at a scroll band, with a healthy control that has `scroll-padding`) and `?case=text-scale`.
- **Own:** `packages/cli/src/sweep.ts`, `packages/protocol/src/sweep.ts` (additive: `axis` defaults to `width`; keep `Sweep 0.1` readers working, or bump to `0.2` with a PROTOCOL note), tests, cases, and the demo step.
- **Depends:** nothing. Can start now.

### T5. Demo, docs, pitch (S)

- `npm run demo:experiments` runs blame, capacity and try on the lab next to each healthy control, with exit 0 only when every planted defect is found and every control is clean. Add it to CI.
- Update the README ("Explain, sweep, align" becomes a table of all six tools), [POSITIONING](POSITIONING.md) (the prior art above and the new pitch answer), [STATUS](STATUS.md), [CONCEPTS](CONCEPTS.md) (*trial*, *intervention*, *decisive*, *contributing*, *protective*, *collateral*, *capacity*), and [HISTORY](HISTORY.md).
- Run all of them on a second real app (STATUS asks for one; `Almond/apps/desktop` is the candidate) and record what they found, including the tools' own bugs.
- **Depends:** T1–T3.

### T6. `anwc contract learn|check` — learned layout contracts (M)

**Input.**
- `anwc contract learn URL [--from 320 --to 1440] [--states MANIFEST] --output layout.contract` captures a healthy build.
- `anwc contract check URL layout.contract` checks a later build.

**Learned relations** (only between stamped elements, and only those that hold at *every* swept width and state, each with the source lines of both elements):
- `stays-in-viewport`;
- `stays-reachable` (pointer samples unblocked);
- `inside` (child box within parent);
- `no-overlap` between interactive siblings;
- `equal-width` and `equal-gap` among `.map()` instances;
- `left-aligned` and `same-row`, only where they hold over a whole width range between breakpoints.

The contract is plain text, one relation per line, so a reviewer can delete the ones that are accidental (shape only; illustrative):

```text
# layout.contract — learned 2026-12-11 from http://127.0.0.1:4178/?case=band-clip&variant=healthy, 320–1440 px
stays-reachable  button "Start the annual Team plan"  main.tsx:27:7          320–1440
inside           button main.tsx:27:7  in  .tier main.tsx:24:28              320–1440
equal-width      .tier main.tsx:24:28 ×3                                     641–1440
```

**Check output.** Each broken relation with the width range where it breaks (T3's range code), for example `inside: button main.tsx:27:7 leaves .tier main.tsx:24:28 by up to 32.8 px at 641–797 px`.

**Can't do.**
- Relations are inferred from one healthy build. An accidental relation that a later build legitimately changes is reported until someone deletes its line.
- Elements are matched across builds by author key, then source site; an unmatched element is reported as `unmatched`, never as broken.
- Not a verdict.

**Evidence.**
- Learn on every healthy tools-lab case and the three example apps, then check against the same build: 0 broken relations (no self-noise).
- Check each broken variant: the planted defect breaks at least one relation.
- Measure and record how many relations break on a harmless edit (for example, a changed heading text). That number is the noise rate; report it, do not tune it away.

- **Own:** `packages/cli/src/contract.ts`, `packages/protocol/src/contract.ts` (`LayoutContract 0.1`), tests, a demo step, PROTOCOL §18.
- **Depends:** T3 (range comparison), and T0 only if states are explored by intervention.

## Rules every card keeps

- The same rules decide "finding gone". An experiment never uses its own simplified check (T0's `remeasure` must equal `capture`).
- Every trial is restored and the restore is proven; an unproven restore makes the rest of the run `unknown`, never clean.
- Removing, adding or predicting is not repairing. Only `check --baseline` grades a repair, and these tools never produce `verified`.
- Exit codes follow `explain` and `align`: results are data (0), structured error (1), usage (2), incomplete or unsettled evidence (3). A `--fail-on` gate is optional, as in `sweep`.
- No claim that agents do better with these tools until P17 measures it.
- Every tool is also run on a real app (a copy under `artifacts/real-apps/`, never the app's own repository), and what it found, including its own bugs, goes into HISTORY.
- When a command lands, add it to the AGENTS.md command list (the doc-drift test checks it) and to the `demo:tools` family.
- Rebase on `origin/main` before pushing; run `npm run typecheck` and the card's tests from PowerShell first.

## Prompt for an agent taking one card

```text
You're working on ANWC (React/Vite UI verifier for coding agents). Read, in order: AGENTS.md (binding),
docs/STATUS.md, docs/CONCEPTS.md, docs/TOOLS_ROUND_2.md (the plan; your card is TNN), and the existing tool
closest to yours: packages/cli/src/explain.ts for T0/T1, packages/cli/src/sweep.ts for T3/T4. Work on branch
tools2/tNN-<name> in your own worktree (npm install, npm run build inside it). Touch only your card's Own
files; ask in the hand-back for anything else. Done means: npm run typecheck passes; your card's Evidence
tests pass and you list them with counts; no existing test weakened or skipped; PROTOCOL updated if you added
a contract; a dated STATUS paragraph and HISTORY commands with exit codes. Hand back: files changed, commands
run with counts, what was not verified, decisions the card did not fix. Run Vitest and Playwright from
PowerShell on Windows.
```
