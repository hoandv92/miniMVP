# Hợp đồng: các lần gọi AI (Gemini API)

Quy tắc chung:
- AI chỉ điền chữ và chấm điểm. AI không quyết định làm tiếp hay dừng, không chạm giờ đăng, ngân sách hay con số.
- Model lấy từ `settings.gemini_model_text` / `settings.gemini_model_vision`, không ghi cứng trong workflow.
- Prompt nằm trong `sop/prompts/<tên>.md`, có biến `{{...}}`. Workflow đọc file, thay biến, gửi đi. Sửa prompt là sửa file, không mở n8n.
- Yêu cầu Gemini trả JSON (structured output / response schema nếu API hỗ trợ ở model đang dùng). Kết quả **luôn** qua `POST /logic/validate-ai` với schema tương ứng.
- Sai schema: gọi lại **một lần**, kèm danh sách lỗi. Vẫn sai thì `blocked` và báo Telegram.
- Mỗi lần gọi ghi một dòng vào nhật ký n8n: SKU, bước, model, số token nếu API trả về, thời gian, kết quả kiểm.

## 0. Cách gọi từ n8n (đã kiểm bằng gọi thật 2026-11-20; amend xoay vòng khóa 2026-11-20, xem `docs/runbook/gemini.md`)
- **Model dự phòng (`AI-1`, amend 2026-11-26):** quá tải (503) và hạn mức ngày tính theo model, nên relay thử model của `settings` rồi tới `fallback_models` trong `sop/gemini.json` (mặc định `gemini-3.8-flash`, `gemini-3.5-flash-lite`). Một model gặp `model_overload_hits` lần 503 hoặc không trả lời trong một lượt thì nghỉ `model_pause_ms` cho mọi khóa; nghỉ vì hạn mức tính theo cặp (khóa, model); mỗi lần gọi chờ tối đa `call_timeout_ms` (có ảnh: `image_call_timeout_ms`), cả lượt tối đa 200 giây. File được đọc lại khi đổi; file hỏng thì giữ cấu hình cũ và ghi lỗi.
- **Relay xoay vòng khóa (`AI-1`, amend 2026-11-20):** Gói Free của `gemini-3.8-flash` chỉ có trần 20 lượt/ngày mỗi Google Cloud Project. Vì vậy n8n gọi `POST http://host.docker.internal:8790/gemini/generate` (xác thực `host_bridge_secret`), còn `host_bridge` đọc danh sách `GEMINI_API_KEYS=key1,key2,...` từ `.env`, xoay vòng tuần tự và tự chuyển sang khóa khỏe kế tiếp ngay trong cùng 1 yêu cầu khi một khóa dính `429` (ngày/phút), `503` hoặc timeout. Khóa không bao giờ có mặt trong phản hồi, lỗi hay nhật ký (chỉ trả `key_index` 1..N). Phân loại lỗi (sửa 2026-11-25): `429` chỉ là hạn mức ngày (cách ly 6 giờ hoặc theo `retry in` nếu dài hơn) khi câu lỗi ghi rõ "per day"/"PerDay"; mọi `429` khác nghỉ tối thiểu 60 giây (metric `free_tier_requests` có cả ở giới hạn theo phút nên không dùng để nhận ngày); `400` với `API_KEY_INVALID` (khóa sai, hết hạn) bị cách ly vĩnh viễn tới khi khởi động lại và đổi sang khóa kế tiếp, mọi `400` khác dừng ngay.
- Body gửi relay: `{"sku"?: "A0123", "model": "<settings.gemini_model_*>", "contents":[{"role":"user","parts":[{"text":"…"},{"inline_data":{"mime_type":"image/webp","data":"<base64>"}}]}],"generationConfig":{"responseMimeType":"application/json","responseSchema":{…}}}`. Kiểu trong `responseSchema` viết HOA (`OBJECT`, `STRING`, `ARRAY`); `enum` chạy được.
- Ảnh: gửi `inline_data` base64 (đã kiểm với 1 ảnh webp 800x800 ≈ 1088 token ảnh). Với tối đa 8 ảnh, thu nhỏ trước (cạnh dài ≤ 1024 px) để tổng request nhỏ; ảnh lớn hoặc nhiều thì dùng Files API (tài liệu: giới hạn tổng request inline khoảng 20 MB). Chưa kiểm 8 ảnh một lần.
- Kết quả: JSON là **chuỗi** ở `candidates[0].content.parts[0].text` → `JSON.parse` rồi `/logic/validate-ai`. Bỏ qua `thoughtSignature`. Token ở `usageMetadata` (`promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`, `totalTokenCount`; `thoughtsTokenCount` ≈ 300 ngay cả việc nhỏ).
- Lỗi (mẫu thật trong `host_bridge/test/fixtures/gemini/`): 404 `NOT_FOUND` sai model; 429 `RESOURCE_EXHAUSTED` hết hạn mức; 503 `UNAVAILABLE` quá tải; không phản hồi 120 s (n8n timeout). Khi kiểm, 3 lần gọi chữ liên tiếp gặp 1 treo + 1 lỗi 503, nên mỗi lần gọi phải có timeout (≤ 120 s) và thử lại tối đa 2 lần với 429 (nếu `retry in` ngắn) / 503 / timeout, sau đó `blocked`. Việc thử lại vì lỗi mạng khác với "gọi lại một lần vì sai schema" ở trên.
- Model: `gemini-3.8-flash` đã kiểm cho cả chữ→JSON và ảnh→JSON. `gemini-nano-banana-2.1` là model sinh/sửa ảnh, **không dùng cho phân tích**, và khóa hiện tại (gói Free) bị 429 `limit: 0` với nó. `settings.gemini_model_vision` phải là model hiểu ảnh (hiện `gemini-3.8-flash`).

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
  "selling_points": ["3–12 câu ngắn, mỗi câu một tính năng nhìn thấy được kèm lợi ích, không con số tiền (khuyến nghị 5–12 khi sản phẩm nhiều tính năng)"],
  "material": "string", "shape": "string",
  "fragile_details": ["chi tiết dễ bị AI vẽ sai: logo, nút, khóa, chữ in"],
  "reference_images": ["<tên file trong 00_source>", "... 2–3 ảnh rõ nhất, thấy trọn sản phẩm, ít chữ"],
  "scale_anchor_image": "<tên file trong 00_source có người hoặc bàn tay dùng sản phẩm, hoặc chuỗi rỗng>",
  "analysis_images": ["... 2–6 ảnh AI dùng để hiểu sản phẩm, gồm mọi ảnh của reference_images"],
  "image_facts": ["Nặng 560 g", "Pin lithium 18650", "... thông số kỹ thuật đọc được trên ảnh, tối đa 20 câu, mỗi câu ≤ 120 ký tự"],
  "image_fact_sources": ["<tên file>", "... cùng độ dài và thứ tự với image_facts"]
}
```
- Amend 2026-12-12 (`INT-2`): `selling_points` là kho tính năng của bước viết (TXT-5), 3–12 câu (trước đây 3–5); Bắp Đại Ca có thể sửa trên Telegram.
- Amend 2026-12-11 (`INT-2`, `INT-5`): `analysis_images`, `image_facts` và `image_fact_sources` không bắt buộc (SKU phân tích trước đây không có). `image_facts` chỉ ghi thông số kỹ thuật đúng con số trên ảnh; lỗi `IMAGE_FACT_FORBIDDEN` khi có giá, `%`, link, số điện thoại, bảo hành, đổi trả, giao hàng, khuyến mãi, cam kết; `IMAGE_FACT_APPROXIMATE` khi có "khoảng", "tương đương", "xấp xỉ"; `IMAGE_FACT_INVALID` khi sai dạng hoặc `image_fact_sources` lệch độ dài hay trỏ file không có trong `00_source`; `ANALYSIS_IMAGES_INVALID` khi không có 2–6 ảnh khác nhau thật hoặc thiếu một ảnh tham chiếu. Tên ảnh nguồn không bị coi là tiền hay số.
- Amend 2026-12-17 (`ANC-1`): `scale_anchor_image` không bắt buộc (SKU phân tích trước đây không có; thiếu hoặc `""` nghĩa là không có ảnh người dùng sản phẩm). Khi có, phải là một file ảnh (`.jpg`, `.jpeg`, `.png`, `.webp`) có thật trong `00_source`, lỗi `SCALE_ANCHOR_INVALID`; không phải trường người sửa được (`EDIT_FIELD_UNKNOWN`) và không bị đọc như tiền.
- Kiểm: `reference_images` phải là file có thật trong `00_source`; `age_min` < `age_max`, trong khoảng 13–65; không có giá hoặc ký hiệu tiền tệ ở bất kỳ trường nào.

## 2. `image_script` → schema `script` (IMG-2)
- Prompt: `sop/prompts/image_script.md` + `sop/image_rules.md`. Đầu vào: brief đã xác nhận, 5 bối cảnh do `/logic/pick-scenes` chọn, 10 bối cảnh vừa dùng, góp ý vòng trước (nếu có), danh sách ảnh cần làm lại.
- Ra:
```json
{
  "scene_id": "id được chọn trong 5 ứng viên",
  "story_vi": "1–2 câu: ai dùng, lúc nào, vấn đề gì được giải",
  "shots": [
    {"shot_no": 1, "purpose_vi": "ảnh chính toàn cảnh", "prompt_en": "≤ 480 ký tự, 1 dòng, không chữ trên ảnh"}
  ]
}
```
- Kiểm: đủ `images_per_set` cảnh (hoặc đúng các số cần làm lại); `prompt_en` ≤ 480 ký tự, một dòng, không có ký tự `@`; `scene_id` thuộc danh sách ứng viên.
- Amend 2026-12-17 (`ANC-4`, `ANC-5`): prompt có thêm hai biến `image_facts_text` (các câu `image_facts` đã xác nhận nối bằng `; `, hoặc `không có`) và `prompt_max_chars` (360, hoặc ít hơn khi SKU có ảnh mỏ neo: phần còn lại của dòng Agent 480 ký tự sau câu cố định `SCALE_ANCHOR_SENTENCE` mà mã thêm vào cảnh có người). Quy tắc mới: mỗi `prompt_en` có người nói bằng chữ (không chữ số) sản phẩm to cỡ nào cạnh cơ thể, suy từ `image_facts_text`; không có thông số thì không viết gì về cỡ. Kiểm: `validate-ai` schema `script` nhận `scale_anchor: true` và khi đó dòng Agent của cảnh có người (cụm `young slim Khmer woman|man`) cộng câu cố định phải ≤ 480 ký tự (`PROMPT_TOO_LONG`); luật không chữ số giữ nguyên.

## 3. `score_images` → schema `scores` (IMG-2)
- Prompt: `sop/prompts/score_images.md`. Đầu vào: ảnh vừa sinh, ảnh tham chiếu, `fragile_details`.
- Ra: `{"images": [{"image_no": 1, "pass": true, "issues": ["sai màu nắp", "có chữ"], "confidence": 0.0}]}`.
- Chỉ là gợi ý cho người duyệt. Không tự loại ảnh.
- Chấm theo lượt (amend 2026-12-12, `NOUP-10`): `image_round` đọc dung lượng ảnh tham chiếu và ảnh vòng (`/files/image-sizes`), xin cách chia lượt ở `/logic/score-batches` (tối đa 3 ảnh một lượt, dưới ngân sách byte cùng ảnh tham chiếu), rồi chạy sub-workflow `image_score_batch` một lần cho mỗi lượt. Mỗi lượt gửi đủ ảnh tham chiếu và chỉ ảnh của lượt đó; `image_no` là vị trí trong bộ (lượt `[4,5,6]` gửi `image_no = 4, 5, 6`, không đánh lại từ 1). Mỗi lượt kiểm `scores` với `expected_shots` = số ảnh của lượt; sai thì thử lại một lần riêng lượt đó (lượt đã đạt không chạy lại). Kết quả các lượt gộp lại, xếp theo `image_no`, kiểm lần nữa trên cả bộ (`images_per_set`) rồi ghi một `scores.json` như cũ.

## 4. `write_drafts` → schema `drafts` (TXT-1)
- Prompt: `sop/prompts/write_drafts.md` + `sop/writing_rules.md`. Đầu vào: brief (không có `shape`: chỉ dành cho bước ảnh, amend 2026-11-25 giọng văn cảm xúc; `fragile_details` được giữ lại, amend 2026-12-12, TXT-5), 3 kiểu bài AIDA (code chọn thứ tự, amend 2026-12-11), câu mở đầu của các bài fanpage này đăng trong 60 ngày, góp ý vòng trước. Bài mới `NN ≥ 02` (`/write`, TXT-3, Task 8): cùng prompt và cùng phép kiểm; góp ý chỉ của bài đó (stage `content_post_NN`); có ý tưởng thì dòng "Ý tưởng của người duyệt cho BÀI MỚI này (…)" đứng đầu phần góp ý (ý tưởng đã qua phép kiểm không số tiền/phần trăm, tối đa 300 ký tự; đầu ra vẫn qua `/logic/validate-ai` và `/logic/check-drafts`). File của bài `NN` nằm trong `03_content/post_NN/` (`round_N/drafts.json`, `post_vi.txt`, 2 tin, bản Khmer, `checks.json`).
- Ảnh (amend 2026-12-11): mỗi lượt gọi viết nháp (lần đầu, thử lại, viết lại) gửi kèm tối đa `settings.write_max_images` ảnh (mặc định 6; amend 2026-12-12, TXT-5): trước hết `brief.reference_images`, rồi các ảnh còn lại của `brief.analysis_images` (ảnh phân tích đã chọn, đọc bằng `POST /files/read-images` với `paths` `00_source/<tên>`; SKU phân tích trước amend (brief không có `analysis_images`, dù có `reference_images` chọn theo luật cũ) dùng `pick_source` như trước; amend 2026-12-11, `INT-2`), dạng `inline_data` base64 sau phần chữ; không đọc được ảnh thì lượt viết dừng báo lỗi, không viết bài khi chưa thấy ảnh. `image_facts` đã xác nhận nằm trong `brief_json`; cụm số kèm đơn vị của chúng nằm trong `allowed_figures` (mảng do `/logic/drafts-context` trả, chỉ được dùng nguyên cụm, không tách chữ số; dùng chung cho bài, bài dán nút Sửa và `validate-ai` `quick_replies`; không tính lại trong Code node).
- Ra: `{"drafts": [{"type": "aida_curiosity|aida_pain|aida_result", "text_vi": "...", "opening_line": "câu đầu"}]}`. Đúng 3 bài, 3 kiểu khác nhau, đúng 3 kiểu `/logic/pick-post-types` đã chọn (truyền `allowed_types` cho `/logic/validate-ai`); `opening_line` là dòng đầu hoặc câu đầu của `text_vi`.
- Kiểm thêm sau schema: `/logic/check-post` từng bài, `/logic/check-opening` từng câu mở đầu. Bài trượt thì viết lại riêng bài đó, tối đa hai lần (amend 2026-11-26: lần hai chỉ chạy khi bài viết lại lần một đúng schema mà vẫn còn bài trượt; vẫn trượt thì `blocked`, gõ `/retry`). Khung bài (amend 2026-12-12, TXT-5, nới khung thay tiêu chuẩn 2026-11-25): 150-450 ký tự, 4-8 dòng, 2-8 emoji đầu dòng (lặp được phép); không còn luật 18 chữ mỗi câu, bài thứ nhất đúng 4 dòng, không trùng emoji, đại từ dòng 1; cliché, câu mở trùng trong 60 ngày và trùng trong vòng chỉ là cảnh báo (`warnings`, không làm bài trượt); số khác tiền không bị chặn (quyết định 2026-12-12; giá và tiền chỉ từ `product_info.txt`) (truyền `brief` cho `/logic/check-drafts`).
- Chữ kích cầu tự do (amend 2026-11-25, bỏ cam kết): bài được dùng "ưu đãi", "khuyến mãi"... kể cả khi không có `promo`; không có phép kiểm nào chặn chữ kích cầu hay chữ cam kết. Prompt cấm câu cam kết (cam kết, bảo hành, đổi trả) trong bài đăng ; giá và tiền chỉ từ `product_info.txt` (`/logic/check-post` chặn `MONEY_IN_POST`), số khác không bị chặn (quyết định 2026-12-12; người duyệt là chốt cuối).
- Bài không có tên shop, không có chỗ trống nào; AI không viết mã SKU (`check-post` chặn `SKU_IN_DRAFT`). Bài tiếng Việt được chọn lưu vào `post_vi.txt` **không có** `(SKU)`; bài đăng là bản Khmer, nên code gắn `(SKU)` (ví dụ `(GF393)`) vào bản Khmer sau khi dịch và điền, bằng `/logic/append-sku` (mục 6, amend 2026-11-25).

## 5. `write_quick_reply` → schema `quick_replies` (TXT-2)
- Prompt: `sop/prompts/write_quick_reply.md`. Đầu vào: bài đã chọn, brief, có hay không `promo`.
- Ra: `{"intro_vi": "có #{FULL_NAME}, giới thiệu sản phẩm", "offer_vi": "chỗ trống {PROMO} (nếu có) rồi {PRICE} rồi câu CTA theo luật TXT-5"}`. Được dùng lời kích cầu và lời trấn an chung (ưu đãi, cam kết chất lượng) kể cả khi không có `promo`; đây là chỗ duy nhất được có lời cam kết (amend 2026-11-25, bỏ `{POLICY}`).
- Kiểm (`/logic/validate-ai` schema `quick_replies`, truyền `has_promo`; `has_policy` không còn, gửi lên là 400): `intro_vi` có đúng một `#{FULL_NAME}` và không chỗ trống nào khác; `offer_vi` chỉ dùng `{PROMO}`, `{PRICE}` (không tên shop, không mã SKU, không `{POLICY}`, amend 2026-11-25), có đúng một `{PRICE}`; có `{PROMO}` khi và chỉ khi có `promo`; không chặn chữ kích cầu hay chữ cam kết; không có chữ số nào ngoài chỗ trống (kể cả chữ số in đậm Unicode, toàn độ rộng, chữ số Khmer); không nhắc phí giao hàng; không có tiền. Amend 2026-11-25 (tiêu chuẩn nội dung): `intro_vi` phải có câu kiểm hàng (cụm "kiểm hàng" hoặc "kiểm tra hàng"), thiếu thì `INSPECTION_MISSING`; `offer_vi` không được có "chỉ còn" hay "tiết kiệm" (một giá, không giá gốc), có thì `DISCOUNT_WORDING`. Giọng văn (amend 2026-11-26, giọng văn cảm xúc cho mẫu `/SKU`): ấm áp, cùng cảm xúc với bài đã chọn, điểm bán nói theo cảm giác; đây là luật của prompt, code không kiểm.

