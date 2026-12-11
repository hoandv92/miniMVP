# Implementation Plan: Chọn ảnh để phân tích và đọc thông số trên ảnh (việc 3)
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (`INT-2`, `INT-4`, `INT-5`, `TXT-1`, `TXT-2`, `KM-1`, `TXT-4`, `IMG-3`, amend 2026-12-11)
- **Ý tưởng gốc:** `docs/ideas/2026-12-11-process-optimization.md` mục ảnh (A1–A6)
- **Branch:** `feat/image-select-facts`
- **Cần Bắp Đại Ca trước:** Task 1 (đo thời gian 10 ảnh) chạy Gemini thật bằng khóa trong `.env` (script đọc `.env` bên trong, MeoHuHong không đọc), tốn một lượt dùng khóa. Task 11 cần Bắp Đại Ca duyệt khởi động lại host_bridge, đẩy workflow lên n8n và chạy thử trên Telegram.
- **Lưu ý thiết kế (đã chốt khi amend):** `image_facts` là trường AI nhưng bấm Xác nhận thì mang `source: user`; tên ảnh nguồn nằm ở `image_fact_sources`, không tính vào số được phép; không thu nhỏ ảnh; `product_info.txt` thắng khi mâu thuẫn; SKU phân tích trước đây không có `image_facts` và chạy như cũ.
- **Không đổi cơ sở dữ liệu.** Thân Gemini relay giới hạn 25 MB (`MAX_GEMINI_BODY_BYTES`), đủ cho 14 MB thô (≈ 18,7 MB base64).

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Measure one Gemini call with 10 source photos
- **Criteria:** `INT-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/scripts/analysis-trial.ts` (mới), `docs/runbook/gemini.md` (ghi kết quả đo)
- **Config / constants:** script nhận mã SKU làm tham số; lấy tối đa 10 ảnh `.jpg/.jpeg/.webp` nặng nhất trong `00_source` của SKU, tổng ≤ 14 MB thô, gửi một lượt qua client Gemini có sẵn (khóa đọc bằng module cấu hình, không in khóa); in số ảnh, tổng byte, thời gian từng lần, token (`usageMetadata`), lỗi; không ghi file vào thư mục SKU. Ngưỡng dừng: lượt chạy quá 100 s thì dừng làm các task sau và báo Bắp Đại Ca.
- **Red / verification step:** chạy script trên H0422 hai lần; ghi thời gian, token, có đọc được chữ tiếng Trung không (đối chiếu bảng 8 ảnh `描述图` đã đọc tay: 560 g, 18650, dải tần, loa kèn tháo rời, danh sách kèm theo); `npm --prefix host_bridge run lint` và `typecheck` xanh.
- **Green implementation:** script thử nghiệm một lần (không phải code sản phẩm); kết quả ghi vào runbook `gemini.md`.
- **How to see:** mở `docs/runbook/gemini.md` → mục "Đo phân tích 10 ảnh" có thời gian và nhận xét độ đọc chữ.
- **Planned commit:** `chore(host_bridge): measure one analysis call with ten source photos`

### [x] Task 2: Filter and order the source photos (INT-4)
- **Criteria:** `INT-4`, `IMG-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/analysis.ts`, `host_bridge/src/routes/files.ts`, `host_bridge/test/files-analysis.test.ts` (hoặc file test hiện có của `readSkuImages`); `docs/contracts/host_bridge_api.md` (`/files/read-images`)
- **Config / constants:** `DEFAULT_MAX_SOURCE_IMAGES` 5 → 14 (Bắp Đại Ca chọn 14 sau Task 1: 10 ảnh mất 28–37 s, kho H0422 có 13 ảnh JPG); `DEFAULT_MAX_SOURCE_INLINE_BYTES` 4,5 MB → 14 MB (hằng có tên, trần route 20 MB giữ nguyên); `PNG` là tầng ưu tiên thấp nhất (sau file phụ); định dạng ưu tiên `.jpg/.jpeg/.webp`.
- **Red / verification step:** test: kho có 3 `.jpg` và 5 `.png` nặng → chọn 3 jpg trước, png chỉ bổ sung tới đủ 2 ảnh; kho chỉ có png → vẫn chọn được; 16 ảnh jpg → trả đúng 14; một ảnh làm tổng vượt 14 MB bị bỏ qua, ảnh nhỏ hơn sau nó vẫn được xét; bỏ trùng SHA-256, ảnh dưới 5 KB và file phụ như cũ; dưới 2 ảnh khác nhau → `SOURCE_IMAGES_INSUFFICIENT`; `max_count`/`max_total_bytes` truyền vào vẫn thắng mặc định.
- **Green implementation:** thêm tầng định dạng vào `sourcePriorityTier`, đổi hai hằng số mặc định, sửa chữ mô tả trong hợp đồng.
- **How to see:** không nhìn thấy được (test xanh, `python .hooks/kit.py check`).
- **Planned commit:** `feat(files): prefer jpg and webp source photos and read up to fourteen within 14 MB`

