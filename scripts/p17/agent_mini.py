"""Runs one mini-swe-agent session for the P17 agentic study.

The same agent loop, prompt templates and limits for every model; only the model changes.
Commands run through Git Bash (the subjects are Windows folders; models write POSIX shell).

    python agent_mini.py --model deepseek/deepseek-flash --cwd SUBJECT --task-file TASK.txt
        --out TRAJ.json [--step-limit 60] [--cost-limit 0.5] [--wall 1500] [--registry prices.json]

Prints one JSON line: {"exit_status", "cost", "calls", "seconds", "tokens": {...}}.
"""
import argparse
import json
import os
import subprocess
import time
from pathlib import Path

import yaml
from minisweagent.agents.default import DefaultAgent
from minisweagent.environments import local as local_env
from minisweagent.environments.local import LocalEnvironment
from minisweagent.models.litellm_model import LitellmModel
from minisweagent.models.litellm_textbased_model import LitellmTextbasedModel

BASH = r"C:\Program Files\Git\bin\bash.exe"


def _run_bash(command, cwd, env, timeout):
    process = subprocess.Popen(
        [BASH, "-c", command], text=True, cwd=cwd, env=env, encoding="utf-8", errors="replace",
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NEW_PROCESS_GROUP,
    )
    try:
        stdout, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], capture_output=True)
        stdout, _ = process.communicate()
        raise subprocess.TimeoutExpired(command, timeout, output=stdout)
    return subprocess.CompletedProcess(command, process.returncode, stdout=stdout)


local_env._run = _run_bash


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True)
    parser.add_argument("--cwd", required=True)
    parser.add_argument("--task-file", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--step-limit", type=int, default=60)
    parser.add_argument("--cost-limit", type=float, default=0.5)
    parser.add_argument("--wall", type=int, default=1500)
    parser.add_argument("--registry")
    parser.add_argument("--api-base")
    parser.add_argument("--command-timeout", type=int, default=180)
    parser.add_argument("--num-ctx", type=int, default=32768)
    parser.add_argument("--tool-calls", action="store_true", help="native tool calling (models such as gpt-oss on Ollama answer only in tool calls)")
    args = parser.parse_args()

    import minisweagent
    config_name = "mini.yaml" if args.tool_calls else "default.yaml"
    config = yaml.safe_load((Path(minisweagent.__file__).parent / "config" / config_name).read_text(encoding="utf-8"))
    config["agent"].pop("mode", None)
    agent_config = config["agent"]
    agent_config.update(step_limit=args.step_limit, cost_limit=args.cost_limit,
                        wall_time_limit_seconds=args.wall, output_path=Path(args.out))
    model_config = config["model"]
    model_config["model_name"] = args.model
    if args.model.startswith("ollama"):
        model_config["cost_tracking"] = "ignore_errors"  # local models cost nothing per token
    if args.registry:
        model_config["litellm_model_registry"] = args.registry
    if args.api_base:
        model_config.setdefault("model_kwargs", {})["api_base"] = args.api_base
    if args.model.startswith("ollama"):
        # Ollama's default context is a few thousand tokens and silently drops the agent's history.
        model_config.setdefault("model_kwargs", {})["num_ctx"] = args.num_ctx
    env_config = config.get("environment", {})
    env_config.update(cwd=args.cwd, timeout=args.command_timeout)

    model = (LitellmModel if args.tool_calls else LitellmTextbasedModel)(**model_config)
    env = LocalEnvironment(**env_config)
    agent = DefaultAgent(model, env, **agent_config)
    task = Path(args.task_file).read_text(encoding="utf-8")
    started = time.time()
    exit_status = "Unknown"
    try:
        result = agent.run(task)
        exit_status = result.get("exit_status", "Unknown") if isinstance(result, dict) else str(result)
    except Exception as error:  # noqa: BLE001 - recorded, not hidden
        exit_status = f"Error: {type(error).__name__}: {error}"[:300]
    seconds = round(time.time() - started, 1)
    tokens = {"prompt": 0, "completion": 0, "cached": 0}
    for message in agent.messages:
        usage = ((message.get("extra") or {}).get("response") or {}).get("usage") or {}
        tokens["prompt"] += usage.get("prompt_tokens") or 0
        tokens["completion"] += usage.get("completion_tokens") or 0
        tokens["cached"] += ((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0)
    print(json.dumps({"exit_status": exit_status, "cost": agent.cost, "calls": agent.n_calls,
                      "seconds": seconds, "tokens": tokens}))


if __name__ == "__main__":
    main()
