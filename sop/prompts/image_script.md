<!-- Kịch bản bộ ảnh → schema `script` (ai_calls.md mục 2). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): brief_json, image_facts_text, prompt_max_chars, image_rules, candidate_scenes, recent_scenes, feedback, shots_to_make -->
You write prompts for an image generator that must keep the product IDENTICAL to the reference photos.

Product brief: {{brief_json}}
Real product facts read from the supplier photos (the operator confirmed them): {{image_facts_text}}
Image rules (must follow): {{image_rules}}
Candidate scenes (choose two or three scene_id values verbatim): {{candidate_scenes}}
Recently used scenes (avoid the same look): {{recent_scenes}}
Feedback from the reviewer on the previous round (fix these): {{feedback}}
Shots to write (exact shot_no integers required): {{shots_to_make}}

Strict rules for the output JSON:
1. "scene_id": choose TWO or THREE different "scene_id" values from Candidate scenes above, each copied verbatim. Never invent a new scene_id. Give EVERY shot its own "scene_id" field, taken from the chosen scenes. A full set uses two to three distinct scenes; shots with a person must NOT all be in the same scene, and at least two of the person shots sit in different scenes.
2. "story_vi": 1–2 concise Vietnamese sentences describing who uses the product, when, and what problem it solves. NEVER mention any price, discount, or currency amount/symbol.
3. "shots": return one object for EACH integer in Shots to write above — exact match, no missing, extra, or duplicate shot_no.
4. For each shot:
   - "shot_no": the integer from Shots to write.
   - "scene_id": one of the chosen scene_id values from rule 1.
   - "purpose_vi": short Vietnamese phrase describing the shot purpose (e.g. "ảnh chính toàn cảnh", "ảnh đang dùng", "ảnh cận chi tiết"). NEVER include any money amount or currency symbol.
   - "prompt_en": one single-line English prompt, MAX {{prompt_max_chars}} characters, count them (the wrapper adds up to 56 chars, the code appends one short wrists sentence, and the total line must stay <= 850 chars; aim for about 20% under the maximum, a prompt over the maximum is REJECTED).
     * MUST start with: "Same product exactly as the reference photos," then describe the chosen scene, camera angle, lighting, preserved product details (especially fragile_details), and people (if any).
     * FORBIDDEN in prompt_en: NO digits 0-9 anywhere (spell out counts in English words like "one", "two", "three"; never copy "3:4", "4/6", sizes, ages, or numbers from the rules/brief), NO square brackets "[" or "]", NO "@" character, NO newlines, NO money/currency symbols, and NO text/watermarks to be drawn in the image.
5. People and background (Bắp Đại Ca, 2026-12-03): every prompt_en that shows a person MUST contain, verbatim, the phrase matching the product's gender in the brief ("gender"): female → "young slim Khmer woman, naturally fair smooth bright skin, confident elegant fresh look, alone"; male → "young slim Khmer man, naturally fair smooth bright skin, confident sharp fresh look, alone"; unisex → pick one and keep it for the whole set. Never use the other gender's phrase. Right after that phrase, name ONE concrete outfit in a few words (items and colours, under twelve words) that suits the product and the scene. Each shot with a person gets a DIFFERENT outfit and shows a different hairstyle (and may show a different model and pose); never repeat an outfit inside the set and do not default to linen or beige every time. If Feedback mentions clothes or a style, every outfit follows it (Bắp Đại Ca, 2026-12-18). Every prompt_en MUST contain this phrase verbatim: "real place, simple background". Never describe traditional, rural or winter clothes, dark skin, crowds, markets, shops, streets with people or busy backgrounds. Keep the background simple with few elements: a plain wall, a clean surface, open sky or calm water; no dense trees, foliage or busy patterns behind the subject. Never a studio, seamless or plain backdrop, never a lookbook pose: a believable real-life place (cafe, quiet street corner, desk, office, home, travel spot) where the product is the centre of the photo. If the chosen scene description mentions people or crowds, keep only its place and light and still follow these phrases.
6. Scenes and variety: the shots of one scene share the same place and light so they feel like one shoot; different scenes give the set variety. The top-level "scene_id" is the main scene and MUST equal the scene_id of at least one shot. For a partial redo, if Feedback lists the previous scene_id of each shot being made again, keep each shot in its previous scene_id unless the feedback asks for a different place, and fix only the requested issues.
7. Size next to the body (Bắp Đại Ca, 2026-12-18): in every prompt_en that shows a person, say in plain words how big the product is next to her or his body, worked out from the real product facts above, for example "the bag is about half as wide as her shoulders", "the watch case covers about two thirds of her wrist", "the bag sits at hip height". Words only, never digits; do not copy the facts themselves; do not make the product look bigger than the facts say. When the facts are "không có", write nothing about size.

Return JSON only:
{"scene_id":"","story_vi":"","shots":[{"shot_no":1,"scene_id":"","purpose_vi":"","prompt_en":""}]}
