# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-25 10:30` (`/ship`)
- **Active Branch:** `main`
- **Current Phase:** `IDLE`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-11-25 — do not run `/spec`)
- **Active Plan File:** none (P3 shipped)
- **Task Progress:** `-` (P3 12/12 shipped)
- **Last Commit:** `83d31aa chore(release): merge feat/p3-intake-images`

## Next Action
- Start P4 (`feat/p4-content-khmer`, plan `docs/plans/2026-11-18-p4-content-khmer-plan.md`). FIRST task, before any content task (decision 0008): move the business logic that still sits in n8n Code nodes into `host_bridge/src/logic/` with tests. Run `/amend` then `/steps`, or `/start` then `/steps`.
- Open items carried from the P3 review: copy 2K rules into the contract (approve-round replaces `approved/` including `2k/`; hand-placed images have no 2K copy); lock `/telegram/send-media-group` `chat_id` to the configured chat; hard-coded values in workflows (`max_total_bytes`, `MAX_POLLS`, default `sku_pattern`); Gemini error text does not tell a 503 overload from a 429 quota; 2K upscale failed twice on one image (timeout, unreadable file) then passed, cause unknown (failed downloads are kept in the `2k_rejected` folder); image 2K files can be large PNGs (up to ~11 MB) so compress before posting; `settings.flow_model` must be filled in n8n; `validate-ai` does not block prompts naming real people.
- Gemini models in n8n settings are `gemini-3.5-flash` (3.8-flash was overloaded on 2026-11-25). Keys are in `GEMINI_API_KEYS` (several Google Cloud projects, risk accepted by Bắp Đại Ca).
- Chrome: module profile `D:\camflow-chrome-2`, port 9555; do not touch the old tool's Chrome (port 9229).
- Remote `origin` = https://github.com/hoandv92/miniMVP.git (`main` pushed through P0 and not yet pushed for P1–P3 until this ship).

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
