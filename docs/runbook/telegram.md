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
3. Nhắn `/intake A0123` khi SKU còn trong `inbox`: bot hỏi fanpage và giá USD nếu file còn thiếu, rồi luôn hiện bảng tóm tắt 5 mục (fanpage, giá, khuyến mãi, tuổi và giới tính quảng cáo; ba mục sau có mặc định) với Xác nhận, Sửa từng mục, Huỷ (INT-3). Xác nhận thì ghi `product_info.txt` và chuyển thư mục.

## request_approval (Task 4)
- `request_approval` (sub-workflow) gửi tin có nút, ghi `approvals`, rồi node Wait chờ gọi `resume_url`. Telegram node của n8n không nhận bàn phím từ biểu thức, nên workflow có 9 node gửi (một node cho mỗi số nút 1–9, mỗi hàng 3 nút) chọn bằng node `Button count`.
- n8n **không cho kích hoạt workflow** nếu sub-workflow nó gọi chưa kích hoạt: workflow nào gọi `request_approval` thì `request_approval` phải active. Lời gọi tiếp tục của node Wait đi qua đường /webhook-waiting/<execution> chung của n8n.
- `resume_url` n8n sinh dạng `http://localhost:5678/webhook-waiting/<execution>?signature=...`; poller và watchdog giữ nguyên đường dẫn và chữ ký, chỉ đặt gốc là `http://localhost:5678` (chạy trong cùng container n8n). URL không có dạng `/webhook-waiting/...` thì bị bỏ, không gọi.

### Kiểm tay
Lệnh thử `/demo_approval` và workflow `demo_approval` đã gỡ ở Task 5. Đã kiểm tay trên điện thoại 2026-11-19 (bấm Ok, bấm Góp ý rồi gõ chữ, bấm hai lần chỉ một lần chạy). Từ nay kiểm bằng luồng thật ở P3 (INT-2 xác nhận thông tin, IMG-2 duyệt ảnh).

## approval_watchdog và error_handler (Task 5)
- `approval_watchdog` chạy mỗi phút: lượt chờ duyệt (`waiting` hoặc `awaiting_text:*`) quá `settings.approval_remind_hours` (12) thì nhắc một lần (ghi `reminded_at`); quá `approval_expire_hours` (48) thì `state=expired`, gọi `resume_url` với `{"choice":"expired","text":""}` để execution đang chờ kết thúc (workflow nào dùng `request_approval` phải xử lý choice `expired`), nhắn Telegram và chuyển SKU sang `blocked` (ghi `status_before_block`, `last_error`). Giờ tính từ `created_at` theo settings hiện tại, nên thử nhanh bằng cách đặt tạm giá trị nhỏ (ví dụ 0.01 giờ) rồi đặt lại 12 và 48.
- `error_handler` là Error Workflow của `telegram_poller`, `request_approval`, `approval_watchdog` (mọi workflow mới phải đặt nó trong Settings → Error workflow). Tin báo: `⛔ <SKU> · <workflow> · <bước>` + `message_vi` + `action_vi` + gợi ý `/retry`. Workflow xử lý một SKU phải ném lỗi có chuỗi `[sku=A0123]` để error_handler biết SKU; lỗi từ host_bridge đã có `message_vi`/`action_vi` thì được tách ra. Lỗi trùng (cùng workflow, bước, SKU; không xét câu chữ vì câu chữ đổi khi mạng chập chờn) chỉ báo một lần mỗi 10 phút, riêng lỗi của `telegram_poller` không gắn SKU chỉ báo một lần mỗi giờ (bộ nhớ tĩnh của workflow), tránh dồn tin khi poller 10 giây lỗi liên tục (đã thấy 6 tin giống nhau trong một phút, 2026-11-24).
- Đã kiểm thật 2026-11-19 bằng SKU TEST1 (lỗi cố ý, thành `blocked` với `status_before_block=images_review`) và TEST2 (nhắc rồi hết hạn, thành `blocked`).
- API Data Table của n8n không xóa được hàng: hàng thử `TEST1`, `TEST2` (skus) và `wdtest01` (approvals) phải xóa tay trong giao diện n8n.