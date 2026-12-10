# Agent board: how agents hand work to each other without a person in the middle

A file-based task board and message inbox, shared by every worktree of this repository and by any agent that can run a shell command: a Claude Code session, a headless `claude -p` worker, a Cursor agent, or a person. There is no server and no port. Agents read and write files under a lock, and a watcher turns new events into notifications.

Code: `scripts/agents/board.mjs` (the board), `scripts/agents/dispatch.mjs` (launches headless workers). Tests: `tests/unit/agent-board.test.ts`. Tasks for the current round: `docs/plans/tools-round-2-tasks.json`, from [the review](plans/tools-round-2-review.md).

## Where things are

| What | Where | In git? |
| --- | --- | --- |
| Task definitions (id, title, depends, branch, brief) | `docs/plans/*-tasks.json` | yes |
| Live board: `tasks.json`, `state.json`, `events.jsonl`, `logs/` | `<main checkout>/.agents/board/` (or `$ANWC_BOARD`) | no |
| Worker commands and their permission flags | `<main checkout>/.agents/workers.json`, copied from `scripts/agents/workers.example.json` | no |
| Durable record of what was done | HISTORY and the swarm ledger, as before | yes |

Every worktree finds the same board through `git rev-parse --git-common-dir`, so `npm run board -- list` gives the same answer everywhere.

## Task life cycle

```text
todo ──claim──► claimed ──► review ──► done        (done unlocks the tasks that depend on it)
                   │           └──► changes ──claim──► claimed …
                   ├──► blocked ──► todo            (blocked = a question for the maintainer, in --note)
                   └──► todo                        (give the task back)
```

- A claim needs every `depends` task to be `done`. Six agents racing for one task: exactly one wins (tested).
- Only the claimer moves its task on, until it is back in `todo`. `--force` overrides the rules and is recorded in the event.
- A claim with no `heartbeat` for 45 minutes shows as `STALE` in `list`. The coordinator may then `set ID todo --force`.
- `done` is the coordinator's call after reviewing: it reruns the task's gates on the branch, then merges or asks for `changes`.

## Commands

```bash
npm run board -- init --tasks docs/plans/tools-round-2-tasks.json   # load or refresh definitions; states are kept
npm run board -- list                                               # who is doing what; "ready" = claimable now
npm run board -- next --agent cursor-1                              # claim the first ready task, print its brief
npm run board -- heartbeat V2 --agent cursor-1
npm run board -- set V2 review --agent cursor-1 --commit abc1234 --note "16 unit, 5 browser pass; real app not run"
npm run board -- set V2 blocked --agent cursor-1 --note "Is a disturbed trial a 3 or a 1?"
npm run board -- send --from coordinator --to cursor-1 "Rebase on main: I1 landed"
npm run board -- inbox --agent cursor-1
npm run board -- watch --states review,blocked                      # one line per event, runs until stopped
npm run board -- wait --agent cursor-1 --timeout 1800               # exit 0 at the first message for cursor-1
```

## Roles

**Coordinator** (the Claude Code session the maintainer talks to). It keeps a watch running:

```bash
npm run board -- watch --states review,blocked
```

Each `review` event wakes it to check the branch and set `done` or `changes`. Each `blocked` event goes to the maintainer as one question. In Claude Code the watch runs under the Monitor tool, which turns each event into a notification. A monitor lasts at most 30 minutes and is re-armed when it expires; it only runs while that session is open.

**Worker started by the dispatcher** (headless). Run:

```bash
npm run board:dispatch -- --worker claude
```

This claims the next ready task, creates `.worktrees/<id>` on the task's branch, and gives the worker its own ports (`ANWC_*_PORT`: the defaults plus 100 × the task's position). It then starts the command from `.agents/workers.json` and writes the output to `.agents/board/logs/<id>.log`. The worker's prompt tells it to heartbeat, read its inbox, push its own branch, and finish with `set … review` or `set … blocked`. `--dry-run` prints the worktree, ports, command and prompt without claiming or starting anything.

**Worker in Cursor, or any agent a person starts by hand.** Paste this:

```text
You are cursor-1 working on ANWC. Run `npm run board -- next --agent cursor-1` and do the task it prints,
following AGENTS.md and docs/plans/tools-round-2-review.md. Run `npm run board -- heartbeat <ID> --agent cursor-1`
about every 20 minutes and check `npm run board -- inbox --agent cursor-1` before each commit. Finish with
`npm run board -- set <ID> review --agent cursor-1 --commit <sha> --note "<counts; what was not verified>"`, then
run `npm run board -- next --agent cursor-1` again. If it says "no ready task", run
`npm run board -- wait --agent cursor-1 --timeout 1800` and start over when it returns.
```

## Limits

- **Nothing runs unless something is running.** The coordinator's watch lives only while its Claude Code session is open. A dispatched worker runs until its task ends. To work unattended overnight, a scheduled task (Windows Task Scheduler) would have to run `board:dispatch`. That is not set up, and needs the maintainer's yes because workers act without a person watching.
- **Workers have exactly the permissions in `.agents/workers.json`.** The example lets them edit, test, commit and push their own `tools2/*` branch, not `main`. Review it before the first dispatch.
- Cursor agents cannot be started headless unless the Cursor CLI (`cursor-agent`) is installed. Until then they join by hand with the prompt above.
- The board coordinates; it does not verify. A task in `done` means the coordinator reviewed it. Evidence still goes into HISTORY with exit codes.
