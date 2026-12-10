# Tools round 2: review, fix list and the plan through 0.2

Written 2026-12-11 by the reviewing session, after T0–T4 were built on local branches by parallel agents. This is the working document for every agent who touches round 2 from now on. Read it after [TOOLS_ROUND_2](../TOOLS_ROUND_2.md) (what each tool is) and [the swarm ledger](tools-round-2-swarm.md) (who built what).

**Goal of this document:** an agent can pick up any task below and finish it without asking the maintainer anything. The decisions that would otherwise come back as questions are already made in §2. If a task truly cannot proceed under them, stop that task, write the question in your hand-back, and carry on with another task.

## 1. What the review found (2026-12-11)

Branch heads reviewed: T0 `bf46c0d`, T1 `b93125b`, T2 `0b0e9fd`, T3 `16d466a`, T4 `404f46b`. All are based on `main` at `5ce18f6`, and none is merged or pushed.

**Verified.** Each branch was checked in its own worktree on Windows, Node 24, from PowerShell. `npm run build`, `npm run typecheck` and the focused unit tests each exited 0:

| Branch | Unit tests |
| --- | --- |
| T0 | `intervene` and `intervene.property`: 5 |
| T1 | `blame` and `intervene`: 12 |
| T2 | `capacity` and `intervene`: 11 |
| T3 | `try`, `sweep` and `intervene`: 27 |
| T4 | `sweep` and `try`: 24 |

**Not verified.**
- **No browser test was run by the reviewer.** Port 4178 was held by a tools-lab dev server that one agent left running from the T2 worktree. With `reuseExistingServer`, every branch's browser tests would have run against T2's code, so the browser results in the hand-backs cannot be trusted either (see F1).
- **Merging is not clean.** T0 then T1 merges cleanly. T2 on top of that conflicts in 11 files: AGENTS.md, PROTOCOL, the tools-lab `main.tsx` and `styles.css`, `package.json`, `cli/src/index.ts`, `cli/src/intervene.ts`, `protocol/src/envelope.ts`, `protocol/src/index.ts`, `demo-tools.mjs` and `doc-drift.test.ts`. T3 and T4 were not tried on top.

**Defects and gaps** (the IDs are used in §4):

| ID | Severity | What | Evidence |
| --- | --- | --- | --- |
| D1 | **high** | The React watch in `intervene.ts` flags *every* DOM mutation, including the intervention's own change. A `text-set` or `clone-instances` trial therefore marks itself `disturbed`, which is why capacity trials are "often disturbed". T1 fixed this on its own copy (`watch.clear()` after apply, then wait 4 frames before reading the flag); T2 did not. | `git diff tools2/t0-intervention-engine tools2/t1-blame -- packages/cli/src/intervene.ts` |
| D2 | **high** | There are two incompatible fixes for the tsx `__name` problem in functions sent to the page. T1 adds a page shim (`ensurePageEvaluateShim`) once per trial; T2 rewrites page functions as `new Function` strings. Keep one. | Same diff against `tools2/t2-capacity` |
| D3 | medium | The T0 "property test" never intervenes. It checks that `measurementsEqual` accepts identical arrays. The card asked for random real interventions with the restore proven. Restore safety currently rests on one example test. | `tests/unit/intervene.property.test.ts` on T0 |
| D4 | medium | The independent oracles in the cards are missing. T1: delete the line for real, the finding goes away. T2: React renders `?len=N` and `?len=N+1`. T3: the predicted edit matches the real edit. T1 `--pairs` was never run. | Hand-backs in the swarm ledger |
| D5 | medium | No tool has run on a real app. The plan requires it. The key case is `blame` on the solar dashboard, where `min-h-[360px]` (`TradingChart.tsx:291`) should be decisive. | — |
| D6 | low | Every branch copies the T0 STATUS paragraph, and T4's STATUS says blame, capacity and try are "not built". STATUS needs one rewrite at integration. | `git diff main tools2/t4-sweep-axes -- docs/STATUS.md` |
| D7 | low | No performance budget was measured: T0 asked for `remeasure` under 15 ms for 50 nodes. | T0 hand-back |
| F1 | **process** | Port collisions between worktrees. The specs hard-code `127.0.0.1:4178`, and Playwright reuses whatever server answers there, so a run can silently test another branch's code. | `playwright.config.ts:25`, 3 specs |

## 2. Standing decisions (do not ask; follow these)

These are the reviewer's defaults. The maintainer can overrule any of them by editing this section. Until then, they bind.

