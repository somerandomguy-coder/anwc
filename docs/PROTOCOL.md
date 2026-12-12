# ANWC v0.1 protocol contract

Status: frozen in T01. The executable TypeScript types and Zod validators live in `@anwc/protocol`; all producers and consumers must import this package rather than copying its shapes. Unknown and incomplete are first-class outcomes.

## 1. Core conventions

- `schemaVersion`: literal `0.1`; incompatible changes increment it and update fixtures.
- Rectangles and hit points: viewport-relative CSS pixels, floating point. Keep raw precision in JSON; round only in text output.
- Source lines/columns: one-based. Files: repository-relative, forward slashes.
- `siteId`: source location identity, repeatable for unchanged input only.
- `nodeId`: live DOM identity, unique within one document session. Repeated JSX sites do not collapse instances.
- A node may retain a `siteId` while `source` is `null` when the runtime has source-site metadata but no matching manifest entry. This is source linkage unavailable, not a fabricated source location.
- `sessionId`: regenerated after document navigation; `captureId`: unique for each capture.
- `null`: no value known. Do not use `0`, an empty string, or a made-up selector as a replacement.
- Findings describe a captured state. They do not grant permission to act and are not durable action handles.
- Text is data; normalize whitespace, escape newlines/control characters, and mark truncation. Do not include form values, credentials, or event-handler code.

## 2. Proposed TypeScript shapes

```ts
type Rect = { x: number; y: number; width: number; height: number };
type SourceRef = {
  siteId: string;
  file: string;
  line: number;
  column: number;
  tag: string;
};
type Assessment<T> =
  | { status: 'known'; value: T; method: string; limitations: string[] }
  | { status: 'estimated'; value: T; method: string; limitations: string[] }
  | { status: 'unknown'; value: null; method: string; limitations: string[] };

type HitSample = {
  x: number;
  y: number;
  result: 'target-or-descendant' | 'blocked' | 'no-target';
  blockerNodeId: string | null;
};

type Measurement = {
  nodeId: string;
  siteId: string | null;
  source: SourceRef | null;
  parentNodeId: string | null;
  tag: string;
  semanticKey: string | null;
  role: string | null;
  label: string;
  labelMethod: 'aria-label' | 'aria-labelledby' | 'text' | 'none';
  textTruncated: boolean;
  box: Rect | null;
  render: {
    hasBox: boolean;
    cssHiddenReasons: string[];
    effectiveOpacityZero: Assessment<boolean>;
  };
  viewport: Assessment<{ intersection: Rect | null; boxFraction: number }>;
  clip: Assessment<{
    intersection: Rect | null;
    boxFraction: number;
    ancestors: Array<{ nodeId: string; axes: 'x' | 'y' | 'xy'; box: Rect }>;
  }>;
  overflow: {
    clientWidth: number;
    clientHeight: number;
    scrollWidth: number;
    scrollHeight: number;
    scrollableX: boolean;
    scrollableY: boolean;
  } | null;
  text: Assessment<{
    lineCount: number;
    fragmentRects: Rect[];
    clippedFragmentCount: number;
  }>;
  pointer: Assessment<{
    samples: HitSample[];
    tested: number;
    blocked: number;
    noTarget: number;
    blockedSampleFraction: number;
  }>;
  interaction: {
    candidate: boolean;
    disabled: boolean;
    inert: boolean;
    pointerEvents: string;
  };
  paintVisibility: Assessment<'painted' | 'not-painted'>;
  intent: {
    expectedCurrent: 'visible' | 'interactive' | null;
    maxLines: number | null;
    allow: Array<'horizontal-scroll' | 'text-truncation'>;
  };
  truncated?: true; // P05, see "Partial captures"
};

type Finding = {
  findingId: string;
  code: string;
  severity: 'error' | 'warning' | 'info';
  nodeId: string;
  source: SourceRef | null;
  message: string;
  evidence: DiagnosticEvidence;
  relatedNodeIds: string[];
  limitations: string[];
  acknowledged: boolean;
  suggestion: string | null;
};

type Snapshot = {
  schemaVersion: '0.1';
  sessionId: string;
  captureId: string;
  capturedAt: string;
  page: {
    url: string;
    title: string;
    viewport: { width: number; height: number };
    scroll: { x: number; y: number };
    devicePixelRatio: number;
    visualViewportScale: number;
    scenario: string | null;
  };
  environment: {
    browser: string;
    browserVersion: string;
    compilerVersion: string | null;
    runtimeVersion: string;
  };
  readiness: {
    settled: boolean;
    waitMs: number;
    reasons: string[];
    lastObserved?: { phase: 'fonts' | 'geometry'; stableFrames: number; movingCount: number; movingNodeIds: string[] }; // P05, unsettled only
  };
  coverage: {
    complete: boolean;
    discoveredNodes: number;
    inspectedNodes: number;
    skippedNodes: number;
    reasons: string[];
    capabilities: string[];
    unsupportedFeatures: string[];
    nodesObserved?: number; // P05, equals inspectedNodes
  };
  timingsMs: { capture: number; rules: number; serialize: number };
  nodes: Measurement[];
  findings: Finding[];
};
```

`evidence` is now a discriminated union covering the first six planned rule families, plus a deliberately marked generic escape hatch for later rule work. The shared Zod schema validates JSON before a producer or consumer accepts it, so CLI JSON cannot silently drift. T04–T06 may narrow a rule's evidence only through a coordinated protocol change.

`paintVisibility` is unknown in v0 even when hit samples reach the target. `render` describes non-paint facts that callers may use independently. This avoids implying that pointer tests detect opaque overlays with `pointer-events:none`.

Pointer samples are collected only from the intersection of the target border rectangle and the current viewport. The deterministic sequence starts at the center, has at most 25 interior locations, and is deduplicated by physical browser hit-test location. `capture({ maxSamplesPerNode })` accepts only integers from 1 through 25 (default 25). A target with no viewport intersection returns an unknown pointer assessment with a no-samples limitation; it is not evidence that pointer delivery succeeds. A lower configured cap is recorded as a method limitation. Pointer evidence and clipping evidence remain separate. When an element has more than one client rectangle (a wrapped inline link), samples are taken only inside its viewport-visible fragments, each grid position across all fragments in order, under the same 25-sample cap; the limitations then say so. Elements with one client rectangle keep the plain grid. The outermost samples sit one sixth of the box in from each edge, so a thin edge overlay (for example 8px on a 140px button) can be missed: that is a documented sampling limit, not a claim that the edge is reachable.

For `visibility`, the collector uses the target's computed value. CSS inheritance permits a descendant to restore `visibility:visible` under a hidden ancestor, so ancestor iteration would misreport that child. `display:none` and zero opacity are still collected across the element's ancestry, and so is `content-visibility:hidden` on an ancestor box (not on the element itself, whose own box is still rendered, and not on boxes it does not apply to, such as inline elements). These are render-state facts, not paint-visibility guarantees.

Clip boxes are fractional: an overflow ancestor's border box minus its borders and any classic scrollbar. Element edges within 0.01px of the clip edge count as unclipped (layout units are 1/64px). The root element is the exception: its clip is the integer viewport client size. A scroll container clips at its current scroll position; content that can be scrolled into view is still reported as clipped in the captured state.

The label is a best-effort label with provenance, not a conforming computed accessible name. Prefer platform semantics and test common roles; do not claim a full accessibility audit.

### Partial captures (P05)

A partial capture is a success (`ok:true`, exit 3 for `inspect`) that says what it did not see. All fields are optional additions to `0.1`: captures and reports saved before P05 still parse; builds older than P05 reject captures that carry the new fields, because the schemas are strict.

- `coverage.nodesObserved`: nodes actually measured. Always written by the runtime; equals `inspectedNodes`.
- `coverage.complete` is `false`, with a reason, when the node cap was reached (`max node cap reached`), when an open shadow root with rendered content was not traversed (`open shadow root content is not inspected`), or when a frame, object or embed with area was not entered (`embedded frame content is not inspected`). The two boundary reasons leave `skippedNodes` at 0: how many nodes lie behind a boundary is unknown. A closed shadow root and canvas pixels are not detectable this way and remain known gaps.
- `truncated: true` (never `false`) marks the affected nodes: the nearest captured ancestor of each skipped element, each uninspected boundary host, and on a settle timeout the elements that last moved plus their captured descendants. If nothing was seen moving (for example fonts never became ready), every captured node is marked, because no geometry is final. It is invalid in a complete, settled capture.
- `readiness.lastObserved` (unsettled only): the phase that was waited for, stable frames seen, how many candidate elements last moved, and up to 20 of their node ids.

