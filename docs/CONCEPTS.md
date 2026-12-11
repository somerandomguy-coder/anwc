# ANWC concepts

A glossary of the words ANWC uses, each tied to the package, folder or type where it lives. Use these words, with these meanings, in code, folder names, tests and docs. When you need a new term, add it here in the same change. [STATUS](STATUS.md) remains the source of truth for what works; this page only defines words.

Terms marked **(planned)** are named in [PHASE_4](PHASE_4.md) but not built. Do not describe them as existing.

## Capture and evidence

**Capture.** One read-only measurement of the current page at one viewport and state. The browser side produces a `RawCapture` (page, readiness, coverage, nodes, timings; no rule output). Lives in `packages/runtime/src/index.ts` (`capture`), shape in `packages/protocol/src/schema.ts` (`rawCaptureSchema`, `RawCapture`). A capture never clicks, fills, scrolls or takes screenshots ([PROTOCOL §5](PROTOCOL.md)). Each has a `captureId`; `sessionId` changes after navigation.

**Snapshot.** A capture plus the findings computed from it and rule timing. This is what `anwc inspect --format json --output FILE` writes, and the `data` of the result envelope `inspect --format json` prints on stdout (`envelopeSchema` in `packages/protocol/src/envelope.ts`, [PROTOCOL §7](PROTOCOL.md)). `snapshotSchema` / `Snapshot` in `packages/protocol/src/schema.ts`; produced by `inspect` in `packages/cli/src/index.ts`. Contract version `0.1` (`SCHEMA_VERSION`).

**Measurement (node).** One measured element inside a capture: box, render state, viewport and clip intersection, overflow, text fragments, pointer samples, paint visibility, intent. `measurementSchema` / `Measurement` in `packages/protocol/src/schema.ts`.

**Assessment.** The `known | estimated | unknown` wrapper around a measured value, always with a `method` and `limitations`. Unknown is a first-class result with `value: null`, never a zero. `assessmentSchema` in `packages/protocol/src/schema.ts`.

**Readiness / settled.** Whether layout had stopped moving before measurement (`readiness.settled`, with `reasons`). Unsettled evidence makes `inspect` exit 3. Implemented in `packages/runtime/src/index.ts`; described in [PROTOCOL §4](PROTOCOL.md).

**Coverage.** What a capture did and did not inspect: `complete`, `discoveredNodes = inspectedNodes + skippedNodes`, `reasons`, `capabilities`, `unsupportedFeatures` (currently `paint-visibility`, `non-rectangular-clipping`, `transformed-geometry`). `coverageSchema` in `packages/protocol/src/schema.ts`; filled in `packages/runtime/src/index.ts`. A clean result only speaks for what coverage says was inspected.

**Truncated node / last observed.** `truncated: true` marks a captured node whose subtree or geometry was not fully observed; `readiness.lastObserved` says what the settle loop last saw before timing out ([PROTOCOL, Partial captures](PROTOCOL.md)). `measurementSchema` and `lastObservedSchema` in `packages/protocol/src/schema.ts`; filled in `packages/runtime/src/index.ts`.

**Finding.** A rule result about one node in one captured state: `findingId`, `code`, `severity` (`error | warning | info`), `nodeId`, `source`, typed `evidence`, `limitations`, `acknowledged`. `findingSchema` / `Finding` in `packages/protocol/src/schema.ts`; produced by `diagnose` in `packages/diagnostics/src/index.ts`. Codes in use: `HORIZONTAL_OVERFLOW`, `CLIPPED_BY_ANCESTOR`, `TEXT_CLIPPED`, `TEXT_LINE_BUDGET_EXCEEDED`, `EXPECTED_VISIBLE_BUT_HIDDEN`, `POINTER_BLOCKED_AT_SAMPLES`, `POINTER_PARTIALLY_BLOCKED`, `OUTSIDE_VIEWPORT`, `UNSUPPORTED_VISIBILITY`. A finding describes a state; it is not permission to act and not a durable handle.

**Acknowledged finding.** A finding whose fact the author declared acceptable through intent (for example `data-anwc-allow="horizontal-scroll"`). It stays in JSON with severity `info` so policy cannot erase the measurement. `acknowledged` in `packages/diagnostics/src/index.ts`.

**Actionable finding.** A finding a repair should address; counted as `actionable` in the report summary (`reportSummarySchema` in `packages/report/src/schema.ts`).

## Source identity

