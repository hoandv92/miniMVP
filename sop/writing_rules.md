# Luật viết (SOP)

Nguồn: spec cam-flow TXT-1 … TXT-8, tiêu chuẩn nội dung và giọng văn cảm xúc (amend 2026-11-25), AIDA và chi tiết thật từ ảnh (amend 2026-12-11). Workflow đưa file này vào prompt viết bài.

## Bài đăng (tiếng Việt, sau đó dịch Khmer)

### Giọng văn: bán bằng cảm xúc
- Khách mua bằng cảm xúc. Viết như người bán đang hào hứng kể cho khách nghe: tự nhiên, gần gũi, thuyết phục, gợi tò mò để khách muốn nhắn tin xem ngay.
- Mỗi dòng nói **cảm giác hoặc kết quả** khách nhận được, và **gắn với một chi tiết thật của sản phẩm** (xem mục "Chi tiết thật"). Chuỗi: chi tiết thấy được → lợi ích → cảm giác. Ví dụ: không viết "đồ dùng đẹp, tiện", viết "mưa bất chợt cũng chẳng lo, lớp da PU phủ kín nên đồ bên trong vẫn khô".
- Nói lại bằng lời người bán, hình ảnh đời thường, chữ gợi giác quan (êm, nhẹ tênh, gọn, mát, thơm, sáng bừng, cầm chắc tay). Được dùng tên bộ phận, chất liệu, hình dáng của sản phẩm; không chép nguyên một cụm thông số kỹ thuật dài.
- **Câu hook (dòng 1)** gợi cảm xúc từ một điểm nổi bật: tò mò, muốn có, tự tin, được khen. Chỉ cần tên loại sản phẩm ("chiếc túi", "chiếc chảo"), không cần tên đầy đủ hay thông số. Không đại từ nhân xưng ở dòng 1 (anh, chị, em, bạn, mình, tôi, chúng tôi, các bạn, nàng, chàng, quý khách).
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

### Chi tiết thật (nhìn ảnh sản phẩm)
- Ảnh gốc của sản phẩm được đính kèm. **Mỗi bài nêu ít nhất 2 chi tiết có thật** thấy được trên ảnh hoặc có trong thông tin sản phẩm (hình dáng, chất liệu, màu, bộ phận, cách dùng, họa tiết), kèm lợi ích khách nhận được.
- Chỉ tả điều **thấy được hoặc đã ghi**: không bịa tính năng, công suất, kích thước, xuất xứ, chất liệu mà ảnh và thông tin không cho thấy. Con số vẫn chỉ theo luật dưới đây. Thông số kỹ thuật trong `image_facts` (đã được Bắp Đại Ca xác nhận) là chi tiết thật, dùng được cả chữ số của chúng.
- Ba bài dùng **các chi tiết khác nhau** khi sản phẩm có nhiều chi tiết; không bài nào chỉ nói chung chung như "đẹp", "sang trọng", "tiện" mà không gắn chi tiết.

### Kiểu bài: AIDA, ba góc hook (amend 2026-12-11)
- Mỗi vòng 3 bài, **cả 3 theo AIDA**: dòng 1 hook (Attention), các dòng giữa gợi hứng thú và khao khát (Interest, Desire), dòng cuối **một** lời mời nhắn tin (Action). Ba bài khác nhau ở **góc hook**:
  - `aida_curiosity`: hook gợi tò mò, muốn xem ngay một điểm nổi bật.
  - `aida_pain`: hook là điểm nổi bật cũng là lời giải cho một phiền toái nhỏ của khách (nỗi đau ở dòng 2, không mở bằng câu hỏi kể khổ).
  - `aida_result`: hook là kết quả khách nhận được, hoặc cảm giác được khen, tự tin.
- Ba hook phải **khác hẳn nhau** (khác điểm nổi bật hoặc khác cách nói); khách sẽ lấy hook bài này ghép vào thân bài kia, nên thân bài phải đứng độc lập, không phụ thuộc hook.
- **Bài thứ nhất đúng 4 dòng:** hook (A); lợi ích 1 (I); lợi ích 2 (D); một lời mời nhắn tin (Action). Hai bài còn lại tự do trong khung dưới, vẫn đủ A, I, D, Action và kết bằng một lời mời nhắn tin.
- Khuyến mãi (`promo`) và hàng về lại (`restock: yes`) lồng tự nhiên vào dòng Desire hoặc Action khi có trong dữ liệu, giữ nguyên mọi con số của `promo`. **Từ ngữ khan hiếm được dùng tự do** ("hàng mới về", "số lượng có hạn", "còn ít", "hàng về lại"), không cần dữ liệu `restock` hay `promo`: hàng của shop ít mã nào cũng khan hiếm. Không có kiểu chuyện khách hàng.
- **Công thức v2 (`TXT-5`, amend 2026-12-12):** (1) hook = tên loại sản phẩm + một điểm nổi bật, hoặc nỗi phiền nhỏ rồi giải pháp; (2) thân bài = 2 dòng chi tiết thật, mỗi dòng gắn một tình huống dùng, cộng **một dòng lựa chọn** (màu hoặc size) khi brief có `colors`/`sizes`; (3) dòng cuối = **một** lời mời nhắn tin kèm **hành động cụ thể theo loại hàng**, không viết "inbox lấy giá ưu đãi" chung chung:
  - thời trang (áo, quần, váy): "nhắn em để tư vấn size";
  - túi, đồng hồ, phụ kiện: "nhắn em để chọn màu" hoặc "nhắn em giữ hàng";
  - đồ gia dụng, đồ chơi, đồ điện: "nhắn em để xem video thật";
  - loại khác: "nhắn em để xem ảnh thật".
