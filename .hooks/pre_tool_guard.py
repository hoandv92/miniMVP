#!/usr/bin/env python3
"""PreToolUse guard (v3.2).

Order of checks:
  1. Secret `.env` files: no read/write through file tools or the shell.
  2. Rule 2B lock: no file writes (except STATE.md / docs/) and no shell commands that write.
  3. Kit files: editing `.hooks/`, `.claude/`, `.agent/` kit parts or AGENTS.md asks Bắp Đại Ca;
     the agent may never reset Rule 2B or touch the runtime state.
  4. Hardcoded secrets in written content.
  5. Destructive shell commands (rm -rf on root-like targets or db/migrations, force-push to
     main/master, DROP DATABASE) are denied; `git reset --hard` / `git clean -f` ask.

Database-specific rules live in `guard_database.py` (db module).
This hook is a net, not a wall: the git pre-commit gate and database roles are the hard layers.
Self-test: python .hooks/selftest.py
"""
import os
import re
import shlex
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402

SECRET_PATTERNS = [
    (r"\bsk-ant-[A-Za-z0-9_\-]{20,}", "Anthropic API key (`sk-ant-...`)"),
    (r"\bsk-(?:proj-)?[A-Za-z0-9_\-]{20,}", "OpenAI-style secret key (`sk-...`)"),
    (r"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}", "Stripe live key"),
    (r"\bAIza[0-9A-Za-z\-_]{30,}", "Google / Gemini API key (`AIza...`)"),
    (r"\bEAA[A-Za-z0-9]{40,}", "Meta / Facebook access token (`EAA...`)"),
    (r"\bghp_[A-Za-z0-9]{30,}", "GitHub personal access token"),
    (r"\bgithub_pat_[A-Za-z0-9_]{30,}", "GitHub fine-grained token"),
    (r"\bxox[abprs]-[A-Za-z0-9\-]{20,}", "Slack token"),
    (r"\bAKIA[0-9A-Z]{16}\b", "AWS access key id"),
    (r"-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----", "private key block"),
]

KIT_PREFIXES = (".hooks/", ".claude/commands/", ".claude/agents/", ".claude/rules/", ".agent/skills/",
                ".agent/modules/", ".cursor/rules/")
KIT_EXACT = {".claude/settings.json", ".claude/settings.local.json", ".agent/kit_config.json",
             ".agent/hooks.json", "agents.md", "claude.md", ".cursorrules", ".orca/rules.md",
             ".githooks/pre-commit"}
KIT_FREE_PREFIXES = (".agent/logs/", ".agent/previews/")
RUNTIME_STATE = ".hooks/.runtime_state.json"
LOCK_ALLOWED_WRITES = ("docs/", ".agent/previews/")

ENV_TOKEN = re.compile(r"(?:^|[\s'\"=(/\\])(\.env(?:\.[A-Za-z0-9_-]+)?)(?=$|[\s'\")\];,])")
ENV_SAFE_SUFFIX = (".example", ".sample", ".template", ".dist")

SHELL_WRITE_WORDS = {
    "sed": r"(?:^|\s)(?:-i|--in-place|-[a-zA-Z]*i)\b", "perl": r"(?:^|\s)-[a-zA-Z]*i",
    "tee": None, "cp": None, "mv": None, "rm": None, "rmdir": None, "touch": None, "truncate": None,
    "dd": None, "install": None, "ln": None, "patch": None, "unlink": None, "shred": None,
    "set-content": None, "add-content": None, "out-file": None, "new-item": None, "remove-item": None,
    "copy-item": None, "move-item": None, "rename-item": None, "clear-content": None, "sc": None, "ac": None,
    "del": None, "erase": None, "copy": None, "move": None, "ren": None, "xcopy": None, "robocopy": None,
}
GIT_WRITE_SUBS = {"checkout", "restore", "reset", "stash", "apply", "am", "cherry-pick", "revert", "merge",
                  "rebase", "commit", "clean", "switch", "pull", "mv", "rm"}