**Source site vs instance.** A *source site* is one JSX element location in a file; the compiler stamps it as `data-anwc-site="s_…"` and records `siteId`, `file`, `line`, `column`, `tag` (`packages/compiler/src/index.ts`, `sourceRefSchema` in `packages/protocol/src/schema.ts`). An *instance* is one live DOM element, identified by `nodeId`, unique within a document session (`packages/runtime/src/index.ts`). Items rendered by `.map()` share one `siteId` and have distinct `nodeId`s ([ADR-008](DECISIONS.md)). A node can keep a `siteId` while `source` is `null`: linkage unavailable, not a made-up location.

**Capture-scoped reference.** `c_<8 hex>:<id>`: a node or finding id qualified by the capture it came from, so it cannot resolve in another capture. `packages/protocol/src/node-ref.ts`; resolved by `resolveNodeRef` in `packages/report/src/query.ts` ([PROTOCOL §10](PROTOCOL.md)).

**Semantic key / author key.** A stable, author-chosen name for a target: `data-anwc-key`, read into `semanticKey` (`packages/runtime/src/index.ts`). Diff matching prefers it (`'author-key'` strategy in `packages/report/src/diff-schema.ts`).

## Intent

**Intent.** What the author says should be true, as distinct from what was measured. Declared with `data-anwc-*` attributes and read in `packages/runtime/src/index.ts` into `Measurement.intent`:

- `data-anwc-expect="visible|interactive"` → `expectedCurrent` (for the current state and viewport only);
- `data-anwc-max-lines="N"` → `maxLines`;
- `data-anwc-allow="horizontal-scroll text-truncation"` → `allow`;
- `data-anwc-key` → `semanticKey` (above).

Wrapping or scrolling without intent is an observation, not an error ([ADR-009](DECISIONS.md), [PROTOCOL §3](PROTOCOL.md)).

**Page scenario.** The value of `data-anwc-scenario` on the rendered tree, recorded as `page.scenario` (`packages/runtime/src/index.ts`). Not the same as a manifest scenario (below).

## Pointer vs paint

**Pointer evidence.** Browser hit tests at a bounded grid of interior sample points of an interaction candidate; each sample is `target-or-descendant`, `blocked` (with `blockerNodeId`) or `no-target`. `pointerSchema` / `hitSampleSchema` in `packages/protocol/src/schema.ts`; sampling in `packages/runtime/src/hit-test.ts`. It measures where events go.

**Paint visibility.** Whether pixels are actually painted visibly. `paintVisibility` exists in the schema but is always `unknown` in v0 (`packages/runtime/src/index.ts`). Pointer evidence is not paint visibility ([ADR-004](DECISIONS.md), [ADR-006](DECISIONS.md)): never turn a hit-test result into a visibility claim.

**Clip.** Intersection of a node's box with its clipping ancestors (`clip` in `measurementSchema`; `packages/runtime/src/clipping.ts`). Text clipping is computed per text fragment against actual clip ancestors and own overflow clips (`observeOwnTextClip`), not against the element's own box; see [the glyph-overhang lesson](solutions/text-clip-glyph-overhang.md).

## Reports and comparison

**Report.** The shared, renderer-neutral model derived from a snapshot: grouped findings, summary counts, `captureHash` (SHA-256), budgets. `reportSchema` / `Report` in `packages/report/src/schema.ts`, built by `createReport` in `packages/report/src/model.ts`. Rendered as text (`format.ts`), single-file offline HTML (`html.ts`) or Markdown (`markdown.ts`) by `anwc report`. Version `0.1` (`REPORT_SCHEMA_VERSION`).

**Agent summary / finding detail.** Compact query views over a report for agents: `AgentSummary 0.1` and `AgentFindingDetail 0.1` (`packages/report/src/query-schema.ts`, `packages/report/src/query.ts`), exposed as `anwc report --query summary|detail`.

**Diff report.** A conservative before/after comparison of two captures: compatibility checks, target matches (`author-key`, `source-site`, `semantic-heuristic`, `ambiguous`, `unmatched`), per-finding status (`verified-fixed`, `persistent`, `new-finding`, `inconclusive`, `non-comparable`) and a summary. `diffReportSchema` / `DiffReport` in `packages/report/src/diff-schema.ts`; engine `compareRepairs` in `packages/report/src/diff.ts`; `anwc diff`. Version `0.1`. STATUS lists its open gap: CLI `diff` does not validate input JSON or bind behavior evidence, so it cannot certify a repair yet (LAUNCH L2).

