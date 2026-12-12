# Runbook: xoá dấu Flow trên ảnh sinh ra (`WMK`)

Spec: `docs/specs/2026-12-11-watermark-removal.md`. Plan: `docs/plans/2026-12-12-watermark-removal-plan.md`. ADR: `docs/decisions/0016-watermark-removal-language.md`.

## Đo bộ phát hiện trên ảnh gắn nhãn tay (WMK-8, Task 6, 2026-12-12)

### Cách gắn nhãn
- MeoHuHong chọn ảnh Flow thật trong `D:\camflow\sku` (ngoài repo), dựng một trang HTML có ô cắt góc dưới phải, **giấu kết luận của máy**, Bắp Đại Ca chọn `Dấu sao` / `Viên "AI"` / `Sạch` / `Không rõ` rồi tải file CSV.
- **Ô cắt phải chứa đúng vùng dấu.** Dấu sao 2048 nằm ở x 1620–1792 (cách mép phải 256–428 px), dấu sao 1024 ở x 805–902, viên "AI" sát góc dưới phải. Lần gắn nhãn đầu dùng ô 260 px nên **không chứa dấu sao 2048**: 12 nhãn "sạch" của ảnh 2048 sai và đã làm lại với ô 440 px. Bài học: kiểm trang gắn nhãn trên một ảnh có dấu đã biết trước khi gửi.
- File nhãn: `D:\camflow\flow\watermark_labels.csv` (cột `path,label`; `label` ∈ `sparkle`, `ai_pill`, `clean`; ngoài repo).
- Hai nhãn được đính chính sau khi xem ảnh phóng to và so sánh trước/sau (Bắp Đại Ca đã xác nhận cả hai, 2026-12-12): ảnh `H0421\...\2k\image_6.png` là **có dấu sao** (rõ trên hộp trứng); ảnh `H0414\00_source\主图_01...2K.png` là **sạch** (chỉ còn vài chấm mờ, dấu đã bị xoá từ trước).

### Cách đo lại
```
cd host_bridge
npx tsx scripts/watermark-eval.ts D:/camflow/flow/watermark_labels.csv
```
In: bảng kết quả theo nhãn và kích thước, số lần xoá nhầm, ảnh sai không bị cờ, và độ chắc của từng ảnh `uncertain`.

### Kết quả (42 ảnh; khoảng 175 ms mỗi ảnh gồm đọc và giải nén)
Lần đo đầu (chỉ ngưỡng độ chắc 0,5) bỏ sót 7/27 ảnh có dấu sao (26%). Xem 4 ảnh bị bỏ sót thì đều có dấu sao thật và xoá ép cho ra ảnh liền mạch, còn ảnh sạch duy nhất có độ mạnh cao (H0391, mặt đan mây, `k` = 0,78) là trùng hợp. Phân bố độ mạnh `k` trên 273 ảnh Flow thật chia hai cụm: 34 ảnh ở -0,1…0,2 (không dấu) và 238 ảnh ở 0,9…1,2 (có dấu), chỉ hai ảnh lưng chừng (0,78 và 0,87). Vì vậy thêm **dải độ mạnh** (`isStrongSparkle`): `k` trong 0,90–1,25, sai số ≤ 0,08, độ khớp ≤ 2,5, độ liền mạch ≤ 1,6, độ chi tiết nền ≤ 30 (`STRONG_DETAIL_MAX`; giới hạn chung của lối độ chắc vẫn là 24) thì xoá dù độ chắc gộp dưới 0,5. Biên an toàn so với ảnh sạch gần nhất là 0,12. Nền rất nhiều chi tiết (độ chi tiết trên 24) chỉ có 4 ảnh trong 273, nên biên này ở đó dựa trên một ảnh sạch duy nhất.

| Nhãn của người | Kích thước | Kết quả của máy (sau dải độ mạnh) |
| --- | --- | --- |
| dấu sao | 1024 | `removed` 13 |
| dấu sao | 2048 | `removed` 13, `uncertain` 1 |
| viên "AI" | 1024 / 2048 | `ai_pill_detected` 4 + 4 |
| sạch | 1024 | `uncertain` 1 |
| sạch | 2048 | `clean` 6 |

