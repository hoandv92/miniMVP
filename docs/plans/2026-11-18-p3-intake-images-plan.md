# Implementation Plan: P3 — Nhập SKU, xác nhận thông tin, bộ ảnh
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi tiết mục 6, 9; hợp đồng `host_bridge_api.md`, `ai_calls.md`, `data_tables.md`
- **Branch:** `feat/p3-intake-images`
- **Cần Bắp Đại Ca trước:** M5 (credential Gemini trong n8n, `settings.gemini_model_text` / `gemini_model_vision`) cho Task 1 phần gọi thật, Task 5 và 9; `sop/fanpages.json` điền thật (M6); 3 thư mục SKU thật trong `inbox`, mỗi thư mục có `product_info.txt`. M5, M6 đã xong 2026-11-20; inbox có 6 SKU thô nhưng chưa có `product_info.txt`.
- **Rà plan 2026-11-20 (/steps):** thêm Task 1 (contract check Gemini, theo quy tắc "dịch vụ ngoài: task đầu là contract check" của roadmap) và tách Task cũ 1, 5, 6 vì chạm hơn 3 file production. Task 5 (cũ 3) thêm việc nối `/intake` vào `telegram_poller` (plan cũ quên). Tổng 10 task. Task 5, 9, 10 cần M5; Task 5 và 10 cần thêm SKU thật để kiểm.
- **Ghi chú từ inbox thật (2026-11-20):** thư mục SKU thô có cây thư mục con tên tiếng Việt và tiếng Trung, hàng trăm ảnh, `.zip`, `.srt`, `.txt`, video. Task 3 phải chuyển cả cây thư mục (tên không phải ASCII), không làm hỏng dữ liệu gốc; Task 4 chọn ảnh gửi AI theo giới hạn (tối đa 8 ảnh, thu nhỏ cạnh dài ≤ 1024) và `reference_images` là đường dẫn tương đối trong `00_source`.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Gemini contract check and response fixtures
- **Criteria:** `INT-2`, `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/contracts/ai_calls.md` (rà theo tài liệu Gemini hiện hành), `host_bridge/test/fixtures/gemini/*.json` (phản hồi mẫu đã che), `docs/runbook/gemini.md`
- **Config / constants:** `settings.gemini_model_text`, `settings.gemini_model_vision` (Bắp Đại Ca điền sau M5; không ghi cứng tên model); khóa API Gemini trong `GEMINI_API_KEYS` ở `.env` (relay `POST /gemini/generate`, amend 2026-11-20), không ghi cứng trong workflow.
- **Red / verification step:** Tra tài liệu Gemini hiện hành (đúng đường gọi từ n8n, cách gửi ảnh, `responseSchema`/JSON mode, định dạng lỗi và hạn mức) và ghi chênh lệch với `ai_calls.md`; một lần gọi thật qua node n8n với credential (sau M5) trả JSON đúng dạng; lưu phản hồi mẫu làm fixture.
- **Green implementation:** Cập nhật `ai_calls.md` nếu có chênh lệch; fixture dùng cho test schema ở Task 4 và 8; runbook ghi cách đổi model và cách xử lý hết hạn mức.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `docs(contracts): verify the gemini call contract and add response fixtures`

### [x] Task 2: Product info parser
- **Criteria:** `INT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/product-info.ts`, `host_bridge/src/routes/logic.ts` (thêm đường), tests
- **Config / constants:** bắt buộc `fanpages`, `sell_price_usd` (số dương); `promo` không chứa số tiền (`$`, `USD`, `៛`, `đ`, `VND`, số kèm "đô"); khóa fanpage hợp lệ lấy từ tham số truyền vào (khóa của `sop/fanpages.json`).
- **Red / verification step:** `product_info.txt` thiếu `fanpages` hoặc `sell_price_usd` → lỗi rõ; giá không phải số dương → lỗi; `promo` có số tiền → lỗi; dòng thừa/khóa lạ được giữ; lỗi luôn trả `errors` có `message_vi`/`action_vi` như `parse-edits`.
- **Green implementation:** `POST /logic/parse-product-info` theo hợp đồng.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): parse and validate product info files`

### [x] Task 3: Intake file operations
- **Criteria:** `INT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/intake.ts`, `host_bridge/src/files/write.ts`, `host_bridge/src/routes/files.ts`, tests
- **Config / constants:** thư mục `inbox`, `sku` dưới `CAMFLOW_DATA_ROOT` (đã có trong config); mẫu SKU từ `settings.sku_pattern`.
- **Red / verification step:** thiếu `inbox\A0123` → 404; đã có `sku\A0123` → 409; SKU sai dạng → 422; khác ổ đĩa → chép đủ rồi mới xóa nguồn (mất điện giữa chừng không mất ảnh); chuyển cả cây thư mục con, tên không phải ASCII (tiếng Việt, tiếng Trung); ghi JSON/text nguyên tử, chặn đường dẫn thoát khỏi thư mục SKU.
- **Green implementation:** `POST /files/intake`, `/files/write-json`, `/files/write-text` theo hợp đồng.
- **How to see:** tạo `D:\camflow\inbox\T0001` có ảnh và `product_info.txt`, gọi intake → thư mục chuyển sang `sku\T0001\00_source`.
- **Planned commit:** `feat(bridge): add sku intake and atomic file writes`

### [x] Task 4: Brief merge and brief schema validation
- **Criteria:** `INT-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/brief.ts`, `host_bridge/src/logic/ai-schemas/brief.ts`, `host_bridge/src/routes/logic.ts`, tests
- **Config / constants:** thứ tự ưu tiên `product_info` > `user_edits` > AI; `reference_images` phải có thật trong `00_source` (danh sách file truyền vào, đường dẫn tương đối).
- **Red / verification step:** AI trả giá hoặc ký hiệu tiền → sai schema; `reference_images` không có trong `00_source` → sai; `age_min` < `age_max` trong 13–65; nguồn từng mục (`product_info`/`user`/`ai`) đúng; dùng fixture Gemini của Task 1.
- **Green implementation:** `/logic/merge-brief`, `/logic/validate-ai` cho schema `brief` (khung chung để Task 8 thêm schema khác).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): merge brief sources and validate brief schema`

