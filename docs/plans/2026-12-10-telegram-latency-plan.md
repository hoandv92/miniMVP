# Implementation Plan: Telegram phản hồi ngay (long-poll + đẩy sang n8n)
- **Spec:** `docs/specs/2026-12-10-telegram-latency.md` (`TGL`)
- **Branch:** `feat/telegram-latency`
- **Baseline:** `python .hooks/kit.py check` ĐẠT trên nhánh mới (2026-12-10).

## Quyết định thiết kế trong plan
- **Khoá cho bấm hai lần (`TGL-5`):** `telegram_poller` dùng node *Respond to Webhook* đặt **sau** bước ghi trạng thái lượt duyệt (`Mark answered` / `Mark awaiting text` / nhánh stale). `host_bridge` đẩy tuần tự và chờ 2xx, nên update kế tiếp chỉ vào n8n khi lượt duyệt đã được ghi. Việc dài (`Resume approval`, lưu video, `Track task`) chạy sau khi đã trả lời Webhook.
- **Chat được phép (edge case của spec):** `host_bridge` không đọc bảng `settings`. Webhook trả `{"ok": true, "telegram_chat_id": "..."}`; `host_bridge` nhớ giá trị này. Trước khi biết chat id (lần đầu sau khi khởi động), `host_bridge` đẩy trước rồi mới `answerCallbackQuery`, nên chỉ lần bấm đầu tiên sau khởi động chậm; nút từ chat lạ không bao giờ được trả lời.
- **Offset:** file `CAMFLOW_DATA_ROOT\logs\telegram_offset.json` (ngoài repo), ghi sau mỗi update n8n nhận 2xx; bảng `settings.telegram_offset` bỏ dùng.
- **Rollback:** runbook ghi cách tắt vòng long-poll (hằng số/cờ khởi động) và bật lại Schedule; hai đường không chạy cùng lúc.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: ADR for the internal n8n webhook
- **Criteria:** `TGL-9`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/decisions/0014-telegram-long-poll-internal-webhook.md`, `ARCHITECTURE.md`
- **Config / constants:** không.
- **Red / verification step:** đọc lại 0004 và bất biến "no webhook for the Telegram bot" trong `ARCHITECTURE.md` §6.
- **Green implementation:** ADR 0014 (bối cảnh, hai lựa chọn A1/A2, chọn A1, lý do), ghi 0004 bị thay một phần; sửa câu bất biến thành "không gọi `setWebhook` của Telegram; Webhook nội bộ `telegram_inbox` chỉ trên `127.0.0.1`, cần `X-Bridge-Secret`"; sửa sơ đồ hướng gọi §4.
- **How to see:** không nhìn thấy được (tài liệu).
- **Planned commit:** `docs(decisions): record the telegram long-poll and internal webhook`

### [x] Task 2: Pure callback routing
- **Criteria:** `TGL-4`, `TGL-5`, `TGL-6`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/telegram-callback.ts`, `host_bridge/test/telegram-callback.test.ts`
- **Config / constants:** `CALLBACK_PATTERN`, các lựa chọn `prompt`/`cancel`/`cancelok`/`cancelno`, chữ hỏi theo stage, lý do stale (hằng số, chép từ `Route updates`, `telegram_poller.json:144`).
- **Red / verification step:** test cho mỗi kết quả: `resume`, `ask` (câu hỏi theo stage `content`, `intake_info`, `images_set_NN`, `content_post_NN`), `cancel_ask`, `cancel_back`, `cancel`, `prompt` (kèm bàn phím), `stale` với 4 lý do; hai callback cùng `approval_id` liên tiếp → lần hai `stale` "Đã xử lý"; `resume_url` sai dạng → stale.
- **Green implementation:** hàm thuần `routeCallback({ query, approval, skus, settings, update_id })` trả đúng các trường mà nhánh callback của `Route updates` đang tạo (kể cả `edited_text`, `question`, `new_state`, `confirm_*`).
- **How to see:** không nhìn thấy được (test).
- **Planned commit:** `feat(logic): route telegram callback buttons in a pure function`

