<!-- Chấm ảnh → schema `scores` (ai_calls.md mục 3). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): fragile_details, image_rules, image_facts_text, product_colors. Đính kèm: ảnh tham chiếu trước, ảnh mỏ neo tỉ lệ (nếu có) sau đó, ảnh vừa sinh cuối, theo thứ tự image_no -->
Compare every generated image against the attached product reference images.
The attached parts are labeled in order:
- First: Reference product image(s) (the real product to match).
- Optionally, labeled "Scale reference": a real photo of a person with the real product, shown only so you can judge size.
- Next: Generated image(s) to score, each labeled with its exact integer `image_no` (e.g. `image_no = 1`, `image_no = 2`, ...).

Check strictly for every generated image:
- Identical shape, proportions, and details (pay special attention to fragile_details: {{fragile_details}}). Colour: the product comes in these colour variants: {{product_colors}}. The image must show the product in ONE of them (the reference photos or a colour chart may show others too); any listed variant is correct, a different variant colour is NOT "sai màu sản phẩm". Fail for colour only when the colour matches none of the references or the shade is clearly off.
- Fragile details and printed text: go through EACH item of fragile_details one by one and confirm it appears in the generated image exactly as in the reference. Any letters, words or logo printed on the product must match the reference character by character: a missing, extra, swapped or misspelled letter (for example 'MIOSHE' instead of 'MIAOSHE') makes the image fail with the issue 'sai chữ trên logo'. Do not skip this check when the logo is small or partly hidden: if the text is visible, read it.
- Size (only for an image that shows a person): real product facts are {{image_facts_text}}. Use them, and the "Scale reference" photo when it is attached, to judge how big the product should look next to the person's body. If the product in the generated image looks CLEARLY larger than that (about one third larger or more), set `pass` false with the issue "sản phẩm to hơn thật so với người mẫu"; if it looks CLEARLY smaller, "sản phẩm nhỏ hơn thật so với người mẫu". A small difference is NOT a failure; never fail an image for size when you are unsure, and never judge size on an image without a person.
- No extra text, foreign logos, watermarks, or extra buttons/parts.
- Natural hands, fingers, and faces (if any people appear).
- Follows these image rules: {{image_rules}}
- If a person appears: exactly one young slim person of the product's gender (a woman for women's products, a man for men's products) with fair, light, warm natural skin and a modern outfit; a person of the wrong gender fails (issue "sai giới tính người mẫu"). Dark or tanned skin, traditional or rural clothes, winter clothes (sweater, coat, scarf) or a second person anywhere in the image make the image fail (issues such as "da ngăm", "trang phục truyền thống", "có người phía sau").
- Two or more product units of different colours (or a second unit of the product) visible together in the same image make the image fail; ONE product unit in ONE colour never triggers this, whichever variant colour it is. Such an image fails (issue "nhiều màu sản phẩm trong một ảnh"). Jewelry, a bracelet, a ring, a watch or another bag that is not the product, worn or held by the person, makes the image fail (issue "thừa phụ kiện").
- Background must be minimal and uncluttered: a market, street crowd, shop shelves, goods for sale or many small objects make the image fail (issue "nền rối"). A studio, seamless or plain backdrop also fails (issue "nền studio, không tự nhiên"). Dense trees, foliage or many details behind the subject fail too (issue "nền nhiều chi tiết").

Rules for scoring:
- Return one entry in `images` for EACH labeled `image_no` above (exact match, no missing or duplicate `image_no`).
- `pass`: `true` ONLY if a real buyer would recognize the generated product as the exact same product AND the person and background checks above hold; otherwise `false`.
- `issues`: `[]` when `pass` is `true`; when `pass` is `false`, a non-empty array of short Vietnamese phrases describing the defects (e.g. "sai màu nắp", "thừa nút", "có chữ", "tay méo").
- `confidence`: a number from `0.0` to `1.0` indicating how sure you are about the verdict.

Return JSON only:
{"images":[{"image_no":1,"pass":true,"issues":[],"confidence":0.0}]}
