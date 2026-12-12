# Implementation Plan: Bài viết AIDA nhìn ảnh và nút Sửa (việc 2)
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (`TXT-1` amend 2026-12-11, `TXT-4`)
- **Ý tưởng gốc:** `docs/ideas/2026-12-11-process-optimization.md` mục 3 (W1–W8; W9 để sau)
- **Branch:** `feat/writing-aida-edit`; Task 10–13 (amend 2026-12-12, `TXT-5`) trên `feat/writing-formula-v2`
- **Cần Bắp Đại Ca trước:** không. Task 8 cần một SKU thật đã xác nhận thông tin để chạy `/write`.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: AIDA post types
- **Criteria:** `TXT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/post-types.ts`, `host_bridge/src/logic/ai-schemas/drafts.ts`, test (`host_bridge/test/ai-drafts-schema.test.ts`, `host_bridge/test/logic-content-flow.test.ts`, `host_bridge/test/logic-routes.test.ts`); `docs/contracts/ai_calls.md` mục 4, `docs/contracts/host_bridge_api.md` (`/logic/pick-post-types`)
- **Config / constants:** `PostType` = `aida_curiosity`, `aida_pain`, `aida_result`; nhãn tiếng Việt "AIDA · tò mò", "AIDA · nỗi đau được giải", "AIDA · kết quả, được khen"; `POST_TYPES_PER_ROUND` = 3 giữ nguyên. Bỏ `feature`, `pain_solution`, `offer_message`, `scarcity`, `restock` và các hàm `promoHasScarcity`, `isRestock` nếu không còn ai gọi.
- **Red / verification step:** test: `pickPostTypes` luôn trả đúng 3 kiểu AIDA, không trùng, có hay không `promo`/`restock`; schema `drafts` nhận kiểu mới, từ chối kiểu cũ; route `/logic/pick-post-types` trả nhãn mới; `checkDrafts` vẫn bắt bài 1 đúng 4 dòng.
- **Green implementation:** đổi enum và nhãn, gỡ nhánh kiểu có điều kiện; hợp đồng ghi kiểu mới và ghi rõ khuyến mãi, hàng về lại nằm trong thân bài.
- **How to see:** không nhìn thấy được (test xanh, `python .hooks/kit.py check`).
- **Planned commit:** `feat(logic): three AIDA post types with different hooks`

### [x] Task 2: Writing rules and drafts prompt for AIDA and real details
- **Criteria:** `TXT-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `sop/writing_rules.md`, `sop/prompts/write_drafts.md`
- **Config / constants:** giữ 150–280 ký tự, 4–6 dòng, 3–5 emoji, 18 chữ mỗi câu, bài 1 đúng 4 dòng.
- **Red / verification step:** đọc lại: SOP có cấu trúc AIDA (dòng 1 hook, giữa Interest và Desire, cuối một lời mời nhắn tin), 3 góc hook theo `post_types`, luật "ít nhất 2 chi tiết thấy được trên ảnh, kèm lợi ích"; không còn câu "không chép nguyên cụm chữ" và "nói cảm giác thay tính năng"; prompt nói rõ ảnh đính kèm là ảnh thật của sản phẩm, chỉ tả điều thấy được hoặc có trong brief; khuyến mãi và hàng về lại chỉ khi có dữ liệu; `python .hooks/kit.py check` xanh.
- **Green implementation:** viết lại phần kiểu bài và giọng văn của SOP; thêm khối "Ảnh sản phẩm đính kèm" vào prompt.
- **How to see:** mở `sop/writing_rules.md` → thấy mục AIDA và luật chi tiết thật.
- **Planned commit:** `chore(sop): AIDA drafts that name real product details`

### [x] Task 3: Send the reference photos with every drafts request
- **Criteria:** `TXT-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/content_writing.json`, `n8n/data_tables/settings.rows.json`, `docs/contracts/data_tables.md` (`settings`), `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** `settings.write_max_images` (mặc định `3`); ảnh lấy theo `brief.reference_images` (ảnh tham chiếu của bước phân tích, nằm trong `00_source`), tối đa `write_max_images`, qua `POST /files/read-images` với `paths`; không dùng ảnh AI đã sinh.
- **Red / verification step:** test workflow: node đọc ảnh chạy trước `Build drafts Gemini request`; cả 4 lời gọi Gemini viết nháp (lần 1, lần 2, viết lại, viết lại 2) gửi `inline_data` của các ảnh đó; thiếu `write_max_images` thì dùng mặc định; `node n8n/scripts/validate-workflows.mjs` và `node --test "n8n/scripts/test/*.test.mjs"` xanh.
- **Green implementation:** thêm node `Read reference images`; các node dựng yêu cầu Gemini ghép thêm phần ảnh; thêm dòng `write_max_images` vào bảng `settings`.
- **How to see:** sau Task 8: log host_bridge có `/files/read-images` của SKU ngay trước lời gọi viết nháp.
- **Planned commit:** `feat(n8n): send the reference photos to the drafts writer`

