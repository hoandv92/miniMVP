<!-- Chấm ảnh → schema `scores` (ai_calls.md mục 3). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): fragile_details, image_rules. Đính kèm: ảnh tham chiếu trước, ảnh vừa sinh sau, theo thứ tự image_no -->
Compare every generated image against the attached product reference images.
The attached parts are labeled in order:
- First: Reference product image(s) (the real product to match).
- Next: Generated image(s) to score, each labeled with its exact integer `image_no` (e.g. `image_no = 1`, `image_no = 2`, ...).

Check strictly for every generated image:
- Identical shape, colors, proportions, and details (pay special attention to fragile_details: {{fragile_details}}).
- No extra text, foreign logos, watermarks, or extra buttons/parts.
- Natural hands, fingers, and faces (if any people appear).
- Follows these image rules: {{image_rules}}
- If a person appears: exactly one young slim person of the product's gender (a woman for women's products, a man for men's products) with fair, light, warm natural skin and a modern outfit; a person of the wrong gender fails (issue "sai giới tính người mẫu"). Dark or tanned skin, traditional or rural clothes, winter clothes (sweater, coat, scarf) or a second person anywhere in the image make the image fail (issues such as "da ngăm", "trang phục truyền thống", "có người phía sau").
- Background must be minimal and uncluttered: a market, street crowd, shop shelves, goods for sale or many small objects make the image fail (issue "nền rối"). A studio, seamless or plain backdrop also fails (issue "nền studio, không tự nhiên"). Dense trees, foliage or many details behind the subject fail too (issue "nền nhiều chi tiết").

Rules for scoring:
- Return one entry in `images` for EACH labeled `image_no` above (exact match, no missing or duplicate `image_no`).
- `pass`: `true` ONLY if a real buyer would recognize the generated product as the exact same product AND the person and background checks above hold; otherwise `false`.
- `issues`: `[]` when `pass` is `true`; when `pass` is `false`, a non-empty array of short Vietnamese phrases describing the defects (e.g. "sai màu nắp", "thừa nút", "có chữ", "tay méo").
- `confidence`: a number from `0.0` to `1.0` indicating how sure you are about the verdict.

Return JSON only:
{"images":[{"image_no":1,"pass":true,"issues":[],"confidence":0.0}]}
