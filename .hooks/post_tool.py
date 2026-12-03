#!/usr/bin/env python3
"""PostToolUse + PostToolUseFailure: Rule 2B strike counter and effort-change notice (v3.2).

- Claude Code sends a failed shell command (non-zero exit) as PostToolUseFailure with an
  `error` string starting "Exit code N"; a successful one as PostToolUse. Both are handled.
- A failure right after editing a test file is the expected TDD RED step: no strike.
- Only a passing run of the configured gate (`kit.py check` or a configured check command)
  resets the counter; a passing subset (one test file) does not.
- When the effort level differs from the last seen value, a one-line notice is shown.
"""
import os
import re
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def outcome_of(payload, event):
    """Return (failed, excerpt) or None when the result cannot be determined."""
    if event == "PostToolUseFailure" or payload.get("error"):
        text = str(payload.get("error") or "")
        match = re.match(r"\s*Exit code (\d+)", text)
        if match:
            return int(match.group(1)) != 0, text[-600:]
        return True, text[-600:]
    resp = payload.get("tool_response") or payload.get("response") or payload.get("output")
    if isinstance(resp, dict):
        code = resp.get("exit_code", resp.get("returncode", resp.get("exitCode")))
        combined = (str(resp.get("stdout") or "") + "\n" + str(resp.get("stderr") or "")).strip()
        if code is not None:
            try:
                return int(code) != 0, combined[-600:]
            except (TypeError, ValueError):
                pass
        if resp.get("interrupted"):
            return True, combined[-600:]
        match = re.search(r"(?:Command exited with code|Exit code) (\d+)", combined)
        if match:
            return int(match.group(1)) != 0, combined[-600:]
        return False, combined[-600:]   # PostToolUse is only sent for successful calls
    if isinstance(resp, str):
        match = re.search(r"(?:Command exited with code|Exit code) (\d+)", resp)
        if match:
            return int(match.group(1)) != 0, resp[-600:]
        return False, resp[-600:]
    if hook_io.is_agy_payload(payload):
        return False, ""
    return None


def main() -> int:
    payload = hook_io.read_stdin_json()
    if not payload:
        return 0
    is_agy = hook_io.is_agy_payload(payload)
    event = str(payload.get("hook_event_name") or payload.get("hookEventName") or "PostToolUse")
    root = hook_io.resolve_root(payload)
    cfg = hook_io.load_hook_config(root)
    kit_cfg = hook_io.load_kit_config(root)
    state, state_path = hook_io.load_runtime_state(root)
    changed = False
    messages = []

    # Effort change notice
    effort = hook_io.current_effort(payload)
    if effort and effort != state.get("last_effort"):
        if state.get("last_effort") and hook_io.announce_enabled(kit_cfg):
            line = f"[effort] {state['last_effort']} → {effort}"
            messages.append(line)
            hook_io.log_model(root, line, kit_cfg)
        state["last_effort"] = effort
        changed = True

    tool, args = hook_io.extract_tool_call(payload)
    raw_path = hook_io.extract_target_path(args)
    rel = hook_io.to_rel_posix(raw_path, root) if raw_path else ""
    if rel and hook_io.is_write_tool(tool, args):
        low = rel.lower()
        if not low.startswith(("docs/", ".hooks/", ".agent/")) and low != "state.md":
            state["last_edited_kind"] = "test" if hook_io.is_test_file(rel) else "code"
            changed = True

    block_reason = ""
    cmd = hook_io.extract_shell_command(args)
    if cmd and hook_io.looks_like_test_command(cmd, cfg):
        result = outcome_of(payload, event)
        if result is not None:
            failed, excerpt = result
            if not failed:
                if hook_io.is_full_gate_command(cmd, cfg) and (state.get("consecutive_test_failures") or state.get("unlocked")):
                    hook_io.reset_strikes(state)
                    changed = True
            elif state.get("last_edited_kind") == "test" and int(state.get("consecutive_test_failures", 0)) == 0:
                state["last_edited_kind"] = "red_verified"
                changed = True
            else:
                streak = int(state.get("consecutive_test_failures", 0)) + 1
                max_fails = int(cfg.get("max_consecutive_test_failures", 2))
                state.update(consecutive_test_failures=streak, last_failed_cmd=cmd, last_error_excerpt=excerpt)
                changed = True
                if streak >= max_fails and not state.get("unlocked"):
                    block_reason = (f"[LUẬT 2B — trượt {streak}/{max_fails} lần liên tiếp] Dừng sửa code ngay. "
                                    "Báo lỗi thật bằng tiếng Việt cho Bắp Đại Ca và chờ Bắp Đại Ca gõ /bap-unlock <lý do>.")
                else:
                    messages.append(f"[2B] Trượt kiểm tra {streak}/{max_fails}.")

    if changed:
        hook_io.save_runtime_state(state_path, state)

    if is_agy:
        hook_io.emit_json({})
        return 0
    out = {}
    if messages and hook_io.announce_enabled(kit_cfg):
        out["systemMessage"] = " ".join(messages)
    if block_reason:
        out["decision"] = "block"
        out["reason"] = block_reason
    if out:
        hook_io.emit_json(out)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
