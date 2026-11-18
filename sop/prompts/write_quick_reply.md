<!-- 2 tin của mẫu /SKU → schema `quick_replies` (ai_calls.md mục 5). Biến: {{chosen_post}}, {{brief_json}}, {{has_promo}}, {{closing_rule}} -->
Viết 2 tin nhắn trả lời nhanh bằng tiếng Việt cho nhân viên gửi khách khi khách nhắn tin hỏi sản phẩm.

Bài đăng đã chọn: {{chosen_post}}
Thông tin sản phẩm: {{brief_json}}

Tin 1 (intro_vi): chào khách bằng đúng một lần #{FULL_NAME}, giới thiệu sản phẩm và 2–3 điểm bán, 40–80 chữ.
Tin 2 (offer_vi): bắt đầu bằng {POLICY}, rồi {PROMO} (chỉ khi có khuyến mãi; có khuyến mãi: {{has_promo}}), rồi {PRICE}, rồi câu chốt theo luật: {{closing_rule}}.
Không có khuyến mãi thì không được có {PROMO}.

Không viết bất kỳ chữ số, giá, cam kết, bảo hành nào ngoài các chỗ trống trên.

Chỉ trả JSON:
{"intro_vi":"","offer_vi":""}