- **Xoá nhầm ảnh sạch: 0** (WMK-4). **Sai mà không có cờ: 0.**
- **Bỏ sót (giữ gốc, gắn cờ): 1 trên 27 ảnh có dấu sao, khoảng 4%** (ban đầu 26%, sau dải độ mạnh 11%). Ảnh còn lại là ảnh nguồn upscale có `k` = 1,72. Hai ảnh nền đan mây nhiều chi tiết (H027 độ chi tiết 26,3, H0392 độ chi tiết 25,0) được xoá sau khi nới `STRONG_DETAIL_MAX` lên 30 (2026-12-12, Bắp Đại Ca khoanh ảnh H027 chưa xoá trên bản sao). Một ảnh `uncertain` là ảnh sạch (H0391, đan mây, `k` = 0,78, bị loại nhờ độ mạnh).
- Trên toàn bộ 273 ảnh thật cục bộ: `removed` 233, `ai_pill_detected` 22, `clean` 12, `uncertain` 6, `unsupported_size` 12.
- `SPARKLE_CONFIDENCE_MIN` giữ **0,5**; hạ thêm cần tập nhãn lớn hơn.
- **Hạn chế của phép đo:** 42 ảnh, trong đó chỉ **một** ảnh sạch có độ mạnh lưng chừng. Biên 0,12 dựa trên ảnh đó và phân bố 273 ảnh chưa gắn nhãn. Nếu về sau gặp ảnh sạch có `k` ≥ 0,9, chỉnh `STRONG_STRENGTH_MIN` và gắn nhãn thêm.
- Chưa đo: viên "AI" ở ảnh Nano Banana 3 mới (chưa gặp), ảnh nền trắng sáng phẳng Nano Banana 3 mới (tập không có nhiều).

## Vận hành (Task 9–10)

