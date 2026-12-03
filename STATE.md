# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-03 12:00` (`/bap-pause`)
- **Active Branch:** `chore/amend-ads-1` (spec amend, not merged; `main` 4233519 not pushed)
- **Current Phase:** `IDLE`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-03: ADS-1 amended, ADS-2 added; TSK-1, IMG-3, IMG-4, TXT-3, LCH-2, TSK-2 ticked)
- **Active Plan File:** none (independent-tasks plan 13/13 done; P6 ads plan `docs/plans/2026-11-27-p6-ads-plan.md` on hold)
- **Task Progress:** `-`
- **Last Commit:** `4233519` (state-only, NOT pushed; one commit ahead of `origin/main` `cde69c1`, the merge `b459d6a` of `fix/dry-run-post-lane`)

## Next Action
- `/bap-ship` the amend branch, then `/bap-plan docs/plans/2026-11-27-p6-ads-plan.md` to activate P6 on `feat/p6-ads`.

## Open items
- `meta_dry_run` and `pancake_dry_run` are `true` in n8n. Only Bắp Đại Ca changes them. Nothing has posted live since 2026-11-27.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Meta: System User token in n8n credential `meta_system_user`; Page token only in `meta_page_post`. Ads MCP studied, left out for now.
- Chrome: profile `D:\camflow-chrome-2`, port 9555. Do not touch the old tool's Chrome (port 9229).

## Locked Decisions & Context Notes
- Amend 2026-12-03 (spec change log, branch `chore/amend-ads-1`): posts always go out at once, 3 min apart, no "next day" for posts (`SCH-2` replaces `SCH-1`); camps have their own queue: "Camp chạy ngay" (earliest camp slot after the post id) or "Camp 0:05 ngày mai" (next calendar day, 3 min apart); run 01 queues its camp automatically, `/post` runs NN >= 02 only via `/ads SKU` (`ADS-2`); one post = one ad set = one ad; mobile only; ad set names as ecom-flow; `contextual_multi_ads` off; no 23:59. P6 plan rewritten to 16 tasks.
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Stack (decisions 0001–0006): n8n 3.x in Docker pinned to `3.2.2` + `host_bridge` Node/TypeScript on Windows; **no PostgreSQL**.
- host_bridge binds loopback only (decision 0007).
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests.
- Kit commands carry the `bap-` prefix (2026-12-03) so they never clash with built-in commands: `/steps`→`/bap-plan`, `/inspect`→`/bap-review`, `/cook`→`/bap-ship`, the rest `/bap-<old name>`. Restart Claude Code to load them.
- `D:\camflow` is runtime data, outside the repo; never commit it.