### [x] Task 3: `/logic/route-callback` route
- **Criteria:** `TGL-6`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/routes/logic.ts` (hoặc file route logic tương ứng), `host_bridge/test/logic-route-callback.test.ts`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** schema zod `strictObject`.
- **Red / verification step:** thân sai dạng → 400; thân đúng → kết quả của Task 2; thiếu `X-Bridge-Secret` → 401.
- **Green implementation:** route gọi `routeCallback`; thêm dòng vào bảng `/logic/*` của hợp đồng (an toàn khi gọi lại → n8n bật retry theo luật TSK-1).
- **How to see:** không nhìn thấy được (API).
- **Planned commit:** `feat(api): add the route-callback logic endpoint`

### [x] Task 4: Telegram client long-poll and answerCallbackQuery
- **Criteria:** `TGL-1`, `TGL-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/telegram/client.ts`, `host_bridge/test/telegram-client.test.ts`, `docs/contracts/telegram.md`
- **Config / constants:** `TELEGRAM_POLL_TIMEOUT_SECONDS` 0 → 25; `TELEGRAM_LONG_POLL_CALL_TIMEOUT_MS` (25 s + biên); `CALLBACK_RECEIVED_TEXT = "Đã nhận"`.
- **Red / verification step:** `getUpdates(offset, { longPoll: true })` gửi `timeout: 25` và dùng timeout gọi dài hơn; `/telegram/get-updates` vẫn gửi `timeout: 0`; `answerCallbackQuery(id, text)` gọi đúng method; lỗi không lộ token.
- **Green implementation:** thêm tham số long-poll và method `answerCallbackQuery` vào `TelegramApi`.
- **How to see:** không nhìn thấy được (test).
- **Planned commit:** `feat(telegram): support long polling and answering callback queries`

### [x] Task 5: Offset store and n8n forwarder adapter
- **Criteria:** `TGL-2`, `TGL-9`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/telegram/offset-store.ts`, `host_bridge/src/telegram/forwarder.ts`, `host_bridge/test/telegram-forwarder.test.ts`
- **Config / constants:** `TELEGRAM_INBOX_WEBHOOK_PATH = "/webhook/telegram-update"` (gốc từ `config.n8nBaseUrl`), `FORWARD_TIMEOUT_MS`, tên file offset.
- **Red / verification step:** offset ghi rồi đọc lại; file hỏng hoặc thiếu → `null` (không ném); forwarder gửi `X-Bridge-Secret`, trả `{ ok, status, chatId }`; 500/timeout/từ chối kết nối → `ok: false`, không ném; đường dẫn file nằm trong `CAMFLOW_DATA_ROOT` (dùng path guard có sẵn).
- **Green implementation:** interface `TelegramForwarder` + bản thật bằng `fetch` + bản giả cho test.
- **How to see:** không nhìn thấy được (test).
- **Planned commit:** `feat(telegram): add the offset store and the n8n inbox forwarder`

### [x] Task 6: Long-poll loop
- **Criteria:** `TGL-1`, `TGL-2`, `TGL-7`, `TGL-8`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/telegram/inbox-loop.ts`, `host_bridge/test/telegram-inbox-loop.test.ts`
- **Config / constants:** giãn cách thử lại (1 s, 2 s, 5 s, 15 s, 30 s tối đa), ngưỡng báo lỗi kéo dài, tên file nhật ký JSONL `telegram_inbox.jsonl`.
- **Red / verification step:** với client giả và forwarder giả: callback của chat đã biết được trả lời trước khi forward, dưới 1 giây khi forwarder treo; chat chưa biết → forward trước rồi trả lời; chat lạ → không trả lời; forwarder lỗi → không chuyển offset, gửi lại đúng update đó; thứ tự `update_id`; 409/502/ngắt mạng → giãn cách, không nhảy offset; `stop()` dừng trong vòng một lần gọi; mỗi update một dòng JSONL đủ trường, không có nội dung tin hay token.
- **Green implementation:** vòng lặp `start()/stop()/status()`, trạng thái (`running`, `last_ok_at`, `last_error_code`, `consecutive_failures`).
- **How to see:** không nhìn thấy được (test).
- **Planned commit:** `feat(telegram): long-poll updates, answer buttons at once and forward to n8n`

### [x] Task 7: Start the loop with host_bridge and report it in /health
- **Criteria:** `TGL-8`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/server.ts`, `host_bridge/test/health.test.ts` (hoặc test server tương ứng), `docs/contracts/host_bridge_api.md`
- **Config / constants:** chỉ chạy vòng khi có `TELEGRAM_BOT_TOKEN`; cờ tắt vòng (để rollback) là hằng số/biến khởi động ghi trong runbook, không phải `.env` mới.
- **Red / verification step:** `/health` có `telegram_inbox: { running, last_ok_at, last_error_code }`; thiếu token → `running: false`, không lỗi; tắt server gọi `stop()`.
- **Green implementation:** khởi động vòng sau `listen`, dừng khi `close`/SIGINT.
- **How to see:** mở `http://127.0.0.1:8790/health` → thấy `telegram_inbox.running: true`.
- **Planned commit:** `feat(server): run the telegram inbox loop and expose its health`

### [x] Task 8: Validator rules for the inbox webhook
- **Criteria:** `TGL-3`, `TGL-9`
- **Tier:** standard
- **Check:** TDD
- **Files:** `n8n/scripts/lib/workflows.mjs`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** mã lỗi mới, ví dụ `WEBHOOK_AUTH_MISSING`, `TELEGRAM_POLL_SCHEDULE`.
- **Red / verification step:** workflow mẫu có node Webhook không Header Auth → lỗi; `telegram_poller` còn `scheduleTrigger` → lỗi; Webhook có Header Auth `host_bridge_secret` → đạt; Execute Command vẫn bị cấm.
- **Green implementation:** thêm luật vào validator.
- **How to see:** không nhìn thấy được (test).
- **Planned commit:** `feat(n8n): validate the telegram inbox webhook`

### [x] Task 9: Switch telegram_poller to the webhook trigger
- **Criteria:** `TGL-3`, `TGL-5`, `TGL-9`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `docs/contracts/telegram.md`, `docs/contracts/data_tables.md`
- **Config / constants:** Webhook path `telegram-update`, POST, Header Auth credential `host_bridge_secret`, response mode "Using Respond to Webhook node".
- **Red / verification step:** `node n8n/scripts/validate-workflows.mjs` và test workflow đỏ trước khi sửa (luật Task 8).
- **Green implementation:** thay `Every 10 seconds` + `Get updates` bằng Webhook (một update mỗi lần); bỏ `Next offset`/`Save offset`/`All processed`; thêm *Respond to Webhook* trả `{ok, telegram_chat_id}` sau bước ghi trạng thái lượt duyệt (và ngay ở nhánh lệnh, video, noop); bỏ khóa `telegram_offset` khỏi hợp đồng `settings`. Sửa trong n8n UI thì `pull` về repo cùng commit.
- **How to see:** n8n UI → `telegram_poller` có node Webhook đầu, không còn Schedule; nhắn `/ping` thì có "pong".
- **Planned commit:** `feat(n8n): receive telegram updates through the internal webhook`

### [x] Task 10: Callback path through route-callback, stale notice as a message
- **Criteria:** `TGL-4`, `TGL-6`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `docs/contracts/telegram.md`
- **Config / constants:** retry bật cho `/logic/route-callback` (an toàn khi gọi lại).
- **Red / verification step:** validator/test workflow kiểm: không còn node `Answer callback`/`Answer prompt button` (host_bridge đã trả lời), nhánh stale có node gửi tin.
- **Green implementation:** `Route updates` chỉ đổi dạng dữ liệu cho callback và gọi `/logic/route-callback`; nhánh `stale` gửi tin ngắn nêu lý do; xoá các node trả lời callback.
- **How to see:** bấm lại một nút đã duyệt → nút ngừng xoay, chat nhận "Nút này đã xử lý rồi".
- **Planned commit:** `refactor(n8n): route callback buttons through host_bridge logic`

### [x] Task 11: Runbook, contracts and rollback
- **Criteria:** `TGL-10`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/runbook/telegram.md`, `docs/contracts/telegram.md`, `ARCHITECTURE.md`
- **Config / constants:** không.
- **Red / verification step:** đọc lại các chỗ còn nói "mỗi 10 giây", `timeout=0`, `telegram_offset`.
- **Green implementation:** sửa cho đúng đường mới; thêm bảng kiểm tay (`/ping`, `/intake`, duyệt ảnh, Góp ý rồi gõ, Huỷ hẳn, Lấy prompt, `/retry`, gửi video, bấm nút hai lần) và mục rollback.
- **How to see:** mở `docs/runbook/telegram.md` → mục "Kiểm tay (TGL)".
- **Planned commit:** `docs(telegram): document the long-poll inbox and its manual checks`

### [x] Task 12: Real check and latency measurement
- **Criteria:** `TGL-1`, `TGL-7`, `TGL-10`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/runbook/telegram.md` (ghi kết quả)
- **Config / constants:** không đổi `meta_dry_run`/`pancake_dry_run` (đang `false`: chỉ thử lệnh và nút không đăng; không bấm nút dẫn tới đăng hay tạo camp).
- **Red / verification step:** `python .hooks/kit.py check --full` xanh; khởi động lại host_bridge và n8n; Bắp Đại Ca chạy bảng kiểm tay trên điện thoại.
- **Green implementation:** không có code mới; đọc `telegram_inbox.jsonl`, ghi p50/p95 của `answered_at − received_at` và `forwarded_at − received_at` vào runbook.
- **How to see:** bấm một nút duyệt → nút ngừng xoay gần như tức thì; nhật ký cho thấy dưới 1 giây.
- **Planned commit:** `docs(runbook): record the telegram latency check`

### [x] Task 13: Refuse /telegram/get-updates while the inbox loop runs
- **Criteria:** `TGL-11`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/routes/telegram.ts`, `host_bridge/src/http/errors.ts`, `host_bridge/test/telegram-routes.test.ts`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** mã lỗi `TELEGRAM_INBOX_RUNNING` (enum `ErrorCode`).
- **Red / verification step:** route trả 409 khi trạng thái vòng nhận `running` là true; vẫn 200 khi false.
- **Green implementation:** `handleTelegramRoute` đọc `deps.telegramInbox?.status().running` và ném `telegramInboxRunningError()` trước khi gọi Telegram.
- **How to see:** gọi `/telegram/get-updates` khi host_bridge đang chạy bình thường → 409.
- **Planned commit:** `feat(telegram): refuse get-updates while the inbox loop runs`

## Phủ tiêu chí
| Tiêu chí | Task |
| --- | --- |
| `TGL-1` | 4, 6, 12 |
| `TGL-2` | 4, 5, 6 |
| `TGL-3` | 8, 9 |
| `TGL-4` | 2, 10 |
| `TGL-5` | 2, 9 |
| `TGL-6` | 2, 3, 10 |
| `TGL-7` | 6, 12 |
| `TGL-8` | 6, 7 |
| `TGL-9` | 1, 5, 8, 9 |
| `TGL-10` | 11, 12 |
| `TGL-11` | 13 |
