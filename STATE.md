# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-20 10:30` (`/fix`)
- **Active Branch:** `feat/p3-intake-images`
- **Current Phase:** `READY_TO_SHIP`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p3-intake-images-plan.md`
- **Task Progress:** `10/10`
- **Last Commit:** `fix(intake): support analyzing retry and trim source image payload`

## Next Action
- Bật Billing (Tier 1) cho khóa `gemini_api` trong Google AI Studio (do gói Free của `gemini-3.8-flash` giới hạn 20 request/ngày, đã chạm trần ở execution `#5106`), sau đó gõ `/retry GF393`, `/retry H018` và `/intake GM300` trên Telegram để nghiệm thu P3 (3 SKU thật qua ≥ 2 vòng góp ý ra `02_images\approved\`), rồi chạy `/inspect` hoặc `/ship`.
- Gemini (Task 1): `gemini_model_text` và `gemini_model_vision` đều là `gemini-3.8-flash` (đã gọi thật). Khóa gói FREE nên hạn mức thấp, nên cân nhắc bật billing trước khi chạy thật nhiều SKU. `gemini-nano-banana-2.1` không dùng được cho phân tích ảnh (429, limit 0).
- Open after P2: OPS-1 mới xong một phần (lệnh `/retry`, `/pause`, `/resume`, `/resume_flow`, `/today` ở P8); `resume_failed` chưa báo người dùng; bảng `approvals` chưa có việc dọn; poller chưa lọc `from.id`; id Data Table và `http://localhost:5678` ghi cứng trong workflow (runbook `telegram.md`); `opc-bot-1` đang dừng (Bắp Đại Ca tự bật lại nếu cần); bot Telegram dùng chung token ở `.env` và credential `telegram_bot`.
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
- Writing files from PowerShell: never use `-Encoding ASCII` for text with Vietnamese (it turns letters into `?`); use the write_file/edit_file tools or UTF-8 without BOM.
<!-- PreCompact Checkpoint: 2026-11-19 16:28:54 | Branch: feat/p1-flow-module | Commit: 44e2922 -->
