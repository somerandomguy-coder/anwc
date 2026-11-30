# Implicit invariants

Invariants the code relies on but did not state, found by reading it on 2026-11-30, each with the evidence it has now. [BUG_LEDGER](BUG_LEDGER.md) lists the bugs these checks would have caught or did catch.

Evidence levels, used strictly:

- **Exhaustively checked**: every case in a stated, finite domain was executed.
- **Property-tested**: fast-check over generated inputs; the run count is per test at the default budget. This is sampling, not proof.
- **Counterexample found**: fast-check (or a search) produced a failing case; the minimal case is given, and whether it was fixed or recorded.
- **Not checked**: stated here so it is not mistaken for a guarantee.

Nothing here is formally proved: no proof assistant or solver was used.

## How to run

```powershell
npx vitest run tests/unit/runtime-geometry.property.test.ts tests/unit/diff.property.test.ts tests/unit/report.property.test.ts tests/unit/protocol.property.test.ts tests/unit/cli.property.test.ts tests/unit/studio.property.test.ts
$env:CI='1'; npx playwright test tests/browser/geometry.property.spec.ts
```

- **Seed policy**: fixed seed `20261130` by default, so a CI failure is reproducible. `ANWC_PROPERTY_SEED=<n>` pins another seed; `ANWC_PROPERTY_SEED=random` lets fast-check choose per property, and a failure prints its seed and shrink path for replay.
- **Budget**: `ANWC_PROPERTY_SCALE=N` multiplies every run count and browser corpus size (`tests/property/config.ts`). A soak run is `$env:ANWC_PROPERTY_SCALE='50'; $env:ANWC_PROPERTY_SEED='random'`.
- **Last run (2026-11-30, Windows 11, Node 24.18, idle machine):** the six unit property files, 64 tests, passed in 7.6 s of test time (5.3 s Vitest duration, 7.5 s wall); a 10× soak with random seeds passed in 26 s wall. The browser property spec, 6 tests, passed in about 11 s at the default budget and at 4× with a random seed (17 s). Under load from parallel sessions the same unit files took up to 10 s each.
- Generators (`tests/property/arbitraries.ts`) build schema-valid captures: 1–7 nodes, coordinates in 1/64 px (Chromium's layout unit), untrusted labels with line terminators, quotes, markup and astral characters, author keys from a small pool so duplicates occur, findings computed by the real `diagnose`.

## Runtime geometry (`packages/runtime/src`)

The pure functions were exported without behaviour change (`samplePoints`, `intersection` in `hit-test.ts`; `applyAxis`, `fraction`, `scrollbarSize`, `EDGE_TOLERANCE` in `clipping.ts`; `lineCount` in `text.ts`; `contentVisibilityApplies`, `movingElements` in `index.ts`). `leftScrollbarOffset` is new (fix N2).

| Id | Invariant | Evidence |
| --- | --- | --- |
| INV-SAMPLES | Pointer samples: at most `limit` (≤ 25); each strictly inside a usable box; no two on one device pixel at DPR 1–3; deterministic; a smaller limit gives a prefix of the 25-point sequence; a box of ≥ 6 device px per axis gets exactly 25, centre first; zero-area boxes are ignored; for line fragments each fragment's centre comes first and no sample falls outside the fragments. | Property-tested: 300, 300, 200, 200, 200 runs. Browser: 40 generated wrapped links against a per-fragment 2px hit-test scan (no false positive; no miss of a ≥ 20% blocked share). |
| INV-CLIP-IDENTITY | A box inside its clip box, within `EDGE_TOLERANCE` (0.01px), is returned as the same object, so its `boxFraction` is exactly 1. | Property-tested (400). Exhaustively checked: sizes 100–101px × offsets 0–1px in 1/64 steps (4,160 cases). Browser: 60 generated fractional scrollers against the padding-box oracle. |
| INV-CLIP-CONTAIN | `applyAxis` returns a sub-rectangle of the box, within the clip box ± tolerance on clipping axes, with positive size; it is idempotent; with no clipping axis it returns the box. | Property-tested (400). |
| INV-CLIP-COMMUTE | Nested clips give the same result in either order. | **Counterexample found** (exact form): right edges at 9.5 and 9.495 give widths 9.5 and 9.495 depending on order; the second clip is within tolerance of the first cut. Holds within 2 × tolerance: property-tested (400). Recorded, harmless (0.005px). |
| INV-FRACTION | `boxFraction` is in [0, 1] and is 0 for zero area or no intersection. | Property-tested (300). Schema enforces [0, 1] on every capture. |
| INV-SCROLLBAR | `scrollbarSize` never exceeds the real scrollbar (never invents a clip), is exact at zoom 1, is 0 or ≥ 2, misses at most ⌈zoom⌉ + 1 px, and is 0 on an axis that cannot scroll. | Property-tested (500, 200) against a model: clientWidth = round((padding − scrollbar) / zoom). The model is an assumption about Chromium's rounding; the browser zoom corpus checks the outcome. |
| INV-LEFT-GUTTER | A rounded `clientLeft` under zoom is never taken for a left scrollbar; a real RTL scrollbar always is. | **Counterexample found** in Chromium (14 of 40 zoomed scrollers falsely clipped); fixed (N2). Now property-tested (500, model) and browser (40 cases, LTR/RTL, borders 0–3). Not covered: custom scrollbars of 2px at zoom ≥ 2 (excluded from the model property). |
| INV-LINES | `lineCount`: 0 for no fragments, between 1 and the fragment count otherwise; k stacked equal lines with advance ≥ fragment height give k; independent of input order and translation; one line of mixed font sizes is one line. | **Counterexample found** for the last clause (rects `{y:0,h:38.2}`, `{y:17.4,h:11.5}`; in Chromium "Price $9" at 16/40px reported 2 lines); fixed (N1). Property-tested (300 each). Browser: 40 generated paragraphs against the content-height / line-height oracle (10 disagreed before the fix, 0 after). |
| INV-INTERSECTION | `intersection` is commutative, contained in both rectangles, and null exactly when they share no area. | Property-tested (300). |
| INV-CV | `content-visibility: hidden` on an ancestor hides the target exactly when the ancestor's display gives it size containment. | Exhaustively checked over 28 Chromium computed display values. Browser: 10 display values × 5 hiding properties plus 10 `visibility` restores, all agreeing with `checkVisibility()`. |
| INV-SETTLE | `movingElements` reports exactly the elements that appeared, disappeared or moved more than 1 CSS px. | Property-tested (300). |

## Findings and reports

| Id | Invariant | Evidence |
| --- | --- | --- |
| INV-FINDINGS | `findingId = f_<nodeId>_<code>` is unique per capture: no rule code is an underscore-suffix of another, and `diagnose` emits each code at most once per node (the two pointer codes are exclusive). Findings refer to captured nodes; acknowledged findings are `info`; zero-area or boxless nodes are never `CLIPPED_BY_ANCESTOR`; disabled or inert controls are never pointer-blocked; `diagnose` is deterministic and independent of node order. | Exhaustively checked: all 72 ordered code pairs. Property-tested: 300, 300, 100 runs. Not checked: snapshots with hand-written duplicate finding ids (the schema allows them). |
| INV-REPORT | Report groups partition the findings (each exactly once); `errors + warnings + info + acknowledged = total`; `actionable = errors + warnings`; `groupsCount` and unique group ids; shared groups have ≥ 2 members; grouping does not depend on finding order; output is deterministic apart from `generatedAt`. | Property-tested: 200, 150, 50 runs. |
| INV-PARTIAL-NOT-CLEAN | An incomplete or unsettled capture is never `pass`, never says plainly "No findings recorded.", never yields a verified finding or `verified-repair`, and never a `new_finding` judged from a partial before capture. | Property-tested: report 200, diff 100 runs. Exhaustively checked for `check` checkpoint verdicts (96 evidence shapes). |
| INV-HTML | The HTML report draws no sample points and only rectangles that are measured boxes or the viewport; page text never reaches it unescaped. | Property-tested (100, 100). |
| INV-ONE-LINE | Untrusted page text never starts a new line in text outputs: text report, Markdown report, agent summary and detail, diff text and Markdown, studio agent brief, over LF, CR, CRLF, VT, FF, NEL, LS, PS. | **Counterexample found**: `formatAgentSummaryText` printed a label `x\nINJECTED…` on its own line; NEL broke every renderer. Fixed (N4). Property-tested (80, 80). Not checked: the HTML diff renderer (escaped, but not line-checked) and labels in `check` output (JSON only). |
| INV-SHA | The studio's SHA-256 equals `node:crypto` for any string (astral characters, lone surrogates, block boundaries, chunked updates), so studio capture hashes and refs equal the CLI's. | Property-tested: 500, 100, 30 runs. |
| INV-HASH | `captureHash` is SHA-256 of the snapshot JSON: stable for a byte-identical copy, changed by any edit. | Property-tested (100). |

## References and envelopes

| Id | Invariant | Evidence |
| --- | --- | --- |
| INV-REFS | `formatNodeRef`/`parseNodeRef` round-trip for any id, including ids with colons. Every node resolves by its own ref; a bare id is malformed; a ref from another capture is stale; a shared site id is ambiguous with all candidates listed, never guessed. | Property-tested (300, 100). **Counterexample found** for "a ref from another capture never resolves": `title: "Fixture shop 15935"` and `"Fixture shop 133749"` share scope `c_188a8838`, and a ref of one resolves in the other. Recorded (N7): the 32-bit scope is a protocol choice. |
| INV-ENVELOPE | A valid envelope is exactly `{ok:true, data}` with non-null data and no `error`, or `{ok:false, error}` with no `data`; success and error schemas never both accept; `unwrapEnvelope` returns the payload or the error; Snapshots and Reports are never taken for envelopes. | Property-tested (500, 300, 50). |

## Verdicts (PROTOCOL §9)

| Id | Invariant | Evidence |
| --- | --- | --- |
| INV-VERDICT-1 | One verdict per reason; every reason has a text; the comparison schema accepts exactly the matching (reason, verdict) pair, `verified-fixed` iff `verified`, and `verified` only with a retained target and adequate coverage; exactly one reason means `verified`. | Exhaustively checked: 25 reasons × 3 verdicts × 5 statuses (375 combinations) plus 4 retention/coverage combinations. Property-tested: every generated `compareRepairs` result parses with `diffReportSchema` (100 runs × 3 option settings). |
| INV-DIFF-COUNTS | Verdict counts sum to the number of comparisons; `verifiedFixed` equals the verified count; every before finding is judged once; comparison ids are unique; `verified-repair` needs a verified finding. | Property-tested (100 × 3). |
| INV-VERIFIED-PROOF | `verified` requires executed behavior: with no behavior signal, or with behavior evidence from another capture, nothing is verified; `listFindingVerdicts` never verifies; `check` without a baseline never verifies. | Property-tested: 100 (diff), 150 (check finding verdicts). Exhaustively checked: 96 checkpoint evidence shapes. The `check --baseline` path is covered by `check-baseline.test` examples, not by properties. |
| INV-NO-CHEAT | Deleting, hiding or disabling the target never verifies its finding, even with a trusted passing behavior check; a uniquely keyed deleted target in a complete, settled capture is `target_unmounted`; removal is never claimed for an ambiguous or unkeyed match. | Property-tested (200; structural checks in every diff run). Disabling only affects pointer rules, so other rules on a disabled target are excluded from that clause. Not generated: intent stripping and key moves (example-tested in `diff.test`). |
| INV-DIFF-NONCOMPARABLE | Captures of different viewports are non-comparable: every comparison is `state_not_reproduced`, the verdict is `incompatible-comparison`, nothing is a regression. | Property-tested (100). |
| INV-DIFF-SELF | A capture compared with a re-capture of the same page has no verified repair, no new finding and is never `regressions-introduced`. | **Counterexample found**: three boxless, unkeyed, unsourced `<button>`s with one `UNSUPPORTED_VISIBILITY` gave `new_finding` and `regressions-introduced`. Fixed (N3). Property-tested (150) plus a pinned example. |
| INV-DIFF-SYM | Swapping before and after swaps the finding totals and keeps comparability; the comparison is deterministic apart from `generatedAt`. | Property-tested (100). Full symmetry of verdicts does not hold and should not: "repaired" and "regressed" are different claims. Idempotence does not apply to a binary comparison. |

## Replay, files and wiring

| Id | Invariant | Evidence |
| --- | --- | --- |
| INV-REPLAY | A faithful replay (new session and capture ids, renumbered and reordered nodes, other timings) has the same `captureState` though its bytes differ; changing a keyed or sourced node's label, hidden or disabled state changes it. | Property-tested (200, 200). Note: a boxless node is already "hidden", so toggling its CSS reason does not change the state (by design). |
| INV-CAPTURE-FILE | Any accepted capture name resolves to `<outputDir>/<name>.json` and nothing else; names with separators, leading or trailing dots, Windows device names or `check-summary` are refused. `statesHash` ignores key order and `baseUrl` but not steps. | Property-tested (1,000 names including binary strings and path tricks; 100 manifests). |
| INV-ZOOM-ONCE | For any studio zoom, each pane is scaled exactly once; zoom 1 scales nothing. Fit zoom is in [0.1, 1] and fits the padded container; the split ratio clamp is idempotent. | Property-tested (15 renders of the full App; 300, 300). |
| INV-BUILD-ORDER | The root `tsconfig.json` lists every package after the `@anwc` packages it depends on (what makes a fresh clone build). | Exhaustively checked over the repository's 12 references. |
| INV-LOCKFILE | Every workspace and each of its dependencies is in `package-lock.json` with the same specifier. | Exhaustively checked over the repository's workspaces. |
| INV-PRESETS | Every built-in studio example (studio and CLI copies) points at a documented example origin (4175/4176/4177), never 4173. | Exhaustively checked over the presets. |

## Explain, sweep and align (2026-12-01)

| Id | Invariant | Evidence |
| --- | --- | --- |
| INV-PAINT-KNOWN | Whenever the paint-order model (`modelOcclusion`) gives a `known` answer, it names the same top element as Chromium's `elementFromPoint`. | Property-tested in the browser (`tests/browser/explain.property.spec.ts`): 160 generated stacking trees (positions incl. fixed and sticky, z-index -1 to 3, opacity, transforms, isolation, grid items); 156 known, all agree. `estimated` answers (in-flow content) are not required to agree; `anwc explain` then reports the finding `unexplained`. |
| INV-EXPLAINED-AGREES | An `explained` finding has a model whose prediction agrees with the hit test; anything else needs a reason. | Enforced by `explanationSchema` on parse; example tests in `tests/unit/explain.test.ts`. |
| INV-WHATIF-RESTORED | A what-if counts only if the page returns to the original hit-test result after the override is removed; later what-ifs are not measured otherwise. | Example tests (`tests/browser/explain.spec.ts`: every what-if `restored`); the not-restored path is not exercised. |
| INV-SWEEP-EXACT | Any presence interval that contains a grid width is found exactly, both edges, with exact flags true except at the sweep limits; cost is at most the grid plus 12 captures for one interval. | Property-tested (`tests/unit/sweep.test.ts`, 200 runs over a synthetic page); fresh-load oracle at both edges of the seeded band in the browser (`tests/browser/sweep.spec.ts`). |
| INV-SWEEP-UNUSABLE | An unsettled width never counts as clean, and an incomplete width counts as clean for a finding only when that finding's node was measured in full: otherwise an edge next to it is not exact and no range spans it. Findings an incomplete but settled capture reports are kept (BUG_LEDGER N9). | Example test (`tests/unit/sweep.test.ts`) and schema (`evidenceComplete` must match the unsettled and incomplete lists). |
| INV-ALIGN-THRESHOLD | One member offset from an exactly aligned group is reported exactly when 0.5 < offset <= tolerance, with that offset. | Property-tested (`tests/unit/align.test.ts`, 300 runs); DOM oracle for the three seeded near-misses (`tests/browser/align.spec.ts`). |

## Not checked

- Coverage arithmetic (`discovered = inspected + skipped`) and pointer totals are enforced by the schema on parse, but the runtime's own production of them was not property-tested.
- `paintVisibility` is always `unknown` in v0: true by construction in `measure` (`packages/runtime/src/index.ts`), not tested here.
- Browser-side determinism of samples across two real captures, readiness timing, and frames/shadow-root boundaries.
- The benchmark grader (symlinks, off-screen controls, ports): example tests only (owned by another lane).
