#!/usr/bin/env python3
"""SessionStart (v3.2): record the session model, inject a short STATE.md, surface a Rule 2B lock.

Claude Code adds this hook's plain-text stdout to the conversation as context.
"""
import os
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def read_lines(path, max_lines):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return "".join(handle.readlines()[:max_lines]).strip()
    except Exception:
        return ""


def main() -> int:
    payload = hook_io.read_stdin_json()
    is_agy = hook_io.is_agy_payload(payload)
    root = hook_io.resolve_root(payload)
    cfg = hook_io.load_hook_config(root)
    kit_cfg = hook_io.load_kit_config(root)
    state, state_path = hook_io.load_runtime_state(root)

    model = payload.get("model")
    if isinstance(model, dict):
        model = model.get("id") or model.get("display_name")
    if isinstance(model, str) and model:
        if model != state.get("current_model"):
            hook_io.log_model(root, f"[session] bắt đầu phiên với {hook_io.display_model(model, kit_cfg)}", kit_cfg)
        state["session_model"] = model
        state["current_model"] = model
    effort = hook_io.current_effort(payload)
    if effort:
        state["last_effort"] = effort
    state["pending_switch"] = None
    state["override_active"] = False
    if not state.get("verified_head"):
        state["verified_head"] = hook_io.git_value(root, ["rev-parse", "HEAD"])
    hook_io.save_runtime_state(state_path, state)

    parts = [hook_io.persona_reminder(kit_cfg)]
    state_txt = read_lines(os.path.join(root, "STATE.md"), int(cfg.get("max_state_lines_injected", 35)))
    if state_txt:
        parts.append("--- [SUPERKIT v3.2 — STATE.md] ---\n" + state_txt)
    if hook_io.lock_active(state, cfg):
        parts.append(f"!!! [LUẬT 2B ĐANG KHÓA — {state.get('consecutive_test_failures')} lần trượt liên tiếp] Không sửa code. "
                     "Báo lỗi cho Bắp Đại Ca; chỉ Bắp Đại Ca gõ /bap-unlock <lý do> mới mở được.\n"
                     f"Lỗi gần nhất: {str(state.get('last_error_excerpt') or '')[-300:]}")
    text = "\n\n".join(parts)
    if is_agy:
        hook_io.emit_json({"injectSteps": [{"systemMessage": {"systemMessage": text}}]} if text else {})
    elif text:
        sys.stdout.write(text + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
