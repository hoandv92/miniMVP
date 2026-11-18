# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-18 22:45` (`/ship`)
- **Active Branch:** `main`
- **Current Phase:** `IDLE`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** none (P0 shipped; next: `docs/plans/2026-11-18-p1-flow-module-plan.md`)
- **Task Progress:** `-`
- **Last Commit:** `chore(release): merge chore/p0-foundation`

## Next Action
- `/steps` for P1 (branch `feat/p1-flow-module`, plan `docs/plans/2026-11-18-p1-flow-module-plan.md`). P1 Task 4 and 8 need M3 (`/login_flow`).
- ENV-2 still unticked: Bắp Đại Ca signs out and back in, opens http://127.0.0.1:8790/health → `ok`; then tick `ENV-2` in the spec. Autostart task `camflow_host_bridge` is installed and running.
- No git remote `origin` yet: P0 is merged locally only, not pushed.
- Open `/inspect` suggestions (not blockers): push.mjs should match by name before creating; validator gaps (`={{ "literal" }}`, jsonHeaders, `connections: null`); wrapper `LogDir` hardcoded and Vietnamese comments in `infra/windows/*.ps1`; consider rotating `N8N_ENCRYPTION_KEY` if it was generated with `Get-Random`.

## Locked Decisions & Context Notes
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Stack locked (decisions 0001–0006): n8n 3.x in Docker (pinned) + `host_bridge` Node + TypeScript (vitest) on Windows; **no PostgreSQL**, kit db module not installed. Do not propose alternatives without new evidence.
- `/boot` did not scaffold app code: `host_bridge` is scaffolded by P0 Task 1 (no extra app skeleton per HANDOFF).
- Gate: quick = host_bridge check; full = quick + `validate-workflows.mjs` + validator tests (`.hooks/hook_config.json`).
- n8n pinned to pre-release `3.2.2` (no 3.x stable on 2026-11-18); upgrade to 3.x stable when released and record a decision.
- host_bridge binds loopback only (decision 0007, enforced in `host_bridge/src/config.ts`).
- P1 Task 8 is the project gate: 20 real Flow runs, ≥ 95% complete, else stop the whole project and report to Bắp Đại Ca.
- Runtime data `D:\camflow` (inbox, sku created) is outside the repo; never commit it.
