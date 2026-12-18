# Feature Spec: Ảnh mỏ neo tỉ lệ cho bộ ảnh có người mẫu
- **Spec ID:** `ANC`
- **Date:** 2026-12-17
- **Status:** `AMENDED (2026-12-18, lần bốn)` (Bắp Đại Ca chốt hai câu hỏi thiết kế 2026-12-17: bộ chấm ảnh có đổi, SKU cũ không đổi)

## 1. Goal & scope (YAGNI)
- **Problem:** Bộ ảnh có người mẫu hay vẽ sản phẩm **to hơn thật** (túi H0398, H0351, đồng hồ H0397; Bắp Đại Ca báo "tỉ lệ không khớp với mẫu"). Nguyên nhân đã thấy trong mã và dữ liệu (chẩn đoán 2026-12-17):
  - Ảnh tham chiếu gửi Flow toàn ảnh sản phẩm sạch nền trắng (`analyze_product.md`: "plain background preferred"), không ảnh nào cho Flow thấy **cỡ sản phẩm so với cơ thể**.
  - Kích thước thật (`image_facts`) có vào brief nhưng prompt ảnh cấm chữ số, nên không bao giờ đến Flow; 8/8 SKU đối chiếu chỉ có một câu "show scale".
  - Bộ chấm (`score_images.md`) không biết kích thước, chấm `pass` cả 6 ảnh vòng 1 của H0398 (confidence ~0,7) dù Bắp Đại Ca đã chê "quá to".
  - Luật `image_rules.md` "sản phẩm chiếm phần lớn khung ở ít nhất 4/6 ảnh" đẩy sản phẩm to lên khi có người trong khung.
  - Bằng chứng thử (2026-12-17, chưa phải kết luận chắc): thêm một ảnh nhà cung cấp có người làm ảnh tham chiếu cuối cho đồng hồ H0397 đưa tỉ lệ từ gần 1,0 về khoảng 0,5–0,65 (gần số thật 0,65–0,7); với túi H0351 chưa rõ (một cảnh nhỏ hơn, một cảnh vẫn to). Bộ đo bằng Gemini nhiễu ±0,15–0,25 nên **không** dùng làm cổng chặn.
- **In scope (MVP):**
  1. Bước phân tích chọn thêm **một ảnh mỏ neo** từ ảnh nhà cung cấp (có người hoặc bàn tay dùng sản phẩm); SKU không có ảnh như vậy thì để trống.
  2. Nhập SKU mới chép ảnh mỏ neo vào `01_analysis/reference/` và ghi vào brief.
  3. Khi dựng job Flow, các cảnh **có người** nhận ảnh mỏ neo làm ảnh tham chiếu cuối, kèm một câu cố định do mã thêm: giữ tỉ lệ sản phẩm với cơ thể, không sao chép mặt, quần áo, tư thế, bố cục, nền.
  4. Prompt kịch bản ảnh dùng `image_facts` để mô tả cỡ sản phẩm so với cơ thể **bằng chữ, không chữ số** cho cảnh có người (áp dụng cho mọi SKU có `image_facts` đã xác nhận).
  5. Bộ chấm ảnh nhận `image_facts` và ảnh mỏ neo (nếu có), và được phép trả lý do "sản phẩm to hơn thật" khi sai rõ; lý do hiện trong tin duyệt như mọi lý do khác (bộ chấm chỉ là gợi ý cho người duyệt, không tự loại ảnh, đúng `ai_calls.md` mục 3).
  6. Sửa luật SOP: bỏ "sản phẩm chiếm phần lớn khung" cho cảnh có người.
  7. Công tắc `settings.scale_anchor` (`on` mặc định) để tắt nhanh không cần triển khai lại.
- **Out of scope:**
  - **SKU đã có sẵn** (đã phân tích, như H0398, H0351, H0397) **không** được chọn mỏ neo bổ sung; chúng chạy như cũ (Bắp Đại Ca chốt 2026-12-17). Riêng mục 4 (chữ về cỡ) và mục 6 (luật SOP) là prompt dùng chung nên các SKU này vẫn hưởng.
  - **Sửa ảnh đã sinh** qua Flow (Bắp Đại Ca loại 2026-12-17).
  - Cổng đo tỉ lệ tự động chặn hoặc loại ảnh bằng số đo; chuẩn hoá `image_facts` thành số cm cho mã tính.
  - Đổi model Flow (Nano Banana 3 giữ nguyên; thử A/B với 2.1 chỉ nhích nhẹ, ghi ở mục 6).
  - Chọn mỏ neo bằng tay qua Telegram; mỏ neo cho cảnh không có người.

