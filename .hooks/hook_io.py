#!/usr/bin/env python3
"""Shared helpers for SuperKit hooks (v3.2).

Supports Claude Code (`.claude/settings.json`) and, best-effort, Antigravity CLI
(`.agent/hooks.json`). Every hook imports this module from its own directory, so
hooks work no matter which directory the agent `cd`-ed into.
"""
import datetime
import json
import os
import re
import subprocess
import sys
from typing import Any, Dict, List, Optional, Tuple

for _stream in (sys.stdin, sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_ROOT = os.path.dirname(HOOK_DIR)

DEFAULT_CONFIG: Dict[str, Any] = {
    "protect_env_files": True,
    "block_hardcoded_secrets": True,
    "protect_kit_files": True,
    "max_consecutive_test_failures": 2,
    "quick_fix_max_files": 3,
    "checks": {"quick": [], "full": []},
    "check_timeout_seconds": 600,
    "test_command_patterns": [],
    "max_state_lines_injected": 35,
    "code_extensions": [".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".java", ".cs", ".rb", ".php", ".sql"],
    "clear_hint_tokens": 150000,
}

DEFAULT_RUNTIME_STATE: Dict[str, Any] = {
    "consecutive_test_failures": 0,
    "last_edited_kind": "",
    "last_failed_cmd": "",
    "last_error_excerpt": "",
    "unlocked": False,
    "unlock_reason": "",
    "session_model": "",
    "current_model": "",
    "last_effort": "",
    "pending_switch": None,
    "override_active": False,
    "verified_head": "",
    "clear_hint_head": "",
}

STRIKE_KEYS = ("consecutive_test_failures", "last_edited_kind", "last_failed_cmd",
               "last_error_excerpt", "unlocked", "unlock_reason")

COMMON_TEST_RUNNERS = (
    r"\bpytest\b",
    r"\bpython3?\s+-m\s+(pytest|unittest)\b",
    r"\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b",
    r"\b(vitest|jest|mocha|playwright\s+test)\b",
    r"\bgo\s+test\b",
    r"\bcargo\s+test\b",
    r"\bdotnet\s+test\b",
    r"\bmvn\s+test\b|\bgradle\w*\s+test\b",
    r"\.hooks[/\\]kit\.py\s+check\b",
)


# ----------------------------------------------------------------------------
# I/O
# ----------------------------------------------------------------------------
def read_stdin_json() -> Dict[str, Any]:
    if sys.stdin is None or sys.stdin.isatty():
        return {}
    try:
        raw = sys.stdin.read().lstrip("﻿").strip()
        if not raw:
            return {}
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def is_agy_payload(payload: Dict[str, Any]) -> bool:
    return any(k in payload for k in ("hookEventName", "toolCall", "conversationId"))


def resolve_root(payload: Optional[Dict[str, Any]] = None) -> str:
    return PROJECT_ROOT


def emit_json(obj: Dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")


# ----------------------------------------------------------------------------
# Config and state
# ----------------------------------------------------------------------------
def _load_json(path: str, default: Any) -> Any:
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            return json.load(handle)
    except Exception:
        return default


def load_hook_config(root: str = PROJECT_ROOT) -> Dict[str, Any]:
    cfg = json.loads(json.dumps(DEFAULT_CONFIG))
    user_cfg = _load_json(os.path.join(root, ".hooks", "hook_config.json"), {})
    if isinstance(user_cfg, dict):
        cfg.update(user_cfg)
    checks = cfg.get("checks")
    if not isinstance(checks, dict):
        checks = {}
    # v3.1 compatibility: a single "test_command" becomes the quick and full gate.
    legacy = str(cfg.get("test_command") or "").strip()
    quick = [c for c in checks.get("quick", []) if isinstance(c, str) and c.strip()]
    full = [c for c in checks.get("full", []) if isinstance(c, str) and c.strip()]
    if legacy and not quick:
        quick = [legacy]
    if legacy and not full:
        full = [legacy]
    cfg["checks"] = {"quick": quick, "full": full or quick}
    return cfg


def load_kit_config(root: str = PROJECT_ROOT) -> Dict[str, Any]:
    data = _load_json(os.path.join(root, ".agent", "kit_config.json"), {})
    return data if isinstance(data, dict) else {}


def persona_reminder(kit_cfg: Dict[str, Any]) -> str:
    """One-line reminder injected on every session start and every prompt (Rule 1.1, always on)."""
    persona = kit_cfg.get("persona") if isinstance(kit_cfg, dict) else None
    persona = persona if isinstance(persona, dict) else {}
    user = persona.get("user") or "Bắp Đại Ca"
    agent = persona.get("agent") or "MeoHuHong"
    banned = ", ".join(persona.get("forbidden_pronouns") or ["tôi", "mình", "em", "bạn", "anh", "chúng ta"])
    honesty = persona.get("honesty") or "Trả lời trung thực, không bịa đặt, không tô hồng, ưu tiên tính hiệu quả."
    return (f"[PERSONA — luôn áp dụng, mọi hoàn cảnh] Gọi người dùng là \"{user}\", tự xưng \"{agent}\". "
            f"Không dùng: {banned}. {honesty}")


TRANSCRIPT_TAIL_BYTES = 512 * 1024


def _usage_tokens(usage: Any) -> int:
    if not isinstance(usage, dict):
        return 0
    keys = ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
    return sum(int(usage.get(k) or 0) for k in keys)


def context_tokens(payload: Dict[str, Any]) -> int:
    """Tokens the main conversation sent on its latest model call (0 when unknown).

    Uses the payload's context_window.current_usage when Claude Code sends it, otherwise the
    last main-thread usage record in the tail of transcript_path. Runs locally: no model tokens.
    """
    window = payload.get("context_window") if isinstance(payload, dict) else None
    if isinstance(window, dict):
        tokens = _usage_tokens(window.get("current_usage"))
        if tokens:
            return tokens
    path = str((payload or {}).get("transcript_path") or "")
    if not path or not os.path.isfile(path):
        return 0
    try:
        with open(path, "rb") as handle:
            handle.seek(0, os.SEEK_END)
            size = handle.tell()
            handle.seek(max(0, size - TRANSCRIPT_TAIL_BYTES))
            lines = handle.read().decode("utf-8", errors="replace").splitlines()
    except OSError:
        return 0
    for line in reversed(lines):
        if '"usage"' not in line:
            continue
        try:
            entry = json.loads(line)
        except ValueError:
            continue
        if entry.get("isSidechain"):
            continue
        message = entry.get("message")
        tokens = _usage_tokens(message.get("usage") if isinstance(message, dict) else None)
        if tokens:
            return tokens
    return 0


def context_limit(payload: Dict[str, Any]) -> int:
    window = payload.get("context_window") if isinstance(payload, dict) else None
    if isinstance(window, dict):
        try:
            return int(window.get("context_window_size") or 0)
        except (TypeError, ValueError):
            return 0
    return 0


def load_runtime_state(root: str = PROJECT_ROOT) -> Tuple[Dict[str, Any], str]:
    state_path = os.path.join(root, ".hooks", ".runtime_state.json")
    state = dict(DEFAULT_RUNTIME_STATE)
    loaded = _load_json(state_path, {})
    if isinstance(loaded, dict):
        state.update(loaded)
    return state, state_path


def save_runtime_state(state_path: str, state: Dict[str, Any]) -> None:
    os.makedirs(os.path.dirname(state_path) or ".", exist_ok=True)
    tmp = state_path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(state, handle, indent=2, ensure_ascii=False)
    os.replace(tmp, state_path)


def reset_strikes(state: Dict[str, Any]) -> None:
    for key in STRIKE_KEYS:
        state[key] = DEFAULT_RUNTIME_STATE[key]


def lock_active(state: Dict[str, Any], cfg: Dict[str, Any]) -> bool:
    return (int(state.get("consecutive_test_failures", 0)) >= int(cfg.get("max_consecutive_test_failures", 2))
            and not state.get("unlocked"))


# ----------------------------------------------------------------------------
# Paths and tool payloads
# ----------------------------------------------------------------------------
def to_rel_posix(path_str: str, root: str = PROJECT_ROOT) -> str:
    if not path_str:
        return ""
    cleaned = path_str.strip().strip("\"'")
    if not cleaned:
        return ""
    abs_target = os.path.abspath(cleaned if os.path.isabs(cleaned) else os.path.join(root, cleaned))
    try:
        rel = os.path.relpath(abs_target, os.path.abspath(root))
    except ValueError:  # Windows: other drive
        return cleaned.replace("\\", "/")
    rel = rel.replace("\\", "/")
    if rel == ".":
        return "."
    return rel if not rel.startswith("../") else cleaned.replace("\\", "/")


def is_test_file(rel_posix: str) -> bool:
    low = rel_posix.lower()
    base = os.path.basename(low)
    return (
        low.startswith(("tests/", "test/", "__tests__/", "e2e/"))
        or "/tests/" in low or "/test/" in low or "/__tests__/" in low
        or base.startswith("test_")
        or bool(re.search(r"(_test\.(py|go)|\.(test|spec)\.(ts|tsx|js|jsx|mjs))$", base))
    )


def extract_tool_call(payload: Dict[str, Any]) -> Tuple[str, Dict[str, Any]]:
    if isinstance(payload.get("toolCall"), dict):
        call = payload["toolCall"]
        args = call.get("args") if isinstance(call.get("args"), dict) else {}
        return str(call.get("name") or "").lower(), args
    name = str(payload.get("tool_name") or payload.get("tool") or "").lower()
    args = payload.get("tool_input") or payload.get("input") or {}
    return name, (args if isinstance(args, dict) else {})


def extract_target_path(args: Dict[str, Any]) -> str:
    for key in ("file_path", "notebook_path", "Path", "path", "TargetFile", "target_file"):
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def extract_written_content(args: Dict[str, Any]) -> str:
    chunks: List[str] = []
    for key in ("content", "new_string", "new_str", "new_source", "Content", "Replacement"):
        val = args.get(key)
        if isinstance(val, str) and val:
            chunks.append(val)
    edits = args.get("edits")
    if isinstance(edits, list):
        for item in edits:
            if isinstance(item, dict):
                for key in ("new_string", "new_str", "Replacement", "content"):
                    val = item.get(key)
                    if isinstance(val, str) and val:
                        chunks.append(val)
    return "\n".join(chunks)


def extract_shell_command(args: Dict[str, Any]) -> str:
    for key in ("command", "cmd", "CommandLine"):
        val = args.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


WRITE_TOOL_NAMES = {"write", "edit", "multiedit", "notebookedit", "replace", "write_file", "edit_file",
                    "create_file", "write_to_file", "str_replace_editor"}
SHELL_TOOL_NAMES = {"bash", "powershell", "run_command", "execute_command", "shell"}


def is_write_tool(tool_name: str, args: Dict[str, Any]) -> bool:
    return tool_name in WRITE_TOOL_NAMES or (bool(extract_written_content(args)) and tool_name not in SHELL_TOOL_NAMES)


def looks_like_test_command(cmd: str, cfg: Dict[str, Any]) -> bool:
    if not cmd:
        return False
    low = cmd.lower()
    for configured in cfg["checks"]["quick"] + cfg["checks"]["full"]:
        if configured.lower().strip() and configured.lower().strip() in low:
            return True
    patterns = list(COMMON_TEST_RUNNERS) + [p for p in cfg.get("test_command_patterns", []) if isinstance(p, str)]
    return any(re.search(p, low) for p in patterns)


def is_full_gate_command(cmd: str, cfg: Dict[str, Any]) -> bool:
    """A passing run of this command proves the configured gate, so it may reset Rule 2B."""
    low = (cmd or "").lower().strip()
    if re.search(r"\.hooks[/\\]kit\.py\s+check\b", low):
        return True
    for configured in cfg["checks"]["quick"] + cfg["checks"]["full"]:
        if configured.strip() and low == configured.lower().strip():
            return True
    return False


# ----------------------------------------------------------------------------
# Git
# ----------------------------------------------------------------------------
def run_git(root: str, args: List[str]) -> subprocess.CompletedProcess:
    return subprocess.run(["git"] + args, cwd=root, capture_output=True, text=True,
                          encoding="utf-8", errors="replace")


def git_value(root: str, args: List[str]) -> str:
    try:
        res = run_git(root, args)
        return res.stdout.strip() if res.returncode == 0 else ""
    except Exception:
        return ""


# ----------------------------------------------------------------------------
# Models
# ----------------------------------------------------------------------------
FAMILIES = ("opus", "sonnet", "haiku", "fable", "mythos")


def model_family(model: str) -> str:
    low = (model or "").lower()
    for fam in FAMILIES:
        if fam in low:
            return fam
    return ""


def display_model(model: str, kit_cfg: Optional[Dict[str, Any]] = None) -> str:
    if not model:
        return "?"
    names = (kit_cfg or {}).get("model_display", {})
    if model in names:
        return names[model]
    fam = model_family(model)
    if not fam:
        return model
    version = re.search(r"(\d+)[-.](\d+)", model)
    label = fam.capitalize()
    return f"{label} {version.group(1)}.{version.group(2)}" if version else label


def current_effort(payload: Optional[Dict[str, Any]] = None) -> str:
    if payload:
        eff = payload.get("effort")
        if isinstance(eff, dict):
            eff = eff.get("level")
        if isinstance(eff, str) and eff:
            return eff
    return os.environ.get("CLAUDE_EFFORT", "")


def log_model(root: str, line: str, kit_cfg: Optional[Dict[str, Any]] = None) -> None:
    kit_cfg = kit_cfg if kit_cfg is not None else load_kit_config(root)
    rel = kit_cfg.get("announce", {}).get("log_file", ".agent/logs/model.log")
    path = os.path.join(root, rel)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        stamp = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        with open(path, "a", encoding="utf-8", newline="\n") as handle:
            handle.write(f"{stamp} {line}\n")
    except Exception:
        pass


def announce_enabled(kit_cfg: Dict[str, Any]) -> bool:
    return bool(kit_cfg.get("announce", {}).get("enabled", True))
