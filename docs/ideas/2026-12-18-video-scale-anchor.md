# Ý tưởng: lấy mỏ neo cỡ từ video của nhà cung cấp để các ảnh cùng một tỉ lệ

- **Ngày:** 2026-12-18
- **Trạng thái:** `IDEA`. Chưa phải spec. Đi qua `/bap-amend` (mở rộng spec `ANC`) → `/bap-plan` → `/bap-code`.
- **Người đề xuất:** Bắp Đại Ca. Phân tích: MeoHuHong.
- **Nhãn:** **Đã chốt** = Bắp Đại Ca quyết · **Đề xuất** = MeoHuHong, chưa duyệt · **Chờ quyết**.

## 1. Vấn đề (H0398, 2026-12-17)

- ANC chọn một ảnh nhà cung cấp có người cầm sản phẩm làm mỏ neo. H0398 không có ảnh nào như vậy, nên không có mỏ neo: các ảnh có người trong cùng một bộ tự do về cỡ, cùng một túi mà ảnh nhỏ ảnh to, tỉ lệ so với cơ thể không đồng nhất.
- Gần như mọi SKU đều có video của nhà cung cấp, và video hầu như luôn có người hoặc một bộ phận (tay, cổ tay, vai) cạnh sản phẩm.

## 2. Ý tưởng (**Đã chốt** là hướng; chi tiết **Chờ quyết**)

1. Khi `/intake`, nếu ảnh nhà cung cấp không có mỏ neo, **tách khung hình từ video** (ffmpeg, đã có trên máy), để Gemini chọn khung có người **và** sản phẩm rõ nhất, dùng làm `anchor.<ext>` như ANC hiện tại.
2. Từ khung đó, để Gemini **đo tỉ lệ** sản phẩm so với cơ thể (ví dụ "chiều rộng túi bằng khoảng nửa bề ngang thân") và ghi thành `image_facts` có nguồn `ai`, **Bắp Đại Ca xác nhận** ở bảng `/intake` như các `image_facts` hiện nay.
3. Mọi ảnh có người trong một bộ dùng **cùng một mỏ neo và cùng một câu tỉ lệ**, nên đồng nhất giữa các ảnh.

## 3. Đánh giá khả thi (MeoHuHong, chưa thử)

| Điểm | Nhận định |
| --- | --- |
| Tách khung | Làm được, rẻ: `ffmpeg` có sẵn; lấy khoảng 12 khung đều nhau, bỏ khung mờ. |
| Chọn khung | Gemini xem 12 khung, chọn khung có sản phẩm rõ và người/bộ phận cạnh nó. Cần kiểm tay trên vài video thật. Video có chữ, logo hãng, hình mờ: khung chỉ dùng để Flow học **cỡ**, câu cố định đã dặn không chép mặt, quần áo, nền; nhưng chữ và hình mờ trong khung vẫn có thể lọt, cần kiểm. |
| Đo tỉ lệ | Gemini ước lượng cỡ từ ảnh chỉ **tương đối**, dễ lệch vài chục phần trăm; mốc chắc nhất vẫn là số đo thật (`image_facts` của nhà cung cấp). Vì vậy bước xác nhận của Bắp Đại Ca là bắt buộc, không tự động đưa vào ảnh. |
| Đồng nhất trong bộ | Mỏ neo + một câu tỉ lệ chung giúp nhiều, nhưng Flow vẫn sinh từng ảnh riêng: không **bảo đảm** cùng cỡ tuyệt đối. Cần thêm phép chấm **cả bộ** (so cỡ tương đối giữa các ảnh có người) để bắt ảnh lệch. |
| Cùng người mẫu | Không giải quyết. Hiện ảnh đã cắt từ cổ trở xuống nên không còn cùng mặt; khung video chỉ lấy cỡ. |
| Chi phí | Một lời gọi Gemini xem khung cho mỗi SKU mới, cộng thời gian ffmpeg vài giây. SKU không có video thì giữ như cũ (không mỏ neo). |

## 4. Phạm vi ảnh hưởng (chưa đo)

`sku_intake` (bước phân tích), `host_bridge/src/files/` (tách khung), prompt `analyze_product.md` (chọn khung và ước lượng tỉ lệ), `ai-schemas/brief.ts` (nguồn của `scale_anchor_image`), `score_images.md` (phép chấm cả bộ), hợp đồng `ai_calls.md`, `host_bridge_api.md`, `data_tables.md`. Sau khi có spec mới cần thử trên H0398 (không có mỏ neo) và một SKU đã có mỏ neo.

## 4b. Quyết định của Bắp Đại Ca (2026-12-18, lúc `/bap-amend` mức A)

- **Đã chốt:** tỉ lệ Gemini ước lượng từ khung video **tự động đưa vào ảnh**, không chờ xác nhận tay ở `/intake`. MeoHuHong đã nêu rủi ro: ước lượng có thể lệch vài chục phần trăm.
- **Đã chốt:** **chưa** thêm phép chấm cả bộ; chạy thật vài bộ rồi quyết sau.
- Ý tưởng này làm ở một lần `/bap-amend` spec `ANC` riêng, sau `IMG-7` và `IMG-8`.

## 5. Bước kế tiếp

Bắp Đại Ca chốt các điểm **Chờ quyết** (có cho tự động đưa tỉ lệ ước lượng vào ảnh không, hay luôn qua xác nhận tay; có thêm phép chấm cả bộ không), rồi `/bap-amend` spec `ANC`. Không sửa mã trước khi có amend.