### [x] Task 5: sku_intake workflow with info confirmation
- **Criteria:** `INT-1`, `INT-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/workflows/telegram_poller.json` (nối lệnh `/intake`), `sop/prompts/analyze_product.md` (rà, chỉnh nếu cần)
- **Config / constants:** `gemini_model_vision`; tối đa 8 ảnh gửi AI.
- **Red / verification step:** `/intake A0123` → `skus` có dòng; AI phân tích; Telegram gửi bảng đề xuất; "Sửa" với `colors: đen, bạc` → brief cập nhật; "Xác nhận" → `brief.json` và `01_analysis\reference\` có 2–3 ảnh; SKU sang `images`; lệnh `/intake` sai cú pháp trả mẫu đúng; lỗi đi `error_handler` kèm `[sku=...]`.
- **Green implementation:** dùng `request_approval`; `parse-edits` cho nút Sửa; `error_handler` đã gắn.
- **How to see:** trên Telegram gõ `/intake <SKU thật>` → nhận bảng đề xuất, bấm Xác nhận → `/status` báo `images`.
- **Planned commit:** `feat(n8n): add sku intake workflow with info confirmation`

### [x] Task 6: Scene picking and scenes seed import
- **Criteria:** `IMG-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/scenes.ts`, `host_bridge/src/routes/logic.ts`, test; `n8n/scripts/import-scenes.mjs` hoặc hướng dẫn nhập tay `sop/scenes_seed.csv`
- **Config / constants:** `n=5`, `explore_ratio=0.3`, `recent_scene_window=10`; có `seed`.
- **Red / verification step:** đúng tỉ lệ thắng/mới; bỏ bối cảnh vừa dùng; ngành ít bối cảnh thì lấy thêm bối cảnh chung (`categories` chứa `all`); cùng `seed` → cùng kết quả.
- **Green implementation:** `/logic/pick-scenes`; "từng thắng" = `wins > 0`, xếp theo `wins/uses`; script nhập `scenes_seed.csv` vào bảng `scenes`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): pick candidate scenes with explore ratio`

