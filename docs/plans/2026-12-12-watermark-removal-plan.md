# Implementation Plan: Xoá dấu sao Flow trên ảnh sinh ra
- **Spec:** `docs/specs/2026-12-11-watermark-removal.md` (`WMK-1..12`)
- **Branch:** `feat/watermark-removal`
- **Baseline:** `python .hooks/kit.py check` ĐẠT (quick, 2026-12-12) trên `feat/watermark-removal` tách từ `main` `d14e139`.

## Kết quả dò mã lúc plan
- **Ảnh Flow ghi ở đâu:** collector Agent (`host_bridge/src/flow/agent/collector.ts:434`) và collector cũ (`flow/images/collector.ts:431`) ghi thẳng `round_N\image_<shot>.png` bằng `writeFileAtomic`. Sửa trong collector sẽ trộn việc xử lý ảnh vào luồng Playwright, nên plan **không** gắn ở đó.
- **Điểm gắn đề xuất (chốt câu hỏi mở của spec):** n8n `image_round`, ngay sau khi job Flow xong (sau vòng chờ `Wait 20s` / kiểm trạng thái) và **trước** `Match round files`. Mọi bước sau đều đọc file trong `round_N\`: chấm điểm, album duyệt, `/files/approve-round` → `approved\`, mẫu Pancake. Nên một chỗ gắn đủ cho `WMK-6`.
- **Giữ gốc (chốt câu hỏi mở):** `round_N\original\<tên file>` (chỉ ảnh đã sửa), giữ vĩnh viễn như thư mục vòng. `/files/approve-round` chép `image_*` của vòng, phải không chép `original\` (Task 7 kiểm).
- **PNG:** `host_bridge` chỉ đọc kích thước PNG ở đầu file (`readImageSize`), chưa giải nén điểm ảnh. Node có sẵn `zlib` (inflate/deflate) nên tự đọc/ghi PNG 8-bit là làm được; phụ thuộc là quyết định của ADR (Task 1).
- **Mặt nạ:** ảnh nền đen/trắng ở `D:\camflow\inbox\_watermark_ref\` (2048: `8f263239`/`9822face`; 1024: `a861cc0b`/`86d650c2`). Script đo cũ chỉ nằm ở scratchpad đã mất; đo lại trong Task 3.
- **Công tắc:** `settings` (bảng n8n) thêm khoá `watermark_removal` (`on` / `off`), n8n đọc và gửi `enabled` trong thân lệnh.

## Tasks

### [x] Task 1: ADR ngôn ngữ và thư viện PNG (cổng của cả plan)
- **Criteria:** `WMK-11`
- **Tier:** standard
- **Check:** Verify (Bắp Đại Ca duyệt ADR)
- **Files:** `docs/decisions/0016-watermark-removal-language.md`, `STATE.md` (dòng Locked Decisions)
- **Config / constants:** —
- **Red / verification step:** ADR nêu ít nhất 3 phương án có ưu/nhược: (A) TypeScript trong host_bridge, tự đọc/ghi PNG bằng `zlib` có sẵn, không thêm phụ thuộc; (B) TypeScript + `pngjs` (JS thuần, một phụ thuộc); (C) `sharp` (gói native, nặng) hoặc Python riêng. Đo nhanh trên 1 ảnh 2048 thật: thời gian giải nén + nén lại của phương án đề xuất.
- **Green implementation:** MeoHuHong đề xuất (A): Bắp Đại Ca đã muốn không thêm thư viện ảnh; ảnh Flow là PNG 8-bit RGB/RGBA không xen kẽ, PNG khác loại trả `unsupported_format` (giữ gốc, gắn cờ). **Dừng chờ Bắp Đại Ca chọn.** Chọn (B) thì Task 2 thay bằng bọc `pngjs`; chọn (C) thì viết lại plan.
- **How to see:** mở `docs/decisions/0016-watermark-removal-language.md`.
- **Planned commit:** `docs(decision): watermark removal in host_bridge with a zlib PNG codec`

### [x] Task 2: Đọc và ghi PNG 8-bit
- **Criteria:** `WMK-1` (điều kiện), `WMK-5` (`unsupported_format`)
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/files/png.ts`, `host_bridge/test/files-png.test.ts`
- **Config / constants:** `PNG_SIGNATURE`, `PngColorType` (`RGB` 2, `RGBA` 6), `PngError` có `code`.
- **Red / verification step:** test: ghi rồi đọc lại ảnh RGB và RGBA tổng hợp → điểm ảnh y hệt; đọc PNG có đủ 5 bộ lọc dòng (None, Sub, Up, Average, Paeth; dựng bằng tay trong test); từ chối có mã lỗi: bảng màu, 16-bit, xen kẽ (interlace), CRC sai, thiếu `IEND`; nhiều khối `IDAT` nối nhau.
- **Green implementation:** `decodePng(bytes) → {width, height, channels, data}`, `encodePng(image) → bytes` (bộ lọc chọn theo dòng hoặc cố định, nén `zlib` mức mặc định). Giữ nguyên kênh trong suốt. Không giữ các khối phụ (`tEXt`, `iTXt`, `eXIf`, khối C2PA…); ghi rõ trong hợp đồng ở Task 7 (xem Ghi chú).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(files): read and write 8-bit PNG with zlib`

### [x] Task 3: Đo mặt nạ dấu sao và đưa vào repo
- **Criteria:** `WMK-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/scripts/measure-watermark-mask.ts`, `host_bridge/src/logic/watermark-masks/sparkle-2048.json`, `sparkle-1024.json`, `host_bridge/test/fixtures/watermark/` (ô góc cắt từ ảnh nền đen/trắng, không phải ảnh sản phẩm), `host_bridge/test/logic-watermark-mask.test.ts`
- **Config / constants:** `WATERMARK_PATCH` cho từng kích thước (`2048`: ô 172 tại 1620,1620; `1024`: ô 97 tại 805,805), nguồn đo và ngày ghi trong file mặt nạ.
- **Red / verification step:** test `WMK-3`: áp phép tính ngược với mặt nạ lên ô cắt của ảnh nền đen và nền trắng → ra đen thuần (0) và trắng thuần (255) trong sai số 2 mức xám, ở cả 2048 và 1024.
- **Green implementation:** script đọc cặp ảnh đen/trắng (`a = 1 − (W − B)/255`, `c = B`, mỗi kênh), ghi `a` và `c` của ô ra JSON (làm tròn 4 chữ số). Chạy script, commit mặt nạ và ô cắt nền phẳng.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): sparkle watermark masks measured from Flow's flat backgrounds`

