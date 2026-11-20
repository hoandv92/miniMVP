# Runbook: Gemini API

## Khóa và credential
- Khóa API **chỉ** nằm trong credential n8n loại *Google Gemini(PaLM) API* tên **`gemini_api`**. Không có trong `.env`, repo hay workflow.
- Workflow tham chiếu theo TÊN: `credentials: { googlePalmApi: { name: "gemini_api" } }`. Node HTTP Request dùng `authentication: predefinedCredentialType`, `nodeCredentialType: googlePalmApi`.
- Đổi khóa: n8n → Credentials → `gemini_api` → sửa. Không cần sửa workflow.

## Model: đổi ở đâu
- Bảng `settings` (Data Table id `ypqrUvm6vQ2RuXtF`): `gemini_model_text`, `gemini_model_vision`. Đổi giá trị là có hiệu lực ở lần gọi sau, không sửa workflow.
- Tên sai → HTTP 404 `NOT_FOUND` ("models/… is not found").

## Đã kiểm bằng gọi thật (2026-11-20, khóa gói Free)
| Việc | Model | Kết quả |
| --- | --- | --- |
| Chữ vào, JSON ra | `gemini-3.8-flash` | Chạy, JSON đúng `responseSchema` |
| Ảnh vào, JSON ra | `gemini-3.8-flash` | Chạy, 1 ảnh 800x800 ≈ 1088 token ảnh |
| Ảnh vào hoặc chữ vào | `gemini-nano-banana-2.1` | **Không dùng được với khóa này**: 429, `limit: 0` (không có hạn mức Free cho model này). Tài liệu mô tả đây là model SINH/SỬA ảnh, không phải model phân tích. |

Lúc kiểm, `settings.gemini_model_vision` = `gemini-3.8-flash` (không phải nano-banana). Khuyến nghị giữ như vậy cho phân tích/chấm điểm ảnh. Sinh ảnh làm ở Flow, không qua Gemini API.

## Lỗi thường gặp (mẫu thật: `host_bridge/test/fixtures/gemini/`)
| HTTP | `error.status` | Nghĩa | Xử lý |
| --- | --- | --- | --- |
| 429 | `RESOURCE_EXHAUSTED` | Hết hạn mức (RPM/TPM/ngày) hoặc model không có hạn mức ở gói hiện tại | Đọc `message` ("Please retry in …"). Không gọi dồn. Hết ngày: chờ, hoặc bật thanh toán trong Google AI Studio, hoặc đổi model ở `settings`. Báo Telegram, SKU `blocked` |
| 503 | `UNAVAILABLE` | Model quá tải, tạm thời | Thử lại tối đa 2 lần, giãn 10–30 s |
| 404 | `NOT_FOUND` | Sai tên model | Sửa `settings` |
| không có | n8n `timeout of 120000ms exceeded` | Gemini treo | Coi như 503 |
| 400 | `INVALID_ARGUMENT` | Body sai (chưa gặp khi kiểm, theo tài liệu) | Lỗi code, không thử lại |
| 200 | `finishReason` ≠ `STOP` hoặc `promptFeedback.blockReason` | Bị chặn an toàn / cắt (theo tài liệu, chưa gặp) | Không có `parts[0].text`; coi như sai schema |

Trong 3 lần gọi chữ liên tiếp đã gặp 1 treo 120 s và 1 lỗi 503, nên workflow phải đặt timeout rõ và thử lại có giới hạn.

## Nhật ký token
`usageMetadata`: `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `totalTokenCount`. Model 3.8 flash tốn khoảng 300 token "suy nghĩ" ngay cả cho việc nhỏ; tính vào tổng.