## 2. Business rules & configuration
- **Chọn mỏ neo (phân tích):** một ảnh của `00_source`, định dạng ảnh (không `.png` khi còn định dạng khác, như `reference_images`), có người hoặc bàn tay dùng sản phẩm, đúng mẫu và màu, **thấy rõ cỡ sản phẩm so với cơ thể** (ưu tiên ảnh thấy cả cẳng tay hoặc nửa người; tránh ảnh cận chỉ thấy mặt sản phẩm, ảnh người quay lưng che sản phẩm, ảnh ghép nhiều ảnh, ảnh toàn chữ). Không có ảnh phù hợp thì để trống, **không đoán**.
- **Cảnh có người:** cảnh có `prompt_en` chứa cụm bắt buộc về người mẫu (`young slim Khmer woman|man, fair warm skin, ...`, câu `image_script.md` bắt AI chép nguyên văn; mã nhận diện bằng chính cụm này, `validate-ai` không ép nó). Không thêm trường mới vào kịch bản.
- **Ảnh tham chiếu mỗi cảnh (tối đa 3):** cảnh có người = hai ảnh đầu của `reference_files` + ảnh mỏ neo (mỏ neo **thay** ảnh thứ ba); cảnh không người = `reference_files` như cũ. Ảnh mỏ neo trùng một ảnh trong `reference_files` thì bỏ qua (không gửi hai lần). *(amend 2026-12-18, lần bốn: "trùng" nhận theo **nguồn** trong brief, không theo tên file. Nhập SKU chép cùng một ảnh nguồn thành `ref_N.<ext>` và `anchor.<ext>` khác tên; nếu `reference_images[i] === scale_anchor_image` thì `reference_files[i]` bị loại khỏi cảnh có người, hai ảnh đầu lấy từ các ảnh còn lại. Làm được cả với SKU đã nhập, không cần nhập lại.)*
- **Câu cố định (mã thêm, tiếng Anh, không chữ số, đặt ở `host_bridge/src/logic/`):** giữ cỡ sản phẩm so với cơ thể như ảnh tham chiếu cuối; màu và chi tiết sản phẩm lấy từ các ảnh tham chiếu đầu; **không** sao chép mặt, quần áo, tư thế, bố cục hay nền của ảnh cuối. Dòng lệnh cuối cùng của một cảnh vẫn ≤ 480 ký tự (`AGENT_PROMPT_TOO_LONG` hiện tại); giới hạn `prompt_en` do AI viết (hiện 360) giảm tương ứng cho SKU có mỏ neo, giá trị chốt ở plan.
- **Chữ về cỡ trong kịch bản:** với cảnh có người, một cụm nêu cỡ sản phẩm so với một bộ phận cơ thể (ví dụ nửa bề vai, vừa bàn tay, nằm ngang hông), suy từ `image_facts` đã xác nhận (nguồn `user`); không chữ số; không có `image_facts` thì bỏ qua. Luật cấm chữ số trong `prompt_en` giữ nguyên.
- **Bộ chấm ảnh:** nhận `image_facts` (hoặc "không có") và ảnh mỏ neo gắn nhãn riêng trong nhóm ảnh tham chiếu. Chỉ cho `pass: false` với lý do "sản phẩm to hơn thật so với người mẫu" (hoặc "nhỏ hơn thật") khi **lệch rõ** (khoảng hơn một phần ba); lệch nhẹ không loại, vì phép đo của AI nhiễu. Ảnh không người không bị xét.
- **Trang phục và cổ tay (amend 2026-12-18, chốt lần ba):** trang phục **không** do mã chọn và **không** có luật hay bảng màu trong SOP: `image_script.md` và `image_rules.md` về bản 4/12 (6 luật gọn) vì bộ ảnh 4–7/12 đẹp hơn và đa dạng hơn (Bắp Đại Ca). Mã chỉ thêm câu cố định `Bare wrists, no jewelry.` vào cuối `prompt_en` của mọi cảnh có người (sản phẩm là đồng hồ hay trang sức, nhận theo tên: `No other jewelry.`), có mỏ neo hay không. Khuôn mặt người mẫu được phép lộ; bộ chấm không còn chấm lỗi lộ mặt. Luật 7 của `image_script.md` (cỡ bằng chữ theo `image_facts_text`, ANC-5) được thêm lại. Giới hạn `prompt_en` dặn AI giảm còn 330 vì Gemini viết dài hơn mức được dặn 15–30%.
- **SKU cũ:** brief không có `scale_anchor_image` thì mọi bước trên về mỏ neo bị bỏ qua, hành vi như cũ.
- **Secrets / infrastructure mới:** không có.
- **Tham số chỉnh được:** `settings.scale_anchor` (`on|off`, mặc định `on`; hàng thêm trực tiếp vào bảng `settings` của n8n và dòng mẫu trong `n8n/data_tables/settings.rows.json`, như `watermark_removal`). Mức lệch "rõ" nằm trong chữ của `sop/prompts/score_images.md`, sửa không cần triển khai lại mã.
- **Enums / hằng:** tên file `anchor` và trường brief đặt thành hằng; câu cố định là hằng có test.

