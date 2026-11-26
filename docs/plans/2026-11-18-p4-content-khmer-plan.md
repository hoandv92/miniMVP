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

### [x] Task 12: Short post format gates (content standard)
- **Criteria:** `TXT-1` (amend 2026-11-25, tiêu chuẩn nội dung)
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/post-check.ts`, `host_bridge/src/logic/content-flow.ts`, `host_bridge/src/routes/logic.ts`, `host_bridge/test/logic-post-check.test.ts`, `host_bridge/test/logic-content-flow.test.ts`, `docs/contracts/host_bridge_api.md` (đầu vào mới của `/logic/check-post`), `docs/contracts/ai_calls.md` mục 4
- **Config / constants:** `POST_MIN_CHARS` 150, `POST_MAX_CHARS` 280 (bản tiếng Việt, không tính `(SKU)`); `POST_MIN_LINES` 4, `POST_MAX_LINES` 6 (dòng có chữ); `POST_MIN_EMOJI` 3, `POST_MAX_EMOJI` 5, emoji chỉ ở đầu dòng, không trùng; `POST_MAX_SENTENCE_WORDS` 18; `PAGE_FORMULA_LINES` 4 cho bài thứ nhất; danh sách từ sáo rỗng (`chất lượng cao`, `hoàn hảo`, `hoàn mỹ`, `đẳng cấp`, `thượng lưu`, `đỉnh cao`, `siêu phẩm`, `tốt nhất thị trường` (không chặn "tốt nhất" đứng riêng), `số 1`, `rẻ nhất`, `rẻ vô địch`); cụm kiểm hàng bị cấm trong bài (`kiểm hàng`, `kiểm tra hàng`, `đồng kiểm`); link (`http`, `www.`, tên miền) và lời xin bình luận số điện thoại (`bình luận`, `comment`, `cmt` cạnh `sđt`/`số điện thoại`) bị cấm.
- **Red / verification step:** bài 112 chữ một đoạn như GF393 → `POST_TOO_LONG` + `TOO_FEW_LINES`; bài 3 dòng, 7 dòng → chặn; 2 emoji, 6 emoji, emoji giữa dòng, emoji trùng → chặn; câu 19 chữ → chặn; "chất lượng cao", "siêu phẩm" → chặn; "kiểm tra hàng trước khi nhận" trong bài → chặn; link, "cmt sđt" → chặn; số `350` khi brief có `material: da 350g` do người ghi → được, khi trường đó do AI đề xuất → chặn; số của giá hay ngân sách → vẫn chặn; bài thứ nhất 5 dòng → `PAGE_FORMULA_LINES`; bài đạt chuẩn ở tài liệu tham chiếu (bỏ dòng cam kết) → qua.
- **Green implementation:** `checkPost(text, { promo, allowed_numbers, layout })`; `content-flow` lấy số được phép từ các trường brief có `source: "user"` (trừ `sell_price_usd`, `budget_vnd`) và đánh dấu bài thứ nhất `page_formula`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): check the short post format of the content standard`

### [x] Task 13: Writing SOP, prompts and quick reply wording
- **Criteria:** `TXT-1`, `TXT-2` (amend 2026-11-25, tiêu chuẩn nội dung)
- **Tier:** standard
- **Check:** TDD (phép kiểm mẫu trả lời), Verify (SOP, prompt)
- **Files:** `sop/writing_rules.md`, `sop/prompts/write_drafts.md`, `sop/prompts/write_quick_reply.md`, `sop/prompts/translate_khmer.md`, `host_bridge/src/logic/ai-schemas/quick-replies.ts`, `host_bridge/test/ai-quick-replies-schema.test.ts`
- **Config / constants:** cụm kiểm hàng bắt buộc ở `intro_vi` (`kiểm hàng` hoặc `kiểm tra hàng`); cụm cấm ở `offer_vi`: `chỉ còn`, `tiết kiệm`; xưng "em", gọi khách "anh/chị"; câu chốt giữ luật cũ (màu, chiều cao cân nặng, số điện thoại địa chỉ).
- **Red / verification step:** `intro_vi` thiếu câu kiểm hàng → sai schema; `offer_vi` có "giá chỉ còn {PRICE}" hoặc "tiết kiệm" → sai schema; SOP và prompt nêu khung bài ngắn, cấu trúc page cho bài thứ nhất, từ sáo rỗng, một lời mời nhắn tin, không cam kết và không kiểm hàng trong bài; prompt dịch giữ nguyên ngắt dòng và emoji.
- **Green implementation:** sửa schema `quick_replies` và 4 file SOP/prompt.
- **How to see:** mở `sop/writing_rules.md` thấy khung bài ngắn và danh sách từ cấm.
- **Planned commit:** `feat(sop): apply the content standard to the writing rules and prompts`

