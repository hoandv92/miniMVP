# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-19 17:57` (`/steps`)
- **Active Branch:** `feat/p1-flow-module`
- **Current Phase:** `READY_TO_SHIP`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p1-flow-module-plan.md`
- **Task Progress:** `17/17` (Task 12 superseded by Task 18, amend 2026-11-19)
- **Last Commit:** `test(flow): record the agent 20-image reliability gate (Task 18)`

## Next Action
- P1 17/17. After /inspect (2026-11-19): fixes 952985a (switch rest from batch end) and ef54514 (upscale banner trips breaker) committed. Next: re-run the Agent 20-image gate with no wait outside the runner, then a real 2K upscale of 1 approved image (Bắp Đại Ca approved both), record in docs/runbook/flow-trial.md, then `/ship`.
- Experiment branches `exp/agent-json-batch`, `exp/restart-chrome-per-sku`, `exp/flow-agent-batch` are merged into `feat/p1-flow-module` (Task 13). Not pushed.
- Module Chrome profile now `D:\camflow-chrome-2` (port 9555, set by Bắp Đại Ca in `.env`); `D:\camflow-chrome` is flagged, do not reuse for Flow. Do not touch the older tool's Chrome (port 9229).
- Remote `origin` = https://github.com/hoandv92/miniMVP.git (`main` pushed through P0).

## Locked Decisions & Context Notes
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Flow mode (amend 2026-11-19): Agent Mode with JSON batches is the main path; spec `docs/specs/2026-11-18-mini-mvp.md` is `AMENDED`.
- Stack locked (decisions 0001–0006): n8n 3.x in Docker (pinned) + `host_bridge` Node + TypeScript (vitest) on Windows; **no PostgreSQL**, kit db module not installed. Do not propose alternatives without new evidence.
- `/boot` did not scaffold app code: `host_bridge` is scaffolded by P0 Task 1 (no extra app skeleton per HANDOFF).
- Gate: quick = host_bridge check; full = quick + `validate-workflows.mjs` + validator tests (`.hooks/hook_config.json`).
- n8n pinned to pre-release `3.2.2` (no 3.x stable on 2026-11-18); upgrade to 3.x stable when released and record a decision.
- host_bridge binds loopback only (decision 0007, enforced in `host_bridge/src/config.ts`).
- P1 Task 8 is the project gate: 20 real Flow runs, ≥ 95% complete, else stop the whole project and report to Bắp Đại Ca.
- Runtime data `D:\camflow` (inbox, sku created) is outside the repo; never commit it.
<!-- PreCompact Checkpoint: 2026-11-19 16:28:54 | Branch: feat/p1-flow-module | Commit: 44e2922 -->