- Bài luôn mới: không lặp câu mở đầu của các bài đã đăng trong 60 ngày.

### Khung code kiểm (trượt thì phải viết lại)
- 150–280 ký tự, 4–6 dòng, mỗi dòng một ý; mỗi câu tối đa 18 chữ.
- 3–5 emoji khác nhau, mỗi emoji chỉ ở đầu dòng; không dùng emoji số (1️⃣, 2️⃣…) vì bị tính là chữ số.
- Không giá, không số tiền, không ký hiệu tiền tệ: đây là **luật số duy nhất** của bài đăng (amend 2026-12-12). Các con số khác (thông số, số đếm, phần trăm, số lượng, thời hạn) không bị code chặn; người duyệt bài là chốt cuối. Thông số của `image_facts` đã xác nhận ghi đúng như trên ảnh, không làm tròn, không "khoảng", không "tương đương".
- Không từ sáo rỗng: chất lượng cao, chất lượng số 1, hoàn hảo, hoàn mỹ, đẳng cấp, thượng lưu, đỉnh cao, siêu phẩm, tốt nhất thị trường, rẻ nhất, rẻ vô địch, số 1.
- Không câu cam kết (cam kết, bảo hành, đổi trả) và không nhắc kiểm hàng trong bài đăng (chỉ ở mẫu /SKU). Lời kích cầu chung (ưu đãi, khuyến mãi, giá tốt, nhắn ngay) thì được dùng.
- Không link, không bảo khách bình luận số điện thoại, không tên shop, không mã SKU (code tự thêm `(SKU)` ở cuối).

## Mẫu trả lời nhanh /SKU
- Tin 1 (giới thiệu): chào khách bằng `#{FULL_NAME}`, giới thiệu sản phẩm và 2–3 điểm bán, **có một câu cho khách được kiểm hàng trước khi thanh toán** (dùng cụm "kiểm hàng" hoặc "kiểm tra hàng"), 40–80 chữ.
- Xưng "em", gọi khách "anh/chị". Giọng ấm áp, tự nhiên như đang trò chuyện, cùng cảm xúc với bài đăng khách vừa xem; điểm bán nói theo cảm giác và kết quả khách nhận được, không liệt kê thông số khô (amend 2026-11-26, giọng văn cảm xúc cho mẫu /SKU); được nêu 1–3 thông số kỹ thuật thật của `image_facts` đã xác nhận, mỗi thông số một cụm ngắn gắn với lợi ích, amend 2026-12-11).
- Thứ tự gửi cho khách: ảnh, rồi tin 1, rồi tin 2.
- Tin 2 (giá, CTA): `{PROMO}` nếu có (chỉ là lời kích cầu, không đổi giá), rồi `{PRICE}` (một giá duy nhất; viết "giá chỉ {PRICE}", không viết "chỉ còn" hay "tiết kiệm" vì không có giá gốc), rồi câu chốt:
  - nhiều màu: hỏi màu;
  - nhiều size: hỏi chiều cao và cân nặng;
  - vừa nhiều màu vừa nhiều size: chỉ hỏi màu;
  - không phân loại: hỏi số điện thoại và địa chỉ.
- Được dùng lời kích cầu và lời trấn an chung để khách yên tâm đặt hàng (ví dụ "ưu đãi hấp dẫn", "cam kết chất lượng", "hỗ trợ đổi hàng tận tâm"), kể cả khi không có `promo`. Không có chỗ trống cam kết: lời cam kết, nếu có, chỉ nằm ở mẫu trả lời nhanh này, không bao giờ ở bài đăng fanpage.
- Không viết giá, số tiền hay thời hạn cụ thể (số ngày, số tháng, số lần) ngoài các chỗ trống: giá và khuyến mãi chỉ đến từ `product_info.txt`. Chữ số chỉ cho thông số kỹ thuật của `image_facts` đã xác nhận (mục "Số được phép"), đúng từng con số và đơn vị (amend 2026-12-11); mọi số khác bỏ hoặc viết bằng chữ không có số liệu.
- Không nhắc phí giao hàng hay miễn phí giao hàng (nhân viên tính).
- Không làm mẫu `/fbSKU` trong mini-MVP.
