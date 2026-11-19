# Implementation Plan: P2 — Telegram, chờ duyệt, báo lỗi
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; hợp đồng `docs/contracts/telegram.md`, `docs/decisions/0004-telegram-polling.md`
- **Branch:** `feat/p2-telegram`
- **Cần Bắp Đại Ca trước:** M4 (tạo bot, credential `telegram_bot` trong n8n, `telegram_chat_id`, `TELEGRAM_BOT_TOKEN` trong `.env`). Đã xong 2026-11-19.`n- **Rà plan 2026-11-19 (/steps):** 4 task phủ TG-1, TG-2; OPS-1 chỉ phủ một phần (error_handler, Task 4). `/retry`, `/pause`, `/resume`, `/resume_flow`, `/today` chưa có task: trả "chưa hỗ trợ" ở P2, làm đủ ở P8 (OPS-1). Task 1 chạm 3-4 file production, chấp nhận vì chung một hợp đồng. Task 3 và 4 cần M4 (bot + credential) xong mới kiểm thật được.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Feedback and edit parsers
- **Criteria:** `TG-2`, `INT-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/feedback.ts`, `host_bridge/src/logic/edits.ts`, `host_bridge/src/routes/logic.ts`, tests
- **Config / constants:** khóa cấm sửa qua Telegram: `sell_price_usd`, `promo`, `budget_vnd`, `fanpages`.
- **Red / verification step:** "2,4: tay méo; 4: sai màu nắp" → redo [2,4], 3 ghi chú; số ảnh ngoài 1–6 → lỗi; "colors: đen, bạc" → edit; "sell_price_usd: 10" → bị từ chối kèm thông điệp.
- **Green implementation:** `POST /logic/parse-feedback`, `POST /logic/parse-edits` theo hợp đồng.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): parse telegram feedback and info edits`

### [x] Task 2: Telegram relay in host_bridge (getUpdates, deleteWebhook)
- **Criteria:** `TG-1`, `TG-3`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/config.ts`, `host_bridge/src/telegram/client.ts`, `host_bridge/src/routes/telegram.ts`, `host_bridge/src/server.ts`, `.env.example`, tests (nếu guard chặn sửa `.env.example` thì dừng và hỏi Bắp Đại Ca)
- **Config / constants:** `TELEGRAM_BOT_TOKEN` (tùy chọn, kiểm dạng `^\d+:[A-Za-z0-9_-]{30,}$`, không in giá trị khi sai); địa chỉ gốc API, `allowed_updates` và `timeout=0` là hằng số có tên; hạn thời gian mỗi lần gọi.
- **Red / verification step:** bản giả Telegram (interface `TelegramApi` + fake): `get-updates` chuyển đúng `offset` và chỉ trả `update_id`, `message`, `callback_query`; Telegram trả 409 (còn webhook) hoặc 401 → 502 với `message_vi`/`action_vi` riêng; lỗi mạng và mọi thông điệp lỗi/nhật ký không chứa token (kể cả URL trong lỗi `fetch`); thiếu token → 503 `TELEGRAM_UNAVAILABLE` mà `/health` vẫn chạy; token sai dạng → host_bridge không khởi động, `ConfigError` không lộ giá trị; `delete-webhook` trả `{"ok": true}`.
- **Green implementation:** `POST /telegram/get-updates`, `POST /telegram/delete-webhook` theo `docs/contracts/host_bridge_api.md`; bản gọi thật qua `fetch`; gọi thật một lần để `deleteWebhook` sau khi Bắp Đại Ca đồng ý, ghi kết quả vào runbook.
- **How to see:** không nhìn thấy được (Task 3 sẽ cho thấy qua `/ping`).
- **Planned commit:** `feat(bridge): relay telegram getUpdates and deleteWebhook with token from env`

### [x] Task 3: telegram_poller with chat filter, offset and routing
- **Criteria:** `TG-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`
- **Config / constants:** mỗi 10 giây (amend 2026-11-19); `executionTimeout` 9 giây để không chạy chồng; `settings.telegram_offset`, `settings.telegram_chat_id`; `deleteWebhook` đã gọi một lần qua relay ở Task 2 (ghi runbook).
- **Red / verification step:** tin từ chat khác bị bỏ qua; `/ping` trả "pong" + giờ máy + `/health` host_bridge + trạng thái cầu dao; lỗi giữa chừng không mất tin (offset chỉ lưu sau khi xử lý).
- **Green implementation:** gọi `POST /telegram/get-updates` của host_bridge (không gọi thẳng Telegram); định tuyến lệnh theo bảng trong hợp đồng; lệnh chưa làm trả "chưa hỗ trợ"; `/status` đọc `skus`.
- **How to see:** nhắn `/ping` cho bot → trả lời trong khoảng 15 giây.
- **Planned commit:** `feat(n8n): add telegram poller with chat filter and routing`

### [x] Task 4: Approval sub-workflow with resume and text answers
- **Criteria:** `TG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/request_approval.json`, cập nhật `telegram_poller.json`, `n8n/workflows/demo_approval.json` (xóa ở Task 5)
- **Config / constants:** `callback_data = a:<approval_id>:<choice>` ≤ 64 byte.
- **Red / verification step:** bấm nút → `answerCallbackQuery`, gỡ bàn phím, workflow chờ chạy tiếp với `choice`; bấm "Góp ý" → bot hỏi, tin chữ kế tiếp thành `text`; bấm hai lần không chạy hai lần.
- **Green implementation:** sub-workflow nhận `sku, stage, text, buttons, media?`, ghi `approvals`, node Wait (resume bằng gọi địa chỉ tiếp tục); poller tìm `approvals` và gọi `resume_url` trong máy.
- **How to see:** gõ `/demo_approval` trên điện thoại bằng 4G → bấm nút → nhận "Đã nhận: ok" trong khoảng 15 giây.
- **Planned commit:** `feat(n8n): add approval sub-workflow with resume and text answers`

### [ ] Task 5: Approval reminders, expiry and error handler
- **Criteria:** `TG-2`, `OPS-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/approval_watchdog.json`, `n8n/workflows/error_handler.json`; gỡ `demo_approval.json`
- **Config / constants:** `approval_remind_hours` 12, `approval_expire_hours` 48.
- **Red / verification step:** đặt tạm 1 phút / 2 phút → nhắc rồi `expired`, SKU `blocked`; workflow cố ý lỗi → `error_handler` ghi `last_error`, `status_before_block`, báo Telegram đúng mẫu.
- **Green implementation:** mọi workflow đặt `error_handler` làm Error Workflow.
- **How to see:** cố ý làm lỗi một workflow thử → nhận tin "⛔ … /retry".
- **Planned commit:** `feat(n8n): add approval watchdog and error handler`

## Amend 2026-11-19
Hướng A (relay trong host_bridge): thêm Task 2, các task cũ chưa làm (poller, approval, watchdog/error handler) đổi số 2-4 thành 3-5; Task 1 đã xong giữ nguyên. Tiêu chí mới `TG-3`.