`Report 0.1` carries the same facts as optional `coverage.nodesObserved`, `coverage.truncatedNodes` (present when above 0) and `readiness.lastObserved`. The text header starts with `PARTIAL CAPTURE` or `UNSETTLED CAPTURE`; HTML and Markdown put the facts in their header warning; with zero findings none of them prints a clean result.

## 3. Intent attributes

```tsx
<button data-anwc-key="checkout" data-anwc-expect="interactive">
  Checkout
</button>
<h2 data-anwc-max-lines="2">Product name</h2>
<p data-anwc-allow="text-truncation">A deliberately shortened preview</p>
<div data-anwc-allow="horizontal-scroll">...</div>
```

`data-anwc-expect` applies to the current captured state and viewport. It is not a command to inspect absent DOM: expected-but-not-mounted targets need an external expectation selector supplied by the evaluator or future API. A target hidden intentionally inside a closed menu should not declare a current visibility requirement in that state.

Invalid intent attributes produce configuration diagnostics; they must not crash traversal. Accept only positive finite integer line budgets. Multiple allowances may be a whitespace-separated list. Record acknowledged facts in JSON so policy cannot erase measurements.

Benchmark rules: the same application intent attributes are visible to every condition. No defect labels, expected result lists, or private answer keys may be inserted as ANWC metadata.

## 4. Compiler/runtime boundaries

```ts
// @anwc/compiler — Node-side, independent of Vite/browser globals.
instrument(code: string, options: {
  filename: string; root: string; mode: 'development' | 'production';
}): InstrumentResult | null;

// @anwc/runtime — browser-side, no Node imports.
capture(options: {
  maxNodes?: number; maxSamplesPerNode?: number; textLimit?: number;
}): Promise<RawCapture>;

// @anwc/diagnostics — pure functions over normalized browser measurements.
diagnose(capture: RawCapture): Finding[];

// @anwc/cli — Node-side browser owner.
inspect(options: InspectOptions): Promise<Snapshot>;
```

T01 defines the named aliases referenced above. `RawCapture` contains page/readiness/coverage/nodes and `{ capture, serialize }` timing, without rule output. `Snapshot` adds findings and rule timing. Compiler manifest joins belong in the capture orchestration path; diagnostics should not fetch source files. In Vite dev, `window.__ANWC__` exposes versioned `capture` and source lookup for the current page. In runtime-only mode, inject the same bundled capture implementation once.

The Vite development adapter retains source records by module and makes registration order-independent: a transformed module writes its latest record to a pending registry before it calls the runtime, and the runtime drains that registry at startup. Re-registering a module replaces its previous sites. This is development-only source-link plumbing; the default production build has neither the virtual runtime nor generated `data-anwc-site` attributes.

Every capture creates a consistent session context. If navigation or teardown occurs mid-capture, fail explicitly or mark the capture incomplete. Do not concatenate node lists from different document sessions.

Readiness is a bounded heuristic: the runtime waits for browser font readiness and then requires two successive animation-frame geometry comparisons, with a 1 CSS px tolerance, across interactive and expected targets. A timeout or continuing movement produces `readiness.settled: false` with a specific reason. This prevents a clean finding list from being treated as a reliable result while layout is still moving; it does not prove that a page will remain stable indefinitely.

## 5. CLI contract

Commands below are targets to implement, not commands that run in this documentation-only repository today.

```sh
npm run dev
npm run anwc -- inspect http://127.0.0.1:5173 --viewport 1440x900 --format text
npm run anwc -- inspect http://127.0.0.1:5173 --viewport 390x844 --format json --output artifacts/mobile.json
npm run anwc -- inspect http://127.0.0.1:5173 --runtime-only --format json
npm run anwc -- inspect http://127.0.0.1:5173 --fail-on error
```

| Option | Default | Semantics |
| --- | --- | --- |
| `--viewport WxH` | `1440x900` | Positive integers; reject malformed/out-of-budget dimensions. A comma-separated list (`390x844,1440x900`) captures each size in one run (§11) |
| `URL [URL...]` | one URL | Several URLs capture each one in one run (§11) |
| `--concurrency N` | 1 | Several targets only: captures running at once, 1 to 8 (§11) |
| `--format text\|json` | `text` | JSON preserves full structured evidence |
| `--output path` | stdout | Write the bare payload (or text) to file when supplied; errors still go to stdout (JSON) or stderr (text); see §7 |
| `--limit N` | 40 | Text findings cap; JSON findings remain complete within capture budget |
| `--max-chars N` | 12000 | Text cap with explicit truncation marker and counts |
| `--timeout-ms N` | 15000 | Navigation/readiness/capture overall bound with cleanup |
| `--ready-selector S` | none | Optional app-specific readiness signal |
| `--runtime-only` | false | Inject collector without requiring compiler metadata |
| `--fail-on error\|warning\|none` | `none` | Controls CI failure threshold |

Exit codes (all commands, since P01; see §7): `0` ok; `1` structured error (`ok:false`, any code except `INVALID_USAGE`) **or** `ok:true` with a failed verdict gate — for `inspect` that is a `--fail-on` threshold match; `2` usage/parse error (`INVALID_USAGE`), with the envelope still printed in JSON mode; `3` (`inspect` only) `ok:true` but partial coverage or an unsettled capture. Incomplete capture takes precedence over the defect threshold. No-findings with code `0` means no findings within stated capabilities, never universal proof of correct appearance. Exit 1 is ambiguous on purpose for CI compatibility; agents branch on the envelope's `ok`, not the exit code.

JSON output must remain parseable when there are warnings, timers, or browser console logs. Text output ends with omitted finding count and capture completeness. A CLI-owned browser is always closed, including error paths. The read-only inspection operation never clicks, fills, changes CSS, or scrolls; a separate trusted runner performs scenario setup.

## 6. Example finding and text output

Illustrative synthetic data; these are not measured results.

```json
{
  "findingId": "f_pointer_n17",
  "code": "POINTER_BLOCKED_AT_SAMPLES",
  "severity": "error",
  "nodeId": "n17",
  "source": {
    "siteId": "s_example",
    "file": "examples/shop/src/Cart.tsx",
    "line": 24,
    "column": 5,
    "tag": "button"
  },
  "message": "Checkout: all 25 tested points hit the cookie banner.",
  "evidence": {
    "tested": 25,
    "blocked": 25,
    "blockedSampleFraction": 1,
    "method": "browser-hit-test-grid",
    "expectedCurrent": "interactive"
  },
  "relatedNodeIds": ["n31"],
  "limitations": ["Sampling is not pixel coverage or proof that every point is blocked."],
  "acknowledged": false,
  "suggestion": "Check the banner position and checkout container in this viewport."
}
```

A 5×5 grid already includes the center for a rectangular region, so the example has 25 distinct samples. A separate center addition must be deduplicated.

```text
ANWC 0.1 | 390x844 | scroll 0,0 | capture c_example | complete, settled
ERROR POINTER_BLOCKED_AT_SAMPLES n17 "Checkout"
  examples/shop/src/Cart.tsx:24:5 | blocked 25/25 samples | blocker n31 "Cookie banner"
ERROR TEXT_LINE_BUDGET_EXCEEDED n8 "Product name"
  examples/shop/src/ProductCard.tsx:18:7 | observed 3 lines | expected <=2
2 findings | 0 omitted | paint visibility unknown | no screenshots captured
```

Do not remove uncertainty to shorten the report. Give details only for affected elements by default; allow full JSON drill-down. Reporting zero screenshots requires that the inspection path actually does not invoke screenshot APIs; it does not describe what the evaluating human or another tool may have done.

## 7. Result envelope 0.1 (P01)

Every JSON result a CLI command prints on stdout is one `Envelope 0.1`. Executable schemas: `packages/protocol/src/envelope.ts` (`envelopeSchema`, `successEnvelopeSchema`, `errorEnvelopeSchema`, `envelopeOf(payloadSchema)`, `unwrapEnvelope`). Builders: `packages/cli/src/output.ts`.

