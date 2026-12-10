# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-10 14:30` (`/bap-start`)
- **Active Branch:** `feat/p7-pancake`
- **Current Phase:** `REVIEW_FIXES` (P7 Pancake 8/8 task xong, cổng thật đạt 2026-12-10; còn sửa theo `/bap-review`; P6 Task 24 vẫn chờ Bắp Đại Ca)
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-10: PCK-1, ADS-1 sửa, ADS-3 thêm; trước đó 2026-12-04: FLW-3, IMG-2, FLW-9, INT-3)
- **Active Plan File:** `docs/plans/2026-12-09-p7-pancake-plan.md` (P7, 11 task: Task 9–11 ghi lại phần đã làm ngoài plan, amend 2026-12-10)
- **Task Progress:** `11/11` (P6 dừng ở 23/24: Task 24 cổng thật chưa làm, plan `docs/plans/2026-11-27-p6-ads-plan.md`)
- **Last Commit:** `fix(pancake): refuse a settings answer that would shrink the saved template list` (`0bbd541`, chưa push)

## Next Action
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2`, `/bap-code 3` làm trước. P6 Task 24 chỉ khi Bắp Đại Ca tự đặt `meta_dry_run = false`.

## Open items
- Ô camp 8 (H027) và 11 (H0414) kẹt `reserved` lúc 13:15/13:18 chưa rõ nguyên nhân; lần chạy thử sau đó đúng. Đã dọn về `dry_run`. Mark camp slot giờ báo lỗi khi 0 dòng (`launch_runner`, nhánh `fix/slot-mark-zero-rows`).
- `skus.schedule_mode`: đã xoá giá trị cũ của H0807, H0414, H0376, H027 (2026-12-09). H0417 đang `now` (lượt chạy thật), giữ nguyên.
- `meta_dry_run` và `pancake_dry_run` đang là **`false`** trong n8n (Bắp Đại Ca đặt cho cổng thật 2026-12-10, để nguyên). Mọi SKU tới giờ ô sẽ đăng và tạo camp thật. Chỉ Bắp Đại Ca đổi.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Meta: token System User ở credential `meta_system_user`; token Page chỉ ở `meta_page_post`.
- H0414: 4 file dry run ở `D:\camflow\sku\H0414\04_launch\`; chưa gửi gì lên Meta/Pancake (P7).
- Review 2026-12-10 (`/bap-review`: CẦN SỬA) đã xử lý: A1, A2 sửa (`/bap-fix`), B1 ghi runbook (hai cờ đi cùng nhau), B2 chấp nhận, nhóm C tài liệu và chữ cũ sửa. **Còn mở (chưa làm, không gấp):** hằng số tiền tố cấm `fb` trong `pancake.ts` (plan Task 2); `IMAGE_EXTENSION` nhận `.webp` mà hợp đồng chỉ ghi png/jpeg/mp4; thân `build` gửi cả mảng mẫu, giới hạn 1 MB chưa đo; `page_code` đổi tên đầy đủ ở file thật `sop/fanpages.json` có thể làm camp cũ không khớp tên.
- Chrome: profile `D:\camflow-chrome-2`, port 9555; không đụng Chrome cổng 9229.

## Locked Decisions & Context Notes
- Amend 2026-12-03 (spec change log, merged): posts always go out at once, 3 min apart, no "next day" for posts (`SCH-2` replaces `SCH-1`); camps have their own queue: "Camp chạy ngay" (earliest camp slot after the post id) or "Camp 0:05 ngày mai" (next calendar day, 3 min apart); run 01 queues its camp automatically, `/post` runs NN >= 02 only via `/ads SKU` (`ADS-2`); one post = one ad set = one ad; mobile only; ad set names as ecom-flow; `contextual_multi_ads` off; no 23:59. P6 plan rewritten to 17 tasks.
- 2026-12-10 (ADR 0011–0013): token Meta người dùng dài hạn PostForMe, giá trị `OAuth <token>` (`docs/decisions/0011-meta-long-lived-user-token.md`); nút "Gửi tin nhắn" gắn lên bài hai lần (`0012-message-button-on-the-post.md`); thẻ TEST Pancake qua `type_id` (`0013-pancake-topic-via-type-id.md`).
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Stack (decisions 0001–0007): n8n 3.2.2 in Docker + `host_bridge` Node/TypeScript on Windows, loopback only; **no PostgreSQL**.
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests. Kit commands use the `bap-` prefix.
- `D:\camflow` is runtime data, outside the repo; never commit it.
- 2026-12-04: Agent không mở Settings (FLW-3); ảnh kiểm tỉ lệ `settings.image_aspect_ratio` = `1:1` (FLW-9), ảnh cũ 3:4 giữ nguyên; cột `key` settings không có khoảng trắng thừa.
<!-- PreCompact Checkpoint: 2026-12-10 13:22:31 | Branch: feat/p7-pancake | Commit: 5f0c7e2 -->
