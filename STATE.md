# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-09 14:35` (`/bap-code`)
- **Active Branch:** `feat/p6-ads`
- **Current Phase:** `BUILDING_P6` (Task 23 done; Task 24 real gate waits on Bắp Đại Ca)
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-04: FLW-3, IMG-2, FLW-9 added; INT-3)
- **Active Plan File:** `docs/plans/2026-11-27-p6-ads-plan.md` (P6, 24 tasks; Phần F = Task 20–22 done, Task 23–24 gates)
- **Task Progress:** `23/24` (Task 23 dry-run gate approved 2026-12-09; Task 24 real gate not started)
- **Last Commit:** `5dfff00 docs(runbook): record the p6 dry-run gate` (kit `302a77d`; code gần nhất `23065a0`)

## Next Action
- Lỗi riêng trước Task 24: `/bap-diagnose` ô camp 8 (H027) và 11 (H0414) vẫn `reserved` sau khi camp chạy thử (biên bản `docs/runbook/launch.md`); `/bap-fix` error_handler phải block task cả khi `Send alert` lỗi (H0417 kẹt `images_review`). Task 24 chỉ khi Bắp Đại Ca tự đặt `meta_dry_run = false`.

## Open items
- `skus.schedule_mode` còn giá trị cũ: H0807, H0414, H0376 `now`; H027 `tomorrow` (Bắp Đại Ca chưa quyết xoá hay giữ).
- `meta_dry_run` and `pancake_dry_run` are `true` in n8n. Only Bắp Đại Ca changes them. Nothing has posted live since 2026-11-27.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Meta: token System User ở credential `meta_system_user`; token Page chỉ ở `meta_page_post`.
- H0414: 4 file dry run ở `D:\camflow\sku\H0414\04_launch\`; chưa gửi gì lên Meta/Pancake (P7).
- Chrome: profile `D:\camflow-chrome-2`, port 9555; không đụng Chrome cổng 9229.

## Locked Decisions & Context Notes
- Amend 2026-12-03 (spec change log, merged): posts always go out at once, 3 min apart, no "next day" for posts (`SCH-2` replaces `SCH-1`); camps have their own queue: "Camp chạy ngay" (earliest camp slot after the post id) or "Camp 0:05 ngày mai" (next calendar day, 3 min apart); run 01 queues its camp automatically, `/post` runs NN >= 02 only via `/ads SKU` (`ADS-2`); one post = one ad set = one ad; mobile only; ad set names as ecom-flow; `contextual_multi_ads` off; no 23:59. P6 plan rewritten to 17 tasks.
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Stack (decisions 0001–0007): n8n 3.2.2 in Docker + `host_bridge` Node/TypeScript on Windows, loopback only; **no PostgreSQL**.
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests. Kit commands use the `bap-` prefix.
- `D:\camflow` is runtime data, outside the repo; never commit it.
- 2026-12-04 Flow: Agent không mở Settings (FLW-3); ảnh kiểm tỉ lệ `settings.image_aspect_ratio` = `1:1` (FLW-9). Ảnh cũ 3:4 giữ nguyên.
- 2026-12-04: cột `key` của settings không có khoảng trắng thừa; so câu mở đầu bỏ ký tự emoji (f942e41).
<!-- PreCompact Checkpoint: 2026-12-09 12:29:42 | Branch: feat/p6-ads | Commit: 8cc4c65 -->
