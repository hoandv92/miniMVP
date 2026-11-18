#!/usr/bin/env python3
"""SuperKit database module (v3.2) — PostgreSQL, plain SQL migrations, no ORM dependency.

  python .hooks/kit.py db init <app_name>   install the module into this project (db/, rules, reviewer)
  python .hooks/kit.py db new <short_name>  create db/migrations/NNNN_<short_name>.sql with the five questions
  python .hooks/kit.py db check [--keep]    scratch DB: apply all migrations, run db/tests/constraints.sql,
                                            lint the structure, drop the scratch DB   (needs DB_CHECK_ADMIN_URL)
  python .hooks/kit.py db status            applied vs pending migrations on the real DB (DATABASE_URL)
  python .hooks/kit.py db migrate           apply pending migrations to the real DB  (Bắp Đại Ca; DB_MIGRATE_URL)
  python .hooks/kit.py db lock              lock every applied migration file by hash (Bắp Đại Ca)

Requires: pip install "psycopg[binary]"
"""
import datetime
import hashlib
import json
import os
import re
import secrets
import shutil
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

HOOK_DIR = Path(__file__).resolve().parent
ROOT = HOOK_DIR.parent
MODULE_TEMPLATE = ROOT / ".agent" / "modules" / "db"
MIG_DIR = ROOT / "db" / "migrations"
LOCK_FILE = MIG_DIR / "locked.json"
TESTS_FILE = ROOT / "db" / "tests" / "constraints.sql"
SCHEMA_MAP = ROOT / "db" / "SCHEMA_MAP.md"
CONFIG_FILE = ROOT / "db" / "dbcheck.json"
HISTORY_TABLE = "kit_schema_migrations"
UNANSWERED = "(chưa trả lời)"
MIGRATION_RE = re.compile(r"^(\d{4})_[a-z0-9_]+\.sql$")

DEFAULT_DB_CONFIG = {
    "app": "app",
    "max_columns": 30,
    "ignored_tables": [HISTORY_TABLE],
    "external_id_prefixes": [],
    "id_without_fk": [],
    "money_suffix": "_amount",
    "currency_suffix": "_currency",
    "amount_sharing_currency": [],
    "require_table_comment": True,
    "updated_at_trigger_function": "trg_set_updated_at",
    "allow_orm_migrations": False,
}

SQL_TEMPLATE = """-- =====================================================================
-- Migration {number}: {name}
-- Ngày tạo: {date}
--
-- NĂM CÂU HỎI. Trả lời trước khi viết SQL (xem .claude/rules/database.md).
-- 1. Thông tin này mô tả thực thể nào, và vì sao nó thuộc bảng được chọn?
--    Trả lời: {unanswered}
-- 2. Một dòng có thể có nhiều giá trị này không? (có = bảng con, không phải cột)
--    Trả lời: {unanswered}
-- 3. Có kiểu đánh số hoặc lặp nhóm cột không? (có = bảng con)
--    Trả lời: {unanswered}
-- 4. Giá trị có đổi theo một ngữ cảnh khác (khách hàng, kênh, thị trường, thời điểm)?
--    (có = thuộc bảng của ngữ cảnh đó, hoặc cần cột bản chụp có ghi chú)
--    Trả lời: {unanswered}
-- 5. Ràng buộc nào đi kèm, và phép thử nào đã thêm vào db/tests/constraints.sql?
--    Trả lời: {unanswered}
--
-- Phương án đã cân nhắc và loại:
--    Trả lời: {unanswered}
-- =====================================================================

-- Viết SQL ở dưới. Không viết BEGIN/COMMIT: trình chạy migration tự bọc giao dịch.
"""

failures = []


def say_fail(message):
    failures.append(message)
    print(f"  KHÔNG ĐẠT  {message}")


def say_ok(message):
    print(f"  đạt        {message}")


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def load_db_config():
    cfg = dict(DEFAULT_DB_CONFIG)
    try:
        cfg.update(json.loads(CONFIG_FILE.read_text(encoding="utf-8")))
    except Exception:
        pass
    return cfg


