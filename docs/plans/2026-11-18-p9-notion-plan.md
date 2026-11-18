# Implementation Plan: P9 — Bảng Notion (tùy chọn)
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi tiết mục 4
- **Branch:** `feat/p9-notion`
- **Cần Bắp Đại Ca trước:** M12 (workspace Notion một thành viên, integration, database `SKU Board` chia sẻ cho integration). Mời thêm nhân viên vào workspace miễn phí sẽ chạm giới hạn 1.000 khối.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: SKU Board sync
- **Criteria:** `NOT-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/notion_sync.json`
- **Config / constants:** ảnh đại diện ≤ 5 MiB (nén trước nếu lớn); API trung bình 3 yêu cầu/giây, chạy chậm lại khi bị 429.
- **Red / verification step:** đổi trạng thái SKU → thẻ Kanban đổi trong 1 phút; trang SKU có bài, 2 tin mẫu, góp ý; Notion chỉ hiển thị, sửa trên Notion không tác dụng.
- **Green implementation:** gọi từ các điểm đổi trạng thái hoặc quét mỗi phút.
- **How to see:** mở Notion → `SKU Board` dạng Kanban, thẻ có ảnh.
- **Planned commit:** `feat(n8n): sync sku board to notion`
