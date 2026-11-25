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
1. **`/SKU` (2–4 hàng, thường 3)**. Thứ tự gửi cho khách do Bắp Đại Ca chốt (2026-11-25): **(1) ảnh → (2) giới thiệu → (3) giá**. Tin giới thiệu mở đầu bằng chào có biến Pancake `#{FULL_NAME}`; tin giá có mã SKU, giá, lời kích cầu và câu hỏi tư vấn (màu, size). Một số mẫu chỉ có tin chữ, không ảnh. *Lưu ý: thứ tự hàng trong file xuất không phải thứ tự gửi (lúc đầu MeoHuHong đọc nhầm, đã sửa).*
2. **`/fbSKU`**: một tin chữ ngắn ("đây là phản hồi của khách đã mua") kèm hàng ảnh feedback thật. Spec G2 đã hoãn loại này, không làm ở mini-MVP.

## Quy tắc nội dung đã chốt (Bắp Đại Ca, 2026-11-25)
- **Một giá duy nhất**: giá nhập ở `product_info.txt` (`sell_price_usd`) là giá bán tới tay khách, không đổi theo giảm giá hay khuyến mãi. Tin giá `/SKU` lấy thẳng giá này (`{PRICE}`).
- **Khuyến mãi, ưu đãi, giảm giá chỉ là lời kích cầu**, đánh vào tâm lý khách, không liên quan tới giá (`{PROMO}`, tuỳ chọn, không chứa số tiền).
- **Không có phí giao hàng** trong `/SKU` và `/fbSKU`: nhân viên tính riêng.
- **Không có chỗ trống cam kết** (amend 2026-11-25, bỏ cam kết): mẫu thật không có đoạn cam kết cố định, nên đã bỏ `{POLICY}` và `policy_vi`/`policy_km`. AI được viết lời kích cầu và lời trấn an chung (ưu đãi, cam kết chất lượng) trong mẫu `/SKU`, kể cả khi không có khuyến mãi, nhưng không viết chữ số hay thời hạn cụ thể. Bài đăng fanpage không có câu cam kết.
- Trong 3 file xuất có một số tin cũ (mã thử như `H0202`, thẻ `TEST`) ghi bảng giá theo số lượng kèm phí giao hàng và phần trăm giảm. Đó là kiểu cũ, **không phải khuôn của hệ thống mới**; hệ thống không đọc hay sao chép chúng.

## Điều cần chú ý khi viết kiểm tra
1. **Chữ số in đậm Unicode** (như 𝟓𝟎%, 𝟏𝟒$) và chữ in đậm xuất hiện trong mẫu cũ. Phép kiểm số (chặn số sai) phải hiểu cả các chữ số này, nếu không số sai in đậm sẽ lọt qua.
2. **Ảnh phải tải lên kho ảnh của Pancake** (địa chỉ `content.pancake.vn`) trước khi gắn vào mẫu: việc của P7 Task 1.

## Quy tắc đồng bộ khi đẩy mẫu (P7)
- Tìm mẫu theo phím tắt = mã SKU; **đã có thì dừng và báo**, không ghi đè (PB-5), kể cả mẫu cũ không có thẻ.
- Gắn thẻ `TEST`; mỗi SKU mỗi fanpage một lần; chỉ đẩy lên đúng fanpage ghi trong `product_info.txt`.
- Không đụng phím tắt chung.
