# Runbook: Telegram (P2)

## Đã làm (2026-11-19)
- Bot dùng polling. `POST /telegram/delete-webhook` đã gọi thật một lần qua host_bridge, sau đó `getUpdates` chạy được (không còn 409).
- Credential trong n8n: `telegram_bot` (Telegram API, Bắp Đại Ca tạo, dùng để gửi tin) và `host_bridge_secret` (Header Auth `X-Bridge-Secret`, tạo bằng API n8n từ `HOST_BRIDGE_SECRET` trong `.env`, dùng cho node HTTP gọi host_bridge).
- `TELEGRAM_BOT_TOKEN` trong `.env` chỉ host_bridge đọc (relay `/telegram/*`). Sau khi đổi `.env` phải khởi động lại host_bridge theo `infra/windows/README.md`.

## telegram_poller
- Chạy mỗi 10 giây (amend 2026-11-19, trước đó mỗi phút nên trễ trung bình 30 giây); `executionTimeout` 9 giây. n8n không có công tắc "không chạy chồng", nên giới hạn 9 giây là cách giữ một lượt không kéo sang lượt sau. Không lưu execution thành công (chỉ lưu lỗi) để khỏi phình ổ đĩa.
- Offset chỉ lưu (`settings.telegram_offset`) sau khi cả lô tin đã xử lý xong. Lỗi giữa chừng thì lượt sau xử lý lại.
- Workflow gắn credential Telegram theo **tên** `telegram_bot` (API không cho liệt kê credential để lấy id). Dựng lại n8n trên máy khác: tạo credential trùng tên.
- Workflow ghi cứng id của hai Data Table (`settings`, `skus`). Dựng lại n8n trên máy khác thì phải sửa id (xem `docs/runbook/restore.md` khi có).
- Tin từ chat khác `settings.telegram_chat_id` bị bỏ qua, dòng cảnh báo nằm trong nhật ký n8n (không ghi nội dung tin).

## Kiểm tay
1. Nhắn `/ping` cho bot: trong khoảng 15 giây trả "pong", giờ máy, `host_bridge: OK`, trạng thái cầu dao Flow.
2. Nhắn `/status ABC123` (SKU không có): "Không thấy SKU ABC123."
3. Nhắn `/intake A0123`: "Lệnh /intake chưa hỗ trợ ở bản hiện tại."

## request_approval (Task 4)
- `request_approval` (sub-workflow) g?i tin c? n?t, ghi `approvals`, r?i node Wait ch? g?i `resume_url`. Telegram node c?a n8n kh?ng nh?n b?n ph?m t? bi?u th?c, n?n workflow c? 9 node g?i (m?t node cho m?i s? n?t 1?9, m?i h?ng 3 n?t) ch?n b?ng node `Button count`.
- n8n **kh?ng cho k?ch ho?t workflow** n?u sub-workflow n? g?i ch?a k?ch ho?t: workflow n?o g?i `request_approval` th? `request_approval` ph?i active. L?i g?i ti?p t?c c?a node Wait ?i qua ???ng /webhook-waiting/<execution> chung c?a n8n.
- `resume_url` n8n sinh d?ng `http://localhost:5678/webhook-waiting/<execution>?signature=...`; poller v? watchdog gi? nguy?n ???ng d?n v? ch? k?, ch? ??t g?c l? `http://localhost:5678` (ch?y trong c?ng container n8n). URL kh?ng c? d?ng `/webhook-waiting/...` th? b? b?, kh?ng g?i.

### Ki?m tay
L?nh th? `/demo_approval` v? workflow `demo_approval` ?? g? ? Task 5. ?? ki?m tay tr?n ?i?n tho?i 2026-11-19 (b?m Ok, b?m G?p ? r?i g? ch?, b?m hai l?n ch? m?t l?n ch?y). T? nay ki?m b?ng lu?ng th?t ? P3 (INT-2 x?c nh?n th?ng tin, IMG-2 duy?t ?nh).

## approval_watchdog và error_handler (Task 5)
- `approval_watchdog` chạy mỗi phút: lượt chờ duyệt (`waiting` hoặc `awaiting_text:*`) quá `settings.approval_remind_hours` (12) thì nhắc một lần (ghi `reminded_at`); quá `approval_expire_hours` (48) thì `state=expired`, gọi `resume_url` với `{"choice":"expired","text":""}` để execution đang chờ kết thúc (workflow nào dùng `request_approval` phải xử lý choice `expired`), nhắn Telegram và chuyển SKU sang `blocked` (ghi `status_before_block`, `last_error`). Giờ tính từ `created_at` theo settings hiện tại, nên thử nhanh bằng cách đặt tạm giá trị nhỏ (ví dụ 0.01 giờ) rồi đặt lại 12 và 48.
- `error_handler` là Error Workflow của `telegram_poller`, `request_approval`, `approval_watchdog` (mọi workflow mới phải đặt nó trong Settings → Error workflow). Tin báo: `⛔ <SKU> · <workflow> · <bước>` + `message_vi` + `action_vi` + gợi ý `/retry`. Workflow xử lý một SKU phải ném lỗi có chuỗi `[sku=A0123]` để error_handler biết SKU; lỗi từ host_bridge đã có `message_vi`/`action_vi` thì được tách ra. Lỗi trùng (cùng workflow, bước, nội dung) chỉ báo một lần mỗi 10 phút (bộ nhớ tĩnh của workflow), tránh dồn tin khi poller 10 giây lỗi liên tục.
- Đã kiểm thật 2026-11-19 bằng SKU TEST1 (lỗi cố ý, thành `blocked` với `status_before_block=images_review`) và TEST2 (nhắc rồi hết hạn, thành `blocked`).
- API Data Table của n8n không xóa được hàng: hàng thử `TEST1`, `TEST2` (skus) và `wdtest01` (approvals) phải xóa tay trong giao diện n8n.