## 3. Database & interfaces
- **Schema changes:** `None` (bảng `settings` thêm một dòng; cột `skus` không đổi).
- **API / module signatures (chốt ở plan):**
  - `ai-schemas/brief.ts`: thêm `scale_anchor_image` (chuỗi, rỗng được, phải là file của `00_source` khi có), kiểm hợp lệ như `reference_images`. Prompt `sop/prompts/analyze_product.md` thêm quy tắc chọn mỏ neo.
  - `sku_intake.json` (nơi chép `reference_files`): chép mỏ neo thành `01_analysis/reference/anchor.<ext>`, ghi `scale_anchor_file` vào brief; hợp đồng `ai_calls.md` mục 1.
  - Hàm thuần mới trong `host_bridge/src/logic/`: gắn ảnh mỏ neo và câu cố định vào các cảnh có người của một lô (nhận `shots`, brief, `settings.scale_anchor`; trả `shots` đã sửa). `image_round.json` gọi hàm này trước `POST /flow/jobs`. Ghi vào `host_bridge_api.md`.
  - `round-context.ts` hoặc nơi dựng biến chấm: thêm `image_facts_text` và danh sách ảnh mỏ neo; `score_images.md` thêm hai chỗ trống tương ứng (hợp đồng `ai_calls.md` mục 3).
  - `sop/prompts/image_script.md` và `sop/image_rules.md`: sửa chữ như mục 2 (cần Bắp Đại Ca duyệt khi plan chạy, đã chốt hướng ở spec này).
- **External services:** Gemini (phân tích, viết kịch bản, chấm ảnh) qua relay, fake `AiCallFake` có sẵn trong test; Flow chỉ qua nút bấm, test dùng driver giả có sẵn. Một lượt chạy thật có Bắp Đại Ca xem ảnh (ANC-10).