**Repair integrity verdict (exists).** The diff summary's single overall outcome, `summary.repairIntegrityVerdict`: `verified-repair`, `unresolved-defects`, `regressions-introduced`, `inconclusive-evidence`, `incompatible-comparison` (`packages/report/src/diff-schema.ts`).

**Verdict.** What `diff` and `check` evidence proves about one finding: `verified | unverified | contradicted` plus a closed `reason` (`packages/report/src/verdict-schema.ts`, [PROTOCOL §9](PROTOCOL.md)). Distinct from `repairIntegrityVerdict`, the diff's single overall outcome. The only CLI path to `verified` is `check --baseline`. `check` also gives each checkpoint a verdict (`packages/cli/src/check-verdicts.ts`).

## Explanations, sweeps and near-misses

**Explanation.** Why a covered control's blocker is on top, for one `POINTER_*` finding: an `Explanation` in `Explain 0.1` (`explanationSchema` in `packages/protocol/src/explain.ts`), produced by `anwc explain` (`packages/cli/src/explain.ts`). Status `explained` (the model agrees with the browser hit test), `unexplained` (it does not, or the page changed) or `unsupported` (a case the model does not cover), always with a reason when not explained.

**Paint-order model / shared stacking context / representative / trapped.** The simplified CSS paint order in `packages/runtime/src/stacking.ts` (`modelOcclusion`). The *shared stacking context* is the lowest stacking context containing both elements; each side's *representative* is what takes part in paint order inside it on that side's behalf; a target is *trapped* when its representative is a real stacking context other than itself, so its own `z-index` cannot lift it out. *Paint layer* is `negative-z`, `in-flow`, `z-auto-or-zero`, `positive-z` or `top-layer`.

**Declaration location.** Where a CSS declaration was written (`stylesheetLocationSchema`): `known` when the stylesheet text the browser parsed equals the file on disk, `estimated` when it differs but the property is on that line. Found through CDP in `packages/cli/src/css-source.ts`, for CSS files the Vite dev server injects.

**What-if.** A measured style override (`whatIfSchema`): inline `!important` declarations on one element, a hit test at the finding's own sample points, then removal and a check that the page returned to its original result (`restored`). Not a repair and not evidence for `verified`.

**Sweep / grid width / exact edge / breakpoint.** `anwc sweep` (`packages/cli/src/sweep.ts`, `Sweep 0.1` in `packages/protocol/src/sweep.ts`) captures one page at every *grid width* and bisects every change to 1 px. A range edge is *exact* when the width 1 px outside it was measured, settled and complete, and lacked the finding. A *breakpoint* is a width-based `@media` condition with the first width where its match changes (`sweepBreakpointSchema`).

**Near-miss / held relation / centring intent.** `anwc align` (`packages/cli/src/align.ts`, `Align 0.1` in `packages/protocol/src/align.ts`). A *near-miss* is a sibling that misses an edge, gap or centring relation by more than 0.5 px and at most the tolerance, where the others hold it within 0.5 px; it is an inference, not a rule violation. A *held relation* is one that holds exactly (`held` counts). *Centring intent* is the page asking for a child to be centred (auto inline margins, or a centring flex or grid parent), read by `centringIntent` in `packages/runtime/src/index.ts`; only those children are checked for centring. `data-anwc-allow="alignment"` acknowledges a near-miss.

## Experiments on the page

**Intervention / trial.** An *intervention* is one reversible change made in the live page: `declaration-off`, `class-off`, `style-set`, `text-set` or `clone-instances` (`interventionSchema` in `packages/protocol/src/intervene.ts`). A *trial* (`Trial 0.1`, `trialSchema`) measures the affected nodes before, applies the intervention, re-measures with the same rules as `capture` (`remeasure` in `packages/cli/src/intervene.ts`), restores, and checks that geometry and findings match the before measurement (`restoreVerified`). A trial is *disturbed* when React or another framework re-rendered and undid the change; after a failed restore every later trial in that run is `unknown`. `TrialRunner` runs trials in one page for the tools below ([PROTOCOL §15](PROTOCOL.md)).

**Decisive / contributing / protective / collateral.** `anwc blame` (`packages/cli/src/blame.ts`, `Blame 0.1`) turns off one author declaration or class at a time for a finding. Removing a *decisive* cause makes the finding disappear; a *contributing* cause shrinks it (clip px, overflow px, blocked samples) and a *protective* one grows it; everything else is counted as `no-effect`. *Collateral* is what a decisive removal also moves or breaks elsewhere on the page ([PROTOCOL §16](PROTOCOL.md)).