### [x] Task 3: Brief schema with image facts and the analysis image lists
- **Criteria:** `INT-2`, `INT-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/brief.ts`, `host_bridge/test/ai-brief-schema.test.ts` (hoặc file test hiện có), `host_bridge/test/logic-routes.test.ts`; `docs/contracts/ai_calls.md` mục 1
- **Config / constants:** trường mới `image_facts` (danh sách chữ, 0–20 câu, mỗi câu ≤ 120 ký tự), `image_fact_sources` (cùng độ dài với `image_facts`, mỗi phần tử một file có trong `00_source`), `analysis_images` (2–6 file khác nhau, có trong `00_source`, chứa mọi `reference_images`); mã lỗi `IMAGE_FACT_INVALID`, `IMAGE_FACT_FORBIDDEN`, `IMAGE_FACT_APPROXIMATE`, `ANALYSIS_IMAGES_INVALID`; chữ cấm trong `image_facts`: tiền và ký hiệu tiền (dùng `findMoney`), `%`, link, số điện thoại, `bảo hành`, `đổi trả`, `hoàn tiền`, `giao hàng`, `khuyến mãi`, `giảm giá`, `khoảng`, `tương đương`, `xấp xỉ`; trường `image_facts` không bắt buộc (thiếu = danh sách rỗng, để SKU cũ vẫn hợp lệ).
- **Red / verification step:** test: payload không có `image_facts` vẫn hợp lệ; câu "Nặng 560 g", "Pin 18650", "FM 87–108 MHz", "Kích thước 14,5 x 10,5 x 22 cm" hợp lệ; câu có giá, `%`, `0912345678`, `https://...`, "bảo hành 12 tháng", "khoảng 2 giờ" bị chặn đúng mã; `image_fact_sources` lệch độ dài hoặc trỏ file không có trong `00_source` bị chặn; `analysis_images` thiếu một ảnh tham chiếu bị chặn; tên ảnh nguồn không bị `moneyIssues` coi là tiền.
- **Green implementation:** mở rộng `validateBrief`; `validate-ai` nhận `analysis_images` như danh sách file nguồn.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): brief accepts image facts and the analysis image list`

### [x] Task 4: Merge, edit and confirm the image facts
- **Criteria:** `INT-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/brief.ts`, `host_bridge/src/routes/logic.ts` (`/logic/merge-brief`), `host_bridge/test/logic-brief.test.ts` (hoặc file hiện có), `host_bridge/test/logic-routes.test.ts`; `docs/contracts/host_bridge_api.md`, `docs/contracts/telegram.md`
- **Config / constants:** `image_facts` thêm vào trường sửa được (`list`, phân cách riêng bằng `;` hoặc xuống dòng, **không** dùng dấu phẩy); đầu vào mới `confirm_image_facts?: boolean`; `image_fact_sources` và `analysis_images` là trường chỉ AI.
- **Red / verification step:** test: không sửa, không xác nhận → `image_facts` mang `ai`; `confirm_image_facts: true` → `image_facts` mang `user`, nguồn ảnh vẫn giữ, trường khác vẫn `ai`; sửa `image_facts: nặng 560 g; pin 18650` → hai câu, `source: user`, bỏ `image_fact_sources`; "Kích thước 14,5 cm" không bị cắt tại dấu phẩy; câu sửa tay vẫn qua kiểm cấm của Task 3 (giá, `%`, link...); `product_info.txt` có `image_facts` thì thắng; trường lạ vẫn `EDIT_FIELD_UNKNOWN`.
- **Green implementation:** thêm trường vào `EDITABLE_FIELDS` với kiểu `facts`, cờ xác nhận, xóa `image_fact_sources` khi sửa tay.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): confirming or editing the brief makes image facts the operator's`