### [x] Task 4: Check a post pasted by Bắp Đại Ca
- **Criteria:** `TXT-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/user-post.ts` (mới), `host_bridge/src/routes/logic.ts`, test (`host_bridge/test/logic-user-post.test.ts`, `host_bridge/test/logic-routes.test.ts`); `docs/contracts/host_bridge_api.md`
- **Config / constants:** dùng lại hằng số và hàm của `post-check.ts` (`findMoney`, `CLICHE_PHRASES`, `HOOK_PRONOUNS`, `INSPECTION_PHRASES`, `POST_*`); tên shop đọc từ `fanpages.json`; câu mở trùng dùng `recentOpenings` (60 ngày, cùng fanpage).
- **Red / verification step:** test: có giá, số tiền, ký hiệu hoặc chữ tiền tệ, link, tên shop → `blocked` kèm `message_vi`, `action_vi`; dài 400 ký tự, 8 dòng, 7 emoji, câu 25 chữ, từ sáo rỗng, đại từ dòng 1, câu kiểm hàng hoặc cam kết, câu mở trùng → `ok` kèm danh sách cảnh báo tiếng Việt; bài kết thúc bằng `(SKU)` của chính SKU → bỏ trước khi kiểm; bài rỗng → `blocked`; trả `text_vi` đã làm sạch và `opening_line`.
- **Green implementation:** hàm thuần `checkUserPost`; route `POST /logic/check-user-post`.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): check a post pasted by the operator`

### [x] Task 5: Sửa button asks for the whole post
- **Criteria:** `TXT-4`
- **Tier:** light
- **Check:** TDD
- **Files:** `host_bridge/src/logic/telegram-callback.ts`, test (`host_bridge/test/logic-telegram-callback.test.ts` hoặc file test hiện có của `routeCallback`); `docs/contracts/telegram.md`
- **Config / constants:** câu hỏi của stage `content` (cả `content_post_NN`) cho choice `edit`: "Dán bài hoàn chỉnh (không cần mã SKU, code tự thêm). Giá, link, tên shop sẽ bị chặn; phần khung chỉ cảnh báo."
- **Red / verification step:** test: nút `edit` trên lượt duyệt `content` và `content_post_02` → `ask` với câu hỏi trên, state `awaiting_text:edit:<update_id>`; nút `edit` của `intake_info`/`info` giữ câu cũ.
- **Green implementation:** thêm `edit` vào `NEEDS_TEXT_BY_STAGE[STAGE_CONTENT]`; hợp đồng ghi nút Sửa của tin chọn bài.
- **How to see:** không nhìn thấy được tới Task 7.
- **Planned commit:** `feat(telegram): edit button on the draft choice asks for the full post`

### [x] Task 6: checks.json records who wrote the post
- **Criteria:** `TXT-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/khmer-flow.ts`, `host_bridge/src/routes/logic.ts`, test (`host_bridge/test/logic-khmer-flow.test.ts` hoặc file test hiện có); `n8n/workflows/khmer_translation.json` (chuyển tiếp hai trường); `docs/contracts/host_bridge_api.md`
- **Config / constants:** `post_source` = `ai` | `user` (thiếu = `ai`, giữ tương thích bài cũ); `user_warnings` = danh sách chữ tiếng Việt.
- **Red / verification step:** test: dựng `checks.json` với `post_source: user` và cảnh báo → file có hai trường; không truyền → `post_source: ai`, không có cảnh báo; KM-2 không đổi.
- **Green implementation:** thêm hai trường vào đầu vào và kết quả; `khmer_translation` đọc từ input của lời gọi và chuyển tiếp.
- **How to see:** sau Task 8: `03_content/checks.json` (hoặc `post_NN/checks.json`) có `post_source`.
- **Planned commit:** `feat(logic): record the post source and warnings in checks.json`

### [x] Task 7: Edit branch in content_writing
- **Criteria:** `TXT-4`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/content_writing.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** nút `Sửa` (choice `edit`) trên tin chọn bài, cạnh `Bài 1`, `Bài 2`, `Bài 3`, `Viết lại`, `Huỷ`.
- **Red / verification step:** test workflow: `Route draft choice` có nhánh `edit` → `/logic/check-user-post` → `blocked`: gửi tin lý do rồi quay lại hỏi chọn bài (lượt duyệt mới, cùng vòng, không sinh vòng mới) → `ok`: ghi `post_vi.txt` bằng `text_vi` đã làm sạch, đi tiếp đúng các node viết 2 tin mẫu như nhánh `d1`–`d3`; input của `Start khmer translation` có `post_source: user` và `user_warnings`; tin xong liệt kê cảnh báo; nhánh `d1`–`d3` truyền `post_source: ai`; tin hướng dẫn trên tin chọn bài nói thêm về nút Sửa; validate và test workflow xanh.
- **Green implementation:** thêm nút vào `Build approval prompt`; thêm nhánh `edit` vào `Route draft choice`; node gọi `check-user-post`, node báo chặn, vòng quay lại `Ask draft choice`; truyền hai trường mới.
- **How to see:** `/write <SKU>` → tin chọn bài có nút Sửa → bấm, dán bài ghép → bot báo đã nhận bài, liệt kê cảnh báo (nếu có), rồi dịch Khmer như thường.
- **Planned commit:** `feat(n8n): accept a full post from the edit button`

### [x] Task 8: Real check on one SKU
- **Criteria:** `TXT-1`, `TXT-4`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/tasks.md` (mục mới "Bài viết AIDA và nút Sửa")
- **Config / constants:** đẩy workflow bằng `n8n/scripts/push.mjs`; không đổi `meta_dry_run`, `pancake_dry_run`; không đăng bài (chỉ `/write`).
- **Red / verification step:** `/write <SKU>` trên một SKU thật: (1) 3 bài ghi kiểu "AIDA · …", 3 hook khác nhau, mỗi bài có chi tiết thấy được trên ảnh (Bắp Đại Ca đánh giá); (2) bấm Sửa, dán bài có `$29` → bị chặn, hỏi lại; (3) dán bài ghép dài 300 ký tự → nhận, có cảnh báo độ dài, `post_NN/post_vi.txt` đúng bài dán, 2 tin mẫu và bản Khmer đạt KM-2, `checks.json` có `post_source: user`.
- **Green implementation:** không có code mới; ghi kết quả và lời đánh giá của Bắp Đại Ca vào runbook.
- **How to see:** Telegram (tin chọn bài, tin chặn, tin xong) và thư mục `D:\camflow\sku\<SKU>\03_content\post_NN\`.
- **Planned commit:** `docs(runbook): record the AIDA drafts and edit button check`

### [x] Task 9: Block a pasted post longer than 50% over the limit
- **Criteria:** `TXT-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/user-post.ts`, test (`host_bridge/test/logic-user-post.test.ts`, `host_bridge/test/logic-routes.test.ts`); `docs/contracts/host_bridge_api.md`
- **Config / constants:** `USER_POST_OVERSHOOT = 1.5` (tối đa `POST_MAX_CHARS` x 1,5 = 420 ký tự cho bài dán); mã lỗi chặn `POST_TOO_LONG_FOR_EDIT`.
- **Red / verification step:** test: bài 281–420 ký tự → `ok` kèm cảnh báo `POST_TOO_LONG`; 421 ký tự và bài dán lặp ba lần (753) → `ok: false` với `POST_TOO_LONG_FOR_EDIT`, nêu số ký tự và mức cho phép; vẫn không chặn khi chỉ sai số dòng, emoji, câu dài.
- **Green implementation:** thêm mã vào nhóm chặn của `checkUserPost` theo số ký tự đo như `checkPost`; hợp đồng ghi ngưỡng.
- **How to see:** `/write SKU` → Sửa → dán bài dài hơn 420 ký tự → bot báo bị chặn và hỏi lại.
- **Planned commit:** `feat(logic): block a pasted post more than half over the length limit`

### [x] Task 10: Block only money in a post and in its Khmer translation
- **Criteria:** `TXT-1`, `TXT-4`, `KM-1`, `INT-5`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/post-check.ts`, `host_bridge/src/logic/user-post.ts`, `host_bridge/src/logic/khmer-check.ts`, `host_bridge/src/logic/khmer-flow.ts`, test (`host_bridge/test/logic-post-check.test.ts`, `logic-user-post.test.ts`, `logic-content-flow.test.ts`, `logic-khmer-flow.test.ts`, `logic-routes.test.ts`, khmer-check test)
- **Config / constants:** không thêm. Mã lỗi còn lại về tiền: `MONEY_IN_POST`, `KHMER_MONEY_NOT_PRICE`. Bỏ `NUMBER_NOT_IN_PROMO`, `KHMER_NUMBER_NOT_ALLOWED` và dòng `post_vi` thêm vào `allowed_numbers` (fix 2026-12-12 của `fix/user-post-numbers-warn`).
- **Red / verification step:** test: bài có "2 ngăn", "giảm 30%", "còn 5 chiếc", "đến hết 30/11", "bluetooth 5.4" → `ok` (bài AI và bài dán), không cảnh báo số; "29 đô", "20k", "$5" → vẫn `MONEY_IN_POST`; bản Khmer có các con số trên → qua `checkKhmer`; Khmer có số tiền không phải giá → vẫn `KHMER_MONEY_NOT_PRICE`. Test cũ kiểm số lạ đổi sang kỳ vọng mới.
- **Green implementation:** gỡ nhánh kiểm số lạ trong `checkPost` và `checkKhmer`; bỏ `NUMBER_NOT_IN_PROMO` khỏi nhóm chặn; gỡ phần thêm `post_vi` vào `allowed_numbers`. Để yên các tham số `allowed_numbers`, `allowed_figures` (nhận nhưng không dùng), việc dọn dây dẫn làm sau.
- **How to see:** `/write SKU` → Sửa → dán bài có "2 ngăn chính, giảm 30%" → được nhận; dán "29 đô" → bị chặn.
- **Planned commit:** `feat(logic): block only money in posts and their Khmer translation`

