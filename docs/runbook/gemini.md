# Runbook: Gemini API (Xoay vòng nhiều khóa qua host_bridge — AI-1)

## Khóa API & Xoay vòng (`GEMINI_API_KEYS`)
- Khóa Gemini được khai báo trong file `.env` ở thư mục gốc repo, phân tách bằng dấu phẩy:
  ```env
  GEMINI_API_KEYS=AIzaSyKeyProject1...,AIzaSyKeyProject2...,AIzaSyKeyProject3...
  ```
- **Lưu ý quan trọng về hạn mức Google Free Tier:** Google tính trần `20 lượt/ngày` của `gemini-3.8-flash` theo từng **Google Cloud Project**, không tính theo từng key trong cùng 1 project. Mỗi key trong `GEMINI_API_KEYS` phải được tạo từ **một Project riêng biệt** (hoặc tài khoản Google riêng) trong Google AI Studio.
- Sau khi thêm/bớt khóa trong `.env`, khởi động lại Scheduled Task `camflow_host_bridge` rồi gõ `/ping` trên Telegram (hoặc xem `GET http://127.0.0.1:8790/health`) để kiểm `gemini.configured` và `gemini.available`.
- Chuỗi khóa chỉ nằm trong `.env`, được gửi qua header `x-goog-api-key` từ `host_bridge` và **không bao giờ** xuất hiện trong phản hồi HTTP, thông báo lỗi hay nhật ký.

## Model: đổi ở đâu
- Bảng `settings` trên n8n (Data Table id `ypqrUvm6vQ2RuXtF`): `gemini_model_text`, `gemini_model_vision`. Đổi giá trị là có hiệu lực ngay ở lần gọi kế tiếp, không cần sửa workflow hay khởi động lại `host_bridge`.
- Sai tên model → HTTP 404 `GEMINI_MODEL_NOT_FOUND` (dừng ngay ở khóa đầu tiên, không làm ảnh hưởng các khóa khác).

## Cơ chế cách ly & tự chuyển khóa (`POST /gemini/generate`)
| Tình huống từ Google | Xử lý của `host_bridge` |
| --- | --- |
| `200 OK` | Trả kết quả kèm `key_index` (`1..N`) và `pool: { configured, available }`; lượt kế tiếp xoay sang khóa tiếp theo (round-robin). |
| `429 RESOURCE_EXHAUSTED` (hết quota ngày) | Tạm cách ly khóa đó theo đúng `Please retry in …` của Google (mặc định 6 giờ nếu không ghi) và **tự thử ngay khóa khỏe kế tiếp trong cùng 1 yêu cầu**. |
| `429` theo phút / `503 UNAVAILABLE` / timeout mạng | Tạm nghỉ khóa đó 60 giây và **tự thử ngay khóa khỏe kế tiếp**. |
| `401` / `403` (khóa sai hoặc bị thu hồi) | Khóa hẳn khóa đó cho tới khi sửa `.env` và khởi động lại `host_bridge`; tự thử khóa kế tiếp. |
| `400` / `404` | Lỗi thuộc về tên model hoặc thân yêu cầu, dừng ngay và báo lỗi tiếng Việt (không thử sang khóa khác). |
| Mọi khóa đều đang cách ly | Trả `429 GEMINI_KEYS_EXHAUSTED` tiếng Việt nêu tổng số khóa và số phút sớm nhất mở lại. |

## Nhật ký token
`usageMetadata`: `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `totalTokenCount`. Model `gemini-3.8-flash` tốn khoảng 300 token suy nghĩ ngay cả cho việc nhỏ; workflow ghi `key_index` và tổng token vào log thực thi n8n.
