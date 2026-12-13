# Implementation Plan: P7 — Mẫu trả lời nhanh Pancake /SKU
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; spec cam-flow TXT-3, PB-5; hợp đồng `launch_meta_pancake.md`
- **Branch:** `feat/p7-pancake`
- **Cần Bắp Đại Ca trước:** M9 (lệnh mẫu gọi API Pancake đang dùng, **đã xóa token**; credential Pancake trong n8n).

> **Đã thay thế (kiểm 2026-12-13):** các task dưới đây không còn là việc tồn đọng. Việc thật đã làm trong `2026-12-09-p7-pancake-plan.md` (11/11); `PCK-1` đã `[x]`. Không đánh dấu `[x]` để giữ lịch sử.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: Contract check for Pancake from the sample command
- **Criteria:** `PCK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/contracts/launch_meta_pancake.md` (dòng Pancake trong "Đã kiểm")
- **Config / constants:** không lưu token vào tài liệu hay repo.
- **Red / verification step:** từ lệnh mẫu: cách tìm mẫu theo phím tắt, tải ảnh lên kho ảnh, tạo mẫu nhiều phần (ảnh, tin, tin), gắn thẻ. Thử từng lệnh đọc (không ghi) bằng credential trong n8n.
- **Green implementation:** chỉ tài liệu.
- **How to see:** mục "Đã kiểm" có dòng Pancake.
- **Planned commit:** `docs(contracts): verify pancake quick reply endpoints`

### [ ] Task 2: launch_runner part 3: Pancake /SKU quick reply
- **Criteria:** `PCK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** cập nhật `n8n/workflows/launch_runner.json`
- **Config / constants:** `pancake_dry_run`; `quick_reply_images` (5–6); thẻ `TEST`.
- **Red / verification step:** phím tắt = SKU đã có (do ai tạo cũng vậy) → dừng, báo, không ghi đè; dry run đúng tham số; thật: mẫu có 3 phần đúng thứ tự (ảnh → giới thiệu → giá + CTA; không còn đoạn cam kết cố định, amend 2026-11-25), thẻ TEST; chạy lại → không tạo thêm.
- **Green implementation:** bước 7 của hợp đồng lên sóng; mỗi SKU mỗi fanpage một lần.
- **How to see:** trên Pancake gõ `/T0001` → thấy mẫu đủ 3 phần, có thẻ TEST.
- **Planned commit:** `feat(n8n): add pancake quick reply to launch runner`
