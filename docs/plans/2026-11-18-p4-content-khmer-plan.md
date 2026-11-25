# Implementation Plan: P4 — Bài viết, mẫu trả lời, Khmer
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi tiết mục 9, 10; spec cam-flow TXT-1..8, KM-1..4; hợp đồng `ai_calls.md`
- **Branch:** `feat/p4-content-khmer`
- **Cần Bắp Đại Ca:** nội dung cam kết (VI và KM) của từng fanpage trong `sop/fanpages.json` (M6); một nhân viên Campuchia đọc thử ở Task 4.

- **Làm trước mọi task dưới đây (quyết định 0008, 2026-11-25):** chuyển luật nghiệp vụ còn nằm trong Code node n8n của P3 sang `host_bridge/src/logic/` kèm test. Chạy `/amend` rồi `/steps` để thêm task này vào đầu plan.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: Content gates: post check, opening check, post types
- **Criteria:** `TXT-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/post-check.ts`, `host_bridge/src/logic/opening.ts`, `host_bridge/src/logic/post-types.ts`, `host_bridge/src/logic/ai-schemas/drafts.ts`, tests; thêm `/logic/pick-post-types` vào bảng trong `host_bridge_api.md`
- **Config / constants:** 3 kiểu luôn dùng được: `feature`, `pain_solution`, `offer_message`; có điều kiện: `scarcity` (chỉ khi `promo` có số lượng hoặc hạn chót), `restock` (chỉ khi `restock: yes`); `opening_history_days` 60.
- **Red / verification step:** bài có "$29", "29 đô", "៛", số lạ → bị chặn; số nằm trong đoạn `promo` → được; câu mở đầu trùng sau chuẩn hóa (hoa thường, dấu câu, khoảng trắng) → trùng; khác fanpage → không tính; điều kiện kiểu bài đúng TXT-2.
- **Green implementation:** `/logic/check-post`, `/logic/check-opening`, `/logic/pick-post-types`, schema `drafts`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): add post, opening and post type gates`

### [ ] Task 2: Template filling, Khmer check and quick reply, translation schemas
- **Criteria:** `TXT-2`, `KM-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/templates.ts`, `host_bridge/src/logic/khmer-check.ts`, `host_bridge/src/logic/ai-schemas/quick-replies.ts`, `host_bridge/src/logic/ai-schemas/translation.ts`, tests
- **Config / constants:** chỗ trống `{PRICE}`, `{PROMO}`, `{POLICY}`, `{SHOP}`, biến Pancake `#{FULL_NAME}`; giá dạng `$29`.
- **Red / verification step:** còn chỗ trống → báo; bản Khmer còn chữ Việt có dấu → chặn; con số không thuộc `allowed_numbers` (giá, số trong `promo`) → chặn; thiếu tên shop đúng fanpage → chặn; `intro` không đúng một `#{FULL_NAME}` → sai schema.
- **Green implementation:** `/logic/fill-templates`, `/logic/check-khmer`, schema `quick_replies`, `translation`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): fill templates and check khmer output`

### [ ] Task 3: content_writing workflow with draft choice
- **Criteria:** `TXT-1`, `TXT-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/content_writing.json`, `sop/prompts/write_drafts.md`, `sop/prompts/write_quick_reply.md`
- **Config / constants:** `max_content_rounds` 3.
- **Red / verification step:** 3 bài 3 kiểu, qua kiểm; bài trượt được viết lại riêng một lần; chọn "Bài 2" → `03_content\post_vi.txt`; "Viết lại" + góp ý → vòng mới; 2 tin mẫu trả lời đúng schema.
- **Green implementation:** dùng `pick-post-types`, `check-post`, `check-opening`, `request_approval`.
- **How to see:** SKU đã duyệt ảnh → nhận 3 bài trên Telegram, bấm chọn → `/status` báo `translating`.
- **Planned commit:** `feat(n8n): add content writing workflow with draft choice`

### [ ] Task 4: khmer_translation workflow with checks
- **Criteria:** `KM-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/khmer_translation.json`, `sop/prompts/translate_khmer.md`
- **Config / constants:** điền riêng `{SHOP}`, `{POLICY}` cho từng fanpage trong `fanpages` của SKU.
- **Red / verification step:** cài cố ý một con số sai vào bản dịch (chế độ thử) → `blocked`, không đi tiếp; bản đạt → `post_km.txt`, `quick_reply_1_km.txt`, `quick_reply_2_km.txt`, `checks.json`; nhân viên Campuchia đọc 5 bài + 5 mẫu, ghi kết quả vào `docs/runbook/khmer-review.md`.
- **Green implementation:** dịch một lần, điền theo từng fanpage, kiểm theo từng fanpage.
- **How to see:** `03_content\` có đủ file Khmer; `/status` báo `waiting_video` hoặc `ready`.
- **Planned commit:** `feat(n8n): add khmer translation workflow with checks`
