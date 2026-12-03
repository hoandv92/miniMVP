#!/usr/bin/env python3
"""PreToolUse guard for the database module (v3.2). Does nothing until `db/dbcheck.json` exists
(installed by `python .hooks/kit.py db init <app>`).

Decisions: no output = no opinion; "deny" = blocked with a reason; "ask" = Bắp Đại Ca decides.
This is a net for common shortcuts. The hard layer is the database roles in db/roles.sql:
the agent connects with a role that cannot change the structure of the real database.
Self-test: python .hooks/selftest.py
"""
import json
import os
import re
import sys

HOOK_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HOOK_DIR)
MIG = "db/migrations/"
LOCK_FILE = MIG + "locked.json"

ASK_EXACT = {".claude/rules/database.md", ".claude/agents/database-reviewer.md", LOCK_FILE,
             "db/roles.sql", "db/dbcheck.json", ".hooks/kitdb.py", ".hooks/guard_database.py"}
ASK_PREFIX = ("db/tests/",)
DOC_SUFFIX = (".md", ".txt", ".rst")
READ_ONLY = {"cat", "head", "tail", "less", "more", "grep", "egrep", "fgrep", "rg", "ls", "wc", "diff",
             "stat", "file", "sha256sum", "md5sum", "tree", "type", "get-content", "select-string"}
GIT_SAFE = {"status", "diff", "log", "show", "add", "commit", "blame", "branch", "fetch", "push", "tag",
            "rev-parse", "ls-files", "grep"}

I = re.IGNORECASE
NAME = r'["\w.]+'
DDL_PATTERNS = [
    re.compile(r"\bCREATE\s+(?:UNLOGGED\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?" + NAME + r"\s*\(", I),
    re.compile(r"\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+|ONLY\s+)*" + NAME
               + r"\s+(?:ADD|DROP|ALTER|RENAME|DISABLE|ENABLE|OWNER|SET|VALIDATE)\b", I),
    re.compile(r"\bDROP\s+(?:TABLE|INDEX|TRIGGER|VIEW|MATERIALIZED\s+VIEW|FUNCTION|DOMAIN|TYPE|SEQUENCE)\s+"
               r"(?:CONCURRENTLY\s+)?(?:IF\s+EXISTS\s+)?" + NAME, I),
    re.compile(r"\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?(?:" + NAME + r"\s+)?ON\s", I),
    re.compile(r"\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:CONSTRAINT\s+)?TRIGGER\s+" + NAME + r"\s+(?:BEFORE|AFTER|INSTEAD)\b", I),
    re.compile(r"\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:MATERIALIZED\s+)?VIEW\s+" + NAME + r"\s+AS\b", I),
    re.compile(r"\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:FUNCTION|PROCEDURE)\s+" + NAME + r"\s*\(", I),
    re.compile(r"\bCREATE\s+(?:DOMAIN|TYPE)\s+" + NAME + r"\s+AS\b", I),
    re.compile(r"\b(?:CREATE|DROP|ALTER)\s+(?:SCHEMA|SEQUENCE|EXTENSION|DATABASE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?" + NAME),
    re.compile(r"\bTRUNCATE\s+(?:TABLE\s+|ONLY\s+)?[a-z_][a-z0-9_.]*\s*(?:;|,|\"|'|\)|$|CASCADE\b|RESTART\b)", I | re.M),
    re.compile(r"\bDISABLE\s+TRIGGER\b", I),
    re.compile(r"\bsession_replication_role\b", I),
]
ORM_SHORTCUT = re.compile(r"\.(?:create_all|drop_all)\s*\(|\bsynchronize\s*:\s*true\b|\bsequelize\.sync\s*\(")
ORM_MIGRATION_TOOL = re.compile(
    r"\b(?:alembic\s+(?:upgrade|downgrade|revision|stamp)|prisma\s+(?:migrate|db\s+push)|drizzle-kit\s+(?:push|migrate)"
    r"|manage\.py\s+(?:migrate|makemigrations)|knex\s+migrate|sequelize(?:-cli)?\s+db:migrate|rails\s+db:migrate"
    r"|typeorm\s+migration)", I)