INLINE_WRITE = re.compile(
    r"(open\([^)]*['\"][wax+]+['\"]|write_text|write_bytes|writeFileSync|appendFileSync|fs\.write|"
    r"shutil\.(copy|move|rmtree)|os\.(remove|unlink|rename)|Path\([^)]*\)\.unlink)")
INLINE_INTERPRETER = re.compile(r"^(python3?|py|node|deno|bun|ruby|perl|php)(\.exe)?$", re.I)


# ----------------------------------------------------------------------------
def decide(is_agy: bool, decision: str, reason: str) -> int:
    msg = f"[SUPERKIT GUARD] {reason}"
    if is_agy:
        hook_io.emit_json({"decision": "deny", "reason": msg})
        return 0
    hook_io.emit_json({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                              "permissionDecision": decision,
                                              "permissionDecisionReason": msg}})
    return 0


def split_segments(command: str):
    return [s for s in re.split(r"&&|\|\||;|\||\n", command) if s.strip()]


def tokens_of(segment: str):
    try:
        toks = shlex.split(segment, posix=True)
    except ValueError:
        toks = segment.split()
    while toks and (re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*=\S*", toks[0]) or toks[0] in
                    ("sudo", "command", "builtin", "time", "nice", "nohup", "env", "timeout")):
        toks = toks[1:]
        if toks and re.fullmatch(r"\d+[smh]?", toks[0]):  # timeout 30 cmd
            toks = toks[1:]
    return toks


def prog_name(token: str) -> str:
    base = os.path.basename(token.replace("\\", "/")).lower()
    return base[:-4] if base.endswith(".exe") else base


def env_paths_in(text: str):
    found = []
    for match in ENV_TOKEN.finditer(text):
        name = match.group(1).lower()
        if not name.endswith(ENV_SAFE_SUFFIX):
            found.append(name)
    return found


def is_protected_env(rel: str) -> bool:
    base = os.path.basename(rel).lower()
    if base == ".env":
        return True
    return base.startswith(".env.") and not base.endswith(ENV_SAFE_SUFFIX)


def redirect_targets(segment: str):
    targets = []
    for match in re.finditer(r"(?<![<>&])(\d?)>{1,2}\s*([^\s;|&<>]+)", segment):
        target = match.group(2).strip("'\"")
        if target.lower() in ("/dev/null", "nul", "$null") or target.startswith("&"):
            continue
        targets.append(target)
    return targets


def segment_writes(segment: str) -> bool:
    if redirect_targets(segment):
        return True
    toks = tokens_of(segment)
    if not toks:
        return False
    prog = prog_name(toks[0])
    if prog in SHELL_WRITE_WORDS:
        flag_rule = SHELL_WRITE_WORDS[prog]
        return True if flag_rule is None else bool(re.search(flag_rule, segment))
    if prog == "git" and len(toks) > 1:
        sub = toks[1].lower()
        if sub in ("-c", "-C") and len(toks) > 3:
            sub = toks[3].lower()
        return sub in GIT_WRITE_SUBS
    if INLINE_INTERPRETER.match(prog) and any(t in ("-c", "-e", "--eval") for t in toks[1:3]):
        return bool(INLINE_WRITE.search(segment))
    return False


def kit_path_class(rel: str) -> str:
    low = rel.replace("\\", "/").lower()
    if low.startswith("./"):
        low = low[2:]
    if low == RUNTIME_STATE:
        return "runtime"
    if low.startswith(KIT_FREE_PREFIXES):
        return ""
    if low in KIT_EXACT or low.startswith(KIT_PREFIXES):
        return "kit"
    return ""


def mentions_kit(segment: str) -> str:
    text = segment.replace("\\", "/").lower()
    if RUNTIME_STATE in text:
        return "runtime"
    for marker in KIT_PREFIXES + tuple(KIT_EXACT):
        if marker in ("agents.md", "claude.md"):
            if re.search(r"(^|[\s/'\"])" + re.escape(marker) + r"($|[\s'\"])", text):
                return "kit"
            continue
        if marker in text:
            return "kit"
    return ""