1. **Merge before validating, but label it honestly.** A tool may land on `main` when its unit and browser tests pass on the integrated branch. STATUS then calls it **built, not validated** until its oracle (D4) and a real-app run (D5) are recorded. It becomes **validated** only with both. README and POSITIONING mention only validated tools.
2. **One integrator.** Only the agent holding task I1 merges into `main`. The others push fixes to their own card branches and say so in the ledger.
3. **Fix on the card branch, merge once.** Fixes that belong to one card (D3, D4) go on that card's branch, rebased on the integration branch. Fixes to shared code (`intervene.ts`, D1 and D2) are made once, by the integrator, during the merge.
4. **Shared engine choices.** Keep T1's semantics: reset the watch after `apply()`, wait 4 frames, then read it. Keep the shim approach for `__name` (one call, covers every evaluate). Drop T2's `new Function` rewrites unless a test fails without them; if one does, keep only that function and say why in a comment.
5. **Ports** (F1, task W0): each worktree gets its own ports through environment variables. Nobody stops a dev server they did not start. If a needed port is taken, use another port; never reuse a server whose origin you have not checked.
6. **Real apps.** Use only copies under `artifacts/real-apps/<name>` (git-ignored). Never edit, commit to, or push the original repository. Allowed apps: the solar dashboard copy (already there) and `Almond/apps/desktop` (copy it). Anything else needs the maintainer.
7. **Numbers in docs** come from a command recorded in HISTORY with its exit code. Example outputs that are not measured are labelled illustrative.
8. **Contract versions.** New result shapes start at `0.1` (Trial, Blame, Capacity, Try). `Sweep` goes to `0.2` with T4, and readers of `0.1` keep working. PROTOCOL section numbers on `main` after integration: §15 Trial, §16 Blame, §17 Capacity, §18 Try, §19 LayoutContract (T6). Renumber as needed in the merge; nothing outside the repo depends on them yet.
9. **Exit codes** follow `explain` and `align`: 0 for data, 1 for a structured error or a failed `--fail-on` gate, 2 for usage, 3 for incomplete evidence. Disturbed or unrestored trials make a result incomplete (3), never clean.
10. **What needs the maintainer:** npm publish (0.2 stays tarball-only per decision above), tagging a release, changing CI settings or secrets, running the paired study (P17) with real subjects, and any claim of agent benefit. Everything else in this document an agent may do and push.

## 3. How every agent works here

- Read: AGENTS.md (binding), [TOOLS_ROUND_2](../TOOLS_ROUND_2.md), this document, and your task.
- **Worktree:** `.worktrees/<task-id>`. Inside it, run `npm install`, `npm run build`, then set your ports (W0) before any browser test.
- **Before a push:** rebase on the integration branch (or on `main` once I1 has landed), then run `npm run typecheck` and your focused tests from PowerShell.
- **Ledger:** add one row to the status table in [tools-round-2-swarm.md](tools-round-2-swarm.md) when you start and when you finish. Give the task ID, the branch, the commit, the commands with exit codes and counts, and what was *not* verified.
- **Hand-back:** files changed, commands with counts, what was not verified, and decisions you made that §2 did not cover. Add any new decision to §2 so the next agent inherits it.

## 4. Tasks

The order is drawn below. Tasks on the same line can run in parallel.

```text
W0 ports ─► I1 integrate T0–T4 ─► V1 blame oracle │ V2 capacity fix+oracle │ V3 try oracle │ V4 engine property test
                                   ─► V5 real-app runs ─► T5 demo+docs ─► R1 release 0.2 prep
                                   T6 contracts can start after I1 (independent of V*)
```

### W0. Per-worktree ports (S, do first; blocks every browser run)

- `playwright.config.ts`, the browser specs and `scripts/demo-*.mjs` read their ports from the environment, with the current values as defaults: `ANWC_SHOP_PORT` (4173 under Playwright), `ANWC_LANDING_PORT` (4176), `ANWC_DASHBOARD_PORT` (4177) and `ANWC_LAB_PORT` (4178).
- Specs build their URLs through one helper, `tests/browser/ports.ts`; no literal `127.0.0.1:41xx` remains in `tests/browser`. Add a unit test that greps for literals.
- `reuseExistingServer` stays `!process.env.CI`, so local reuse is safe again once ports are distinct.
- Document in AGENTS.md (Ports, and Git worktrees): "each worktree sets distinct `ANWC_*_PORT` values, for example 4178 + 10×n".
- **Done when:**
  - The whole browser suite passes with the default ports.
  - `tools-lab`, `sweep` and `explain` specs pass with `ANWC_LAB_PORT=4278` while another server holds 4178.
  - CI stays green.