DESTRUCTIVE_PATTERNS = [
    re.compile(r"\bDROP\s+(?:TABLE|INDEX|TRIGGER|VIEW|MATERIALIZED\s+VIEW|FUNCTION|DOMAIN|TYPE|SEQUENCE|SCHEMA|"
               r"CONSTRAINT|COLUMN|NOT\s+NULL)\b", I),
    re.compile(r"\bALTER\s+TABLE\b[^;]*\bDROP\b", I | re.S),
    re.compile(r"\bALTER\s+COLUMN\s+" + NAME + r"\s+(?:SET\s+DATA\s+)?TYPE\b", I),
    re.compile(r"\bDISABLE\s+TRIGGER\b", I),
    re.compile(r"\bTRUNCATE\b", I),
    re.compile(r"\bDELETE\s+FROM\b", I),
    re.compile(r"\bsession_replication_role\b", I),
]
PSQL_WRITE = re.compile(r"\b(?:INSERT\s+INTO|UPDATE\s+" + NAME + r"\s+SET|DELETE\s+FROM|GRANT\s|REVOKE\s|COPY\s)", I)
KIT_DB = re.compile(r"\.hooks[/\\]kit\.py\s+db\s+(\w+)")
BROAD_REMOVE = re.compile(r"^\s*(?:sudo\s+)?(?:rm|mv|rmdir|del|remove-item|move-item)\b.*(?:^|[\s/\\\"'])db(?:[/\\\s\"']|$)", I)


def respond(decision, reason):
    sys.stdout.write(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                                        "permissionDecision": decision,
                                                        "permissionDecisionReason": "[SUPERKIT DB] " + reason}}))
    sys.exit(0)


def find_ddl(text):
    for pattern in DDL_PATTERNS:
        match = pattern.search(text)
        if match:
            return " ".join(match.group(0).split())[:80]
    match = ORM_SHORTCUT.search(text)
    return match.group(0) if match else None


def find_destructive(sql):
    stripped = re.sub(r"--[^\n]*", "", sql)
    for pattern in DESTRUCTIVE_PATTERNS:
        match = pattern.search(stripped)
        if match:
            return " ".join(match.group(0).split())[:80]
    return None


def relative_path(path):
    if not path:
        return None
    if not os.path.isabs(path):
        path = os.path.join(ROOT, path)
    try:
        rel = os.path.relpath(os.path.normpath(path), os.path.normpath(ROOT))
    except ValueError:  # Windows: other drive
        return None
    return None if rel.startswith("..") else rel.replace(os.sep, "/")


def locked_names():
    try:
        with open(os.path.join(ROOT, LOCK_FILE), encoding="utf-8") as handle:
            return {name.lower() for name in json.load(handle).get("locked", {})}
    except (OSError, ValueError):
        return set()