### [x] Task 5: Numbers of confirmed facts are allowed in posts, replies and Khmer
- **Criteria:** `TXT-1`, `TXT-2`, `KM-1`, `TXT-4`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/round-context.ts` (`ALLOWED_BRIEF_KEYS`), `host_bridge/src/logic/content-flow.ts` (`userBriefTexts`), `host_bridge/src/logic/ai-schemas/quick-replies.ts`, `host_bridge/src/routes/logic.ts` (`validate-ai`), `host_bridge/src/logic/khmer-flow.ts`, tests (`logic-content-flow.test.ts`, `ai-quick-replies-schema.test.ts`, `logic-khmer-flow.test.ts`, `logic-user-post.test.ts`, `logic-round-context.test.ts`); `docs/contracts/ai_calls.md`, `host_bridge_api.md`
- **Config / constants:** `image_facts` vào `ALLOWED_BRIEF_KEYS` (AI nhìn thấy chữ của chúng, bộ ảnh cũng nhận); số chỉ được tính khi `source: user`; `image_fact_sources` không vào danh sách số; `validate-ai` `quick_replies` nhận `allowed_numbers` (danh sách chữ); mã `DIGIT_IN_QUICK_REPLY` chỉ chặn chữ số không nằm trong `allowed_numbers`; chỗ trống `{PRICE}`, `{PROMO}` giữ nguyên.
- **Red / verification step:** test: bài có "560 g" và `image_facts` đã xác nhận có "nặng 560 g" → qua; cùng bài mà `image_facts` còn `ai` → `NUMBER_NOT_IN_PROMO`; số "5" nằm trong tên ảnh `描述图_05` không làm "5" hợp lệ; mẫu `/SKU` "pin 18650" qua khi có trong `allowed_numbers`, vẫn chặn "giao trong 3 ngày", `$`, `%`, phí giao hàng; KM-2 cho "560" trong bài và tin khi có trong `image_facts` đã xác nhận, chặn số ngoài; bài dán ở nút Sửa qua với số của `image_facts` và bị chặn với số lạ; "tương đương" vẫn không có đường nào cho phép.
- **Green implementation:** mở rộng danh sách khóa, truyền `allowed_numbers` qua `validate-ai` và luồng Khmer.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): numbers of confirmed image facts are allowed in posts and quick replies`