### I1. Integrate T0–T4 into `main` (M, one agent)

On branch `tools2/integration` from `main`:
1. Merge T0, then T1.
2. Merge T2. Resolve the conflicts by keeping both sides' additions (commands, cases, demo steps, PROTOCOL sections, doc-drift entries).
3. In `intervene.ts`, apply §2.4 (fixes D1 and D2).
4. Merge T3, then T4. T4 already contains T3 and T0, so expect conflicts only where T1 and T2 touched the same lists.
5. Rewrite STATUS once (D6): one paragraph for T0 and one per tool, each saying **built, not validated** and naming what is missing.

**Gates on the integrated branch, in this order; record each with its exit code and counts:**
- `npm run build`
- `npm run typecheck`
- `npm run test:unit`
- `npm run test:browser` (with W0 ports)
- `npm run demo`, `npm run demo:cheat` and `npm run demo:tools` (with the blame, capacity, try and sweep-axis steps)
- After the D1 fix, run capacity on `?case=capacity` and record the share of trials that come back `disturbed`. **Target: none** on the lab. If any remain, list them with the mutation that triggered them; do not loosen the watch to hide them.

Then fast-forward `main`, push, and watch CI on both Windows and Linux. A red CI is fixed or reverted the same day.

Also commit the coordinator's uncommitted `.gitignore` line (`.worktrees/`) and `docs/plans/`.

### V1. Blame oracle and pairs (M) — fixes D4 for T1

- Generator: random small CSS cases (a card, a clipping parent, one to three causes among `white-space`, `overflow`, `width`, `height`, `min-height`, `padding`, `grid-template-columns`), seeded like `tests/property/config.ts`.
- For every decisive cause, make a disposable copy, really delete that line, let Vite reload, run `inspect`, and the finding must be gone. For every no-effect declaration in a sample of 5, deleting it must leave the finding.
- Record the agreement rate in HISTORY, like `explain`'s 156/160. Report disagreements by case; do not drop them.
- Run `--pairs` on a case built so that two causes are each redundant (removing either alone leaves the defect).
- **Done when:** at least 50 generated cases and the rate recorded. Disagreements become BUG_LEDGER rows, or are listed as limits in PROTOCOL §16.

### V2. Capacity: re-measure after the engine fix, then the oracle (M) — D1 and D4 for T2

- With I1's watch fix in place, re-run the capacity browser tests. Any trial still `disturbed` on the lab is a bug to explain.
- Oracle: at two widths for each slot in `?case=capacity`, React renders `?len=N` (the reported capacity) and `inspect` is clean; at `?len=N+1`, `inspect` reports the stated code. The same applies to `?items=N` and `N+1`.
- Monotonicity: add one lab slot whose behaviour is non-monotonic (for example, it wraps to a second line and then fits), and check that it is reported as non-monotonic, not as a number.
- **Done when:** the oracle passes for every lab slot, and the disturbed share is recorded.

### V3. Try oracle (M) — D4 for T3

- For each of these edits on `band-clip`:
  - `css:"… white-space: normal"`
  - `css-off` of `overflow: hidden`
  - `add-css:".tier button { min-width: 0 }"`
  - a `class-off` on the utility case

  apply the same edit to a disposable copy, run a real `sweep` there, and compare the resolved and introduced ranges. They must match within 1 px.
- `class-on` with a class missing from the generated CSS must return `CLASS_NOT_GENERATED`.
- Add `npm run demo:try`, which shows two candidate fixes side by side, as in the plan.
- **Done when:** every comparison matches, or each mismatch is recorded with its cause.

### V4. Engine restore property test (S) — fixes D3 and D7

- A fast-check property over the tools-lab cases and the shop: pick a random intervention kind, a random stamped node, and a random value (declaration, class, text length, clone count). Run the trial, then `restoreVerified` must be true. If restore fails, every later trial in that run is `unknown`.
- Also add a benchmark that logs `remeasure` time for 50 nodes on the lab, and fails only above 50 ms (CI machines vary). Record the local number in HISTORY.

### V5. Real-app runs (M) — D5; one agent, after I1

