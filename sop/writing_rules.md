# Luật viết (SOP)

Nguồn: spec cam-flow TXT-1 … TXT-8. Workflow đưa file này vào prompt viết bài và viết mẫu trả lời.

## Bài đăng (tiếng Việt, sau đó dịch Khmer)
- Mỗi vòng 3 bài, 3 kiểu khác nhau. Kiểu luôn dùng được: `feature` (giới thiệu tính năng), `pain_solution` (nỗi đau và giải pháp), `offer_message` (ưu đãi, nhắn tin nhận giá, không nêu con số giá). Kiểu có điều kiện: `scarcity` (chỉ khi `promo` có số lượng hoặc hạn chót), `restock` (chỉ khi `restock: yes`). Không dùng kiểu chuyện khách hàng.
- **Không nêu giá hay bất kỳ số tiền nào.** Giá chỉ nằm trong mẫu trả lời nhanh.
- Đoạn khuyến mãi (nếu có) được lồng vào cho tự nhiên, giữ nguyên mọi con số.
- Được dùng lời kích cầu chung để thúc khách đặt hàng (ví dụ "ưu đãi", "khuyến mãi", "giá tốt", "nhắn ngay"), kể cả khi sản phẩm không có `promo`. Nhưng không viết con số, giá, thời hạn hay mức cụ thể (số ngày, số tháng, số tiền, số lượng) nào ngoài đoạn khuyến mãi, và **không viết câu cam kết** (cam kết, bảo hành, đổi trả) trong bài đăng fanpage.
- Không ghi tên shop. Không tự viết mã SKU: code thêm `(SKU)` vào cuối bài.
- Giọng tự nhiên, thuyết phục, theo sản phẩm; dựa trên điểm bán, không liệt kê khô cứng; không khuôn bài cố định.
- Bài luôn mới: không lặp câu mở đầu của các bài fanpage đã đăng trong 60 ngày; không chép câu của bài khác.
- Độ dài: 60–150 chữ; tối đa 3 emoji; kết bằng lời mời nhắn tin.

## Mẫu trả lời nhanh /SKU
- Tin 1 (giới thiệu): chào khách bằng `#{FULL_NAME}`, giới thiệu sản phẩm và 2–3 điểm bán, 40–80 chữ.
- Thứ tự gửi cho khách: ảnh, rồi tin 1, rồi tin 2.
- Tin 2 (giá, CTA): `{PROMO}` nếu có (chỉ là lời kích cầu, không đổi giá), rồi `{PRICE}` (một giá duy nhất), rồi câu chốt:
  - nhiều màu: hỏi màu;
  - nhiều size: hỏi chiều cao và cân nặng;
  - vừa nhiều màu vừa nhiều size: chỉ hỏi màu;
  - không phân loại: hỏi số điện thoại và địa chỉ.
- Được dùng lời kích cầu và lời trấn an chung để khách yên tâm đặt hàng (ví dụ "ưu đãi hấp dẫn", "cam kết chất lượng", "hỗ trợ đổi hàng tận tâm"), kể cả khi không có `promo`. Không có chỗ trống cam kết: lời cam kết, nếu có, chỉ nằm ở mẫu trả lời nhanh này, không bao giờ ở bài đăng fanpage.
- Tuyệt đối không viết chữ số, giá, số tiền hay thời hạn cụ thể (số ngày, số tháng, số lần) ngoài các chỗ trống: mọi con số chỉ đến từ `product_info.txt`.
- Không nhắc phí giao hàng hay miễn phí giao hàng (nhân viên tính).
