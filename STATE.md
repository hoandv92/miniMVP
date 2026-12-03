# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-03 09:28` (`/bap-pause`)
- **Active Branch:** `main` (work in `D:/Vibe Coding/miniMVP`; no Orca worktree branch)
- **Current Phase:** `IDLE`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-02; TSK-1, IMG-3, IMG-4, TXT-3, LCH-2, TSK-2 ticked)
- **Active Plan File:** none (independent-tasks plan 13/13 done; P6 ads plan `docs/plans/2026-11-27-p6-ads-plan.md` on hold)
- **Task Progress:** `-`
- **Last Commit:** `8c78101` (`main` = `origin/main`; merge `6e4b9f1` of `chore/bap-command-prefix`)

## Next Action
- `/bap-start`, then choose: P6 ads (needs Bắp Đại Ca's ad currency, time zone and message template) or the open items below.

## Open items
- `meta_dry_run` and `pancake_dry_run` are `true` in n8n. Only Bắp Đại Ca changes them. Nothing has posted live since 2026-11-27.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: post task 01 never clears in dry run (`launch.ts:1251`); `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Meta: System User token in n8n credential `meta_system_user`; Page token only in `meta_page_post`. Ads MCP studied, left out for now.
- Chrome: profile `D:\camflow-chrome-2`, port 9555. Do not touch the old tool's Chrome (port 9229).

## Locked Decisions & Context Notes
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Stack (decisions 0001–0006): n8n 3.x in Docker pinned to `3.2.2` + `host_bridge` Node/TypeScript on Windows; **no PostgreSQL**.
- host_bridge binds loopback only (decision 0007).
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests.
- Kit commands carry the `bap-` prefix (2026-12-03) so they never clash with built-in commands: `/steps`→`/bap-plan`, `/inspect`→`/bap-review`, `/cook`→`/bap-ship`, the rest `/bap-<old name>`. Restart Claude Code to load them.
- `D:\camflow` is runtime data, outside the repo; never commit it.
