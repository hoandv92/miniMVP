# Implementation Plan: Task độc lập theo lượt chạy
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (amend 2026-12-02: `TSK-1`, `IMG-3`, `IMG-4`, `TXT-3`, `LCH-2`); chi tiết `docs/specs/mini-mvp-detail.md`; hợp đồng `data_tables.md`, `host_bridge_api.md`, `telegram.md`, `launch_meta_pancake.md`
- **Branch:** `feat/independent-tasks` (tách từ `fix/feedback-image-prefix`, mang theo bản sửa đọc góp ý dd8b0d5 và plan P6 đang hoãn)
- **Phạm vi:** vòng duyệt ảnh mở và lấy prompt; bảng `tasks`; đường dẫn có phiên bản (`02_images\set_NN\`, `03_content\post_NN\`); lệnh `/images`, `/write`, `/post`. Không làm quảng cáo (P6 hoãn), không làm bài đăng ảnh, không làm Pancake.
- **Tương thích:** SKU hiện có giữ nguyên thư mục; `02_images\` (không có `set_`) là bộ 01, `03_content\` (không có `post_`) là bài 01. Luồng mặc định sau `/intake` vẫn tự chạy hết như cũ, chỉ ghi thêm dòng `tasks`.
- **Luật:** mọi luật (số lượt, xếp hàng, chọn đầu vào, khóa chống trùng, đường dẫn phiên bản) là hàm thuần trong `host_bridge/src/logic/` hoặc `src/files/` có test (quyết định 0008). Mọi hành động ra Meta vẫn qua chống trùng, nay theo **lượt**. `meta_dry_run` chỉ Bắp Đại Ca đổi. Khi dựng lại workflow bằng script, giữ `id` trong file JSON.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Open image review rounds
- **Criteria:** `IMG-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/image-rounds.ts` (và route liên quan), tests, `n8n/workflows/image_round.json` (hoặc workflow đang chặn vòng), `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/data_tables.md` (`settings.max_image_rounds`)
- **Config / constants:** `settings.max_image_rounds` đổi nghĩa thành trần an toàn, mặc định 10; nhắc từ vòng 3 (`IMAGE_ROUND_REMINDER_FROM = 3`).
- **Red / verification step:** vòng 3 có góp ý → sinh vòng 4 (không `blocked`); vòng ≥ 3 tin duyệt có dòng "đã N vòng"; tới trần an toàn → dừng với lời rõ ràng; bấm Duyệt ở bất kỳ vòng nào → sang bước sau như cũ.
- **Green implementation:** quyết định "còn vòng" và dòng nhắc là hàm thuần; workflow chỉ đọc kết quả.
- **How to see:** H0372 đang dừng ở vòng 3: `/retry H0372` → bot gửi lại tin duyệt, Góp ý được và sinh vòng 4.
- **Planned commit:** `feat(images): keep review rounds open until approved`

### [x] Task 2: Get the image prompts
- **Criteria:** `IMG-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/` (dựng chữ prompt từ `script.json`), routes, `host_bridge/src/logic/commands.ts` (`/prompt`), tests, `n8n/workflows/telegram_poller.json`, workflow gửi tin duyệt ảnh (nút "Lấy prompt"), `docs/contracts/telegram.md`, `host_bridge_api.md`
- **Config / constants:** giới hạn tin Telegram 4096 ký tự; quá thì gửi file `.txt`.
- **Red / verification step:** `/prompt H0372` → prompt cả bộ của vòng mới nhất; `/prompt H0372 3` → prompt ảnh 3; số ảnh sai hoặc SKU không có ảnh → câu trả lời rõ; nút "Lấy prompt" trên tin duyệt gửi cả bộ; prompt dài → file `.txt`.
- **Green implementation:** hàm thuần đọc kịch bản và dựng chữ; poller chỉ gửi.
- **How to see:** gõ `/prompt H0372 3` trên Telegram → nhận prompt ảnh 3.
- **Planned commit:** `feat(telegram): send the prompt of an image or a whole set`

### [x] Task 3: Task rules (runs, queue, status)
- **Criteria:** `TSK-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/tasks.ts`, routes, tests, `n8n/data_tables/tasks.json` (bảng mới), `docs/contracts/data_tables.md`, `host_bridge_api.md`
- **Config / constants:** loại task `images`, `write`, `post` (sau này `ads`); trạng thái `queued` → `running` → `waiting` (chờ Bắp Đại Ca) → `done` | `blocked` | `cancelled`; lượt `NN` hai chữ số theo (SKU, loại).
- **Red / verification step:** lượt kế tiếp đúng (01, 02…); cùng loại trên một SKU đang `running`/`waiting` → task mới `queued`; khác loại chạy song song; tóm tắt trạng thái SKU từ các task; `/retry SKU` khi nhiều task `blocked` → hỏi task nào (hoặc `/retry SKU images`); SKU cũ không có dòng task → suy ra bộ 01 / bài 01.
- **Green implementation:** hàm thuần + route; tạo bảng `tasks` bằng `create-tables.mjs`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): track each sku job as a task with its own run`

### [x] Task 4: Versioned image set and post paths
- **Criteria:** `TSK-1`, `IMG-3`, `TXT-3`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/files/paths.ts`, `rounds.ts`, `analysis.ts`, `write.ts`, `host_bridge/src/flow/job/validate.ts`, `flow/store/manifest.ts`, `flow/upscale/*` (nơi đang ghi cứng `02_images`), `logic/khmer-flow.ts`, `logic/launch.ts` (đường dẫn bài), tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** bộ 01 = `02_images\`; bộ `NN ≥ 02` = `02_images\set_NN\`; bài 01 = `03_content\`; bài `NN ≥ 02` = `03_content\post_NN\`.
- **Red / verification step:** route nhận `set`/`post` (mặc định 01) → đúng thư mục; job Flow chấp nhận `02_images/set_02/round_1/…`, từ chối đường dẫn ngoài SKU; duyệt bộ 02 ghi `set_02\approved\`, không đụng `approved\` của bộ 01; nâng 2K chạy trên bộ 02; SKU cũ chạy y như trước (test hồi quy).
- **Green implementation:** một hàm đường dẫn phiên bản dùng chung, thay mọi chỗ ghi cứng.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(files): version image sets and posts inside a sku`

### [x] Task 5: Task rows for the default flow and /retry per task
- **Criteria:** `TSK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `image_generation.json`, `image_round.json`, `content_writing.json`, `khmer_translation.json`, `video_watch.json`, `launch_runner.json`, `telegram_poller.json`, `error_handler.json`, `host_bridge/src/logic/commands.ts`, `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/telegram.md`
- **Config / constants:** —
- **Red / verification step:** luồng mặc định ghi task `images` 01, `write` 01, `post` 01 và cập nhật trạng thái; lỗi ở một task → task đó `blocked`, SKU vẫn chạy được việc khác; `/retry SKU [loại]` chạy lại đúng task; `/status SKU` liệt kê task; validate + test workflow đạt.
- **Green implementation:** dùng route Task 3; giữ id workflow khi dựng lại.
- **How to see:** `/status GF393` → danh sách task (ảnh 01, bài 01, đăng 01) kèm trạng thái.
- **Planned commit:** `feat(n8n): record tasks in the default flow and retry per task`

### [x] Task 6: New image set with an optional idea (logic)
- **Criteria:** `IMG-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/scenes.ts`, logic kịch bản ảnh, `commands.ts` (`/images SKU [ý tưởng]`), tests, `host_bridge_api.md`
- **Config / constants:** ý tưởng tối đa 300 ký tự, qua `validate-ai` (không số tiền, không cam kết).
- **Red / verification step:** chọn bối cảnh tránh mọi bối cảnh đã dùng cho SKU (mọi bộ) cùng luật `IMG-1`; có ý tưởng → đưa vào yêu cầu kịch bản, không đưa ảnh hay kịch bản cũ; ý tưởng chứa số tiền → từ chối; `/images` thiếu SKU hoặc SKU sai → câu trả lời mẫu.
- **Green implementation:** hàm thuần; route.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): plan a new image set from the source photos and an idea`

### [x] Task 7: /images workflow
- **Criteria:** `IMG-3`, `TSK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `image_generation.json`, `image_round.json`, `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/telegram.md`
- **Config / constants:** —
- **Red / verification step:** `/images GF393 bãi biển` khi GF393 đang `launching` → task `images` 02, ảnh ở `set_02\round_1\`, vòng duyệt riêng, Duyệt ghi `set_02\approved\`; bộ 01 không đổi; trạng thái SKU chính không đổi; hai `/images` liên tiếp → cái sau xếp hàng; validate + test đạt.
- **Green implementation:** dùng Task 3, 4, 6.
- **How to see:** gõ `/images GF393 bãi biển` → album ảnh bộ 02 kèm nút Duyệt / Góp ý / Lấy prompt.
- **Planned commit:** `feat(n8n): make a new image set on demand`

### [x] Task 8: /write workflow (new post)
- **Criteria:** `TXT-3`, `TSK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `content_writing.json`, `khmer_translation.json`, logic đọc lệnh, tests, `docs/contracts/telegram.md`
- **Config / constants:** ý tưởng như Task 6.
- **Red / verification step:** `/write GF393 [ý tưởng]` → task `write` 02, 3 nháp, chọn, dịch Khmer, kiểm, file ở `03_content\post_02\`; bài 01 không đổi; luật `TXT-1` (câu mở đầu không trùng 60 ngày khi viết nháp) giữ; sau khi xong không tự đăng (đăng là `/post`); validate + test đạt.
- **Green implementation:** dùng Task 3, 4.
- **How to see:** gõ `/write GF393` → 3 bài nháp mới; chọn → bot báo bài 02 đã dịch Khmer.
- **Planned commit:** `feat(n8n): write a new post on demand`

### [x] Task 9: Post choices and per-run dedupe (logic)
- **Criteria:** `LCH-2`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/launch.ts`, `outbound.ts`, `opening.ts`, `video.ts`, routes, tests, `docs/contracts/data_tables.md` (quy tắc chống trùng, `schedule_slots` thêm cột lượt và bài), `launch_meta_pancake.md`
- **Config / constants:** khóa `SKU:fanpage:video_upload:NN`, `SKU:fanpage:post:NN`; hàng cũ không có `NN` coi là lượt 01.
- **Red / verification step:** lượt 02 cùng fanpage → được tạo, không bị `skip` vì lượt 01; thử lại cùng lượt → không tạo thứ hai; câu mở đầu đã dùng trên fanpage trong 60 ngày → cảnh báo, không chặn; chọn bài (01, 02…) và video (trong `video\`) → đúng đường dẫn; bài chưa dịch Khmer hoặc `checks.json` chưa đạt → từ chối; hàng `outbound_actions` cũ (P5) vẫn đọc đúng.
- **Green implementation:** hàm thuần; route.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): let a post run again as a new run`

### [x] Task 10: /post workflow
- **Criteria:** `LCH-2`, `TSK-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `video_watch.json` (hoặc workflow mới `post_request`), `launch_runner.json`, `n8n/data_tables/schedule_slots.json`, tests, `docs/contracts/telegram.md`
- **Config / constants:** `meta_dry_run` (giữ `true` trong task này).
- **Red / verification step:** `/post GF393 steelman` → nút chọn bài, chọn video, Đăng ngay / Đăng ngày hôm sau → ô giờ gắn lượt; `launch_runner` đăng đúng bài, đúng video với khóa lượt mới; chạy thử ghi file `dry_run_*.json` của lượt 02; cảnh báo câu mở đầu trong tin; validate + test đạt.
- **Green implementation:** dùng Task 3, 4, 9.
- **How to see:** gõ `/post GF393 steelman` → chọn bài 01, video mới, Đăng ngay → tin "🧪 CHẠY THỬ" lượt 02.
- **Planned commit:** `feat(n8n): post again or post a new post on demand`

### [x] Task 11: Gate (dry run)
- **Criteria:** `TSK-1`, `IMG-3`, `IMG-4`, `TXT-3`, `LCH-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/tasks.md` (mới)
- **Config / constants:** `meta_dry_run = true`.
- **Red / verification step:** H0372 qua vòng 4 trở lên và lấy prompt; GF393 (đang `launching`): `/images` bộ 02, `/write` bài 02, `/post` đăng lại bài 01 kèm video khác và đăng bài 02 → hai file chạy thử lượt 02, 03; bộ 01, bài 01, Reel đã đăng không bị đụng; một task `blocked` cố ý không chặn task khác; ghi kết quả vào runbook.
- **Green implementation:** không có code mới.
- **How to see:** Telegram, thư mục `set_02`, `post_02`, file `dry_run_*.json`, `/status GF393`.
- **Planned commit:** `docs(runbook): record the independent tasks gate`

### [x] Task 12: Retry idempotent host_bridge calls on a dropped connection
- **Criteria:** `TSK-1` (một lần mạng chập chờn không được làm kẹt task)
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/*.json` (node HTTP gọi host_bridge), `n8n/scripts/test/workflows.test.mjs`, `n8n/scripts/validate-workflows.mjs` (luật kiểm), `docs/contracts/host_bridge_api.md`
- **Config / constants:** `retryOnFail: true`, `maxTries: 3`, `waitBetweenTries: 1500` chỉ cho route an toàn khi gọi lại: `/logic/*` (hàm thuần) và `/files/read-*`, `/files/list-*`, `/files/image-prompts`, `/files/check-approved`. **Không** cho `/flow/jobs`, `/telegram/*`, `/gemini/generate` (đã có xoay khóa riêng), lệnh ghi có tác động ngoài, và mọi node gọi Meta.
- **Red / verification step:** validate-workflows báo lỗi nếu một node HTTP tới route an toàn thiếu `retryOnFail`, hoặc node tới route có tác động lại bật nó; test workflow kiểm vài node tiêu biểu (`Validate scores (try 1)`, `Launch target`).
- **Green implementation:** script thêm cờ vào các node theo danh sách route; luật kiểm trong `validate-workflows.mjs`.
- **How to see:** không nhìn thấy được (lần đứt kết nối sau sẽ tự thử lại thay vì chặn SKU).
- **Planned commit:** `fix(n8n): retry idempotent host_bridge calls on a dropped connection`
- **Bối cảnh:** 2026-12-02 H0372 vòng 4 bị chặn vì `/logic/validate-ai` không tới host_bridge (kết nối keep-alive chết qua Docker). Gốc đã sửa ở host_bridge (`fix(server)` 9062c9d, keep-alive 65 s); task này là lớp phòng thứ hai.


### [ ] Task 13: TSK-2 gate (cancel for real)
- **Criteria:** `TSK-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/tasks.md` (thêm kết quả)
- **Config / constants:** `meta_dry_run = true`.
- **Red / verification step:** code TSK-2 đã có (5985b0a, 510bd55) nhưng plan chưa có task và cổng Task 11 chỉ thử Huỷ → Quay lại (phát hiện ở `/inspect` 2026-12-03). Chạy thật một lần **Huỷ hẳn** trên một task lượt `NN ≥ 02` không đụng luồng chính: `/write GF393` → ở tin chọn bài bấm Huỷ → Huỷ hẳn. Đạt khi: task `GF393-write-03` là `cancelled`; không sinh vòng mới, không dịch Khmer; `/retry GF393 write 03` trả lời đã đóng; `/status GF393` không coi là kẹt; `skus.status` của GF393 vẫn `launching`; ghi kết quả vào runbook.
- **Green implementation:** không có code mới.
- **How to see:** Telegram (tin xác nhận huỷ, `/retry`, `/status`), bảng `tasks`.
- **Planned commit:** `docs(runbook): record the cancel gate`