### [x] Task 4: Phép tính ngược trên điểm ảnh
- **Criteria:** `WMK-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/watermark.ts`, `host_bridge/test/logic-watermark-blend.test.ts`
- **Config / constants:** `WatermarkKind` (`sparkle`, `ai_pill`, `none`), `MAX_RESTORE_ERROR = 2`.
- **Red / verification step:** ảnh tổng hợp có nhiễu và dải chuyển sắc, phủ mặt nạ 2048 rồi xoá → sai số lớn nhất trong ô ≤ 2; mọi byte ngoài ô bằng ảnh gốc; kênh trong suốt không đổi. Lặp lại với 1024. Giá trị ngoài 0–255 bị kẹp, không tràn.
- **Green implementation:** `removeWatermark(image, mask) → image mới` (hàm thuần, chỉ đụng RGB trong ô).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): remove the sparkle by reverse alpha blending`

### [x] Task 5: Bộ phát hiện và luật quyết định
- **Criteria:** `WMK-4` (phần test), `WMK-5`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/watermark-detect.ts`, `host_bridge/test/logic-watermark-detect.test.ts`
- **Config / constants:** `WatermarkOutcome` (`removed`, `clean`, `uncertain`, `ai_pill_detected`, `unsupported_size`, `unsupported_format`); `SPARKLE_CONFIDENCE_MIN` (tạm, chốt ở Task 6), `AI_PILL_PATCH` (ô 118×113 ở góc, theo ghi nhớ).
- **Red / verification step:** test bảng: ảnh tổng hợp + dấu sao → `removed`; cùng ảnh không dấu → `clean` (không đổi byte); nền trắng phẳng có dấu sao và không dấu (ca khó của spec mục 5); ảnh đã xoá chạy lại → `clean`; ảnh có viên "AI" tổng hợp → `ai_pill_detected`; kích thước 1536 / không vuông → `unsupported_size`; điểm khớp lưng chừng → `uncertain` (giữ gốc).
- **Green implementation:** so khớp mô hình, không chỉ đo độ gãy viền: ước lượng nền trong ô từ vành ngoài ô (nội suy), so `ảnh` với `nền ước lượng` dưới hai giả thuyết (có dấu: `(1−a)·nền + a·C`; không dấu: `nền`), chấm bằng sai số theo trọng số `a`; thêm so sánh độ liền mạch sau khi xoá. Trả `{kind, outcome, confidence}`. Chỉ `removed` khi `confidence ≥ SPARKLE_CONFIDENCE_MIN`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): detect the Flow watermark and decide remove, keep or flag`

### [x] Task 6: Tập ảnh có nhãn và chốt ngưỡng
- **Criteria:** `WMK-8`, `WMK-4`
- **Tier:** deep
- **Check:** Verify (Bắp Đại Ca gắn nhãn tay)
- **Files:** `host_bridge/scripts/watermark-eval.ts`, `docs/runbook/watermark.md` (cách gắn nhãn, báo cáo đo), `host_bridge/src/logic/watermark-detect.ts` (chỉ hằng ngưỡng)
- **Config / constants:** file nhãn `D:\camflow\flow\watermark_labels.csv` (ngoài repo): `path,label` với `label` ∈ `sparkle`, `ai_pill`, `clean`.
- **Red / verification step:** MeoHuHong chọn sẵn ≥ 40 ảnh Flow trong `D:\camflow\sku` (đủ 1024, 2048, nền sáng phẳng, nền tối, chi tiết, có viên "AI" nếu còn), dựng một trang ảnh cắt góc dưới phải phóng to để Bắp Đại Ca gắn nhãn nhanh; script chạy bộ phát hiện trên tập nhãn → bảng đúng / bỏ sót / nhầm theo nhóm.
- **Green implementation:** chọn `SPARKLE_CONFIDENCE_MIN` nhỏ nhất cho **nhầm = 0** trên tập nhãn (ảnh "sạch" không bao giờ ra `removed`); ghi báo cáo vào runbook. **Dừng báo Bắp Đại Ca tỉ lệ bỏ sót** để quyết có chấp nhận không (spec `WMK-8`). Nếu bỏ sót quá cao thì quay lại Task 5 trước khi nối vào quy trình.
- **How to see:** trang gắn nhãn (file HTML trong scratchpad hoặc artifact riêng, không đưa ảnh sản phẩm vào repo); bảng kết quả trong `docs/runbook/watermark.md`.
- **Planned commit:** `chore(logic): watermark confidence threshold measured on a labelled set`

### [x] Task 7: Route xử lý ảnh của vòng, giữ gốc, ghi log
- **Criteria:** `WMK-5`, `WMK-9`, `WMK-10`, `WMK-12` (phía host_bridge)
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/watermark.ts`, `host_bridge/src/routes/files.ts`, `host_bridge/test/files-watermark.test.ts`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** `ORIGINAL_DIR_NAME = "original"`, route `POST /files/clean-watermarks`.
- **Red / verification step:** test trên thư mục tạm: `{sku, set?, round, files, enabled, sku_pattern?}` → `{images: [{file, width, height, kind, outcome, ms}]}`; ảnh `removed` có `original\<file>` cùng SHA-256 với file trước khi sửa, file mới ghi nguyên tử; ảnh `clean` / `uncertain` / `ai_pill_detected` / `unsupported_*` không đổi byte và không tạo `original\`; `enabled: false` → không sửa gì nhưng vẫn trả `kind`; chạy lần hai không ghi đè `original\` đã có; đường ngoài SKU → 400; `/files/approve-round` không chép `original\`. Mỗi ảnh một dòng log `{file, width, height, kind, outcome, ms}`, không có nội dung ảnh.
- **Green implementation:** đọc → `decodePng` → phát hiện / quyết định → nếu `removed`: chép gốc vào `original\` (nếu chưa có) rồi ghi ảnh mới. Lỗi đọc PNG → `unsupported_format`, giữ gốc.
- **How to see:** không nhìn thấy được (Task 9 mới chạy thật).
- **Planned commit:** `feat(files): clean the Flow watermark on a round's images and keep the originals`

