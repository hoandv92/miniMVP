#!/usr/bin/env python3
"""Claude Code status line (v3.2): model · effort | branch | task progress | Rule 2B.

Claude Code sends session JSON on stdin (model.display_name, effort.level, ...) and shows
whatever this script prints. Keep it fast: no network, one git call.
"""
import os
import re
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def main() -> int:
    payload = hook_io.read_stdin_json()
    root = hook_io.PROJECT_ROOT
    model = payload.get("model") or {}
    name = model.get("display_name") or model.get("id") or "?" if isinstance(model, dict) else str(model)
    effort = payload.get("effort") or {}
    level = effort.get("level") if isinstance(effort, dict) else str(effort or "")
    parts = [f"{name}" + (f" · {level}" if level else "")]

    branch = hook_io.git_value(root, ["branch", "--show-current"])
    if branch:
        parts.append(branch)
    try:
        with open(os.path.join(root, "STATE.md"), "r", encoding="utf-8") as handle:
            text = handle.read(4000)
        progress = re.search(r"\*\*Task Progress:\*\*\s*`?([^`\n]*)", text)
        if progress and progress.group(1).strip() not in ("0/0", ""):
            parts.append("task " + progress.group(1).strip())
    except Exception:
        pass
    cfg = hook_io.load_hook_config(root)
    tokens = hook_io.context_tokens(payload)
    if tokens:
        limit = hook_io.context_limit(payload)
        ctx = f"ctx {tokens // 1000}k"
        if limit:
            ctx += f"/{limit // 1000}k {tokens * 100 // limit}%"
        if tokens >= int(cfg.get("clear_hint_tokens", 150000)):
            ctx += " ⚠ /clear"
        parts.append(ctx)
    state, _ = hook_io.load_runtime_state(root)
    streak = int(state.get("consecutive_test_failures", 0))
    if hook_io.lock_active(state, cfg):
        parts.append(f"2B KHÓA {streak}/{cfg.get('max_consecutive_test_failures', 2)}")
    elif streak:
        parts.append(f"2B {streak}/{cfg.get('max_consecutive_test_failures', 2)}")
    sys.stdout.write(" | ".join(parts) + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.stdout.write("superkit\n")
        sys.exit(0)
