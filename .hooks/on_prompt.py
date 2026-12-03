#!/usr/bin/env python3
"""UserPromptSubmit (v3.2).

1. `/bap-unlock <reason>` typed by Bắp Đại Ca lifts the Rule 2B lock. Only a real user prompt
   reaches this hook, so the agent cannot unlock itself.
2. A kit command (e.g. `/bap-code all`) announces its model/effort switch from kit_config.json.
3. The first prompt after a command that switched model announces the return to the session model.
4. Every prompt carries the persona reminder (address form + honesty) as additionalContext.
All notices go to `systemMessage` (shown to the user) and to the model log.
"""
import os
import re
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402


def extract_prompt(payload):
    for key in ("prompt", "user_prompt", "lastUserInput", "message"):
        val = payload.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def main() -> int:
    payload = hook_io.read_stdin_json()
    is_agy = hook_io.is_agy_payload(payload)
    root = hook_io.resolve_root(payload)
    cfg = hook_io.load_hook_config(root)
    kit_cfg = hook_io.load_kit_config(root)
    state, state_path = hook_io.load_runtime_state(root)
    prompt = extract_prompt(payload)
    notices, context = [], []
    effort_now = hook_io.current_effort(payload) or state.get("last_effort") or ""

    # 1. Unlock
    unlock = re.match(r"^/bap-unlock\b\s*(.*)$", prompt, flags=re.S | re.I)
    if unlock:
        if hook_io.lock_active(state, cfg):
            state["unlocked"] = True
            state["unlock_reason"] = unlock.group(1).strip()[:300]
            notices.append("[2B] Bắp Đại Ca đã mở khóa. Agent được sửa code cho tới khi bộ kiểm chạy đạt.")
            hook_io.log_model(root, f"[2B] mở khóa: {state['unlock_reason'] or '(không ghi lý do)'}", kit_cfg)
        else:
            notices.append("[2B] Không có khóa nào đang bật.")

    # 2. Return to session model after an overriding command
    command = re.match(r"^/([a-z][a-z0-9-]*)\b", prompt)
    commands = kit_cfg.get("commands", {})
    if state.get("override_active") and not (command and command.group(1) in commands):
        session = state.get("session_model") or state.get("current_model")
        if session and hook_io.announce_enabled(kit_cfg):
            line = f"[model] Quay lại model của phiên: {hook_io.display_model(session, kit_cfg)}"
            notices.append(line)
            hook_io.log_model(root, line, kit_cfg)
        state["override_active"] = False
        state["pending_switch"] = None

    # 3. Announce the command's model
    if command and command.group(1) in commands:
        name = command.group(1)
        spec = commands[name]
        target, target_effort = spec.get("model", "inherit"), spec.get("effort", "")
        current = state.get("current_model") or state.get("session_model") or ""
        same_model = target == "inherit" or (current and hook_io.model_family(current) == hook_io.model_family(target))
        same_effort = not target_effort or target_effort == effort_now
        target_txt = f"{hook_io.display_model(target, kit_cfg)} · {target_effort}" if target_effort else hook_io.display_model(target, kit_cfg)
        from_txt = hook_io.display_model(current, kit_cfg) if current else "model hiện tại"
        if effort_now:
            from_txt += f" · {effort_now}"
        if same_model and same_effort:
            line = f"[model] /{name} chạy {target_txt} (giữ nguyên)"
        else:
            line = f"[model] /{name} → {target_txt} (từ {from_txt}, theo cấu hình lệnh)"
            state["pending_switch"] = {"command": name, "model": target, "effort": target_effort}
            state["override_active"] = True
        if spec.get("fork_agent"):
            line += f" — chạy trong agent phụ {spec['fork_agent']}"
        if hook_io.announce_enabled(kit_cfg):
            notices.append(line)
            hook_io.log_model(root, line, kit_cfg)
        if spec.get("user_only"):
            context.append(f"/{name} was typed by Bắp Đại Ca.")

    hook_io.save_runtime_state(state_path, state)
    reminder = hook_io.persona_reminder(kit_cfg)
    context.insert(0, reminder)

    if is_agy:
        text = "\n".join(notices + context)
        hook_io.emit_json({"injectSteps": [{"systemMessage": {"systemMessage": text}}]} if text else {})
        return 0
    out = {}
    if notices:
        out["systemMessage"] = "\n".join(notices)
    if context or notices:  # context always holds the persona reminder
        out["hookSpecificOutput"] = {"hookEventName": "UserPromptSubmit",
                                     "additionalContext": "\n".join(notices + context)}
    if out:
        hook_io.emit_json(out)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception:
        sys.exit(0)
