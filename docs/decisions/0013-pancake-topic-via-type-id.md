# 0013 — Thẻ TEST của mẫu Pancake gắn tự động bằng `type_id`
- **Date:** 2026-12-10
- **Status:** `ACCEPTED` — Bắp Đại Ca duyệt 2026-12-10; thay quyết định "gắn tay" của P7 Task 4.

## Context
P7 Task 4 chọn để Bắp Đại Ca gắn thẻ TEST bằng tay vì chưa rõ cách gửi qua API. Đọc cài đặt thật của trang (2026-12-10): `settings.quick_reply_types = [{id, text, color}]` (ví dụ `{id:"00ff291789552112555", text:"TEST"}`) và các mẫu gắn thẻ có `type_id` = `id` đó, `type = null`.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Giữ gắn tay | Không thêm code | Dễ quên, mỗi mẫu một thao tác |
| B. Mã thẻ cố định trong cấu hình | Đơn giản | Mỗi trang có thể khác mã, sai âm thầm |
| C. Đọc `quick_reply_types` của chính trang, tìm thẻ có `text` = `TEST` (không phân biệt hoa thường), đặt `id` vào `type_id` | Đúng theo từng trang, không cấu hình thêm | Phải giữ `quick_reply_types` qua bước thu gọn trả lời |

## Decision
C. `find` trả `type_id` (hoặc `null`); `build` đặt vào mẫu mới. Trang không có thẻ TEST thì để trống và tin báo nhắc gắn tay. Cổng thật SteelMan 2026-12-10 13:57: Pancake nhận `type_id`.

## Consequences
- Sau khi tạo, hệ thống không sửa mẫu; đổi thẻ win/failed vẫn làm tay.
- Route `/logic/pancake-reply` nhận `type_id` tùy chọn; hợp đồng dòng P7 đã cập nhật.
