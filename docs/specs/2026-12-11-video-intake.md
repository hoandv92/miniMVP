# Feature Spec: Chuyển video `SKU_NN` sang thư mục `video` lúc intake
- **Spec ID:** `VIN`
- **Date:** 2026-12-11
- **Status:** `APPROVED` (Bắp Đại Ca duyệt 2026-12-11; plan `docs/plans/2026-12-11-video-intake-plan.md`)

## 1. Goal & scope (YAGNI)
- **Problem:** Bắp Đại Ca bỏ video của SKU vào `inbox\<SKU>\` cùng ảnh nguồn. Hiện video nằm lẫn trong `00_source` và `VID-1` chỉ nhận video ở đó khi **có đúng một file**. Muốn có nhiều video cho một SKU thì phải chép tay vào `video\`.
- **In scope (MVP):**
  - Lúc `/intake <SKU>`, sau khi thư mục `inbox\<SKU>` đã chuyển thành `sku\<SKU>\00_source`, mọi file video có tên đúng cú pháp `<SKU>_<NN>` (NN là số thứ tự hai chữ số trở lên: `01`, `02`, `03`...) được **chuyển** sang `sku\<SKU>\video\`, giữ nguyên tên.
  - Kết quả intake báo rõ file nào đã chuyển và file video nào bị bỏ qua vì sai tên.
- **Out of scope:**
  - Video **không gắn với bài**. Cách bài chọn video (`VID-1`: `video\` → `00_source\` đúng một file → Telegram ≤ 20 MB → `waiting_video`) **giữ nguyên, không sửa mã nào của nó**.
  - Không đổi tên file, không chuyển mã video, không kiểm nội dung video (việc `ffprobe` trước khi tải lên là việc P5 riêng).
  - Không quét lại lúc `/retry` hay lúc đăng; chỉ lúc intake.
  - Không sửa video đã có trong SKU cũ.

## 2. Business rules & configuration
- **Cú pháp tên (quyết định bởi code, hàm thuần có test):** phần tên không đuôi khớp `^<SKU>_(\d{2,})$`, `<SKU>` là mã SKU của lần intake này, **không phân biệt hoa thường** (Windows không phân biệt, `a0123_01.mp4` vẫn là SKU `A0123`). **Chỉ đuôi `.mp4`** (không phân biệt hoa thường; Bắp Đại Ca chốt 2026-12-11, `.mov` không nhận vì đã bị từ chối khi chạy thật). Dùng một hằng có tên riêng cho đuôi này, không dùng `VIDEO_EXTENSIONS` (có cả `.mov`) để `VID-1` không đổi.
- **Vị trí quét:** chỉ ngay trong `00_source` (không vào thư mục con). Sau khi chuyển, `00_source` không còn các file đó.
- **Trùng tên đích:** nếu `video\<tên>` đã có thì **không ghi đè**, file giữ nguyên ở `00_source` và nằm trong danh sách "bỏ qua" kèm lý do `đã có trong video` (Bắp Đại Ca chốt: không ghi đè, báo lại).
- **Tên sai cú pháp** (`GF393_1.mp4` một chữ số, `GF393-01.mp4`, `OTHER_01.mp4`, `GF393_01_final.mp4`): file **giữ nguyên ở `00_source`**, nằm trong danh sách "bỏ qua" kèm lý do, **không** coi là lỗi intake.
- **Thứ tự và đứt quãng:** số `NN` không cần liên tục (có `01` và `03` vẫn chuyển cả hai); intake không đọc ý nghĩa của số.
- **Ảnh hưởng lên `VID-1`:** nếu `00_source` chỉ có đúng một video và tên đúng cú pháp thì video đó sang `video\`, và `VID-1` tìm ra nó ở bước `video\` (kết quả như cũ). Video không đúng cú pháp vẫn nằm ở `00_source` và `VID-1` xử lý như cũ.
- **Secrets / infrastructure mới:** không có.
- **Tham số chỉnh được:** không có.
- **Hằng / enum:** tên thư mục `video` và `00_source` dùng hằng có sẵn (`VIDEO_DIR`, `SOURCE_DIR`); cú pháp dựng từ mã SKU, không viết cứng.

## 3. Database & interfaces
- **Schema changes:** `None`.
- **Module:** hàm thuần mới trong `host_bridge/src/files/` (chọn video hợp cú pháp từ danh sách tên file; tên và vị trí chốt ở plan), gọi từ `intakeSku` (`files/intake.ts`) sau khi chuyển `00_source` và tạo `video\`, trước khi liệt kê file nguồn.
- **Hợp đồng:** phản hồi `POST /files/intake` (xem `docs/contracts/host_bridge_api.md`) thêm hai trường `videos_moved: string[]` và `videos_skipped: [{file, reason}]`. Sửa file hợp đồng trong cùng commit. Trường mới chỉ thêm, không đổi trường cũ.
- **External services:** không có. Test dùng thư mục tạm.

## 4. Acceptance criteria
- [x] `VIN-1` `/intake GF393` với `inbox\GF393\GF393_01.mp4` và `GF393_02.mp4`: sau intake cả hai nằm ở `sku\GF393\video\`, không còn ở `00_source`, nội dung không đổi (so SHA-256 trước và sau).
- [x] `VIN-2` Hàm so tên đúng khi: `GF393_01.mp4`, `GF393_12.MP4`, `gf393_03.mp4` (chữ thường) đều hợp cú pháp; `GF393_1.mp4`, `GF393-01.mp4`, `GF393_01_final.mp4`, `H0422_01.mp4` (SKU khác), `GF393_01.mov`, `GF393_01.avi` đều không. Có test bảng.
- [x] `VIN-3` File không hợp cú pháp (kể cả ảnh, `product_info.txt`) và thư mục con của `00_source` **không bị đụng**; vẫn nằm đúng chỗ như trước.
- [x] `VIN-4` Trùng tên đích: `video\GF393_01.mp4` đã có thì file ở `00_source` giữ nguyên, file đích không đổi, và có trong `videos_skipped` với lý do. Intake vẫn thành công.
- [x] `VIN-5` Phản hồi intake có `videos_moved` (danh sách tên đã chuyển, theo thứ tự `NN`) và `videos_skipped` (file video sai tên hoặc trùng, kèm lý do tiếng Việt). SKU không có video thì cả hai là mảng rỗng.
- [x] `VIN-6` `VID-1` không đổi: test hiện có của `files/videos.ts` và của việc chọn video chạy xanh không sửa một dòng; thêm một test cho SKU có `video\GF393_01.mp4` vừa chuyển để `listSkuVideos` thấy file đó.
- [x] `VIN-7` Không có SKU nào bị hỏng nửa chừng: một video không chuyển được (file bị khoá) hay thư mục không đọc được **không làm intake thất bại** (SKU đã chuyển xong, báo lỗi sẽ chặn `/intake` lại). Intake trả `200`, file đó nằm trong `videos_skipped` với lý do `move_failed` và mã lỗi, các file khác vẫn chuyển, không xoá hay đổi tên file nào khác.
- [x] `VIN-8` Hợp đồng `docs/contracts/host_bridge_api.md` ghi hai trường mới trong cùng commit với mã.
- [x] `VIN-9` Tin Telegram trả lời `/intake` có một dòng tiếng Việt khi `videos_moved` hoặc `videos_skipped` khác rỗng (ví dụ "Đã chuyển 2 video sang video; bỏ qua 1: GF393_1.mp4 sai tên"); không có dòng này khi cả hai rỗng.

## 5. Edge cases
- `00_source` có đúng một video tên sai cú pháp: ở nguyên chỗ, `VID-1` vẫn nhận theo luật "đúng một file".
- `GF393_01.mov` không hợp cú pháp (chỉ nhận `.mp4`): ở nguyên `00_source`, vào danh sách bỏ qua kèm lý do `chỉ nhận .mp4`.
- Video rất lớn: chuyển trong cùng ổ đĩa là đổi tên thư mục, không chép; nếu khác ổ thì chép rồi xoá. (Hiện `inbox` và `sku` cùng `D:\camflow`.)
- `/intake` chạy lại cho SKU đã dùng: bị chặn như cũ (`RP-5`); không áp dụng spec này.
- Tên có dấu hay khoảng trắng: không hợp cú pháp, đi vào danh sách bỏ qua.

## 6. Câu hỏi còn mở
- Không còn. Bắp Đại Ca đã chốt cú pháp, đuôi `.mp4`, không ghi đè, có dòng Telegram (2026-12-11).

## 7. Change log
- 2026-12-11: duyệt, chốt: chỉ `.mp4`; trùng tên không ghi đè và báo lại; có dòng Telegram (`VIN-9`).
- 2026-12-11: created (Bắp Đại Ca: video không gắn bài; chỉ kiểm cú pháp và chuyển file; cơ chế bài chọn video giữ như `VID-1`).