### [x] Task 14: Khmer line check and workflow wiring
- **Criteria:** `KM-1`, `TXT-1` (amend 2026-11-25, tiêu chuẩn nội dung)
- **Tier:** standard
- **Check:** TDD (phép kiểm), Verify (workflow)
- **Files:** `host_bridge/src/logic/khmer-check.ts`, `host_bridge/src/logic/khmer-flow.ts`, `host_bridge/test/logic-khmer-check.test.ts`, `n8n/workflows/content_writing.json`, `n8n/workflows/khmer_translation.json`, `n8n/scripts/test/workflows.test.mjs` nếu Code node đổi
- **Config / constants:** số dòng có chữ của `post_km` (không tính dòng `(SKU)`) bằng của `post_vi`; số được phép giống Task 12.
- **Red / verification step:** `post_km` gộp 4 dòng thành 1 → `KHMER_LINES_MISMATCH`; số `350` từ trường brief do người ghi → được ở bản Khmer; validate và test workflow đạt.
- **Green implementation:** `checkKhmer` nhận `post_vi_lines` (hoặc `post_vi`) và `allowed_numbers` mới; 2 workflow truyền brief và bài tiếng Việt vào các đường kiểm.
- **How to see:** không nhìn thấy được trước Task 15.
- **Planned commit:** `feat(logic): keep the post lines in the khmer check`

### [x] Task 15: Real run on GF393 with the content standard
- **Criteria:** `TXT-1`, `TXT-2`, `KM-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/khmer-review.md`
- **Config / constants:** không có.
- **Red / verification step:** đẩy 2 workflow, `/retry GF393` → 3 bài ngắn 4–6 dòng qua kiểm (bài 1 đúng 4 dòng) → Bắp Đại Ca chọn bài → tin giới thiệu có câu kiểm hàng, tin giá "giá chỉ $11" → bản Khmer cùng số dòng, `checks.json` `ok: true`; ghi số lần bài bị viết lại vì khung bài vào runbook (nếu bị chặn quá nhiều thì báo Bắp Đại Ca trước khi nới luật).
- **Green implementation:** không có code mới; chỉ ghi kết quả chạy thật.
- **How to see:** Telegram nhận 3 bài ngắn có emoji đầu dòng; `D:\camflow\sku\GF393\03_content\post_km.txt` kết thúc bằng `(GF393)`.
- **Planned commit:** `docs(runbook): record the content standard run on GF393`

### [x] Task 16: Hook line rules and Khmer full stop
- **Criteria:** `TXT-1`, `KM-1` (amend 2026-11-25, câu hook)
- **Tier:** standard
- **Check:** TDD (phép kiểm, đổi dấu), Verify (SOP, prompt, chạy thật)
- **Files:** `host_bridge/src/logic/post-check.ts`, `host_bridge/src/logic/khmer-flow.ts`, `host_bridge/test/logic-post-check.test.ts`, `host_bridge/test/logic-content-flow.test.ts`, `host_bridge/test/logic-khmer-flow.test.ts`, `sop/writing_rules.md`, `sop/prompts/write_drafts.md`, `sop/prompts/translate_khmer.md`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** `HOOK_PRONOUNS` (anh, chị, em, bạn, mình, tôi, chúng tôi, các bạn, nàng, chàng, quý khách); `HOOK_PRONOUN_EXCEPTIONS` (em bé, thân mình, chị em); `CJK_FULL_STOP` "。" → `KHMER_FULL_STOP` "។".
- **Red / verification step:** dòng 1 "Túi dáng hộp cùng anh dạo phố" → `HOOK_PRONOUN`; "Bình sữa cho em bé" → qua; đại từ ở dòng 4 → qua; bản dịch có "。" → đổi thành "។" trong `fill_body` của mọi fanpage; chạy thật `/retry GF393` (đặt lại về `content`) → 3 hook không đại từ, mỗi bài một góc.
- **Green implementation:** `checkPost` kiểm dòng 1; `khmerFanpageInputs` đổi dấu trước khi điền; SOP và prompt mô tả câu hook.
- **How to see:** Telegram nhận 3 bài mở bằng tên sản phẩm và một điểm nổi bật, không có "anh/chị/em" ở dòng đầu; `post_km.txt` chỉ có dấu "។".
- **Planned commit:** `feat(logic): check the hook line and fix the khmer full stop`

