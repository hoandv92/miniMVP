#!/usr/bin/env python3
"""Stop gate (v3.2): run the quick checks when code changed since the last verified commit.

v3.1 only looked at uncommitted files, so a task committed while red was never checked.
v3.2 compares against `verified_head` (the last commit that passed the gate) and also
looks at uncommitted code files. Pass → verified_head = HEAD. Fail → Rule 2B strike and
the agent is told to continue fixing (or, at the limit, to stop and report).
"""
import os
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402
import kit  # noqa: E402


def allow(is_agy):
    if is_agy:
        hook_io.emit_json({"decision": "stop"})
    return 0


def keep_going(is_agy, reason):
    hook_io.emit_json({"decision": "continue" if is_agy else "block", "reason": reason})
    return 0


def main() -> int:
    payload = hook_io.read_stdin_json()
    is_agy = hook_io.is_agy_payload(payload)
    if payload.get("stop_hook_active") or payload.get("continuationActive"):
        return allow(is_agy)
    term = str(payload.get("terminationReason") or "")
    if is_agy and term and term != "NO_TOOL_CALL":
        return allow(is_agy)

    root = hook_io.resolve_root(payload)
    cfg = hook_io.load_hook_config(root)
    if not cfg["checks"]["quick"]:
        return allow(is_agy)
    state, state_path = hook_io.load_runtime_state(root)
    if hook_io.lock_active(state, cfg):
        return allow(is_agy)  # locked: the agent must stop and report
    if not kit.code_changed_since(root, cfg, state.get("verified_head", "")):
        return allow(is_agy)

    ok, report = kit.run_checks(root, cfg, "quick", quiet=True)
    state, state_path = hook_io.load_runtime_state(root)  # checks may have been slow; reload
    if ok:
        state["verified_head"] = hook_io.git_value(root, ["rev-parse", "HEAD"])
        if state.get("consecutive_test_failures") or state.get("unlocked"):
            hook_io.reset_strikes(state)
        hook_io.save_runtime_state(state_path, state)
        return allow(is_agy)

    streak = int(state.get("consecutive_test_failures", 0)) + 1
    max_fails = int(cfg.get("max_consecutive_test_failures", 2))
    state.update(consecutive_test_failures=streak, last_failed_cmd="kit.py check (stop gate)",
                 last_error_excerpt=report[-600:])
    hook_io.save_runtime_state(state_path, state)
    if streak < max_fails or state.get("unlocked"):
        return keep_going(is_agy, f"[Cổng cuối lượt — trượt {streak}/{max_fails}] Bộ kiểm nhanh chưa đạt. "
                                  f"Đọc lỗi dưới đây và sửa đúng nguyên nhân:\n{report[-1500:]}")
    return keep_going(is_agy, f"[LUẬT 2B — trượt {streak}/{max_fails} lần liên tiếp] KHÔNG sửa code nữa. "
                              "Tóm tắt lỗi dưới đây bằng tiếng Việt cho Bắp Đại Ca và chờ Bắp Đại Ca gõ /bap-unlock <lý do>:\n"
                              f"{report[-1500:]}")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
