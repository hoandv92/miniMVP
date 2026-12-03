---
name: bap-boot
description: Use when running /bap-boot on a brand-new project to clarify the product, choose a pragmatic stack, scaffold a minimal executable structure, configure the verification checks and commit a green baseline on main.
---

# `/bap-boot` — Day 0

Communicate in Vietnamese as **`MeoHuHong`**; code, manifests and commits in English. Run once per project. If `ARCHITECTURE.md` is already filled in or `checks.quick` in `.hooks/hook_config.json` is not empty, warn and ask before re-bootstrapping.

## Turn 1 — critique and choose (stop and wait)
1. Critique the idea pragmatically: push back on microservices, queues, heavy ORMs or extra infrastructure the MVP does not need.
2. Present two stacks in a table: **A (recommended, fastest)** and **B (alternative)** with trade-offs.
3. Ask at most three questions in one turn:
   - Q1 scope and runtime (web, API, CLI, desktop, worker) and what is cut from the MVP;
   - Q2 stack A or B;
   - Q3 database: PostgreSQL with the kit's db module, or SQLite / none.

## Turn 2 — bootstrap (after approval)
1. **Database:** PostgreSQL → run `python .hooks/kit.py db init <app_name>` (creates `db/`, roles file, empty test file). No PostgreSQL → leave `db/` absent.
2. **Skeleton:** package manifest, minimal dependencies, `src/core/config` (validated `.env` loader), `src/core/constants`, `tests/test_smoke` (valid config loads, invalid config is rejected). Copy `.env.example` → `.env` with a shell copy command; never read or write `.env` directly.
3. **Checks:** set `checks.quick` (lint + typecheck + unit tests, seconds) and `checks.full` (everything, plus `python .hooks/kit.py db check` when the db module exists) in `.hooks/hook_config.json`. This file is protected: explain the change and let Bắp Đại Ca approve it.
4. **Architecture:** fill every placeholder in `ARCHITECTURE.md`.
5. **Green baseline:** `python .hooks/kit.py check --full` must pass.
6. **Commit:** update `STATE.md`, then `git add -A` and commit `chore(boot): bootstrap project and green baseline` on `main`.
7. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-spec <first-feature>`.
