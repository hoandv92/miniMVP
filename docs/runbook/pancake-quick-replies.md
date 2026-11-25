# Mẫu trả lời nhanh Pancake: cấu trúc thật (phân tích 2026-11-25)

Nguồn: 3 file xuất từ Pancake (Koko, HomeHub, SteelMan; mỗi file một fanpage). File gốc nằm ngoài repo (Downloads của Bắp Đại Ca); tài liệu này chỉ ghi cấu trúc và quy tắc, không chép nội dung tin hay giá của shop. Dùng cho P7 (`PCK-1`, đẩy mẫu `/SKU` sang Pancake).

## Định dạng file xuất
- Sheet 1 `name,color`: một thẻ (tag) duy nhất, tên `TEST`, mỗi fanpage một màu.
- Sheet 2 cột `quickReplyIndex, topic, shortcut, message, photos, folders, files`.
- **Một mẫu = nhiều hàng cùng `quickReplyIndex` và cùng `shortcut`**; mỗi hàng là một phần gửi lần lượt: hoặc một tin chữ (`message`), hoặc một nhóm ảnh (`photos`, các địa chỉ `https://content.pancake.vn/...` cách nhau bằng xuống dòng). `folders` luôn trống; `files` là `[]`.
- `topic` là thẻ: `TEST` cho mẫu do hệ thống mới tạo, trống ở các mẫu cũ.

## Số liệu
| Fanpage | Hàng | SKU có mẫu `/SKU` | Có thêm `/fbSKU` | Phím tắt chung |
| --- | --- | --- | --- | --- |
| HomeHub | 81 | 19 | 3 | 23 |
| Koko | 162 | 41 | 12 | 23 |
| SteelMan | 76 | 15 | 6 | 25 |

- **Không SKU nào có mẫu ở hai fanpage**: mỗi SKU thuộc đúng một fanpage, khớp với `fanpages` trong `product_info.txt`.
- Phím tắt chung (khoảng 23–25 mỗi trang) là chữ cái đơn hoặc từ ngắn (`e`, `t`, `p`, `cod`, `fre`...): trả lời dùng chung của shop, **hệ thống không đụng tới**.
- Phím tắt khớp mẫu mã SKU (`^[A-Za-z]{1,3}\d{2,5}$`) là mẫu của sản phẩm; tiền tố `fb` là mẫu phản hồi khách.

## Hai loại mẫu theo sản phẩm
1. **`/SKU` (2–4 hàng, thường 3)**, thứ tự thật: **(1) tin giới thiệu** (mở đầu bằng chào có biến Pancake `#{FULL_NAME}`, mô tả sản phẩm, có xuống dòng); **(2) hàng ảnh**; **(3) tin giá** (mã SKU, khuyến mãi, bảng giá theo số lượng, câu hỏi chiều cao cân nặng để tư vấn size). Một số mẫu chỉ có tin chữ, không ảnh.
2. **`/fbSKU`**: một tin chữ ngắn ("đây là phản hồi của khách đã mua") kèm hàng ảnh feedback thật. Spec G2 đã hoãn loại này, không làm ở mini-MVP.

## Điểm lệch so với plan và spec hiện tại (cần quyết trước P4 Task 9 và P7)
1. **Thứ tự phần**: plan P7 ghi "ảnh → giới thiệu → cam kết + giá"; mẫu thật là **giới thiệu → ảnh → giá**.
2. **Tin giá không phải một `{PRICE}`**: mẫu thật có bảng giá theo số lượng (1 cái, 2 cái, 3 cái, 4 cái; có phí giao hàng ở mức 1 và miễn phí giao hàng từ mức 2), phần trăm giảm và giá gốc. Spec hiện chỉ có `sell_price_usd` và `promo` (không chứa số tiền). Cần biết bảng giá theo số lượng lấy từ đâu (thêm vào `product_info.txt`?) và công thức nào.
3. **Cam kết (`{POLICY}`) không xuất hiện** trong mẫu thật: nên là tuỳ chọn (Bắp Đại Ca đã đồng ý 2026-11-25).
4. **Chữ số dạng in đậm Unicode** (𝟓𝟎%, 𝟏𝟒$) và chữ in đậm (𝐅𝐑𝐄𝐄𝐒𝐇𝐈𝐏) dùng để nhấn mạnh. Phép kiểm số (chặn số sai) phải hiểu cả các chữ số này, nếu không số sai in đậm sẽ lọt qua.
5. **Lời phí giao hàng khác nhau theo fanpage** (một trang ghi số tiền, trang khác chỉ ghi chữ) nên là cấu hình riêng của fanpage.
6. **Ảnh phải tải lên kho ảnh của Pancake** (địa chỉ `content.pancake.vn`) trước khi gắn vào mẫu: việc của P7 Task 1.

## Quy tắc đồng bộ khi đẩy mẫu (P7)
- Tìm mẫu theo phím tắt = mã SKU; **đã có thì dừng và báo**, không ghi đè (PB-5), kể cả mẫu cũ không có thẻ.
- Gắn thẻ `TEST`; mỗi SKU mỗi fanpage một lần; chỉ đẩy lên đúng fanpage ghi trong `product_info.txt`.
- Không đụng phím tắt chung.
