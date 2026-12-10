# Implementation Plan: P7 — Mẫu trả lời nhanh Pancake /SKU
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (`PCK-1`); hợp đồng `docs/contracts/launch_meta_pancake.md` (bước 3, mục "Pancake `/SKU`"), chống trùng `docs/contracts/data_tables.md` (`pancake_photos`, `pancake_quick_reply`).
- **Branch:** `feat/p7-pancake`
- **Thay cho:** `docs/plans/2026-11-18-p7-pancake-plan.md` (2 task, viết trước P5/P6; không còn khớp `launch_runner`, hàng `tasks`, quy tắc chạy thử hiện hành).
- **Cần Bắp Đại Ca trước Task 1 (M9):** lệnh mẫu gọi API Pancake đang dùng (tìm mẫu theo phím tắt, tải ảnh, tạo mẫu, gắn thẻ), **đã xoá token**; credential Pancake đã có trong n8n. Chưa có M9 thì Task 2–3 vẫn làm được với dạng dữ liệu giả, nhưng Task 4 trở đi phải chờ.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Contract check for Pancake from the sample command
- **Criteria:** `PCK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/contracts/launch_meta_pancake.md` (dòng "Pancake: tìm phím tắt, tải ảnh, tạo mẫu, gắn thẻ" ở mục "Đã kiểm")
- **Config / constants:** không ghi token, cookie, page access token vào tài liệu, repo hay log.
- **Red / verification step:** từ lệnh mẫu M9 ghi endpoint, tham số, dạng trả về của: tìm mẫu theo phím tắt (khớp chính xác hay tiền tố?), tải ảnh lên kho ảnh (trả mã ảnh nào), tạo mẫu nhiều phần (thứ tự ảnh → tin → tin), gắn thẻ TEST. Chỉ thử các lệnh **đọc** bằng credential trong n8n (không ghi gì lên Pancake).
- **Green implementation:** chỉ tài liệu.
- **How to see:** mục "Đã kiểm" có dòng Pancake đủ endpoint, tham số, nguồn (lệnh mẫu M9) và ngày tra.
- **Planned commit:** `docs(contracts): verify pancake quick reply endpoints`

### [x] Task 2: Pure plan for the /SKU quick reply
- **Criteria:** `PCK-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/pancake.ts`, `host_bridge/src/routes/logic.ts` (`POST /logic/pancake-plan`), `host_bridge/test/logic-pancake.test.ts`
- **Config / constants:** `settings.quick_reply_images` (đọc qua `image-rounds.ts`, 5–6), thẻ `TEST` và tiền tố cấm `fb` là hằng số có tên; văn bản `quick_reply_1_km.txt` (`intro_km`), `quick_reply_2_km.txt` (`offer_km`, đã điền số) theo `khmer-flow.ts`.
- **Red / verification step:** test đỏ trước cho: chỉ chạy ở lần lên sóng đầu của SKU trên fanpage đó (lượt 01; `/post` NN ≥ 02 bỏ qua); phím tắt = SKU viết hoa, không bao giờ `fbSKU`, từ chối phím tắt một ký tự; chọn đúng N ảnh đầu của `02_images/approved/` theo thứ tự tên, thiếu ảnh (< 5) thì lỗi rõ `message_vi`/`action_vi`; 3 phần đúng thứ tự ảnh → `intro_km` → `offer_km`; thiếu một văn bản thì lỗi; khoá chống trùng `pancake_photos` / `pancake_quick_reply` qua `outboundKey`/`decideOutbound` (đã `done`/`DRY_RUN` → bỏ qua đúng quy tắc 7 của `data_tables.md`).
- **Green implementation:** hàm thuần `pancakePlan` trả các bước kèm tham số; route chỉ kiểm dạng (zod) và gọi hàm.
- **How to see:** không nhìn thấy được (test `logic-pancake.test.ts` đạt).
- **Planned commit:** `feat(logic): plan the pancake quick reply per sku and fanpage`