### [x] Task 8: Dòng cờ trong tin duyệt
- **Criteria:** `WMK-7`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/image-rounds.ts`, `host_bridge/src/routes/logic.ts`, `host_bridge/test/logic-image-rounds.test.ts`, `docs/contracts/telegram.md`
- **Config / constants:** câu tiếng Việt theo `outcome`: `uncertain` → "chưa xoá được dấu", `ai_pill_detected` → "có viên AI", `unsupported_size` / `unsupported_format` → "kích thước chưa hỗ trợ" / "định dạng chưa hỗ trợ".
- **Red / verification step:** `/logic/round-note` nhận thêm `watermarks: [{index, outcome}]` → một dòng "⚠️ Ảnh 2, 5 còn dấu Flow: 2 chưa xoá được dấu; 5 có viên AI." Không có cờ → không có dòng; thiếu trường → như cũ (tương thích ngược).
- **Green implementation:** gom theo `outcome`, giữ số ảnh toàn cục.
- **How to see:** không nhìn thấy được tới Task 9.
- **Planned commit:** `feat(logic): review note flags images whose Flow watermark was not removed`

### [x] Task 9: Nối vào `image_round` và công tắc trong `settings`
- **Criteria:** `WMK-6`, `WMK-12`
- **Tier:** deep
- **Check:** TDD (test workflow) + Verify (đẩy n8n)
- **Files:** `n8n/workflows/image_round.json`, `n8n/workflows/image_generation.json` (nếu dòng cờ đi qua `Round note` ở đây), `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/data_tables.md` (khoá `watermark_removal`)
- **Config / constants:** `settings.watermark_removal` = `on` mặc định sau Task 10 đạt; trước đó `off`.
- **Red / verification step:** test workflow: `Clean watermarks` (HTTP `/files/clean-watermarks`, có cờ thử lại vì chạy lại an toàn) nằm sau Flow xong và trước `Match round files`; lỗi gọi → dừng có thẻ `[sku] [task]`; kết quả `watermarks` tới `Round note`; `enabled` đọc từ `settings`. `validate-workflows` đạt.
- **Green implementation:** thêm node, đưa danh sách cờ vào thân `/logic/round-note`. Đẩy n8n và khởi động lại host_bridge **khi hàng đợi Flow rỗng** (bài học NOUP: đổi route thì phải khởi động lại).
- **How to see:** n8n → workflow `image_round` có node `Clean watermarks` ngay sau bước chờ Flow.
- **Planned commit:** `feat(n8n): clean Flow watermarks right after a round's images arrive`