def is_reset_attempt(segment: str) -> bool:
    text = segment.replace("\\", "/").lower()
    return bool(re.search(r"\.hooks/kit\.py\s+(reset-2b|unlock)\b", text)
                or re.search(r"\.hooks/\w+\.py\s+--reset\b", text))


DANGEROUS_RM_TARGETS = {"/", "/*", "~", "~/", "$home", "${home}", ".", "./", "..", "../", "*", "./*", "c:\\", "c:/"}


def destructive_reason(segment: str) -> str:
    toks = tokens_of(segment)
    if not toks:
        return ""
    prog = prog_name(toks[0])
    low_seg = segment.lower()
    if prog == "rm":
        flags = [t for t in toks[1:] if t.startswith("-")]
        targets = [t for t in toks[1:] if not t.startswith("-")]
        recursive = any(f in ("--recursive",) or (not f.startswith("--") and ("r" in f or "R" in f)) for f in flags)
        for target in targets:
            norm = target.replace("\\", "/").rstrip("/").lower() or "/"
            if norm in DANGEROUS_RM_TARGETS or target.lower() in DANGEROUS_RM_TARGETS:
                if recursive:
                    return f"Xóa đệ quy '{target}' có thể xóa cả dự án hoặc hệ thống."
            if norm in (".git",) or norm.startswith(("db/migrations", ".git/")):
                return f"Không xóa '{target}': lịch sử migration và git là bất biến."
    if prog in ("remove-item", "del", "erase", "rmdir", "rd") and re.search(r"-recurse|/s\b", low_seg):
        for target in toks[1:]:
            norm = target.replace("\\", "/").rstrip("/").lower()
            if norm in DANGEROUS_RM_TARGETS or norm.startswith(("db/migrations", ".git")):
                return f"Xóa đệ quy '{target}' bị cấm."
    if prog == "git" and len(toks) > 1 and toks[1] == "push":
        args = toks[2:]
        forced = any(a.startswith("--force") or a == "-f" or re.fullmatch(r"-[a-z]*f[a-z]*", a) for a in args)
        plus_ref = [a for a in args if a.startswith("+")]
        hits_main = any(re.search(r"(^|[:+/])(main|master)$", a) for a in args)
        if (forced and hits_main) or any(re.search(r"(main|master)$", a) for a in plus_ref):
            return "Cấm force-push lên main/master."
    if prog == "git" and len(toks) > 1 and toks[1] == "commit" and any(a in ("--no-verify", "-n") for a in toks[2:]):
        return "Không bỏ qua cổng kiểm của git (--no-verify)."
    if re.search(r"\bdrop\s+database\b", low_seg):
        return "Cấm DROP DATABASE tự động."
    if re.search(r"\bdrop\s+schema\b[^;]*\bcascade\b", low_seg):
        return "Cấm DROP SCHEMA ... CASCADE tự động."
    return ""


def ask_reason(segment: str) -> str:
    toks = tokens_of(segment)
    if len(toks) > 1 and prog_name(toks[0]) == "git":
        sub = toks[1].lower()
        if sub == "reset" and "--hard" in toks:
            return "git reset --hard xóa thay đổi chưa commit."
        if sub == "clean" and any(t.startswith("-") and "f" in t for t in toks[2:]):
            return "git clean -f xóa file chưa theo dõi."
        if sub == "config" and any("hookspath" in t.lower() for t in toks[2:]):
            return "Đổi core.hooksPath có thể tắt cổng kiểm của git."
    return ""