### [x] Task 3: Read Pancake answers as decisions
- **Criteria:** `PCK-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/pancake.ts`, `host_bridge/src/routes/logic.ts` (`POST /logic/pancake-reply`), `host_bridge/test/logic-pancake.test.ts`
- **Config / constants:** dạng trả lời theo dòng "Đã kiểm" của Task 1 (trước Task 1: dạng giả, đánh dấu rõ trong test để sửa lại).
- **Red / verification step:** tìm phím tắt có kết quả (do ai tạo cũng vậy) → `stop` + tin Telegram "đã có mẫu, không ghi đè"; không có → `create`; tải ảnh trả đủ mã → ghi `external_id`; thiếu mã hay lỗi HTTP → task `blocked` với `message_vi`/`action_vi`; tạo mẫu trả mã → `done`; đứt sau `started` không `external_id` → tra phím tắt trước khi tạo lại (quy tắc 2 của `data_tables.md`).
- **Green implementation:** hàm thuần `pancakeReply`; không gọi mạng.
- **How to see:** không nhìn thấy được (test đạt).
- **Planned commit:** `feat(logic): read pancake answers without guessing`

### [x] Task 4: pancake_quick_reply sub-workflow with dry run
- **Criteria:** `PCK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/pancake_quick_reply.json` (mới), `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** `pancake_dry_run` (mặc định `true`); credential Pancake chỉ ở workflow này, `saveDataSuccessExecution = none`; `error_handler` là Error Workflow.
- **Red / verification step:** test workflow: dry run không chạm node HTTP Pancake nào, ghi `04_launch/dry_run_<thời điểm>_pancake.json` và `outbound_actions` `DRY_RUN`; chạy thật đi theo `pancake-plan` → (tra phím tắt) → tải ảnh → tạo mẫu → gắn thẻ, mỗi bước ghi `started` trước, `done` sau; node HTTP Pancake không bật thử lại (lệnh có tác động); không chuỗi nào giống token. `validate-workflows.mjs` đạt.
- **Green implementation:** sub-workflow nhận `{sku, fanpage, run_no}`, trả `{ok, stage, message_vi}`; gọi thật dùng endpoint của Task 1.
- **How to see:** n8n UI → workflow `pancake_quick_reply` có trong danh sách, chưa ai gọi.
- **Planned commit:** `feat(n8n): add the pancake quick reply sub-workflow`

### [x] Task 5: launch_runner step 3 calls Pancake after the first post
- **Criteria:** `PCK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/launch_runner.json`, `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/launch_meta_pancake.md` (bước 3: bỏ "(P7)", ghi cách nối)
- **Config / constants:** dùng chung `launch_lock`; không đổi `schedule_slots`.
- **Red / verification step:** test: Pancake chạy sau `post` và trước khi ghi `launch.json`/ô `used` chỉ ở lượt 01; lượt NN ≥ 02 và ô camp không đi qua Pancake; Pancake `stop` (phím tắt có sẵn) thì bài vẫn xong, tin báo có ⚠️; Pancake lỗi thì nhả khóa, dừng với thẻ `[sku=…]` theo đuôi lỗi sẵn có, `/retry` chạy tiếp từ bước lỗi và không đăng lại bài (chống trùng `post` đã `done`).
- **Green implementation:** gọi `pancake_quick_reply` bằng Execute Workflow (chờ xong) ở nhánh bài lượt 01.
- **How to see:** Telegram: tin đăng bài lượt 01 có dòng "Pancake /SKU: chạy thử" (dry run) hoặc "đã có mẫu, không ghi đè".
- **Planned commit:** `feat(n8n): run the pancake quick reply after the first post`

### [x] Task 6: Runbook for the Pancake step
- **Criteria:** `PCK-1`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/runbook/launch.md`
- **Config / constants:** —
- **Red / verification step:** runbook nói: khi nào mẫu được tạo, đọc file dry run Pancake ở đâu, phím tắt có sẵn thì làm gì, `/retry` sau lỗi Pancake, hệ thống không bao giờ sửa mẫu sau khi đẩy (đổi thẻ win/failed là việc của Bắp Đại Ca).
- **Green implementation:** chỉ tài liệu.
- **How to see:** mở `docs/runbook/launch.md`, mục "Pancake /SKU".
- **Planned commit:** `docs(runbook): explain the pancake quick reply step`

### [x] Task 7: Dry-run gate
- **Criteria:** `PCK-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/launch.md`
- **Config / constants:** `pancake_dry_run = true`, `meta_dry_run = true`.
- **Red / verification step:** một SKU `ready` qua lượt 01 trên 2 fanpage: mỗi fanpage một file dry run Pancake đúng phím tắt, đúng N ảnh đầu, 3 phần đúng thứ tự, thẻ TEST; `/post` lượt 02 không tạo file Pancake; chạy lại cùng ô → không thêm file; Bắp Đại Ca đọc file và duyệt.
- **Green implementation:** không có code mới.
- **How to see:** Telegram và `D:\camflow\sku\<SKU>\04_launch\dry_run_*_pancake.json`; runbook ghi giờ thực tế và lời duyệt.
- **Planned commit:** `docs(runbook): record the p7 dry-run gate`

