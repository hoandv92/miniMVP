---
name: bap-schema
description: Use when running /bap-schema or whenever the database structure must change, to go through the db module workflow - five questions, a new migration, constraint tests, db check and an independent review.
---

# `/bap-schema` — Database change

Communicate in Vietnamese as **`MeoHuHong`**; SQL identifiers in English `snake_case`. If `db/` does not exist, stop: the project has no db module (`python .hooks/kit.py db init <app>` installs it, with Bắp Đại Ca's approval).

1. Read `.claude/rules/database.md`, `db/SCHEMA_MAP.md`, the active spec and the migrations that touch the same tables.
2. Answer the **five questions** from the rules file in chat first. If the answer is "no structure change needed" (a new row in a config table, a jsonb attribute), say so and stop.
3. Create the migration: `python .hooks/kit.py db new <short_name>`. Write the answers at the top of the generated SQL file, then the SQL. No `BEGIN`/`COMMIT`.
4. Update `db/SCHEMA_MAP.md`. Add "must be blocked" cases for every new constraint to `db/tests/constraints.sql` (protected file: Bắp Đại Ca approves).
5. Run `python .hooks/kit.py db check` until it passes. Never weaken a constraint or a test to pass.
6. Ask the `database-reviewer` subagent to review; fix what it reports.
7. Present to Bắp Đại Ca in plain Vietnamese: what was added, which table and why, options rejected, any destructive statement. Applying to the real database (`python .hooks/kit.py db migrate`) is Bắp Đại Ca's job.
8. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-plan <spec-path>` or `/bap-code`.
