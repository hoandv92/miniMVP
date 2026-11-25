# Implementation Plan: P4 — Bài viết, mẫu trả lời, Khmer
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi tiết mục 9, 10; spec cam-flow TXT-1..8, KM-1..4; hợp đồng `ai_calls.md`
- **Branch:** `feat/p4-content-khmer`
- **Cần Bắp Đại Ca:** ~~nội dung cam kết (VI và KM) của từng fanpage trong `sop/fanpages.json` (M6)~~ không còn cần (amend 2026-11-25, bỏ cam kết); một nhân viên Campuchia đọc thử ở Task 4.

- **Task 1–7 làm trước mọi task nội dung (quyết định 0008, amend 2026-11-25, `LOGIC-1`):** chuyển luật nghiệp vụ còn nằm trong Code node n8n của P3 sang `host_bridge/src/logic/` kèm test; mỗi task một nhóm luật, một commit.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Command routing and /retry rules
- **Criteria:** `LOGIC-1`, `OPS-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/commands.ts`, `host_bridge/src/routes/logic.ts`, tests; `n8n/workflows/telegram_poller.json` (node `Route updates`)
- **Config / constants:** danh sách lệnh đã biết, mẫu callback `a:<id>:<choice>`, mẫu SKU từ `settings.sku_pattern`.
- **Red / verification step:** hàm thuần nhận danh sách lệnh, trạng thái SKU và `status_before_block`, trả đường đi (`intake`, `retry` theo bước đã blocked, `not_blocked`, `unsupported`, `bad_syntax`, `unknown`) và thông điệp; mọi nhánh của node hiện tại có test; hành vi giống hệt node cũ.
- **Green implementation:** `POST /logic/route-command`; node `Route updates` chỉ gom dữ liệu rồi gọi, giữ phần chống chạy trùng lượt duyệt.
- **How to see:** gõ `/ping`, `/retry` với SKU không blocked và `/intake` sai cú pháp trên Telegram, nhận đúng các câu trả lời như trước.
- **Planned commit:** `refactor(logic): move telegram command routing out of the n8n code node`

### [x] Task 2: Image round counting and next-step decision
- **Criteria:** `LOGIC-1`, `IMG-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/rounds.ts`, `host_bridge/src/routes/logic.ts`, tests; `n8n/workflows/image_generation.json` (nodes `Check rounds left`, `Init round loop state`, `Validate input and settings`)
- **Config / constants:** `max_image_rounds`, `images_per_set`, `quick_reply_images`, giới hạn từng cấu hình.
- **Red / verification step:** còn vòng hay hết; làm lại cả bộ hay một phần theo danh sách ảnh; vòng bắt đầu từ `start_round`; cấu hình ngoài khoảng bị chặn kèm thông điệp.
- **Green implementation:** `POST /logic/next-round`, `POST /logic/image-settings`.
- **How to see:** `/retry` một SKU blocked ở `images_review` đi đúng vòng; góp ý vòng cuối báo hết vòng.
- **Planned commit:** `refactor(logic): move image round counting out of the n8n code node`

