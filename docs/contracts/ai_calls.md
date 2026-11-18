# Hợp đồng: các lần gọi AI (Gemini API)

Quy tắc chung:
- AI chỉ điền chữ và chấm điểm. AI không quyết định làm tiếp hay dừng, không chạm giờ đăng, ngân sách hay con số.
- Model lấy từ `settings.gemini_model_text` / `settings.gemini_model_vision`, không ghi cứng trong workflow.
- Prompt nằm trong `sop/prompts/<tên>.md`, có biến `{{...}}`. Workflow đọc file, thay biến, gửi đi. Sửa prompt là sửa file, không mở n8n.
- Yêu cầu Gemini trả JSON (structured output / response schema nếu API hỗ trợ ở model đang dùng). Kết quả **luôn** qua `POST /logic/validate-ai` với schema tương ứng.
- Sai schema: gọi lại **một lần**, kèm danh sách lỗi. Vẫn sai thì `blocked` và báo Telegram.
- Mỗi lần gọi ghi một dòng vào nhật ký n8n: SKU, bước, model, số token nếu API trả về, thời gian, kết quả kiểm.

## 1. `analyze_product` → schema `brief` (INT-2)
- Prompt: `sop/prompts/analyze_product.md`. Đầu vào: tối đa 8 ảnh gốc (ưu tiên ảnh lớn), nội dung `product_info.txt`.
- Ra:
```json
{
  "name": "string, tiếng Việt, ≤ 60 ký tự",
  "category": "string, một trong danh sách ngành trong sop/scenes_seed.csv",
  "colors": ["string"],
  "sizes": ["string"],
  "gender": "all|male|female",
  "age_min": 18, "age_max": 40,
  "selling_points": ["3–5 câu ngắn, không con số tiền"],
  "material": "string", "shape": "string",
  "fragile_details": ["chi tiết dễ bị AI vẽ sai: logo, nút, khóa, chữ in"],
  "reference_images": ["00_source/<tên file>", "... 2–3 ảnh rõ nhất"]
}
```
- Kiểm: `reference_images` phải là file có thật trong `00_source`; `age_min` < `age_max`, trong khoảng 13–65; không có giá hoặc ký hiệu tiền tệ ở bất kỳ trường nào.

## 2. `image_script` → schema `script` (IMG-2)
- Prompt: `sop/prompts/image_script.md` + `sop/image_rules.md`. Đầu vào: brief đã xác nhận, 5 bối cảnh do `/logic/pick-scenes` chọn, 10 bối cảnh vừa dùng, góp ý vòng trước (nếu có), danh sách ảnh cần làm lại.
- Ra:
```json
{
  "scene_id": "id được chọn trong 5 ứng viên",
  "story_vi": "1–2 câu: ai dùng, lúc nào, vấn đề gì được giải",
  "shots": [
    {"shot_no": 1, "purpose_vi": "ảnh chính toàn cảnh", "prompt_en": "≤ 480 ký tự, 1 dòng, không chữ trên ảnh", "aspect_ratio": "3:4"}
  ]
}
```
- Kiểm: đủ `images_per_set` cảnh (hoặc đúng các số cần làm lại); `prompt_en` ≤ 480 ký tự, một dòng, không có ký tự `@`; `scene_id` thuộc danh sách ứng viên.

## 3. `score_images` → schema `scores` (IMG-2)
- Prompt: `sop/prompts/score_images.md`. Đầu vào: ảnh vừa sinh, ảnh tham chiếu, `fragile_details`.
- Ra: `{"images": [{"image_no": 1, "pass": true, "issues": ["sai màu nắp", "có chữ"], "confidence": 0.0}]}`.
- Chỉ là gợi ý cho người duyệt. Không tự loại ảnh.

## 4. `write_drafts` → schema `drafts` (TXT-1)
- Prompt: `sop/prompts/write_drafts.md` + `sop/writing_rules.md`. Đầu vào: brief, 3 kiểu bài được chọn theo luật TXT-2 (code chọn), câu mở đầu của các bài fanpage này đăng trong 60 ngày, góp ý vòng trước.
- Ra: `{"drafts": [{"type": "feature|pain_solution|offer_message", "text_vi": "...", "opening_line": "câu đầu"}]}`. Đúng 3 bài, 3 kiểu khác nhau.
- Kiểm thêm sau schema: `/logic/check-post` từng bài, `/logic/check-opening` từng câu mở đầu. Bài trượt thì viết lại riêng bài đó một lần.

## 5. `write_quick_reply` → schema `quick_replies` (TXT-2)
- Prompt: `sop/prompts/write_quick_reply.md`. Đầu vào: bài đã chọn, brief, có hay không `promo`.
- Ra: `{"intro_vi": "có #{FULL_NAME}, giới thiệu sản phẩm", "offer_vi": "chỗ trống {POLICY} rồi {PROMO} (nếu có) rồi {PRICE} rồi câu CTA theo luật TXT-5"}`.
- Kiểm: `intro_vi` có đúng một `#{FULL_NAME}`; `offer_vi` có `{PRICE}` và `{POLICY}`; có `{PROMO}` khi và chỉ khi có `promo`; không có chữ số nào ngoài chỗ trống.

## 6. `translate_khmer` → schema `translation` (KM-1)
- Prompt: `sop/prompts/translate_khmer.md`. Đầu vào: bài đã chọn, `intro_vi`, `offer_vi`, đoạn `promo` (nếu có), tất cả vẫn còn chỗ trống.
- Ra: `{"post_km": "...", "intro_km": "...", "offer_km": "...", "promo_km": "..."}`. Giữ nguyên `#{FULL_NAME}` và mọi `{...}`.
- Sau đó: `/logic/fill-templates` điền `{SHOP}`, `{POLICY}` (bản Khmer của fanpage trong `fanpages.json`), `{PRICE}`, `{PROMO}`, rồi `/logic/check-khmer`. Không đạt thì `blocked`.
