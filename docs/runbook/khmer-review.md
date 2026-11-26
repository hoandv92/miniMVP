# Đọc duyệt bản Khmer (P4 Task 11, KM-1)

Mục tiêu (giai đoạn 5 của spec chi tiết): một nhân viên Campuchia đọc **5 bài** và **5 mẫu trả lời nhanh** bản Khmer do `khmer_translation` tạo, xác nhận **không có lỗi làm khách hiểu sai**. Phép kiểm tự động (KM-2) đã chặn số lạ, tiền sai, chữ Việt và chỗ trống; bảng này kiểm phần máy không kiểm được: nghĩa, giọng văn, câu tự nhiên.

**Trạng thái:** chưa đọc. Mục này còn mở cho tới khi bảng dưới có đủ 10 dòng do người đọc ghi. Không điền thay người đọc.

## Cách làm

1. Chọn 5 SKU đã qua `khmer_translation` (trạng thái `waiting_video` trở đi). Nên có ít nhất một SKU có khuyến mãi, một SKU không có khuyến mãi, một SKU lên nhiều fanpage.
2. Với mỗi SKU, mở `sku\<SKU>\03_content\`:
   - một fanpage: `post_km.txt`, `quick_reply_1_km.txt`, `quick_reply_2_km.txt`;
   - nhiều fanpage: các file đó trong `03_content\<fanpage>\` (đọc fanpage đầu tiên, ghi mã fanpage vào bảng).
   Bản tiếng Việt để so: `post_vi.txt`, `quick_reply_1_vi.txt`, `quick_reply_2_vi.txt` cùng thư mục; giá và khuyến mãi gốc ở `00_source\product_info.txt`.
3. Mỗi SKU ghi 2 dòng: dòng bài (`post_km`) và dòng mẫu trả lời (`quick_reply_1_km` + `quick_reply_2_km` đọc liền theo thứ tự gửi khách: ảnh → giới thiệu → giá).
4. Người đọc kiểm:
   - nghĩa đúng bản tiếng Việt, không thêm hứa hẹn hay ưu đãi nào;
   - giá đúng `sell_price_usd`, số khuyến mãi đúng `product_info.txt`, không có phí giao hàng;
   - bài kết thúc bằng `(SKU)`; mẫu trả lời không có mã SKU, không có tên shop;
   - `#{FULL_NAME}` còn nguyên (Pancake điền tên khách);
   - câu tự nhiên với khách Campuchia, không gượng, không sai chính tả.
5. Kết luận mỗi dòng: `đạt`, `sửa nhẹ` (hiểu đúng nhưng nên đổi chữ) hoặc `sai nghĩa` (khách có thể hiểu sai). Có `sai nghĩa` thì ghi rõ câu sai và câu đúng vào cột ghi chú, rồi báo Bắp Đại Ca để sửa `sop/prompts/translate_khmer.md`.

Đạt khi cả 10 dòng không có `sai nghĩa`.

## Kết quả

Ngày đọc: ____  Người đọc: ____

| # | SKU | Fanpage | Mã tin | Người đọc | Kết luận | Ghi chú |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | | | `post_km` | | | |
| 2 | | | `post_km` | | | |
| 3 | | | `post_km` | | | |
| 4 | | | `post_km` | | | |
| 5 | | | `post_km` | | | |
| 6 | | | `quick_reply_1_km` + `quick_reply_2_km` | | | |
| 7 | | | `quick_reply_1_km` + `quick_reply_2_km` | | | |
| 8 | | | `quick_reply_1_km` + `quick_reply_2_km` | | | |
| 9 | | | `quick_reply_1_km` + `quick_reply_2_km` | | | |
| 10 | | | `quick_reply_1_km` + `quick_reply_2_km` | | | |