```ts
type Envelope<T> =
  | { version: '0.1'; ok: true; command: Command; data: T }
  | { version: '0.1'; ok: false; command: Command; error: EnvelopeError };

type Command = 'inspect' | 'check' | 'diff' | 'report' | 'doctor' | 'studio' | 'explain' | 'sweep' | 'align' | 'blame' | 'capacity' | 'try' | 'unknown'; // 'unknown': first argument is not a command

type EnvelopeError = {
  code: ErrorCode;
  message: string;
  details?: { kind: string; [key: string]: unknown }; // kind: precise original failure, UPPER_SNAKE_CASE
  recovery?: {
    strategy: 'fix_input' | 'start_target' | 'instrument_target' | 'adjust_csp' | 'wait_and_retry'
      | 'increase_budget' | 'recapture' | 'disambiguate_target' | 'fix_environment' | 'report_bug';
    retryable: boolean;            // re-running the identical command may succeed
    requiresFreshCapture: boolean; // evidence from the failed attempt must not be reused; capture again
    hint?: string;                 // human-readable next step (was details.recovery)
  };
  retry: 'safe' | 'unsafe' | 'unknown'; // can a re-run duplicate an effect?
};
```

Empty optional fields are omitted, never `null`. `data` is always present when `ok` is true and is the unchanged payload:

| Command and mode | `data` |
| --- | --- |
| `inspect --format json` | Snapshot 0.1; InspectBatch 0.1 when the run has several URL x viewport targets (§11) |
| `report --format json` | Report 0.1 |
| `report --query summary --format json` | AgentSummary 0.1 |
| `report --query detail --format json` | AgentFindingDetail 0.1 |
| `diff --format json` | DiffReport 0.1 (with P03 verdicts, §9) |
| `check` (always JSON) | CheckRunResult 0.1 (with P03 verdicts, §9) |
| `doctor --json` / `doctor --format json` | DoctorResult 0.1 |
| `explain --format json` | Explain 0.1 (§12) |
| `sweep --format json` | Sweep 0.2 (§13) |
| `try --format json` | Try 0.1 (§18) |
| `align --format json` | Align 0.1 (§14) |
| `blame --format json` | Blame 0.1 (§16) |
| `capacity --format json` | Capacity 0.1 (§17) |
| `contract learn|check --format json` | LayoutContract 0.1 learn/check (§19) |

**Findings and verdicts are data.** A capture with findings, a `check` with failed checkpoints, a `diff` that is not `verified-repair` and an unhealthy `doctor` are all `ok:true`; only the exit code reports the gate (§5 and below).

### Error codes

The list is closed; adding a code is a protocol change. Each code has a default recovery; `details.kind` keeps the precise failure.

| Code | Exit | Default recovery (`strategy`, retryable, requiresFreshCapture) | Produced today by (`details.kind`) |
| --- | --- | --- | --- |
| `INVALID_USAGE` | 2 | `fix_input`, no, no | `USAGE`, `UNKNOWN_COMMAND`, `UNKNOWN_OPTION`, `MISSING_OPTION`, `MISSING_OPTION_VALUE`, `INVALID_OPTION_VALUE`, `INVALID_OPTIONS`, `INVALID_URL`, `MARKDOWN_URL`, `INPUT_UNREADABLE`, `INPUT_NOT_JSON`, `INPUT_SCHEMA_MISMATCH`, `INPUT_IS_ERROR_ENVELOPE`, `FINDING_NOT_FOUND`, `FINDING_NOT_EXPLAINABLE` (`explain --finding` names a non-pointer finding), `UNSCOPED_NODE_ID`, `NODE_NOT_FOUND` |
| `TARGET_UNREACHABLE` | 1 | `start_target`, yes, no | `NAVIGATION_FAILED` (inspect `page.goto` failed) |
| `RUNTIME_MISSING` | 1 | `instrument_target`, no, no | `RUNTIME_MISSING` (no `window.__ANWC__` within the wait); `EXPLAIN_API_MISSING` (`explain`: the page runs an older runtime without `__ANWC__.explain`) |
| `CSP_BLOCKED` | 1 | `adjust_csp`, no, no | `RUNTIME_SCRIPT_BLOCKED_BY_CSP` (`--runtime-only` injection refused, or the runtime is missing after a browser CSP violation for a script) |
| `NOT_SETTLED` | 1 | `wait_and_retry`, yes, yes | `READY_SELECTOR_TIMEOUT` (`--ready-selector` never attached) |
| `CAPTURE_STALE` | 1 | `recapture`, yes, yes | `DOCUMENT_REPLACED_DURING_CAPTURE` (the document navigated mid-capture and the one retry on the new document also failed); `REF_FROM_OTHER_CAPTURE` (`report` or `explain --finding` ref from another capture, not retryable, §10) |
| `AMBIGUOUS_TARGET` | 1 | `disambiguate_target`, no, no | `REF_MATCHES_MULTIPLE_INSTANCES`, `NODE_HAS_MULTIPLE_FINDINGS` (`report`, §10; `details.candidates` lists refs). `check` reports an ambiguous selector as a failed checkpoint inside `data`, not as a command error. |
| `SOURCE_UNMAPPED` | 1 | `instrument_target`, no, no | none yet: an unmapped node is `source: null` data. Reserved for P02/P03. |
| `BUDGET_EXCEEDED` | 1 | `increase_budget`, yes, yes | `CAPTURE_TIMEOUT` (runtime capture exceeded `--timeout-ms`) |
| `INTERNAL` | 1 | `report_bug` (or `fix_environment`), no, no | `RUNTIME_CAPTURE_FAILED`, `BROWSER_MISSING`, `BROWSER_LAUNCH_FAILED` (both `fix_environment`), `UNCAUGHT_EXCEPTION` |

An unsettled or incomplete Snapshot is **not** `NOT_SETTLED`: it is `ok:true` data with `readiness.settled:false` or `coverage.complete:false` and `inspect` exit 3 (P05 refines partial results).

### Retry safety

`retry:"safe"` appears only where re-running cannot duplicate an effect: every `INVALID_USAGE` (nothing ran), and every error from `inspect`, `report`, `diff`, `doctor`, `studio`, `explain`, `sweep`, `align`, `blame`, `capacity`, `try` and `contract` (read-only for the app; `--output` rewrites the same path; `explain` and `blame` override styles only inside their throwaway browser context; `sweep`, `try` and `contract` resize or edit only inside their own browser context; `capacity` edits text or clones siblings only inside its own throwaway browser context). `check` replays declared clicks and fills against a live app, so its non-usage errors are `retry:"unknown"`. Nothing is `unsafe` today. `retry` answers "is it safe to re-run?"; `recovery.retryable` answers "may an unchanged re-run succeed?".

### Exit codes

| Exit | Meaning |
| --- | --- |
| 0 | `ok:true`, no gate failed |
| 1 | `ok:false` with a code other than `INVALID_USAGE`; or `ok:true` with a failed gate: `inspect --fail-on` or `sweep --fail-on` threshold met, `check` `passedAll:false` (with `--baseline`: `baseline.repairVerified:false`), `diff` verdict other than `verified-repair`, `doctor` `ok:false` |
| 2 | `ok:false`, `INVALID_USAGE` (envelope still printed in JSON mode) |
| 3 | `inspect`, `explain`, `sweep`, `align`, `blame`, `capacity`, `try`, `contract`: `ok:true`, but coverage incomplete or readiness unsettled (for `sweep`, `try` and `contract`: at any measured width; for `try` also when restore is not proven; for `blame`: a trial did not restore or evidence is incomplete; for `capacity`: baseline capture unsettled/incomplete or a trial could not restore); takes precedence over `--fail-on` |

`explain`, `align`, `blame`, `capacity`, `try` and `contract` have no finding gate: an unexplained finding, a near-miss, an inconclusive ablation, an unknown capacity width, or unsettled try evidence is data and never exits 1 by itself.

Exit 3 is kept from Phase 3 so CI cannot read unsettled evidence as a clean pass. `--fail-on` keeps working: it changes only the exit code, never `ok`.

### Where JSON goes

- **JSON mode** is chosen by `--format json` (any command), `doctor --json`, or `check` (JSON-only; `check --format json` is accepted). It is decided from the raw arguments, so parse errors also print an envelope. In JSON mode stdout holds exactly one envelope and stderr stays empty for CLI errors.
- **Text, Markdown and HTML** formats are unchanged; errors in those modes still print `ANWC CODE: message` and `  Recovery: hint` on stderr.
- **`--output FILE` writes the bare payload**, not an envelope (Snapshot, Report, AgentSummary, AgentFindingDetail, DiffReport). Saved files are durable artifacts that `report`, `diff`, the studio and earlier tooling read; the envelope describes one invocation. On success stdout is then empty; on error the envelope still goes to stdout and no file is written. `check --output DIR` artifacts (`*.json` captures, `check-summary.json`) also stay bare.
- **Readers accept both.** `report`, `diff`, `studio --capture` and the studio `/api/upload` route unwrap an `ok:true` envelope (for example `inspect --format json > before.json`). A saved `ok:false` envelope is rejected as `INVALID_USAGE` / `INPUT_IS_ERROR_ENVELOPE`. The studio's in-browser file loader (`packages/studio/src/App.tsx`) still expects bare payloads.

