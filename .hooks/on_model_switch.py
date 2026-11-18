#!/usr/bin/env python3
"""PostModelSwitch (v3.2): confirm or log every real model change.

Input carries `from_model` and `to_model`. If the switch matches the one a kit command
announced, it is marked as confirmed; otherwise it is logged as a manual or automatic change.
"""
import os
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def main() -> int:
    payload = hook_io.read_stdin_json()
    root = hook_io.resolve_root(payload)
    kit_cfg = hook_io.load_kit_config(root)
    state, state_path = hook_io.load_runtime_state(root)
    from_model = str(payload.get("from_model") or state.get("current_model") or "")
    to_model = str(payload.get("to_model") or "")
    if not to_model:
        return 0
    pending = state.get("pending_switch") or {}
    pretty = f"{hook_io.display_model(from_model, kit_cfg)} → {hook_io.display_model(to_model, kit_cfg)}"
    if pending and hook_io.model_family(pending.get("model", "")) == hook_io.model_family(to_model):
        line = f"[model] Đã chuyển (xác nhận): {pretty} cho /{pending.get('command')}"
        state["pending_switch"] = None
    elif state.get("override_active") and hook_io.model_family(to_model) == hook_io.model_family(state.get("session_model", "")):
        line = f"[model] Đã quay lại model của phiên: {pretty}"
    else:
        line = f"[model] Model đổi: {pretty}"
        if not state.get("override_active"):
            state["session_model"] = to_model  # a manual /model change becomes the session model
    state["current_model"] = to_model
    hook_io.save_runtime_state(state_path, state)
    hook_io.log_model(root, line, kit_cfg)
    if hook_io.announce_enabled(kit_cfg):
        hook_io.emit_json({"systemMessage": line})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
