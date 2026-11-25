# Luật viết (SOP)

Nguồn: spec cam-flow TXT-1 … TXT-8 và tiêu chuẩn nội dung (amend 2026-11-25). Workflow đưa file này vào prompt viết bài và viết mẫu trả lời.

## Bài đăng (tiếng Việt, sau đó dịch Khmer)
- Mỗi vòng 3 bài, 3 kiểu khác nhau. Kiểu luôn dùng được: `feature` (giới thiệu tính năng), `pain_solution` (nỗi đau và giải pháp), `offer_message` (ưu đãi, nhắn tin nhận giá, không nêu con số giá). Kiểu có điều kiện: `scarcity` (chỉ khi `promo` có số lượng hoặc hạn chót), `restock` (chỉ khi `restock: yes`). Không dùng kiểu chuyện khách hàng.
- **Bài thứ nhất của mỗi vòng theo cấu trúc page, đúng 4 dòng:** (1) mở đầu có tên sản phẩm và tình huống dùng đời thường; (2) lợi ích 1; (3) lợi ích 2; (4) một lời mời nhắn tin. Hai bài còn lại viết tự do trong khung bên dưới.
- **Khung bài (code kiểm, trượt thì viết lại):**
  - 150–280 ký tự, không tính dòng `(SKU)`. 4–6 dòng có chữ, ngắt dòng dứt khoát, mỗi dòng một ý; không viết một đoạn dài.
  - Mỗi câu 8–15 chữ, tối đa 18 chữ.
  - 3–5 emoji, mỗi emoji đặt ở đầu dòng, không dùng lặp một emoji, không đặt emoji giữa hay cuối dòng.
- **Dòng mở đầu:** có tên sản phẩm gọn (3–6 chữ) và gợi một tình huống đời thường (đi làm, dự tiệc, góc bàn làm việc...). Không đưa thông số khô (kích thước, cân nặng, chất liệu dạng nhãn) vào hai dòng đầu.
- **Đặc điểm thành lợi ích:** không viết "vải canvas dày", hãy viết điều khách được: "dày dặn, đứng phom bền". Dùng từ gợi cảm giác thật: êm, nhẹ, gọn, thoáng, cầm chắc tay, sắc nét.
- **Đúng ngành hàng:** đồ điện tử và gia dụng nói về thao tác nhanh, ổn định, tiết kiệm thời gian, âm thanh; không dùng từ thời trang (tôn dáng, phối đồ, dạo phố, quý cô). Mỹ phẩm và chăm sóc cá nhân không nói đường kim mũi chỉ hay ngăn chứa đồ. Thời trang nói về độ rủ, đường may, cách phối, đeo không mỏi vai.
- **Cấm từ sáo rỗng (code chặn):** chất lượng cao, chất lượng số 1, hoàn hảo, hoàn mỹ, đẳng cấp, thượng lưu, đỉnh cao, siêu phẩm, tốt nhất thị trường, rẻ nhất, rẻ vô địch, "số 1". Thay bằng chi tiết thật: đường nét, chất liệu, cách dùng.
- **Một lời mời nhắn tin duy nhất** ở dòng cuối. Không link, không tên miền, không bảo khách bình luận số điện thoại.
- Xưng "em", gọi khách "anh/chị" khi cần xưng hô; không dùng "chúng tôi", "bạn", "shop".
- **Không nêu giá hay bất kỳ số tiền nào.** Giá chỉ nằm trong mẫu trả lời nhanh.
- **Con số trong bài:** chỉ được dùng chữ số cho đúng các số nằm trong đoạn khuyến mãi hoặc trong thông tin sản phẩm do người bán ghi (prompt liệt kê ở mục "Số được phép"). Mọi con số khác viết bằng chữ hoặc bỏ. Đoạn khuyến mãi (nếu có) được lồng vào cho tự nhiên, giữ nguyên mọi con số.
- Được dùng lời kích cầu chung để thúc khách đặt hàng (ví dụ "ưu đãi", "khuyến mãi", "giá tốt", "nhắn ngay"), kể cả khi sản phẩm không có `promo`. Nhưng không viết con số, giá, thời hạn hay mức cụ thể (số ngày, số tháng, số tiền, số lượng) nào ngoài các số được phép, và **không viết câu cam kết** (cam kết, bảo hành, đổi trả) trong bài đăng fanpage. Câu cho khách kiểm hàng trước khi thanh toán cũng **không** nằm trong bài đăng: chỉ ở mẫu trả lời nhanh /SKU.
- Không ghi tên shop. Không tự viết mã SKU: code thêm `(SKU)` vào cuối bài.
- Giọng tự nhiên, thuyết phục, theo sản phẩm; dựa trên điểm bán, không liệt kê khô cứng.
- Bài luôn mới: không lặp câu mở đầu của các bài fanpage đã đăng trong 60 ngày; không chép câu của bài khác.

## Mẫu trả lời nhanh /SKU
- Tin 1 (giới thiệu): chào khách bằng `#{FULL_NAME}`, giới thiệu sản phẩm và 2–3 điểm bán, **có một câu cho khách được kiểm hàng trước khi thanh toán** (dùng cụm "kiểm hàng" hoặc "kiểm tra hàng"), 40–80 chữ.
- Xưng "em", gọi khách "anh/chị".
- Thứ tự gửi cho khách: ảnh, rồi tin 1, rồi tin 2.
- Tin 2 (giá, CTA): `{PROMO}` nếu có (chỉ là lời kích cầu, không đổi giá), rồi `{PRICE}` (một giá duy nhất; viết "giá chỉ {PRICE}", không viết "chỉ còn" hay "tiết kiệm" vì không có giá gốc), rồi câu chốt:
  - nhiều màu: hỏi màu;
  - nhiều size: hỏi chiều cao và cân nặng;
  - vừa nhiều màu vừa nhiều size: chỉ hỏi màu;
  - không phân loại: hỏi số điện thoại và địa chỉ.
- Được dùng lời kích cầu và lời trấn an chung để khách yên tâm đặt hàng (ví dụ "ưu đãi hấp dẫn", "cam kết chất lượng", "hỗ trợ đổi hàng tận tâm"), kể cả khi không có `promo`. Không có chỗ trống cam kết: lời cam kết, nếu có, chỉ nằm ở mẫu trả lời nhanh này, không bao giờ ở bài đăng fanpage.
- Tuyệt đối không viết chữ số, giá, số tiền hay thời hạn cụ thể (số ngày, số tháng, số lần) ngoài các chỗ trống: mọi con số chỉ đến từ `product_info.txt`.
- Không nhắc phí giao hàng hay miễn phí giao hàng (nhân viên tính).
- Không làm mẫu `/fbSKU` trong mini-MVP.