### Bật, tắt
- Công tắc là hàng `watermark_removal` trong bảng `settings` của n8n: `on` = xoá, mọi giá trị khác hoặc **thiếu hàng = tắt**. Triển khai ban đầu để tắt; chỉ Bắp Đại Ca bật.
- Khi tắt, ảnh chạy y như cũ (không bị đổi một byte); tin duyệt vẫn có dòng "⚠️ Dấu Flow: ảnh N chưa xoá (công tắc xoá dấu đang tắt)" cho ảnh mà máy chắc chắn xoá được. Dùng để lùi nhanh khi Flow đổi dấu.
- Bước nằm trong `image_round`, ngay sau khi job Flow xong và trước khi chấm điểm, nên ảnh chấm điểm, ảnh duyệt trên Telegram và `approved\` đều là ảnh đã qua bước này.

### Ngoại lệ đã chấp nhận (Bắp Đại Ca, 2026-12-12)
- Ảnh **làm tay** do Bắp Đại Ca tự bỏ vào `approved\` rồi `/retry` **không** đi qua bước xoá dấu. Nếu ảnh tay tải từ Flow thì vẫn còn dấu; việc kiểm là của người làm. Đây là ngoại lệ của `WMK-6`. Muốn bỏ ngoại lệ thì mở `/bap-amend`.

### Quay lại ảnh gốc (WMK-9)
- Ảnh nào bị sửa đều có bản Flow tải về, nguyên byte, ở `<thư mục vòng>\original\<tên file>` (ví dụ `02_images\round_1\original\image_S2.png`). Chạy lại một ảnh đã xoá không đụng `original\` (ảnh đó phân tích ra `clean`); khi vòng chạy lại (`/retry`) với ảnh mới sinh cùng tên thì `original\` được thay bằng bản Flow vừa tải, nên luôn khớp ảnh hiện tại. Ảnh giữ lại từ vòng trước (`prepare-round` chép sang vòng mới) đã sạch và vẫn nằm trong `original\` của **vòng trước**, không phải của vòng hiện tại.
- Lùi một ảnh: chép đè `original\image_S2.png` lên `image_S2.png` ở thư mục vòng (nếu đã duyệt thì chép lên cả `approved\image_2.png`).
- Ảnh đã sửa **mất các khối phụ của PNG, gồm C2PA** (ADR 0016); bản trong `original\` còn đủ.

### Xem trước và sau
```
cd host_bridge
npx tsx scripts/watermark-compare.ts <ra.png> <ảnh1.png> [<ảnh2.png> ...]
```
Ghép góc dưới phải 440×440 px (kích thước thật) của bản gốc (trái) và bản hiện tại (phải), mỗi ảnh một hàng. Dấu sao 2048 nằm ở khoảng giữa-dưới của ô này, viên "AI" sát góc.

### Khi Flow đổi hình dấu hoặc vị trí
- Dấu hiệu: hàng loạt ảnh về `uncertain` ("chưa xoá được dấu") trên tin duyệt. Việc cần làm: đặt công tắc `off`, xin Flow tạo cặp ảnh nền đen và nền trắng, đo lại bằng `host_bridge/scripts/measure-watermark-mask.ts` (cách dùng ở đầu file script), rồi đo lại bộ phát hiện bằng `scripts/watermark-eval.ts` trên tập nhãn mới.

### Nhật ký (WMK-10)
- `D:\camflow\logs\watermark-<ngày>.jsonl`, mỗi ảnh một dòng: `ts`, `sku`, `file`, `width`, `height`, `kind`, `outcome`, `ms`, `reason?`. Ước tính khoảng 1,3–1,6 giây một ảnh 2048 (ADR 0016); quá 2 giây thì báo Bắp Đại Ca.

## Thử trên bản sao ảnh thật (WMK-2, 2026-12-12)
Chạy bước xoá thật (`cleanRoundWatermarks`) trên **bản sao** 12 ảnh Flow có dấu sao (6 ảnh 2048, 6 ảnh 1024; nền tối, gỗ, vải, xám phẳng, trắng, da, đan mây, đá) trong thư mục tạm; ảnh thật trong `D:\camflow\sku` không bị đụng. Xem ảnh ghép trước/sau ở kích thước thật:
- 11 ảnh `removed`: không còn dấu sao, không còn viền; kể cả nền trắng gần như phẳng (chỉ còn viền mờ trước khi xoá) và nền tối.
- 1 ảnh (H027, 1024, đan mây, độ chi tiết cao) `uncertain`: giữ nguyên, còn dấu, gắn cờ (đúng thiết kế an toàn).
- Thời gian mỗi ảnh 2048: 1,1–1,9 giây (trung bình khoảng 1,4 giây, gồm đọc, giải nén, phát hiện, ghi); ảnh 1024: 0,3–0,45 giây. Dưới ngưỡng 2 giây của `WMK-10`.

## Chạy thật trong quy trình (WMK-2, WMK-6, WMK-9, WMK-10; 2026-12-12)
Bắp Đại Ca đồng ý bật `watermark_removal = on` (hàng chèn thẳng vào bảng `settings` của n8n; `n8n/data_tables/settings.rows.json` trong repo vẫn `off` làm mặc định cho bản cài mới) và gõ `/images H0422` (bộ 03, vòng 1, Nano Banana 3, 2048×2048), rồi bấm Duyệt trên Telegram.
- **Xoá:** log `watermark-2026-12-12.jsonl` có 6 dòng, cả 6 ảnh `kind: sparkle`, `outcome: removed`, thời gian 1,18–1,47 giây mỗi ảnh (dưới ngưỡng 2 giây của WMK-10).
- **Giữ gốc (WMK-9):** `02_images\set_03\round_1\original\` có đủ 6 ảnh, SHA-256 của mỗi bản gốc khác ảnh hiện tại.
- **Quy trình (WMK-6):** `approved\image_1..6.png` có SHA-256 trùng ảnh đã xoá ở `round_1` (6/6), không có thư mục `original\` trong `approved\`. Album Telegram và chấm điểm đọc ảnh sau bước xoá.
- **Mắt thấy (WMK-2):** ảnh ghép trước/sau ở kích thước thật (đá, loa gỗ, ván gỗ, vân gỗ, da, nền bê tông; ảnh tối, trung bình, nhiều chi tiết) không còn dấu sao hay viền nào ở bản sau.
- **Chưa kiểm:** ảnh 1024 trong quy trình thật (chạy thật chỉ có Nano Banana 3, 2048); viên "AI" ở ảnh Nano Banana 3 (chưa gặp); công tắc `off` trong quy trình thật (chỉ có test).

## Theo dõi (sau `/bap-review` 2026-12-12)
- Mỗi ảnh 2048 chạy đồng bộ khoảng 1,2–1,5 giây trên vòng sự kiện của host_bridge, cùng tiến trình với trình điều khiển Flow và relay Telegram. Hiện chấp nhận được. Nếu thấy Flow hay Telegram bị trễ đúng lúc bước xoá chạy (log `watermark-<ngày>.jsonl` cho biết giờ), cần chuyển bước xoá sang tiến trình riêng.
- Ảnh có cỡ không có mặt nạ (896×1200, 1792×2400…) được nhận ra từ đầu file PNG và không bị giải nén.
- **Chạy thật còn thiếu:** ảnh 1024 trong quy trình thật, viên "AI" trên ảnh Nano Banana 3, và công tắc `off` trong quy trình thật. Xác nhận bằng mắt của Bắp Đại Ca với ảnh ghép trước/sau: Bắp Đại Ca đã xem ảnh ghép, khoanh một ảnh chưa xoá (H027, đã sửa ở `f97b440`), rồi duyệt album thật của H0422 bộ 03 trên Telegram.
