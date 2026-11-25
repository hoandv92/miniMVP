# Luật viết (SOP)

Nguồn: spec cam-flow TXT-1 … TXT-8, tiêu chuẩn nội dung và giọng văn cảm xúc (amend 2026-11-25). Workflow đưa file này vào prompt viết bài.

## Bài đăng (tiếng Việt, sau đó dịch Khmer)

### Giọng văn: bán bằng cảm xúc
- Khách mua bằng cảm xúc. Viết như người bán đang hào hứng kể cho khách nghe: tự nhiên, gần gũi, thuyết phục, gợi tò mò để khách muốn nhắn tin xem ngay.
- Mỗi dòng nói **cảm giác hoặc kết quả** khách nhận được; tính năng chỉ là lý do đi kèm. Chuỗi: cảm giác ← lợi ích ← tính năng. Ví dụ: không viết "da PU chống thấm", viết "mưa bất chợt cũng chẳng lo, đồ bên trong vẫn khô".
- **Không chép nguyên cụm chữ** của thông tin sản phẩm. Nói lại bằng lời người bán, hình ảnh đời thường, chữ gợi giác quan (êm, nhẹ tênh, gọn, mát, thơm, sáng bừng, cầm chắc tay).
- **Câu hook (dòng 1)** gợi cảm xúc từ một điểm nổi bật: tò mò, muốn có, tự tin, được khen. Chỉ cần tên loại sản phẩm ("chiếc túi", "chiếc chảo"), không cần tên đầy đủ hay thông số. Không đại từ nhân xưng ở dòng 1 (anh, chị, em, bạn, mình, tôi, chúng tôi, các bạn, nàng, chàng, quý khách).
- **Ba bài, ba đòn bẩy cảm xúc khác nhau**, ví dụ: tự tin và được khen; tiện và nhẹ nhõm; tò mò muốn xem ngay; niềm vui nhỏ mỗi ngày. Không dùng khan hiếm giả.
- Dùng từ đúng ngành: đồ điện tử và gia dụng không dùng từ thời trang (tôn dáng, phối đồ, quý cô); mỹ phẩm không nói đường may.
- Các dòng sau câu hook xưng "em", gọi khách "anh/chị"; không "chúng tôi", "bạn", "shop".

### Bài mẫu để cảm giọng (ngành khác, KHÔNG chép câu nào)
> 🍳 Chiếc chảo khiến bữa sáng vội vàng cũng đẹp như ở nhà hàng.
> ✨ Trứng trượt nhẹ khỏi mặt chảo, không dính, không vỡ.
> 🧽 Nấu xong tráng nước là sạch, khỏi đứng rửa mỏi tay.
> 📩 Nhắn em để xem video chiên trứng thật nhé!

> 💡 Góc bàn nhỏ bỗng ấm áp lạ thường khi chiếc đèn này bật sáng.
> 🌙 Ánh sáng dịu, đọc sách tới khuya mắt vẫn nhẹ nhàng.
> 🪴 Dáng mảnh, đặt đâu cũng thành góc đẹp để chụp ảnh.
> 📩 Nhắn em để xem đèn bật lên trông thế nào nhé!

### Kiểu bài và cấu trúc
- Mỗi vòng 3 bài, 3 kiểu khác nhau. Luôn dùng được: `feature` (giới thiệu tính năng), `pain_solution` (nỗi đau và giải pháp: hook vẫn là điểm nổi bật, nỗi đau ở dòng 2), `offer_message` (ưu đãi, nhắn tin nhận giá). Có điều kiện: `scarcity` (chỉ khi `promo` có số lượng hoặc hạn chót), `restock` (chỉ khi `restock: yes`). Không có kiểu chuyện khách hàng.
- **Bài thứ nhất theo cấu trúc page, đúng 4 dòng:** câu hook; lợi ích 1; lợi ích 2; một lời mời nhắn tin. Hai bài còn lại tự do trong khung dưới, kết bằng một lời mời nhắn tin.
- Bài luôn mới: không lặp câu mở đầu của các bài đã đăng trong 60 ngày.

### Khung code kiểm (trượt thì phải viết lại)
- 150–280 ký tự, 4–6 dòng, mỗi dòng một ý; mỗi câu tối đa 18 chữ.
- 3–5 emoji khác nhau, mỗi emoji chỉ ở đầu dòng; không dùng emoji số (1️⃣, 2️⃣…) vì bị tính là chữ số.
- Không giá, không số tiền, không ký hiệu tiền tệ. Chữ số chỉ cho các số có trong đoạn khuyến mãi hoặc mục "Số được phép"; số khác viết bằng chữ hoặc bỏ. Đoạn khuyến mãi (nếu có) lồng vào tự nhiên, giữ nguyên mọi số.
- Không từ sáo rỗng: chất lượng cao, chất lượng số 1, hoàn hảo, hoàn mỹ, đẳng cấp, thượng lưu, đỉnh cao, siêu phẩm, tốt nhất thị trường, rẻ nhất, rẻ vô địch, số 1.
- Không câu cam kết (cam kết, bảo hành, đổi trả) và không nhắc kiểm hàng trong bài đăng (chỉ ở mẫu /SKU). Lời kích cầu chung (ưu đãi, khuyến mãi, giá tốt, nhắn ngay) thì được dùng.
- Không link, không bảo khách bình luận số điện thoại, không tên shop, không mã SKU (code tự thêm `(SKU)` ở cuối).

## Mẫu trả lời nhanh /SKU
- Tin 1 (giới thiệu): chào khách bằng `#{FULL_NAME}`, giới thiệu sản phẩm và 2–3 điểm bán, **có một câu cho khách được kiểm hàng trước khi thanh toán** (dùng cụm "kiểm hàng" hoặc "kiểm tra hàng"), 40–80 chữ.
- Xưng "em", gọi khách "anh/chị". Giọng ấm áp, tự nhiên như đang trò chuyện, cùng cảm xúc với bài đăng khách vừa xem; điểm bán nói theo cảm giác và kết quả khách nhận được, không liệt kê thông số khô (amend 2026-11-26, giọng văn cảm xúc cho mẫu /SKU).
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