**Capacity / slot.** `anwc capacity` (`packages/cli/src/capacity.ts`, `Capacity 0.1`) finds *slots* (text with a source line that is a label, heading or declares a line budget, and `.map()` lists) and, per width, binary-searches how many characters of the slot's own words, or list items, fit before a finding appears in scope: `known` (`fits`, `findingCode`), `unknown` (with a reason) or `non-monotonic` ([PROTOCOL §17](PROTOCOL.md)).

**Try / resolved / introduced / moved.** `anwc try` (`packages/cli/src/try.ts`, `Try 0.1`) sweeps a width range, applies a proposed edit in the page, sweeps again and restores. Each finding key is *resolved*, *introduced* or *unchanged* over width intervals; *moved* lists elements whose box changed more than 1 px. It is a prediction, never a repair verdict; only `check --baseline` grades a real edit ([PROTOCOL §18](PROTOCOL.md)).

**Layout contract / relation.** `anwc contract learn` (`packages/cli/src/contract.ts`, `LayoutContract 0.1` in `packages/protocol/src/contract.ts`) records geometric *relations* between stamped elements that hold at every swept width of a healthy build (for example `stays-in-viewport`, `inside`, `no-overlap`, `equal-width`), one per line so a reviewer can delete accidental ones; `contract check` reports the relations a later build breaks, with width ranges ([PROTOCOL §19](PROTOCOL.md)).

## State replay

**State manifest.** A declared, replayable list of UI states: `StateManifest 0.1` with `baseUrl` and `scenarios`. `stateManifestSchema` in `packages/cli/src/manifest.ts`; run by `anwc check` via `packages/cli/src/runner.ts`.

**Manifest scenario / checkpoint / step.** A manifest *scenario* has an id, viewport and *checkpoints*; a checkpoint is a list of *steps* (`navigate`, `click`, `fill`, `scroll`, `wait-for-selector`, `capture`) plus *behavior assertions* (`visible`, `hidden`, `text-contains`, `attribute-equals`). `scenarioSchema`, `checkpointSchema`, `checkpointStepSchema`, `behaviorAssertionSchema` in `packages/cli/src/manifest.ts`. The runner, not capture, performs interactions.

**Check run result.** The outcome of `anwc check`: `CheckRunResult` in `packages/cli/src/manifest.ts`. Its `passedAll` means replay and assertions succeeded, not that the UI is clean (STATUS, LAUNCH L1).

**Baseline.** The output directory of an earlier `anwc check` run, compared capture by capture with `check --baseline`. `loadBaseline` and `compareWithBaseline` in `packages/cli/src/baseline.ts`; `statesHash`, `producer` and `summaryHash` in `check-summary.json` tie it to the same manifest content and reveal edits.

**Behavior evidence / proof.** What a declared step did to the captured target and to the assertions that declare `proves`. `BehaviorObserver` in `packages/cli/src/behavior.ts` records it; `compareRepairs` judges it per finding ([PROTOCOL §9](PROTOCOL.md)).

## Studio

**Studio.** The local UI served by `anwc studio` (default port 4180): server in `packages/cli/src/studio.ts`, app in `packages/studio/src`, built into `packages/cli/dist/studio`.

**Preset / sample data.** A built-in, pre-recorded example capture shown in the studio, labelled "Sample data" in the header (`STUDIO_PRESETS` in `packages/studio/src/data/presets.ts` and `packages/cli/src/studio-presets.ts`, both loaded from the one file `packages/cli/src/studio-recorded.json` that `scripts/record-studio-captures.mjs` writes). When no preset is active the badge reads "Live capture" (`packages/studio/src/components/Header.tsx`).

**Target / target health.** The URL the studio's ground-truth pane loads. `GET /api/target-status` (`probeTarget` in `packages/cli/src/studio.ts`) checks whether anything answers there; the example catalog with ports and start commands is `EXAMPLE_TARGETS` in `packages/studio/src/data/targets.ts`.

## Evaluator

**Receipt / grade.** Evaluator records for prepared broken/healthy pairs and their grading, contract `0.4`: `PreparedPairReceipt` in `packages/benchmark/src/prepare.ts`, `GradeResult` in `packages/benchmark/src/grade.ts`. See [EVALUATOR_SETUP](EVALUATOR_SETUP.md).

**Condition.** Which arm a benchmark subject belongs to: `'ordinary' | 'anwc-assisted'` (`SubjectCondition` in `packages/benchmark/src/subject.ts`).
