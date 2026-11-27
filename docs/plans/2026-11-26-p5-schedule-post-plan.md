# Implementation Plan: P5 — Video, xếp lịch, đăng bài
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (`VID-1`, `SCH-1`, `LCH-1`); chi tiết `docs/specs/mini-mvp-detail.md` mục 6 (video), 7 (bảng, trạng thái), 8 (luồng), PB-2; hợp đồng `data_tables.md`, `launch_meta_pancake.md`, `telegram.md`, `host_bridge_api.md`
- **Branch:** `feat/p5-schedule-post`
- **Cần Bắp Đại Ca:**
  - credential Meta (System User, quyền đăng bài trên 4 fanpage) trong kho credential của n8n, trước Task 8;
  - một video thật (`.mp4` hoặc `.mov`) cho GF393 và hai SKU thử khác, trước Task 10;
  - chỉ Bắp Đại Ca đổi `meta_dry_run` sang `false` cho cổng thật (Task 10).
- **Phạm vi:** P5 làm bước 1–2 của `launch_meta_pancake.md` (`video_upload`, `post`). Sau khi đăng bài, SKU ở trạng thái `launching` và báo Telegram; bước 3–8 (mẫu tin nhắn, camp, nhóm, quảng cáo, Pancake, `live`) là P6–P7.
- **Luật:** mọi luật nghiệp vụ (chọn video, tính ô giờ, chống trùng) là hàm thuần trong `host_bridge/src/logic/` có test (quyết định 0008); node Code n8n chỉ đổi dạng dữ liệu. Mọi hành động ra Meta đi qua quy tắc chống trùng của `data_tables.md`.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Video lookup rules and the video listing route
- **Criteria:** `VID-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/video.ts`, `host_bridge/src/files/videos.ts`, `host_bridge/src/routes/files.ts`, `host_bridge/src/routes/logic.ts`, tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** đuôi nhận `.mp4`, `.mov` (không phân biệt hoa thường); thứ tự `video\` → `00_source\` (đúng một file) → chờ Telegram; `VIDEO_CHOICE_MAX` 9 (nút `v1`…`v9`).
- **Red / verification step:** `video\` có một file → chọn file đó; `video\` có hai file → hỏi chọn; `video\` trống, `00_source\` đúng một video → chọn; `00_source\` hai video → hỏi Bắp Đại Ca chép file vào `video\`; không có → `waiting_video`; file `.MP4` hoa được nhận, `.avi` bị bỏ qua; đường dẫn thoát khỏi thư mục SKU bị chặn.
- **Green implementation:** `POST /files/list-videos` (tên, kích thước, thư mục) và `POST /logic/pick-video` trả `{decision: "use" | "ask" | "wait", file?, choices?, message_vi}`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): pick the post video of a SKU`

### [x] Task 2: Receive a video sent to the Telegram bot
- **Criteria:** `VID-1`
- **Tier:** standard
- **Check:** TDD (luật chú thích, kích thước), Verify (workflow)
- **Files:** `host_bridge/src/telegram/client.ts`, `host_bridge/src/routes/telegram.ts`, `host_bridge/src/logic/commands.ts`, tests, `n8n/workflows/telegram_poller.json`, `docs/contracts/telegram.md`
- **Config / constants:** `TELEGRAM_FILE_MAX_BYTES` 20 MB; chú thích là SKU khớp `settings.sku_pattern`.
- **Red / verification step:** video kèm chú thích `GF393` → lưu `sku\GF393\video\<tên>.mp4`; chú thích lạ hoặc SKU không có → trả lời tiếng Việt, không lưu; video trên 20 MB → trả lời "Video quá 20 MB, hãy bỏ vào D:\camflow\sku\GF393\video\ rồi gõ /video GF393"; token không bao giờ có trong log.
- **Green implementation:** `POST /telegram/save-video` (getFile + tải về, khóa `chat_id` theo cấu hình), định tuyến trong `routeCommand`.
- **How to see:** gửi video có chú thích `GF393` cho bot → bot trả lời đã lưu; file nằm trong `D:\camflow\sku\GF393\video\`.
- **Planned commit:** `feat(telegram): save a video sent with its SKU caption`

### [x] Task 3: Slot rules (next day, now, catch-up)
- **Criteria:** `SCH-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/schedule.ts`, `host_bridge/src/routes/logic.ts`, tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** `settings.start_time` `00:05`, `settings.interval_min` `15`, `settings.timezone` `Asia/Phnom_Penh`; một ô cho mỗi `(sku, fanpage)`; hàng chờ chung mọi fanpage.
- **Red / verification step:** "Đăng ngày hôm sau" cho 3 SKU → 0:05, 0:20, 0:35 ngày kế tiếp giờ Campuchia (kể cả khi máy chạy giờ Việt Nam); ô đã `reserved`/`used` bị bỏ qua, ô `released` dùng lại được; "Đăng ngay" → ô 15 phút trống sớm nhất từ bây giờ; SKU 2 fanpage → 2 ô liền nhau; đăng bù: các ô đã quá giờ chạy lần lượt cách 15 phút kể từ bây giờ, kèm cờ trễ và số phút trễ; giờ ra luôn ISO có múi giờ `+07:00`.
- **Green implementation:** `planSlots()` (giữ ô) và `dueSlots()` (ô tới hạn, đăng bù) thuần; `POST /logic/plan-slots`, `POST /logic/due-slots`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): plan posting slots and catch-up`