## 4. Acceptance criteria
Mỗi tiêu chí có mã. `/bap-ship` từ chối merge khi còn tiêu chí chưa tick.
- [ ] `ANC-1` **Phân tích:** phản hồi AI có `scale_anchor_image` hợp lệ (rỗng hoặc đúng một file của `00_source`, không `.png` khi có định dạng khác); sai thì `validate-ai` trả lỗi tiếng Việt nêu tên trường. Test cho cả hai nhánh. Prompt `analyze_product.md` có quy tắc chọn mỏ neo.
- [ ] `ANC-2` **Nhập SKU mới:** brief của SKU mới có `scale_anchor_image`; khi không rỗng, file `01_analysis/reference/anchor.<ext>` tồn tại và `scale_anchor_file` trỏ tới nó; khi rỗng thì không có file và không có `scale_anchor_file`. Thấy bằng cách mở thư mục SKU và `brief.json`. SKU cũ không bị sửa.
- [ ] `ANC-3` **Ảnh tham chiếu:** lô gửi Flow có cảnh có người mang đúng `[reference_files[0], reference_files[1], mỏ neo]`, cảnh không người mang `reference_files`, không cảnh nào quá 3 ảnh. Mỏ neo trùng ảnh tham chiếu thì không gửi hai lần. Test hàm thuần với đủ trường hợp. *(amend 2026-12-18, lần bốn: "trùng" theo nguồn trong brief chứ không theo tên file; test thêm ca H0395: `reference_images[0] === scale_anchor_image` nhưng `ref_1.jpg` ≠ `anchor.jpg` thì cảnh có người không mang `ref_1.jpg`, mang hai ảnh khác cộng mỏ neo.)*
- [ ] `ANC-4` **Câu cố định:** mọi cảnh có mỏ neo có câu cố định ở cuối `prompt_en`, không chữ số, dòng cuối ≤ 480 ký tự; cảnh không có mỏ neo không đổi một chữ. Test cho độ dài ở biên. *(amend 2026-12-18, lần bốn: câu nói rõ hơn rằng áo, tư thế, góc máy và nơi chụp phải khác ảnh cuối; chỉ giữ cỡ sản phẩm so với cơ thể. Giới hạn `prompt_en` dặn AI chốt lại ở plan nếu câu dài hơn.)*
- [ ] `ANC-5` **Chữ về cỡ:** với brief có `image_facts` xác nhận, kịch bản của cảnh có người chứa một cụm cỡ-so-với-cơ thể và vẫn qua `validate-ai` (không chữ số); brief không có `image_facts` thì không bắt buộc. Prompt `image_script.md` có quy tắc; test bằng AI giả.
- [ ] `ANC-6` **Luật SOP:** `image_rules.md` không còn yêu cầu sản phẩm chiếm phần lớn khung cho cảnh có người (vẫn giữ cho ảnh không người); `score_images.md` khớp luật đó.
- [ ] `ANC-7` **Bộ chấm:** lời gọi chấm có `image_facts` và ảnh mỏ neo (khi có), ảnh mỏ neo được gắn nhãn khác ảnh tham chiếu thường; AI giả trả "sản phẩm to hơn thật" thì ảnh đó có `pass: false` với đúng lý do (không tự loại ảnh, người duyệt vẫn quyết); ảnh không người, SKU không mỏ neo và không `image_facts` thì chấm như cũ. Lý do hiện trong tin duyệt.
- [ ] `ANC-8` **Công tắc:** `settings.scale_anchor = off` → không gắn mỏ neo, không câu cố định, bộ chấm không nhận mỏ neo (như trước). Giá trị không hợp lệ rơi về `on` kèm cảnh báo log, không làm hỏng job. Test cả ba giá trị.
- [x] `ANC-9` **Hợp đồng và cổng:** `ai_calls.md`, `host_bridge_api.md`, `data_tables.md` cập nhật cùng commit với mã; workflow `sku_intake`, `image_round` (và nơi chấm) đẩy lên n8n sau khi Bắp Đại Ca đồng ý, `pull` lại vào repo; `python .hooks/kit.py check --full` xanh. *(đạt 2026-12-18: hợp đồng cập nhật cùng mã, `kit.py check --full` đạt, workflow `image_round` đã đẩy lên n8n)*
- [ ] `ANC-10` **Chạy thật:** một SKU **nhập mới** (có ảnh nhà cung cấp có người) chạy `/images`: thấy `anchor.<ext>` trong `01_analysis/reference/`, các cảnh có người trong `job.json` của Flow mang ảnh đó ở vị trí cuối, ảnh sinh ra **không** sao chép mặt, quần áo, bố cục hay nền của mỏ neo, và Bắp Đại Ca xem ít nhất một bộ túi hoặc đồng hồ rồi xác nhận tỉ lệ sát thực tế hơn trước. *(2026-12-18, còn mở. Lượt chạy thật H0395 (vòng 1–3): phần máy đạt (có `anchor.jpg`, mọi cảnh có người mang nó ở cuối), nhưng Bắp Đại Ca **không chấp nhận** ảnh sinh ra: r3 S1 và S4 quay từ phía sau, áo sơ mi lanh trắng ngà, quần đen, tóc dài sẫm, đúng bộ đồ và tư thế của mỏ neo; và `anchor.jpg` trùng byte với `ref_1.jpg` nên ảnh người đi vào Flow hai lần. Sửa ở Task 14, chạy lại ở Task 15; điều kiện thêm: ảnh sinh ra không dùng lại áo, tư thế, góc máy của mỏ neo.)*
- [x] `ANC-11` **Trang phục (không có bảng màu):** (amend 2026-12-18, chốt lần ba) `image_script.md` và `image_rules.md` quay về bản 4/12: không bảng màu, không luật ép trang phục, AI tự chọn. Bắp Đại Ca xem bộ H0351 (set_03) và H0398W (set_02) và xác nhận trang phục, bối cảnh tốt hơn ("ổn hơn rồi", 2026-12-18). Còn ghi nhận: áo vẫn nghiêng tông be, lanh.
- [x] `ANC-12` **Cổ tay:** (amend 2026-12-18) mọi cảnh có người có câu cuối `Bare wrists, no jewelry.` (sản phẩm đồng hồ hoặc trang sức: `No other jewelry.`); chừa chỗ trong `promptMaxChars` và trình kiểm kịch bản; dòng Agent quá `MAX_SHOT_LINE_CHARS` bị từ chối (`WRISTS_PROMPT_TOO_LONG`), không cắt; chạy thật một bộ không còn vòng, nhẫn, đồng hồ lạ ở cổ tay. *(đạt 2026-12-18: cổ tay trống ở các ảnh có người của H0351 và H0398W)*