# ----------------------------------------------------------------------------
def main() -> int:
    payload = hook_io.read_stdin_json()
    if not payload:
        return 0
    is_agy = hook_io.is_agy_payload(payload)
    root = hook_io.resolve_root(payload)
    cfg = hook_io.load_hook_config(root)
    state, _ = hook_io.load_runtime_state(root)

    tool, args = hook_io.extract_tool_call(payload)
    raw_path = hook_io.extract_target_path(args)
    rel = hook_io.to_rel_posix(raw_path, root) if raw_path else ""
    written = hook_io.extract_written_content(args)
    is_write = bool(rel) and hook_io.is_write_tool(tool, args)
    cmd = hook_io.extract_shell_command(args)
    locked = hook_io.lock_active(state, cfg)

    # 1. .env files through file tools
    if cfg.get("protect_env_files") and rel and is_protected_env(rel):
        return decide(is_agy, "deny", f"Không đọc hay ghi '{rel}'. Khai báo mẫu trong '.env.example' và đọc bí mật qua module config.")

    # 2-4. File writes
    if is_write:
        low = rel.lower()
        if locked and low != "state.md" and not low.startswith(LOCK_ALLOWED_WRITES):
            return decide(is_agy, "deny", "Luật 2B đang khóa (trượt kiểm tra liên tiếp). Dừng sửa code, báo lỗi cho Bắp Đại Ca và chờ /bap-unlock.")
        kit_class = kit_path_class(rel) if cfg.get("protect_kit_files") else ""
        if kit_class == "runtime":
            return decide(is_agy, "deny", "Không sửa trạng thái chạy của hook. Chỉ Bắp Đại Ca mở khóa bằng /bap-unlock.")
        if kit_class == "kit":
            return decide(is_agy, "ask", f"Agent muốn sửa file của bộ kit: '{rel}'. Chỉ đồng ý khi Bắp Đại Ca hiểu vì sao cần sửa.")
        if cfg.get("block_hardcoded_secrets") and written and not low.startswith(("docs/",)):
            for pattern, label in SECRET_PATTERNS:
                if re.search(pattern, written):
                    return decide(is_agy, "deny", f"Phát hiện {label} trong '{rel}'. Đưa bí mật vào .env và đọc qua module config.")

    # Shell commands
    if cmd:
        pending_ask = ""
        for segment in split_segments(cmd):
            if is_reset_attempt(segment):
                return decide(is_agy, "deny", "Agent không được tự reset hay mở khóa Luật 2B. Chỉ Bắp Đại Ca làm việc này (/bap-unlock hoặc tự chạy lệnh reset).")
            reason = destructive_reason(segment)
            if reason:
                return decide(is_agy, "deny", reason)
            if cfg.get("protect_env_files"):
                envs = env_paths_in(segment)
                if envs:
                    toks = tokens_of(segment)
                    prog = prog_name(toks[0]) if toks else ""
                    sources = [t for t in toks[1:-1] if not t.startswith("-")] if prog in ("cp", "copy", "copy-item") else None
                    if sources is None or any(s.lower().endswith(tuple(envs)) for s in sources) or any(
                            s.lower() in envs for s in sources):
                        return decide(is_agy, "deny", "Không đọc hay ghi file .env qua dòng lệnh. Chỉ được chép .env.example sang .env.")
            writes = segment_writes(segment)
            if locked and writes:
                return decide(is_agy, "deny", "Luật 2B đang khóa: không chạy lệnh shell có ghi file. Báo lỗi cho Bắp Đại Ca và chờ /bap-unlock.")
            if cfg.get("protect_kit_files") and writes:
                kit = mentions_kit(segment)
                if kit == "runtime":
                    return decide(is_agy, "deny", "Không sửa trạng thái chạy của hook qua dòng lệnh.")
                if kit == "kit" and not pending_ask:
                    pending_ask = f"Lệnh này ghi vào file của bộ kit: {segment.strip()[:140]}"
            if not pending_ask:
                pending_ask = ask_reason(segment)
        if pending_ask:
            return decide(is_agy, "ask", pending_ask)

    if is_agy:
        hook_io.emit_json({"decision": "allow"})
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as error:  # a broken guard asks instead of silently allowing
        hook_io.emit_json({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "ask",
                                                  "permissionDecisionReason": f"[SUPERKIT GUARD] Hook lỗi ({type(error).__name__}: {error}). Bắp Đại Ca xem lệnh trước khi đồng ý."}})
        sys.exit(0)
