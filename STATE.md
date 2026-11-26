# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-26 09:48` (`/amend`)
- **Active Branch:** `exp/gemini-model-fallback` (merged into `feat/p4-content-khmer` by Task 22)
- **Current Phase:** `READY_TO_SHIP`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-11-25 — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-18-p4-content-khmer-plan.md`
- **Task Progress:** `19/22`
- **Last Commit:** `feat(gemini): read the fallback chain and timeouts from sop/gemini.json (Task 19)`

## Next Action
- `/code all` P4 Tasks 19–22 on `exp/gemini-model-fallback` (amend 2026-11-26 model dự phòng): sop/gemini.json, model on Telegram, similar openings, merge into P4 and run GF393. Before: Task 18 (inspect follow-ups, /SKU emotional voice): real run on GF393, then `/ship` P4. Before: `/code` P4 Task 17 (emotional voice for posts, amend 2026-11-25 giọng văn cảm xúc), then `/inspect`. Done before: Tasks 15–16 (Task 15: record the GF393 run of 2026-11-25 21:09, Khmer ok; Task 16: hook line without pronouns, Khmer full stop; amend 2026-11-25 câu hook). Earlier: Tasks 12–15 (amend 2026-11-25, content standard from `D:\TIEU_CHUAN_NOI_DUNG_BAI_DANG_FB_VA_PANCAKE.md`): short post gates (150–280 chars, 4–6 lines, 3–5 line-start emoji, sentence ≤ 18 words, clichés, first post in page structure of 4 lines), quick reply inspection sentence, Khmer keeps the post lines, then a real run on GF393. After that: Cambodian staff review (`docs/runbook/khmer-review.md`), then `/ship` P4 (typed by Bắp Đại Ca).
- Open items carried from the P3 review: copy the 2K rules into the contract (approve-round replaces `approved/` including `2k/`; hand-placed images have no 2K copy); lock `/telegram/send-media-group` `chat_id` to the configured chat; hard-coded values in workflows (fixed in Tasks 4–5 where they sit); Gemini error text does not tell a 503 overload from a 429 quota; 2K upscale failed twice on one image then passed, cause unknown (failed downloads are kept in the `2k_rejected` folder); 2K files can be large PNGs (up to ~11 MB), compress before posting; `settings.flow_model` must be filled in n8n; `validate-ai` does not block prompts naming real people.
- Gemini models in n8n settings are `gemini-3.5-flash` (3.8-flash was overloaded on 2026-11-25). Keys are in `GEMINI_API_KEYS` (several Google Cloud projects, risk accepted by Bắp Đại Ca).
- Chrome: module profile `D:\camflow-chrome-2`, port 9555; do not touch the old tool's Chrome (port 9229).
- Remote `origin` = https://github.com/hoandv92/miniMVP.git (`main` pushed through P3 on 2026-11-25).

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
<!-- PreCompact Checkpoint: 2026-11-25 19:24:06 | Branch: feat/p4-content-khmer | Commit: 534ea87 -->
