# Hợp đồng: Telegram

Bot dùng **polling** (`getUpdates`), không bật webhook: máy không mở ra Internet. Bot có webhook thì `getUpdates` không chạy, nên P2 phải gọi `deleteWebhook` một lần và ghi chú vào runbook.

## Relay getUpdates trong host_bridge (TG-3)
Telegram đặt token trong đường dẫn URL (`/bot<TOKEN>/...`). Node HTTP Request của n8n không đọc được token từ credential Telegram (credential không có `authenticate`, biểu thức không có `$credentials`), nên n8n **không** tự gọi `getUpdates`/`deleteWebhook`. Hai việc này đi qua host_bridge, đọc `TELEGRAM_BOT_TOKEN` trong `.env`:
- `POST /telegram/get-updates` `{"offset"}` → `{"updates": [...]}`; host_bridge tự thêm `timeout=0` và `allowed_updates=["message","callback_query"]`.
- `POST /telegram/delete-webhook` → `{"ok": true}`; gọi một lần (ghi runbook).
- Thiếu token: 503 `TELEGRAM_UNAVAILABLE`. Telegram từ chối (ví dụ 409 do còn webhook, 401 sai token): 502 kèm `message_vi`/`action_vi`. Token không bao giờ có trong phản hồi, lỗi hay nhật ký.
- Gửi tin, nút bấm, `answerCallbackQuery`, `editMessageReplyMarkup`, `sendMediaGroup` vẫn do node Telegram của n8n làm với credential `telegram_bot`.

## telegram_poller (TG-1)
- Kích hoạt: Schedule mỗi 1 phút. Cài đặt workflow: không cho hai lượt chạy chồng nhau.
- Gọi relay `POST /telegram/get-updates` với `offset = settings.telegram_offset` (host_bridge thêm `timeout=0`, `allowed_updates=["message","callback_query"]`).
- Bỏ qua (không trả lời) mọi update không đến từ `settings.telegram_chat_id`. Ghi một dòng cảnh báo vào nhật ký.
- Xử lý xong mới lưu `offset = update_id + 1`. Lỗi giữa chừng thì không lưu, lượt sau xử lý lại. Vì vậy mọi lệnh phải chịu được việc chạy lại (idempotent).
- Định tuyến: lệnh `/...` → workflow tương ứng (Execute Workflow). `callback_query` → tìm `approvals`. Tin chữ thường khi có `approvals.state = awaiting_text` → góp ý của lượt đó. Video có chú thích là SKU → lưu vào `sku\<SKU>\video\` (VID-1).

## Lệnh
| Lệnh | Việc | Workflow |
| --- | --- | --- |
| `/ping` | Trả "pong" + giờ máy + trạng thái host_bridge và cầu dao Flow | `telegram_poller` |
| `/intake A0123` | Nhập SKU | `sku_intake` |
| `/video A0123` | Tìm video lại ngay | `khmer_translation` (nhánh video) |
| `/status A0123` | Trạng thái, vòng ảnh, ô giờ, mã bài, mã camp, lỗi gần nhất | `telegram_poller` |
| `/today` | Số SKU theo trạng thái, ô giờ đã xếp, SKU `blocked`, lượt chờ duyệt quá 12 giờ | `telegram_poller` |
| `/win A0123` | Đánh dấu win | `verdict` |
| `/fail A0123 <lý do>` | Đánh dấu failed, bắt buộc có lý do | `verdict` |
| `/relaunch A0123` | Lên lại mã win | `relaunch_winner` |
| `/addpage A0123 homehub` | Thêm fanpage cho mã đã lên sóng | `relaunch_winner` (nhánh addpage) |
| `/retry A0123` | Chạy lại từ bước bị `blocked` | theo `status_before_block` |
| `/pause`, `/resume` | Dừng hoặc chạy lại việc lên sóng | `settings.launch_paused` |
| `/resume_flow` | Mở lại cầu dao sinh ảnh | gọi `POST /flow/resume` |
| `/login_flow` | Mở Chrome của module để đăng nhập Google | gọi `POST /flow/open-login` |

Lệnh sai cú pháp: trả lời mẫu đúng, không làm gì.

## Nút bấm và chờ duyệt (TG-2)
- `callback_data` = `a:<approval_id>:<choice>`, tối đa 64 byte.
- `choice`: `ok`, `edit`, `redo`, `fb` (góp ý), `d1`/`d2`/`d3` (chọn bài), `now`, `next`, `v1`…`v9` (chọn video).
- Bấm nút: `answerCallbackQuery` ngay, gỡ bàn phím của tin cũ (`editMessageReplyMarkup`) để không bấm hai lần, rồi gọi `resume_url` với `{"choice", "text"}`.
- `edit` hoặc `fb`: bot hỏi lại một câu kèm ví dụ, đặt `approvals.state = awaiting_text`. Tin chữ kế tiếp là câu trả lời.
- Nhắc một lần sau `approval_remind_hours`. Quá `approval_expire_hours` thì `expired`, SKU `blocked`.

## Mẫu tin (tiếng Việt, ngắn)
- **Xác nhận thông tin (INT-2):** bảng các mục AI đề xuất, mỗi mục một dòng `key: value`. Nút: `Xác nhận`, `Sửa`. Ví dụ khi sửa: `colors: đen, bạc`.
- **Duyệt ảnh (IMG-2):** album 6 ảnh (`sendMediaGroup`), chú thích ảnh đầu "A0123 · vòng 2 · bối cảnh: …". Tin sau có điểm AI chấm và lý do của từng ảnh. Nút: `Duyệt`, `Góp ý`, `Làm lại cả bộ`. Ví dụ góp ý: `2,4: tay méo; 4: sai màu nắp`.
- **Chọn bài (TXT-1):** 3 tin, mỗi tin một bài tiếng Việt có ghi kiểu bài. Tin cuối có nút `Bài 1`, `Bài 2`, `Bài 3`, `Viết lại`.
- **Chọn giờ (SCH-1):** tóm tắt (tên, fanpage, video, giá trong mẫu) + giờ dự kiến của cả hai lựa chọn. Nút: `Đăng ngay`, `Đăng ngày hôm sau`.
- **Báo lên sóng:** từng fanpage: giờ đăng, mã bài, tên camp, ngân sách. Có cảnh báo nếu đang `meta_dry_run`.
- **Báo lỗi (OPS-1):** `⛔ A0123 · <workflow> · <bước>` + `message_vi` + `action_vi` + gợi ý `/retry A0123`.

## Giới hạn đã biết
- Bot chỉ tải được file tối đa 20 MB. Video lớn hơn: trả lời "Video quá 20 MB, hãy bỏ vào D:\camflow\sku\A0123\video\ rồi gõ /video A0123".
- Một album tối đa 10 ảnh.
