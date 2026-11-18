<!-- Chấm ảnh → schema `scores` (ai_calls.md mục 3). Biến: {{fragile_details}}, {{image_rules}}. Đính kèm: ảnh tham chiếu trước, ảnh vừa sinh sau, theo thứ tự image_no -->
Compare each generated image with the reference images of the product.
Check strictly: same shape, same colors, same details (especially: {{fragile_details}}), no extra text, logos or watermarks, natural hands and faces, follows these rules: {{image_rules}}.
An image passes only if a customer would recognize it as exactly the same product.
Issues in short Vietnamese phrases (e.g. "sai màu nắp", "thừa nút", "có chữ", "tay méo").
confidence: 0.0–1.0, how sure you are about your verdict.

Return JSON only:
{"images":[{"image_no":1,"pass":true,"issues":[],"confidence":0.0}]}
