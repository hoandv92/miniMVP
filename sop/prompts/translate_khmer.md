<!-- Dịch Khmer → schema `translation` (ai_calls.md mục 6). Biến: {{post_vi}}, {{intro_vi}}, {{offer_vi}}, {{promo_vi}} -->
Translate the following Vietnamese sales texts into natural, friendly Khmer for Cambodian Facebook customers.

Rules:
- Keep every placeholder EXACTLY as written: #{FULL_NAME}, {SHOP}, {POLICY}, {PROMO}, {PRICE}. Do not translate, move outside the sentence, or remove them.
- Keep every number in the promotion text exactly the same. Do not add any number.
- No Vietnamese words may remain.
- If promo_vi is empty, return promo_km as an empty string.

post_vi: {{post_vi}}
intro_vi: {{intro_vi}}
offer_vi: {{offer_vi}}
promo_vi: {{promo_vi}}

Return JSON only:
{"post_km":"","intro_km":"","offer_km":"","promo_km":""}
