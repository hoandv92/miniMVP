# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-18 20:31`
- **Active Branch:** `chore/p0-foundation`
- **Current Phase:** `READY_TO_BUILD`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p0-foundation-plan.md`
- **Task Progress:** `1/9`
- **Last Commit:** `chore(bridge): scaffold host_bridge with validated config and health endpoint (Task 1)`

## Next Action
- `/code all` (or `/code` one task at a time). Task 1 needs M2 (`.env` filled by Bắp Đại Ca) — M1 tools verified 2026-11-18. Tasks 3 and 9 edit the protected `.hooks/hook_config.json`: ask Bắp Đại Ca first. Task 4–6 need M2b (n8n owner account, API key).

## Locked Decisions & Context Notes
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Stack locked (decisions 0001–0006): n8n 3.x in Docker (pinned) + `host_bridge` Node + TypeScript (vitest) on Windows; **no PostgreSQL**, kit db module not installed. Do not propose alternatives without new evidence.
- `/boot` did not scaffold app code: `host_bridge` is scaffolded by P0 Task 1 (no extra app skeleton per HANDOFF).
- Gate: `checks.quick` / `checks.full` are empty until P0 Task 3; `kit.py check --full` reports KHÔNG ĐẠT until then (passes only with `--allow-empty`).
- P1 Task 8 is the project gate: 20 real Flow runs, ≥ 95% complete, else stop the whole project and report to Bắp Đại Ca.
- Runtime data `D:\camflow` (inbox, sku created) is outside the repo; never commit it.