def load_locked():
    try:
        return json.loads(LOCK_FILE.read_text(encoding="utf-8")).get("locked", {})
    except Exception:
        return {}


def migration_files():
    if not MIG_DIR.is_dir():
        return []
    return sorted(p for p in MIG_DIR.iterdir() if MIGRATION_RE.match(p.name))


def require_module():
    if not CONFIG_FILE.exists():
        sys.exit("Dự án chưa cài module database. Chạy: python .hooks/kit.py db init <app_name>")


def require_psycopg():
    try:
        import psycopg  # noqa: F401
        return psycopg
    except ImportError:
        sys.exit('Thiếu thư viện psycopg. Cài: pip install "psycopg[binary]"')


# ----------------------------------------------------------------------------
# init / new
# ----------------------------------------------------------------------------
def cmd_init(args):
    if not args or not re.fullmatch(r"[a-z][a-z0-9_]{1,30}", args[0]):
        sys.exit("Dùng: python .hooks/kit.py db init <app_name>  (chữ thường, số, gạch dưới; ví dụ shopflow)")
    app = args[0]
    force = "--force" in args
    if CONFIG_FILE.exists() and not force:
        sys.exit("Module database đã cài (có db/dbcheck.json). Thêm --force để chép lại các file mẫu còn thiếu.")
    has_migrations = bool(migration_files())
    if not MODULE_TEMPLATE.is_dir():
        sys.exit(f"Không thấy mẫu module ở {MODULE_TEMPLATE}. Cài lại bộ kit.")
    copied = []
    for src in MODULE_TEMPLATE.rglob("*"):
        if src.is_dir():
            continue
        rel = src.relative_to(MODULE_TEMPLATE).as_posix()
        if rel.endswith(".template"):
            dst = ROOT / rel[: -len(".template")]
            text = src.read_text(encoding="utf-8").replace("{{APP}}", app)
            if not dst.exists() or force:
                dst.parent.mkdir(parents=True, exist_ok=True)
                dst.write_text(text, encoding="utf-8", newline="\n")
                copied.append(dst.relative_to(ROOT).as_posix())
            continue
        dst = ROOT / rel
        if dst.exists() or (has_migrations and rel == "db/migrations/0001_baseline.sql"):
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)
        copied.append(rel)
    cfg = load_db_config()
    cfg["app"] = app
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    hook_cfg_path = ROOT / ".hooks" / "hook_config.json"
    try:
        hook_cfg = json.loads(hook_cfg_path.read_text(encoding="utf-8"))
        full = hook_cfg.setdefault("checks", {}).setdefault("full", [])
        if "python .hooks/kit.py db check" not in full:
            full.append("python .hooks/kit.py db check")
            hook_cfg_path.write_text(json.dumps(hook_cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
            copied.append(".hooks/hook_config.json (thêm db check vào checks.full)")
    except Exception:
        pass

    env_example = ROOT / ".env.example"
    block = (f"\n# Database ({app}) — xem db/roles.sql\n"
             f"DATABASE_URL=postgresql://{app}_app:CHANGE_ME@localhost:5432/{app}\n"
             f"DB_CHECK_ADMIN_URL=postgresql://{app}_dev:CHANGE_ME@localhost:5432/postgres\n"
             "# DB_MIGRATE_URL: chỉ Bắp Đại Ca đặt trong cửa sổ lệnh khi áp migration. Không ghi vào file nào.\n")
    try:
        existing = env_example.read_text(encoding="utf-8") if env_example.exists() else ""
        if "DB_CHECK_ADMIN_URL" not in existing:
            env_example.write_text(existing.rstrip("\n") + "\n" + block, encoding="utf-8")
            copied.append(".env.example (thêm biến database)")
    except Exception:
        pass
    print("Đã cài module database:\n  " + "\n  ".join(copied))
    print("Tiếp theo (Bắp Đại Ca): chạy db/roles.sql bằng tài khoản quản trị PostgreSQL, đặt mật khẩu ba vai trò,")
    print("đặt DB_CHECK_ADMIN_URL trong .env, rồi: pip install \"psycopg[binary]\" và python .hooks/kit.py db check")
    return 0


def cmd_new(args):
    require_module()
    if len(args) != 1 or not re.fullmatch(r"[a-z][a-z0-9_]{2,40}", args[0]):
        sys.exit("Dùng: python .hooks/kit.py db new <ten_ngan>  (chữ thường không dấu, số, gạch dưới; 3–41 ký tự)")
    numbers = [int(p.name[:4]) for p in migration_files()]
    number = f"{(numbers[-1] if numbers else 0) + 1:04d}"
    path = MIG_DIR / f"{number}_{args[0]}.sql"
    path.write_text(SQL_TEMPLATE.format(number=number, name=args[0], unanswered=UNANSWERED,
                                        date=datetime.date.today().isoformat()), encoding="utf-8", newline="\n")
    print(f"Đã tạo {path.relative_to(ROOT).as_posix()}")
    print("Tiếp theo: trả lời năm câu hỏi, viết SQL, cập nhật db/SCHEMA_MAP.md, thêm phép thử, "
          "rồi chạy python .hooks/kit.py db check")
    return 0


# ----------------------------------------------------------------------------
# migration runner
# ----------------------------------------------------------------------------
def ensure_history(conn):
    conn.execute(f"""CREATE TABLE IF NOT EXISTS {HISTORY_TABLE} (
        version    text PRIMARY KEY,
        name       text NOT NULL,
        sha256     text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now())""")
    conn.execute(f"COMMENT ON TABLE {HISTORY_TABLE} IS 'Lịch sử migration của SuperKit'")


def applied_versions(conn):
    ensure_history(conn)
    return {r[0]: (r[1], r[2]) for r in conn.execute(f"SELECT version, name, sha256 FROM {HISTORY_TABLE}").fetchall()}


def apply_pending(conn, verbose=True):
    """Apply every pending migration in its own transaction. Returns (applied, error)."""
    done = applied_versions(conn)
    applied = []
    for path in migration_files():
        version = path.name[:4]
        digest = sha256(path)
        if version in done:
            if done[version][1] != digest:
                return applied, f"{path.name} đã áp nhưng nội dung file đã bị sửa sau đó (sha256 khác)."
            continue
        sql = path.read_text(encoding="utf-8")
        try:
            with conn.transaction():
                conn.execute(sql)
                conn.execute(f"INSERT INTO {HISTORY_TABLE} (version, name, sha256) VALUES (%s, %s, %s)",
                             (version, path.name, digest))
        except Exception as error:  # noqa: BLE001
            return applied, f"{path.name}: {str(error).strip().splitlines()[0]}"
        applied.append(path.name)
        if verbose:
            print(f"  đã áp {path.name}")
    return applied, ""


def with_database(url, name):
    parts = urlsplit(url)
    return urlunsplit((parts.scheme, parts.netloc, "/" + name, parts.query, parts.fragment))


def env_url(name):
    url = os.environ.get(name, "").strip()
    if url:
        return url
    # Fall back to .env, read by the tool itself (the agent never reads .env).
    env_path = ROOT / ".env"
    if env_path.exists():
        for line in env_path.read_text(encoding="utf-8").splitlines():
            if line.strip().startswith(name + "="):
                return line.split("=", 1)[1].strip().strip("'\"")
    return ""


# ----------------------------------------------------------------------------
# check
# ----------------------------------------------------------------------------
def check_files():
    print("1. Soát file migration")
    files = migration_files()
    if not files:
        say_fail("không có migration nào trong db/migrations/")
        return
    numbers = [int(p.name[:4]) for p in files]
    if numbers != list(range(1, len(numbers) + 1)):
        say_fail(f"số migration không liền nhau từ 0001: {numbers}")
    else:
        say_ok(f"{len(files)} migration, số liền nhau")
    stray = [p.name for p in MIG_DIR.glob("*.sql") if not MIGRATION_RE.match(p.name)]
    for name in stray:
        say_fail(f"db/migrations/{name} sai tên (NNNN_ten_ngan.sql)")
    locked = load_locked()
    broken = 0
    for name, digest in sorted(locked.items()):
        path = MIG_DIR / name
        if not path.exists():
            say_fail(f"migration đã khóa bị mất: {name}")
            broken += 1
        elif sha256(path) != digest:
            say_fail(f"migration đã khóa bị sửa: {name}. Khôi phục file và viết migration mới")
            broken += 1
    if locked and not broken:
        say_ok(f"{len(locked)} migration đã khóa, không bị sửa")
    for path in files:
        if path.name in locked or path.name.startswith("0001_"):
            continue
        text = path.read_text(encoding="utf-8")
        if "NĂM CÂU HỎI" not in text:
            say_fail(f"{path.name} thiếu phần năm câu hỏi ở đầu file")
        elif UNANSWERED in text:
            say_fail(f"{path.name} còn câu hỏi chưa trả lời")
        if re.search(r"^\s*(BEGIN|COMMIT)\s*;", text, re.M | re.I):
            say_fail(f"{path.name} có BEGIN/COMMIT; trình chạy migration tự bọc giao dịch")


def run_constraint_tests(conn):
    print("3. Chạy phép thử ràng buộc")
    if not TESTS_FILE.exists():
        say_fail("thiếu db/tests/constraints.sql")
        return
    notices = []
    conn.add_notice_handler(lambda d: notices.append(d.message_primary or ""))
    try:
        conn.execute(TESTS_FILE.read_text(encoding="utf-8"))
    except Exception as error:  # noqa: BLE001
        say_fail(f"phép thử dừng vì lỗi: {str(error).strip().splitlines()[0]}")
        try:
            conn.execute("ROLLBACK")
        except Exception:  # noqa: BLE001
            pass
        return
    blocked = [n for n in notices if n.startswith("ĐẠT  (đã chặn)")]
    flow = [n for n in notices if n.startswith("ĐẠT  luồng đúng")]
    has_tables = bool(conn.execute(
        "SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name <> %s LIMIT 1",
        (HISTORY_TABLE,)).fetchone())
    if not has_tables:
        say_ok("chưa có bảng nghiệp vụ; chưa cần phép thử")
        return
    if not flow:
        say_fail("không thấy xác nhận luồng đúng chạy trọn (RAISE NOTICE 'ĐẠT  luồng đúng ...')")
    else:
        say_ok("luồng đúng chạy trọn")
    if not blocked:
        say_fail("không có thao tác sai nào được thử (pg_temp.must_fail)")
    else:
        say_ok(f"{len(blocked)} thao tác sai đều bị chặn")


def rows(conn, query, params=None):
    return conn.execute(query, params).fetchall()


def check_structure(conn, cfg):
    print("4. Soát cấu trúc")
    before = len(failures)
    ignored = list(cfg["ignored_tables"])
    tables = [r[0] for r in rows(conn, """
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> ALL(%s)
        ORDER BY 1""", (ignored,))]
    for (name,) in rows(conn, """
        SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> ALL(%s)
          AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'p')
        ORDER BY 1""", (ignored,)):
        say_fail(f"bảng {name} không có khóa chính")
    if cfg.get("require_table_comment", True):
        for (name,) in rows(conn, """
            SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> ALL(%s)
              AND obj_description(c.oid, 'pg_class') IS NULL ORDER BY 1""", (ignored,)):
            say_fail(f"bảng {name} thiếu COMMENT ON TABLE")
    max_cols = int(cfg["max_columns"])
    for name, count in rows(conn, """
        SELECT table_name, count(*) FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY(%s)
        GROUP BY table_name HAVING count(*) > %s ORDER BY 1""", (tables, max_cols)):
        say_fail(f"bảng {name} có {count} cột, vượt ngưỡng {max_cols}: dấu hiệu bảng phẳng")
    by_table = {}
    for table, column, data_type, domain in rows(conn, """
        SELECT table_name, column_name, data_type, domain_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY(%s) ORDER BY table_name, ordinal_position""", (tables,)):
        by_table.setdefault(table, {})[column] = (data_type, domain)
    fk_cols = {(r[0], r[1]) for r in rows(conn, """
        SELECT k.conrelid::regclass::text, a.attname FROM pg_constraint k
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
        WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace""")}
    check_cols = {(r[0], r[1]) for r in rows(conn, """
        SELECT k.conrelid::regclass::text, a.attname FROM pg_constraint k
        JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY(k.conkey)
        WHERE k.contype = 'c' AND k.connamespace = 'public'::regnamespace""")}
    trigger_fn = cfg.get("updated_at_trigger_function")
    upd_tables = {r[0] for r in rows(conn, """
        SELECT t.tgrelid::regclass::text FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
        WHERE NOT t.tgisinternal AND p.proname = %s""", (trigger_fn or "",))}
    no_fk = {tuple(x) for x in cfg.get("id_without_fk", [])}
    shared_currency = {tuple(x) for x in cfg.get("amount_sharing_currency", [])}
    ext_prefixes = tuple(cfg.get("external_id_prefixes", []))
    money, currency = cfg["money_suffix"], cfg["currency_suffix"]
    total_cols = 0
    for table, cols in by_table.items():
        if not re.fullmatch(r"[a-z][a-z0-9_]*", table):
            say_fail(f"tên bảng {table} không theo quy ước chữ thường, gạch dưới")
        for column, (data_type, domain) in cols.items():
            total_cols += 1
            where = f"{table}.{column}"
            if not re.fullmatch(r"[a-z][a-z0-9_]*", column):
                say_fail(f"tên cột {where} không theo quy ước")
            if re.search(r"_[0-9]+$", column):
                say_fail(f"cột đánh số {where}: nhiều giá trị cùng loại phải là bảng con")
            if data_type == "timestamp without time zone":
                say_fail(f"cột {where} là timestamp thiếu múi giờ; dùng timestamptz")
            if data_type == "json":
                say_fail(f"cột {where} là json; dùng jsonb")
            if data_type in ("character varying", "character"):
                say_fail(f"cột {where} là varchar/char; dùng text kèm CHECK nếu cần giới hạn")
            if data_type in ("real", "double precision") and column.endswith(money):
                say_fail(f"cột tiền {where} dùng số thực; dùng numeric hoặc bigint")
            if data_type == "USER-DEFINED" and domain is None:
                say_fail(f"cột {where} dùng kiểu tự định nghĩa (ENUM?); dùng text + CHECK")
            if (column.endswith("_id") and (table, column) not in fk_cols
                    and not (ext_prefixes and column.startswith(ext_prefixes)) and (table, column) not in no_fk):
                say_fail(f"cột {where} tên *_id nhưng không có khóa ngoại (khai ngoại lệ trong db/dbcheck.json nếu là mã bên ngoài)")
            if money and column.endswith(money) and (table, column) not in shared_currency:
                if column[: -len(money)] + currency not in cols:
                    say_fail(f"cột tiền {where} thiếu cột đơn vị {column[: -len(money)]}{currency}")
            if (column == "status" or column.endswith("_status")) and domain is None and (table, column) not in check_cols:
                say_fail(f"cột trạng thái {where} không có CHECK giới hạn giá trị")
        if trigger_fn and "updated_at" in cols and table not in upd_tables:
            say_fail(f"bảng {table} có updated_at nhưng thiếu trigger {trigger_fn}")
    documented = set(re.findall(r"`([a-z][a-z0-9_]*)`", SCHEMA_MAP.read_text(encoding="utf-8"))) if SCHEMA_MAP.exists() else set()
    for table in tables:
        if table not in documented:
            say_fail(f"bảng {table} chưa có trong db/SCHEMA_MAP.md")
    if len(failures) == before:
        say_ok(f"{len(tables)} bảng, {total_cols} cột: không có dấu hiệu bảng phẳng, đúng quy ước")


def cmd_check(args):
    require_module()
    cfg = load_db_config()
    check_files()
    admin_url = env_url("DB_CHECK_ADMIN_URL")
    if not admin_url:
        sys.exit("Thiếu DB_CHECK_ADMIN_URL (vai trò <app>_dev, database postgres) trong môi trường hoặc .env.")
    psycopg = require_psycopg()
    scratch = f"{cfg['app']}_check_{secrets.token_hex(4)}"
    admin = psycopg.connect(admin_url, autocommit=True)
    admin.execute(f'CREATE DATABASE "{scratch}"')
    try:
        print("2. Áp toàn bộ migration lên database tạm")
        with psycopg.connect(with_database(admin_url, scratch), autocommit=True) as conn:
            _, error = apply_pending(conn, verbose=False)
            if error:
                say_fail("áp migration lỗi: " + error)
            else:
                say_ok("áp migration từ database trống không lỗi")
        if not error:
            with psycopg.connect(with_database(admin_url, scratch), autocommit=True) as conn:
                run_constraint_tests(conn)
            with psycopg.connect(with_database(admin_url, scratch), autocommit=True) as conn:
                check_structure(conn, cfg)
    finally:
        if "--keep" in args:
            print(f"Giữ lại database tạm: {scratch}")
        else:
            admin.execute(f'DROP DATABASE IF EXISTS "{scratch}" WITH (FORCE)')
        admin.close()
    print()
    if failures:
        print(f"KẾT QUẢ: KHÔNG ĐẠT ({len(failures)} lỗi). Sửa code hoặc migration; không nới phép thử.")
        return 1
    print("KẾT QUẢ: ĐẠT")
    return 0


# ----------------------------------------------------------------------------
# real database (Bắp Đại Ca)
# ----------------------------------------------------------------------------
def cmd_status(_args):
    require_module()
    url = env_url("DB_MIGRATE_URL") or env_url("DATABASE_URL")
    if not url:
        sys.exit("Thiếu DATABASE_URL.")
    psycopg = require_psycopg()
    with psycopg.connect(url, autocommit=True) as conn:
        exists = conn.execute("SELECT to_regclass(%s)", (HISTORY_TABLE,)).fetchone()[0]
        done = {r[0]: r[1] for r in conn.execute(f"SELECT version, name FROM {HISTORY_TABLE}").fetchall()} if exists else {}
    for path in migration_files():
        mark = "đã áp " if path.name[:4] in done else "CHỜ   "
        print(f"  {mark} {path.name}")
    return 0


def cmd_migrate(args):
    require_module()
    url = os.environ.get("DB_MIGRATE_URL", "").strip()
    if not url:
        sys.exit("Đặt DB_MIGRATE_URL (vai trò <app>_migrator) trong cửa sổ lệnh này rồi chạy lại. Không ghi nó vào file.")
    if "--yes" not in args:
        try:
            answer = input("Áp các migration đang chờ lên database THẬT? [y/N]: ").strip().lower()
        except EOFError:  # no one at the keyboard (agent, script): never apply silently
            answer = ""
        if answer not in ("y", "yes"):
            print("Đã hủy.")
            return 1
    psycopg = require_psycopg()
    with psycopg.connect(url, autocommit=True) as conn:
        applied, error = apply_pending(conn)
    if error:
        print("DỪNG: " + error)
        return 1
    print(f"Đã áp {len(applied)} migration." + (" Nhớ chạy: python .hooks/kit.py db lock" if applied else ""))
    return 0


def cmd_lock(_args):
    require_module()
    locked = load_locked()
    added = []
    for path in migration_files():
        if path.name not in locked:
            locked[path.name] = sha256(path)
            added.append(path.name)
    LOCK_FILE.write_text(json.dumps({"locked": dict(sorted(locked.items()))}, indent=2) + "\n", encoding="utf-8")
    print("Đã khóa: " + (", ".join(added) if added else "không có migration mới"))
    return 0


def main(args):
    commands = {"init": cmd_init, "new": cmd_new, "check": cmd_check, "status": cmd_status,
                "migrate": cmd_migrate, "lock": cmd_lock}
    if not args or args[0] not in commands:
        print(__doc__)
        return 2
    return commands[args[0]](args[1:]) or 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
