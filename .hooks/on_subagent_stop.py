#!/usr/bin/env python3
"""SubagentStop (v3.2): log which kit subagent finished, with its configured model."""
import os
import re
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def agent_model(root, agent):
    path = os.path.join(root, ".claude", "agents", f"{agent}.md")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            head = handle.read(600)
    except Exception:
        return "", ""
    model = re.search(r"^model:\s*(\S+)", head, re.M)
    effort = re.search(r"^effort:\s*(\S+)", head, re.M)
    return (model.group(1) if model else ""), (effort.group(1) if effort else "")


def main() -> int:
    payload = hook_io.read_stdin_json()
    if payload.get("stop_hook_active"):
        return 0
    root = hook_io.resolve_root(payload)
    kit_cfg = hook_io.load_kit_config(root)
    agent = str(payload.get("agent_type") or payload.get("subagent_type") or "").strip()
    if not agent:
        return 0
    model, effort = agent_model(root, agent)
    detail = f" ({hook_io.display_model(model, kit_cfg)} · {effort})" if model else ""
    hook_io.log_model(root, f"[subagent] {agent}{detail} xong", kit_cfg)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
