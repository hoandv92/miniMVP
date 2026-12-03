# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/start`, `/steps`, `/code`, `/fix`, `/tweak`, `/cook`, `/pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-03 09:09` (`/pause`)
- **Active Branch:** `main`
- **Current Phase:** `IDLE`
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-02; TSK-1, IMG-3, IMG-4, TXT-3, LCH-2, TSK-2 ticked)
- **Active Plan File:** none. Independent-tasks plan done 13/13. P6 ads plan `docs/plans/2026-11-27-p6-ads-plan.md` is on hold.
- **Task Progress:** `-`
- **Last Commit:** `e7ff84c` (`main` = `origin/main`)

## Next Action
- `/start`, then choose the next work: P6 ads (needs Bắp Đại Ca's ad currency, time zone and message template), or the open gates below.

## Open items (not blocking)
- **Meta dry run:** `meta_dry_run` and `pancake_dry_run` are `true` in n8n (read 2026-12-03). Only Bắp Đại Ca changes them. Leave them `true`.
- **Live Meta:** nothing has posted for real since 2026-11-27 (GF393 Reel `2202886183639873`). Dry-run run 02 and 03 are in `D:\camflow\sku\GF393\04_launch\`.
- **SKU H0372:** at `post-01` waiting for a video in `video\`. GF393: `launching`. H018, GM300, H013: `ready`.
- **Post 01 of GF393 not reposted** (no test of the "repost old post" path with a real run). Dry-run only.
- **Cổng P4 Khmer:** a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Translation at night falls back to `gemini-3.5-flash-lite` and can garble; translate in daytime.
- **From `/inspect` 2026-12-03:**
  - a post run that is queued in dry run never clears its post task 01 (`launch.ts:1251`); tell the user why it waits;
  - `/images` idea check (`image-set.ts:14`) is a regex that misses "2 đông" and "250k"; ideas do not go through `validate-ai`;
  - `/telegram/send-message` accepts any `chat_id` (same open item as `send-media-group`);
  - four routes `/logic/task-*` have no caller (remove, YAGNI);
  - a Huỷ hẳn on the default flow (lượt 01) is not run for real (only a unit test).
- **P5 open:** `ffprobe` check before upload (GF393_03.mp4 corrupt: `moov atom not found`); `.mov` refused for real runs; `/status` does not show slot time or post id (P8).
- **Meta:** System User token in n8n credential `meta_system_user`; Page token lives only in the `meta_page_post` sub-workflow (saves no execution data). Ads MCP studied and left out for now.
- **Gemini relay:** fallback chain in `sop/gemini.json`; each try in `attempts` of `D:\camflow\logs\host_bridge-<date>.jsonl`.
- **Chrome:** module profile `D:\camflow-chrome-2`, port 9555. Do not touch the old tool's Chrome (port 9229).

## Locked Decisions & Context Notes
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` as pure functions with tests; n8n Code nodes only reshape data (decision 0008).
- Stack locked (decisions 0001–0006): n8n 3.x in Docker (pinned to `3.2.2`) + `host_bridge` Node + TypeScript (vitest) on Windows; **no PostgreSQL**; kit db module not installed.
- host_bridge binds loopback only (decision 0007, `host_bridge/src/config.ts`).
- Gate: quick = `python .hooks/kit.py check`; full = quick + `validate-workflows.mjs` + validator tests (`.hooks/hook_config.json`).
- The `/ship` command is renamed `/cook` (Claude Code has a built-in `/ship`). Restart Claude Code to load it.
- Runtime data `D:\camflow` is outside the repo; never commit it.
- Writing files from PowerShell: never use `-Encoding ASCII` for Vietnamese text; use UTF-8 without BOM.