## 6. `translate_khmer` → schema `translation` (KM-1)
- Prompt: `sop/prompts/translate_khmer.md`. Đầu vào: bài đã chọn, `intro_vi`, `offer_vi`, đoạn `promo` (nếu có), tất cả vẫn còn chỗ trống.
- Ra: `{"post_km": "...", "intro_km": "...", "offer_km": "...", "promo_km": "..."}`. Giữ nguyên `#{FULL_NAME}` và mọi `{...}`; chỉ biết `{PRICE}`, `{PROMO}`, `#{FULL_NAME}` (`{SHOP}` và `{POLICY}` bị chặn kể cả khi bản tiếng Việt có, amend 2026-11-25). Kiểm bằng `/logic/validate-ai` schema `translation`, truyền `source_vi` (đúng 4 chữ tiếng Việt đã gửi vào prompt) và `has_promo`: mỗi trường giữ đúng các chỗ trống của trường tiếng Việt tương ứng, `promo_km` rỗng khi không có `promo`, không còn chữ Việt có dấu.
- Sau đó: `/logic/fill-templates` điền `{PRICE}`, `{PROMO}` (`promo_km`) (không còn `{POLICY}`, amend 2026-11-25), `/logic/append-sku` gắn `(SKU)` vào cuối `post_km` (giữ nguyên nếu bản dịch đã kết thúc bằng đúng `(SKU)`), rồi `/logic/check-khmer` với `sku`, `price` = `sell_price_usd`, `allowed_numbers` = [đoạn `promo` tiếng Việt của `product_info.txt`, chữ các trường brief có `source: user` (`user_numbers`)] (không lấy số từ `promo_km` do AI dịch), `post_vi` để giữ số dòng (`KHMER_LINES_MISMATCH`); dấu "。" được đổi thành "។" trước khi điền; không còn `expect_policy_km`, số khác giá không bị chặn (quyết định 2026-12-12: chỉ tiền bị chặn). Không đạt thì `blocked`.
- Chữ viết (sửa 2026-11-26, `flash-lite` từng dịch ra tiếng Thái): `validate-ai` schema `translation` trả `WRONG_SCRIPT` khi một trường có chữ Thái, Lào, Miến Điện hay Hán (chữ Latin của tên hãng được phép) và `NO_KHMER` khi không có chữ Khmer nào; `/logic/check-khmer` trả `KHMER_WRONG_SCRIPT` / `KHMER_NO_KHMER` làm chốt cuối. Sai thì dịch lại một lần như các lỗi schema khác.
- Workflow `khmer_translation` (P4 Task 11): chỉ chạy khi `skus.status = translating` (gọi từ `content_writing` sau khi lưu 2 tin, hoặc `/retry` khi bị chặn ở `translating`). Đọc `03_content/post_vi.txt`, `quick_reply_1_vi.txt` (`intro_vi`), `quick_reply_2_vi.txt` (`offer_vi`) qua `/files/read-text`, `promo_vi` và giá từ `01_analysis/brief.json` (`/logic/check-khmer-input`). Dịch **một lần** cho mọi fanpage; sai schema gọi lại một lần qua `/logic/build-retry-prompt`, vẫn sai thì `blocked`. Từng fanpage: `/logic/khmer-fanpage-inputs` → `/logic/fill-templates` → `/logic/append-sku` → `/logic/check-khmer`; `/logic/khmer-results` quyết định. Một fanpage trượt thì cả SKU `blocked`, không ghi file nào. Đạt thì ghi file rồi `status = waiting_video` và báo Telegram; không có bước duyệt bản Khmer (spec: duyệt một lần). Tìm video và chuyển `ready` là việc của P5 (`VID-1`).
- **File Khmer trong `03_content\`** (P4 Task 11):
  - SKU có **một** fanpage (giống cây thư mục của spec): `03_content/post_km.txt` (bài, kết thúc bằng `(SKU)`), `03_content/quick_reply_1_km.txt` (giới thiệu), `03_content/quick_reply_2_km.txt` (khuyến mãi nếu có, giá, CTA), `03_content/checks.json`.
  - Bài `NN ≥ 02` (TXT-3, amend 2026-12-02): cùng bố cục nhưng trong `03_content/post_NN/` (ví dụ `03_content/post_02/post_km.txt`, `03_content/post_02/<fanpage>/…`, `03_content/post_02/checks.json`); bài 01 giữ `03_content/` như dưới đây. Mã fanpage không được có dạng `post_NN`.
  - SKU có **nhiều** fanpage: `03_content/<fanpage>/post_km.txt`, `03_content/<fanpage>/quick_reply_1_km.txt`, `03_content/<fanpage>/quick_reply_2_km.txt` cho từng fanpage, và **một** `03_content/checks.json` chung. Từ amend 2026-11-25 (bỏ cam kết) nội dung các fanpage giống nhau; vẫn giữ một thư mục mỗi fanpage để không đổi cây thư mục mà các bước sau đọc.
  - `checks.json`: `{"sku", "price", "checked_at", "ok", "layout": "single|per_fanpage", "fanpages": [{"fanpage", "ok", "errors", "files"}]}` (xem `/logic/khmer-results`). Chỉ được ghi khi đạt, ghi sau cùng; không có secret.
