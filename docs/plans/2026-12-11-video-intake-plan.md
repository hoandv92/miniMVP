# Implementation Plan: Chuyển video `SKU_NN` sang thư mục `video` lúc intake
- **Spec:** `docs/specs/2026-12-11-video-intake.md` (`VIN-1..9`)
- **Branch:** `feat/video-intake`
- **Baseline:** `python .hooks/kit.py check` ĐẠT (quick, 2026-12-11) trên `feat/video-intake` tách từ `main` `3953c14`.

## Ghi chú thiết kế (chốt khi plan)
- **Luật tên là luật cứng** nên nằm ở `host_bridge/src/logic/` (hàm thuần, có test), theo luật dự án. `files/intake.ts` chỉ gọi luật rồi đổi tên file.
- **Đuôi:** hằng mới `INTAKE_VIDEO_EXTENSION = ".mp4"` trong file luật. Không đụng `VIDEO_EXTENSIONS` của `files/videos.ts` (`.mp4`, `.mov`) và của `files/intake.ts` (dùng phân loại `source_files`), để `VID-1` không đổi.
- **Thư mục đích:** dùng hằng `VIDEO_DIR` và `SOURCE_DIR` có sẵn ở `files/videos.ts`.
- **Không ghi đè:** `rename` của Node trên Windows **ghi đè** file đích, nên phải kiểm `video\<tên>` có chưa trước khi đổi tên. `00_source` và `video\` cùng nằm trong `sku\<SKU>\`, nên luôn là đổi tên trong một ổ đĩa (không chép).
- **File bị khoá (`VIN-7`):** intake **không thất bại** vì một video không chuyển được. Thư mục SKU đã chuyển xong lúc đó; nếu báo lỗi, n8n không ghi dòng SKU và `/intake` lần hai bị chặn `SKU_EXISTS`. Nên file đó vào `videos_skipped` với lý do tiếng Việt nêu tên file và mã lỗi, các file khác vẫn chuyển, không file nào bị xoá. Cách hiểu này thoả `VIN-7` ("báo nêu file nào, liệt kê file đã chuyển, không đụng file khác").
- **Dòng Telegram (`VIN-9`):** host_bridge dựng sẵn câu (`videos_note_vi`, `null` khi không có gì), vì Node Code của n8n chỉ đổi dạng dữ liệu. n8n chỉ nối câu đó vào tin "⏳ Đã nhận …" (`ack_text` ở node `Verify product info` của `sku_intake`).
- **`VID-1` khi `video\` có nhiều file:** `pickVideo` (`logic/video.ts`) **hỏi Bắp Đại Ca chọn** bằng nút (tối đa `VIDEO_CHOICE_MAX`); spec không đổi luật này. (Dòng "lấy file mới nhất" trong `host_bridge_api.md` mục `find-video` lệch với mã; không sửa trong nhánh này.)

## Tasks

### [x] Task 1: Luật tên video intake và câu báo
- **Criteria:** `VIN-2`, `VIN-5` (thứ tự, lý do), `VIN-9` (nội dung câu)
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/video-intake.ts`, `host_bridge/test/logic-video-intake.test.ts`
- **Config / constants:** `INTAKE_VIDEO_EXTENSION = ".mp4"`; enum `VideoSkipReason` (`BadName`, `NotMp4`, `AlreadyInVideo`, `MoveFailed`) với câu tiếng Việt cho từng lý do; mẫu tên dựng từ mã SKU (thoát ký tự regex), không viết cứng.
- **Red / verification step:** test bảng cho `planIntakeVideos(sku, names)`: hợp lệ `GF393_01.mp4`, `GF393_12.MP4`, `gf393_03.mp4`; không hợp lệ `GF393_1.mp4`, `GF393-01.mp4`, `GF393_01_final.mp4`, `H0422_01.mp4`, `GF393_01.mov` (lý do "chỉ nhận .mp4"), `GF393_01.avi`; file không phải video (`a.jpg`, `product_info.txt`) không có trong kết quả (không phải "bỏ qua"); kết quả `move` theo thứ tự `NN` tăng dần (`GF393_10` sau `GF393_02`). Test `videoIntakeNote(moved, skipped)`: rỗng cả hai → `null`; có chuyển và có bỏ qua → một dòng tiếng Việt nêu số đã chuyển và từng file bỏ qua kèm lý do.
- **Green implementation:** hàm thuần trả `{ move: string[], skip: {file, reason}[] }`; chỉ các file có đuôi video (dùng danh sách đuôi video của intake để nhận diện "là video") mới có thể vào `skip`; hàm câu báo thuần.
- **How to see:** không nhìn thấy được (luật thuần); `npm --prefix host_bridge test` có test `logic-video-intake` đạt.
- **Planned commit:** `feat(logic): name rule for SKU_NN videos taken in at intake`

