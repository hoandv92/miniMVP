# Runbook: Telegram (P2)

## Đã làm (2026-11-19)
- Bot dùng polling. `POST /telegram/delete-webhook` đã gọi thật một lần qua host_bridge, sau đó `getUpdates` chạy được (không còn 409).
- Credential trong n8n: `telegram_bot` (Telegram API, Bắp Đại Ca tạo, dùng để gửi tin) và `host_bridge_secret` (Header Auth `X-Bridge-Secret`, tạo bằng API n8n từ `HOST_BRIDGE_SECRET` trong `.env`, dùng cho node HTTP gọi host_bridge).
- `TELEGRAM_BOT_TOKEN` trong `.env` chỉ host_bridge đọc (relay `/telegram/*`). Sau khi đổi `.env` phải khởi động lại host_bridge theo `infra/windows/README.md`.

## telegram_poller
- Chạy mỗi phút; `executionTimeout` 50 giây. n8n không có công tắc "không chạy chồng", nên giới hạn 50 giây là cách giữ một lượt không kéo sang lượt sau.
- Offset chỉ lưu (`settings.telegram_offset`) sau khi cả lô tin đã xử lý xong. Lỗi giữa chừng thì lượt sau xử lý lại.
- Workflow gắn credential Telegram theo **tên** `telegram_bot` (API không cho liệt kê credential để lấy id). Dựng lại n8n trên máy khác: tạo credential trùng tên.
- Workflow ghi cứng id của hai Data Table (`settings`, `skus`). Dựng lại n8n trên máy khác thì phải sửa id (xem `docs/runbook/restore.md` khi có).
- Tin từ chat khác `settings.telegram_chat_id` bị bỏ qua, dòng cảnh báo nằm trong nhật ký n8n (không ghi nội dung tin).

## Kiểm tay
1. Nhắn `/ping` cho bot: trong 1 phút trả "pong", giờ máy, `host_bridge: OK`, trạng thái cầu dao Flow.
2. Nhắn `/status ABC123` (SKU không có): "Không thấy SKU ABC123."
3. Nhắn `/intake A0123`: "Lệnh /intake chưa hỗ trợ ở bản hiện tại."