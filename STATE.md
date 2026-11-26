# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-11-26 14:40` (`/steps`)
- **Active Branch:** `feat/p5-schedule-post`
- **Current Phase:** `READY_TO_BUILD`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-11-25 — do not run `/spec`)
- **Active Plan File:** `docs/plans/2026-11-26-p5-schedule-post-plan.md`
- **Task Progress:** `6/10`
- **Last Commit:** `docs(contracts): check the meta video upload and post endpoints (Task 6)` (95aa457)

## Next Action
- P4 shipped 2026-11-26 (main 52ab781, pushed). Open P4 gate: a Cambodian reader checks 5 posts + 5 quick replies in `docs/runbook/khmer-review.md` (Khmer written by `flash-lite` needs a closer read).
- 2026-11-26 fix merged: Khmer outputs written in Thai by `flash-lite` are now refused (WRONG_SCRIPT/NO_KHMER); GF393 re-translated in Khmer. The Khmer post has a typo ("ាបូប" for "កាបូប") and a pronoun in the hook: for the Cambodian reader.
- `/code all` for P5 (VID-1, SCH-1, LCH-1); needs the Meta credential in n8n before Task 8 and real videos before Task 10. Before: `/steps` for P5 (`feat/p5-schedule-post`: VID-1, SCH-1, LCH-1) per the roadmap.
- Gemini relay: fallback chain and timeouts in `sop/gemini.json`; every try is in the `attempts` field of `D:\camflow\logs\host_bridge-<date>.jsonl`. Known small items left from the review: a 400 on a fallback model stops the call; 500/502/504 do not make the relay leave a model; `formatPrice` shows 29.50 as $29.5; a Flow route test is timing-sensitive.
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
<!-- PreCompact Checkpoint: 2026-11-26 14:26:31 | Branch: feat/p5-schedule-post | Commit: b1ec94d -->
