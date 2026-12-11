# Tools round 2 — parallel swarm (2026-12-11)

Plan source: [TOOLS_ROUND_2.md](../TOOLS_ROUND_2.md). **Review plan (binding): [tools-round-2-review.md](tools-round-2-review.md).** Coordinator on `main`; active integration branch `tools2/integration` in `.worktrees/tools2-i1`.

## Post-review tasks (2026-12-11)

| ID | Branch / worktree | State | Notes |
| --- | --- | --- | --- |
| W0 | `tools2/w0-ports` | **Done** (`23e32e9`) | `ANWC_*_PORT`, `tests/browser/ports.ts`, literal grep test |
| I1 | `tools2/integration` (`06b9a99`) | **Gates green** | [I1 integrate T0–T4](72df3a0e-e5d6-4c29-a571-3acd6ebb81cd): build/typecheck/unit **569**/browser **86** (`ANWC_LAB_PORT=4278` if 4178 is foreign), demo/demo:cheat/demo:tools **0**; D1 capacity **0%** disturbed |
| T6 | `tools2/t6-contract` / `integration` | **Merged** (`cb5b7de`, docs `8ac2de4`) | [T6 rebase on integration](7b74d3d2-c197-456c-ad4b-8d4b36c65fa7): 6 unit + 2 browser on integration |
| V3 | `tools2/v3-try-oracle` (`5305f70`) | **Done (local)** | [V3 try oracle](1dfb0e80-1a6c-4e8a-91ab-39bc9145155b): 4/4 band-clip within 1 px; 6 unit + 2 browser; `demo:try` 0 — **rebase onto `06b9a99` before merge** |
| V4 | `tools2/v4-intervene-property` (`b4d82fc`) | **Done (local)** | [V4 intervene property](c9800e71-7323-4272-8005-60394cf62c82): 5 unit + 7 browser; remeasure 4.80 ms — **rebase onto `06b9a99` before merge** |
| V1 | `tools2/v1-blame-oracle` (`3f7c4e2`) | **Done (local)** | [V1 blame oracle](0863513e-6aba-475a-b8a6-764af954218d): **81/81** decisive over **50** cases; 11 unit + 4 browser; on `tools2/integration` (`06b9a99` ancestor) — **pair execution** not implemented (budget only) |
| V2 | `tools2/v2-capacity-oracle` (`2bc747a`) | **Done (local)** | [V2 capacity oracle](2c5c6a9f-3f31-4882-89a4-7fe5d9e29f2c): 7 unit + 5 browser; **0%** disturbed; `?len`/`?items` oracles — CLI `non-monotonic` on lab slot not E2E at 390/768; **rebase onto `06b9a99` before merge** |
| V5, T5, R1 | — | Queued | After V1–V4 |

**Maintainer (2026-12-11):** P07 MCP **yes**, P08 watch **yes**, 0.2 **tarball-only** (no npm publish).

## Merge order

1. `tools2/t0-intervention-engine` (blocks T1–T3)
2. `tools2/t3-try` before `tools2/t4-sweep-axes` — T3 owns `packages/cli/src/sweep-range.ts`; T4 extends axes there, do not duplicate grid/bisection in `sweep.ts`
3. After T0: rebase `tools2/t1-blame`, `tools2/t2-capacity`, `tools2/t3-try` onto T0, then merge T3 → rebase T4 on T3 → merge T4
4. Later: T5 after T1–T3; T6 after T3

## Tracks

| Card | Branch | Agent | Depends |
| --- | --- | --- | --- |
| T0 | `tools2/t0-intervention-engine` | intervention-engine | — |
| T4 | `tools2/t4-sweep-axes` | sweep-axes | — |
| T1 | `tools2/t1-blame` | blame | T0 (rebase when T0 lands) |
| T2 | `tools2/t2-capacity` | capacity | T0 |
| T3 | `tools2/t3-try` | try | T0 |

## Setup (each worktree)

```powershell
npm install
npm run build
```

Run Vitest and Playwright from PowerShell. Touch only each card's **Own** files in TOOLS_ROUND_2.md.