## 5. Edge cases
- Không có ảnh người trong `00_source` (như H0398): `scale_anchor_image` rỗng; cỡ vẫn đi qua chữ (mục 4) nếu có `image_facts`.
- Ảnh mỏ neo bị xoá hoặc không đọc được khi dựng job: bỏ mỏ neo và câu cố định cho lô đó, ghi log cảnh báo, job vẫn chạy (không chặn vì ảnh phụ).
- Mỏ neo khác màu với sản phẩm đang làm: câu cố định nói rõ màu lấy từ các ảnh tham chiếu đầu; rủi ro vẫn còn, người duyệt là chốt cuối.
- Cận cảnh cổ tay (đồng hồ): mô hình dễ bắt chước bố cục mỏ neo (lượt thử H0397 S2); chỉ ghi nhận, không có cách chặn tự động, người duyệt bác bằng phản hồi vòng làm lại.
- Mỏ neo là ảnh người thật của nhà cung cấp: ảnh sinh ra phải là người mẫu mới (luật người mẫu Khmer giữ nguyên); nếu thấy ảnh sao chép gương mặt thì tắt `scale_anchor` và báo.
- Phản hồi chấm bị cắt vì vượt ngân sách byte của lượt chấm khi thêm ảnh mỏ neo: lượt tự giảm số ảnh (cơ chế `score-batches` có sẵn), plan phải tính ngân sách có thêm một ảnh.
- Gemini chấm ảnh lệch ±0,25 giữa các lượt: vì vậy chỉ loại ảnh khi lệch rõ, và lần làm lại tối đa theo `max_image_rounds` (không chặn vô hạn).

## 6. Change log
- 2026-12-17: tạo spec. Bắp Đại Ca chốt: dùng ảnh nhà cung cấp có người làm mỏ neo **ngay từ lần sinh đầu**, không sửa ảnh đã sinh; bộ chấm ảnh có đổi (hỏi 1 = B); SKU cũ không thêm mỏ neo (hỏi 2 = A). Thử A/B model 2026-12-17: Nano Banana 2.1 cho túi nhỏ hơn 10–25% so với Nano Banana 3 (mắt, 2 cảnh), không đủ để quyết đổi model; giữ nguyên Nano Banana 3.

- 2026-12-18: amend. Bắp Đại Ca chọn màu áo trung tính, không sặc sỡ, nhẹ nhàng, làm nổi sản phẩm (tương phản màu sản phẩm); mã gắn áo và `bare wrists, no jewelry` thay cho AI (nguyên nhân: vòng 3 của H0398 trang phục 5/6 ảnh dồn màu be, trang sức lạ ở cổ tay). Thêm `ANC-11`, `ANC-12`; Task 11–13.
- 2026-12-18 (lần hai): Bắp Đại Ca bỏ bảng màu áo do mã gán ("quá nhiều luật, dập khuôn, mất tính đa dạng"): `ANC-11` chuyển thành định hướng phong cách trong SOP, mã chỉ giữ câu cổ tay (`ANC-12`) và nhận diện đồng hồ/trang sức theo tên.
- 2026-12-18 (lần ba): SOP ảnh khôi phục bản 4/12 (commit `c198541`), bỏ luật không lộ mặt khỏi SOP và bộ chấm, thêm lại luật cỡ (luật 7). `ANC-9`, `ANC-11`, `ANC-12` đạt; `ANC-10` còn mở. Model Flow: Nano Banana 2.1 cho mọi SKU. Lỗi H0351 (dòng Agent quá 480) sửa bằng giới hạn dặn AI 330 (`f2d3f1c`).
- 2026-12-18 (lần bốn): amend sau lượt chạy thật H0395. Nguyên nhân: mã loại trùng bằng so tên file (`scale-anchor.ts:89`), nhưng nhập SKU chép cùng ảnh nguồn thành `ref_1.jpg` và `anchor.jpg`, nên luật "không gửi hai lần" không bao giờ chạy. Đổi `ANC-3` (trùng theo nguồn trong brief), `ANC-4` (câu cố định nhấn khác áo, tư thế, góc máy, nơi chụp), `ANC-10` (thêm điều kiện không bắt chước). Thêm Task 14, 15. Hai lỗi riêng (vòng 2 lặp prompt, bộ chấm bỏ sót chữ logo) ghi ở `docs/ideas/2026-12-18-image-quality-open-issues.md` mục 2b, không thuộc spec này.