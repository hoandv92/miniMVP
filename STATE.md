# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/ship`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-02` (`/amend`)
- **Active Branch:** `feat/independent-tasks` (from `fix/feedback-image-prefix`, which holds the P6 plan and the feedback parser fix, both unmerged)
- **Current Phase:** `AMENDED` (needs `/steps`)
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-02: TSK-1, IMG-3, IMG-4, TXT-3, LCH-2)
- **Active Plan File:** none yet for independent tasks (P6 plan `docs/plans/2026-11-27-p6-ads-plan.md` is on hold)
- **Task Progress:** `0/0` (plan to be written by `/steps`)
- **Last Commit:** `fix(logic): accept the word anh/hinh before the colon in image feedback` (dd8b0d5, branch fix/feedback-image-prefix)

## Next Action
- P5 is built and has run for real once: GF393 was posted on SteelMan as a Reel on 2026-11-27 (`https://www.facebook.com/reel/2202886183639873`, `post_history.post_id` = the video id). `/inspect` of P5 done; its fixes are committed (ed6db95). Gate deviation accepted by Bắp Đại Ca: only 1 SKU was posted for real; the 3-SKU "next day" run (0:05, 0:20, 0:35) and the network-cut `lookup` test are NOT done: do them at the start of P6 (see `docs/runbook/launch.md`). P5 shipped to main 2026-11-27 (a566ba5, pushed). P6 planned (`docs/plans/2026-11-27-p6-ads-plan.md`, 9 tasks; the deferred P5 gate is folded into Tasks 8–9). Next: `/code all` (Task 1 needs the ad accounts' VND/+07:00 facts, now recorded; still needs the ad accounts' currency/timezone and the message template text from Bắp Đại Ca).
- **Before shipping or leaving the machine:** `settings.meta_dry_run` is still `false` (only Bắp Đại Ca changes it): set it back to `true`; while `false`, any `reserved` slot posts for real. H018, GM300, H013 are `ready` again with their slots released; GF393 is `launching`.
- Ops: SKU H0372 was reset for a fresh `/intake H0372` (old work moved to `D:\camflow\backup\H0372_old_20261127`); `meta_dry_run` must be `true` unless Bắp Đại Ca switches it for a real run.
- Open P5 items: check the Reel shows the `post_km` description (the `lookup` matches by description); `ffprobe` check of a video before upload (GF393_03.mp4 was corrupt, `moov atom not found`); P6 must check whether the ad needs `object_story_id` or `video_id` (a Reel's id is the video id); `/status` does not show the slot time and post id (P8); `.mov` is refused for real runs; workflow builder scripts live in the scratchpad outside the repo (`build_launch_runner.py`, `build_video_watch.py`): move them into the repo; keep the workflow ids in the JSON files when rebuilding (a missing id makes `push.mjs` create a duplicate).
- Meta: System User token in n8n credential `meta_system_user` (Header Auth `Authorization: OAuth <token>`, domain `graph.facebook.com`), `settings.meta_app_id` set, `fanpages.json` holds the real Page ids (copy of the Pancake ids); fanpage golden_home has no ids yet. Page token lives only in the `meta_page_post` sub-workflow, which saves no execution data. Meta MCP (Ads MCP) was studied and deliberately left out of the project for now.
- Open P4 gate: a Cambodian reader checks 5 posts + 5 quick replies in `docs/runbook/khmer-review.md` (Khmer written by `flash-lite` needs a closer read). GF393's Khmer hook still has a pronoun.
- Gemini relay: fallback chain and timeouts in `sop/gemini.json`; every try is in the `attempts` field of `D:\camflow\logs\host_bridge-<date>.jsonl`. Known small items: a 400 on a fallback model stops the call; 500/502/504 do not make the relay leave a model; `formatPrice` shows 29.50 as $29.5; a Flow route test is timing-sensitive.
- Open items carried from P3: copy the 2K rules into the contract; lock `/telegram/send-media-group` `chat_id` to the configured chat; `settings.flow_model` must be filled in n8n; `validate-ai` does not block prompts naming real people.
- Chrome: module profile `D:\camflow-chrome-2`, port 9555; do not touch the old tool's Chrome (port 9229).
- Remote `origin` = https://github.com/hoandv92/miniMVP.git (`main` pushed through P4).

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
