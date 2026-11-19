# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-19 07:01` (`/steps`)
- **Active Branch:** `feat/p1-flow-module`
- **Current Phase:** `READY_TO_BUILD`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p1-flow-module-plan.md`
- **Task Progress:** `11/12` (Task 12 gate failed, see Next Action)
- **Last Commit:** `test(flow): run real flow smoke checks and refresh fixtures (Task 11)`

## Next Action
- **P1 GATE FAILED (2026-11-19):** Task 12 stopped at run 6 of 20 (5/20 completed, 25%). Flow answered `PUBLIC_ERROR_UNUSUAL_ACTIVITY` on the first Send of SKU H0359 (new Project, 3 uploads), the circuit breaker is OPEN (`D:\camflowlowreaker.json`) and Project `dc9639fd` is in `taint.json`. Per plan: STOP the whole project and report to Bắp Đại Ca; do not resume, do not patch to force a pass. Evidence: `docs/runbook/flow-trial.md` section "Cổng 20 lượt".
- Waiting for Bắp Đại Ca's decision (continue P1 with changes, rethink Flow, or stop). Only Bắp Đại Ca reopens the breaker (`/resume_flow`).
- Task 12 is NOT ticked in the plan on purpose.
- Remote `origin` = https://github.com/hoandv92/miniMVP.git (`main` pushed through P0; branch `feat/p1-flow-module` not pushed).
- Open `/inspect` suggestions from P0 (not blockers): push.mjs should match by name before creating; validator gaps; wrapper `LogDir` hardcoded; consider rotating `N8N_ENCRYPTION_KEY` if it was generated with `Get-Random`.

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