### [x] Task 7: Round folders
- **Criteria:** `IMG-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/rounds.ts`, `host_bridge/src/routes/files.ts`, tests
- **Config / constants:** `images_per_set` 6.
- **Red / verification step:** `prepare-round` chép đúng ảnh giữ lại vào vòng mới; `approve-round` ghi đè `approved`, không để thiếu ảnh nếu mất điện giữa chừng; vòng không tồn tại → lỗi rõ.
- **Green implementation:** `/files/prepare-round`, `/files/approve-round`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(bridge): add image round folders`

### [x] Task 8: Script and scores schemas
- **Criteria:** `IMG-2`
- **Tier:** light
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/script.ts`, `host_bridge/src/logic/ai-schemas/scores.ts`, `host_bridge/src/logic/ai-schemas/index.ts`, tests
- **Config / constants:** prompt ≤ 480 ký tự, một dòng, không `@`; `images_per_set` 6.
- **Red / verification step:** schema bắt prompt quá dài, có xuống dòng, có `@`, `scene_id` ngoài danh sách; `scores` thiếu ảnh hoặc điểm ngoài thang; dùng fixture Gemini.
- **Green implementation:** thêm schema `script`, `scores` vào `/logic/validate-ai` (khung ở Task 4).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): validate image script and score schemas`

### [x] Task 9: image_round sub-workflow
- **Criteria:** `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/image_round.json`, `sop/prompts/image_script.md`, `sop/prompts/score_images.md`
- **Config / constants:** hỏi `/flow/jobs/{id}` mỗi 20 giây; `images_per_set`; `flow_model`, `flow_mode` từ settings; cầu dao Flow mở → lỗi có lý do.
- **Red / verification step:** một vòng: chọn bối cảnh (`pick-scenes`) → AI viết kịch bản → `validate-ai` → tạo job Flow → hỏi trạng thái → AI chấm điểm → trả danh sách ảnh và điểm; sai schema thì gọi lại một lần rồi `blocked`; `scenes.uses`, `last_used_at` cập nhật; Flow lỗi hoặc cầu dao mở → lỗi rõ cho orchestrator.
- **Green implementation:** sub-workflow nhận `sku, round, redo_images?, feedback?`; dùng `settings.flow_*`.
- **How to see:** chạy thử một SKU thật: 6 ảnh nằm trong `02_images\round_1\` kèm điểm trong log n8n.
- **Planned commit:** `feat(n8n): add image round sub-workflow`

### [x] Task 10: image_generation workflow with review loop
- **Criteria:** `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/image_generation.json`, `n8n/workflows/telegram_poller.json` (nối lệnh nếu cần)
- **Config / constants:** `max_image_rounds` 3; `quick_reply_images`.
- **Red / verification step:** vòng 1 đủ 6 ảnh → album Telegram + điểm; góp ý "2,4: …" → vòng 2 chỉ làm lại 2 và 4; quá 3 vòng → "cần làm tay"; ảnh tay trong `approved\` + `/retry` → đi tiếp; cầu dao Flow mở → SKU `blocked` với lý do rõ.
- **Green implementation:** dùng `image_round`, `request_approval`, `parse-feedback`, `prepare-round`, `approve-round`.
- **How to see:** 3 SKU thật đi qua ≥ 2 vòng góp ý, có `02_images\approved\` đủ ảnh.
- **Planned commit:** `feat(n8n): add image generation workflow with review loop`

### [x] Task 11: Gemini multi-key rotation relay (amend 2026-11-20)
- **Criteria:** `AI-1`, `INT-2`, `IMG-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/config.ts`, `.env.example`, `host_bridge/src/gemini/client.ts`, `host_bridge/src/routes/gemini.ts`, `host_bridge/src/server.ts`, `docs/runbook/gemini.md`, tests (`config.test.ts`, `gemini-client.test.ts`, `gemini-routes.test.ts`)
- **Config / constants:** `GEMINI_API_KEYS` (danh sách khóa `^AIza[0-9A-Za-z_-]{35}$` phân tách bằng dấu phẩy trong `.env`, khử trùng); thời gian cách ly: `429` hết ngày theo `retryDelay` của Google hoặc mặc định 6 giờ, `429` theo phút / `503` / timeout nghỉ 60 giây, `401`/`403` khóa sai bị khóa vĩnh viễn cho tới khi khởi động lại, `400`/`404` trả lỗi ngay không đổi khóa.
- **Red / verification step:** thiếu `GEMINI_API_KEYS` → `503 GEMINI_UNAVAILABLE`; 3 khóa giả xoay vòng tuần tự; khóa 1 bị `429` hết ngày và khóa 2 bị `503` → tự chuyển sang khóa 3 trả `200` trong cùng 1 yêu cầu; tất cả khóa cạn → `429 GEMINI_KEYS_EXHAUSTED` tiếng Việt; `404` sai tên model dừng ngay ở khóa đầu; `/health` trả `gemini: { configured, available }`; không rò bất kỳ chuỗi `AIza...` nào trong phản hồi, lỗi hay nhật ký.
- **Green implementation:** `POST /gemini/generate` nhận `{ model, contents, generationConfig, sku? }`, trả kết quả Gemini kèm `key_index` (chỉ số thứ tự `1..N`, không lộ khóa) và `usageMetadata`.
- **How to see:** gọi `GET http://127.0.0.1:8790/health` thấy `gemini: {"configured": N, "available": N}`.
- **Planned commit:** `feat(bridge): add multi-key gemini rotation relay`

### [x] Task 12: Switch P3 workflows to Gemini relay (amend 2026-11-20)
- **Criteria:** `AI-1`, `INT-2`, `IMG-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/workflows/image_round.json`, `n8n/workflows/telegram_poller.json`
- **Config / constants:** gọi `POST http://host.docker.internal:8790/gemini/generate` với credential `host_bridge_secret`; model vẫn đọc từ `settings.gemini_model_text` / `settings.gemini_model_vision`.
- **Red / verification step:** `sku_intake` (2 node) và `image_round` (4 node) gọi qua relay `host_bridge`, truyền `sku` để ghi request log; `/ping` trên Telegram hiển thị thêm trạng thái dàn khóa Gemini (`Khóa Gemini: N/M sẵn sàng`); `validate-workflows.mjs` đạt, cả 3 workflow được đẩy và `active: true` trên n8n.
- **Green implementation:** cập nhật 3 workflow JSON, đẩy lên n8n và kích hoạt.
- **How to see:** điền nhiều khóa vào `GEMINI_API_KEYS` trong `.env`, khởi động lại `camflow_host_bridge`, gõ `/ping` thấy số khóa sẵn sàng, gõ `/retry GF393` vượt qua khóa hết quota để nhận bảng đề xuất thông tin sản phẩm.
- **Planned commit:** `feat(n8n): route gemini calls through host_bridge key pool`
