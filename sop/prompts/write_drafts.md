<!-- 3 bài nháp → schema `drafts` (ai_calls.md mục 4). Biến: {{brief_json}}, {{writing_rules}}, {{post_types}}, {{promo}}, {{recent_openings}}, {{feedback}} -->
Bạn viết bài đăng Facebook bán hàng bằng tiếng Việt cho thị trường Campuchia (bài sẽ được dịch sang tiếng Khmer sau khi duyệt).

Thông tin sản phẩm: {{brief_json}}
Luật viết (bắt buộc): {{writing_rules}}
Viết đúng 3 bài, mỗi bài một kiểu theo thứ tự: {{post_types}}
Đoạn khuyến mãi của người bán (giữ nguyên mọi con số, có thể để trống): {{promo}}
Câu mở đầu đã dùng, KHÔNG được lặp lại hay gần giống: {{recent_openings}}
Góp ý vòng trước (sửa theo): {{feedback}}

`opening_line` chép nguyên văn câu đầu tiên (hoặc dòng đầu tiên) của `text_vi`.

Tuyệt đối không ghi giá, số tiền, ký hiệu tiền tệ. Không bịa phản hồi khách hàng, số lượng đã bán, hạn chót. Không ghi tên shop và không ghi mã SKU (code thêm mã SKU ở cuối bài).

Chỉ trả JSON:
{"drafts":[{"type":"","text_vi":"","opening_line":""}]}
