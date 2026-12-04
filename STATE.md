# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-04 15:00` (`/bap-pause`)
- **Active Branch:** `feat/p6-ads`
- **Current Phase:** `BUILDING_P6` (Task 23 gate waiting on Bắp Đại Ca)
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-04: FLW-3, IMG-2, FLW-9 added; INT-3)
- **Active Plan File:** `docs/plans/2026-11-27-p6-ads-plan.md` (P6, 24 tasks; Phần F = Task 20–22 done, Task 23–24 gates)
- **Task Progress:** `22/24` (Task 23 dry-run gate in progress, Task 24 real gate not started)
- **Last Commit:** `f942e41 fix(logic): drop emoji variation selectors when comparing openings` (after `30b5d0c`, `f24c0b0`, `6c33e8c`, `7adb88e`)

## Next Action
- Bắp Đại Ca: gõ `/retry H0414` (bài viết đã sửa `f942e41`), rồi `/intake H027` (thử giá `abc` → bot hỏi lại, rồi Xác nhận) và `/retry H0807 ads 01`. Sau đó `/bap-start` và tiếp Task 23.

## Open items
- `meta_dry_run` and `pancake_dry_run` are `true` in n8n. Only Bắp Đại Ca changes them. Nothing has posted live since 2026-11-27.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Meta: System User token in n8n credential `meta_system_user`; Page token only in `meta_page_post`. Ads MCP studied, left out for now.
- Thiếu việc trong n8n: H0414 đã có 4 file dry run trong `D:\camflow\sku\H0414_launch\` (đúng, không gửi gì lên Meta/Pancake). Pancake chưa xây (P7).
- Chrome: profile `D:\camflow-chrome-2`, port 9555. Do not touch the old tool's Chrome (port 9229).

## Locked Decisions & Context Notes
- Amend 2026-12-03 (spec change log, merged): posts always go out at once, 3 min apart, no "next day" for posts (`SCH-2` replaces `SCH-1`); camps have their own queue: "Camp chạy ngay" (earliest camp slot after the post id) or "Camp 0:05 ngày mai" (next calendar day, 3 min apart); run 01 queues its camp automatically, `/post` runs NN >= 02 only via `/ads SKU` (`ADS-2`); one post = one ad set = one ad; mobile only; ad set names as ecom-flow; `contextual_multi_ads` off; no 23:59. P6 plan rewritten to 17 tasks.
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Stack (decisions 0001–0006): n8n 3.x in Docker pinned to `3.2.2` + `host_bridge` Node/TypeScript on Windows; **no PostgreSQL**.
- host_bridge binds loopback only (decision 0007).
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests.
- Kit commands carry the `bap-` prefix (2026-12-03) so they never clash with built-in commands: `/steps`→`/bap-plan`, `/inspect`→`/bap-review`, `/cook`→`/bap-ship`, the rest `/bap-<old name>`. Restart Claude Code to load them.
- `D:\camflow` is runtime data, outside the repo; never commit it.
<!-- PreCompact Checkpoint: 2026-12-04 10:50:25 | Branch: feat/p6-ads | Commit: e7b21c7 -->
- 2026-12-04 Flow: Flow đổi UI tỉ lệ thành menu; Settings và Agent settings không đồng bộ theo Project. Chế độ Agent không mở Settings (FLW-3, Task 20). Mọi ảnh được kiểm tỉ lệ `settings.image_aspect_ratio` = `1:1` (FLW-9, Task 21). Ảnh cũ 3:4 giữ nguyên.
- 2026-12-04 khóa settings: n8n phải không có khoảng trắng thừa trong cột `key`; `image_aspect_ratio` từng bị lỗi vì có dấu cách đầu (exec 114385).
- 2026-12-04 tiêu chuẩn so câu mở đầu: bỏ ký tự chọn kiểu emoji (`U+FE0F`) trước khi so, để `✂️` khớp `opening_line` (f942e41).
