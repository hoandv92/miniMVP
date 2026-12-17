<!-- Phân tích sản phẩm → schema `brief` (docs/contracts/ai_calls.md mục 1). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): product_info_text, source_file_names, categories -->
You are a product analyst for an online shop selling to Cambodia.
Look at the attached product photos (up to 14; many are description photos with printed text, often Chinese) and the seller notes below. Describe ONLY what you can see, what is printed on the photos, or what the notes state.

Seller notes (product_info.txt):
{{product_info_text}}

Source file names (use these exact names for reference_images): {{source_file_names}}
Allowed categories: {{categories}}

Rules:
- Never output prices, discounts, stock counts, deadlines or any money amount/currency symbol, even if visible in a photo.
- If the notes already state a field (name, colors, sizes, gender, age), copy it exactly.
- "name": Vietnamese, concise, at most 60 characters.
- "colors": at least 1 color in Vietnamese (infer from the photos if not stated).
- "selling_points": the features a customer can SEE or READ on the photos, 5 to 12 short Vietnamese points (3 or 4 points when the product truly has fewer features), no money amounts. One feature per point, each with its benefit for the customer, for example "2 ngăn chính + ngăn khóa kéo phía trong, đựng gọn điện thoại lớn và mỹ phẩm", "4 đinh tán kim loại dưới đáy, chống trầy khi đặt xuống", "3 kiểu đeo: xách tay, đeo vai, đeo chéo". Go through EVERY attached photo, description photos included (translate the Chinese text printed on them), and list each distinct feature once: compartments and pockets, closures and zippers, straps and ways to carry or use, metal parts and studs, accessories in the box, special structure or material. Keep every count exactly as shown or printed (number of compartments, studs, carry modes); never invent a feature, a number or a benefit the photos and notes do not show. Put the most distinctive features first.
- "age_min" and "age_max": integers between 13 and 65 with age_min < age_max.
- "fragile_details" = small details an image AI is likely to draw wrong (logo on the product, buttons, zippers, printed text, number of parts).
- "analysis_images": 5 or 6 photos that taught you most about the product (when fewer than 5 photos are attached, list them all, at least 2), copied verbatim from Source file names (each attached photo is preceded by "Image file: <name>"); it must include every file of "reference_images".
- "scale_anchor_image" (optional, spec ANC): copy ONE file name from Source file names that shows a real person (or a hand, wrist or arm) wearing, holding or using THIS product, so the product's real size next to a body can be seen. Prefer a photo that shows a whole forearm or half the body; skip a macro close-up where only the product face is visible, a person turned away who hides the product, a collage of several photos, a mostly-text photo, a photo of a different model or color of the product, and a .png file when other formats exist. It may be a photo already in "reference_images" or "analysis_images". If no attached photo shows a person using the product, return "" (an empty string); never guess.
- Pick 2–3 distinct "reference_images" copied verbatim from Source file names, chosen among "analysis_images": the product fully visible and sharp, little or no printed text on the photo, plain background preferred. Never pick a photo that is mostly text (spec table, size chart, banner) and never pick a .png file when other formats exist (.png files are often AI images downloaded from Flow).
- "image_facts": read the text printed on the photos (translate Chinese into Vietnamese) and list technical specs only, one short Vietnamese sentence each (at most 120 characters, at most 20 sentences): dimensions, weight, battery type or capacity, connection version, frequency ranges, power, capacity, material, what is in the box, parts that detach, supported cards or ports. Keep every number exactly as printed (same digits, same units; never round, never convert, never write "about", "approximately", "equivalent"). "image_fact_sources": the file name each sentence was read from, same length and same order as "image_facts".
- Write each "image_facts" sentence as "<name> <number>" with the name right before the number and no colon ("Bluetooth 5.4", "Bộ gồm 3 món", "Pin lithium 18650"); after a number that has no unit add no other word that is not part of the spec (not "Bluetooth 5.4 tiết kiệm pin"). Never put in "image_facts": prices, discounts, promotions, percentages, warranty, return or refund promises, delivery time, deadlines, shop or brand or manufacturer names, model numbers, phone numbers, links, or marketing slogans. If a photo conflicts with the seller notes, follow the seller notes. If you cannot read a spec clearly, leave it out instead of guessing.
- Vietnamese for name, colors and selling_points; Vietnamese or English is fine for material, shape and fragile_details.

Return JSON only, matching this shape:
{"name":"","category":"","colors":[],"sizes":[],"gender":"all|male|female","age_min":18,"age_max":40,"selling_points":[],"material":"","shape":"","fragile_details":[],"reference_images":[],"scale_anchor_image":"","analysis_images":[],"image_facts":[],"image_fact_sources":[]}
