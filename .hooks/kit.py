#!/usr/bin/env python3
"""SuperKit command-line helper (v3.2). Everything here is deterministic: no model needed.

  python .hooks/kit.py check [--full]        run the gate (checks in .hooks/hook_config.json)
                       [--allow-empty]       pass with a warning when no check is configured (used by git hook)
  python .hooks/kit.py commit <N>            commit staged files of plan task N with its planned message
  python .hooks/kit.py status                branch, plan progress, Rule 2B, models
  python .hooks/kit.py log [N]               last N lines of the model log (default 20)
  python .hooks/kit.py log --summary         one "Model đã dùng: ..." line for the current command (for the report)
  python .hooks/kit.py sync [--check]        regenerate commands/entrypoints from kit_config.json + AGENTS.md
  python .hooks/kit.py install-git-hook      install .githooks/pre-commit (runs the quick gate on every commit)
  python .hooks/kit.py db <subcommand>       database module (see: python .hooks/kit.py db help)
  python .hooks/kit.py reset-2b              Bắp Đại Ca only: clear Rule 2B after fixing the environment
  python .hooks/kit.py selftest              run the kit's own hook tests
"""
import os
import re
import subprocess
import sys
import time

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
if HOOK_DIR not in sys.path:
    sys.path.insert(0, HOOK_DIR)

import hook_io  # noqa: E402

ROOT = hook_io.PROJECT_ROOT
KIT_METADATA = (".hooks/", ".agent/", ".claude/", ".orca/", ".cursor/", ".githooks/")


# ----------------------------------------------------------------------------
# Gate
# ----------------------------------------------------------------------------
def run_checks(root, cfg, which="quick", quiet=False):
    commands = cfg["checks"]["full" if which == "full" else "quick"]
    if not commands:
        return False, f"Chưa cấu hình checks.{which} trong .hooks/hook_config.json (cổng rỗng không phải cổng đạt)."
    timeout = int(cfg.get("check_timeout_seconds", 600))
    lines, ok = [], True
    for command in commands:
        start = time.time()
        try:
            res = subprocess.run(command, cwd=root, shell=True, capture_output=True, text=True,
                                 encoding="utf-8", errors="replace", timeout=timeout)
            code, out = res.returncode, (res.stdout + "\n" + res.stderr).strip()
        except subprocess.TimeoutExpired:
            code, out = 124, f"quá thời gian {timeout}s"
        took = time.time() - start
        status = "ĐẠT " if code == 0 else "TRƯỢT"
        lines.append(f"[{status}] {command}  (exit {code}, {took:.1f}s)")
        if code != 0:
            ok = False
            tail = "\n".join(out.splitlines()[-25:])
            lines.append("    " + tail.replace("\n", "\n    "))
    report = "\n".join(lines)
    if not quiet:
        print(report)
    return ok, report


def code_changed_since(root, cfg, verified_head):
    exts = {e.lower() for e in cfg.get("code_extensions", [])}

    def is_code(path):
        low = path.replace("\\", "/").strip().strip('"').lower()
        if low.startswith(KIT_METADATA):
            return False
        return os.path.splitext(low)[1] in exts

    status = hook_io.run_git(root, ["status", "--porcelain"])
    if status.returncode != 0:
        return False
    for line in status.stdout.splitlines():
        path = line[3:]
        if " -> " in path:
            path = path.split(" -> ", 1)[1]
        if is_code(path):
            return True
    head = hook_io.git_value(root, ["rev-parse", "HEAD"])
    if not head or not verified_head or head == verified_head:
        return False
    diff = hook_io.run_git(root, ["diff", "--name-only", f"{verified_head}..{head}"])
    if diff.returncode != 0:
        return True  # verified head no longer reachable: check to be safe
    return any(is_code(p) for p in diff.stdout.splitlines())


def cmd_check(args):
    cfg = hook_io.load_hook_config(ROOT)
    which = "full" if "--full" in args else "quick"
    if "--allow-empty" in args and not cfg["checks"][which]:
        print(f"[SuperKit] checks.{which} chưa cấu hình: bỏ qua cổng (chạy /bap-boot để đặt lệnh kiểm).")
        return 0
    ok, _ = run_checks(ROOT, cfg, which, quiet="--quiet" in args)
    if ok:
        state, path = hook_io.load_runtime_state(ROOT)
        state["verified_head"] = hook_io.git_value(ROOT, ["rev-parse", "HEAD"])
        if state.get("consecutive_test_failures") or state.get("unlocked"):
            hook_io.reset_strikes(state)
        hook_io.save_runtime_state(path, state)
        print(f"KẾT QUẢ: ĐẠT ({which})")
        return 0
    print(f"KẾT QUẢ: KHÔNG ĐẠT ({which})")
    return 1