### [x] Task 8: Real gate
- **Criteria:** `PCK-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/launch.md`
- **Config / constants:** `pancake_dry_run = false` (chỉ Bắp Đại Ca đổi); trả lại `true` sau cổng.
- **Red / verification step:** một SKU thật trên một fanpage: mẫu `/SKU` có đủ 3 phần đúng thứ tự, thẻ TEST; chạy lại cùng ô → không tạo mẫu hay ảnh trùng; một SKU đã có phím tắt (tạo tay trước) → dừng, báo, không ghi đè.
- **Green implementation:** không có code mới.
- **How to see:** trên Pancake gõ `/SKU` trong hội thoại của fanpage → thấy mẫu đủ 3 phần, có thẻ TEST.
- **Planned commit:** `docs(runbook): record the p7 real gate`

### [x] Task 9: Three-message template shape (amend 2026-12-10)
- **Criteria:** `PCK-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/pancake-reply.ts`, `host_bridge/test/logic-pancake.test.ts`, `n8n/workflows/pancake_quick_reply.json`
- **Config / constants:** cấu trúc theo mẫu Bắp Đại Ca làm tay: tin 1 chỉ ảnh, tin 2 `intro_km`, tin 3 `offer_km`.
- **Red / verification step:** test `build` kỳ vọng `["", intro, offer]`, ảnh chỉ ở tin 1; Bắp Đại Ca xác nhận mẫu thật trên SteelMan.
- **Green implementation:** đã làm (làm trước khi amend, ghi lại hồ sơ).
- **How to see:** Pancake, Cài đặt, Trả lời nhanh, `/H0414`: nội dung 1 chỉ ảnh.
- **Planned commit:** `fix(pancake): put the photos alone in message 1, then intro, then offer` (đã commit `726cc78`)

### [x] Task 10: TEST topic put automatically (amend 2026-12-10)
- **Criteria:** `PCK-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/pancake-reply.ts`, `host_bridge/src/routes/logic.ts`, `host_bridge/test/*.test.ts`, `n8n/workflows/pancake_quick_reply.json`, `docs/contracts/launch_meta_pancake.md` (dòng P7)
- **Config / constants:** `PANCAKE_TAG = "TEST"`; mã thẻ đọc từ `settings.quick_reply_types` của từng trang.
- **Red / verification step:** `find` trả `type_id` của thẻ TEST hoặc `null`; `build` đặt vào mẫu mới; route nhận `type_id`; bước thu gọn giữ `quick_reply_types`; đọc lại Pancake thấy `type_id` đúng.
- **Green implementation:** đã làm (cổng thật SteelMan 2026-12-10 13:57).
- **How to see:** Pancake, `/H0414` có chủ đề TEST.
- **Planned commit:** đã commit `8eab114`, `c7ac1a4`, `3344673`.

### [x] Task 11: Message button on the video post, camp name and lookup fixes (amend 2026-12-10)
- **Criteria:** `ADS-1`, `ADS-3`
- **Tier:** deep
- **Check:** TDD
- **Files:** `n8n/workflows/meta_page_post.json` (op `video_cta`), `n8n/workflows/meta_ads.json`, `n8n/workflows/launch_runner.json`, `host_bridge/src/logic/ads-meta.ts`, `sop/fanpages.example.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** `CTA_TYPE = MESSAGE_PAGE`; token Page chỉ trong `meta_page_post`.
- **Red / verification step:** nút gắn ngay sau khi đăng (cảnh báo nếu lỗi) và trước khi tạo quảng cáo (lỗi thì dừng); tra tên camp không có `DELETED`; Bắp Đại Ca xác nhận camp HomeHub có nút "Gửi tin nhắn".
- **Green implementation:** đã làm; còn lỗi regex `Button post?` do `/bap-review` tìm ra, sửa ở `/bap-fix`.
- **How to see:** Ads Manager, quảng cáo H0414 HomeHub, ô "Nút kêu gọi hành động".
- **Planned commit:** đã commit `a39f597`, `7ba486d`, `5f0c7e2`.
