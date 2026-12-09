#!/usr/bin/env python3
"""Stop hook (v3.2): suggest /bap-pause then /clear after a commit when the context is large.

Shows one line to Bắp Đại Ca (systemMessage) only when both hold: HEAD moved since the last
hint check (a task, fix or ship was committed) and the latest model call used at least
`clear_hint_tokens` tokens. Token count comes from the transcript on disk: no model tokens.
Never blocks the stop.
"""
import os
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def main() -> int:
    payload = hook_io.read_stdin_json()
    if payload.get("stop_hook_active"):
        return 0
    root = hook_io.resolve_root(payload)
    head = hook_io.git_value(root, ["rev-parse", "HEAD"])
    if not head:
        return 0
    state, state_path = hook_io.load_runtime_state(root)
    last = state.get("clear_hint_head") or ""
    if head == last:
        return 0
    state["clear_hint_head"] = head
    hook_io.save_runtime_state(state_path, state)
    if not last:
        return 0  # first run: remember HEAD, hint from the next commit on
    cfg = hook_io.load_hook_config(root)
    tokens = hook_io.context_tokens(payload)
    threshold = int(cfg.get("clear_hint_tokens", 150000))
    if tokens < threshold:
        return 0
    hook_io.emit_json({"systemMessage": (
        f"💡 Đã có commit mới, ngữ cảnh {tokens // 1000}k token (ngưỡng {threshold // 1000}k). "
        "Điểm clear tốt: /bap-pause → /clear → /bap-start.")})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