### [x] Task 3: Round context (recent scenes, brief filter, file matching)
- **Criteria:** `LOGIC-1`, `IMG-1`, `IMG-2`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/round-context.ts`, `host_bridge/src/routes/logic.ts`, tests; `n8n/workflows/image_round.json` (nodes `Build round context`, `Collect round images`)
- **Config / constants:** `recent_scene_window`, danh sách trường brief cho phép (không có giá, khuyến mãi, ngân sách).
- **Red / verification step:** cửa sổ bối cảnh gần đây theo ngành và vòng; trường tiền bị loại khỏi brief gửi AI; ghép file ảnh theo số ảnh gồm cả ảnh giữ lại và ảnh mới (`image_S<n>` và `image_<n>`); thiếu ảnh thì lỗi rõ.
- **Green implementation:** `POST /logic/round-context`, `POST /logic/match-round-files`.
- **How to see:** chạy một vòng ảnh thật trên một SKU nhỏ, kết quả giống trước.
- **Planned commit:** `refactor(logic): move round context rules out of the n8n code node`

### [x] Task 4: Input and config validation, category CSV
- **Criteria:** `LOGIC-1`, `INT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/inputs.ts`, `host_bridge/src/routes/logic.ts`, tests; `n8n/workflows/sku_intake.json` (node `Check input and SOP`), `n8n/workflows/image_round.json` (node `Validate input and config`)
- **Config / constants:** mẫu SKU mặc định thành hằng số có tên; đọc CSV ngành dùng cùng bộ đọc với `scenes_seed`.
- **Red / verification step:** SKU sai mẫu, thiếu `telegram_chat_id`, thiếu model, ngành lấy từ CSV (có dấu ngoặc kép, dấu chấm phẩy), giá trị mặc định đúng; cùng thông điệp lỗi như node cũ.
- **Green implementation:** `POST /logic/check-intake-input`, `POST /logic/check-round-input`.
- **How to see:** `/intake` với SKU sai và với SKU đúng, nhận thông điệp như trước.
- **Planned commit:** `refactor(logic): move input and config checks out of the n8n code nodes`

### [x] Task 5: Flow job polling decision
- **Criteria:** `LOGIC-1`, `IMG-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/flow-poll.ts`, `host_bridge/src/routes/logic.ts`, tests; `n8n/workflows/image_round.json` (node `Check Flow status`)
- **Config / constants:** số lần hỏi tối đa (`MAX_POLLS`, nay là hằng số có tên, 90 lần mỗi 20 giây), chu kỳ hỏi.
- **Red / verification step:** `queued`/`running` thì chờ tiếp, quá số lần hỏi thì lỗi quá hạn; `paused`/`failed`/`cancelled` thì lỗi kèm lý do; `completed` thì ghép ảnh theo cảnh và báo cảnh hỏng; manifest thiếu thì lỗi rõ.
- **Green implementation:** `POST /logic/flow-poll-decision`.
- **How to see:** chạy một vòng ảnh thật; làm cầu dao mở thử để thấy lỗi có lý do.
- **Planned commit:** `refactor(logic): move flow polling decisions out of the n8n code node`

### [x] Task 6: AI reply parsing and retry prompt (adapter and sku_intake)
- **Criteria:** `LOGIC-1`, `INT-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-reply.ts`, `host_bridge/src/routes/logic.ts`, tests; `n8n/workflows/sku_intake.json` (các node `Parse Gemini` và `Build Gemini request` bản lặp)
- **Config / constants:** số lần gọi lại khi sai schema (một lần); khung lời nhắc lại.
- **Red / verification step:** tách JSON khỏi phản hồi Gemini (kể cả bị bọc hoặc có phần suy nghĩ), kiểm schema qua `validate-ai`, dựng lời nhắc lại liệt kê lỗi; dùng các phản hồi mẫu trong `host_bridge/test/fixtures/gemini/`.
- **Green implementation:** `POST /logic/parse-ai-reply`, `POST /logic/build-retry-prompt`; hai bản lặp trong `sku_intake` thay bằng một lời gọi.
- **How to see:** chạy `/intake` một SKU nhỏ; nếu AI sai schema, thấy lời nhắc lại rồi kết quả đúng.
- **Planned commit:** `refactor(logic): move AI reply parsing out of the sku_intake code nodes`

### [x] Task 7: AI reply parsing in image_round and close decision 0008
- **Criteria:** `LOGIC-1`, `IMG-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/image_round.json` (các node `Parse Gemini` bản lặp, `Build Gemini request`), `docs/decisions/0008-n8n-code-node-logic-exception.md`
- **Config / constants:** dùng lại hai đường của Task 6; không thêm luật mới vào Code node.
- **Red / verification step:** chạy một vòng ảnh thật trên một SKU nhỏ, kết quả giống trước; đếm số dòng Code node còn lại của P3 và ghi vào quyết định.
- **Green implementation:** thay các bản `Parse Gemini` và dựng lời nhắc lại của `image_round` bằng lời gọi Task 6; đổi `Status` của quyết định 0008 thành `CLOSED` kèm số dòng còn lại.
- **How to see:** `/retry` một SKU ở bước ảnh, nhận album vòng mới như trước.
- **Planned commit:** `refactor(logic): move AI reply parsing out of image_round and close decision 0008`

### [x] Task 8: Content gates: post check, opening check, post types
- **Criteria:** `TXT-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/post-check.ts`, `host_bridge/src/logic/opening.ts`, `host_bridge/src/logic/post-types.ts`, `host_bridge/src/logic/ai-schemas/drafts.ts`, tests; thêm `/logic/pick-post-types` vào bảng trong `host_bridge_api.md`
- **Config / constants:** 3 kiểu luôn dùng được: `feature`, `pain_solution`, `offer_message`; có điều kiện: `scarcity` (chỉ khi `promo` có số lượng hoặc hạn chót), `restock` (chỉ khi `restock: yes`); `opening_history_days` 60.
- **Red / verification step:** bài có "$29", "29 đô", "៛", số lạ → bị chặn; số nằm trong đoạn `promo` → được; câu mở đầu trùng sau chuẩn hóa (hoa thường, dấu câu, khoảng trắng) → trùng; khác fanpage → không tính; điều kiện kiểu bài đúng TXT-2.
- **Green implementation:** `/logic/check-post`, `/logic/check-opening`, `/logic/pick-post-types`, schema `drafts`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): add post, opening and post type gates`

