# Runbook: xoá dấu Flow trên ảnh sinh ra (`WMK`)

Spec: `docs/specs/2026-12-11-watermark-removal.md`. Plan: `docs/plans/2026-12-12-watermark-removal-plan.md`. ADR: `docs/decisions/0016-watermark-removal-language.md`.

## Đo bộ phát hiện trên ảnh gắn nhãn tay (WMK-8, Task 6, 2026-12-12)

### Cách gắn nhãn
- MeoHuHong chọn ảnh Flow thật trong `D:\camflow\sku` (ngoài repo), dựng một trang HTML có ô cắt góc dưới phải, **giấu kết luận của máy**, Bắp Đại Ca chọn `Dấu sao` / `Viên "AI"` / `Sạch` / `Không rõ` rồi tải file CSV.
- **Ô cắt phải chứa đúng vùng dấu.** Dấu sao 2048 nằm ở x 1620–1792 (cách mép phải 256–428 px), dấu sao 1024 ở x 805–902, viên "AI" sát góc dưới phải. Lần gắn nhãn đầu dùng ô 260 px nên **không chứa dấu sao 2048**: 12 nhãn "sạch" của ảnh 2048 sai và đã làm lại với ô 440 px. Bài học: kiểm trang gắn nhãn trên một ảnh có dấu đã biết trước khi gửi.
- File nhãn: `D:\camflow\flow\watermark_labels.csv` (cột `path,label`; `label` ∈ `sparkle`, `ai_pill`, `clean`; ngoài repo).
- Hai nhãn được đính chính sau khi xem ảnh phóng to và so sánh trước/sau (Bắp Đại Ca cần xác nhận): ảnh `H0421\...\2k\image_6.png` là **có dấu sao** (rõ trên hộp trứng); ảnh `H0414\00_source\主图_01...2K.png` là **sạch** (chỉ còn vài chấm mờ, dấu đã bị xoá từ trước).

### Cách đo lại
```
cd host_bridge
npx tsx scripts/watermark-eval.ts D:/camflow/flow/watermark_labels.csv
```
In: bảng kết quả theo nhãn và kích thước, số lần xoá nhầm, ảnh sai không bị cờ, và độ chắc của từng ảnh `uncertain`.

### Kết quả (42 ảnh; khoảng 175 ms mỗi ảnh gồm đọc và giải nén)
Lần đo đầu (chỉ ngưỡng độ chắc 0,5) bỏ sót 7/27 ảnh có dấu sao (26%). Xem 4 ảnh bị bỏ sót thì đều có dấu sao thật và xoá ép cho ra ảnh liền mạch, còn ảnh sạch duy nhất có độ mạnh cao (H0391, mặt đan mây, `k` = 0,78) là trùng hợp. Phân bố độ mạnh `k` trên 273 ảnh Flow thật chia hai cụm: 34 ảnh ở -0,1…0,2 (không dấu) và 238 ảnh ở 0,9…1,2 (có dấu), chỉ hai ảnh lưng chừng (0,78 và 0,87). Vì vậy thêm **dải độ mạnh** (`isStrongSparkle`): `k` trong 0,90–1,25, sai số ≤ 0,08, độ khớp ≤ 2,5, độ liền mạch ≤ 1,6, độ chi tiết nền ≤ 24 thì xoá dù độ chắc gộp dưới 0,5. Biên an toàn so với ảnh sạch gần nhất là 0,12.

| Nhãn của người | Kích thước | Kết quả của máy (sau dải độ mạnh) |
| --- | --- | --- |
| dấu sao | 1024 | `removed` 11, `uncertain` 2 |
| dấu sao | 2048 | `removed` 13, `uncertain` 1 |
| viên "AI" | 1024 / 2048 | `ai_pill_detected` 4 + 4 |
| sạch | 1024 | `uncertain` 1 |
| sạch | 2048 | `clean` 6 |

- **Xoá nhầm ảnh sạch: 0** (WMK-4). **Sai mà không có cờ: 0.**
- **Bỏ sót (giữ gốc, gắn cờ): 3 trên 27 ảnh có dấu sao, khoảng 11%** (trước đó 26%). Ba ảnh còn lại: nền rất nhiều chi tiết (độ chi tiết 25–26), và một ảnh nguồn upscale có `k` = 1,72. Một ảnh `uncertain` là ảnh sạch (H0391).
- Trên toàn bộ 273 ảnh thật cục bộ: `removed` 233, `ai_pill_detected` 22, `clean` 12, `uncertain` 6, `unsupported_size` 12.
- `SPARKLE_CONFIDENCE_MIN` giữ **0,5**; hạ thêm cần tập nhãn lớn hơn.
- **Hạn chế của phép đo:** 42 ảnh, trong đó chỉ **một** ảnh sạch có độ mạnh lưng chừng. Biên 0,12 dựa trên ảnh đó và phân bố 273 ảnh chưa gắn nhãn. Nếu về sau gặp ảnh sạch có `k` ≥ 0,9, chỉnh `STRONG_STRENGTH_MIN` và gắn nhãn thêm.
- Chưa đo: viên "AI" ở ảnh Nano Banana 3 mới (chưa gặp), ảnh nền trắng sáng phẳng Nano Banana 3 mới (tập không có nhiều).
