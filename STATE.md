# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-19 21:00` (`/pause`)
- **Active Branch:** `feat/p1-flow-module`
- **Current Phase:** `READY_TO_SHIP`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p1-flow-module-plan.md`
- **Task Progress:** `17/17` (Task 12 superseded by Task 18, amend 2026-11-19)
- **Last Commit:** `85db058 test(flow): record the back-to-back agent gate and the real 2k upscale`

## Next Action
- `/ship` for P1 (`feat/p1-flow-module`) only after Bắp Đại Ca approves the 2K image `D:\camflow\sku\H0358\02_images\approved\2k\image_1.jpg` (1536×2752) against `D:\camflow\sku\H0358\02_images\approved\image_1.jpg` (1K, from `round_12\image_TC06.jpg`). Before `/ship`: delete the test folder `D:\camflow\sku\H0358\02_images\approved\` (outside repo) if it is not part of the real round. P1 gates done: Task 18 (20/20 twice, back-to-back 20/20 with the rest counted from batch end) and FLW-8 real 2K (26 s, 1536×2752).
- Fixes after /inspect committed: `952985a` (switch rest from batch end), `ef54514` (upscale banner trips breaker), `eea5983` (plan path + STATE), `85db058` (runbook + contract + upscale comment).
- Open after P1: `settings.flow_model` must be filled in n8n (empty → 422 AGENT_MODEL_MISSING); validate-ai does not block prompts naming real people yet; /inspect YAGNI items not done (`promptStyle: "text"` untested; `host_bridge/scripts/flow-agent-trial.ts` 899 lines still in lint); branches not pushed.
- Chrome: module profile `D:\camflow-chrome-2`, port 9555; do not touch the old tool's Chrome (port 9229, PID 31972).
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
