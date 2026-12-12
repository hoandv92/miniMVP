# Feature Spec: Xoá dấu hiệu nhìn thấy của Flow trên ảnh sinh ra
- **Spec ID:** `WMK`
- **Date:** 2026-12-11
- **Status:** `AMENDED (2026-12-12)` (duyệt 2026-12-11; amend 2026-12-12: C2PA ở ảnh đã sửa, nhãn WMK-8; đã có plan và mã)

## 1. Goal & scope (YAGNI)
- **Problem:** Flow gắn một dấu nhìn thấy ở góc dưới phải ảnh PNG tải về, ngẫu nhiên một trong hai loại: **dấu sao Gemini** (4 cánh, trắng, trong suốt) hoặc **viên "AI"** (viên tròn xám nhạt, chữ "AI" tối). Dấu này lẫn vào ảnh duyệt, ảnh đăng và ảnh quảng cáo. Chưa có cách nào đặt loại dấu: không đặt được bằng prompt (Bắp Đại Ca đã thử, 2026-12-11).
- **Phương án đã chứng minh (đo ngày 2026-12-11):** **khôi phục ngược theo độ trong suốt**. Dấu là một lớp phủ cố định: `ảnh = (1 − a)·nền + c`, nên `nền = (ảnh − c) / (1 − a)` với `a`, `c` là mặt nạ đo từng điểm ảnh từ ảnh nền đen và nền trắng thật do Flow tạo. Không làm mờ, không tô vá bằng AI, không chèn icon. Kết quả thử bằng mắt trên khoảng 9 ảnh thật (2048 và 1024, nền sáng, tối, vân gỗ, vải): dấu sao biến mất, không còn vết viền, vân và mép vật thể liền mạch.
- **In scope (MVP):**
  1. Mặt nạ dấu sao cho **hai kích thước**: 2048×2048 (Nano Banana 3) và 1024×1024 (Nano Banana 2.1).
  2. **Bộ phát hiện** quyết định mỗi ảnh có dấu sao, có viên "AI" hay sạch.
  3. **Xoá** dấu sao khi phát hiện chắc chắn; mọi trường hợp còn lại **giữ nguyên ảnh gốc và gắn cờ** cho Bắp Đại Ca.
  4. Chạy **ngay sau khi ảnh Flow tải về**, trước khi gửi duyệt, để ảnh duyệt, ảnh đăng và ảnh quảng cáo đều sạch.
