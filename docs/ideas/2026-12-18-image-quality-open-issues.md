# Việc còn mở sau đợt chỉnh chất lượng ảnh (2026-12-17 → 18)

- **Ngày:** 2026-12-18
- **Trạng thái:** `OPEN`. Ghi lại để xử lý sau; Bắp Đại Ca chốt "tạm gộp nhánh `fix/image-scale-ratio`" khi các mục này chưa xong.
- **Bằng chứng:** bộ ảnh `H0398W` vòng 1–3, `H0397V`, `H0398V`, `H0351T` ở `D:\camflow\sku\*\02_images\`; commit `d421526` trở về trước.
- **Nhãn ưu tiên:** **A** = ảnh sai rõ, nên làm sớm · **B** = cải thiện · **C** = để sau.

## 1. Lỗi ảnh còn thấy ở vòng 3 của H0398W

> **Cập nhật 2026-12-18 (`/bap-amend` mức A):** mục 1 đóng theo quyết định của Bắp Đại Ca (không cho mã gắn áo, xem change log ANC lần hai, ba; `ANC-11`); mục 2 xong (`ANC-12`); mục 3 chờ amend `ANC` riêng (quyết định ở `2026-12-18-video-scale-anchor.md` §4b); mục 8 → `IMG-7`, mục 9 → `IMG-8` (prompt đã siết, chạy thật vẫn bỏ sót logo S5 của H0395 set_04; chấp nhận, người duyệt chốt) (spec mini-mvp, plan `2026-12-18-image-scenes-script-model-plan.md` Task 8–10).

| # | Mức | Lỗi | Bằng chứng | Hướng xử lý (đề xuất, chưa duyệt) |
| --- | --- | --- | --- | --- |
| 1 | A | **Trang phục lại dồn về be, kem, lanh, khaki** (5/6 ảnh), dù SOP đã cấm | `round_3`: kịch bản AI không ghi tên trang phục nào, chỉ "chic outfit", Flow tự chọn be | Mã tự gắn cụm áo cho mỗi cảnh có người, lấy lần lượt từ bảng 12 màu của luật 8 (hàm thuần trong `host_bridge/src/logic/`, như `anchorShots`), kèm test; không phụ thuộc AI |
| 2 | A | **Trang sức lạ ở cổ tay** (vòng, nhẫn, đồng hồ) trên S2, S3, S5; bộ chấm bắt đúng `thừa phụ kiện` | `round_3/scores.json` | Cùng hàm trên thêm `bare wrists, no jewelry` vào cảnh có người |
| 3 | A | **Cỡ sản phẩm không đồng nhất giữa các ảnh** của một bộ (H0398 không có ảnh nhà cung cấp có người nên không có mỏ neo) | S3 và S6 túi nhỏ hơn S1 và S5 | Ý tưởng lấy khung từ video làm mỏ neo: `docs/ideas/2026-12-18-video-scale-anchor.md` (chờ `/bap-amend` spec `ANC`) |
| 4 | B | AI tách một màu thành hai (đỏ và đỏ rượu), dùng quá số màu của brief | `round_3/script.json` shot 5 và 6 | Luật 10 `image_script.md` ghi rõ "chỉ dùng đúng các màu trong `colors`, không thêm"; hoặc mã gắn màu từng cảnh từ `colors` |
| 5 | B | Kịch bản vòng 2 mâu thuẫn chữ: "white bag … carrying the black bag" | `round_2/script.json` shot 2 | Gắn màu bằng mã (như mục 4) thay vì tin AI |
| 6 | B | Nền các ảnh vòng 3 giống nhau hơn vòng 2 (vỉa hè, tường, cột), chủ đề `street_city` | `round_3` | Theo dõi thêm vài bộ; có thể cần bảng góc quay cho từng cảnh |
| 7 | C | Bộ chấm không nhất quán về màu (đen trượt, navy đạt) trước khi sửa `d421526` | `round_1`, `round_2` | Chạy lại một bộ sau bản sửa để xác nhận lỗi đã hết; còn thì thêm cột màu hợp lệ |

## 2. Việc kỹ thuật và thử nghiệm chưa làm

1. **Thử độ dài prompt (Việc 2):** 480 ký tự/cảnh và 2.800 ký tự/lô chưa từng đo. Chạy `npx --prefix host_bridge tsx host_bridge/scripts/flow-agent-trial.ts host_bridge/scripts/flow-length-trial.json` rồi đọc `D:\camflow\sku\H0398T\02_images\round_97`…`round_100` (`docs/runbook/flow-trial.md`, mục "Thử độ dài prompt"). Sau khi có số đo mới nâng hằng số.
2. **Ý tưởng video làm mỏ neo cỡ:** cần Bắp Đại Ca chốt hai điểm Chờ quyết (tỉ lệ ước lượng có luôn qua xác nhận tay; có thêm phép chấm cả bộ) rồi `/bap-amend` ANC.
3. **Quy trình `/intake` và `cancelled`:** huỷ một bước làm cả SKU `cancelled`, không có lệnh làm tiếp chuỗi: `docs/ideas/2026-12-17-intake-cancel-semantics.md`.
4. **Tiêu chí chưa tick của hai spec đang mở:**
   - FMS (`docs/specs/2026-12-17-flow-model-selection.md`): FMS-9 (a) lúc Nano Banana 3 hết hạn mức, ảnh ra bằng 2.1, có dòng 🔁, `quota.json` ghi; (c) sau giờ đặt lại, SKU thường dùng lại Nano Banana 3. FMS-9 (b) (SKU nhạy cảm cỡ dùng 2.1 ngay) đã chạy thật với H0351T, H0397/H0398. FMS Task 10 (đóng bằng `kit.py commit 10`) và Task 11 chưa làm.
   - ANC (`docs/specs/2026-12-17-image-scale-anchor.md`): ANC-9 và ANC-10 (xác nhận tỉ lệ sát thực tế hơn) đóng ở FMS Task 11; thực tế tỉ lệ vẫn lệch ở SKU không có mỏ neo (mục 1.3).
5. **Dữ liệu dở:** `H0351T` còn `blocked` ở vòng 1 (đã sinh ảnh); `H0397W` đã chép vào inbox, kết quả chưa được xem; `H0397T`, `H0398T`, `H0397U`, `H0398U` ở trạng thái `cancelled`.

## 2b. Lỗi thấy ở lượt chạy thật H0395 (2026-12-18, ghi sau amend ANC lần bốn)

Bằng chứng: `D:\camflow\sku\H0395\02_images\round_2\script.json`, `round_3\*.png`, `round_*\scores.json`.

| # | Mức | Lỗi | Hướng xử lý |
|---|---|---|---|
| 8 | A | **Vòng 2 AI lặp một prompt cho 5 cảnh có người** (cùng 417 ký tự, "bright home entryway… bag sits at hip height"), bỏ qua phản hồi "đường phố hiện đại, streetwear"; bộ chấm vẫn cho 6/6 đạt. | Kiểm trong `validate-ai`: các `prompt_en` của một bộ không được trùng nhau; kiểm prompt đã nhắc phản hồi của người duyệt. Cần `/bap-spec` hoặc `/bap-amend` spec kịch bản ảnh. |
| 9 | A | **Bộ chấm bỏ sót chữ logo sai** ở r3 S1 "MIOSHE & MADE", S4 "BIAODIE & MAIE", S5 "MIAOSHE & BUOS": `pass: true`, `issues` rỗng (r1 từng bắt "sai chữ trên logo"). `fragile_details` của brief có "Logo MIAOSHE & MADE". | Xem lại `score_images.md`: bắt buộc đối chiếu từng chi tiết trong `fragile_details`; thử lại trên bộ H0395 r3. |

## 3. Thay đổi của đợt này (để tra cứu)

- `sop/image_rules.md`, `sop/prompts/image_script.md`, `sop/prompts/score_images.md`: nền đa dạng, trang phục theo bảng màu, không lộ mặt, một màu một ảnh, không phụ kiện lạ, bộ chấm nhận mọi màu trong `colors`.
- `host_bridge/src/logic/scale-anchor.ts`: câu mỏ neo ngắn (khoảng 100 ký tự), phần bọc dòng 56 ký tự, `prompt_max_chars` có mỏ neo 318.
- `host_bridge/src/logic/round-context.ts` và workflow `image_round`: `product_colors_text` điền vào bộ chấm.
- `host_bridge/src/routes/flow.ts`: route nhận `defaults.fallbackModel`; workflow `image_generation`: `Round note` không dùng `?.[call()]` (có test chặn mẫu này).
- `host_bridge/scripts/flow-agent-trial.ts`: khoá `limits` để thử độ dài; mã chạy thật giữ 480 và 2.800.
