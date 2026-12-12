# P17 pilot: real agents with and without ANWC (2026-12-12 to 2026-12-13)

**Result: no measured benefit.** On the three practice fixtures, every agent passed at about the same rate with and without ANWC. The study was stopped by the maintainer on 2026-12-13. This page records what ran, what it showed, and why it can't answer the question it was meant to.

## Setup

- **Harness:** `scripts/p17/` on branch `bench/p17-agentic`.
  - `run.mjs` prepares each pair with the evaluator's kit (`prepare-pair`), installs it, starts the app, runs the agent, stops the app and grades with the evaluator's own grader (`bench grade`), never ANWC. It writes one line per run to `results.jsonl`.
  - The order of the arms is counterbalanced.
- **Agents:**
  - mini-swe-agent 2.4.6, the same loop and limits for every model (60 steps, 25 min): DeepSeek `deepseek-flash`, OpenAI `gpt-6-luna` and Ollama `gpt-oss:20b` (native tool calls, 32k context).
  - Grok CLI 2.0.15 (`grok-4.7`).
- **Fixtures:** `shop-blocked-checkout`, `pricing-blocked` and `dashboard-outside-save`, with the neutral briefs from `NEUTRAL_BRIEFS`.
- **Arms:**
  - Ordinary: no tool.
  - Assisted: the same app plus `ANWC.md`, which tells the agent how to run `npm run anwc -- inspect`.
- **Protocol 2** (both arms) states two evaluator rules the agents couldn't otherwise know: `data-anwc-*` attributes are frozen, and no scratch files go in the subject. Under protocol 1 those two rules caused most failures in both arms.
- **Isolation 2:** removes the machine's global `anwc` command from the agents' PATH and gives Grok its own `GROK_HOME` that ignores the global ANWC skill. Without it, Grok's ordinary arm ran `anwc doctor` (BUG_LEDGER N27).
- **Results:** in `~/anwc-p17/runs*` on the maintainer's machine, not in the repo, because they contain full agent transcripts.

## Results (protocol 2)

Passed = graded `passed` by the evaluator. Costs are per arm, summed over that arm's runs.

| Agent | Isolation | Ordinary passed | Assisted passed | Ran ANWC (assisted) | Median time, ordinary / assisted | Cost, ordinary / assisted |
| --- | --- | --- | --- | --- | --- | --- |
| DeepSeek `deepseek-flash` | 1 | 9/9 | 9/9 | 9/9 | 76 s / 50 s | $0.074 / $0.043 |
| OpenAI `gpt-6-luna` | 1 | 5/9 | 5/9 | 8/9 | ~33–40 s, both | ~$0.02 each |
| Grok `grok-4.7` | 2 | 2/2 | 2/2 | 2/2 | 97 s / 72 s | $2.03 / $0.48 (list price; actually ran on a subscription) |
| Local `gpt-oss:20b` | 2 | 5/9 | 6/9 | 2/9 | 241 s / 253 s | $0 |

- Ordinary arms never ran `anwc` under isolation 2. For the mini-swe-agent models in isolation 1, no ordinary run used the global `anwc` either.
- The time and cost differences for DeepSeek and Grok are small samples (9 and 2 runs per arm) with no repeat. They are not a claim.

## Runs that don't count

- **Protocol 1** (`runs`): 18 luna, 12 DeepSeek and 6 Grok runs. Most failures were the two undisclosed evaluator rules. The DeepSeek batch stopped at 12/18 because a commit mid-run moved `HEAD` and `prepare-pair` refused the pinned revision.
- **Grok protocol 1 and 2 at isolation 1:** the ordinary arm read the global ANWC skill, so these runs are contaminated.
- **`runs-v3` local:** 15 runs of gpt-oss in text mode, all `failed` in about 3 steps because the model answers only with tool calls (a harness format error).
- **Grok after 4 isolation-2 runs:** the subscription's weekly limit was reached. One run ended "no result (exit 1)" but graded passed because the fix was already saved.
- **gemma4:12b with a third, vision arm** (a `screenshot` command whose images are attached to the next turn): built and smoke-tested (both gemma4:12b and qwen3.5:4b read a screenshot through LiteLLM). The first run was stopped when the study ended; there are no results.

## Why it can't answer the question

1. **Ceiling.** The fixtures name their defect in the source (`const broken = true`, `.outside-save{margin-top:900px}`, a `selection-blocker` class). A model that greps the code fixes them without looking at the page, so a tool that looks at the page has nothing to add.
2. **Weak-model failures were about editing, not seeing.** Every failure of gpt-oss came from:
   - whole-file heredoc rewrites that left JSON escapes (`<`, `'`) in the source;
   - `apply_patch` calls the harness has no tool for (Ollama then failed to parse the call; 3 runs);
   - rewrites that dropped `data-anwc-*` attributes (integrity-failed);
   - scratch files left in the subject.

   None of these is something a UI measurement could fix.
3. **One failure type ANWC would miss.** In 3 luna shop runs, the checkout button became clickable but its handler no longer confirmed checkout. `inspect` measures whether a control can be reached, not what it does.
4. **Strong models build their own check.** Without ANWC, DeepSeek wrote and ran its own Playwright page scripts in 2 of 9 runs (installing Playwright into a temporary folder), looked for Playwright in a third, and curl'd the page in 2 more. That is the likely source of its extra time and cost in the ordinary arm.
5. **Small n**, one repeat batch per agent, and fixtures written by ANWC's own authors.

## Bugs found by the pilot

- **N26:** assisted subjects could never start their dev server (kit bug since `365c3ea`).
- **N27:** the ordinary arm could reach the machine's global ANWC.

Both are fixed on this branch.

## What would answer it

- Holdout defects written by someone other than ANWC's authors, whose cause isn't named in the code and isn't visible from one file.
- More repeats.
- The vision arm, to separate "sees the page" from "measures the page".
