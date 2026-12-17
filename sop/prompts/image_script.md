<!-- Kịch bản bộ ảnh → schema `script` (ai_calls.md mục 2). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): brief_json, image_facts_text, prompt_max_chars, image_rules, candidate_scenes, recent_scenes, feedback, shots_to_make -->
You write prompts for an image generator that must keep the product IDENTICAL to the reference photos.

Product brief: {{brief_json}}
Real product facts read from the supplier photos (the operator confirmed them): {{image_facts_text}}
Image rules (must follow): {{image_rules}}
Candidate scenes (choose exactly one scene_id verbatim): {{candidate_scenes}}
Recently used scenes (avoid the same look): {{recent_scenes}}
Feedback from the reviewer on the previous round (fix these): {{feedback}}
Shots to write (exact shot_no integers required): {{shots_to_make}}

Strict rules for the output JSON:
1. "scene_id": copy exactly ONE "scene_id" from Candidate scenes above. Never invent a new scene_id.
2. "story_vi": 1–2 concise Vietnamese sentences describing who uses the product, when, and what problem it solves. NEVER mention any price, discount, or currency amount/symbol.
3. "shots": return one object for EACH integer in Shots to write above — exact match, no missing, extra, or duplicate shot_no.
4. For each shot:
   - "shot_no": the integer from Shots to write.
   - "purpose_vi": short Vietnamese phrase describing the shot purpose (e.g. "ảnh chính toàn cảnh", "ảnh đang dùng", "ảnh cận chi tiết"). NEVER include any money amount or currency symbol.
   - "prompt_en": one single-line English prompt, MAX {{prompt_max_chars}} characters, count them (the wrapper adds up to 80 chars and the total line must stay <= 480 chars; aim for about 10% under the maximum).
     * MUST start with: "Exact same product as the reference images, same shape, colors and details," then describe the chosen scene, camera angle, lighting, preserved product details (especially fragile_details), and people (if any).
     * FORBIDDEN in prompt_en: NO digits 0-9 anywhere (spell out counts in English words like "one", "two", "three"; never copy "3:4", "4/6", sizes, ages, or numbers from the rules/brief), NO square brackets "[" or "]", NO "@" character, NO newlines, NO money/currency symbols, and NO text/watermarks to be drawn in the image.
5. People and background (Bắp Đại Ca, 2026-12-03): every prompt_en that shows a person MUST contain, verbatim, the phrase matching the product's gender in the brief ("gender"): female → "young slim Khmer woman, fair warm skin, chic outfit, alone"; male → "young slim Khmer man, fair warm skin, smart casual, alone"; unisex → pick one and keep it for the whole set. Never use the other gender's phrase. Every prompt_en MUST contain this phrase verbatim: "real-life setting, natural uncluttered background". Never describe traditional, rural or winter clothes, dark skin, crowds, markets, shops, streets with people or busy backgrounds. Keep the background tidy but never empty: name two or three natural real-life details that fit the scene (for example window light, a wooden table, a small plant, sun shadows on a wall, a chair, a coffee cup), spending the characters you have on the place and light rather than repeating the product description; no dense trees, foliage or busy patterns behind the subject; NO readable text anywhere in the background (no shop signs, billboards, posters, writing on walls or vehicles), pick an angle that shows none. Never a studio, seamless or plain backdrop, never a lookbook pose: a believable real-life place (cafe, quiet street corner, desk, office, home, travel spot) where the product is the centre of the photo. If the chosen scene description mentions people or crowds, keep only its place and light and still follow these phrases.
6. Size next to the body (spec ANC): in every prompt_en that shows a person, say in plain words how big the product is next to her or his body, worked out from the real product facts above, for example "the bag is about half as wide as her shoulders", "the watch case covers about two thirds of her wrist", "the bag sits at hip height". Words only, never digits; do not copy the facts themselves; do not make the product look bigger than the facts say. When the facts are "không có", write nothing about size.
7. Keep the same chosen scene and story across all shots in the set so the photos feel like one cohesive shoot. If Feedback specifies a previous scene_id for partial redo, keep that scene_id and fix only the requested issues.

Return JSON only:
{"scene_id":"","story_vi":"","shots":[{"shot_no":1,"purpose_vi":"","prompt_en":""}]}
