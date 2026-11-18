# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** 2026-11-18 (`/boot`)
- **Active Branch:** `main`
- **Current Phase:** `IDLE` (bootstrapped, P0 not started)
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `None` (next: `docs/plans/2026-11-18-p0-foundation-plan.md`)
- **Task Progress:** `0/0`
- **Last Commit:** `chore(boot): bootstrap project and green baseline`

## Next Action
- `/steps` for P0 using the existing plan `docs/plans/2026-11-18-p0-foundation-plan.md` (branch `chore/p0-foundation`). Before `/code`: Bắp Đại Ca completes `docs/runbook/manual_steps.md` M1 (Node LTS, Git) and M2 (`.env`).

## Locked Decisions & Context Notes
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Stack locked (decisions 0001–0006): n8n 3.x in Docker (pinned) + `host_bridge` Node + TypeScript (vitest) on Windows; **no PostgreSQL**, kit db module not installed. Do not propose alternatives without new evidence.
- `/boot` did not scaffold app code: `host_bridge` is scaffolded by P0 Task 1 (no extra app skeleton per HANDOFF).
- Gate: `checks.quick` / `checks.full` are empty until P0 Task 3; `kit.py check --full` reports KHÔNG ĐẠT until then (passes only with `--allow-empty`).
- P1 Task 8 is the project gate: 20 real Flow runs, ≥ 95% complete, else stop the whole project and report to Bắp Đại Ca.
- Runtime data `D:\camflow` (inbox, sku created) is outside the repo; never commit it.
