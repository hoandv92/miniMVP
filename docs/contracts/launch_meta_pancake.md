# Hợp đồng: lên sóng (Meta + Pancake)

**Quan trọng:** tài liệu này chỉ nêu *việc gì, theo thứ tự nào, với luật nào*. Tên endpoint, trường và giá trị enum chính xác của Meta Graph / Marketing API và Pancake API **phải tra lại ở tài liệu bản hiện hành** (Meta) hoặc từ lệnh mẫu của Bắp Đại Ca (Pancake). Kết quả tra ghi vào mục "Đã kiểm" cuối file, trong task contract check, trước khi viết workflow gọi thật. Không đoán.

## Thứ tự cho mỗi `(sku, fanpage)` khi tới ô giờ (LCH-1, ADS-1, PCK-1)
Mỗi bước theo quy tắc chống trùng trong `data_tables.md`. Lỗi ở bước nào thì dừng ở bước đó, SKU `blocked`; `/retry` chạy tiếp từ bước lỗi.

1. `video_upload`: tải video lên trang. File lớn có thể phải tải nhiều phần; chờ Meta xử lý xong.
2. `post`: đăng bài với nội dung `post_km` đã điền và kiểm. Lưu `post_id` vào `post_history` cùng câu mở đầu.
3. `message_template`: tìm mẫu tin nhắn tên = SKU trên trang; có thì dùng, chưa có thì tạo (lời chào + một nút câu hỏi mang SKU) (AD-3).
4. `campaign`: tìm camp theo tên `SKU | PAGE | Mess` trong tài khoản quảng cáo mặc định của fanpage; chưa có thì tạo.
5. `adset`: tên `SKU | PAGE | Mess | DDMMYY | SKU_NN` (`NN` = 01 cho lần đầu, tăng khi `/relaunch`). Ngân sách từ `budget_vnd` hoặc `settings.budget_vnd_default`, **qua `/logic/check-budget` với `budget_vnd_cap`**. Đối tượng và vị trí theo bảng mặc định.
6. `ad`: dùng chính bài đã đăng, nút Gửi tin nhắn, đích Messenger, mẫu tin nhắn ở bước 3.
7. `pancake_photos` + `pancake_quick_reply`: chỉ ở lần lên sóng đầu của SKU trên fanpage đó.
8. Ghi `launch.json` vào `04_launch\`, đổi `schedule_slots.state = used`, SKU `live`, báo Telegram.

Camp chạy ngay khi tạo (AD-4). Không đặt lịch trong trình quản lý quảng cáo.

## Thông số quảng cáo mặc định (spec cam-flow, mục 6.9)
| Thông số | Giá trị |
| --- | --- |
| Mục tiêu chiến dịch | Tương tác; đấu giá; ngân sách đặt ở nhóm quảng cáo |
| Mục tiêu hiệu quả | Tối đa khách hàng tiềm năng qua tin nhắn |
| Ngân sách | 222.222 ₫ mỗi ngày (theo múi giờ tài khoản quảng cáo) |
| Đối tượng | Campuchia, tuổi theo brief (mặc định 18–40), giới tính theo brief |
| Vị trí | Chọn tay: Facebook Feed và ba vị trí Reels; không Instagram |
| Giá thầu, phân bổ | Số lượng cao nhất; 7 ngày sau nhấp, 1 ngày sau xem |
| Tài khoản quảng cáo | Tài khoản mặc định của fanpage (`fanpages.json`) |

## Chế độ giả (`meta_dry_run`, `pancake_dry_run`)
Khi `true`: workflow chạy đủ các bước, nhưng thay lệnh gọi thật bằng việc ghi tham số định gửi vào `04_launch\dry_run_<thời điểm>.json`, đánh `outbound_actions.state = done` với `external_id = "DRY_RUN"`. Mặc định `true` cho tới khi Bắp Đại Ca xem file dry run và đồng ý.

## Pancake `/SKU` (PCK-1)
- Trước khi tạo: tìm mẫu có phím tắt = SKU trên fanpage. Có (dù do ai tạo) thì dừng, báo Telegram, **không ghi đè**.
- Phần 1: 5–6 ảnh đầu của `02_images\approved\`, tải lên kho ảnh Pancake trước.
- Phần 2: `intro_km`. Phần 3: `offer_km` đã điền.
- Gắn thẻ TEST. Sau khi đẩy, hệ thống không sửa mẫu nữa. Đổi thẻ khi win/failed là việc của Bắp Đại Ca trên Pancake.
- Không làm mẫu `/fbSKU`. Không đụng phím tắt một ký tự.

## Báo cáo (RPT-1)
- Lấy số liệu Meta của ngày hôm trước (đủ chốt) theo tên camp, cộng theo SKU trên mọi fanpage.
- Cột: Ngày, Tháng, Năm, Tên camp (= SKU), Số tiền chi tiêu (VND), Số tin nhắn, Số đơn, Số lượng. Ghi 6 cột đầu; **không bao giờ ghi** Số đơn, Số lượng.
- Kiểm dòng tiêu đề trước khi ghi; khác thì dừng và báo. Chỉ thêm dòng; khóa `report_row` = `SKU:date`.

## Đã kiểm (điền trong task contract check)
Tra tài liệu Meta Graph bản hiện hành. Chỗ nào ghi **chưa rõ** thì phải kiểm lại ở cổng dry run hoặc cổng thật trước khi dựa vào.

| Mục | Endpoint | Trường / kết quả tra | Nguồn | Ngày tra |
| --- | --- | --- | --- | --- |
| Múi giờ tài khoản quảng cáo | | | | |
| Phiên bản Graph API | — | Bản mới nhất `v27.0` (ra 2026-11-04, chưa có ngày hết hạn). Mọi ví dụ ở các trang dưới đây dùng `v27.0`. Workflow ghim `v27.0` trong URL. | https://developers.facebook.com/docs/graph-api/changelog | 2026-11-26 |
| Tải video lên trang (P5 bước 1 `video_upload`) | `POST https://graph.facebook.com/v27.0/<APP_ID>/uploads`, rồi `POST https://graph.facebook.com/v27.0/upload:<UPLOAD_SESSION_ID>`; nối lại: `GET /upload:<UPLOAD_SESSION_ID>` | Hướng dẫn đăng video lên Page hiện hành chỉ tả **Resumable Upload API**. Bước 1 gửi `file_name`, `file_length` (byte), `file_type`; `file_type` nhận `application/pdf`, `image/jpeg`, `image/jpg`, `image/png`, `video/mp4` (**không có** `video/quicktime`). Trả `id` dạng `upload:<UPLOAD_SESSION_ID>`. Bước 2: header `Authorization: OAuth <token người dùng>`, header `file_offset: 0`, thân là byte của file; trả `h` (file handle). Đứt giữa chừng: `GET` cùng địa chỉ trả `file_offset`, gửi lại `POST` từ offset đó. Trang tham chiếu `POST /{page-id}/videos` vẫn có cách cũ: `file_url` ("Accessible URL", không dùng cùng `upload_phase`), `source` (file dạng form data), và tải nhiều phần `upload_phase` = `start` / `transfer` / `finish` / `cancel` với `upload_session_id`, `start_offset`, `file_size`, `video_file_chunk`. Meta không tới được `host.docker.internal`, nên `file_url` không dùng được (quyết định 0009). | https://developers.facebook.com/documentation/video-api/guides/publishing ; https://developers.facebook.com/documentation/video-api/graph-api/guides/upload ; https://developers.facebook.com/docs/graph-api/reference/page/videos/ | 2026-11-26 |
| Giới hạn video | — | Trang mã lỗi Video API: tối đa 2 GB (`1363023`), tối đa 40 phút (`1363026`), tối thiểu 1 KB (`1363022`), tối thiểu 1 giây (`1363025`). Trang tham chiếu `/{page-id}/videos` không ghi giới hạn; `VideoUploadLimits` có `length`, `size` nhưng không ghi đơn vị, không ghi node nào trả: **chưa rõ** giới hạn riêng của từng cách tải. Video vài trăm MB và video Telegram ≤ 20 MB nằm trong 2 GB. | https://developers.facebook.com/documentation/video-api/reference/error-codes ; https://developers.facebook.com/docs/graph-api/reference/video-upload-limits/ | 2026-11-26 |
| Chờ Meta xử lý video | `GET https://graph.facebook.com/v27.0/<VIDEO_ID>?fields=status` | Trang tham chiếu `VideoStatus`: `video_status` = `ready` (đã tải, mã hóa, có ảnh bìa) \| `processing` \| `error`; `processing_progress` 0–100. Trang Reels (cùng Video API) liệt kê thêm `expired`, `uploading`, `upload_failed`, `upload_complete` và các pha `uploading_phase` (`bytes_transfered`), `processing_phase`, `publishing_phase` (`publish_status` = `draft` / `error` / `published` / `scheduled`; `publish_time` là UNIX timestamp); `status` của mỗi pha = `not_started` / `in_progress` / `completed` / `error`. **Chưa rõ** video Page thường có đủ các pha này không. Cách dùng tạm: hỏi định kỳ tới khi `video_status = ready`; `error`, `upload_failed`, `expired` → `failed`. | https://developers.facebook.com/docs/graph-api/reference/video-status ; https://developers.facebook.com/documentation/video-api/guides/reels-publishing | 2026-11-26 |
| Đăng bài kèm video (P5 bước 2 `post`) | `POST https://graph.facebook.com/v27.0/<PAGE_ID>/videos` (hướng dẫn ghi host `graph-video.facebook.com`; trang tổng quan nói host đó đã cũ, dùng `graph.facebook.com`) | Bài đăng là **chính lệnh tạo video trên Page**, không phải một bài `/feed` riêng (hướng dẫn Pages API bảo đăng video thì sang Video API). Tham số: `access_token` (Page token), `fbuploader_video_file_chunk` = handle `h`, `description` = nội dung bài (`post_km`; UTF-8, có emoji), `title` (tên video, không bắt buộc). `published` mặc định `true` = bài lên ngay; `false` = video không có bài trên dòng thời gian (không lùi ngày được). Trả `id` = mã video, không phải mã bài. Trường `object_id` của Post là mã ảnh/video đính kèm, nên mã bài tìm qua `/feed` (dòng "Tìm lại bài"). **Chưa rõ** Video node có trường `post_id` không: trang Video bản `v27.0` không liệt kê. | https://developers.facebook.com/documentation/video-api/guides/publishing ; https://developers.facebook.com/documentation/video-api/overview ; https://developers.facebook.com/docs/graph-api/reference/page/videos/ ; https://developers.facebook.com/docs/pages-api/posts ; https://developers.facebook.com/docs/graph-api/reference/post/ | 2026-11-26 |
| Lịch đăng của Meta | `scheduled_publish_time` trên `POST /{page-id}/videos` | Video Page: `published=false` + `scheduled_publish_time` (int64), cách lúc gọi từ 10 phút đến 6 tháng. Bài `/feed`: 10 phút–75 ngày (trang tham chiếu) hoặc 10 phút–30 ngày (hướng dẫn Pages API); hai trang lệch nhau. Hệ thống **không dùng** lịch của Meta: n8n gọi đúng giờ ô với `published=true`, vì "Đăng ngay" và đăng bù có thể cách dưới 10 phút, còn chống trùng và đăng bù đã do `schedule_slots`, `outbound_actions` lo. | https://developers.facebook.com/docs/graph-api/reference/page/videos/ ; https://developers.facebook.com/docs/graph-api/reference/page/feed/ ; https://developers.facebook.com/docs/pages-api/posts | 2026-11-26 |
| Tìm lại bài sau khi đứt (bước `lookup`) | `GET https://graph.facebook.com/v27.0/<PAGE_ID>/feed?fields=id,message,created_time,object_id,is_published&since=<unix>&until=<unix>&limit=100`; phụ: `GET /<PAGE_ID>/videos` | `/feed` trả cả bài đã và chưa đăng (`is_published`), tối đa 100 bài mỗi lần; liệt kê bài có video thì người gọi phải là admin Page. `since` / `until` nhận UNIX timestamp hoặc chuỗi `strtotime`; nên đặt cả hai; đi theo `paging.next` tới khi hết. Khớp bài: `object_id` = mã video nếu đã có, nếu không thì `message` = `post_km` và `created_time` từ lúc ghi `started` tới bây giờ. `GET /<PAGE_ID>/videos` (Page token, việc `MANAGE`, `pages_read_engagement`) trả `id`, `description`, `updated_time`, nhưng trang tham chiếu `page/videos` bản `v27.0` ghi không đọc được ở endpoint này: **chưa rõ**, không dựa vào. **Chưa rõ** `message` của bài có đúng bằng `description` của video không (xem ở cổng thật Task 10). | https://developers.facebook.com/docs/graph-api/reference/page/feed/ ; https://developers.facebook.com/docs/graph-api/results ; https://developers.facebook.com/documentation/video-api/guides/get-videos ; https://developers.facebook.com/docs/graph-api/reference/post/ | 2026-11-26 |
| Quyền và Page token từ System User | `GET https://graph.facebook.com/v27.0/me/accounts?access_token=<SYSTEM_USER_TOKEN>` | Đăng video lên Page: Page token của người làm được việc `CREATE_CONTENT`, cùng `pages_show_list`, `pages_read_engagement`, `pages_manage_posts`. Đọc `/feed`: `pages_read_engagement`, `pages_read_user_content`; trang tham chiếu khuyên dùng token System User để tránh giới hạn gọi. System User có `pages_read_engagement` thì `/me/accounts` trả `access_token` của từng Page được giao. App phải có Standard Access mới tạo được token System User. Trang tổng quan Video API ghi mọi quyền phải qua App Review; hướng dẫn Pages API có thêm `publish_video` "chỉ để đăng video", trang Video API không có: **chưa rõ**. Bước `/<APP_ID>/uploads` đòi **token người dùng** trong header: **chưa rõ** token System User có được nhận không. | https://developers.facebook.com/documentation/video-api/guides/publishing ; https://developers.facebook.com/documentation/video-api/overview ; https://developers.facebook.com/docs/pages-api/posts ; https://developers.facebook.com/docs/graph-api/reference/page/feed/ ; https://developers.facebook.com/docs/business-management-apis/system-users/guides/api-calls ; https://developers.facebook.com/docs/business-management-apis/system-users/install-apps-and-generate-tokens | 2026-11-26 |
| Thời gian và múi giờ trong kết quả | — | `created_time`, `updated_time` kiểu `datetime`; ví dụ của hướng dẫn Pages API là `2019-01-02T18:31:28+0000` (ISO 8601, giờ UTC). Trang tham chiếu Post lại ghi `created_time` "expressed as UNIX timestamp"; hai trang lệch nhau, nên code nhận cả hai dạng. `publish_time` (trạng thái video) và `scheduled_publish_time` là UNIX timestamp (giây). Meta không trả giờ Campuchia: đổi sang `+07:00` (`Asia/Phnom_Penh`) ở host_bridge trước khi ghi `post_history.posted_at`, `schedule_slots.used_at`. | https://developers.facebook.com/docs/pages-api/posts ; https://developers.facebook.com/docs/graph-api/reference/post/ ; https://developers.facebook.com/documentation/video-api/guides/reels-publishing | 2026-11-26 |
| Tạo / tìm mẫu tin nhắn | | | | |
| Tạo camp, nhóm, quảng cáo dùng bài có sẵn, đích Messenger | | | | |
| Lấy số liệu theo ngày | | | | |
| Pancake: tìm phím tắt, tải ảnh, tạo mẫu, gắn thẻ | | | | |

### Ghép với chống trùng (P5)
- `video_upload` = phiên tải lên tới khi có handle `h`; `external_id` = `h`. Đứt giữa chừng: `GET /upload:<UPLOAD_SESSION_ID>` lấy `file_offset` rồi gửi tiếp; phiên hỏng thì tạo phiên mới. Bước này chưa tạo gì trên Page, nên làm lại không sinh bài trùng.
- `post` = `POST /<PAGE_ID>/videos` với handle và `description = post_km`; một lệnh tạo cả video lẫn bài. `external_id` = mã video; sau đó tìm mã bài qua `/feed` (`object_id`) để ghi `post_history.post_id`. `started` không có `external_id` thì tra `/feed` trước rồi mới gọi lại.
- Thứ tự thật khác bước 1 ở đầu file: Meta chỉ có mã video (để hỏi `status`) **sau** lệnh `post`, nên việc chờ xử lý nằm sau `post`, trước khi báo Telegram. Chưa rõ bài có hiện trên Page trước khi `video_status = ready` không.
- Video `.mov`: `file_type` của Resumable Upload API chỉ có `video/mp4`. Chưa rõ Meta có nhận `.mov` không; chờ Bắp Đại Ca quyết.