### [ ] Task 11: Writing formula v2 in the rules and the drafts prompt
- **Criteria:** `TXT-5`
- **Tier:** standard
- **Check:** Verify
- **Files:** `sop/writing_rules.md`, `sop/prompts/write_drafts.md`, `sop/prompts/translate_khmer.md`
- **Config / constants:** không
- **Red / verification step:** các test dựng prompt hiện có vẫn đạt; đọc lại prompt: không còn đoạn "Số được phép" và "không khan hiếm giả"; có hook, dòng lựa chọn, dòng hành động theo loại hàng.
- **Green implementation:** viết lại mục "Kiểu bài" và "Khung code kiểm" theo `TXT-5`; thêm bảng hành động cuối theo `category`; bỏ luật số cho bài, giữ luật cấm tiền; bản dịch Khmer giữ nguyên mọi con số của bài.
- **How to see:** đọc `sop/writing_rules.md` mục "Kiểu bài".
- **Planned commit:** `docs(sop): writing formula v2 with scarcity words and a concrete call to action`

### [ ] Task 12: Contracts and project rule follow the new number rule
- **Criteria:** `TXT-1`, `TXT-4`, `KM-1`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/contracts/host_bridge_api.md`, `docs/contracts/ai_calls.md`, `.claude/rules/camflow-mini.md`, `docs/runbook/tasks.md`
- **Config / constants:** không
- **Red / verification step:** `grep NUMBER_NOT_IN_PROMO docs` chỉ còn trong lịch sử; luật dự án ghi: con số chỉ chặn giá tiền trong bài đăng; mẫu `/SKU` giữ luật riêng.
- **Green implementation:** sửa mô tả route `check-post`, `check-user-post`, `check-khmer`, `khmer-fanpage-inputs`; sửa mục "Con số và AI" của luật dự án.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `docs: contracts and project rule follow money-only number checks`

### [ ] Task 13: Real check on two SKUs
- **Criteria:** `TXT-5`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/tasks.md`
- **Config / constants:** không
- **Red / verification step:** `/write` trên 2 SKU: bài có dòng hành động cụ thể theo loại hàng, có dòng lựa chọn khi brief có màu hoặc size; Khmer qua kiểm với bài có con số; Bắp Đại Ca duyệt bài.
- **Green implementation:** khởi động lại host_bridge, đẩy `content_writing` nếu cần, chạy và ghi kết quả vào runbook.
- **How to see:** `/write SKU` rồi đọc 3 bài nháp trên Telegram.
- **Planned commit:** `docs(runbook): real check of writing formula v2`