### [x] Task 17: Emotional voice for posts
- **Criteria:** `TXT-1`, `KM-1` (amend 2026-11-25, giọng văn cảm xúc)
- **Tier:** standard
- **Check:** TDD (brief viết bài), Verify (SOP, prompt, chạy thật)
- **Files:** `host_bridge/src/logic/content-flow.ts`, `host_bridge/test/logic-content-flow.test.ts`, `sop/writing_rules.md`, `sop/prompts/write_drafts.md`, `sop/prompts/translate_khmer.md`, `docs/contracts/ai_calls.md`
- **Config / constants:** `WRITING_BRIEF_KEYS` = brief cho AI trừ `shape`, `fragile_details`; 3 đòn bẩy cảm xúc mẫu (tự tin và được khen, tiện và nhẹ nhõm, tò mò muốn xem ngay); 2–3 bài mẫu ngành khác trong `writing_rules.md`, ghi rõ không chép.
- **Red / verification step:** `buildDraftsContext` không còn `shape`, `fragile_details` trong `brief_json` (các bước ảnh vẫn có); prompt viết bài mở bằng giọng văn, luật code kiểm gom một khối, độ dài prompt GF393 không vượt bản hiện tại (8.639 ký tự) quá 15%; chạy thật `/retry GF393` (đặt lại về `content`) → 3 bài qua kiểm, hook gợi cảm xúc, không chép cụm chữ của brief, ba đòn bẩy khác nhau.
- **Green implementation:** bộ lọc brief riêng cho bước viết; viết lại `writing_rules.md` phần bài đăng và `write_drafts.md`; `translate_khmer.md` dịch kiểu viết lại.
- **How to see:** Telegram nhận 3 bài đọc tự nhiên, mỗi bài một cảm xúc; so với bài GF393 lúc 23:02 bớt chữ kỹ thuật.
- **Planned commit:** `feat(sop): write posts in an emotional voice`

### [x] Task 18: Emotional voice for the /SKU quick replies and inspect follow-ups
- **Criteria:** `TXT-2`, `TXT-1`, `KM-1` (amend 2026-11-26, giọng văn cảm xúc cho mẫu `/SKU`; sửa sau `/inspect`)
- **Tier:** standard
- **Check:** TDD (số trong prompt, đại từ, emoji, SĐT, tin quá tải), Verify (prompt, hợp đồng, chạy thật)
- **Files:** `sop/prompts/write_quick_reply.md`, `sop/writing_rules.md`, `host_bridge/src/logic/content-flow.ts`, `host_bridge/src/logic/post-check.ts`, `host_bridge/src/gemini/client.ts`, tests, `docs/contracts/host_bridge_api.md`, `docs/contracts/ai_calls.md`
- **Config / constants:** ngoại lệ đại từ thêm `bạn đồng hành`, `một mình`, `phong cách anh`, `tiếng anh`; `{{allowed_numbers}}` chỉ còn dãy số.
- **Red / verification step:** `allowed_numbers` của prompt là "350; 2; 120" chứ không phải câu; "✔" và "✔️" là lặp; "Để lại SĐT dưới bài" bị chặn; tin quá tải đếm 2 khóa khi một khóa bị từ chối; test route gửi đủ trường mới; chạy thật `/retry GF393` → tin giới thiệu `/SKU` ấm áp, qua `validate-ai`, bản Khmer qua kiểm.
- **Green implementation:** prompt mẫu `/SKU` mới (commit 892fb6f) và các sửa sau `/inspect`.
- **How to see:** Telegram, sau khi chọn bài: `03_content\quick_reply_1_vi.txt` nói cảm giác thay vì thông số, vẫn có câu kiểm hàng.
- **Planned commit:** `fix(logic): apply the inspect follow-ups of the content standard`