## Kiểm chạy thật (2026-11-25, chưa phải kết quả đọc của người Campuchia)
- SKU `GF393` (fanpage `steelman`): `/retry GF393` → 3 bài qua kiểm → Bắp Đại Ca chọn bài → 2 mẫu trả lời → dịch Khmer → `checks.json` `ok: true` (giá `$11`) → trạng thái `waiting_video`. Các file nằm ở `03_content\`.
- Quan sát cho người đọc: bản Khmer của bài, mẫu giới thiệu, mẫu giá đã tạo; tin giá chỉ có giá và câu xin số điện thoại, địa chỉ. Chưa ai đọc, bảng ở trên vẫn trống.


## Chạy thật với tiêu chuẩn nội dung (2026-11-25, Task 15)
- SKU `GF393` (fanpage `steelman`): `/retry GF393` → AI viết 3 bài một lần, cả 3 qua kiểm ngay (không viết lại lần nào; execution `content_writing` 44624 chỉ có một lần gọi AI) → Bắp Đại Ca chọn bài 2 → 2 mẫu trả lời → dịch Khmer → `checks.json` `ok: true` → `waiting_video`.
- Bài tiếng Việt: 208–264 ký tự, 4–5 dòng, 4–5 emoji đầu dòng không trùng; bài 1 đúng 4 dòng (cấu trúc page). Bản Khmer giữ đúng 5 dòng, kết thúc `(GF393)`.
- Mẫu `/SKU`: tin giới thiệu có câu kiểm hàng, tin giá "giá chỉ" kèm `$11`, không có "chỉ còn" hay "tiết kiệm".
- Lỗi thấy khi đọc (phép kiểm chưa bắt): 4 trên 5 dòng của bài Khmer kết thúc bằng dấu "。" thay vì dấu Khmer "។". Xử lý ở Task 16.
- Bắp Đại Ca nhận xét: câu đầu phải là câu hook về điểm nổi bật của sản phẩm, không bối cảnh, không đại từ nhân xưng (amend câu hook, Task 16).

## Chạy thật sau luật hook và sửa prompt (2026-11-25 23:02, giờ máy)
- Trước đó 4 lần `/retry` lỗi: prompt viết bài bị chèn đôi brief và luật (14.340 ký tự), Google trả 503 khi bận; relay báo sai thành hết hạn mức. Sửa ở `91689f6` (báo đúng 503) và `6fd2625` (prompt còn 8.639 ký tự).
- `GF393`: 3 bài qua kiểm ngay, hook không đại từ, 3 góc khác nhau (thiết kế, chất liệu, khóa), 199–230 ký tự, 4 dòng. Bắp Đại Ca chọn bài 1 → mẫu `/SKU` → dịch Khmer → `checks.json` `ok: true` → `waiting_video`.
- Bản Khmer: 4 dòng như bản Việt, cả 4 dòng dùng "។", không còn "。".
- Cần người đọc để ý: AI tự thêm "ngăn chứa" (bài 2, không chọn) không có trong brief; tin giới thiệu có "đang rất hot" (Khmer: "កំពុងតែលក់ដាច់ខ្លាំង", đang bán rất chạy) là lời kích cầu chung, không có số.

## Chạy thật với giọng văn cảm xúc (2026-11-25 23:28, giờ máy, Task 17)
- `GF393`: prompt viết bài 6,6 nghìn ký tự; 3 bài qua kiểm ngay, hook mở bằng "Chiếc túi…" kèm cảm giác (cá tính, gọn gàng, lịch lãm), 214–232 ký tự, 4 dòng. Bắp Đại Ca chọn bài 3 (`pain_solution`) → mẫu `/SKU` → dịch Khmer → `checks.json` `ok: true` → `waiting_video`.
- Bản Khmer giữ 4 dòng, dùng "។", không còn "。".
- Nhận xét: bài bớt chữ kỹ thuật nhưng mức cảm xúc thay đổi giữa các lượt; ba bài chưa thật sự ba cảm xúc khác nhau. Tin giới thiệu `/SKU` vẫn kể tính năng khô (prompt mẫu trả lời chưa đổi giọng).
- Cần người Campuchia đọc: dòng 2 bản Khmer ("ធ្វើឱ្យកំពិតទូរស័ព្ទ…") có thể dùng từ chưa tự nhiên; MeoHuHong không kiểm được nghĩa tiếng Khmer.

## Model dự phòng Gemini (2026-11-26, Task 19–22)
- Sáng 2026-11-26 Google quá tải `gemini-3.5-flash` và `gemini-3.8-flash` gần như cả buổi (503, treo quá 45 giây, cộng một số khóa hết lượt ngày 429). Relay chỉ đổi khóa (trước Task 19) báo lỗi sau 158 và 225 giây; relay có model dự phòng cứu được mọi lượt đo.
- 09:11: viết bài bằng `gemini-3.8-flash` (21 giây); dịch Khmer bằng `flash-lite` (100 giây).
- 09:23: viết bài bằng `flash-lite` sau khi bỏ hai model chính (65 giây); bài trượt sau một lần viết lại (hook có "anh") → thêm viết lại lần hai.
- 09:34: viết bài bằng `flash-lite` (104 giây), qua sau một lần viết lại; bài 1 và bài 2 mở gần như cùng câu → thêm phép kiểm câu mở trùng trong vòng (Task 21).
- 09:58: bài đúng hook nhưng quá dài, `flash-lite` viết lại cả bài và thêm "anh" vào hook, hai lần → sửa lời nhắc viết lại kèm nguyên văn bài và chỉ sửa đúng chỗ lỗi (`b7847c4`).
- 10:06 (Task 22, nhánh đã gộp): viết bài bằng `gemini-3.5-flash` 14,6 giây, một lần viết lại 9,4 giây giữ nguyên hook, chỉ rút gọn; mẫu `/SKU` bằng `flash-lite` 7,6 giây (sau 429/503 trên hai model chính, chuyển trong 7 giây); dịch Khmer 1,9 giây; `checks.json` `ok: true`, bản Khmer 5 dòng, không còn "。".
- Bản Khmer và mẫu do `flash-lite` viết cần người Campuchia đọc kỹ hơn.