| V2 | `tools2/v2-capacity-oracle` | **Done** (local) | Capacity oracle browser tests (`?len` / `?items`), disturbed 0%, unit 7 + browser 5; worktree `.worktrees/tools2-v2` |

## Status (coordinator ledger)

| Card | Branch | State | Notes |
| --- | --- | --- | --- |
| T0 | `tools2/t0-intervention-engine` | **Done** (`bf46c0d`, local) | [T0 intervention engine](7617b87b-d281-4871-aa05-f1786145c432): 5 unit + 3 browser; PROTOCOL **§15 Trial 0.1** |
| T1 | `tools2/t1-blame` | **Done** (`b93125b`, local) | [T1 rebase onto T0](e6cb6f5d-0dd3-4b03-b966-d22d3c363020): §16 Blame, `TrialRunner`; 8+2 unit/browser + `demo:blame`; **+14 lines `intervene.ts` fixes on T1 only** (backport to T0 or merge T1 right after T0) |
| T2 | `tools2/t2-capacity` | **Done** (`0b0e9fd`, local) | [T2 rebase onto T0](3738dc1e-cf3a-45f9-ae7d-662a4d5db4e0): §17 Capacity, `TrialRunner` text-set/clone; tools-lab blame+capacity; 16 unit + 5 browser + `demo:capacity` |
| T3 | `tools2/t3-try` | **Rebased on T0** (`16d466a`) | [T3 rebase onto T0](943ba900-5bf2-4720-841a-797d6763f736): §18 Try; `intervene` for class-off/css-off; 23 unit + 1 browser |
| T4 | `tools2/t4-sweep-axes` | **Done** (`404f46b`, local) | [T4 sweep](d022f4b4-0f41-4fb6-838d-7416d3f48695) + verified [T4 rebase onto T3](02beab79-7d0a-4a09-9626-b4e84b8605ed): Sweep 0.2, axes in `sweep-range.ts`; 20 unit + 6 browser + `demo-tools` sweep steps |
| V4 | `tools2/v4-intervene-property` | **Done** (local) | From `tools2/integration`: fast-check restore property (`intervene.property.spec.ts`, 3) + remeasure 50-node gate 4.80 ms (`intervene.spec.ts`, 4); unit 5/5; see [review §V4](tools-round-2-review.md) |

**Integration branch (`tools2/integration`):** T0–T6 + W0 merged; I1 gates recorded in HISTORY @ `06b9a99`. **Not on `main` yet** (no push until sign-off). T5/R1 still queued after V*.

**Merge hazards:** `examples/tools-lab`, `demo-tools.mjs`, `sweep.ts` / `sweep-range.ts`, PROTOCOL §13–§18 — resolve when landing T1+T2 before or after T3/T4. **`packages/cli/src/intervene.ts`:** T1 (`b93125b`) and T2 (`0b0e9fd`) both patched tsx/React-watch on top of `bf46c0d` — **reconcile one combined fix** when merging T1 then T2 (do not keep both diffs blindly).

**PROTOCOL stack (target on `main`):** §15 Trial, §16 Blame, §17 Capacity, §18 Try, §13 Sweep 0.2 (axis).

**Known gaps (post-I1):** blame pair **execution** (V1 budget only); V2 non-monotonic E2E (optional); rebase/merge V2–V4 onto `06b9a99` (V1 ready to merge); V5 real-apps; T5 docs/CI. Port **4178** / `reuseExistingServer`: foreign vite on 4178 or 4278 still causes wrong `file` paths in explain/sweep — free the target port or set `CI=1` for a fresh webServer.

**T1 partial logic (post-rebase):** pair ablation budget-only; `class-off` limited to `*-util`; inline author rules use style-set only.

**T2 gaps:** `text-set` trials often `disturbed: true` under React; item-capacity oracle / real-app not run; `intervene` `__name` risk on remaining CDP evaluate paths until T1+T2 intervene merge.

## Integration (coordinator)

After maintainer sign-off: fast-forward **`main`** to `tools2/integration` (`06b9a99`), push, watch CI. Until then keep work on `.worktrees/tools2-i1`. Next parallel work: **rebase V1–V4** onto integration tip, then **V5**, **T5**, **R1** (tarball-only 0.2).