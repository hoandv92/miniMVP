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

### Kết quả (42 ảnh; 163 ms mỗi ảnh gồm đọc và giải nén)
| Nhãn của người | Kích thước | Kết quả của máy |
| --- | --- | --- |
| dấu sao | 1024 | `removed` 8, `uncertain` 5 |
| dấu sao | 2048 | `removed` 12, `uncertain` 2 |
| viên "AI" | 1024 / 2048 | `ai_pill_detected` 4 + 4 |
| sạch | 1024 | `uncertain` 1 |
| sạch | 2048 | `clean` 6 |

- **Xoá nhầm ảnh sạch: 0** (WMK-4). **Sai mà không có cờ: 0.**
- **Bỏ sót (giữ gốc, gắn cờ `uncertain`): 7 trên 27 ảnh có dấu sao, khoảng 26%**; độ chắc của chúng 0,00–0,60 (0,49 / 0,21 / 0,00 / 0,21 / 0,28 / 0,60 / 0,42). Một ảnh `uncertain` là ảnh sạch (0,37).
- `SPARKLE_CONFIDENCE_MIN` giữ **0,5**. Hạ xuống 0,45 sẽ lấy thêm 2 ảnh (0,49 và 0,60 nằm trên 0,45) nhưng tập chỉ 42 ảnh, quá nhỏ để chứng minh vẫn 0 xoá nhầm; nên chỉ hạ khi có thêm ảnh nhãn.
- Chưa đo: viên "AI" ở ảnh Nano Banana 3 mới (chưa gặp), ảnh nền trắng sáng phẳng Nano Banana 3 mới (tập không có nhiều).