# ----------------------------------------------------------------------------
# STATE.md and plan helpers
# ----------------------------------------------------------------------------
def read_text(path):
    with open(path, "r", encoding="utf-8") as handle:
        return handle.read()


def write_text(path, text):
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def state_field(text, field):
    match = re.search(r"\*\*" + re.escape(field) + r":\*\*\s*`?([^`\n]*)`?", text)
    return match.group(1).strip() if match else ""


def set_state_field(text, field, value):
    pattern = r"(\*\*" + re.escape(field) + r":\*\*\s*)(`[^`\n]*`|[^\n]*)"
    if re.search(pattern, text):
        return re.sub(pattern, lambda m: m.group(1) + f"`{value}`", text, count=1)
    return text


TASK_RE = re.compile(r"^### \[( |x|X)\] Task (\d+):(.*)$", re.M)


def plan_tasks(plan_text):
    tasks = []
    matches = list(TASK_RE.finditer(plan_text))
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(plan_text)
        block = plan_text[match.start():end]
        commit = re.search(r"\*\*Planned commit:\*\*\s*`([^`]+)`", block)
        tasks.append({"done": match.group(1).lower() == "x", "number": int(match.group(2)),
                      "title": match.group(3).strip(), "start": match.start(),
                      "commit": commit.group(1).strip() if commit else ""})
    return tasks


