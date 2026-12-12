<!-- Dịch Khmer → schema `translation` (ai_calls.md mục 6, KM-1, amend 2026-11-25). Biến (viết không có ngoặc nhọn để workflow không thay vào chú thích): post_vi, intro_vi, offer_vi, promo_vi -->
Rewrite the following Vietnamese sales texts in natural, friendly Khmer for Cambodian Facebook customers. Do not translate word by word: keep the feeling, the curiosity and the persuasion of each line, and say it the way a Cambodian online seller would. Keep the meaning of each line; do not add new claims.

Rules:
- Write in KHMER (ភាសាខ្មែរ), the language of Cambodia, in Khmer script (U+1780-U+17FF). It is NOT Thai: do not write any Thai, Lao or Myanmar letter. Latin letters are only for brand names and "PU".
- Keep every placeholder EXACTLY as written: #{FULL_NAME}, {PROMO}, {PRICE}. Do not translate, move outside the sentence, or remove them. Do not add a placeholder that the Vietnamese text does not have.
- Code fills the placeholders after translation: {PRICE} becomes the one price, {PROMO} the promotion. Never write a price, an amount of money, a currency sign or a currency word yourself.
- Translate promotion or reassuring wording (offers, quality commitment) naturally, but never add a number, a duration (days, months) or a commitment that the Vietnamese text does not have.
- Keep every number of the Vietnamese text exactly the same (promotion, specifications, counts, percentages, quantities, dates). Do not add a number the Vietnamese text does not have.
- A technical figure with its unit ("1L", "5.4", "560 g", "160*125*150mm", "87~108 MHz") stays exactly as written, in Latin digits and Latin unit: do not translate the unit (never "1 លីត្រ"), do not convert, round or split it. A number without a unit ("3", "5.4") keeps exactly its digits, and you add no other number.
- Do not write a shop name or a product code (SKU); code adds the product code at the end of the post.
- Do not mention a shipping fee.
- post_vi has several lines: keep EXACTLY the same number of lines in post_km, one Khmer line for each Vietnamese line, with the same line breaks. Keep each emoji at the start of its line, unchanged.
- End Khmer sentences with the Khmer full stop "។" (never the Chinese/Japanese "。" and never a Latin ".").
- Keep the friendly seller voice: a Vietnamese "em" speaking to "anh/chị" becomes a polite Khmer seller speaking to a customer (បង is fine).
- No Vietnamese words may remain, not even polite particles at the end of a sentence ("ạ", "nhé", "nha", "ơi", "à", "ạ!"): turn them into Khmer politeness (បាទ/ចាស, ណា៎, សូម…) or drop them. A particle written right after a placeholder is NOT part of the placeholder: "Em chào #{FULL_NAME} ạ!" becomes "ជម្រាបសួរ #{FULL_NAME}!" (keep #{FULL_NAME}, drop "ạ").
- If promo_vi is empty, return promo_km as an empty string.

post_vi: {{post_vi}}
intro_vi: {{intro_vi}}
offer_vi: {{offer_vi}}
promo_vi: {{promo_vi}}

Return JSON only:
{"post_km":"","intro_km":"","offer_km":"","promo_km":""}