### [x] Task 6: Analysis and writing prompts
- **Criteria:** `INT-2`, `INT-5`, `TXT-1`, `TXT-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `sop/prompts/analyze_product.md`, `sop/prompts/write_drafts.md`, `sop/prompts/write_quick_replies.md` (hoặc tên prompt mẫu hiện có), `sop/writing_rules.md`
- **Config / constants:** prompt phân tích: chọn `analysis_images` (5–6 nếu có đủ), `reference_images` 2–3 trong số đó (thấy trọn sản phẩm, ít chữ, không `.png` khi có ảnh khác), `image_facts` + `image_fact_sources` (chỉ thông số kỹ thuật đọc được, giữ đúng con số, bỏ giá, khuyến mãi, bảo hành, thời gian, phần trăm, tên shop, thương hiệu, số model, số điện thoại; dịch chữ Trung sang Việt; không thêm "khoảng", "tương đương"; `product_info.txt` thắng); prompt viết bài và mẫu: dùng `image_facts` làm chữ, chỉ nêu số có trong danh sách, 1–3 thông số trong tin giới thiệu.
- **Red / verification step:** đọc lại: mỗi luật của `INT-5` có một dòng trong prompt; không còn câu cũ "Pick 2–3 ... plain background"; luật "không chữ số" của mẫu đổi thành "chỉ chữ số có trong image_facts"; `python .hooks/kit.py check` xanh.
- **Green implementation:** viết lại các khối prompt và mục SOP liên quan.
- **How to see:** mở `sop/prompts/analyze_product.md` → thấy mục `image_facts` và luật chọn ảnh.
- **Planned commit:** `chore(sop): analysis reads facts from photos and writing uses them`

### [x] Task 7: Intake workflow sends up to fourteen photos and asks for the facts
- **Criteria:** `INT-2`, `INT-4`, `INT-5`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** node `Read source images` giữ `pick_source: true` (mặc định mới 14 ảnh, 14 MB); thời gian chờ node Gemini nâng theo kết quả Task 1; schema phản hồi Gemini (`responseSchema`) thêm `analysis_images`, `image_facts`, `image_fact_sources`; mỗi `inline_data` ảnh đứng sau dòng `Image file: <tên>` như cũ.
- **Red / verification step:** test workflow: `responseSchema` có ba trường mới và `reference_images` vẫn bắt buộc; prompt điền `source_file_names` đủ ≤ 14 tên; kết quả Gemini thiếu `image_facts` vẫn đi tiếp (SKU thiếu chữ trên ảnh); `validate-workflows.mjs` và `node --test "n8n/scripts/test/*.test.mjs"` xanh.
- **Green implementation:** sửa node dựng yêu cầu, schema, node phân tích kết quả; thời gian chờ theo Task 1.
- **How to see:** không nhìn thấy được (sau Task 11 thấy trong bảng Xác nhận).
- **Planned commit:** `feat(n8n): intake sends up to fourteen photos and keeps the image facts`

### [x] Task 8: Confirmation table shows the facts and Xác nhận keeps them
- **Criteria:** `INT-5`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/telegram.md`
- **Config / constants:** nút `Xác nhận` gọi `/logic/merge-brief` với `confirm_image_facts: true`; bảng đề xuất (`Format proposal`) thêm dòng `image_facts: câu 1; câu 2` và, mỗi câu kèm tên ảnh nguồn ở dạng `(ảnh: <tên>)` chỉ để đọc, không thuộc nội dung sửa; hướng dẫn sửa nêu "phân cách bằng dấu ;"; đường `/retry` có sẵn `brief.json` giữ nguyên `image_facts` đã có.
- **Red / verification step:** test workflow: bảng có dòng `image_facts` khi có và không có dòng khi rỗng; nút Xác nhận đi qua merge với cờ xác nhận; sửa bằng `image_facts: a; b` đi qua `Parse edits` và `Re-merge brief`; `Finalize brief data` ghi `image_facts` với `source: user` sau Xác nhận; nhánh brief đã tồn tại không xoá `image_facts`; hai lệnh kiểm workflow xanh.
- **Green implementation:** sửa node định dạng bảng, node gọi merge, node ghi brief.
- **How to see:** Telegram: `/intake SKU` (SKU mới) → bảng đề xuất có dòng `image_facts` kèm tên ảnh.
- **Planned commit:** `feat(n8n): the confirmation table lists image facts and confirming keeps them`

### [x] Task 9: Writing uses the chosen reference photos and the facts
- **Criteria:** `TXT-1`, `TXT-2`, `TXT-4`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/content_writing.json`, `n8n/scripts/test/workflows.test.mjs`, `host_bridge/src/logic/content-flow.ts` (nếu cần giá trị mặc định), `docs/contracts/ai_calls.md`, `docs/contracts/data_tables.md` (`write_max_images`)
- **Config / constants:** node `Read product photos` đổi từ `pick_source` sang `paths` = `brief.reference_images` (tối đa `write_max_images`, mặc định 3); brief gửi cho AI viết có `image_facts`; `allowed_numbers` của prompt viết bài, của `Build user post check` và của bước `quick_replies` lấy từ cùng hàm `userBriefTexts` (qua route logic, không tính lại trong Code node); SKU cũ không có `reference_images` hợp lệ thì quay về `pick_source` như hiện nay.
- **Red / verification step:** test workflow: node đọc ảnh gửi `paths` của `reference_images`; SKU thiếu `reference_images` dùng `pick_source`; bốn lời gọi Gemini viết nháp vẫn kèm `inline_data`; brief trong prompt có `image_facts`; `allowed_numbers` của bài dán và của bài AI giống nhau; hai lệnh kiểm workflow xanh.
- **Green implementation:** sửa node đọc ảnh, node dựng brief, node dựng kiểm bài dán; thêm số vào lời gọi `validate-ai` của mẫu `/SKU`.
- **How to see:** sau Task 11: log host_bridge có `/files/read-images` với `paths` của SKU ngay trước lời gọi viết nháp.
- **Planned commit:** `feat(n8n): writing sends the chosen reference photos and the confirmed facts`

### [x] Task 10: Khmer translation and quick replies accept the confirmed numbers
- **Criteria:** `KM-1`, `TXT-2`
- **Tier:** light
- **Check:** Verify
- **Files:** `n8n/workflows/khmer_translation.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** `user_numbers` gửi tới `/logic/khmer-flow` lấy từ `userBriefTexts` của brief đã có `image_facts` (không đổi route nếu Task 5 đã xử lý ở logic).
- **Red / verification step:** test workflow: brief có `image_facts` mang `user` → số của nó nằm trong `allowed_numbers` của phép kiểm; brief có `image_facts` mang `ai` thì không; hai lệnh kiểm workflow xanh.
- **Green implementation:** chỉnh node dựng đầu vào kiểm Khmer nếu còn tính số riêng; nếu logic Task 5 đã đủ thì chỉ thêm test.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `test(n8n): khmer check accepts the numbers of confirmed image facts`