### [x] Task 4: video_watch workflow and the schedule choice
- **Criteria:** `VID-1`, `SCH-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/video_watch.json`, `n8n/workflows/khmer_translation.json` (sau `waiting_video` gọi `video_watch` cho SKU đó), `n8n/workflows/telegram_poller.json` (`/video SKU`), `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** chạy mỗi 10 phút và khi gõ `/video SKU`; nút `v1`…`v9`, `now`, `next`.
- **Red / verification step:** SKU `waiting_video` không có video → giữ nguyên, không nhắn lặp; có video → tin tóm tắt (tên, fanpage, video, giá trong mẫu) + giờ dự kiến của cả hai lựa chọn; bấm "Đăng ngày hôm sau" → ghi `schedule_slots` (đọc trước rồi ghi), SKU `scheduled`; nhiều video → hỏi chọn; validate và test workflow đạt.
- **Green implementation:** dùng `/files/list-videos`, `/logic/pick-video`, `/logic/plan-slots`, `request_approval`.
- **How to see:** gõ `/video GF393` khi đã có video → Telegram hiện tóm tắt và hai nút giờ đăng; bấm một nút → bot báo giờ đã xếp (ô cũng nằm ở bảng `schedule_slots`, SKU `scheduled` ở bảng `skus`). `/status` chưa hiện giờ ô và mã bài (làm ở P8, `/status` đầy đủ).
- **Planned commit:** `feat(n8n): add video watch and the schedule choice`

### [x] Task 5: Outbound dedupe rules for the launch steps
- **Criteria:** `LCH-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/outbound.ts`, `host_bridge/src/routes/logic.ts`, tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** khóa `SKU:fanpage:action`; hành động P5: `video_upload`, `post`; trạng thái `started` → `done` | `failed`.
- **Red / verification step:** chưa có dòng → `create` (ghi `started` trước); `done` → `skip` kèm `external_id`; `started` không có `external_id` → `lookup` (tra Meta trước khi tạo lại); `failed` → `create` lại; khóa đúng dạng, chữ in hoa SKU, fanpage thường; dry run → `external_id = "DRY_RUN"`.
- **Green implementation:** `decideOutbound()` và `outboundKey()` thuần; `POST /logic/decide-outbound`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): decide each outbound action once`

### [x] Task 6: Meta contract check for video upload and post
- **Criteria:** `LCH-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/contracts/launch_meta_pancake.md` (mục "Đã kiểm"), `docs/decisions/` nếu phải chọn cách tải video
- **Config / constants:** không có.
- **Red / verification step:** tra tài liệu Meta Graph bản hiện hành: tải video lên trang (tải một lần hay nhiều phần, giới hạn kích thước), chờ xử lý (trường trạng thái), đăng bài kèm video với nội dung `post_km`, tìm lại bài theo nội dung và thời điểm (cho bước `lookup`), múi giờ; ghi endpoint, trường, nguồn và ngày tra vào bảng "Đã kiểm". Không đoán: chỗ nào tài liệu không rõ thì ghi "chưa rõ" và hỏi Bắp Đại Ca.
- **Green implementation:** chỉ tài liệu.
- **How to see:** mở `docs/contracts/launch_meta_pancake.md` mục "Đã kiểm" thấy các dòng video và bài đăng đã điền.
- **Planned commit:** `docs(contracts): check the meta video upload and post endpoints`

