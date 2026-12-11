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
- Sai tên model → model đó bị bỏ qua 1 giờ và relay dùng model dự phòng kế tiếp trong `sop/gemini.json`; chỉ khi model sai tên là model cuối của chuỗi mới trả HTTP 404 `GEMINI_MODEL_NOT_FOUND` (amend 2026-11-26).
- **Cảnh báo:** gõ sai `gemini_model_text`/`gemini_model_vision` thì mọi bước lặng lẽ chạy bằng model dự phòng; chỉ tin chọn bài (`content_writing`) và tin dịch Khmer xong báo "model dự phòng". Thấy cảnh báo này liên tục thì kiểm tên model trong `settings` và dòng `attempts` trong `D:\camflow\logs\host_bridge-<ngày>.jsonl` (404 nghĩa là sai tên).
- Chuỗi model dự phòng, thời gian chờ mỗi lần gọi và thời gian nghỉ của model: `sop/gemini.json` (đọc lại khi file đổi, không cần khởi động lại). Một lần gọi không bao giờ chờ quá phần còn lại của hạn 200 giây cho cả lượt.

## Cơ chế cách ly & tự chuyển khóa (`POST /gemini/generate`)
| Tình huống từ Google | Xử lý của `host_bridge` |
| --- | --- |
| `200 OK` | Trả kết quả kèm `key_index` (`1..N`) và `pool: { configured, available }`; lượt kế tiếp xoay sang khóa tiếp theo (round-robin). |
| `429 RESOURCE_EXHAUSTED` (hết quota ngày) | Tạm cách ly khóa đó theo đúng `Please retry in …` của Google (mặc định 6 giờ nếu không ghi) và **tự thử ngay khóa khỏe kế tiếp trong cùng 1 yêu cầu**. |
| `429` theo phút / `503 UNAVAILABLE` / timeout mạng | Tạm nghỉ cặp (khóa, model) đó 60 giây và **tự thử ngay khóa khỏe kế tiếp**. Một model gặp `model_overload_hits` lần 503 hoặc timeout trong một lượt thì nghỉ `model_pause_ms` cho mọi khóa và relay chuyển sang model dự phòng (amend 2026-11-26). |
| `401` / `403` (khóa sai hoặc bị thu hồi) | Khóa hẳn khóa đó cho tới khi sửa `.env` và khởi động lại `host_bridge`; tự thử khóa kế tiếp. |
| `400` | Thân yêu cầu sai: dừng ngay và báo lỗi tiếng Việt (không thử sang khóa khác). |
| `404` | Model sai tên: model cuối của chuỗi thì dừng và báo lỗi; model ở giữa chuỗi thì bỏ qua 1 giờ, thử model kế tiếp. |
| Mọi khóa và model đều đang nghỉ | Trả `503 GEMINI_OVERLOADED` nếu chỉ vì quá tải (không cần thêm khóa), hoặc `429 GEMINI_KEYS_EXHAUSTED` nếu có hết hạn mức; tin tiếng Việt nêu các model đã thử. Mọi lần thử ghi vào dòng `attempts` của nhật ký. |

## Nhật ký token
`usageMetadata`: `promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `totalTokenCount`. Model `gemini-3.8-flash` tốn khoảng 300 token suy nghĩ ngay cả cho việc nhỏ; workflow ghi `key_index` và tổng token vào log thực thi n8n.

## Đo phân tích 10 ảnh (2026-12-11)
Plan `docs/plans/2026-12-11-image-select-facts-plan.md` Task 1 (`INT-2`). Script đo một lần: `host_bridge/scripts/analysis-trial.ts` (chạy trong `host_bridge`: `npx tsx scripts/analysis-trial.ts <SKU> [--model=<tên>]`). Script lấy tối đa 10 ảnh `.jpg/.jpeg/.webp` nặng nhất trong `00_source` (kể cả thư mục con, tổng ≤ 14.000.000 byte thô), dựng yêu cầu như bước phân tích của `sku_intake` (prompt `analyze_product.md` + `responseSchema` của brief) và thêm `image_facts`, `image_fact_sources`; chỉ đọc thư mục SKU, không ghi gì. Lần đo cho mỗi lượt gọi chờ tới 180 s và không dùng model dự phòng, để thấy đúng thời gian thật.

- **SKU:** H0422 (đài radio loa kèn). Model `gemini-3.8-flash`.
- **Ảnh:** 10 ảnh, 4.908.420 byte thô: 4 ảnh `主图` (02, 03, 04, 05) và 6 ảnh `描述图` (01, 03, 04, 05, 07, 08). Kho có 13 ảnh JPG (tổng ≈ 5,1 MB, dưới trần 14 MB); trần **10 ảnh** loại 3 ảnh nhẹ nhất: `主图_01`, `描述图_06`, `描述图_02`.
- **Thời gian:** lần 1: 36,8 s cả lượt (khóa 1 và 2 bị `503` mất 8,3 s + 2,6 s, khóa 3 trả lời trong 25,9 s); lần 2: 28,4 s (khóa 1 trả lời ngay, 28,3 s). Thời gian một lần gọi thật 26–28 s.
- **Token** (lần 1 / lần 2): `promptTokenCount` 11.853 / 11.853 (ảnh 10.890, chữ 963), `candidatesTokenCount` 490 / 482, `thoughtsTokenCount` 1.218 / 1.269, `totalTokenCount` 13.561 / 13.604. Lần 2 có `cachedContentTokenCount` 9.813 (Google tự lưu đệm).
- **Đọc đúng (cả hai lần, ở `image_facts`):** nặng 560 g; kích thước 14.5*10.5*22 cm; Bluetooth 5.4; FM 87~108MHz, AM 510~1730MHz, SW 7.8~16.2MHz (chép đúng như ảnh `描述图_04`; ảnh này ghi AM bằng MHz, nhãn sau máy ghi KHz, AI không tự sửa); bộ sản phẩm gồm thân máy, cáp sạc, loa kèn; thẻ TF tối đa 64G (có thật trên `主图_05`: 最大支持64G). Chữ Trung được dịch đúng; số model `MD-1319BT` thấy trên ảnh nhưng không bị đưa vào. Tên ảnh nguồn trỏ đúng ảnh có chữ.
- **Thiếu:** pin 18650 lithium 3.7V, loa kèn tháo rời (lỗ cắm, để trang trí), ăng-ten kéo dài: cả ba chỉ in trên `描述图_06`, ảnh này **không được gửi** vì nằm ngoài 10 ảnh nặng nhất. Hỗ trợ Bluetooth/thẻ TF/USB và ăng-ten kéo dài có ở `selling_points`/`fragile_details` nhưng không thành câu `image_facts` (chỉ 6 câu mỗi lần). Lần 2 trả `sizes` rỗng (lần 1 có).
- **Bịa:** không thấy câu `image_facts` nào bịa. Không có "HiFi" ở cả hai lần. `AUX`, `Type-C` ở `selling_points` lần 2 có thật trên `主图_05`.
- **Kết luận:** một lượt 10 ảnh (4,9 MB) mất 26–37 s, **dưới ngưỡng dừng 100 s** và dưới thời gian chờ ảnh 75 s của relay (`image_call_timeout_ms`); không cần giảm số ảnh hay đổi cách gửi. Chú ý cho Task 2: ảnh nhiều thông số nhất (`描述图_06`, 213 KB) bị bỏ vì chọn theo dung lượng; ảnh mô tả nhẹ thường là ảnh chữ. Mỗi lần đo tốn một lượt hạn mức của một khóa.
