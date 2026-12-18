# Implementation Plan: Ảnh mỏ neo tỉ lệ cho bộ ảnh có người mẫu
- **Spec:** `docs/specs/2026-12-17-image-scale-anchor.md`
- **Branch:** `fix/image-scale-ratio` (đã có commit sửa Flow `2801a6b` và spec `ca47752`)

## Kết quả dò mã lúc plan
- Ảnh tham chiếu chọn ở `sop/prompts/analyze_product.md` ("plain background preferred"), kiểm ở `host_bridge/src/logic/ai-schemas/brief.ts:88-95`, chép thành `01_analysis/reference/ref_N` bởi `copySkuReferences` (`host_bridge/src/files/analysis.ts:313`, route `/files/copy-references`, gọi từ `sku_intake.json`).
- Lô Flow dựng ở node Code `Build Flow job` của `image_round.json` (mọi cảnh nhận cả `reference_files`). Ngữ cảnh vòng ở `/logic/round-context` (`round-context.ts`, đã có `fragile_details_text`, `sanitized_brief` gồm `image_facts` đã xác nhận).
- Kịch bản kiểm ở `ai-schemas/script.ts:49`: dòng sau khi bọc ≤ `MAX_SHOT_LINE_CHARS` = 480 (`flow/agent/prompt.ts:13`). Prompt `image_script.md` hứa "MAX 360".
- Chấm ảnh: `image_round` → `/logic/score-batches` (ngân sách theo `reference_bytes`, `score-batches.ts:20`) → `image_score_batch.json`, node `Build score Gemini request` gắn nhãn ảnh và điền `fragile_details`, `image_rules`.
- Cài đặt ảnh đọc qua `/logic/image-settings`.

## Tasks
Mỗi task một commit. `Tier`: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check`: `TDD` hoặc `Verify`.

### [x] Task 1: Brief có trường ảnh mỏ neo và prompt phân tích chọn nó
- **Criteria:** `ANC-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/brief.ts`, `host_bridge/src/logic/brief.ts` (thêm vào `AI_ONLY_FIELDS`), `sop/prompts/analyze_product.md`, `docs/contracts/ai_calls.md` (mục 1), test `host_bridge/test/ai-brief-schema.test.ts` (hoặc file test brief hiện có)
- **Config / constants:** `SCALE_ANCHOR_FIELD = "scale_anchor_image"`
- **Red / verification step:** test: chuỗi rỗng hợp lệ; file có trong `source_files` hợp lệ; file không có → `SCALE_ANCHOR_INVALID` có `message_vi`; `.png` khi có định dạng khác → lỗi; thiếu trường ở brief cũ → hợp lệ (SKU cũ). Trường không lọt vào kiểm chữ bài đăng (như `reference_images`).
- **Green implementation:** thêm kiểm hợp lệ; prompt thêm quy tắc chọn mỏ neo (spec mục 2) và trường vào khuôn JSON trả về.
- **How to see:** không nhìn thấy được tới Task 3.
- **Planned commit:** `feat(logic): the product brief names a scale anchor photo`

### [x] Task 2: Chép ảnh mỏ neo cùng ảnh tham chiếu
- **Criteria:** `ANC-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/analysis.ts`, `host_bridge/src/routes/files.ts`, `docs/contracts/host_bridge_api.md`, test của `copySkuReferences` / route files
- **Config / constants:** `ANCHOR_FILE_STEM = "anchor"`
- **Red / verification step:** test: thân `{source_files, anchor_file}` → thư mục `01_analysis/reference/` có `ref_N` và `anchor.<ext>`, trả `anchor_file: "01_analysis/reference/anchor.jpg"`; không có `anchor_file` hoặc rỗng → như cũ, `anchor_file: null`; anchor không tồn tại hoặc sai đuôi → `FilesError` tiếng Việt và thư mục cũ còn nguyên (đổi nguyên tử như hiện tại).
- **Green implementation:** chép anchor vào cùng thư mục tạm trước khi đổi tên; route nhận trường tùy chọn.
- **How to see:** không nhìn thấy được tới Task 3.
- **Planned commit:** `feat(files): copy the scale anchor photo with the reference photos`

### [x] Task 3: Nhập SKU ghi ảnh mỏ neo vào brief
- **Criteria:** `ANC-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** —
- **Red / verification step:** test workflow: node gọi `/files/copy-references` gửi `anchor_file` lấy từ `scale_anchor_image` của brief; node ghi brief thêm `scale_anchor_file` khi route trả khác `null`, không thêm khi `null`. `validate-workflows.mjs` xanh.
- **Green implementation:** sửa node HTTP và node Code ghi brief (Code chỉ đổi dạng dữ liệu). Chưa đẩy lên n8n (Task 9).
- **How to see:** không nhìn thấy được tới Task 9.
- **Planned commit:** `feat(n8n): intake stores the scale anchor photo in the brief`