### [x] Task 10: Chạy thật và so sánh trước / sau
- **Criteria:** `WMK-2`, `WMK-6`, `WMK-9` (runbook quay lại), `WMK-10` (thời gian)
- **Tier:** standard
- **Check:** Verify (Bắp Đại Ca xem bằng mắt)
- **Files:** `docs/runbook/watermark.md`, `host_bridge/scripts/watermark-compare.ts` (ghép ô góc trước/sau thành một PNG để xem)
- **Config / constants:** —
- **Red / verification step:** (1) ≥ 6 ảnh 2048 và ≥ 6 ảnh 1024 thật, có nền sáng phẳng, nền tối, nhiều chi tiết: ghép trước/sau ô góc ở kích thước thật, Bắp Đại Ca xác nhận không còn dấu hay viền. (2) Bật `watermark_removal = on`, chạy một SKU thật đủ tới duyệt: album không có dấu, `approved\` là ảnh đã xoá, `original\` có gốc. (3) Đo thời gian trung bình mỗi ảnh 2048 từ log; > 2 giây thì báo.
- **Green implementation:** ghi runbook: cách quay lại (chép `original\` đè lên ảnh), cách đo lại mặt nạ khi Flow đổi dấu, cách tắt bằng công tắc.
- **How to see:** Telegram tin duyệt của SKU thử: ảnh không có dấu sao ở góc dưới phải; thư mục `round_N\original\` có ảnh gốc còn dấu.
- **Planned commit:** `docs(runbook): watermark removal run for real, rollback and remeasure`

## Phủ tiêu chí
| Tiêu chí | Task |
| --- | --- |
| `WMK-1` | 2, 4 |
| `WMK-2` | 10 |
| `WMK-3` | 3 |
| `WMK-4` | 5, 6 |
| `WMK-5` | 2, 5, 7 |
| `WMK-6` | 9, 10 |
| `WMK-7` | 8 |
| `WMK-8` | 6 |
| `WMK-9` | 7, 10 |
| `WMK-10` | 7, 10 |
| `WMK-11` | 1 |
| `WMK-12` | 7, 9 |

## Ghi chú
- Thứ tự phụ thuộc: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10. Task 1 và Task 6 dừng chờ Bắp Đại Ca.
- Viên "AI": chỉ phát hiện và gắn cờ (spec). Ô viên "AI" theo ghi nhớ (118×113 ở góc), mẫu tổng hợp trong test; ngưỡng phát hiện đo ở Task 6 nếu tập nhãn có ảnh viên "AI", không có thì ghi "chưa đo".
- Ghi lại PNG làm mất khối phụ của file gốc (có thể gồm thông tin C2PA). Spec không yêu cầu giữ; ghi vào hợp đồng ở Task 7. SynthID nằm trong điểm ảnh, không bị ảnh hưởng có chủ đích.
- Không làm lại SKU cũ (spec).
- *Amend 2026-12-12 (sau `/bap-review`):* spec ghi việc ảnh đã sửa mất C2PA (`WMK-9` đổi chữ, không thêm task vì mã đã làm đúng); lỗi `original` cũ khi `/retry` sửa ở `ee7df37`; hai việc ngoài plan ban đầu đã được ghi: dải độ mạnh (`fc62508`, `f97b440`) và công cụ đo (`watermark-eval.ts`, `watermark-compare.ts`).
