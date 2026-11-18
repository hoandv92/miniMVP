# Implementation Plan: P3 — Nhập SKU, xác nhận thông tin, bộ ảnh
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi tiết mục 6, 9; hợp đồng `host_bridge_api.md`, `ai_calls.md`, `data_tables.md`
- **Branch:** `feat/p3-intake-images`
- **Cần Bắp Đại Ca trước:** M5 (credential Gemini), `sop/fanpages.json` điền thật (M6), 3 thư mục SKU thật trong `inbox`.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: Intake file operations and product info parser
- **Criteria:** `INT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/intake.ts`, `host_bridge/src/files/write.ts`, `host_bridge/src/logic/product-info.ts`, routes, tests
- **Config / constants:** bắt buộc `fanpages`, `sell_price_usd` (số dương); `promo` không chứa số tiền (`$`, `USD`, `៛`, `đ`, `VND`, số kèm "đô").
- **Red / verification step:** thiếu `inbox\A0123` → 404; đã có `sku\A0123` → 409; SKU sai dạng → 422; `product_info.txt` thiếu giá → lỗi rõ; khác ổ đĩa → chép đủ rồi mới xóa nguồn.
- **Green implementation:** `/files/intake`, `/files/write-json`, `/files/write-text`, `/logic/parse-product-info`.
- **How to see:** tạo `D:\camflow\inbox\T0001` có ảnh và `product_info.txt`, gọi intake → thư mục chuyển sang `sku\T0001\00_source`.
- **Planned commit:** `feat(bridge): add sku intake and product info parser`

### [ ] Task 2: Brief merge and AI output validation (brief schema)
- **Criteria:** `INT-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/brief.ts`, `host_bridge/src/logic/ai-schemas/brief.ts`, tests
- **Config / constants:** thứ tự ưu tiên `product_info` > `user_edits` > AI.
- **Red / verification step:** AI trả giá hoặc ký hiệu tiền → sai schema; `reference_images` không có trong `00_source` → sai; nguồn từng mục đúng.
- **Green implementation:** `/logic/merge-brief`, `/logic/validate-ai` cho schema `brief`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): merge brief sources and validate brief schema`

### [ ] Task 3: sku_intake workflow with info confirmation
- **Criteria:** `INT-1`, `INT-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `sop/prompts/analyze_product.md` (rà, chỉnh nếu cần)
- **Config / constants:** `gemini_model_vision`; tối đa 8 ảnh gửi AI.
- **Red / verification step:** `/intake A0123` → `skus` có dòng; AI phân tích; Telegram gửi bảng đề xuất; "Sửa" với `colors: đen, bạc` → brief cập nhật; "Xác nhận" → `brief.json` và `01_analysis\reference\` có 2–3 ảnh; SKU sang `images`.
- **Green implementation:** dùng `request_approval`; lỗi đi `error_handler`.
- **How to see:** trên Telegram gõ `/intake <SKU thật>` → nhận bảng đề xuất, bấm Xác nhận → `/status` báo `images`.
- **Planned commit:** `feat(n8n): add sku intake workflow with info confirmation`

### [ ] Task 4: Scene picking and scenes seed import
- **Criteria:** `IMG-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/scenes.ts`, test; `n8n/scripts/import-scenes.mjs` hoặc hướng dẫn nhập tay `sop/scenes_seed.csv`
- **Config / constants:** `n=5`, `explore_ratio=0.3`, `recent_scene_window=10`; có `seed`.
- **Red / verification step:** đúng tỉ lệ thắng/mới; bỏ bối cảnh vừa dùng; ngành ít bối cảnh thì lấy thêm bối cảnh chung (`categories` chứa `all`); cùng `seed` → cùng kết quả.
- **Green implementation:** `/logic/pick-scenes`; "từng thắng" = `wins > 0`, xếp theo `wins/uses`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): pick candidate scenes with explore ratio`

### [ ] Task 5: Round folders and script, scores schemas
- **Criteria:** `IMG-2`
- **Tier:** light
- **Check:** TDD
- **Files:** `host_bridge/src/files/rounds.ts`, `host_bridge/src/logic/ai-schemas/script.ts`, `host_bridge/src/logic/ai-schemas/scores.ts`, tests
- **Config / constants:** `images_per_set` 6; prompt ≤ 480 ký tự, một dòng, không `@`.
- **Red / verification step:** `prepare-round` chép đúng ảnh giữ lại; `approve-round` ghi đè `approved`; schema bắt prompt quá dài, có xuống dòng, `scene_id` ngoài danh sách.
- **Green implementation:** `/files/prepare-round`, `/files/approve-round`, schema `script`, `scores`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(bridge): add image round folders and script schemas`

### [ ] Task 6: image_generation workflow with review loop
- **Criteria:** `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/image_generation.json`, `sop/prompts/image_script.md`, `sop/prompts/score_images.md`
- **Config / constants:** `max_image_rounds` 3; hỏi `/flow/jobs/{id}` mỗi 20 giây; `quick_reply_images`.
- **Red / verification step:** vòng 1 đủ 6 ảnh → album Telegram + điểm; góp ý "2,4: …" → vòng 2 chỉ làm lại 2 và 4; quá 3 vòng → "cần làm tay"; ảnh tay trong `approved\` + `/retry` → đi tiếp; `scenes.uses`, `last_used_at` cập nhật; cầu dao Flow mở → SKU `blocked` với lý do rõ.
- **Green implementation:** dùng `pick-scenes`, `validate-ai`, `parse-feedback`, `request_approval`.
- **How to see:** 3 SKU thật đi qua ≥ 2 vòng góp ý, có `02_images\approved\` đủ ảnh.
- **Planned commit:** `feat(n8n): add image generation workflow with review loop`