### [x] Task 4: Công tắc và ngữ cảnh vòng ảnh cho mỏ neo
- **Criteria:** `ANC-5`, `ANC-7`, `ANC-8`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/round-context.ts`, `host_bridge/src/logic/image-rounds.ts` (hoặc nơi xử lý `/logic/image-settings`), `docs/contracts/host_bridge_api.md`, `docs/contracts/data_tables.md`, `n8n/data_tables/settings.rows.json`
- **Config / constants:** `ScaleAnchorMode = { On: "on", Off: "off" }`, mặc định `on`; `PROMPT_EN_MAX_CHARS = 360`, `PROMPT_EN_MAX_CHARS_WITH_ANCHOR` (tính từ 480 − phần bọc − câu cố định, có test giữ đúng phép tính)
- **Red / verification step:** test `image-settings`: `on`, `off`, thiếu → `on`, giá trị lạ → `on` kèm `warning_vi`. Test `round-context`: brief có `scale_anchor_file` và công tắc `on` → `scale_anchor_file` trả về, `prompt_max_chars` = giá trị có mỏ neo; công tắc `off` hoặc brief cũ → `scale_anchor_file: null`, `prompt_max_chars: 360`; `image_facts_text` = các câu đã xác nhận nối bằng "; " hoặc "không có".
- **Green implementation:** mở rộng hai hàm thuần và route tương ứng.
- **How to see:** không nhìn thấy được tới Task 9.
- **Planned commit:** `feat(logic): image settings and round context carry the scale anchor`

### [x] Task 5: Gắn ảnh mỏ neo và câu cố định vào cảnh có người
- **Criteria:** `ANC-3`, `ANC-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/scale-anchor.ts` (mới), `host_bridge/src/routes/logic.ts` (`POST /logic/anchor-shots`), `docs/contracts/host_bridge_api.md`, test `host_bridge/test/logic-scale-anchor.test.ts`
- **Config / constants:** `SCALE_ANCHOR_SENTENCE` (tiếng Anh, không chữ số, spec mục 2), cụm nhận diện người lấy từ hằng đã có của luật người mẫu (không viết lại chuỗi)
- **Red / verification step:** test: cảnh có cụm người mẫu → refs `[ref1, ref2, anchor]` và `prompt_en` kết thúc bằng câu cố định; cảnh không người → không đổi; chỉ có 2 `reference_files` → `[ref1, ref2, anchor]`; anchor trùng một ref → không thêm lần hai; `scale_anchor_file` null → mọi cảnh không đổi; dòng bọc (`shotLine`) vượt 480 → lỗi `ANCHOR_PROMPT_TOO_LONG` tiếng Việt, không cắt chữ.
- **Green implementation:** hàm thuần + route mỏng.
- **How to see:** không nhìn thấy được tới Task 9.
- **Planned commit:** `feat(logic): add the scale anchor to the shots with a person`

### [x] Task 6: Kịch bản ảnh để chỗ cho câu cố định và mô tả cỡ bằng chữ
- **Criteria:** `ANC-4`, `ANC-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/script.ts`, `sop/prompts/image_script.md`, `docs/contracts/ai_calls.md` (mục 2), test kiểm kịch bản
- **Config / constants:** dùng `PROMPT_EN_MAX_CHARS_WITH_ANCHOR` của Task 4; biến prompt mới `prompt_max_chars`, `image_facts_text`
- **Red / verification step:** test: `validate-ai` kịch bản với `scale_anchor: true` từ chối cảnh có người mà dòng bọc cộng câu cố định > 480 (`PROMPT_TOO_LONG`); `scale_anchor` vắng → như cũ. Prompt `image_script.md` có quy tắc "một cụm cỡ so với cơ thể, suy từ image_facts, không chữ số" và dùng `{{prompt_max_chars}}` thay số 360 viết cứng.
- **Green implementation:** thêm tùy chọn vào kiểm kịch bản; sửa chữ prompt (Bắp Đại Ca duyệt chữ SOP trước khi commit).
- **How to see:** không nhìn thấy được tới Task 9.
- **Planned commit:** `feat(sop): the image script leaves room for the anchor and states size in words`

### [x] Task 7: Luật ảnh và bộ chấm biết kích thước, ảnh mỏ neo
- **Criteria:** `ANC-6`, `ANC-7`
- **Tier:** light
- **Check:** Verify
- **Files:** `sop/image_rules.md`, `sop/prompts/score_images.md`, `docs/contracts/ai_calls.md` (mục 3)
- **Config / constants:** biến prompt mới `image_facts_text`; nhãn ảnh "Scale reference" cho ảnh mỏ neo
- **Red / verification step:** đọc lại: `image_rules.md` chỉ giữ "sản phẩm chiếm phần lớn khung" cho ảnh không người; `score_images.md` có `{{image_facts_text}}`, mô tả nhãn ảnh mỏ neo (chỉ dùng để so cỡ), luật chỉ loại khi lệch rõ (khoảng hơn một phần ba) với lý do "sản phẩm to hơn thật so với người mẫu" / "nhỏ hơn thật", ảnh không người không xét. `check --full` xanh. Bắp Đại Ca duyệt chữ SOP trước khi commit.
- **Green implementation:** sửa chữ SOP và hợp đồng.
- **How to see:** mở hai file SOP, thấy luật mới.
- **Planned commit:** `docs(sop): image rules and scoring check product size against the body`

### [x] Task 8: Nối mỏ neo vào workflow sinh ảnh và chấm ảnh
- **Criteria:** `ANC-3`, `ANC-4`, `ANC-5`, `ANC-7`, `ANC-8`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/image_round.json`, `n8n/workflows/image_score_batch.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** —
- **Red / verification step:** test workflow: `image_round` gọi `/logic/image-settings` (có `scale_anchor`), truyền `prompt_max_chars` và `image_facts_text` vào prompt kịch bản, gửi `scale_anchor` cho `validate-ai`, gọi `/logic/anchor-shots` giữa `Build Flow job` và `Enqueue Flow job`; `Build score batches body` cộng dung lượng ảnh mỏ neo vào `reference_bytes`; `image_score_batch` gắn ảnh mỏ neo sau ảnh tham chiếu với nhãn riêng và điền `image_facts_text`. `validate-workflows.mjs` xanh, `node --test` n8n xanh.
- **Green implementation:** sửa node (Code chỉ đổi dạng dữ liệu; luật nằm ở Task 4–6).
- **How to see:** không nhìn thấy được tới Task 9.
- **Planned commit:** `feat(n8n): send the scale anchor to Flow and to the image scorer`

### [x] Task 9: Đưa lên và chạy thật trên một SKU mới
- **Criteria:** `ANC-9`, `ANC-10`
- **Tier:** deep
- **Check:** Verify
- **Files:** `STATE.md`, `docs/runbook/flow-trial.md` (ghi lượt chạy thật)
- **Config / constants:** thêm dòng `scale_anchor = on` vào bảng `settings` của n8n
- **Red / verification step:** cần Bắp Đại Ca đồng ý: sao lưu (`D:\camflow\backup\`) rồi đẩy `sku_intake`, `image_round`, `image_score_batch`; thêm dòng `settings`; khởi động lại host_bridge (Flow phải `idle`). Bắp Đại Ca nhập một SKU mới có ảnh nhà cung cấp có người rồi chạy `/images`. Kiểm: `01_analysis/reference/anchor.*`; `job.json` của Flow có ảnh mỏ neo ở cuối các cảnh có người; ảnh sinh không sao chép mặt, quần áo, bố cục; tin duyệt hiện lý do tỉ lệ khi bộ chấm loại; Bắp Đại Ca xác nhận tỉ lệ. Thử `scale_anchor = off` trên một vòng làm lại nếu Bắp Đại Ca muốn.
- **Green implementation:** sửa theo kết quả thử (tính vào Rule 2B).
- **How to see:** Telegram → tin duyệt ảnh của SKU mới: người mẫu cầm hoặc đeo sản phẩm với cỡ sát ảnh nhà cung cấp; thư mục `D:\camflow\sku\<SKU>\01_analysis\reference\` có `anchor.*`.
- **Planned commit:** `chore(n8n): ship the scale anchor and record the live run`

### [x] Task 10: Cổng kiểm cuối
- **Criteria:** `ANC-9`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/specs/2026-12-17-image-scale-anchor.md`, `STATE.md`
- **Config / constants:** —
- **Red / verification step:** `python .hooks/kit.py check --full` xanh; đối chiếu từng `ANC-n` với test và kết quả Task 9.
- **Green implementation:** chỉ tick tiêu chí đã thấy đạt; tiêu chí chưa thấy ghi vào Open items.
- **How to see:** mở spec, mục 4.
- **Planned commit:** `docs(spec): tick the scale anchor criteria after the live run`