def db_config():
    try:
        with open(os.path.join(ROOT, "db", "dbcheck.json"), encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return {}


def is_protected(rel):
    low = rel.lower()
    return low in ASK_EXACT or low.startswith(ASK_PREFIX)


def check_file_write(tool_input):
    rel = relative_path(tool_input.get("file_path") or tool_input.get("notebook_path"))
    if rel is None:
        return
    low = rel.lower()
    pieces = [tool_input.get("content"), tool_input.get("new_string"), tool_input.get("new_source")]
    pieces += [e.get("new_string") for e in tool_input.get("edits") or [] if isinstance(e, dict)]
    content = "\n".join(p for p in pieces if isinstance(p, str))

    if is_protected(rel):
        respond("ask", f"Agent muốn sửa {rel}: file bảo vệ của module database (phép thử, quy tắc, khóa migration, "
                       "vai trò). Chỉ đồng ý khi Bắp Đại Ca hiểu vì sao cần sửa.")
    if low.startswith(MIG) and low.endswith(".sql"):
        if os.path.basename(low) in locked_names():
            respond("deny", f"{rel} là migration đã khóa (đã áp lên database thật). Viết migration mới: "
                            "python .hooks/kit.py db new <ten_ngan>.")
        if not os.path.exists(os.path.join(ROOT, rel)):
            respond("deny", "Không tự tạo file migration. Tạo bằng: python .hooks/kit.py db new <ten_ngan>.")
        found = find_destructive(content)
        if found:
            respond("ask", f"Migration {rel} có thao tác phá: \"{found}\". Gỡ bảng, cột, ràng buộc hoặc xóa dữ liệu "
                           "cần Bắp Đại Ca duyệt riêng; hỏi lý do và phương án không phá trước.")
        return
    if low.endswith(DOC_SUFFIX) or low.startswith(("db/", "docs/", ".agent/", ".hooks/")):
        return
    found = find_ddl(content)
    if found:
        respond("deny", f"File {rel} chứa lệnh đổi cấu trúc database (\"{found}\"). Code ứng dụng không tạo hay sửa "
                        "bảng; đổi cấu trúc chỉ qua /bap-schema và python .hooks/kit.py db new <ten_ngan>.")


def split_segments(command):
    return [s for s in re.split(r"&&|\|\||;|\||\n", command) if s.strip()]


def first_words(segment):
    words = segment.strip().split()
    while words and (re.fullmatch(r"\w+=\S*", words[0]) or words[0] in ("sudo", "command", "time", "env")):
        words = words[1:]
    return words


def mentions_protected(segment, locked):
    text = segment.replace("\\", "/").lower()
    if any(name in text for name in ASK_EXACT) or any(prefix in text for prefix in ASK_PREFIX):
        return True
    return any(f"{MIG}{name}" in text for name in locked)


def check_bash(tool_input):
    command = tool_input.get("command") or ""
    if not isinstance(command, str) or not command.strip():
        return
    locked = locked_names()
    if "DB_MIGRATE_URL" in command:
        respond("ask", "Lệnh này dùng DB_MIGRATE_URL, tức quyền đổi cấu trúc database thật. Agent không cần quyền này.")
    for segment in split_segments(command):
        words = first_words(segment)
        if not words:
            continue
        first = os.path.basename(words[0]).lower()
        kit_db = KIT_DB.search(segment.replace("\\", "/"))
        if kit_db:
            sub = kit_db.group(1).lower()
            if sub in ("migrate", "lock"):
                respond("ask", f"`kit.py db {sub}` tác động lên database thật hoặc khóa migration vĩnh viễn. Việc này do Bắp Đại Ca quyết.")
            if sub == "init" and "--force" in segment:
                respond("ask", "`kit.py db init --force` chép đè file mẫu của module database.")
            continue
        if first == "git":
            sub = words[1].lower() if len(words) > 1 else ""
            if sub not in GIT_SAFE and mentions_protected(segment, locked):
                respond("ask", f"Lệnh git này có thể ghi đè file bảo vệ của module database: {segment.strip()[:120]}")
            continue
        if first in READ_ONLY and ">" not in segment:
            continue
        if ORM_MIGRATION_TOOL.search(segment) and not db_config().get("allow_orm_migrations"):
            respond("deny", "Dự án dùng migration SQL của bộ kit (db/migrations). Không chạy công cụ migration của ORM; "
                            "muốn đổi thì Bắp Đại Ca đặt allow_orm_migrations=true trong db/dbcheck.json.")
        if re.search(r"\b(?:dropdb|dropuser|pg_restore)\b", segment):
            respond("ask", f"Lệnh này xóa hoặc ghi đè cả database: {segment.strip()[:120]}")
        found = find_ddl(segment)
        if found:
            respond("deny", f"Lệnh chứa thao tác đổi cấu trúc database (\"{found}\"). Không đổi cấu trúc qua dòng lệnh; "
                            "dùng /bap-schema và python .hooks/kit.py db new <ten_ngan>.")
        if first == "psql" or re.search(r"\bpsql\b", segment):
            reads_only = re.search(r"(?:^|\s)(?:-c|--command|-l|--list|--version|--help)(?:[=\s]|$)", segment)
            if not reads_only or re.search(r"(?:^|\s)(?:-f|--file)(?:[=\s]|$)", segment) or "<" in segment:
                respond("ask", f"psql đang chạy SQL từ file hoặc đầu vào; hook không đọc được nội dung: {segment.strip()[:120]}")
            if PSQL_WRITE.search(segment):
                respond("ask", f"psql đang ghi dữ liệu trực tiếp vào database: {segment.strip()[:120]}")
        if mentions_protected(segment, locked) or BROAD_REMOVE.search(segment):
            respond("ask", f"Lệnh này có thể sửa hoặc xóa file bảo vệ của module database: {segment.strip()[:120]}")


def main():
    if not os.path.exists(os.path.join(ROOT, "db", "dbcheck.json")):  # module marker
        return
    raw = sys.stdin.buffer.read().decode("utf-8", errors="replace").lstrip("﻿") or "{}"
    data = json.loads(raw)
    tool = data.get("tool_name") or ""
    tool_input = data.get("tool_input") or {}
    if tool in ("Bash", "PowerShell"):
        check_bash(tool_input)
    elif tool in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        check_file_write(tool_input)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as error:
        respond("ask", f"Hook database gặp lỗi ({type(error).__name__}: {error}). Bắp Đại Ca xem lệnh trước khi đồng ý.")
