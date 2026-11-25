# Fixture phản hồi Gemini (thật, 2026-11-20)

Lấy từ lần gọi thật qua n8n (node HTTP Request, credential `gemini_api`, endpoint `v1beta/models/{model}:generateContent`). Không có khóa API trong file. Trường `thoughtSignature` (chuỗi bí mật dài do model sinh) đã thay bằng `<stripped>`.

Mỗi file: `{ _note, model, httpStatus, body }` (`body` = nguyên văn JSON Gemini trả về).

| File | Tình huống | Dùng cho |
| --- | --- | --- |
| `text-json.json` | Prompt chữ, `responseMimeType: application/json` + `responseSchema`, HTTP 200. JSON nằm trong `candidates[0].content.parts[0].text` (là **chuỗi**, phải `JSON.parse`). | Test bóc tách phản hồi (Task 4, 8) |
| `vision-json.json` | 1 ảnh `inline_data` (webp 800x800) + prompt, trả JSON, HTTP 200. `usageMetadata.promptTokensDetails` tách IMAGE/TEXT. | Test bóc tách phản hồi có ảnh |
| `error-invalid-model.json` | Tên model sai: HTTP 404, `status: NOT_FOUND`. | Báo "sai tên model" |
| `error-quota-429.json` | Model không có hạn mức trên gói Free: HTTP 429, `status: RESOURCE_EXHAUSTED`, `details[].violations`, chữ "Please retry in …" trong `message`. | Báo "hết hạn mức", không tự thử lại dồn dập |
| `error-invalid-key-400.json` | Khóa sai hoặc hết hạn: HTTP 400 `INVALID_ARGUMENT`, `details[].reason` `API_KEY_INVALID` (không phải 401/403). | Cách ly khóa, đổi khóa kế tiếp |
| `error-unavailable-503.json` | Model quá tải: HTTP 503, `status: UNAVAILABLE`. Tạm thời, thử lại được. | Thử lại có giãn cách |
| `error-timeout.json` | Gemini không trả lời trong 120 s: không có HTTP status, n8n báo `NodeApiError` / `timeout of 120000ms exceeded`. | Xử lý quá hạn |

Lưu ý: khi lấy `text-json`, 3 lần gọi chữ liên tiếp đã gặp 1 lần treo 120 s và 1 lần 503 trong 3 lần gọi liên tiếp (xem `docs/runbook/gemini.md`).
