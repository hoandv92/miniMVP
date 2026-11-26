# 0009 — Tải video lên Page bằng Resumable Upload API, không dùng `file_url`
- **Date:** 2026-11-26
- **Status:** `ACCEPTED`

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