### [x] Task 11: Real gate on Telegram
- **Criteria:** `INT-2`, `INT-4`, `INT-5`, `TXT-1`, `TXT-2`, `KM-1`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/runbook/tasks.md` (mục "Cổng chọn ảnh và image_facts"), `docs/runbook/gemini.md`
- **Config / constants:** SKU thử có ảnh nhiều chữ (H0422 qua `/retry`, hoặc SKU mới); MeoHuHong đẩy workflow lên n8n (`push.mjs`) và khởi động lại host_bridge sau khi Bắp Đại Ca duyệt; kiểm khi flow ở trạng thái `idle`.
- **Red / verification step:** (1) bảng Xác nhận hiện `image_facts` có 560 g, pin 18650, dải tần, loa kèn tháo rời, danh sách kèm theo và tên ảnh nguồn; (2) không có `HiFi`, giá, tên shop, số model; (3) bấm Xác nhận → `brief.json` có `image_facts` mang `user`, `reference_images` là JPG và không phải ảnh nhiều chữ; (4) `/write SKU` ra 3 bài có số kỹ thuật thật, không bị `NUMBER_NOT_IN_PROMO`; (5) `/SKU` mẫu nêu 1–3 thông số và qua kiểm; (6) bài dán ở nút Sửa có số lạ bị chặn, số trong `image_facts` được nhận; (7) bản Khmer qua KM-2; ghi thời gian bước phân tích.
- **Green implementation:** Bắp Đại Ca chạy từng bước trên Telegram; MeoHuHong đối chiếu file và log, ghi kết quả vào runbook.
- **How to see:** Telegram: `/intake` hoặc `/retry` SKU thử → bảng có `image_facts` → Xác nhận → `/write SKU` → bài có số kỹ thuật.
- **Planned commit:** `docs(runbook): record the image selection and image facts check`

### [x] Task 12: Figures of an image fact (pure function)
- **Criteria:** `INT-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/image-figures.ts` (mới), `host_bridge/test/logic-image-figures.test.ts` (mới)
- **Config / constants:** `FIGURE_UNITS` (mm, cm, m, km, g, kg, mg, l, ml, w, kw, v, mah, ah, hz, khz, mhz, ghz, gb, mb, tb, giờ, h, phút, giây); cụm số: số có dấu thập phân (`.` hoặc `,`), khoảng (`~`, `–`, `-`), bộ kích thước (`*`, `x`, `×`) nối bằng ký hiệu đó, kèm đơn vị đứng ngay sau (có hay không dấu cách); chuẩn hóa NFKC và chữ số Khmer như `normaliseDigits`; `figuresOf(fact)` trả danh sách cụm đã chuẩn hóa; `stripFigures(text, figures)` xóa mọi chỗ khớp nguyên cụm (không phân biệt hoa thường) khỏi văn bản.
- **Red / verification step:** test: "Dung tích 1L" → `1 l`; "Bluetooth 5.4" → `5.4`; "Pin 18650" → `18650`; "FM 87~108 MHz" → `87~108 mhz`; "Kích thước 14,5 x 10,5 x 22 cm" → một cụm `14.5x10.5x22 cm`; "160*125*150mm" → một cụm; `stripFigures("Dung tích 1 l, nhấn nhẹ 1 nút", ["1 l"])` để lại "1" của "1 nút"; "cao 22cm" không khớp cụm bộ kích thước; `14.5`/`14,5` khớp nhau; `１Ｌ` toàn độ rộng khớp `1L`; không đơn vị thì khớp đúng số, không khớp số lớn hơn chứa nó (`5.4` không khớp trong `15.45`).
- **Green implementation:** hàm thuần, không đọc cấu hình ngoài.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): figures of an image fact keep decimals ranges sizes and units`

