# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-20 08:03` (`/steps`)
- **Active Branch:** `feat/p3-intake-images`
- **Current Phase:** `READY_TO_BUILD`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p3-intake-images-plan.md`
- **Task Progress:** `1/10`
- **Last Commit:** `docs(contracts): verify the gemini call contract and add response fixtures (Task 1)`

## Next Action
- `/code all` cho P3 (`feat/p3-intake-images`, 10 task). Task 2, 3, 4, 6, 7, 8 ch?y ngay ???c (TDD thu?n host_bridge). Task 1 (ph?n g?i th?t), 5, 9, 10 c?n M5 t? B?p ??i Ca: kh?a Gemini API trong credential n8n, `settings.gemini_model_text` / `gemini_model_vision`. Task 5 v? 10 c?n `sop/fanpages.json` th?t (M6) v? SKU th?t trong `inbox`.
- Open after P2: OPS-1 m?i xong m?t ph?n (l?nh `/retry`, `/pause`, `/resume`, `/resume_flow`, `/today` ? P8); `resume_failed` ch?a b?o ng??i d?ng; b?ng `approvals` ch?a c? vi?c d?n; poller ch?a l?c `from.id`; id Data Table v? `http://localhost:5678` ghi c?ng trong workflow (runbook `telegram.md`); `opc-bot-1` ?ang d?ng (B?p ??i Ca t? b?t l?i n?u c?n); bot Telegram d?ng chung token ? `.env` v? credential `telegram_bot`.
- Open after P1: `settings.flow_model` must be filled in n8n (empty -> 422 AGENT_MODEL_MISSING); validate-ai does not block prompts naming real people; /inspect YAGNI items not done; feature branch not pushed.
- Chrome: module profile `D:\camflow-chrome-2`, port 9555; do not touch the old tool's Chrome (port 9229).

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