### [x] Task 7: Serve a video file to n8n
- **Criteria:** `LCH-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/videos.ts`, `host_bridge/src/routes/files.ts`, tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** cách đọc theo kết quả Task 6 (cả file hoặc từng phần theo `offset`, `length`); chỉ file trong `sku\<SKU>\video\` hoặc `00_source\`.
- **Red / verification step:** trả đúng byte của file thử; đường dẫn ngoài thư mục SKU → 400; file không phải video → 400; phần cuối của file đọc đúng độ dài.
- **Green implementation:** `POST /files/read-video` trả nhị phân (hoặc từng phần).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(files): serve a sku video to n8n`

### [x] Task 8: launch_runner workflow, video and post steps
- **Criteria:** `SCH-1`, `LCH-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/launch_runner.json`, `n8n/scripts/test/workflows.test.mjs`, `n8n/data_tables/` nếu thiếu cột
- **Config / constants:** chạy mỗi phút, từng lượt một; `settings.launch_paused`; `settings.meta_dry_run` (mặc định `true`).
- **Red / verification step:** `launch_paused = true` → không làm gì; ô tới hạn → với từng `(sku, fanpage)`: `video_upload` rồi `post` qua `/logic/decide-outbound`; dry run ghi `04_launch\dry_run_<thời điểm>.json` và `external_id = "DRY_RUN"`; thật thì đăng `post_km` kèm video, lưu `post_history` (`opening_line`, `post_id`), ô `used`, SKU `launching`, báo Telegram mã bài; đăng bù có cảnh báo trễ; lỗi ở bước nào thì `blocked` ở bước đó, `/retry` chạy tiếp từ bước lỗi; validate và test workflow đạt.
- **Green implementation:** `/logic/due-slots`, `/logic/decide-outbound`, `/files/read-video`, credential Meta của n8n.
- **How to see:** với `meta_dry_run = true`: tới giờ ô, `D:\camflow\sku\GF393\04_launch\` có file `dry_run_*.json` đúng nội dung `post_km` và video; Telegram báo đã chạy thử.
- **Planned commit:** `feat(n8n): post the video and text at the slot time`

### [x] Task 9: Dry-run gate on three SKUs
- **Criteria:** `SCH-1`, `LCH-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/launch.md` (mới)
- **Config / constants:** `meta_dry_run = true`.
- **Red / verification step:** 3 SKU chọn "Đăng ngày hôm sau" → ô 0:05, 0:20, 0:35; tới giờ có đúng 3 file dry run, đúng thứ tự; tắt n8n qua một ô rồi bật lại → đăng bù, cách 15 phút, có cảnh báo trễ; chạy `launch_runner` hai lần cho cùng ô → chỉ một bản ghi `done` mỗi bước. Ghi kết quả vào runbook.
- **Green implementation:** không có code mới.
- **How to see:** Telegram và các file `dry_run_*.json`; runbook ghi giờ thực tế.
- **Planned commit:** `docs(runbook): record the p5 dry-run gate`

### [x] Task 10: Real gate (after Bắp Đại Ca turns off meta_dry_run)
- **Criteria:** `VID-1`, `SCH-1`, `LCH-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/launch.md`
- **Config / constants:** `meta_dry_run = false` (chỉ Bắp Đại Ca đổi).
- **Red / verification step:** cổng P5 theo roadmap: 3 SKU "ngày hôm sau" lên đúng 0:05, 0:20, 0:35 trên fanpage thật; ngắt mạng giữa lúc đăng rồi chạy lại → vẫn chỉ một bài (bước `lookup` tìm thấy bài đã đăng). Ghi mã bài và giờ vào runbook.
- **Green implementation:** không có code mới.
- **How to see:** trang fanpage có đúng một bài kèm video cho mỗi SKU, đúng giờ.
- **Kết quả 2026-11-27 (lệch cổng, Bắp Đại Ca chấp nhận):** chỉ đăng thật 1 SKU (GF393, steelman) dưới dạng Reel; chưa chạy cổng đủ 3 SKU "ngày hôm sau" 0:05/0:20/0:35 trên fanpage thật, chưa ngắt mạng giữa chừng để thử bước `lookup`. Phần còn lại làm ở đầu P6 khi đã có camp thật. Chi tiết ở `docs/runbook/launch.md`.
- **Planned commit:** `docs(runbook): record the p5 real gate`