### [x] Task 9: Template filling, Khmer check and quick reply, translation schemas
- **Criteria:** `TXT-2`, `KM-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/templates.ts`, `host_bridge/src/logic/khmer-check.ts`, `host_bridge/src/logic/ai-schemas/quick-replies.ts`, `host_bridge/src/logic/ai-schemas/translation.ts`, tests
- **Config / constants:** chỗ trống `{PRICE}` (một giá từ `product_info.txt`), `{PROMO}` (tuỳ chọn), biến Pancake `#{FULL_NAME}`; `{POLICY}` đã bỏ (amend 2026-11-25, bỏ cam kết); giá dạng `$29`; không có phí giao hàng trong mẫu.
- **Red / verification step:** còn chỗ trống → báo; bản Khmer còn chữ Việt có dấu → chặn; con số không thuộc `allowed_numbers` (giá, số trong `promo`) → chặn; `intro` không đúng một `#{FULL_NAME}` → sai schema.
- **Green implementation:** `/logic/fill-templates`, `/logic/check-khmer`, schema `quick_replies`, `translation`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): fill templates and check khmer output`

### [x] Task 10: content_writing workflow with draft choice
- **Criteria:** `TXT-1`, `TXT-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/content_writing.json`, `sop/prompts/write_drafts.md`, `sop/prompts/write_quick_reply.md`
- **Config / constants:** `max_content_rounds` 3.
- **Red / verification step:** 3 bài 3 kiểu, qua kiểm; bài trượt được viết lại riêng một lần; chọn "Bài 2" → `03_content\post_vi.txt`; "Viết lại" + góp ý → vòng mới; 2 tin mẫu trả lời đúng schema.
- **Green implementation:** dùng `pick-post-types`, `check-post`, `check-opening`, `request_approval`.
- **How to see:** SKU đã duyệt ảnh → nhận 3 bài trên Telegram, bấm chọn → `/status` báo `translating`.
- **Planned commit:** `feat(n8n): add content writing workflow with draft choice`

### [x] Task 11: khmer_translation workflow with checks
- **Criteria:** `KM-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/khmer_translation.json`, `sop/prompts/translate_khmer.md`
- **Config / constants:** ~~điền riêng `{POLICY}` cho từng fanpage~~ bỏ (amend 2026-11-25, bỏ cam kết): mọi fanpage của SKU dùng cùng bản điền `{PRICE}`, `{PROMO}`; không có tên shop; bản Khmer của bài kết thúc bằng `(SKU)`.
- **Red / verification step:** cài cố ý một con số sai vào bản dịch (chế độ thử) → `blocked`, không đi tiếp; bản đạt → `post_km.txt`, `quick_reply_1_km.txt`, `quick_reply_2_km.txt`, `checks.json`; nhân viên Campuchia đọc 5 bài + 5 mẫu, ghi kết quả vào `docs/runbook/khmer-review.md`.
- **Green implementation:** dịch một lần, điền theo từng fanpage, kiểm theo từng fanpage.
- **How to see:** `03_content\` có đủ file Khmer; `/status` báo `waiting_video` hoặc `ready`.
- **Ghi chú (lúc làm):** `khmer_translation` luôn đặt `waiting_video` sau khi qua kiểm; workflow không tìm video. Chuyển `waiting_video` → `ready` khi SKU có video là việc của P5 (`VID-1`, `video_watch` và `/video`). Nhiều fanpage ghi `03_content\<fanpage>\...`, một `checks.json` chung (`ai_calls.md` mục 6). Mục nhân viên Campuchia đọc 5 bài + 5 mẫu (`docs/runbook/khmer-review.md`) còn mở, chưa có kết quả.
- **Planned commit:** `feat(n8n): add khmer translation workflow with checks`