### [x] Task 11: Hàm cổ tay trống (amend 2026-12-18; bản gán áo theo bảng màu đã bỏ trong Task 12)
- **Criteria:** `ANC-11`, `ANC-12`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/outfit.ts` (mới), `host_bridge/src/routes/logic.ts`, `host_bridge/test/logic-outfit.test.ts` (mới), `host_bridge/test/logic-routes.test.ts`
- **Config / constants:** bảng màu áo và câu cố định là hằng có tên; từ màu sáng/tối là bảng hằng
- **Red / verification step:** test: sản phẩm sáng cho áo nhóm tối, sản phẩm tối cho áo nhóm sáng, không rõ màu thì xen kẽ, hơn 6 cảnh có người dùng lại màu, cảnh không người không đổi, không be/kem/lanh/khaki, dòng quá dài bị từ chối; route `/logic/anchor-shots` nhận thêm `product_colors` (tuỳ chọn) và gọi hàm mới sau `anchorShots`.
- **Green implementation:** `dressShots` thuần, nối vào route; `promptMaxChars` trừ chỗ cho câu mới.
- **How to see:** không có thay đổi nhìn thấy được (hàm thuần).
- **Planned commit:** `feat(logic): assign neutral outfit colours and bare wrists to person shots`

### [x] Task 12: Đổi mã sang chỉ cổ tay; SOP, workflow và hợp đồng (amend 2026-12-18)
- **Criteria:** `ANC-11`, `ANC-12`, `ANC-9`
- **Tier:** standard
- **Check:** Verify
- **Files:** `sop/prompts/image_script.md`, `sop/image_rules.md`, `n8n/workflows/image_round.json`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** —
- **Red / verification step:** node `Anchor shots` gửi `product_colors` từ `Build round context`; luật 8 của `image_script.md` đổi thành "không nêu màu áo, mã gắn", bảng 12 màu trong `image_rules.md` đổi sang bảng trung tính; có test chặn lệch hợp đồng nếu đã có mẫu tương tự.
- **Green implementation:** sửa chữ SOP (cần Bắp Đại Ca duyệt chữ trước khi commit), sửa workflow trong repo (chưa đẩy lên n8n), cập nhật hợp đồng cùng commit.
- **How to see:** đọc `sop/prompts/image_script.md` luật 8.
- **Planned commit:** `feat(sop): neutral outfit palette assigned by code, workflow sends product colours`

### [x] Task 13: Chạy thật bộ ảnh với áo trung tính (amend 2026-12-18)
- **Criteria:** `ANC-11`, `ANC-12`
- **Tier:** light
- **Check:** Verify
- **Files:** `STATE.md`
- **Config / constants:** —
- **Red / verification step:** gộp vào lượt đẩy của Task 9 (sao lưu, `push.mjs`), rồi `/images` một SKU có người mẫu.
- **Green implementation:** ghi kết quả; nếu còn be hoặc trang sức lạ thì ghi vào Open items.
- **How to see:** Telegram → tin duyệt ảnh: áo trung tính tương phản với sản phẩm, cổ tay trống.
- **Planned commit:** `docs(state): record the outfit run`

### [x] Task 14: Loại ảnh tham chiếu trùng nguồn với mỏ neo, siết câu cố định (amend 2026-12-18, lần bốn)
- **Criteria:** `ANC-3`, `ANC-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/scale-anchor.ts`, `host_bridge/src/routes/logic.ts` (nếu route chưa nhận `reference_images` và `scale_anchor_image` của brief), `n8n/workflows/image_round.json` (node `Anchor shots` gửi thêm hai trường này), `host_bridge/test/logic-scale-anchor.test.ts`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** `SCALE_ANCHOR_SENTENCE` là hằng có test; không số
- **Red / verification step:** test đỏ trước: brief có `reference_images = ["a.jpg","b.jpg","c.jpg"]`, `scale_anchor_image = "a.jpg"`, `reference_files = [ref_1, ref_2, ref_3]`, anchor `anchor.jpg` → cảnh có người mang `[ref_2, ref_3, anchor.jpg]`; không trùng thì như cũ; thiếu `reference_images` trong đầu vào thì rơi về hành vi cũ (so tên file); cảnh không người không đổi; câu cố định chứa ý "khác áo, tư thế, góc máy, nơi chụp", không chữ số, dòng cuối ≤ 480 và `promptMaxChars` còn khớp.
- **Green implementation:** hàm thuần dựng danh sách ảnh theo nguồn (`reference_images[i]` ↔ `reference_files[i]`), sửa câu cố định, nối route và workflow trong repo (chưa đẩy n8n), cập nhật hợp đồng cùng commit.
- **How to see:** không có thay đổi nhìn thấy được tới Task 15.
- **Planned commit:** `fix(logic): drop the reference that is the anchor source, tell Flow to vary outfit and pose`

### [x] Task 15: Chạy lại bộ ảnh H0395 và kiểm ANC-10 (amend 2026-12-18, lần bốn)
- **Criteria:** `ANC-10`, `ANC-9`
- **Tier:** light
- **Check:** Verify
- **Files:** `STATE.md`, `docs/specs/2026-12-17-image-scale-anchor.md`
- **Config / constants:** —
- **Red / verification step:** cần Bắp Đại Ca đồng ý: sao lưu `image_round` rồi đẩy bằng `push.mjs`, khởi động lại host_bridge nếu mã đổi (Flow phải `idle`). Bắp Đại Ca chạy lại ảnh H0395 (làm lại cả bộ). Kiểm: `job.json` cảnh có người mang đúng hai ảnh đầu khác nguồn mỏ neo, mỏ neo ở cuối; ảnh sinh không lặp áo, quần, tư thế quay lưng của mỏ neo; Bắp Đại Ca xác nhận tỉ lệ và không bắt chước.
- **Green implementation:** ghi kết quả vào spec; đạt thì tick `ANC-3`, `ANC-4`, `ANC-10`; chưa đạt thì ghi lại và quay lại bàn phương án dự phòng (cắt ảnh mỏ neo, hoặc ép chọn mỏ neo thân trước) qua `/bap-amend`.
- **How to see:** Telegram → tin duyệt ảnh H0395 vòng mới: người mẫu mặc đồ và tư thế khác ảnh nhà cung cấp, túi cỡ sát thật.
- **Planned commit:** `docs(spec): record the H0395 anchor rerun`

## Ghi chú
- 2026-12-18 (sau `/bap-review`): câu cố định có thêm "face"; giới hạn `prompt_en` cho SKU có mỏ neo chốt ở **236** ký tự (330 khi không mỏ neo). Hai tiêu chí còn lại của spec: `ANC-6` chưa tick (SOP quy luật "chiếm phần lớn khung"), cần Bắp Đại Ca quyết.
- 2026-12-18: Task 15 và Task 9 đóng: H0395 vòng 5 đạt `ANC-10` (Bắp Đại Ca xác nhận). Lỗi phụ: node `Build round context` không chuyển `anchor_duplicate_files`, sửa ở `785c4a5`, test thêm ở `n8n/scripts/test/workflows.test.mjs`. Còn tiêu chí chưa tick của spec: xem mục 4.
- Amend 2026-12-18 (lần bốn): Task 14, 15 phủ `ANC-3`, `ANC-4`, `ANC-10` sau lượt chạy thật H0395; Task 5, 8 giữ tick như lịch sử.
- 2026-12-18: Task 13 và 10 đóng (check --full đạt; Bắp Đại Ca xác nhận bộ H0351 và H0398W ổn hơn). Task 9 còn mở vì `ANC-10` chưa có SKU mới với ảnh nhà cung cấp có người; workflow đã đẩy lên n8n.
- Amend 2026-12-18: Task 11, 12 làm **trước** Task 9; Task 9 đẩy cả hai lên n8n cùng lượt; `ANC-11`, `ANC-12` phủ ở T11, T12, T13.
- Phủ tiêu chí: `ANC-1` T1; `ANC-2` T2, T3; `ANC-3` T5, T8; `ANC-4` T5, T6, T8; `ANC-5` T4, T6, T8; `ANC-6` T7; `ANC-7` T4, T7, T8; `ANC-8` T4, T8; `ANC-9` T9, T10; `ANC-10` T9.
- Sửa chữ SOP (Task 6, 7) cần Bắp Đại Ca duyệt chữ trước khi commit, theo luật đầu `sop/image_rules.md`.
- Task 3, 8 đổi workflow đang chạy: chỉ đẩy lên n8n ở Task 9 sau khi Bắp Đại Ca đồng ý (sao lưu, `push.mjs`), rồi `pull` về repo.
- Dữ liệu thử của chẩn đoán (`H0398\02_images\round_90`, `H0351\02_images\round_91`, `H0397\02_images\round_91`) dọn khi Bắp Đại Ca cho phép, ngoài plan.