- On `artifacts/real-apps/solar` (port 5190), run `blame`, `capacity`, `try` and `sweep --axis scroll|text-scale`.
  - **Expected:** `blame` names `min-h-[360px]` at `TradingChart.tsx:291` as decisive for the blocked tabs.
  - Check by hand with a real edit in the copy, then revert it.
- Repeat on a copy of `Almond/apps/desktop` (React 19, Tailwind 4, a router).
- Record what each tool found, what was wrong, and its runtime. Fix the tool bugs found, with BUG_LEDGER rows, the way the 2026-12-01 run did (N9–N11).
- **Done when:** both apps are recorded in HISTORY. A tool whose oracle (V1–V3) and real-app run both passed is marked **validated** in STATUS.

### T5. Demo, docs, positioning (S) — after V1–V3

As in [TOOLS_ROUND_2 T5](../TOOLS_ROUND_2.md):
- `npm run demo:experiments` runs in CI;
- README (one table of all the tools; validated ones only), POSITIONING (the prior art and pitch line from the plan), CONCEPTS terms, STATUS and HISTORY;
- record a short terminal capture for the README (the same approach as `docs/media/demo.png`).

### T6. Learned layout contracts (M) — after I1

As in [TOOLS_ROUND_2 T6](../TOOLS_ROUND_2.md). It builds on T3's range helpers (`sweep-range.ts`). Its noise rate on a harmless edit is the headline number. Measure it before writing any pitch.

### R1. Prepare 0.2.0 (S) — after T5; the maintainer tags

- Version bump content only: create `CHANGELOG.md` (none exists yet), the `0.2.0-alpha.0` versions, and `npm run pack:packages`. Test the consumer install against the packed tarballs (`tests/unit/consumer.test.ts`), and follow [USE_WITHOUT_CHANGING_YOUR_PROJECT](../USE_WITHOUT_CHANGING_YOUR_PROJECT.md) on one real app copy.
- **Stop there.** Tagging and publishing are the maintainer's (§2.10).

## 5. Longer term: after round 2

The order is chosen so that each step produces evidence the next one needs. Each milestone has an exit test, so nobody has to ask "is this done?".

| Milestone | What | Exit test |
| --- | --- | --- |
| **M1. Round 2 validated** | W0, I1, V1–V5 | Every experiment tool has its oracle rate and two real-app runs recorded. CI green. |
| **M2. Agents can reach it** | [PHASE_4](../PHASE_4.md) P06 (skill compiled into the CLI), P07 (an MCP server that runs the CLI underneath), P04 (output that starts with a skeleton) | An agent in a fresh session can call `inspect → blame → try → check --baseline` from the skill alone, without reading the repo. One scripted transcript recorded. |
| **M3. The loop** | P08 (watch mode: re-run the declared states on hot reload) plus `try` as a pre-edit check | A file edit in the lab triggers a verdict in under 5 s. The demo shows the agent picking a fix with `try` before editing. |
| **M4. Proof** | P17, the paired study, with conditions `ordinary` vs `anwc-assisted` and the tools round 2 tools enabled | Results recorded under [EVALUATOR_SETUP](../EVALUATOR_SETUP.md). Only then may any doc claim an agent benefit. **The maintainer runs it.** |
| **M5. Reach** | 0.2 public on npm, then Next.js or other frameworks, only if M4 shows a benefit | The maintainer's decision. |

**Maintainer decisions (2026-12-11, binding for agents):**
- **P07 MCP server:** **yes** — proceed with M2 after M1 (PHASE_4 P07; CLI-derived MCP, skill-aligned).
- **P08 watch loop:** **yes** — proceed with M3 after M2 (hot-reload re-run, `try` as pre-edit check).
- **P17 paired study:** still needs subjects, budget and date; **maintainer runs it**; no agent-benefit claims until then.
- **0.2 distribution:** **packed tarballs only** (same as 0.1); **no npm publish** for 0.2 unless the maintainer edits this line. R1 stops at `pack:packages` + consumer test.

Ideas parked for round 3, with the reason each waits:
- **State explorer** (discover menus and dialogs, run the rules in each). Large, and it needs M3's loop to be useful.
- **Plain-language checks that compile to manifests with `proves`.** Small, but only worth it once M2's skill exists.
- **Time axis for `sweep`.** Rare and flaky.
- **The 1,500-node budget and noise from `overflow-x-auto` ribbons.** Rule and runtime work; take them when a real-app run is blocked by them.

Revisit this table when M1 closes, and record the decision in HISTORY.
