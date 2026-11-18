#!/usr/bin/env python3
"""
PreCompact Snapshot Hook (v3.2).
Writes one Git branch & commit checkpoint comment into STATE.md before context compaction
(replacing the previous one), so the next context knows where work stood.
Runs ONLY in an initialized Git repository with at least one commit and an existing STATE.md.
Output: one JSON object with a systemMessage for Bắp Đại Ca; nothing at all when it skips.
"""
import datetime
import os
import subprocess
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io


def run_git_value(root: str, args: list) -> str:
    try:
        res = subprocess.run(
            ["git"] + args,
            cwd=root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if res.returncode == 0:
            return res.stdout.strip()
    except Exception:
        pass
    return ""


def main() -> int:
    payload = hook_io.read_stdin_json()
    root = hook_io.resolve_root(payload)
    state_path = os.path.join(root, "STATE.md")

    # Skip if not an initialized Git project with at least one commit
    if not os.path.exists(state_path) or not os.path.isdir(os.path.join(root, ".git")):
        return 0
    commit = run_git_value(root, ["rev-parse", "--short", "HEAD"])
    branch = run_git_value(root, ["rev-parse", "--abbrev-ref", "HEAD"])
    if not commit or not branch:
        return 0

    try:
        with open(state_path, "r", encoding="utf-8") as f:
            content = f.read()

        stamp = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        marker = f"<!-- PreCompact Checkpoint: {stamp} | Branch: {branch} | Commit: {commit} -->"
        lines = [ln for ln in content.splitlines() if not ln.startswith("<!-- PreCompact Checkpoint:")]
        lines.append(marker)
        with open(state_path, "w", encoding="utf-8", newline="\n") as f:
            f.write("\n".join(lines) + "\n")
    except Exception:
        return 0

    hook_io.emit_json({"systemMessage": f"[SuperKit] Đã lưu mốc trước khi nén ngữ cảnh vào STATE.md: nhánh {branch}, commit {commit}"})
    return 0


if __name__ == "__main__":
    sys.exit(main())
