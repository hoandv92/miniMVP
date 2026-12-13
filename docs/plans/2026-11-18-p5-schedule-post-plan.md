# Implementation Plan: P5 — Video, xếp lịch, đăng bài
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi tiết mục 6 (video), 8, 10 (PB-2, PB-6); hợp đồng `launch_meta_pancake.md`, `data_tables.md`
- **Branch:** `feat/p5-schedule-post`
- **Cần Bắp Đại Ca trước Task 5:** M7 (token System User trong credential n8n, quyền trên các fanpage), một fanpage hoặc bài thử được phép đăng.

> **Đã thay thế (kiểm 2026-12-13):** các task dưới đây không còn là việc tồn đọng. Việc thật đã làm trong `2026-11-26-p5-schedule-post-plan.md` (10/10); `VID-1`, `SCH-1`, `LCH-1` đã `[x]`; "Đăng ngày hôm sau" đã bỏ bởi `SCH-2` (xong). Không đánh dấu `[x]` để giữ lịch sử.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: Video discovery and Telegram video intake
- **Criteria:** `VID-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/video.ts`, test; cập nhật `n8n/workflows/telegram_poller.json`
- **Config / constants:** đuôi `.mp4`, `.mov`; giới hạn tải của bot 20 MB.
- **Red / verification step:** thứ tự `video\` → `00_source\` (đúng một file) → không có; nhiều file trong `00_source` → `multiple` kèm danh sách; video Telegram > 20 MB → trả lời hướng dẫn bỏ vào thư mục; ≤ 20 MB có chú thích SKU → lưu vào `video\`.
- **Green implementation:** `/files/find-video`; nhánh video trong poller.
- **How to see:** gửi một video nhỏ cho bot kèm chú thích `T0001` → file xuất hiện trong `sku\T0001\video\`.
- **Planned commit:** `feat(bridge): add video discovery and telegram video intake`

### [ ] Task 2: Schedule slot calculation
- **Criteria:** `SCH-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/schedule.ts`, test
- **Config / constants:** `start_time` 00:05, `interval_min` 15, `timezone` Asia/Phnom_Penh.
- **Red / verification step:** "ngày hôm sau" khi hôm sau trống → 00:05, 00:20, 00:35 cho 3 ô; đã có ô 00:05 → 00:20; "đăng ngay" → ô trống sớm nhất từ hiện tại, đúng mốc 15 phút; nhiều fanpage → mỗi fanpage một ô, hàng chờ chung; bấm lúc 23:58 → không lấy ô đã qua; ô quá hạn (máy tắt) → đăng bù cách nhau 15 phút từ lúc máy chạy lại, có cờ `late`.
- **Green implementation:** `/logic/schedule-slots` thuần, nhận `now` từ ngoài (không tự đọc đồng hồ).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): add schedule slot calculation`

### [ ] Task 3: Video gate and schedule choice step
- **Criteria:** `VID-1`, `SCH-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** cập nhật `n8n/workflows/khmer_translation.json` (nhánh cuối), `n8n/workflows/video_watch.json`
- **Config / constants:** `video_watch` chạy mỗi 10 phút cho SKU `waiting_video`; `/video A0123` kiểm ngay.
- **Red / verification step:** chưa có video → `waiting_video` + tin nhắc; có video → tóm tắt + nút "Đăng ngay"/"Đăng ngày hôm sau" kèm giờ dự kiến; bấm → ghi `schedule_slots` (đọc trước khi ghi) → `scheduled`.
- **Green implementation:** dùng `find-video`, `schedule-slots`, `request_approval`.
- **How to see:** SKU `ready` → bấm "Đăng ngày hôm sau" → `/status` thấy giờ 00:05 (hoặc ô kế tiếp).
- **Planned commit:** `feat(n8n): add video gate and schedule choice`

### [ ] Task 4: Contract check for Meta page posting
- **Criteria:** `LCH-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/contracts/launch_meta_pancake.md` (mục "Đã kiểm")
- **Config / constants:** phiên bản Graph API hiện hành.
- **Red / verification step:** tra tài liệu Meta bản hiện hành: tải video lên trang (kể cả tải nhiều phần), chờ xử lý, đăng bài kèm video, cách tìm lại bài vừa đăng để đối chiếu; múi giờ tài khoản quảng cáo. Ghi nguồn và ngày.
- **Green implementation:** chỉ cập nhật tài liệu, không code.
- **How to see:** mục "Đã kiểm" có đủ dòng cho phần đăng bài.
- **Planned commit:** `docs(contracts): verify meta page posting endpoints`

### [ ] Task 5: launch_runner part 1: due slots, video upload and post
- **Criteria:** `LCH-1`, `SCH-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/launch_runner.json`
- **Config / constants:** mỗi 1 phút; không chạy chồng; tôn trọng `launch_paused`; `meta_dry_run` (mặc định `true`).
- **Red / verification step:** dry run: ô tới giờ → `04_launch\dry_run_*.json` có đúng tham số, `outbound_actions` đúng khóa; bật thật (Bắp Đại Ca đồng ý) trên bài thử: 3 SKU "ngày hôm sau" lên đúng 0:05/0:20/0:35; ngắt mạng giữa lúc đăng rồi chạy lại → vẫn một bài (đối chiếu Meta trước khi thử lại); ghi `post_history`.
- **Green implementation:** theo thứ tự bước 1–2 của hợp đồng lên sóng; dừng ở bước lỗi.
- **How to see:** sáng hôm sau mở fanpage → bài lên đúng giờ, mỗi SKU một bài; Telegram có tin báo kèm mã bài.
- **Planned commit:** `feat(n8n): add launch runner for video upload and posting`