### [x] Task 2: Intake chuyển video sang `video\` và trả kết quả
- **Criteria:** `VIN-1`, `VIN-3`, `VIN-4`, `VIN-5`, `VIN-7`, `VIN-8`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/intake.ts`, `host_bridge/test/files.test.ts` (hoặc file test intake hiện có), `docs/contracts/host_bridge_api.md`
- **Config / constants:** `VIDEO_DIR`, `SOURCE_DIR` từ `files/videos.ts`; `IntakeFs` thêm phép kiểm tồn tại / đổi tên file để test giả lập file bị khoá.
- **Red / verification step:** test thư mục tạm: (a) inbox có `GF393_01.mp4`, `GF393_02.mp4`, ảnh, `product_info.txt`, thư mục con `x/GF393_03.mp4` → sau intake hai file đầu ở `video\` (SHA-256 không đổi), `00_source` còn ảnh, `product_info.txt` và `x/GF393_03.mp4` nguyên chỗ; `videos_moved = ["GF393_01.mp4","GF393_02.mp4"]`. (b) tên sai và `.mov` ở nguyên `00_source`, nằm trong `videos_skipped`. (c) tạo sẵn `video\GF393_01.mp4` khác nội dung bằng cách giả lập (hook đổi tên giữa chừng hoặc fs giả) → file đích không đổi, file nguồn còn ở `00_source`, lý do `AlreadyInVideo`. (d) fs giả ném `EBUSY` cho `GF393_02.mp4` → intake vẫn trả `200`, `GF393_01.mp4` đã chuyển, `GF393_02.mp4` còn ở `00_source` với lý do `MoveFailed` nêu mã lỗi. (e) SKU không có video → `videos_moved: []`, `videos_skipped: []`, `videos_note_vi: null`. Test cũ của intake vẫn đạt không sửa.
- **Green implementation:** sau khi tạo các thư mục con, đọc tên file ngay trong `00_source` (không đệ quy), gọi `planIntakeVideos`, với mỗi file `move`: kiểm đích chưa có rồi đổi tên; lỗi thì vào `skip`. Sau đó mới `listFiles(sourceDir)` như cũ. `IntakeResult` thêm `videos_moved`, `videos_skipped`, `videos_note_vi`. Sửa mục `POST /files/intake` trong `host_bridge_api.md` (luật tên, chỉ `.mp4`, không ghi đè, ba trường mới) cùng commit.
- **How to see:** sau khi khởi động lại host_bridge: bỏ `GF393_01.mp4` vào `D:\camflow\inbox\<SKU thử>\` rồi `/intake <SKU thử>` → file nằm ở `D:\camflow\sku\<SKU thử>\video\`, không còn ở `00_source`.
- **Planned commit:** `feat(files): intake moves SKU_NN mp4 videos into the video folder`

### [x] Task 3: `VID-1` thấy video vừa chuyển, không đổi hành vi cũ
- **Criteria:** `VIN-6`
- **Tier:** light
- **Check:** TDD
- **Files:** `host_bridge/test/video.test.ts` (hoặc file test `find-video` hiện có)
- **Config / constants:** không.
- **Red / verification step:** test mới: intake một SKU thử có `GF393_01.mp4` → `listSkuVideos` trả file đó trong `video`, `POST /files/find-video` trả `found` với `path: "video/GF393_01.mp4"`. Không sửa test cũ nào của `VID-1`; `git diff` không có dòng nào đổi trong `files/videos.ts`.
- **Green implementation:** chỉ thêm test (mã đã có từ Task 2). Nếu test đỏ thì dừng và báo, không sửa `videos.ts`.
- **How to see:** không nhìn thấy được; `npm --prefix host_bridge test` có test mới đạt và `git diff main -- host_bridge/src/files/videos.ts` rỗng.
- **Planned commit:** `test(files): find-video picks up a video moved in at intake`

### [ ] Task 4: Tin Telegram `/intake` báo video đã chuyển và bỏ qua
- **Criteria:** `VIN-9`
- **Tier:** standard
- **Check:** TDD (test workflow trong `n8n/scripts/test/workflows.test.mjs`) và Verify (đẩy workflow, chạy thật)
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** không.
- **Red / verification step:** test workflow: node `Verify intake` mang `videos_note_vi` từ phản hồi host_bridge đi tiếp; node `Verify product info` nối `videos_note_vi` vào `ack_text` (một dòng mới) khi khác `null`, không nối khi `null` hoặc khi `is_retry` (không đi qua intake). Lần theo đường `Verify intake → Insert SKU row → Prepare info check → Check product info text → … → Verify product info` để biết trường có được giữ không (node Data Table có thể làm rơi trường: khi đó đọc bằng `$('Verify intake')`).
- **Green implementation:** sửa hai node Code chỉ để chuyển và nối chuỗi (không có luật trong n8n). Đẩy workflow lên n8n bằng `n8n/scripts/push.mjs`, `pull` lại để file trong repo khớp, commit cùng task.
- **How to see:** Telegram: bỏ `<SKU thử>_01.mp4` và `<SKU thử>_1.mp4` vào inbox, gõ `/intake <SKU thử>` → tin "⏳ Đã nhận …" có thêm một dòng "Đã chuyển 1 video sang video; bỏ qua 1: <SKU thử>_1.mp4 sai tên". SKU không có video thì tin như cũ.
- **Planned commit:** `feat(n8n): intake reply reports the videos moved and skipped`

## Thứ tự và kiểm cuối
- Task 1 → 2 → 3 → 4. Sau Task 4: `python .hooks/kit.py check --full`, khởi động lại host_bridge, chạy thật một `/intake` có video (Bắp Đại Ca xem tin và thư mục), rồi `/bap-ship`.
- Ba spec mới (`VIN`, `NOUP`, `WMK`) và `STATE.md` đi cùng nhánh này trong một commit tài liệu đầu tiên; `NOUP` và `WMK` plan sau khi nhánh này gộp.
