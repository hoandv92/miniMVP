# 0009 — Tải video lên Page: không dùng `file_url`; Resumable (C) hỏng ở cổng thật, đang dùng tải từng khúc `upload_phase` (D)
- **Date:** 2026-11-26
- **Status:** `ACCEPTED` (phần "không dùng `file_url`"); phương án C đã được **thay bằng D** ngày 2026-11-27, xem mục Update ở cuối

## Context
P5 phải tải video sản phẩm (vài trăm MB; video gửi qua Telegram ≤ 20 MB) lên 4 fanpage rồi đăng bài kèm `post_km`. File nằm ở `D:\camflow`, host_bridge chỉ nghe ở loopback và n8n gọi qua `host.docker.internal` (quyết định 0007), nên máy chủ Meta không tải được file theo URL. Tài liệu Meta Graph `v27.0` (tra 2026-11-26, xem `launch_meta_pancake.md` mục "Đã kiểm") có ba cách: `file_url`, `source` gửi một lần, và Resumable Upload API (`/<APP_ID>/uploads` → handle `h` → `POST /<PAGE_ID>/videos` với `fbuploader_video_file_chunk`). Trang tham chiếu còn giữ cách tải nhiều phần cũ `upload_phase` = `start` / `transfer` / `finish`.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. `file_url` | Một lệnh, n8n không phải gửi byte | Meta cần URL truy cập được từ Internet; phải mở host_bridge ra ngoài, trái quyết định 0007 và luật "không mở ra Internet" |
| B. `source` multipart một lần | Một lệnh; trang tham chiếu còn ghi | Hướng dẫn hiện hành không còn tả; đứt mạng giữa chừng phải gửi lại cả file; không ghi giới hạn kích thước |
| C. Resumable Upload API rồi `POST /<PAGE_ID>/videos` với handle | Là cách hướng dẫn đăng video lên Page hiện hành tả; nối lại được từ `file_offset`; tách tự nhiên thành hai bước chống trùng `video_upload` (handle) và `post` (mã video) | Thêm một lần gọi; cần `APP_ID`; `file_type` chỉ ghi `video/mp4`; bước tải đòi token người dùng trong header (chưa rõ token System User có được nhận không) |
| D. Tải nhiều phần `upload_phase` trên `/{page-id}/videos` | Không cần `APP_ID`; chia phần theo `start_offset` | Hướng dẫn hiện hành không tả, chỉ còn trong bảng tham số; nhiều lệnh hơn |

## Decision
C. Đây là cách duy nhất hướng dẫn Meta hiện hành tả cho video Page, và nó nối lại được khi đứt mạng, đúng nhu cầu của bước `lookup`. D là phương án dự phòng nếu cổng thật cho thấy token System User không dùng được ở `/<APP_ID>/uploads`.

## Consequences
- Task 7: `POST /files/read-video` trả byte của file từ một `offset` tới hết file (offset mặc định 0), để n8n gửi cả file hoặc gửi tiếp từ `file_offset` Meta trả về. Không cần chia phần cố định.
- Task 8: workflow cần `APP_ID` của app Meta (giá trị không phải secret, nhưng chưa có trong `settings`); Page token lấy qua `GET /me/accounts` bằng token System User trong credential n8n.
- `.mov`: Resumable Upload API chỉ ghi `video/mp4`. Cần Bắp Đại Ca quyết: chỉ nhận `.mp4` khi đăng, hay thử `.mov` ở cổng thật.
- Kiểm lại ở cổng thật (Task 10): token System User ở bước tải, host `graph.facebook.com` so với `graph-video.facebook.com`, `message` của bài có bằng `description` không. Nếu C hỏng ở bước tải thì đổi sang D bằng một quyết định mới.

## Update 2026-11-27 — C hỏng ở cổng thật, đổi sang D
- **Chuyện gì xảy ra.** Lượt thật đầu tiên (`GF393_03.mp4`, 44.916.599 byte): `POST /<APP_ID>/uploads` rồi một `POST /upload:<id>` gửi cả file (header `Authorization` qua credential `meta_system_user`) trả `h` là 45 dòng (~207 ký tự, khoảng một dòng mỗi 1 MB). Đăng với cả chuỗi → `#6000/1363019` "problem uploading your video file"; đăng với dòng cuối → `POST /<PAGE_ID>/videos` nhận nhưng video kết thúc `video_status = error`. Cách C không cho một handle dùng được với file lớn; tài liệu hiện hành không tả handle nhiều dòng. Bước Page token, lệnh đăng và việc hỏi trạng thái thì chạy được.
- **Đổi sang D** (tải nhiều phần `upload_phase` trên `POST /<PAGE_ID>/videos`), như mục Decision đã định cho trường hợp C hỏng. Tra lại tài liệu 2026-11-27 (chi tiết và nguồn: `launch_meta_pancake.md` mục "Đã kiểm", dòng "Tải video nhiều phần trên Page"): `start` (`file_size`) → `{upload_session_id, video_id, start_offset, end_offset}`; `transfer` (`upload_session_id`, `start_offset`, multipart `video_file_chunk`) lặp theo khoảng Meta trả tới khi `start_offset = end_offset`; `finish` (`upload_session_id`). Host `graph.facebook.com` (trang tổng quan Video API ghi `graph-video.facebook.com` đã bị bỏ), nên credential `meta_system_user` không phải sửa.
- **Hệ quả.**
  - Cả ba pha cần Page token, nên nằm trong sub-workflow `meta_page_post` (một lệnh Meta mỗi lần gọi; nó tự đọc phần video qua `POST /files/read-video` có thêm `length`). `launch_runner` không chứa token hay byte video.
  - Chống trùng: `video_upload` = phiên (ghi `done` với `<video_id>:<upload_session_id>` ngay khi `start` trả lời); lỗi hay sập giữa chừng thì nối tiếp phiên đó (phần thăm dò từ byte 0; Meta trả `1363037` kèm khoảng nó cần), không mở phiên mới trừ khi Meta không xếp được phần thăm dò. `post` = `finish`, đăng chính video của phiên, nên gửi lại `finish` sau khi tra `/feed` không thấy không sinh bài thứ hai.
  - Không cần `settings.meta_app_id` nữa (giữ hàng). `.mov` vẫn chờ Bắp Đại Ca quyết.
  - **Chưa rõ**, kiểm ở lượt thật kế tiếp: cỡ phần Meta chọn (host_bridge chặn ở 64 MiB), `finish` có gắn `description` vào bài không, mẫu trả lời của `finish`.