### [x] Task 19: Gemini fallback chain and timeouts in sop/gemini.json
- **Criteria:** `AI-1` (amend 2026-11-26, model dự phòng)
- **Tier:** standard
- **Check:** TDD
- **Files:** `sop/gemini.json` (mới), `host_bridge/src/gemini/settings.ts` (mới), `host_bridge/src/gemini/client.ts`, `host_bridge/src/server.ts`, tests, `docs/contracts/host_bridge_api.md`, `docs/contracts/ai_calls.md`
- **Config / constants:** `sop/gemini.json`: `fallback_models` (mặc định `gemini-3.8-flash`, `gemini-3.5-flash-lite`), `call_timeout_ms` 45000, `image_call_timeout_ms` 75000, `model_pause_ms` 120000, `model_overload_hits` 2; schema zod có giới hạn; đọc mỗi lần gọi (cache theo thời điểm sửa file); file hỏng thì dùng giá trị đã đọc trước đó và ghi lỗi vào log, không dừng relay.
- **Red / verification step:** đổi `fallback_models` trong file → lần gọi sau dùng chuỗi mới, không khởi động lại; file sai schema → giữ cấu hình cũ, có dòng lỗi; giá trị ngoài giới hạn (timeout 0, quá 5 model) → bị từ chối; hằng số `DEFAULT_FALLBACK_MODELS` trong `client.ts` bỏ; giá trị mặc định khi thiếu file nằm ở `DEFAULT_GEMINI_SETTINGS` (`settings.ts`), có test bảo đảm khớp `sop/gemini.json`.
- **Green implementation:** `loadGeminiSettings(path)` + pool nhận cấu hình theo từng lần gọi.
- **How to see:** sửa `sop/gemini.json`, gõ `/retry` → dòng `attempts` trong `D:\camflow\logs\host_bridge-<ngày>.jsonl` theo chuỗi mới.
- **Planned commit:** `feat(gemini): read the fallback chain and timeouts from sop/gemini.json`

### [x] Task 20: Model name on the draft choice message
- **Criteria:** `AI-1` (amend 2026-11-26, model dự phòng)
- **Tier:** standard
- **Check:** TDD (parse-ai-reply trả model), Verify (workflow)
- **Files:** `host_bridge/src/logic/ai-reply.ts`, tests, `n8n/workflows/content_writing.json`, `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** không có.
- **Red / verification step:** `/logic/parse-ai-reply` trả `usage.model`; tin chọn bài ghi "Bài viết bằng model dự phòng <tên>" khi model khác `settings.gemini_model_text`, không ghi gì khi trùng.
- **Green implementation:** chép `model` từ thân relay vào `usage`; node `Build approval prompt` thêm một dòng.
- **How to see:** Telegram, tin có nút chọn bài.
- **Planned commit:** `feat(n8n): show the fallback model on the draft choice`

### [x] Task 21: Similar openings inside one round
- **Criteria:** `TXT-1` (amend 2026-11-26, mở bài trùng trong vòng)
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/opening.ts`, `host_bridge/src/logic/content-flow.ts`, tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** `ROUND_OPENING_MAX_OVERLAP` 0.6 (tỉ lệ chữ chung trên tập chữ của hai câu, sau chuẩn hóa).
- **Red / verification step:** "Chiếc túi khiến bộ đồ ngày thường trông có gu hẳn" và "Chiếc túi khiến bộ đồ ngày thường bỗng gọn gàng và có gu hơn hẳn" → bài sau `OPENING_SIMILAR_IN_ROUND`; ba câu mở khác góc → qua; chỉ bài sau bị chặn, bài trước giữ.
- **Green implementation:** `checkDrafts` so từng câu mở với các câu mở trước nó trong vòng.
- **How to see:** không nhìn thấy được trước Task 22.
- **Planned commit:** `feat(logic): stop similar openings inside one round`

### [x] Task 22: Merge the fallback experiment into P4 and run GF393
- **Criteria:** `AI-1`, `TXT-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** nhánh `exp/gemini-model-fallback` gộp vào `feat/p4-content-khmer`; `docs/runbook/khmer-review.md`
- **Config / constants:** không có.
- **Red / verification step:** gộp không xung đột, `check --full` đạt; đẩy `content_writing`; chạy thật `/retry GF393` → log có `attempts`, tin chọn bài ghi model nếu dự phòng, ba câu mở khác nhau; ghi kết quả ba lượt đo sáng 2026-11-26 và lượt này vào runbook.
- **Green implementation:** không có code mới.
- **How to see:** Telegram và log host_bridge.
- **Planned commit:** `docs(runbook): record the gemini fallback runs`