### [x] Task 13: Posts, quick replies and Khmer accept only whole figures
- **Criteria:** `INT-5`, `TXT-1`, `TXT-2`, `TXT-4`, `KM-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/content-flow.ts`, `host_bridge/src/logic/post-check.ts`, `host_bridge/src/logic/user-post.ts`, `host_bridge/src/logic/ai-schemas/quick-replies.ts`, `host_bridge/src/logic/khmer-check.ts`, `host_bridge/src/logic/khmer-flow.ts`, `host_bridge/src/routes/logic.ts`, tests tương ứng; `docs/contracts/host_bridge_api.md`, `docs/contracts/ai_calls.md`
- **Config / constants:** `allowed_figures` (mảng chữ) bên cạnh `allowed_numbers`; `buildDraftsContext` và `check-khmer-input` trả `allowed_figures` từ `image_facts` mang `source: user`; `allowed_numbers` không còn chứa chữ số của `image_facts`; các hàm kiểm nhận `allowed_figures`, xóa cụm khớp bằng `stripFigures` rồi kiểm số như cũ; tăng chung trần mảng `allowed_numbers`/`allowed_figures` cho mọi route về một hằng số (nâng từ 50 lên 100) theo review.
- **Red / verification step:** test: "Nhấn nhẹ 1 nút" bị `NUMBER_NOT_IN_PROMO` khi chỉ có "1L"; "dung tích 1L" qua; "cao 22cm" bị chặn khi fact là bộ kích thước đầy đủ, "kích thước 14,5 x 10,5 x 22 cm" qua; "bảo hành 5 ngày" bị chặn khi fact là "Bluetooth 5.4", "Bluetooth 5.4" qua; mẫu `/SKU` intro, bài dán nút Sửa, KM-2 và bài AI cùng kết quả; số của `promo` và trường gõ tay vẫn theo từng chữ số; tin giá vẫn không có chữ số; tên ảnh nguồn không vào danh sách; `image_facts` chưa xác nhận không cho gì.
- **Green implementation:** dùng `stripFigures` trong `checkPost`, `checkUserPost`, `validateQuickReplies` và `checkKhmer`.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): image fact numbers are allowed only as whole figures with their unit`

### [x] Task 14: Workflows and prompts pass and keep the figures
- **Criteria:** `INT-5`, `TXT-1`, `TXT-2`, `KM-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/content_writing.json`, `n8n/workflows/khmer_translation.json`, `n8n/scripts/test/workflows.test.mjs`, `sop/prompts/write_drafts.md`, `sop/prompts/write_quick_reply.md`, `sop/prompts/translate_khmer.md`, `sop/writing_rules.md`
- **Config / constants:** `allowed_figures` lấy từ `Drafts context` cho `Build user post check` và `validate-ai` của mẫu `/SKU`; prompt viết bài và mẫu câu: chép nguyên cụm số kèm đơn vị (không cắt "22" ra khỏi bộ kích thước, không viết "1 nút" khi chỉ có "1L" là cụm); prompt dịch Khmer: giữ nguyên cụm số và đơn vị bằng chữ Latin (`1L`, `5.4`, `160*125*150mm`).
- **Red / verification step:** test workflow: thân `check-user-post` và `validate-ai quick_replies` mang `allowed_figures`; prompt có mục "Cụm số được phép"; `validate-workflows.mjs` và `node --test "n8n/scripts/test/*.test.mjs"` xanh.
- **Green implementation:** sửa node dựng thân, prompt và SOP.
- **How to see:** không nhìn thấy được (sau Task 15 thấy qua Telegram).
- **Planned commit:** `feat(n8n): pass the allowed figures to the checks and keep them in the prompts`

### [x] Task 15: Real check of the figures rule
- **Criteria:** `INT-5`, `TXT-1`, `TXT-2`, `KM-1`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/runbook/tasks.md`
- **Config / constants:** Bắp Đại Ca duyệt đẩy 2 workflow, khởi động lại host_bridge lúc `idle`; SKU thử H0421 (đã có `image_facts` xác nhận).
- **Red / verification step:** `/write H0421`: bài có "1L", "TYPE-C", "160*125*150mm" nguyên cụm và không bị chặn; bài dán có "nhấn nhẹ 1 nút" bị chặn số "1"; bài dán "cao 22cm" bị chặn; bài dán "Ca dung tích 1L" được nhận; mẫu `/H0421` và bản Khmer qua KM-2 giữ nguyên "1L".
- **Green implementation:** Bắp Đại Ca chạy từng bước, MeoHuHong đối chiếu file và ghi runbook.
- **How to see:** Telegram: `/write H0421` rồi Sửa, dán các bài trên.
- **Planned commit:** `docs(runbook): record the whole figures check`

