# Tools round 2 — parallel swarm (2026-12-11)

Plan source: [TOOLS_ROUND_2.md](../TOOLS_ROUND_2.md). **Review plan (binding): [tools-round-2-review.md](tools-round-2-review.md).** Coordinator on `main`; active integration branch `tools2/integration` in `.worktrees/tools2-i1`.

## Post-review tasks (2026-12-11)

| ID | Branch / worktree | State | Notes |
| --- | --- | --- | --- |
| W0 | `tools2/w0-ports` | **Done** (`23e32e9`) | `ANWC_*_PORT`, `tests/browser/ports.ts`, literal grep test |
| I1 | `tools2/integration` (`32f2c2a`) | **Gates pending** | Merges T0–T6 + W0 port fix in browser specs; [I1 integrate T0–T4](72df3a0e-e5d6-4c29-a571-3acd6ebb81cd) — resume `test:browser` / `demo*` |
| T6 | `tools2/t6-contract` / `integration` | **Merged** (`cb5b7de`, docs `8ac2de4`) | [T6 rebase on integration](7b74d3d2-c197-456c-ad4b-8d4b36c65fa7): 6 unit + 2 browser on integration |
| V1–V4 | `tools2/integration` | **Queued** | Oracles + intervene property test (review §V1–V4) |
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

## Status (coordinator ledger)

| Card | Branch | State | Notes |
| --- | --- | --- | --- |
| T0 | `tools2/t0-intervention-engine` | **Done** (`bf46c0d`, local) | [T0 intervention engine](7617b87b-d281-4871-aa05-f1786145c432): 5 unit + 3 browser; PROTOCOL **§15 Trial 0.1** |
| T1 | `tools2/t1-blame` | **Done** (`b93125b`, local) | [T1 rebase onto T0](e6cb6f5d-0dd3-4b03-b966-d22d3c363020): §16 Blame, `TrialRunner`; 8+2 unit/browser + `demo:blame`; **+14 lines `intervene.ts` fixes on T1 only** (backport to T0 or merge T1 right after T0) |
| T2 | `tools2/t2-capacity` | **Done** (`0b0e9fd`, local) | [T2 rebase onto T0](3738dc1e-cf3a-45f9-ae7d-662a4d5db4e0): §17 Capacity, `TrialRunner` text-set/clone; tools-lab blame+capacity; 16 unit + 5 browser + `demo:capacity` |
| T3 | `tools2/t3-try` | **Rebased on T0** (`16d466a`) | [T3 rebase onto T0](943ba900-5bf2-4720-841a-797d6763f736): §18 Try; `intervene` for class-off/css-off; 23 unit + 1 browser |
| T4 | `tools2/t4-sweep-axes` | **Done** (`404f46b`, local) | [T4 sweep](d022f4b4-0f41-4fb6-838d-7416d3f48695) + verified [T4 rebase onto T3](02beab79-7d0a-4a09-9626-b4e84b8605ed): Sweep 0.2, axes in `sweep-range.ts`; 20 unit + 6 browser + `demo-tools` sweep steps |

**Swarm code complete (T0–T4).** T5/T6 not started. **T4 does not include T1/T2** (parallel forks from T0).

**Merge hazards:** `examples/tools-lab`, `demo-tools.mjs`, `sweep.ts` / `sweep-range.ts`, PROTOCOL §13–§18 — resolve when landing T1+T2 before or after T3/T4. **`packages/cli/src/intervene.ts`:** T1 (`b93125b`) and T2 (`0b0e9fd`) both patched tsx/React-watch on top of `bf46c0d` — **reconcile one combined fix** when merging T1 then T2 (do not keep both diffs blindly).

**PROTOCOL stack (target on `main`):** §15 Trial, §16 Blame, §17 Capacity, §18 Try, §13 Sweep 0.2 (axis).

**Known gaps (hand-backs):** T0 performance/oracles; T1 `--pairs` not run, declaration-off/style-set fallbacks; T3 try oracle + `demo:try`; T4 real-app; port **4178** fights between worktrees — run browser tests one worktree at a time.

**T1 partial logic (post-rebase):** pair ablation budget-only; `class-off` limited to `*-util`; inline author rules use style-set only.

**T2 gaps:** `text-set` trials often `disturbed: true` under React; item-capacity oracle / real-app not run; `intervene` `__name` risk on remaining CDP evaluate paths until T1+T2 intervene merge.

## Integration (coordinator)

Suggested merge into `main` (after sign-off, PowerShell from repo root):

1. `git merge tools2/t0-intervention-engine`
2. `git merge tools2/t1-blame` then `tools2/t2-capacity` (expect tools-lab conflicts)
3. `git merge tools2/t3-try`
4. `git merge tools2/t4-sweep-axes` (should align with T3 if already merged; else merge T4 brings T3+T0 only)

Then `npm run build`, `npm run typecheck`, focused card tests, optional `npm run test:integration`. Queue **T5** (`demo:experiments`, docs, POSITIONING) — includes fixing full `demo:tools` once T1–T3 are on `main` (T4 noted `try` step fails on unmerged branches).