## 8. Migration from bare payloads (consumer impact)

Before P01, `--format json` stdout was the bare payload and errors were `{ schemaVersion: '0.1', error: { code, message, details } }`.

| Consumer | Before | After | Change needed |
| --- | --- | --- | --- |
| Parses `inspect`/`report`/`diff --format json` stdout | Snapshot / Report / DiffReport at the root | Same object under `data` | Read `.data`; check `.ok` first. `envelopeOf(schema)` validates both layers. |
| Parses `check` stdout | CheckRunResult at the root; errors as text on stderr | Under `data`; errors as an `ok:false` envelope on stdout | Read `.data`; read errors from stdout. |
| Parses `doctor --json` | DoctorResult at the root (`ok` meant "healthy") | Envelope `ok` = command succeeded; health is `data.ok` | Read `.data.ok`; do not confuse the two `ok`s. |
| Reads files written with `--output` | Bare payload | Bare payload | None. |
| Redirects stdout to a file and feeds it to `report`/`diff`/studio server | Bare payload | Envelope | None: readers unwrap envelopes. |
| Parses error JSON | `schemaVersion`, `error.details.recovery` (string), `details: null` allowed | `version`, `ok:false`, `command`; hint at `error.recovery.hint`; `details` omitted or `{ kind, ... }`; new `retry` | Switch on `error.code`; read `error.recovery`. |
| Old error codes | `NAVIGATION_FAILED`, `TIMEOUT`, `PARTIAL_CAPTURE` | `TARGET_UNREACHABLE` (kind `NAVIGATION_FAILED`); `TIMEOUT` split into `NOT_SETTLED` (kind `READY_SELECTOR_TIMEOUT`) and `BUDGET_EXCEEDED` (kind `CAPTURE_TIMEOUT`); `PARTIAL_CAPTURE` removed (it had no producer; partial captures are `ok:true` data with exit 3) | Map codes; use `details.kind` for the precise case. |
| Relies on exit 2 for runtime/navigation failures | 2 for every error | 1 for structured errors; 2 only for `INVALID_USAGE` | CI scripts that treated 2 as "tool failed" should treat 1 or 2 with `ok:false` as failure. |
| `@anwc/protocol` `errorEnvelopeSchema` / `ErrorEnvelope` | Old error shape | Same names, new `ok:false` envelope shape | Recompile; old-shape fixtures fail validation. |

## 9. Finding verdicts (P03)

`diff` and `check` say what their evidence proves about each finding: `verdict` (`verified | unverified | contradicted`) plus one `reason` from a closed enum. Executable source: `packages/report/src/verdict-schema.ts` (`verdictSchema`, `verdictReasonSchema`, `VERDICT_BY_REASON`, `VERDICT_REASON_TEXT`). Every reason implies exactly one verdict, and `diffReportSchema` rejects any other pairing. Adding a reason is a protocol change.