### [x] Task 16: A bare number of an image fact goes with the word beside it (pure function)
- **Criteria:** `INT-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/image-figures.ts`, `host_bridge/test/logic-image-figures.test.ts`, `host_bridge/test/logic-content-flow.test.ts`, `host_bridge/test/logic-user-post.test.ts`, `host_bridge/test/ai-quick-replies-schema.test.ts`, `host_bridge/test/logic-khmer-flow.test.ts`; `docs/contracts/host_bridge_api.md`, `docs/contracts/ai_calls.md`
- **Config / constants:** số trần là số (kể cả thập phân, khoảng, bộ kích thước) không có đơn vị trong `FIGURE_UNITS` và không dính chữ; cụm chuẩn hóa là `<số> <chữ ngay sau>` nếu sau số có khoảng trắng rồi một chữ (không qua dấu câu), nếu không thì `<chữ ngay trước> <số>`; chữ viết thường; số trần không có chữ nào cạnh (cả câu chỉ có số) giữ dạng số trần.
- **Red / verification step:** test: "Bộ gồm 3 món" → `3 món`; "Bluetooth 5.4" → `bluetooth 5.4`; "Pin lithium 18650" → `lithium 18650`; "Có 2 chế độ khuấy" → `2 chế`; số có đơn vị ("1L") và token dính chữ ("IPX7") không đổi; `stripFigures("Giao hàng trong 3 ngày", ["3 món"])` để lại "3"; `stripFigures("Bộ gồm 3 món", ["3 món"])` xóa hết số; "Kết nối 5.4 ổn định" không khớp `bluetooth 5.4`; bài dán "Giao hàng trong 3 ngày, bảo hành 3 tháng" bị chặn khi fact là "Bộ gồm 3 món"; các test cũ về `5.4`, `18650`, `87~108` được cập nhật sang dạng có chữ cạnh.
- **Green implementation:** mở rộng bộ tách trong `figuresOf` và so khớp trong `stripFigures` theo chữ cạnh.
- **How to see:** không nhìn thấy được (test xanh).
- **Planned commit:** `feat(logic): a bare number of an image fact is allowed only beside its own word`

### [ ] Task 17: Prompts say a bare number keeps its word
- **Criteria:** `INT-5`, `TXT-1`, `TXT-2`, `KM-1`
- **Tier:** light
- **Check:** Verify
- **Files:** `sop/prompts/write_drafts.md`, `sop/prompts/write_quick_reply.md`, `sop/prompts/translate_khmer.md`, `sop/writing_rules.md`, `docs/runbook/tasks.md`
- **Config / constants:** thêm một dòng: số không đơn vị (như "3 món", "Bluetooth 5.4") chép kèm đúng chữ đứng cạnh nó trong mục "Số được phép"; không dùng số đó với chữ khác ("3 ngày"). Runbook ghi rõ: H0421 không có số trần nào nên luật này kiểm bằng test đơn vị, chưa có cổng thật.
- **Red / verification step:** đọc lại: mỗi prompt có dòng mới; `python .hooks/kit.py check` xanh.
- **Green implementation:** thêm dòng vào prompt, SOP và ghi chú runbook.
- **How to see:** mở `sop/writing_rules.md` → thấy dòng "số trần kèm chữ".
- **Planned commit:** `chore(sop): a bare number keeps the word it stands with`

## Phủ tiêu chí
- `INT-2`: Task 1, 3, 6, 7, 11 · `INT-4`: Task 2, 7, 11 · `INT-5`: Task 3, 4, 5, 6, 7, 8, 11, 12–17
- `TXT-1`: Task 5, 6, 9, 11 · `TXT-2`: Task 5, 6, 9, 10, 11 · `KM-1`: Task 5, 10, 11 · `TXT-4`: Task 5, 9 · `IMG-3`: Task 2 (ảnh mẫu là `reference_images`, đã đi qua `INT-2`)