def cmd_commit(args):
    if not args or not args[0].isdigit():
        print("Dùng: python .hooks/kit.py commit <số task>")
        return 2
    number = int(args[0])
    state_path = os.path.join(ROOT, "STATE.md")
    state_text = read_text(state_path)
    plan_rel = state_field(state_text, "Active Plan File")
    if not plan_rel or plan_rel.lower() == "none":
        print("STATE.md chưa có Active Plan File.")
        return 2
    plan_path = os.path.join(ROOT, plan_rel)
    plan_text = read_text(plan_path)
    tasks = plan_tasks(plan_text)
    task = next((t for t in tasks if t["number"] == number), None)
    if not task:
        print(f"Không thấy Task {number} trong {plan_rel}.")
        return 2
    if task["done"]:
        print(f"Task {number} đã đánh dấu xong.")
        return 2
    if not task["commit"]:
        print(f"Task {number} thiếu dòng **Planned commit:** `...` trong kế hoạch.")
        return 2
    staged = hook_io.run_git(ROOT, ["diff", "--cached", "--name-only"]).stdout.strip()
    if not staged:
        print("Chưa có file nào được git add cho task này.")
        return 2

    new_plan = plan_text[:task["start"]] + plan_text[task["start"]:].replace("### [ ]", "### [x]", 1)
    done = sum(1 for t in tasks if t["done"]) + 1
    new_state = set_state_field(state_text, "Task Progress", f"{done}/{len(tasks)}")
    new_state = set_state_field(new_state, "Last Commit", f"{task['commit']} (Task {number})")
    new_state = set_state_field(new_state, "Updated At", time.strftime("%Y-%m-%d %H:%M"))
    if done == len(tasks):
        new_state = set_state_field(new_state, "Current Phase", "READY_TO_SHIP")
    write_text(plan_path, new_plan)
    write_text(state_path, new_state)
    hook_io.run_git(ROOT, ["add", plan_rel, "STATE.md"])
    res = subprocess.run(["git", "commit", "-m", task["commit"]], cwd=ROOT, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    if res.returncode != 0:
        write_text(plan_path, plan_text)
        write_text(state_path, state_text)
        hook_io.run_git(ROOT, ["add", plan_rel, "STATE.md"])
        print("Commit thất bại, đã hoàn tác đánh dấu task:\n" + (res.stdout + res.stderr).strip()[-1500:])
        return 1
    if git_hook_installed():
        state, path = hook_io.load_runtime_state(ROOT)
        state["verified_head"] = hook_io.git_value(ROOT, ["rev-parse", "HEAD"])
        hook_io.save_runtime_state(path, state)
    short = hook_io.git_value(ROOT, ["rev-parse", "--short", "HEAD"])
    print(f"Đã commit {short}: {task['commit']} (Task {number}, {done}/{len(tasks)})")
    return 0


# ----------------------------------------------------------------------------
def cmd_status(_args):
    cfg = hook_io.load_hook_config(ROOT)
    kit_cfg = hook_io.load_kit_config(ROOT)
    state, _ = hook_io.load_runtime_state(ROOT)
    text = read_text(os.path.join(ROOT, "STATE.md")) if os.path.exists(os.path.join(ROOT, "STATE.md")) else ""
    branch = hook_io.git_value(ROOT, ["branch", "--show-current"]) or "?"
    print(f"Nhánh: {branch} | Pha: {state_field(text, 'Current Phase') or '?'} | Tiến độ: {state_field(text, 'Task Progress') or '?'}")
    print(f"Kế hoạch: {state_field(text, 'Active Plan File') or 'None'}")
    streak, max_fails = int(state.get("consecutive_test_failures", 0)), int(cfg.get("max_consecutive_test_failures", 2))
    if hook_io.lock_active(state, cfg):
        print(f"Luật 2B: ĐANG KHÓA ({streak}/{max_fails}). Lỗi gần nhất:\n  {str(state.get('last_error_excerpt'))[-400:]}")
    else:
        print(f"Luật 2B: {streak}/{max_fails}" + (" (đã mở khóa)" if state.get("unlocked") else ""))
    print(f"Model phiên: {hook_io.display_model(state.get('session_model', ''), kit_cfg)} | hiện tại: "
          f"{hook_io.display_model(state.get('current_model', ''), kit_cfg)} · {state.get('last_effort') or '?'}")
    print(f"Commit đã qua cổng: {str(state.get('verified_head') or '')[:8] or 'chưa có'}")
    print(f"Cổng nhanh: {len(cfg['checks']['quick'])} lệnh | cổng đủ: {len(cfg['checks']['full'])} lệnh")
    return 0


LOG_STAMP = re.compile(r"^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} ")
LOG_CMD = re.compile(r"^\[model\] /(?P<cmd>[a-z][a-z0-9-]*) (?:chạy (?P<same>.+?) \(giữ nguyên\)"
                     r"|→ (?P<to>.+?) \(từ .*?\))(?: — chạy trong agent phụ (?P<fork>\S+))?$")
LOG_CONFIRM = re.compile(r"^\[model\] Đã chuyển \(xác nhận\): .+ cho /(?P<cmd>\S+)$")
LOG_MANUAL = re.compile(r"^\[model\] Model đổi: (?P<change>.+)$")
LOG_SUB = re.compile(r"^\[subagent\] (?P<agent>\S+)(?: \((?P<model>.+)\))? xong$")
LOG_EFFORT = re.compile(r"^\[effort\] (?P<change>\S+ → \S+)$")


def summarize_model_log(lines):
    """Build the report's "Model đã dùng" line from the model log.

    Scope: from the last kit command announcement to the end (or the last session start, or the whole log).
    Only facts the hooks wrote are used; a switch the command announced but Claude Code never confirmed is
    flagged, because the announcement is a plan, not proof.
    """
    entries = [LOG_STAMP.sub("", ln.rstrip("\n")) for ln in lines if ln.strip()]
    start = None
    for i in range(len(entries) - 1, -1, -1):
        if LOG_CMD.match(entries[i]):
            start = i
            break
    if start is None:
        for i in range(len(entries) - 1, -1, -1):
            if entries[i].startswith("[session]"):
                start = i
                break
    segment = entries[start or 0:]
    if not segment:
        return "Model đã dùng: chưa có ghi nhận nào trong nhật ký model."

    parts, subagents, sub_order, efforts, manual = [], {}, [], [], []
    head = LOG_CMD.match(segment[0])
    confirmed = any(LOG_CONFIRM.match(e) and LOG_CONFIRM.match(e).group("cmd") == (head.group("cmd") if head else "")
                    for e in segment[1:])
    for e in segment[1:]:
        m = LOG_SUB.match(e)
        if m:
            key = f"{m.group('agent')} ({m.group('model')})" if m.group("model") else m.group("agent")
            if key not in subagents:
                sub_order.append(key)
            subagents[key] = subagents.get(key, 0) + 1
            continue
        m = LOG_EFFORT.match(e)
        if m:
            efforts.append(m.group("change"))
            continue
        m = LOG_MANUAL.match(e)
        if m:
            manual.append(m.group("change"))

    if head:
        cmd = head.group("cmd")
        if head.group("fork"):
            # the command's work runs inside a forked agent; the session model itself does not switch
            main = f"/{cmd} chạy trong agent phụ {head.group('fork')} ({head.group('to') or head.group('same')})"
        elif head.group("same"):
            main = f"/{cmd} chạy {head.group('same')} (không đổi model)"
        elif confirmed:
            main = f"/{cmd} chạy {head.group('to')} (Claude Code đã xác nhận đổi)"
        else:
            main = f"/{cmd} chạy {head.group('to')} (chưa thấy Claude Code xác nhận đã đổi model)"
        parts.append(main)
    else:
        parts.append("model của phiên (không có lệnh kit nào trong lượt này)")
    if sub_order:
        parts.append("agent phụ: " + ", ".join(f"{k} ×{subagents[k]}" for k in sub_order))
    if efforts:
        parts.append("effort đổi: " + ", ".join(efforts))
    if manual:
        parts.append("đổi model tay: " + ", ".join(manual))
    return "Model đã dùng: " + "; ".join(parts)


def cmd_log(args):
    kit_cfg = hook_io.load_kit_config(ROOT)
    path = os.path.join(ROOT, kit_cfg.get("announce", {}).get("log_file", ".agent/logs/model.log"))
    summary = "--summary" in args
    if not os.path.exists(path):
        print("Model đã dùng: chưa có nhật ký model." if summary else "Chưa có nhật ký model.")
        return 0
    if summary:
        print(summarize_model_log(read_text(path).splitlines()))
        return 0
    count = int(args[0]) if args and args[0].isdigit() else 20
    print("".join(read_text(path).splitlines(keepends=True)[-count:]).rstrip())
    return 0


def cmd_reset(_args):
    state, path = hook_io.load_runtime_state(ROOT)
    hook_io.reset_strikes(state)
    hook_io.save_runtime_state(path, state)
    print("Đã đưa bộ đếm Luật 2B về 0.")
    return 0


PRE_COMMIT = """#!/bin/sh
# SuperKit pre-commit gate: the quick checks must pass before any commit.
# Installed by: python .hooks/kit.py install-git-hook
PY=python
command -v python >/dev/null 2>&1 || PY=python3
exec "$PY" .hooks/kit.py check --allow-empty
"""


def git_hook_installed():
    hooks_path = hook_io.git_value(ROOT, ["config", "core.hooksPath"])
    return hooks_path == ".githooks" and os.path.exists(os.path.join(ROOT, ".githooks", "pre-commit"))


def cmd_install_git_hook(_args):
    hooks_dir = os.path.join(ROOT, ".githooks")
    os.makedirs(hooks_dir, exist_ok=True)
    path = os.path.join(hooks_dir, "pre-commit")
    write_text(path, PRE_COMMIT)
    try:
        os.chmod(path, 0o755)
    except OSError:
        pass
    res = hook_io.run_git(ROOT, ["config", "core.hooksPath", ".githooks"])
    if res.returncode != 0:
        print("Không đặt được core.hooksPath (chưa có git?): " + res.stderr.strip())
        return 1
    print("Đã cài .githooks/pre-commit (core.hooksPath=.githooks). Mỗi commit sẽ chạy cổng nhanh.")
    return 0


def cmd_sync(args):
    import runpy
    sys.argv = ["kit_sync.py"] + args
    try:
        runpy.run_path(os.path.join(HOOK_DIR, "kit_sync.py"), run_name="__main__")
    except SystemExit as exit_:
        return int(exit_.code or 0)
    return 0


def cmd_db(args):
    import kitdb
    return kitdb.main(args)


def cmd_selftest(args):
    import runpy
    sys.argv = ["selftest.py"] + args
    try:
        runpy.run_path(os.path.join(HOOK_DIR, "selftest.py"), run_name="__main__")
    except SystemExit as exit_:
        return int(exit_.code or 0)
    return 0


COMMANDS = {"check": cmd_check, "commit": cmd_commit, "status": cmd_status, "log": cmd_log,
            "reset-2b": cmd_reset, "install-git-hook": cmd_install_git_hook, "sync": cmd_sync,
            "db": cmd_db, "selftest": cmd_selftest}


def main(argv):
    if not argv or argv[0] not in COMMANDS:
        print(__doc__)
        return 2
    return COMMANDS[argv[0]](argv[1:])


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