| Reason | Verdict | Means | `diff` | `check` |
| --- | --- | --- | --- | --- |
| `finding_absent_target_retained` | verified | The rule could have fired on the same retained target, did not, and behavior was executed | pure API only | with `--baseline` |
| `behavior_not_checked` | unverified | The finding is gone, but no executed behavior check is bound to the result | yes | yes |
| `target_ambiguous` | unverified | Several elements could be the target | yes | yes |
| `state_not_reproduced` | unverified | URL, scenario, viewport, scroll, scale or runtime differ; or a declared state was not reached | yes | yes |
| `coverage_reduced` | unverified | Incomplete coverage, a lost measurement capability, or (`check`) nothing captured | yes | yes |
| `capture_not_settled` | unverified | Layout was still moving | yes | yes |
| `measurement_unsupported` | unverified | The property behind the finding was not measurable on the target afterwards (pointer not sampled, disabled, clip unknown, text gone, hidden on both sides, Report input) | yes | no |
| `intent_changed` | unverified | `data-anwc-max-lines` / `data-anwc-expect` was removed or relaxed, so the rule cannot fire | yes | no |
| `target_identity_heuristic` | unverified | No author key, or the key moved to another tag/role | pure API, and the CLI when the matched element is hidden | no |
| `target_retention_unknown` | unverified | No author key and no match, or a Report input that omits healthy nodes | yes | no |
| `finding_acknowledged` | unverified | Declared acceptable (on both sides, in `diff`), so not a repair target | yes | yes |
| `no_baseline` | unverified | A clean checkpoint with held assertions; nothing to compare a repair with, or the baseline run never reached this capture | no | yes |
| `baseline_invalid` | unverified | The baseline summary or a capture is altered, missing, foreign, newer than this run, or its findings do not follow from its measurements | no | with `--baseline` |
| `baseline_manifest_mismatch` | unverified | The baseline was recorded with other states, steps or assertions | no | with `--baseline` |
| `no_repair_to_verify` | unverified | Neither capture has a finding | no | with `--baseline` |
| `behavior_not_provable` | unverified | Not a pointer rule, or the bound step is a fill: the step does not exercise the measured property | no | with `--baseline` |
| `behavior_target_mismatch` | unverified | The step acted on another element than the captured target | no | with `--baseline` |
| `behavior_unchanged` | unverified | The assertion held before the step | no | with `--baseline` |
| `behavior_step_failed` | unverified | The step, or a later part of the checkpoint, failed | no | with `--baseline` |
| `behavior_passed_before_repair` | unverified | The same click already turned the same assertion from failing to passing in the baseline run, while the defect was measured (Playwright's unforced click scrolls a covered control clear on a scrolling page), so it cannot tell the repair apart. Added 2026-12-13 | no | with `--baseline` |
| `finding_persists` | contradicted | Still measured on the target, including a pointer blocker that became partial or a finding silenced only afterwards | yes | no |
| `finding_present` | contradicted | Measured in this state | no | yes |
| `new_finding` | contradicted | Appears only in the after capture of a comparable, complete, settled pair | yes | no |
| `target_unmounted` | contradicted | A uniquely keyed target is missing from a complete, settled after Snapshot | yes | no |
| `target_hidden` | contradicted | The target is in the DOM but newly hidden | yes | no |
| `behavior_assertion_failed` | contradicted | A declared assertion was executed and did not hold | pure API only | yes |

`verified` needs all of: the same URL, scenario, viewport, scroll, scale and runtime version; complete and settled captures on both sides with no lost capability; an after Snapshot (not a Report); the target matched by a unique author key on the same tag and role, rendered, not newly hidden, with unchanged intent; the rule's measurement supported on it; the finding absent; **and** executed behavior evidence. **Two saved captures carry no executed behavior, so `anwc diff` never prints `verified`**: its best result is `unverified(behavior_not_checked)`. `check --baseline` executes and binds it; no flag supplies it (LAUNCH L2).

**DiffReport 0.1.** Each entry of `findings` has `verdict` and `reason`; `summary.verdicts` is `{ verified, unverified, contradicted }` and sums to `findings.length`. `status`, `repairIntegrityVerdict` and the exit code keep their meaning; `status: 'verified-fixed'` and `verdict: 'verified'` imply each other. Text, Markdown and HTML show both. Since 2026-11-30 an after-only finding is not `new_finding` when a before finding with the same rule and tag had no unique target match (no author key and no source identity, or several candidates) and their keys do not differ: it may be the same defect on the same element, so it is `inconclusive` with `target_retention_unknown` (or `target_ambiguous`). Before, comparing a `--runtime-only` capture with an unchanged re-capture reported `regressions-introduced`.

**CheckRunResult 0.1.** Each checkpoint has `findingVerdicts` (every finding of every capture in it) and its own `verdict`, `reason`, `explanation`. `verdictSummary` holds `{ findings, checkpoints }` counts and `checkpointsNotRun` (declared checkpoints after a failure, counted as `unverified(state_not_reproduced)`). `passedAll` is unchanged: a checkpoint can be `passed: true` and `contradicted(finding_present)`. Since P03b each checkpoint also has `captures` (name and sha256 of every artifact) and `behaviorEvidence`, and the result has `producer`, `statesHash`, `summaryHash` and, with a baseline, `baseline`.

**UI helper.** `listFindingVerdicts(before: Snapshot, after: Snapshot): FindingVerdictList` (`packages/report/src/verdict.ts`) is pure and browser-bundle safe. It takes no behavior option and never returns `verified`. `after` is `null` whenever no after box may be drawn. `findingVerdictsFromDiff(diff)` does the same for an existing DiffReport.

Consumer impact: the new fields are required, so a DiffReport saved before P03 no longer validates against `diffReportSchema`; re-run `anwc diff` on the saved captures. Captures and Reports are unaffected. A pure-API `status` can now be `inconclusive` where it was `verified-fixed`: newly hidden target, removed or relaxed intent, unmeasurable property, partially blocked pointer, or a key moved to another element kind.

### Baseline verification (P03b)

`anwc check MANIFEST --baseline DIR [--output DIR2]` replays the manifest and compares each capture with the same-named capture of an earlier `check --output DIR` run. Schemas: `baselineComparisonSchema` and its parts in `packages/cli/src/baseline.ts`; they enforce one verdict per reason, and that a finding is `verified` exactly when it carries a `proof`. `--output-dir` is an alias of `--output`; it may not be the baseline directory.

The broken baseline is recorded by the same command without `--baseline`. The capture precedes the click, so it is saved; the click is recorded as `timed-out`; that run exits 1.

A finding is `verified` only when **all** of these hold:

1. **Baseline intact.** `check-summary.json` has the runner's `producer`, a matching `summaryHash`, and finished before this run started. Every listed capture's bytes match its sha256, parse as Snapshot 0.1, and give the same findings when `diagnose` is re-run. The baseline is read before the replay. One problem invalidates the whole baseline.
2. **Same manifest content.** Equal `statesHash` (canonical scenarios: viewports, steps, assertions). `baseUrl` is not in the hash; URL equality is checked per capture.
3. **The `diff` rules above** for the pair (including scroll, scale, scenario and runtime version), and the same browser version.
4. **Executed on the target.** The first `click` or `fill` after the capture, in the same checkpoint, with only `wait-for-selector` and `capture` steps between. The runner holds the one live element that carried the key when the capture was taken. The step must act on that very element, still connected, still the only holder of the key. A child, a wrapper, a replacement with the same key or another element does not count. Interactions are never forced, and the manifest cannot express `force`.
5. **An assertion that changed.** An assertion with `proves: "<data-anwc-key>"` fails at every probe for 1 s directly before the step (after Playwright's actionability checks passed) and passes within 1 s of the step's start. It may not use `:focus`, `:hover`, `:active`, `:target` or `:visited`.
6. **The whole checkpoint passes**, including the final evaluation of every assertion.
7. **Pointer rules only, by `click`.** An unforced click must pass Chromium's hit test, which is what the pointer rules measure. A click or fill says nothing about clipping, overflow, text, opacity or viewport position: those findings are `unverified(behavior_not_provable)`.

A failed assertion in the checkpoint makes its disappeared findings `contradicted(behavior_assertion_failed)`. A persisting, new, deleted or hidden target stays `contradicted`. `repairVerified` is true only when the baseline is valid, `passedAll` is true, at least one finding is `verified`, and every capture is `verified` or `no_repair_to_verify`; with `--baseline` that decides exit 0 or 1. A new finding elsewhere therefore fails the gate even though the original finding's own row stays `verified`.

`proves` is optional, so existing manifests stay valid; without it nothing can be verified. `proof.baselineStep` reports how the step ended in the baseline; it is informative.

Limits: the hashes are an integrity check, not a signature, so someone who forges a whole consistent run is not detected. A change that coincides with the step inside the 1 s window is credited to it. An app slower than 1 s stays unverified. Key identity across the two runs is the author key plus tag and role.

## 10. Capture-scoped references (P02)

A bare node id (`n34`) is only meaningful inside one capture: after HMR or a re-capture the same id can belong to a different `.map()` instance. A reference is `c_<8 hex>:<id>`, where the hex is the start of the capture hash (`report.input.captureHash`). Executable source: `packages/protocol/src/node-ref.ts` (`nodeRefSchema`, `formatNodeRef`, `parseNodeRef`, `captureScope`); resolution: `resolveNodeRef` and `resolveFindingRef` in `packages/report/src/query.ts`.

- AgentSummary 0.1 and AgentFindingDetail 0.1 targets, blockers, ancestors and related nodes carry `nodeRef`; findings carry `findingRef`. Both are optional, so results saved before P02 still validate, and are omitted when a stored Report's hash is not hexadecimal. `nodeId` and `findingId` stay bare. Snapshot 0.1 and Report 0.1 are unchanged, so old captures stay viewable and refs are computed on read.
- `report --node-id REF` filters by ref, or with `--query detail` selects the node's single finding. `--finding-id` accepts a `findingRef` (what the text output prints) and, for compatibility, a bare finding id. **A bare finding id is not scoped**: it resolves in whatever file it is given. Use `findingRef` whenever the page may have been captured again.
- The id part may also be a source `siteId` when the file is a Snapshot; `.map()` siblings share one, so that can be ambiguous.

| Given | Refusal (`details.kind`) |
| --- | --- |
| `--node-id n34` | `INVALID_USAGE` (`UNSCOPED_NODE_ID`) |
| A ref from another capture | `CAPTURE_STALE` (`REF_FROM_OTHER_CAPTURE`, with `refScope` and `captureScope`) |
| A ref matching several live instances | `AMBIGUOUS_TARGET` (`REF_MATCHES_MULTIPLE_INSTANCES`, with `candidates`) |
| `--query detail --node-id` on a node with several findings | `AMBIGUOUS_TARGET` (`NODE_HAS_MULTIPLE_FINDINGS`, with finding refs as `candidates`) |
| A ref to a node not in the file | `INVALID_USAGE` (`NODE_NOT_FOUND`) |

Consumer impact: `--node-id n34` used to filter and now fails. `--query detail --finding-id` no longer accepts a node id in place of a finding id. The hash covers the schema-parsed Snapshot, so reformatting a saved file keeps its refs valid, while any change of content does not. The studio's browser bundle aliases `node:crypto` to a real SHA-256 (`packages/studio/src/crypto-shim.ts`, since 2026-11-25), so refs computed there equal the CLI's (property-tested in `tests/unit/report.property.test.ts`). The scope is 32 bits of the hash: two different captures can share it (a constructed pair is pinned in that test), so a ref is a guard against mistakes, not proof of identity.

## 11. Several captures in one run: InspectBatch 0.1

`anwc inspect` captures every URL at every viewport when it is given more than one target: several URLs (`anwc inspect URL1 URL2`), a comma-separated viewport list (`--viewport 390x844,768x1024,1440x900`), or both. Executable schema: `packages/protocol/src/inspect-batch.ts` (`inspectBatchSchema`, `INSPECT_BATCH_MAX_TARGETS`). Builders: `packages/cli/src/inspect-batch.ts`; capture loop: `inspectBatch` in `packages/cli/src/index.ts`.

- **One target is unchanged.** One URL with one viewport (or none) prints a bare Snapshot 0.1 in `data`, byte for byte as before; the batch shape appears only for two or more targets.
- **Order.** URLs in argument order, then viewports in argument order. A URL may appear before, between or after options. At most 50 targets per run (`INVALID_USAGE` / `INVALID_OPTION_VALUE` above that). Every target is validated before a browser starts, so a bad second URL is a usage error with exit 2. A repeated `--viewport` flag still means "the last one wins"; use a list.
- **Isolation.** One browser is launched for the run. Every capture gets its own browser context (no shared cookies, storage or cache) and a fresh navigation, and `--timeout-ms`, `--ready-selector`, `--runtime-only`, `--limit` and `--max-chars` apply to each capture as they would to a single run. Each Snapshot is therefore what a single-target `inspect` of that target produces; ids, clock times and durations differ as they do between any two runs.
- **`--concurrency N`** (1 to 8, default 1) runs up to N captures at the same time, each still in its own context. Results are listed in target order either way. Concurrent captures compete for CPU, so a page whose readiness depends on timing can settle differently than it would alone; keep the default when that matters.

```ts
type InspectBatch = {
  schemaVersion: '0.1';
  kind: 'inspect-batch';
  captures: Array<
    | { index: number; url: string; viewport: { width: number; height: number }; ok: true; exitCode: 0 | 1 | 3; snapshot: Snapshot }
    | { index: number; url: string; viewport: { width: number; height: number }; ok: false; exitCode: 1 | 2; error: EnvelopeError }
  >;
  summary: { captures: number; succeeded: number; failed: number; incomplete: number; findings: { error: number; warning: number; info: number } };
  timingsMs: { browserLaunch: number; total: number };
};
```

A capture's `exitCode` is what a single-target run of it would exit with; `error` is the `error` that run would print (same codes, recovery and `retry`, §7). One failing capture does not stop the others, and the envelope stays `ok:true`: branch on `data.summary.failed` and on each capture's `ok`. Only a failure before any capture (usage, `BROWSER_MISSING`, `BROWSER_LAUNCH_FAILED`) is an `ok:false` envelope.

**Exit code of a batch:** `1` when any capture failed; otherwise `3` when any capture is incomplete or unsettled (`summary.incomplete`); otherwise `1` when any capture met `--fail-on`; otherwise `0`. `2` stays a usage error.

**Text** prints each capture's single-run text under a `[i/N] URL WxH` line (a failed capture prints `ANWC CODE: message` and its recovery line there, on stdout), then one line: `inspect batch | N captures | S succeeded | F failed | I incomplete or unsettled | findings: E error, W warning, I info | one browser launch`.

**`--output FILE`** writes the bare InspectBatch (JSON) or the text. `report`, `diff` and the studio read one Snapshot; give them `captures[i].snapshot`.

Consumer impact: none for single-target runs. A script that passed a comma in `--viewport` used to get a usage error and now gets a batch.

## 12. Why a control is covered: Explain 0.1

`anwc explain URL [--viewport WxH] [--finding ID] [--no-what-ifs]` captures the page once, then explains every `POINTER_BLOCKED_AT_SAMPLES` and `POINTER_PARTIALLY_BLOCKED` finding (or the one `--finding` names: a bare id, or a scoped ref from this same run). Executable schema: `packages/protocol/src/explain.ts` (`explainResultSchema`). Paint-order model: `packages/runtime/src/stacking.ts` (`modelOcclusion`). Stylesheet lines: `packages/cli/src/css-source.ts`. Command: `packages/cli/src/explain.ts`.

For each finding:

1. **Blocker.** The element most of the blocked tap samples landed on (`samples.byBlocker`). Other blockers are named in `limitations`.
2. **Model.** The lowest stacking context containing both elements; each side's representative in it (the outermost stacking context below the shared one on that side, else the nearest positioned ancestor, else the element); its paint layer (`negative-z`, `in-flow`, `z-auto-or-zero`, `positive-z`, `top-layer`) and z-index; and what decided the order (`top-layer`, `paint-layer`, `z-index`, `tree-order`). `trapped` is true only when the target sits inside a real stacking context below the shared one, so its own `z-index` cannot lift it out. In-flow content is ordered by tree order, which is a simplification; a comparison that depends on it has `certainty: "estimated"`.
3. **Check against the browser.** The model's `predictedTop` must be the blocker, which `elementFromPoint` reported. If it is not, the finding is `unexplained` with a reason and the model is shown only as a model. `unsupported` covers a nested target and blocker, a blocker that was not captured, 3D rendering contexts and two different top-layer elements. A page whose hit test changed between the capture and the explanation is `unexplained`.
4. **Declarations.** For the deciding properties (`position`, `z-index` and every property that creates a deciding stacking context), the declaration that wins the cascade (CDP `CSS.getMatchedStylesForNode`, `!important` first). `origin` is `author`, `inline`, `user-agent`, `initial` (nothing declared it) or `unknown`. `location` names `file:line:column` only for CSS files the Vite dev server injects (`<style data-vite-dev-id>`): `known` when the stylesheet text the browser parsed equals the file on disk, `estimated` when it differs but the property is on that line, otherwise null.
5. **What-ifs** (unless `--no-what-ifs`). Each applies inline `!important` declarations to one element, waits two frames, hit-tests the target at the finding's own sample points, removes the declarations and hit-tests again. `restored` is true only when the second result equals the original; after an unrestored what-if the rest are `not-measured`. Plans: the target's `z-index` alone; the target positioned with that `z-index`; the trapping context's `z-index` (when trapped); the blocker's representative at `z-index: auto` (when its z-index is not 0). `pointer-events: none` is never offered.

```ts
type ExplainResult = {
  schemaVersion: '0.1'; kind: 'explain'; url: string; viewport: { width: number; height: number };
  captureId: string; captureScope: string | null;           // matches report refs (§10)
  evidence: { settled: boolean; complete: boolean };
  summary: { pointerFindings: number; explained: number; unexplained: number; unsupported: number };
  explanations: Array<{
    findingId: string; findingRef: string | null; code: string;
    target: Element; blocker: Element | null;               // Element = { nodeId, tag, selector, label, source }
    samples: { tested: number; blocked: number; byBlocker: number };
    status: 'explained' | 'unexplained' | 'unsupported'; reason: string | null;
    model: { sharedContext; target: Side; blocker: Side; decidedBy; predictedTop; certainty; agreesWithHitTest: boolean; sentence: string } | null;
    declarations: Array<{ nodeId; property; value; origin; selector: string | null; location: { file; line; column; status: 'known' | 'estimated'; method } | null }>;
    whatIfs: Array<{ id; description; changes: Array<{ nodeId; declarations: Record<string, string> }>; tested; blockedBefore; blockedAfter: number | null;
      outcome: 'unblocked' | 'partly-unblocked' | 'still-blocked' | 'not-measured'; restored: boolean }>;
    limitations: string[];
  }>;
  limitations: string[]; timingsMs: { capture: number; explain: number; total: number };
};
```

An `explained` finding always has a model that agrees with the hit test (schema-enforced). What-ifs are measured overrides in a throwaway page, not repairs; only `check --baseline` verifies a repair (§9). Paint is not measured. Exit 0, or 3 when the capture was incomplete or unsettled.

## 13. Exact ranges: Sweep 0.2

`anwc sweep URL [--axis width|scroll|text-scale] [--from N] [--to N|auto] [--step N] [--width PX] [--height PX] [--fail-on error|warning|none]` opens one page and runs captures on a grid (`from`, every `step`, and `to`), then bisects every change to 1 px (or 1 unit on `text-scale`). Default `axis` is `width`. Executable schema: `packages/protocol/src/sweep.ts`. Pure grid and bisection: `packages/cli/src/sweep-range.ts` (`gridWidths`, `sweepWidths`, `buildSweepFindings`, `mediaChanges`; re-exported from `packages/cli/src/sweep.ts`). Axis-specific capture setup (resize, scroll, root font-size) lives in `sweep.ts`. Sweep 0.1 JSON is the same shape with `schemaVersion: '0.1'`, no `axis` field, and `measuredWidths` always viewport widths; readers should default missing `axis` to `width`.

- **Width (default).** Resizes the viewport across `--from`..`--to` and runs all nine rules at each width. `--height` fixes the viewport height. Media-query breakpoints are attributed as in 0.1.
- **Scroll.** Fixes the viewport (`--width`, default 390; `--height`, default 900) and steps `scrollY` on the document scroller from `--from` (default 0) to `--to` (default `auto`, the page's maximum scroll after load). Reports pointer findings (`POINTER_BLOCKED_AT_SAMPLES`, `POINTER_PARTIALLY_BLOCKED`) and `OUTSIDE_VIEWPORT` only. Nested scroll containers are not swept.
- **Text-scale.** Fixes the viewport and sets `html { font-size: N% }` from `--from` (default 100) to `--to` (default 300). This is root font sizing (WCAG 1.4.4 style), not browser zoom; px-sized text can differ from real zoom. All nine rules run at each percent.
- **Narrowing.** Between two neighbouring measured positions where a finding is measured present at one and measured absent at the other, the sweep bisects until the change lies between two positions 1 px (or 1 percent) apart.
- **Incomplete evidence.** An unsettled capture proves nothing. An incomplete capture proves the findings it reports, but a finding's absence only when its node was measured in full. A position that cannot show a finding absent is never counted as clean for it and stops narrowing next to it.
- **Identity.** A finding is followed by `code` and node id (`key: "CODE|node:n15"`).
- **Ranges.** Each finding gets maximal ranges where it is present. An edge is `exact` when the outside neighbour (`outside`) is 1 unit away, was settled and complete, and lacked the finding. At the sweep limits `outside` is null.
- **Breakpoints.** On the width axis only: width-based `@media` conditions are evaluated with `matchMedia` at each capture, and changes are narrowed by resizing alone.
- **Cost.** Grid captures plus about log2(step) captures per edge. At most 1,000 grid positions per run.

```ts
type SweepResult = {
  schemaVersion: '0.2'; kind: 'sweep'; axis: 'width' | 'scroll' | 'text-scale';
  viewportWidth?: number;   // fixed viewport width on scroll and text-scale axes
  url: string; height: number; range: { from: number; to: number }; step: number;
  measuredWidths: number[];   // position along the axis (px width, scrollY, or root font-size %)
  unsettledWidths: number[]; incompleteWidths: number[];
  findings: Array<{ key: string; code: string; severity: 'error' | 'warning' | 'info'; target: Element;
    ranges: Array<{ from: number; to: number; start: Edge; end: Edge }>;
    presentAt: number; worst: { width: number; measure: string; value: number } | null; message: string }>;
  breakpoints: Array<{ query: string; changesAt: number; location: { file; line; column; status; method } | null }>;
  summary: { captures: number; findings: number; evidenceComplete: boolean };
  limitations: string[]; timingsMs: { total: number; perCaptureMean: number };
};
```

Not measured on width: a defect only between two grid widths (use `--step 1`), reload-dependent layout, container queries. Not measured on scroll: nested scrollers, rules other than pointer and `OUTSIDE_VIEWPORT`. Not measured on text-scale: browser zoom. Exit 3 when any position was unsettled or incomplete, else 1 when a finding meets `--fail-on`, else 0.

## 14. Near-miss alignment: Align 0.1

`anwc align URL [--viewport WxH] [--tolerance 4]` captures the page once and, among the visible children of each captured element, infers relations that hold within 0.5 px and reports the members that miss them by more than 0.5 px and at most the tolerance (1 to 16 px). Executable schema: `packages/protocol/src/align.ts`. Analysis: `analyzeAlignment` in `packages/cli/src/align.ts`; centring intent: `centringIntent` in `packages/runtime/src/index.ts`.

- **Arrangement.** Siblings stacked without vertical overlap are a column; side by side without horizontal overlap, a row; anything else is skipped.
- **Edges.** Columns: left edges, and text starts (the first text-line box) when the boxes line up; rows: top edges. A near-miss needs a group of at least two members within 0.5 px of each other; in columns, two members alone that disagree are reported as a pair (`subject: null`).
- **Gaps.** Consecutive spaces in a run of three or more siblings with the same tag; the odd gap is reported against the others.
- **Centring.** Only children the page asks to centre (`margin-left` and `margin-right: auto`, or a flex or grid parent that centres its items); the space on the two sides is compared.
- **Acknowledged.** `data-anwc-allow="alignment"` on the subject or an ancestor marks a near-miss `acknowledged`; it stays in the result.

```ts
type AlignResult = {
  schemaVersion: '0.1'; kind: 'align'; url: string; viewport: { width: number; height: number };
  captureId: string; captureScope: string | null; evidence: { settled: boolean; complete: boolean }; tolerancePx: number;
  nearMisses: Array<{ id: string; kind: 'edge' | 'gap' | 'centre'; axis: string; container: Element; subject: Element | null; reference: Element[];
    values: number[]; expected: number | null; measured: number; offsetPx: number; sentence: string; acknowledged: boolean }>;
  held: { edgeGroups: number; gapRuns: number; centred: number; containersCompared: number };
  summary: { nearMisses: number; acknowledged: number };
  limitations: string[];
};
```

A near-miss is a measured offset plus an inference that it was meant to be zero; ANWC does not know the design. Siblings only, one viewport and one state, layout boxes and text-line boxes rather than painted pixels. Exit 0, or 3 when the capture was incomplete or unsettled.

## 15. Scoped interventions: Trial 0.1

Shared engine for `blame`, `capacity` and `try` (not a user-facing command yet). One intervention applies a throwaway change, re-measures a scoped node set with the same rules as `capture`, restores, and records whether the page returned to the before state. Executable schema: `packages/protocol/src/intervene.ts`. Runtime: `remeasure` in `packages/runtime/src/remeasure.ts` (also on `window.__ANWC__.explain`). Orchestration: `packages/cli/src/intervene.ts`.

- **Interventions.** `declaration-off` (CDP `CSS.setStyleTexts`), `class-off` (every `data-anwc-site` instance), `style-set` (inline `!important`), `text-set`, `clone-instances` (append N clones after the last sibling of a site).
- **Observations.** `before`, optional `after`, optional `restored`: each is `{ nodes, findings }` where findings are from `diagnose` on the scoped nodes only.
- **Restore proof.** `restoreVerified` is false when geometry or findings after restore differ from `before`; that run marks later trials `unknown`. Geometry means each scoped node's box, `hasBox`, CSS hidden reasons, viewport, clip, overflow and text-fragment values; findings are compared by code and node. Label text and pointer samples are not compared, except the label of a node a `text-set` changed, so a live page (a ticker, a streaming chart) can still prove restore (`restoreMatches` in `packages/cli/src/intervene.ts`).
- **React safety.** `disturbed` when a `MutationObserver` sees the framework undo a DOM change during the trial (class and structural mutations; inline `style` from `style-set` is ignored).

```ts
type Trial = {
  schemaVersion: '0.1';
  intervention: { kind: 'declaration-off' | 'class-off' | 'style-set' | 'text-set' | 'clone-instances'; /* … */ };
  nodeIds: string[];
  before: { nodes: Measurement[]; findings: Finding[] };
  after: { nodes: Measurement[]; findings: Finding[] } | null;
  restored: { nodes: Measurement[]; findings: Finding[] } | null;
  restoreVerified: boolean | null;
  disturbed: boolean;
  status: 'measured' | 'disturbed' | 'restore-failed' | 'unknown' | 'apply-failed';
  timingsMs: { before: number; apply: number; after: number; restore: number; verify: number; total: number };
  limitations: string[];
};
```

## 16. Cause by ablation: Blame 0.1

`anwc blame URL [--finding ID | --key KEY] [--viewport WxH] [--pairs] [--format text|json]` captures the page once, then for each actionable finding (default: every error and warning finding that is not acknowledged) runs [§15](#15-scoped-interventions-trial-01) trials: `declaration-off` or `class-off` for author rules, and `style-set` for inline author declarations. Each trial re-measures with the same diagnostic rules as `capture`, restores, and proves restore. Executable schema: `packages/protocol/src/blame.ts`. Command: `packages/cli/src/blame.ts`.

- **Candidates.** Author declarations (layout, overflow, size and position properties) matched on the finding's node, its ancestors, flex or grid siblings, pointer blockers and the blockers' ancestors, and single-class utility rules mapped to the element's JSX line like explain.
- **Verdicts.** `decisive` removes the finding (a finding of the same family on the same node counts as still present: `POINTER_PARTIALLY_BLOCKED` becoming `POINTER_BLOCKED_AT_SAMPLES` is protective, not decisive; magnitudes are read from the trial's own finding); `contributing` and `protective` change its magnitude (clip px, overflow px, blocked samples, line budget); `no-effect` is counted only. Every decisive cause reports **collateral**: how many other elements moved more than 1 px and which other finding codes appeared or disappeared, among the re-measured nodes. Each trial re-measures only the finding's scope (the candidate nodes above plus the target's descendants), so a live update elsewhere on the page cannot fail restore. `summary.trials` counts classified causes only; no-effect trials are in each report's `noEffectCount`. Decisive causes are listed with the least collateral first (fewest introduced findings, then fewest moved elements). Trials run with CSS transitions switched off so restore is measured at the end state.
- **Restore.** When restore does not return to the before capture, the trial is `restore-failed` and the rest of that finding's run is `unknown`. `--pairs` reserves an n-choose-2 trial budget when no single removal is decisive (`pairsAttempted`); **pair trial execution** (two removals before one re-measure) is not implemented yet, so a redundant contributing cause such as `white-space` when `overflow` is already decisive never receives a pair trial.
- **Not a repair.** Blame only removes existing lines; it never proves a real edit (only `check --baseline` does).

```ts
type BlameResult = {
  schemaVersion: '0.1'; kind: 'blame'; url: string; viewport: { width; height };
  captureId: string; captureScope: string | null; evidence: { settled: boolean; complete: boolean };
  reports: Array<{
    findingId: string; findingRef: string | null; code: string; target: Element; viewport; evidenceLine: string;
    decisive: Cause[]; contributing: Cause[]; protective: Cause[]; noEffectCount: number; pairsAttempted: number; evidenceUnsettled: boolean;
  }>;
  summary: { findings: number; decisive: number; trials: number; unknownTrials: number };
  limitations: string[]; timingsMs: { capture: number; blame: number; total: number };
};
```

Exit 0 when evidence is complete and every trial restored cleanly, else 3. Blame is data: an unexplained decisive set never fails exit 1.

## 17. How much fits: Capacity 0.1

`anwc capacity URL [--widths 390,768,1440 | --from 320 --to 1920] [--key KEY | --node REF] [--height 900]` opens one page, discovers text and `.map()` list slots, then at each width lengthens the slot's text (repeating its own words) or clones list instances until a finding appears in scope. Executable schema: `packages/protocol/src/capacity.ts` (`capacityResultSchema`). Command: `packages/cli/src/capacity.ts`; trials use `TrialRunner` from [§15](#15-scoped-interventions-trial-01).

**Default slots:** elements with a source line and own text that are an interactive label, declare `data-anwc-expect` or `data-anwc-max-lines`, or are a heading; and source sites rendered two or more times as siblings (a `.map()` list). `--key` or `--node` (capture-scoped ref, §10) limits the run.

**Measured:** for each slot and width, binary search on character count (or item clones) with a coarse scan for non-monotonic behaviour. N is confirmed clean and N+1 not. Trials record whether the DOM intervention was restored and whether React disturbed it (`capacityTrialSchema`, a summary of Trial 0.1 fields). An unbreakable-word row repeats one character without spaces.

**Text output** lists `now`, `fits` per width, the first finding code past the limit, and `already over` when the live page already exceeds the fit.

Exit 0 when the baseline capture is settled and complete and every trial restored; 3 when evidence was incomplete, unsettled, or a restore could not be proven. Results are not repairs; only `check --baseline` verifies a repair (§9).

## 18. Hypothetical edit across widths: Try 0.1

`anwc try URL --edit EDIT [--edit EDIT…] [--from 320] [--to 1920] [--step 16] [--height 900]` sweeps one page across a width range, applies each edit in the live document, sweeps again, restores, and proves restore before reporting what changed. `anwc try URL --before SWEEP.json` compares a saved Sweep 0.1 result with the current page (after a real file edit). Executable schema: `packages/protocol/src/try.ts`. Width grid and 1 px bisection reuse `packages/cli/src/sweep-range.ts` (exported through `sweep.ts` for Sweep readers). Command: `packages/cli/src/try.ts`. Predict-mode `class-off` and `css-off` edits apply through the Trial 0.1 engine (`packages/cli/src/intervene.ts`); `css:`, `add-css` and `class-on` still use try-local stylesheet or DOM helpers where Trial has no matching intervention.

- **Edits.** `css:"file:line decl"`, `css-off:file:line`, `add-css:"rule"`, `class-off:file:line class`, `class-on:file:line class` (refused with `CLASS_NOT_GENERATED` when the class is absent from readable stylesheet text).
- **Findings.** For each finding key: **resolved** (present before, absent after), **introduced**, **unchanged**, each as width intervals. Shared interval logic lives in `compareTryFindings` in `sweep-range.ts`.
- **Movement.** Elements whose layout box changed more than 1 px, with the largest delta and width ranges (`compareTryMovement`).
- **Restore.** After the after-sweep, edits are restored; if findings at the sweep start differ, `restoreProven` is false and `evidenceComplete` is false.

```ts
type TryResult = {
  schemaVersion: '0.1'; kind: 'try'; url: string; height: number; range: { from: number; to: number }; step: number;
  mode: 'predict' | 'compare'; edits: Array<{ raw: string; kind: string }>; beforeFile: string | null;
  measuredWidths: number[]; unsettledWidths: number[]; incompleteWidths: number[];
  resolved: FindingDelta[]; introduced: FindingDelta[]; unchanged: FindingDelta[]; moved: Movement[];
  summary: { resolved: number; introduced: number; unchanged: number; movedElements: number; evidenceComplete: boolean; restoreProven: boolean };
  limitations: string[]; timingsMs: { total: number; perCaptureMean: number };
};
```

Not a repair verdict; only `check --baseline` can grade a real edit. Predictions are in-page only (PostCSS, Tailwind JIT, HMR can differ). Exit 0 when evidence is complete and restore is proven, else 3.

## 19. Learned layout contracts: LayoutContract 0.1

`anwc contract learn URL [--from 320] [--to 1440] [--step 16] [--height 900] --output layout.contract` sweeps a healthy build, infers geometric relations that hold at every measured width and state, and writes a reviewable text contract. `anwc contract check URL layout.contract` re-sweeps a later build and reports broken relations with width ranges (bisection reuse in `packages/cli/src/sweep-range.ts`). Executable schemas: `packages/protocol/src/contract.ts` and text helpers in `packages/protocol/src/contract-text.ts`. Command: `packages/cli/src/contract.ts`.

- **Relations (stamped elements only).** `stays-in-viewport`, `stays-reachable`, `inside`, `no-overlap`, `equal-width`, `equal-gap`, `left-aligned`, `same-row` (the last two only over whole ranges between breakpoints).
- **Matching.** Author key first, then source site; unmatched contract elements are reported as `unmatched`, never as broken.
- **Output.** Plain text, one relation per line; broken lines name the relation, elements, slack or spread, and `from–to` px where it fails.
- **Not a verdict.** Broken relations are data; exit 0 when evidence is complete, else 3. Optional `--fail-on` is reserved for a later card.

```ts
type ContractLearnResult = {
  schemaVersion: '0.1'; kind: 'contract-learn'; url: string; contract: LayoutContract;
  summary: { relations: number; states: number; measuredWidths: number; evidenceComplete: boolean };
  limitations: string[]; timingsMs: { total: number; perCaptureMean: number };
};

type ContractCheckResult = {
  schemaVersion: '0.1'; kind: 'contract-check'; url: string; contractFile: string; contract: LayoutContract;
  broken: Array<{ kind: string; line: LayoutContractLine; ranges: WidthRange[]; message: string; state: string }>;
  unmatched: Array<{ ref: ContractElementRef; reason: string }>;
  summary: { relations: number; broken: number; unmatched: number; evidenceComplete: boolean };
  limitations: string[]; timingsMs: { total: number; perCaptureMean: number };
};
```

## 20. Agent surfaces: `anwc skills` and `anwc mcp` (P06, P07)

Added 2026-12-13. Both are additive: `skills` and `mcp` join `ENVELOPE_COMMANDS` in `packages/protocol/src/envelope.ts`; the envelope version stays 0.1.

**`anwc skills get [anwc|verify|findings|tools]`, `anwc skills list`.** Prints the usage skill bundled in the CLI package (`packages/cli/skills/anwc/SKILL.md` and `references/*.md`, shipped through `files`), so the text matches the installed version. `--format json` gives `{ schemaVersion: '0.1', kind: 'skill', topic, file, text, topics, version }` in the envelope. Source: `packages/cli/src/skills.ts`.

**`anwc mcp`.** A Model Context Protocol server on stdio (newline-delimited JSON-RPC 2.0; protocol versions 2025-06-18, 2025-03-26, 2024-11-05). Methods: `initialize` (with a short `instructions` string that points to `anwc_skills_get`), `ping`, `tools/list`, `tools/call`; anything else is `-32601`. Tools: `anwc_skills_get`, `anwc_inspect`, `anwc_check`, `anwc_diff`, `anwc_report`, `anwc_explain`, `anwc_blame`, `anwc_sweep`, `anwc_try`, `anwc_capacity`, `anwc_align`, `anwc_doctor`. Each call runs this CLI in a child process with `--format json` (`check` always prints JSON, `doctor` gets `--json`), and the tool result's text is exactly that Envelope 0.1. `isError` is true only when the envelope is `ok:false` or nothing was printed; a failed gate with `ok:true` (for example `check` without `repairVerified`) is data, with the exit code in `_meta.exitCode`. Input schemas are built from `MCP_TOOLS` (`packages/cli/src/mcp.ts`); unknown properties, wrong types and values outside an enum are refused before anything runs. The drift test (`tests/unit/skills-mcp.test.ts`) checks every tool flag against the usage text of its own command.

**`anwc --help`, `anwc COMMAND --help`, `anwc --version`.** `--help` lists the commands (exit 0; bare `anwc` prints the same to stderr, exit 2); `COMMAND --help` prints that command's usage line and options, exit 0; `--version` prints the CLI package version.