- **Out of scope:**
  - Xoá dấu ẩn **SynthID** và **C2PA**: không chủ động xoá, không có ý định xoá. **Ngoại lệ chấp nhận (amend 2026-12-12):** ảnh **đã sửa** bị ghi lại thành PNG chỉ có `IHDR`, `IDAT`, `IEND`, nên mất khối C2PA (`caBX`) và các khối phụ khác; chữ ký C2PA gắn với điểm ảnh gốc nên giữ lại sang ảnh đã sửa sẽ thành bằng chứng sai lệch (ADR 0016). Ảnh không sửa giữ nguyên từng byte, kể cả C2PA; bản gốc còn C2PA nằm ở `original\`. SynthID nằm trong điểm ảnh, không bị tránh hay xoá có chủ đích.
  - Ảnh không phải do Flow sinh (ảnh nguồn khách trong `00_source`, ảnh `tiktok_...` v.v.), video, ảnh không vuông 1:1, kích thước khác 1024 và 2048.
  - **Viên "AI"**: mặt nạ hiện có chưa chính xác (để lại bóng chữ mờ) và Flow dạo gần đây chỉ ra dấu sao. Spec chỉ yêu cầu **nhận ra** viên "AI" và gắn cờ; xoá viên "AI" là giai đoạn sau, chỉ làm khi gặp lại và có cặp ảnh nền đen/trắng mang viên "AI".
  - Tắt dấu bằng cài đặt "Media Watermark" của Google (chỉ gói Ultra ở một số nước, chưa kiểm cho tài khoản này).

## 2. Business rules & configuration
- **Dữ kiện đã đo** (xem bộ nhớ `flow-watermark-model.md`):
  - Dấu sao 2048: độ đậm `a` đỉnh 0,31, màu `C` ≈ 252 (trắng), nằm trong ô 172×172 px tại (1620, 1620); phần nhìn thấy trong 1638–1775.
  - Dấu sao 1024: `a` đỉnh 0,314, `C` ≈ 252, ô 97×97 px tại (805, 805); phần nhìn thấy trong 819–887.
  - Mặt nạ 2048 đo từ ảnh Nano Banana 3 khớp cả ảnh 2K Nano Banana 2.1 cũ trong kho (nâng 2K từ Flow) và ảnh Downloads; mặt nạ 1024 đo từ ảnh Nano Banana 2.1.
  - Chưa kiểm xem mặt nạ 1024 có bằng mặt nạ 2048 thu nhỏ hay không; vì vậy mỗi kích thước dùng mặt nạ đo riêng, không suy từ nhau.
  - Ảnh tham chiếu đo: `D:\camflow\inbox\_watermark_ref\` (ngoài repo): `Solid_black/white_background_8f263239/9822face.png` (2048, Nano Banana 3), `Solid_black_background_a861cc0b.png` và `Solid_white_background_86d650c2.png` (1024, Nano Banana 2.1).
- **Quy tắc quyết định (hàm thuần, có test, ở `host_bridge/src/logic/`):**
  1. Chỉ xét ảnh PNG vuông đúng 2048 hoặc 1024; kích thước khác → `unsupported_size`, giữ gốc, gắn cờ.
  2. Với mỗi giả thuyết (dấu sao, viên "AI", sạch), thử xoá rồi chấm độ liền mạch ở đường viền và độ khớp của vùng trong mặt nạ so với nền quanh nó. Chọn giả thuyết khớp nhất.
  3. Chỉ trả `removed` khi độ chắc đạt ngưỡng; ngưỡng **đo trên tập ảnh có nhãn** (xem WMK-8), không đoán. Không đạt → `uncertain`.
  4. Phát hiện viên "AI" → `ai_pill_detected` (giữ gốc, gắn cờ); chưa xoá.
  5. Không có dấu → `clean`, giữ nguyên từng byte.
- **Chính sách an toàn:** sai lầm đắt nhất là **sửa nhầm ảnh sạch** (vùng góc bị tối đen, đã xảy ra khi thử). Nên: thà bỏ sót rồi gắn cờ còn hơn xoá nhầm. Mục tiêu 0 ảnh sạch bị sửa.
- **Giữ ảnh gốc:** trước khi sửa, bản gốc được giữ (Bắp Đại Ca chốt 2026-12-11; chỗ giữ cụ thể chốt ở plan, đề xuất thư mục `original\` cạnh ảnh), để làm lại khi mặt nạ tốt hơn hoặc khi Flow đổi dấu. Không giữ thì không làm lại được.
- **Kênh trong suốt:** ảnh Flow là RGBA; kênh trong suốt giữ nguyên, chỉ sửa RGB trong ô dấu.
- **Phạm vi sửa:** chỉ điểm ảnh trong ô mặt nạ ở góc dưới phải; mọi điểm ảnh ngoài ô **bằng từng byte** với ảnh gốc.
- **Cài đặt:** cần ADR (`/bap-decide`) chọn TypeScript trong `host_bridge` (đề xuất, tránh thêm Python và một tiến trình nữa) hay Python. TypeScript cần một thư viện đọc/ghi PNG (hiện `host_bridge` chỉ có `playwright-core`, `zod`); thêm phụ thuộc phải được Bắp Đại Ca duyệt ở ADR.
- **Mặt nạ trong repo:** file mặt nạ nhỏ (chỉ ô dấu, không phải ảnh sản phẩm) nằm trong repo cùng mã, kèm ghi nguồn đo và ngày. Ảnh tham chiếu đầy đủ ở lại `D:\camflow` (ngoài repo, theo luật dự án).
- **Tham số chỉnh được:** bật/tắt bước xoá (`settings`), tên khoá chốt ở plan; ngưỡng chắc chắn là hằng có tên trong `logic/`, không nằm trong `.env`.
- **Hằng / enum:** `WatermarkKind` (`sparkle`, `ai_pill`, `none`), `WatermarkOutcome` (`removed`, `clean`, `uncertain`, `ai_pill_detected`, `unsupported_size`).

## 3. Database & interfaces
- **Schema changes:** `None`.
- **Module:** `host_bridge/src/logic/` (phát hiện, quyết định, phép tính ngược: hàm thuần trên mảng điểm ảnh) và `host_bridge/src/files/` (đọc, ghi, giữ gốc). Điểm gắn vào quy trình (sau tải ảnh Flow hay trong `/files/approve-round`) chốt ở plan; tiêu chí chỉ đòi hỏi kết quả (WMK-6).
- **Hợp đồng:** mỗi ảnh có `watermark: {kind, outcome}` trong phản hồi của bước sinh ảnh; tin duyệt ảnh trên Telegram thêm một dòng cho ảnh `uncertain`, `ai_pill_detected` hoặc `unsupported_size`. Sửa `docs/contracts/host_bridge_api.md` (và `telegram.md` nếu đổi tin) cùng commit.
- **External services:** không. Test dùng ảnh tổng hợp và vùng góc cắt từ ảnh nền phẳng (không phải ảnh sản phẩm thật, đúng luật `test/fixtures`).

## 4. Acceptance criteria
- [ ] `WMK-1` **Phép tính:** với ảnh tổng hợp có vân (nhiễu và dải chuyển sắc) phủ mặt nạ dấu sao 2048 rồi xoá, sai số lớn nhất trong ô ≤ 2 mức xám (/255), và **không điểm ảnh nào ngoài ô thay đổi** (so từng byte). Tương tự ở 1024. Có test.
- [ ] `WMK-2` **Ảnh thật, mắt thấy:** trên ít nhất 6 ảnh Flow thật cho từng kích thước (đã có 1024: 4 ảnh; 2048: 5 ảnh; thiếu thì Bắp Đại Ca đưa thêm), Bắp Đại Ca xem ảnh so sánh trước/sau vùng góc dưới phải ở kích thước thật và xác nhận không còn thấy dấu hay viền dấu. Phải có cả nền sáng phẳng, nền tối và nền nhiều chi tiết.
- [ ] `WMK-3` **Mặt nạ đúng nguồn:** ghép mặt nạ 2048 và 1024 với ảnh nền đen/trắng tham chiếu thì khôi phục lại đúng ảnh nền phẳng ban đầu (đen thuần, trắng thuần) trong sai số 2 mức xám, và cả hai có test.
- [ ] `WMK-4` **Không sửa nhầm ảnh sạch:** trên tập ảnh có nhãn (WMK-8), **0** ảnh nhãn "sạch" bị trả `removed`. Ảnh sạch giữ nguyên từng byte. Một ảnh đã xoá, chạy lại bước này lần hai, không bị đổi thêm (`clean`).
- [ ] `WMK-5` **Không chắc thì giữ gốc:** ảnh có kết quả `uncertain`, `ai_pill_detected` hoặc `unsupported_size` còn nguyên từng byte như ảnh Flow tải về, và được gắn cờ. Có test cho từng nhánh.
- [ ] `WMK-6` **Vị trí trong quy trình:** ảnh gửi duyệt trên Telegram, ảnh trong `approved\` và mọi ảnh dùng cho bài, quảng cáo và mẫu trả lời đều là ảnh đã qua bước này (không có đường nào dùng ảnh chưa qua). Bắp Đại Ca xem một SKU thật chạy đủ và thấy ảnh duyệt không có dấu.
- [ ] `WMK-7` **Cờ cho Bắp Đại Ca:** tin duyệt ảnh có một dòng tiếng Việt nêu số thứ tự ảnh còn dấu hoặc chưa chắc và lý do (`chưa xoá được dấu`, `có viên AI`, `kích thước chưa hỗ trợ`). Không có ảnh nào bị bỏ qua mà im lặng.
- [ ] `WMK-8` **Bộ phát hiện đo được:** có tập ảnh có nhãn do Bắp Đại Ca xem tay (tối thiểu 30 ảnh Flow: có dấu sao 1024, có dấu sao 2048, có viên "AI", sạch, bao gồm nền sáng phẳng). Báo cáo đo: số ảnh đúng, số bỏ sót (cờ `uncertain`), số nhầm. Ngưỡng chắc chắn chọn sao cho nhầm = 0; tỉ lệ bỏ sót hiển thị để Bắp Đại Ca quyết định có chấp nhận.
- [ ] `WMK-9` **Giữ gốc:** mỗi ảnh đã sửa có bản gốc nguyên vẹn, **còn đủ C2PA và các khối phụ** (cùng SHA-256 với file Flow tải về; vòng chạy lại `/retry` với ảnh mới cùng tên thì bản gốc là của lần sinh mới nhất) ở chỗ ghi trong hợp đồng, và có đường quay lại (chép đè lại gốc) mô tả trong runbook.
- [ ] `WMK-10` **Ghi nhật ký:** mỗi ảnh ghi một dòng log gồm tên file, kích thước, loại dấu phát hiện, kết quả và thời gian xử lý (ms), không ghi nội dung ảnh. Thời gian trung bình trên 2048 đo ở plan; nếu > 2 giây một ảnh thì báo Bắp Đại Ca.
- [ ] `WMK-11` **ADR:** `docs/decisions/00NN-watermark-removal-language.md` chọn ngôn ngữ và thư viện PNG trước khi viết mã; mọi phụ thuộc mới được Bắp Đại Ca duyệt trong ADR.
- [ ] `WMK-12` **Công tắc:** cài đặt trong `settings` tắt được bước xoá (ảnh chạy y như hiện nay, vẫn gắn cờ loại dấu nếu phát hiện được), để lùi lại khi Flow đổi dấu.

## 5. Edge cases
- Dấu sao trên **nền trắng sáng phẳng** gần như không để lại độ gãy ở viền; cách đo viền đơn thuần phát hiện kém (đo ngày 2026-12-11: nhiều ảnh nằm vùng 1,0–1,6). Bộ phát hiện phải so khớp mô hình nền + dấu, không chỉ đo độ gãy, và phải đo lại trên WMK-8.
- Ảnh nền **rất tối** còn vệt ám đỏ rất nhạt trong ô dấu sau khi xoá (thấy ở 1 trong 4 ảnh 1024); WMK-2 phải có ảnh tối để kiểm.
- Ảnh có chủ thể sáng/trắng đè đúng vùng dấu (bát sứ, vải trắng): đã thử, liền mạch; vẫn nằm trong WMK-2.
- Flow đổi hình dạng hay vị trí dấu: bộ phát hiện không khớp → ảnh về `uncertain` hàng loạt; tin duyệt nêu rõ để Bắp Đại Ca đo lại mặt nạ (xem runbook), công tắc WMK-12 để tạm tắt.
- Ảnh sinh ra bởi model khác (Nano Banana 2.1 xuất 1024, Nano Banana 3 xuất 2048): ảnh dưới 2048 từ model 3 là bất thường, xem `NOUP`.
- Ảnh `00_source` cũ có đuôi `_2K.png` không thuộc phạm vi (không phải ảnh sinh lúc chạy).
- SynthID còn trong ảnh sau khi xoá dấu nhìn thấy. **C2PA mất ở ảnh đã sửa** (amend 2026-12-12). Hệ quả cần biết: Meta dựa vào C2PA và IPTC để tự gắn nhãn "AI info", nên ảnh quảng cáo đã xoá dấu và mất C2PA gần như chắc sẽ không được Meta tự gắn nhãn. Việc có phải tự khai hay ghi chú nội dung AI khi đăng Meta là quyết định của Bắp Đại Ca, ngoài phạm vi spec.

## 6. Câu hỏi còn mở (chốt khi plan hoặc ADR)
- Ngôn ngữ cài đặt (TypeScript đề xuất) và thư viện PNG: ADR (`WMK-11`).
- Điểm gắn trong quy trình: ngay sau khi Flow tải ảnh về (đề xuất) hay trong `/files/approve-round`. Đề xuất sau tải về để ảnh duyệt cũng sạch.
- Giữ ảnh gốc ở đâu (`original\` cạnh ảnh hay thư mục riêng) và giữ bao lâu.
- Đã chốt: không làm lại SKU cũ, chỉ ảnh sinh từ nay (Bắp Đại Ca, 2026-12-11).
- Cần thêm ảnh nền đen/trắng nào: viên "AI" (khi gặp lại), và một cặp từ Nano Banana 3 nếu hình dấu khác (chưa kiểm).
- Ảnh tham chiếu đo (`D:\camflow\inbox\_watermark_ref\`) cần giữ lại để đo lại về sau; chuyển sang `D:\camflow\flow\` hay giữ nguyên.

## 7. Change log
- 2026-12-12 (amend, Bắp Đại Ca chốt qua `/bap-review`): (1) ảnh đã sửa mất khối C2PA và khối phụ, ảnh không sửa giữ nguyên; ghi hệ quả với nhãn AI info của Meta; sửa mục Out of scope, mục 5 và `WMK-9`. (2) Tập nhãn `WMK-8` gồm 42 ảnh, có 2 nhãn đính chính sau khi xem ảnh phóng to (ảnh H0421 `image_6` là có dấu sao; ảnh nguồn H0414 `主图_01` là sạch) và Bắp Đại Ca đã xác nhận cả hai; số đo cuối: xoá nhầm ảnh sạch 0, bỏ sót 1 trên 27 ảnh có dấu sao (ảnh nguồn upscale `k` = 1,72); dải độ mạnh `STRONG_*` được chỉnh trên chính tập này, chưa có tập kiểm riêng. Chi tiết: `docs/runbook/watermark.md`.
- 2026-12-11: duyệt, chốt: viên "AI" chỉ nhận ra và gắn cờ; giữ ảnh gốc; không làm lại SKU cũ; có công tắc; ngưỡng 2 mức xám và 2 giây/ảnh chấp nhận. Việc Bắp Đại Ca xem tay tập ảnh có nhãn (`WMK-8`): MeoHuHong hướng dẫn khi tới bước đó.
- 2026-12-11: created (Bắp Đại Ca: phải xoá thật, không làm mờ, không chèn icon; không thể chọn loại dấu chủ động; ảnh 1:1; Nano Banana 3 xuất 2048, Nano Banana 2.1 xuất 1024; hiện chỉ gặp dấu sao).
