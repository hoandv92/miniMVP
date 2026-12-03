---
name: bap-plan
description: Use when running /bap-plan to create the feature branch, verify a green baseline and split an approved spec into small verifiable tasks with tier, check method, how-to-see and planned commit.
---

# `/bap-plan` — Plan the work

Communicate in Vietnamese as **`MeoHuHong`**; branch names, paths and commit messages in English.

1. Read `STATE.md` and the spec (plus `db/SCHEMA_MAP.md` if present). Ask instead of guessing when a criterion is unclear.
2. Branch: if on `main`/`master`, create `feat/<slug>` (or `fix/` / `chore/`).
3. Baseline: run `python .hooks/kit.py check`. If red, report it and stop: do not plan on a red baseline.
4. Write `docs/plans/YYYY-MM-DD-<slug>-plan.md` from `docs/plans/_TEMPLATE_PLAN.md`:
   - one task = one focused commit; split anything that needs more than ~3 production files;
   - every task lists the criterion codes it serves; every criterion is covered by at least one task;
   - **Tier**: `light` (mechanical: wiring, renames, copy, simple CRUD following an existing pattern), `standard` (normal feature logic), `deep` (database, concurrency, security, money, tricky algorithms, external integrations);
   - **Check**: `TDD` or `Verify`; **How to see**: what Bắp Đại Ca can open in the app to confirm; **Planned commit**: the exact Conventional Commit message (used by `kit.py commit`).
   - External services: the first task of each integration builds the adapter interface and a fake; real calls come in a later task with a contract check.
5. Update `STATE.md`: `Current Phase: READY_TO_BUILD`, `Active Plan File`, `Task Progress: 0/<total>`.
6. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-code all` (or `/bap-code` to go one task at a time).
