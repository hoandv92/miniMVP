<!-- 2 tin của mẫu /SKU → schema `quick_replies` (ai_calls.md mục 5, amend 2026-11-25). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): chosen_post, brief_json, has_promo, closing_rule -->
Viết 2 tin nhắn trả lời nhanh bằng tiếng Việt cho nhân viên gửi khách khi khách nhắn tin hỏi sản phẩm. Xưng "em", gọi khách "anh/chị".

Bài đăng đã chọn: {{chosen_post}}
Thông tin sản phẩm: {{brief_json}}

Tin 1 (intro_vi): chào khách bằng đúng một lần #{FULL_NAME}, giới thiệu sản phẩm và 2–3 điểm bán, 40–80 chữ. Bắt buộc có một câu nói khách được kiểm hàng trước khi thanh toán (dùng cụm "kiểm hàng" hoặc "kiểm tra hàng"), ví dụ "Anh/chị được kiểm hàng thoải mái trước khi thanh toán ạ".
Tin 2 (offer_vi): {PROMO} (chỉ khi có khuyến mãi; có khuyến mãi: {{has_promo}}; đó chỉ là lời kích cầu, không đổi giá), rồi {PRICE} (một giá duy nhất; viết "giá chỉ {PRICE}", KHÔNG viết "chỉ còn" hay "tiết kiệm" vì không có giá gốc), rồi câu chốt theo luật: {{closing_rule}}.
Không có khuyến mãi thì không được có {PROMO}. Chỉ dùng hai chỗ trống {PROMO} và {PRICE} trong tin 2.
Không nhắc phí giao hàng hay miễn phí giao hàng.

Được dùng lời kích cầu và lời trấn an chung để khách yên tâm đặt hàng (ví dụ "ưu đãi hấp dẫn", "cam kết chất lượng", "hỗ trợ đổi hàng tận tâm"), kể cả khi không có khuyến mãi.
Tuyệt đối không viết chữ số, giá, số tiền hay thời hạn cụ thể (số ngày, số tháng, số lần) ngoài các chỗ trống: mọi con số chỉ đến từ thông tin sản phẩm.

Chỉ trả JSON:
{"intro_vi":"","offer_vi":""}
