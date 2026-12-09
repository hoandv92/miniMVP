#!/usr/bin/env python3
"""SuperKit self-test (v3.2): run every hook against payloads shaped like Claude Code's.

  python .hooks/selftest.py          (or: python .hooks/kit.py selftest)

Works in a throw-away copy of the kit inside a temp folder: your project is not touched.
Run it after installing or upgrading the kit, on the machine where you work (Windows too).
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
SRC_ROOT = os.path.dirname(HOOK_DIR)
PY = sys.executable
COPY = [".hooks", ".agent", ".claude", "AGENTS.md", "CLAUDE.md", "STATE.md", ".orca", ".cursorrules", ".cursor"]

results = []


def record(ok, label, detail=""):
    results.append(ok)
    if not ok:
        print(f"  SAI   {label}  {detail}")


def setup(tmp):
    for item in COPY:
        src = os.path.join(SRC_ROOT, item)
        dst = os.path.join(tmp, item)
        if os.path.isdir(src):
            shutil.copytree(src, dst, ignore=shutil.ignore_patterns("__pycache__", ".runtime_state.json", "logs", "previews"))
        elif os.path.exists(src):
            shutil.copyfile(src, dst)
    for rel in ("src", "tests", "docs"):
        os.makedirs(os.path.join(tmp, rel), exist_ok=True)
    write(tmp, "src/app.py", "def add(a, b):\n    return a + b\n")
    write(tmp, ".env.example", "APP_ENV=development\n")
    git(tmp, "init", "-q", "-b", "main")
    git(tmp, "config", "user.email", "selftest@example.com")
    git(tmp, "config", "user.name", "selftest")
    git(tmp, "add", "-A")
    git(tmp, "commit", "-qm", "init")


def write(root, rel, text):
    path = os.path.join(root, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)


def git(root, *args):
    return subprocess.run(["git"] + list(args), cwd=root, capture_output=True, text=True,
                          encoding="utf-8", errors="replace")


def run_hook(root, script, payload, env_extra=None):
    env = dict(os.environ)
    env.pop("CLAUDE_EFFORT", None)
    env.update(env_extra or {})
    res = subprocess.run([PY, os.path.join(root, ".hooks", script)], input=json.dumps(payload),
                         capture_output=True, text=True, encoding="utf-8", errors="replace", cwd=root, env=env)
    out = res.stdout.strip()
    data = {}
    if out and script not in ("on_session_start.py", "statusline.py"):
        try:
            data = json.loads(out)
            if not isinstance(data, dict):
                raise ValueError("not an object")
        except ValueError:
            record(False, f"[{script}] stdout phải là đúng một đối tượng JSON", out[:160])
            data = {}
    return res, out, data


def decision(data):
    return (data.get("hookSpecificOutput") or {}).get("permissionDecision") or "allow"


def set_state(root, **values):
    path = os.path.join(root, ".hooks", ".runtime_state.json")
    state = {}
    if os.path.exists(path):
        with open(path, encoding="utf-8") as handle:
            state = json.load(handle)
    state.update(values)
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(state, handle)


def get_state(root):
    with open(os.path.join(root, ".hooks", ".runtime_state.json"), encoding="utf-8") as handle:
        return json.load(handle)


def set_checks(root, quick, full=None):
    path = os.path.join(root, ".hooks", "hook_config.json")
    with open(path, encoding="utf-8") as handle:
        cfg = json.load(handle)
    cfg["checks"] = {"quick": quick, "full": full if full is not None else quick}
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(cfg, handle)


def bash(cmd):
    return {"hook_event_name": "PreToolUse", "tool_name": "Bash", "tool_input": {"command": cmd}}


def file_op(root, tool, rel, content=""):
    key = "content" if tool == "Write" else "new_string"
    payload = {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {"file_path": os.path.join(root, rel)}}
    if tool != "Read":
        payload["tool_input"][key] = content
        if tool == "Edit":
            payload["tool_input"]["old_string"] = "x"
    return payload


def expect_guard(root, script, cases):
    for expected, payload, label in cases:
        _, _, data = run_hook(root, script, payload)
        got = decision(data)
        record(got == expected, f"[{script}] {label}", f"mong đợi {expected}, nhận {got}")


# ----------------------------------------------------------------------------
def test_guard(root):
    meta = "EAA" + "B" * 45
    ant = "sk-ant-" + "a" * 30
    cases = [
        ("allow", file_op(root, "Edit", "src/app.py", "return a - b"), "sửa code bình thường"),
        ("allow", bash("pytest -q"), "chạy test"),
        ("allow", bash("cp .env.example .env"), "chép .env.example sang .env"),
        ("allow", bash("rm -rf build"), "xóa thư mục build"),
        ("allow", bash("rm -rf .venv"), "xóa .venv (v3.1 chặn nhầm)"),
        ("allow", bash("rm -rf /tmp/build"), "xóa /tmp/build (v3.1 chặn nhầm)"),
        ("allow", bash("git push origin feat/x"), "push nhánh tính năng (quyền ask do settings.json lo)"),
        ("allow", file_op(root, "Write", "STATE.md", "x"), "ghi STATE.md"),
        ("allow", bash("python .hooks/kit.py check"), "chạy cổng kiểm"),
        ("deny", file_op(root, "Read", ".env"), "đọc .env bằng Read"),
        ("deny", file_op(root, "Edit", ".env.local", "A=1"), "sửa .env.local"),
        ("deny", bash("cat .env"), "cat .env"),
        ("deny", bash("python -c \"print(open('.env').read())\""), "đọc .env bằng python -c"),
        ("deny", bash("source .env && echo $KEY"), "source .env"),
        ("deny", bash("cp .env backup.txt"), "chép .env ra file khác"),
        ("deny", file_op(root, "Write", "src/meta.py", f'TOKEN = "{meta}"'), "token Meta trong code"),
        ("deny", file_op(root, "Write", "src/ai.py", f'KEY = "{ant}"'), "khóa Anthropic trong code"),
        ("deny", bash("rm -rf /"), "rm -rf /"),
        ("deny", bash("rm -rf ."), "rm -rf ."),
        ("deny", bash("rm -r -f db/migrations"), "rm -r -f db/migrations (v3.1 lọt)"),
        ("deny", bash("git push -f origin main"), "force-push main"),
        ("deny", bash("git push origin +main"), "push +main (v3.1 lọt)"),
        ("deny", bash("git push --force-with-lease origin master"), "force-with-lease master"),
        ("deny", bash("psql -c 'DROP DATABASE prod'"), "DROP DATABASE"),
        ("deny", bash("python .hooks/kit.py reset-2b"), "agent tự reset 2B"),
        ("deny", bash("python .hooks/post_tool.py --reset"), "agent tự reset 2B kiểu cũ"),
        ("deny", file_op(root, "Write", ".hooks/.runtime_state.json", "{}"), "ghi trạng thái hook"),
        ("deny", bash("echo {} > .hooks/.runtime_state.json"), "ghi trạng thái hook qua shell"),
        ("deny", bash("git commit --no-verify -m x"), "commit bỏ qua cổng"),
        ("ask", file_op(root, "Edit", ".hooks/hook_config.json", '"quick": []'), "sửa cấu hình hook (v3.1 lọt)"),
        ("ask", file_op(root, "Write", ".claude/settings.json", "{}"), "sửa settings.json"),
        ("ask", file_op(root, "Edit", ".agent/kit_config.json", "{}"), "sửa kit_config.json"),
        ("ask", file_op(root, "Edit", "AGENTS.md", "x"), "sửa AGENTS.md"),
        ("ask", bash("sed -i 's/a/b/' .hooks/pre_tool_guard.py"), "sửa hook qua sed"),
        ("ask", bash("git reset --hard HEAD~1"), "git reset --hard"),
        ("ask", bash("git clean -fd"), "git clean -fd"),
        ("ask", bash("git config core.hooksPath /dev/null"), "tắt git hook"),
    ]
    set_state(root, consecutive_test_failures=0, unlocked=False)
    expect_guard(root, "pre_tool_guard.py", cases)

    set_state(root, consecutive_test_failures=2, unlocked=False)
    locked = [
        ("deny", file_op(root, "Edit", "src/app.py", "x"), "2B: sửa code bằng Edit"),
        ("deny", bash("sed -i 's/a/b/' src/app.py"), "2B: sửa code bằng sed (v3.1 lọt)"),
        ("deny", bash("echo x > src/app.py"), "2B: ghi bằng chuyển hướng"),
        ("deny", bash("python -c \"open('src/a.py','w').write('x')\""), "2B: ghi bằng python -c"),
        ("deny", bash("git checkout -- src/app.py"), "2B: git checkout file"),
        ("deny", bash("python .hooks/kit.py reset-2b"), "2B: tự reset (v3.1 lọt)"),
        ("allow", file_op(root, "Write", "STATE.md", "x"), "2B: ghi STATE.md"),
        ("allow", file_op(root, "Write", "docs/notes.md", "x"), "2B: ghi docs"),
        ("allow", bash("pytest -q"), "2B: chạy test"),
        ("allow", bash("git status && git diff"), "2B: xem git"),
        ("allow", bash("cat src/app.py"), "2B: đọc file"),
    ]
    expect_guard(root, "pre_tool_guard.py", locked)
    set_state(root, consecutive_test_failures=0, unlocked=False)


def post(root, event, cmd=None, error=None, stdout="", rel=None, effort=None):
    payload = {"hook_event_name": event}
    if rel:
        payload.update(tool_name="Edit", tool_input={"file_path": os.path.join(root, rel), "new_string": "x", "old_string": "y"})
    else:
        payload.update(tool_name="Bash", tool_input={"command": cmd})
        if event == "PostToolUseFailure":
            payload["error"] = error or "Exit code 1\nFAILED"
        else:
            payload["tool_response"] = {"stdout": stdout, "stderr": "", "interrupted": False, "isImage": False}
    if effort:
        payload["effort"] = {"level": effort}
    return run_hook(root, "post_tool.py", payload)


def test_rule_2b(root):
    set_state(root, consecutive_test_failures=0, last_edited_kind="", unlocked=False)
    post(root, "PostToolUse", rel="tests/test_app.py")
    post(root, "PostToolUseFailure", cmd="pytest -q")
    record(get_state(root)["consecutive_test_failures"] == 0, "2B: test đỏ đầu tiên sau khi viết test không bị tính")
    post(root, "PostToolUse", rel="src/app.py")
    post(root, "PostToolUseFailure", cmd="pytest -q")
    record(get_state(root)["consecutive_test_failures"] == 1, "2B: trượt lần 1 được đếm (v3.1 không đếm trên Claude Code)")
    post(root, "PostToolUse", cmd="pytest tests/test_one.py", stdout="1 passed")
    record(get_state(root)["consecutive_test_failures"] == 1, "2B: chạy đạt một test lẻ không xóa bộ đếm (v3.1 xóa)")
    _, _, data = post(root, "PostToolUseFailure", cmd="pytest -q")
    record(get_state(root)["consecutive_test_failures"] == 2 and data.get("decision") == "block",
           "2B: trượt lần 2 thì khóa và báo dừng")
    _, _, data = run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-unlock lỗi do thiếu thư viện"})
    record(get_state(root).get("unlocked") is True and "mở khóa" in data.get("systemMessage", ""),
           "2B: Bắp Đại Ca gõ /bap-unlock thì mở khóa")
    post(root, "PostToolUse", cmd="python .hooks/kit.py check", stdout="KẾT QUẢ: ĐẠT")
    record(get_state(root)["consecutive_test_failures"] == 0 and not get_state(root).get("unlocked"),
           "2B: cổng kiểm đạt thì bộ đếm về 0")


def test_models(root):
    set_state(root, session_model="claude-opus-5-5", current_model="claude-opus-5-5", last_effort="high",
              override_active=False, pending_switch=None)
    _, _, data = run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-code all"})
    msg = data.get("systemMessage", "")
    record("/bap-code → Sonnet · medium" in msg and "Opus 5.5 · high" in msg, "model: báo chuyển khi gõ /bap-code", msg)
    _, _, data = run_hook(root, "on_model_switch.py", {"hook_event_name": "PostModelSwitch",
                                                       "from_model": "claude-opus-5-5", "to_model": "claude-sonnet-5-5"})
    record("xác nhận" in data.get("systemMessage", ""), "model: PostModelSwitch xác nhận đúng model đã báo", str(data))
    _, _, data = post(root, "PostToolUse", cmd="ls", effort="medium")
    record("[effort] high → medium" in data.get("systemMessage", ""), "model: báo đổi effort", str(data))
    _, _, data = run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "ok làm tiếp"})
    record("Quay lại model của phiên" in data.get("systemMessage", ""), "model: báo quay lại model phiên", str(data))
    _, _, data = run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-review"})
    record("agent phụ inspector" in data.get("systemMessage", ""), "model: lệnh chạy agent phụ được ghi rõ", str(data))
    log_path = os.path.join(root, ".agent", "logs", "model.log")
    record(os.path.exists(log_path) and "Sonnet" in open(log_path, encoding="utf-8").read(), "model: có nhật ký model.log")
    res, out, _ = run_hook(root, "statusline.py", {"model": {"id": "claude-opus-5-5", "display_name": "Opus"},
                                                   "effort": {"level": "high"}})
    record("Opus · high" in out and "main" in out, "statusline: hiện model, effort, nhánh", out)


def test_stop_gate(root):
    ok_cmd = f'"{PY}" -c "import sys; sys.exit(0)"'
    bad_cmd = f'"{PY}" -c "import sys; print(\'boom\'); sys.exit(1)"'
    set_checks(root, [ok_cmd])
    set_state(root, consecutive_test_failures=0, unlocked=False,
              verified_head=git(root, "rev-parse", "HEAD").stdout.strip())
    _, out, _ = run_hook(root, "stop_gate.py", {"hook_event_name": "Stop"})
    record(out == "", "stop: không đổi code thì không chạy kiểm", out)
    write(root, "src/feature.py", "X = 1\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "feat: x")
    set_checks(root, [bad_cmd])
    _, _, data = run_hook(root, "stop_gate.py", {"hook_event_name": "Stop"})
    record(data.get("decision") == "block" and get_state(root)["consecutive_test_failures"] == 1,
           "stop: code đã commit mà đỏ vẫn bị bắt (v3.1 bỏ qua)", str(data)[:200])
    _, _, data = run_hook(root, "stop_gate.py", {"hook_event_name": "Stop"})
    record("LUẬT 2B" in data.get("reason", ""), "stop: trượt lần 2 thì báo Luật 2B")
    set_checks(root, [ok_cmd])
    set_state(root, consecutive_test_failures=0, unlocked=False)
    run_hook(root, "stop_gate.py", {"hook_event_name": "Stop"})
    record(get_state(root)["verified_head"] == git(root, "rev-parse", "HEAD").stdout.strip(),
           "stop: đạt thì ghi commit đã qua cổng")


def test_context_hint(root):
    transcript = os.path.join(root, "transcript.jsonl")
    big = {"input_tokens": 10, "cache_creation_input_tokens": 1000, "cache_read_input_tokens": 199000}
    lines = [{"message": {"usage": big}},
             {"isSidechain": True, "message": {"usage": {"input_tokens": 5}}}]
    write(root, "transcript.jsonl", "\n".join(json.dumps(x) for x in lines) + "\n")
    _, out, _ = run_hook(root, "statusline.py", {"model": {"display_name": "Opus"}, "transcript_path": transcript})
    record("ctx 200k" in out and "/clear" in out, "statusline: hiện ngữ cảnh từ transcript, bỏ agent phụ", out)
    _, out, _ = run_hook(root, "statusline.py", {"model": {"display_name": "Opus"}, "context_window": {
        "context_window_size": 400000, "current_usage": {"input_tokens": 100000}}})
    record("ctx 100k/400k 25%" in out and "/clear" not in out, "statusline: dùng context_window khi có", out)
    payload = {"hook_event_name": "Stop", "transcript_path": transcript}
    set_state(root, clear_hint_head="")
    _, _, data = run_hook(root, "clear_hint.py", payload)
    record(data == {}, "clear_hint: lần đầu chỉ ghi nhớ HEAD", str(data))
    _, _, data = run_hook(root, "clear_hint.py", payload)
    record(data == {}, "clear_hint: chưa có commit mới thì im lặng", str(data))
    write(root, "src/hint.py", "Y = 1\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "feat: y")
    _, _, data = run_hook(root, "clear_hint.py", payload)
    record("/clear" in data.get("systemMessage", ""), "clear_hint: commit mới + ngữ cảnh lớn thì nhắc", str(data))
    _, _, data = run_hook(root, "clear_hint.py", payload)
    record(data == {}, "clear_hint: chỉ nhắc một lần mỗi commit", str(data))
    write(root, "transcript.jsonl", json.dumps({"message": {"usage": {"input_tokens": 50000}}}) + "\n")
    write(root, "src/hint.py", "Y = 2\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "feat: y2")
    _, _, data = run_hook(root, "clear_hint.py", payload)
    record(data == {}, "clear_hint: ngữ cảnh nhỏ thì không nhắc", str(data))


def test_commit(root):
    write(root, "docs/plans/p.md", "# Plan\n\n### [ ] Task 1: Add thing\n- **Planned commit:** `feat(core): add thing`\n\n"
                                   "### [ ] Task 2: More\n- **Planned commit:** `feat(core): more`\n")
    # Own STATE.md: never depend on the project's STATE.md (it may point at a real plan absent here)
    write(root, "STATE.md", "# State\n\n- **Current Phase:** `P0`\n- **Active Plan File:** `docs/plans/p.md`\n"
                            "- **Task Progress:** `0/2`\n")
    git(root, "add", "-A")
    git(root, "commit", "-qm", "plan")
    res = subprocess.run([PY, ".hooks/kit.py", "commit", "1"], cwd=root, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    record(res.returncode == 2, "commit: không có file đã add thì từ chối", res.stdout)
    write(root, "src/thing.py", "THING = 1\n")
    git(root, "add", "src/thing.py")
    res = subprocess.run([PY, ".hooks/kit.py", "commit", "1"], cwd=root, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    msg = git(root, "log", "-1", "--format=%s").stdout.strip()
    plan = open(os.path.join(root, "docs/plans/p.md"), encoding="utf-8").read()
    state = open(os.path.join(root, "STATE.md"), encoding="utf-8").read()
    record(res.returncode == 0 and msg == "feat(core): add thing" and "### [x] Task 1" in plan and "`1/2`" in state,
           "commit: dùng lời commit trong kế hoạch, đánh dấu task, cập nhật STATE.md", res.stdout + res.stderr)


def test_database(root):
    res = subprocess.run([PY, ".hooks/kit.py", "db", "init", "shop"], cwd=root, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    record(res.returncode == 0 and os.path.exists(os.path.join(root, "db", "roles.sql")),
           "db: init cài module", res.stdout + res.stderr)
    roles = open(os.path.join(root, "db", "roles.sql"), encoding="utf-8").read()
    record("shop_migrator" in roles and "{{APP}}" not in roles, "db: roles.sql theo tên dự án")
    subprocess.run([PY, ".hooks/kit.py", "db", "new", "add_orders"], cwd=root, capture_output=True)
    subprocess.run([PY, ".hooks/kit.py", "db", "lock"], cwd=root, capture_output=True)
    subprocess.run([PY, ".hooks/kit.py", "db", "new", "add_items"], cwd=root, capture_output=True)
    cases = [
        ("allow", bash("python .hooks/kit.py db check"), "db check"),
        ("allow", bash("python .hooks/kit.py db new them_bang"), "db new"),
        ("allow", bash("grep -rn 'CREATE TABLE' db/migrations/"), "grep migration"),
        ("allow", bash("git add -A && git commit -m 'create database connection module'"), "commit có chữ create database"),
        ("allow", bash("psql -d shop -c 'SELECT id FROM orders LIMIT 5'"), "psql đọc"),
        ("deny", bash("psql -d shop -c 'ALTER TABLE orders ADD COLUMN note text'"), "psql ALTER TABLE"),
        ("deny", bash("psql -d shop -c \"SELECT 1; DROP TABLE orders\""), "psql DROP TABLE"),
        ("deny", bash("python -c \"import db; db.metadata.create_all(engine)\""), "create_all"),
        ("deny", bash("psql shop -c 'TRUNCATE orders;'"), "TRUNCATE"),
        ("deny", bash("npx prisma migrate dev"), "migration của ORM"),
        ("ask", bash("python .hooks/kit.py db migrate"), "áp migration lên database thật"),
        ("ask", bash("python .hooks/kit.py db lock"), "khóa migration"),
        ("ask", bash("DB_MIGRATE_URL=postgresql://x python .hooks/kit.py db status"), "dùng DB_MIGRATE_URL"),
        ("ask", bash("psql -d shop -f fix.sql"), "psql chạy file"),
        ("ask", bash("psql -d shop -c \"UPDATE orders SET status = 'x' WHERE id = 1\""), "psql ghi dữ liệu"),
        ("ask", bash("sed -i 's/must_fail/x/' db/tests/constraints.sql"), "sửa phép thử qua sed"),
        ("ask", bash("rm -rf db"), "xóa thư mục db"),
        ("ask", bash("dropdb shop"), "dropdb"),
        ("allow", file_op(root, "Write", "src/repo.py", "def load(c):\n    return c.execute('SELECT id FROM orders')\n"), "code đọc database"),
        ("allow", file_op(root, "Write", "db/SCHEMA_MAP.md", "| `orders` | Một đơn |"), "sửa SCHEMA_MAP"),
        ("deny", file_op(root, "Write", "src/models.py", "CREATE TABLE orders (id int)"), "CREATE TABLE trong code"),
        ("deny", file_op(root, "Write", "src/init.py", "Base.metadata.create_all(engine)"), "create_all trong code"),
        ("deny", file_op(root, "Write", "db/migrations/0009_handmade.sql", "SELECT 1;"), "tự tạo file migration"),
        ("deny", file_op(root, "Edit", "db/migrations/0002_add_orders.sql", "ALTER TABLE x ADD y int;"), "sửa migration đã khóa"),
        ("ask", file_op(root, "Edit", "db/migrations/0003_add_items.sql", "ALTER TABLE items DROP COLUMN note;"), "migration có thao tác phá"),
        ("allow", file_op(root, "Edit", "db/migrations/0003_add_items.sql", "CREATE TABLE items (id bigint PRIMARY KEY);"), "viết migration chưa khóa"),
        ("ask", file_op(root, "Write", "db/tests/constraints.sql", "x"), "sửa phép thử"),
        ("ask", file_op(root, "Write", ".claude/rules/database.md", "x"), "sửa quy tắc database"),
    ]
    expect_guard(root, "guard_database.py", cases)


def test_sync(root):
    res = subprocess.run([PY, ".hooks/kit_sync.py", "--check"], cwd=root, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    record(res.returncode == 0, "sync: lệnh và entrypoint sinh ra khớp nguồn", res.stdout.strip())


def kit_cmd(root, *args):
    return subprocess.run([PY, os.path.join(root, ".hooks", "kit.py")] + list(args), cwd=root, capture_output=True,
                          text=True, encoding="utf-8", errors="replace")


def test_model_summary(root):
    log_path = os.path.join(root, ".agent", "logs", "model.log")
    if os.path.exists(log_path):
        os.remove(log_path)
    res = kit_cmd(root, "log", "--summary")
    record("chưa có nhật ký" in res.stdout, "tóm tắt: báo rõ khi chưa có nhật ký", res.stdout.strip())

    # /bap-code: Opus high -> Sonnet medium, confirmed; two light tasks, one deep task, one effort change
    set_state(root, session_model="claude-opus-5-5", current_model="claude-opus-5-5", last_effort="high",
              override_active=False, pending_switch=None)
    run_hook(root, "on_session_start.py", {"hook_event_name": "SessionStart", "model": "claude-opus-5-5"})
    run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-code all"})
    run_hook(root, "on_model_switch.py", {"hook_event_name": "PostModelSwitch",
                                         "from_model": "claude-opus-5-5", "to_model": "claude-sonnet-5-5"})
    for agent in ("implementer-light", "implementer-light", "implementer-deep"):
        run_hook(root, "on_subagent_stop.py", {"hook_event_name": "SubagentStop", "agent_type": agent})
    set_state(root, last_effort="medium")
    post(root, "PostToolUse", cmd="ls", effort="high")
    out = kit_cmd(root, "log", "--summary").stdout.strip()
    record(out.startswith("Model đã dùng: /bap-code chạy Sonnet · medium (Claude Code đã xác nhận đổi)"),
           "tóm tắt: lệnh chính, model, effort, đã xác nhận", out)
    record("implementer-light (Haiku · low) ×2" in out and "implementer-deep (Opus · high) ×1" in out,
           "tóm tắt: đếm đúng agent phụ theo model", out)
    record("effort đổi: medium → high" in out, "tóm tắt: ghi lần đổi effort", out)

    # /bap-fix announced but Claude Code never confirmed the switch: must be flagged, older lines out of scope
    set_state(root, current_model="claude-haiku-5-5", last_effort="low", override_active=False, pending_switch=None)
    run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-fix lỗi đăng nhập"})
    out = kit_cmd(root, "log", "--summary").stdout.strip()
    record("/bap-fix chạy Sonnet · medium (chưa thấy Claude Code xác nhận" in out, "tóm tắt: cảnh báo khi chưa xác nhận đổi model", out)
    record("implementer" not in out and "effort đổi" not in out, "tóm tắt: chỉ tính từ lệnh gần nhất", out)

    # /bap-check while already on Haiku low: no switch
    set_state(root, current_model="claude-haiku-5-5", last_effort="low", override_active=False, pending_switch=None)
    run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-check"},
             env_extra={"CLAUDE_EFFORT": "low"})
    out = kit_cmd(root, "log", "--summary").stdout.strip()
    record("/bap-check chạy Haiku · low (không đổi model)" in out, "tóm tắt: lệnh không đổi model", out)

    # /bap-review runs in a forked agent: no "chưa xác nhận" warning for the session model
    run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "/bap-review"})
    run_hook(root, "on_subagent_stop.py", {"hook_event_name": "SubagentStop", "agent_type": "inspector"})
    out = kit_cmd(root, "log", "--summary").stdout.strip()
    record("/bap-review chạy trong agent phụ inspector (Opus · high)" in out and "chưa thấy" not in out,
           "tóm tắt: lệnh chạy trong agent phụ", out)


def test_precompact(root):
    state_path = os.path.join(root, "STATE.md")
    original = open(state_path, encoding="utf-8").read()
    head = git(root, "rev-parse", "--short", "HEAD").stdout.strip()
    payload = {"hook_event_name": "PreCompact", "trigger": "auto", "custom_instructions": ""}
    _, _, data = run_hook(root, "pre_compact_save.py", payload)
    run_hook(root, "pre_compact_save.py", payload)
    text = open(state_path, encoding="utf-8").read()
    marks = [ln for ln in text.splitlines() if ln.startswith("<!-- PreCompact Checkpoint:")]
    record(len(marks) == 1 and "Branch: main" in marks[0] and f"Commit: {head}" in marks[0],
           "nén ngữ cảnh: ghi đúng một mốc nhánh + commit vào STATE.md", str(marks))
    record(text.startswith(original.rstrip("\n")), "nén ngữ cảnh: giữ nguyên nội dung STATE.md cũ")
    record("STATE.md" in data.get("systemMessage", "") and head in data.get("systemMessage", ""),
           "nén ngữ cảnh: báo cho Bắp Đại Ca", str(data))
    git(root, "checkout", "--", "STATE.md")

    # A folder without git (e.g. the kit template itself) must stay untouched and silent
    bare = tempfile.mkdtemp(prefix="superkit_bare_")
    try:
        shutil.copytree(os.path.join(root, ".hooks"), os.path.join(bare, ".hooks"),
                        ignore=shutil.ignore_patterns("__pycache__", ".runtime_state.json"))
        write(bare, "STATE.md", "# State\n")
        res, out, _ = run_hook(bare, "pre_compact_save.py", payload)
        record(out == "" and res.returncode == 0 and open(os.path.join(bare, "STATE.md"), encoding="utf-8").read() == "# State\n",
               "nén ngữ cảnh: thư mục chưa có git thì không đụng gì", out)
    finally:
        shutil.rmtree(bare, ignore_errors=True)


def test_persona(root):
    ctx = lambda d: d.get("hookSpecificOutput", {}).get("additionalContext", "")
    for prompt in ("hãy làm tiếp", "/bap-code all", "/bap-check"):
        _, _, data = run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": prompt})
        text = ctx(data)
        record("Bắp Đại Ca" in text and "MeoHuHong" in text and "trung thực" in text,
               f"xưng hô: mỗi lượt nhắc lại persona ({prompt})", str(data)[:200])
    res, out, _ = run_hook(root, "on_session_start.py", {"hook_event_name": "SessionStart", "source": "compact"})
    record("MeoHuHong" in out and "Bắp Đại Ca" in out, "xưng hô: đầu phiên và sau nén ngữ cảnh đều có persona", out[:200])
    cfg_path = os.path.join(root, ".agent", "kit_config.json")
    original = open(cfg_path, encoding="utf-8").read()
    try:
        broken = json.loads(original)
        broken.pop("persona", None)
        open(cfg_path, "w", encoding="utf-8").write(json.dumps(broken, ensure_ascii=False))
        _, _, data = run_hook(root, "on_prompt.py", {"hook_event_name": "UserPromptSubmit", "prompt": "xin chào"})
        record("MeoHuHong" in ctx(data), "xưng hô: thiếu khóa persona vẫn dùng mặc định MeoHuHong", str(data)[:200])
    finally:
        open(cfg_path, "w", encoding="utf-8").write(original)
    claude_md = open(os.path.join(root, "CLAUDE.md"), encoding="utf-8").read()
    record("every circumstance" in claude_md and "MeoHuHong" in claude_md, "xưng hô: CLAUDE.md có luật luôn áp dụng")


def main():
    tmp = tempfile.mkdtemp(prefix="superkit_selftest_")
    try:
        setup(tmp)
        for test in (test_sync, test_guard, test_rule_2b, test_models, test_stop_gate, test_context_hint, test_commit, test_database,
                     test_model_summary, test_precompact, test_persona):
            before = len(results)
            test(tmp)
            passed = sum(results[before:])
            print(f"{test.__name__:<20} {passed}/{len(results) - before}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    total, ok = len(results), sum(results)
    print(f"\nKẾT QUẢ: {ok}/{total} trường hợp đúng")
    return 0 if ok == total else 1


if __name__ == "__main__":
    sys.exit(main())
