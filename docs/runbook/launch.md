# Runbook: đăng bài lên sóng (P5)

Việc P5 làm: chọn video, xếp giờ, rồi tới giờ ô thì tải video và đăng `post_km` lên fanpage. Sau khi đăng, SKU ở `launching`. Camp, nhóm, quảng cáo là P6; Pancake là P7.

## Luồng
1. SKU dịch Khmer xong → `waiting_video`. `video_watch` (mỗi 10 phút, hoặc `/video SKU`) tìm video trong `D:\camflow\sku\<SKU>\video\`.
2. Có đúng một video thì dùng; nhiều video thì hỏi bằng nút `v1`…; chưa có thì chờ (Telegram bot nhận video ≤ 20 MB có chú thích là SKU).
3. Bài luôn đăng ngay, mỗi bài cách nhau `interval_min` phút (3 phút, SCH-2). Bot chỉ hỏi lịch camp: **Camp chạy ngay** hoặc **Camp 0:05 ngày mai** (ghi vào `skus.schedule_mode`). SKU thành `scheduled`, ô ở `schedule_slots` là `reserved`.
   - **Bảng `settings` đang chạy:** `create-tables` chỉ thêm khóa còn thiếu, không ghi đè giá trị có sẵn. Muốn đổi `interval_min` từ `15` sang `3`, Bắp Đại Ca sửa tay dòng `interval_min` trong Data Table `settings` trên giao diện n8n.
4. `launch_runner` chạy mỗi phút. Ô tới hạn thì làm `video_upload` rồi `post` cho từng fanpage, qua `/logic/decide-outbound` (chống trùng). Xong: ô `used`, SKU `launching`, báo Telegram.
5. Lỗi giữa chừng: SKU `blocked`, gõ `/retry SKU`, SKU quay về `scheduled`/`launching` và `launch_runner` làm tiếp từ bước lỗi.

## Chế độ chạy thử (`meta_dry_run = true`, mặc định)
Không gọi Meta. Ghi `D:\camflow\sku\<SKU>\04_launch\dry_run_<thời điểm>.json` (trang, nội dung, video, lệnh định gửi), ghi `outbound_actions` với `external_id = DRY_RUN`, báo Telegram "🧪 CHẠY THỬ". Chỉ Bắp Đại Ca đổi `meta_dry_run` sang `false`.

## Pancake /SKU (P7)
Mục này nói về mẫu trả lời nhanh `/SKU` trên Pancake, làm sau bài đăng đầu tiên của mỗi SKU trên mỗi fanpage.

- **Khi nào làm:** chỉ một lần cho mỗi SKU và fanpage, ngay sau khi bài lượt 01 (`post` NN = 01) được lưu. Bài lượt 02 trở đi và ô camp không làm mẫu này.
- **Tên mẫu:** đúng là SKU viết hoa (ví dụ `/ABC123`). Mẫu có ba tin: tin 1 chỉ có 5–6 ảnh đầu đã duyệt trong `02_images\approved\` (không có chữ), tin 2 là lời giới thiệu `intro_km`, tin 3 là phần ưu đãi `offer_km`. Không làm mẫu `/fbSKU`.
- **Chạy thử** (`pancake_dry_run = true`, mặc định): không gửi gì lên Pancake. Hệ thống ghi file `D:\camflow\sku\<SKU>\04_launch\dry_run_<thời điểm>_pancake.json` để xem trước những gì sẽ gửi. Chỉ Bắp Đại Ca đổi `pancake_dry_run` sang `false`.
- **Phím tắt đã có trên Pancake** (dù do ai tạo): hệ thống dừng bước này, không ghi đè. Bài vẫn xong, tin Telegram có dòng ⚠️. Nhân viên tự xử lý mẫu cũ trên Pancake.
- **Sau khi tạo:** hệ thống không sửa mẫu nữa. Thẻ TEST được gắn tự động (từ 2026-12-10): hệ thống đọc `quick_reply_types` của chính trang đó, lấy mã thẻ tên `TEST` đặt vào `type_id` của mẫu. Trang không có thẻ TEST thì mẫu để trống thẻ và tin báo nhắc gắn tay. Đổi thẻ khi win/failed vẫn làm bằng tay.
- **Khi bước Pancake lỗi:** bài đã đăng rồi nên không đăng lại. Lượt dừng và gửi cảnh báo có gắn mã SKU. Sửa nguyên nhân (credential `pancake_access`, `pancake_page_id` trong `sop/fanpages.json`, thiếu ảnh đã duyệt hoặc thiếu text Khmer), rồi gõ `/retry SKU`. Lệnh này chạy tiếp từ bước Pancake, không đăng lại bài.
- **Credential:** token nằm trong credential `pancake_access` (Query Auth) của n8n. Không ghi token vào file, tin nhắn hay tài liệu nào khác.

## Kết quả cổng chạy thử (Task 9), 2026-11-27
Ba SKU thật, `meta_dry_run = true`. Dùng **Đăng ngay** (ô trong ngày) thay cho "Đăng ngày hôm sau" để xong trong một buổi; luật xếp giờ của hai nút là một (có test đơn vị).

| Phép kiểm | Cách làm | Kết quả |
| --- | --- | --- |
| Xếp giờ 3 SKU | `/video` H018, GM300, H013, bấm Đăng ngay | Ô 9:00 (koko), 9:15 (steelman), 9:30 (koko), đúng thứ tự, `reserved` |
| Xếp giờ "ngày hôm sau" | Lần chọn đầu (sau đó được giải phóng) | Ô 0:05, 0:20, 0:35 ngày 28/11, `reserved` |
| Đăng bù, khoảng cách 15 phút, cảnh báo trễ | Tắt `launch_runner` từ trước 9:00, bật lại lúc 9:07 | H018 lên 9:08 (trễ 8 phút, `warning_vi` trong file); GM300 9:23; H013 9:38: mỗi ô cách 15 phút từ lúc bài thật sự lên |
| Đúng 3 file dry run, đúng thứ tự | Xem `04_launch\` | H018 `dry_run_20261127_090801.json`, GM300 `…092301.json`, H013 `…093801.json`; mỗi file đúng `post_km` kết thúc bằng `(SKU)`, đúng video, đúng mã trang |
| Chống trùng | Đặt ô của H013 về `reserved`, để `launch_runner` chạy lại | `outbound_actions` vẫn đúng 2 dòng `done` (video_upload, post) cho H013; chỉ có thêm một file dry run (`…094101.json`); ô lại `used` |
| Trạng thái sau cùng | Bảng `skus`, `schedule_slots` | 3 SKU `launching`, 3 ô `used`, `post_history` trống (chạy thử không ghi, theo thiết kế) |

**Chưa kiểm ở cổng này:** chạy qua đêm với ô 0:05 ngày 28/11 (giờ thật của "Đăng ngày hôm sau"); mọi lệnh thật tới Meta (Task 10).

Bắp Đại Ca đã đối chiếu 3 tin Telegram "🧪 CHẠY THỬ" (H018, GM300, H013): đúng cả 3 (2026-11-27).

## Gia hạn token Meta
Token Meta là token người dùng dài hạn của app PostForMe (ADR 0011), nằm trong credential n8n `meta_system_user`.
1. Khi hết hạn hay bị thu hồi, các bước Meta dừng với lỗi `#190` hoặc `#200`.
2. Lấy token mới ở Graph API Explorer (app PostForMe, đủ 22 quyền gồm `ads_management`, `pages_manage_posts`, `pages_read_engagement`, `business_management`), rồi gia hạn ở Access Token Debugger ("Extend access token").
3. Dán vào credential `meta_system_user` với giá trị **`OAuth <token>`**. Thiếu tiền tố `OAuth ` thì Meta báo `(#200) Provide valid app ID`.
4. Không ghi token vào file, chat hay tài liệu. Xong, gõ `/retry` cho SKU đang dừng.

## Trước khi bật chạy thật (Task 10)
1. Credential n8n `meta_system_user` (Header Auth: `Authorization = OAuth <token>`, miền `graph.facebook.com`); `settings.meta_app_id` đã ghi.
2. **Publish `meta_page_post`** (workflow con giữ Page token, không lưu dữ liệu chạy) trước khi bật `launch_runner`.
3. Quyết `.mov` (chạy thật chỉ nhận `.mp4` cho tới khi có quyết định) và kiểm token System User ở `/<APP_ID>/uploads`.
4. Chỉ Bắp Đại Ca đổi `meta_dry_run` sang `false`. Bắt đầu với **một** SKU.
5. **Hai cờ đi cùng nhau** (review 2026-12-10): Pancake chỉ chạy ở lượt 01. Nếu `meta_dry_run = false` mà `pancake_dry_run = true`, bài lên thật nhưng mẫu `/SKU` không bao giờ được tạo (lượt 02 bỏ qua, `/retry` không làm lại). Trả `pancake_dry_run` về `true` thì trả cả `meta_dry_run` về `true`. Cần tạo lại mẫu cho một SKU đã lỡ: Bắp Đại Ca nhờ người phụ trách kỹ thuật chạy `pancake_quick_reply` riêng cho SKU và fanpage đó.

## Kết quả cổng thật (Task 10), 2026-11-27
Một SKU (GF393, fanpage steelman), `meta_dry_run = false` do Bắp Đại Ca đặt. Bài đầu tiên lên fanpage thật lúc 11:00 ngày 27/11 dưới dạng **Reel**: `https://www.facebook.com/reel/2202886183639873`.

| Lần thử | Kết quả | Nguyên nhân và xử lý |
| --- | --- | --- |
| 1 (10:00) | Tải video xong, lấy Page token lỗi `#100` | Mã trang trong `fanpages.json` sai (mã kiểu `6159…`); Bắp Đại Ca sửa thành mã Page thật (trùng mã Pancake) |
| 2 | `/retry` lỗi 400 ở `/logic/launch-plan` | Handle tải lên dài 9.359 ký tự > giới hạn 4.000; nâng giới hạn `external_id` (commit 9f9389d) |
| 3 | Meta báo `#6000/1363019` rồi `video_status = error` | Cách tải một lệnh `/uploads` trả 45 dòng handle không dùng được; chuyển sang tải từng khúc `upload_phase` start/transfer/finish trong `meta_page_post` (6a872e3) |
| 4 | Lại `video_status = error` với `GF393_03.mp4` | **File hỏng** (`ffprobe`: `moov atom not found`). Dùng `GF393_04.mp4` (H.264 + AAC, 1080×1920, 35 giây, 69 MB) |
| 5 | Đăng thành công, nhưng đọc trạng thái video báo `#100/33` | Video của Page chỉ đọc được bằng Page token: các lệnh GET chuyển vào `meta_page_post` (7e8f259) |
| 6 | Không thấy bài trên `/feed` | Video dọc ngắn được đăng thành Reel, không nằm trong `/feed`; mã Reel = mã video; đọc chính video và `video_reels` (2355502) |
| 7 (11:36) | **Đạt** | `post_history`: steelman / GF393 / `2202886183639873`; ô `used`; SKU `launching`; `outbound_actions` `video_upload` và `post` `done` |

**Bài học cần nhớ**
- `post_id` của Reel là mã video (chỉ chữ số). Bài thường có dạng `<page_id>_<n>`. P6 phải kiểm quảng cáo cần `object_story_id` hay `video_id`.
- Hệ thống chưa kiểm file video có mở được không trước khi tải lên (việc nên làm: `ffprobe`).
- Page token chỉ nằm trong `meta_page_post`, không lưu dữ liệu chạy; token System User dùng được ở bước tải trong lần thử đầu.
- Sau khi đăng thật xong, đặt `meta_dry_run` về `true` cho tới khi cần đăng tiếp.

## Cổng chạy thử P6 (Task 23), 2026-12-09
`meta_dry_run = true`, `pancake_dry_run = true`: không gửi gì lên Meta hay Pancake. Giờ ghi theo +07. Mọi file nằm ở `D:\camflow\sku\<SKU>\04_launch\`.

| Việc kiểm | SKU | Kết quả thật | Đạt |
| --- | --- | --- | --- |
| `/intake` có Sửa (INT-3) | H0376 | 5 lượt hỏi `intake_info`, Sửa giá; file ghi `fanpages: koko`, `sell_price_usd: 12`, `promo:` trống, tuổi 18–45, giới tính tất cả; chạy tiếp tới `ads-01` xong | Đạt (mục bị hỏi lại chưa đối chiếu từng tin) |
| Bài chạy thử ngay, cách 3 phút (SCH-2) | H0414 homehub 11:15 và steelman 11:18; H0807 `post-02` 14:09 và `post-03` 14:12 | Đúng 3 phút; `post-03` xếp hàng sau `post-02`, tự chạy khi tới lượt | Đạt |
| Camp chạy ngay sau bài (ADS-1) | H0376 13:00 (`…130001_ads_01`), H0807 10:57 và 11:24 (`/ads`, `…112401_ads_02`) | Camp ngay sau bài / sau `/ads`, ô camp → `dry_run` | Đạt |
| Camp "0:05 ngày mai", hai SKU cách 3 phút | H027 `…131501_ads_01`, H0414 `…131801_ads_03` | **Không chờ tới 0:05**: Bắp Đại Ca yêu cầu dời `slot_at` của ô 8 (H027) và ô 11 (H0414) sang 13:14:51 và 13:17:51 (cách nhau 3 phút) để thử trong ngày. Camp chạy 13:15:01 và 13:18:01. Luật 0:05 / 0:08 ngày kế tiếp chỉ có test đơn vị ở `host_bridge/src/logic/`, chưa có lần chạy thật qua đêm | Một phần |
| `/ads` trên bài lượt NN (ADS-2) | H0807 | `ads-02` làm trên bài lượt 02; `/post` NN ≥ 02 không tự mở camp | Đạt |
| Tên, thông số, ngân sách trong file camp | 7 file camp `…_ads_*.json` | Chiến dịch `<SKU> \| <HH/KK/SM> \| Mess`; nhóm và quảng cáo `<SKU> \| <fanpage> \| 091226 \| <video>`; `budget_vnd` 222.222 ≤ trần `budget_vnd_cap` 1.000.000; Facebook, di động; tuổi 18–45, riêng H0414 25–45 và giới tính `[1]` (theo `product_info` của SKU); camp lượt sau của cùng SKU `skip` bước mẫu tin và chiến dịch (dùng lại), chỉ chạy nhóm và quảng cáo | Đạt |

**Phát hiện chưa xử lý**
- Ô camp 8 (H027) và 11 (H0414) vẫn `reserved`, `used_at` trống, dù camp đã chạy và task ads `done`. Các ô camp khác (2, 12, 14) chuyển `dry_run` đúng. Chưa rõ nguyên nhân; nghi vấn: ô sửa tay bằng API (`slot_at` có giây lẻ) hoặc `Mark camp slot` không chạy. Cần `/bap-diagnose`.
- `skus.schedule_mode` cũ của H0807, H0414, H027, H0376 đã xoá (2026-12-09). H0417 đang `now` do lượt chạy thật, giữ nguyên.
- Lỗi `error_handler` (Telegram 502 làm dừng giữa chừng): `H0417` kẹt `images_review`, `H0807-post-04` kẹt không câu hỏi (đã chuyển `cancelled`).

**Lời duyệt của Bắp Đại Ca (2026-12-09):** "Duyệt - chấp nhận - lỗi ô reserved xử lý riêng". Cổng chạy thử P6 đạt; camp 0:05 thử bằng dời giờ được chấp nhận; lỗi ô camp `reserved` xử lý riêng (`/bap-diagnose`).

## Cổng chạy thử P7 (Task 7), 2026-12-09
- Ô dry run H0414: HomeHub 23:53 (`dry_run_20261209_235301_pancake.json`), SteelMan 23:56 (`dry_run_20261209_235601_pancake.json`). Mỗi fanpage một file, đúng phím tắt `/H0414`, ảnh đầu đã duyệt, các phần theo thứ tự. Bắp Đại Ca đã đọc file ("Hãy triển khai đẩy lên pancake tôi kiểm chứng" là bước sang cổng thật).
- Hai dòng `DRY_RUN` mỗi fanpage nằm trong `outbound_actions` và không chặn lượt thật (lượt thật bỏ qua dòng `DRY_RUN`).
- Chưa có bằng chứng chạy thật cho "lượt 02 không tạo file Pancake": chỉ có test của `launch_runner` (cổng Pancake chỉ chạy khi `kind` không phải `ads` và đang ở lượt 01). **Bắp Đại Ca chấp nhận như vậy (2026-12-10, sau `/bap-review`)**; cổng thật đã kiểm "chạy lại cùng ô thì không thêm mẫu".

## Cổng thật P7 (Task 8), 2026-12-10
Cờ `meta_dry_run = false` và `pancake_dry_run = false` do Bắp Đại Ca đặt. SKU H0414.
- **Mẫu đủ 3 phần, thẻ TEST:** SteelMan 13:57, template `ba6899dd-1dbb-4e47-9d43-5913828b1aac`. Hệ thống đọc lại cài đặt Pancake: `/H0414` có `type_id = 00ff291789552112555` (thẻ TEST của trang), `type = null`. Bắp Đại Ca xem mẫu trên Pancake: đạt ("Mẫu câu đạt"). Cấu trúc: tin 1 chỉ 6 ảnh, tin 2 `intro_km`, tin 3 `offer_km`.
- **Chạy lại cùng ô:** 14:0x chạy lại `pancake_quick_reply` SteelMan, kết quả `already_done`, vẫn 46 mẫu, dòng `pancake_photos` và `pancake_quick_reply` giữ `done`, không thêm ảnh hay mẫu.
- **Phím tắt đã có tạo tay trước:** lượt thật H027 báo "đã có", dừng, không ghi đè; lần chạy SteelMan khi mẫu cũ còn cũng dừng.
- **Sai sót đã sửa trong cổng:** (1) cấu trúc 2 tin sai, sửa thành 3 tin (commit `726cc78`); (2) thẻ TEST từng để tay, giờ tự động (`8eab114`, `c7ac1a4`, và giữ `quick_reply_types` ở bước thu gọn). HomeHub không chạy lại sau sửa (Bắp Đại Ca bỏ qua).
- **Camp thật cùng đợt (P6):** nút "Gửi tin nhắn" gắn vào bài trước khi tạo quảng cáo (op `video_cta`); HomeHub camp `120250700291590173` Bắp Đại Ca xác nhận có nút. Camp đã được Bắp Đại Ca tắt.
- **Cờ:** Bắp Đại Ca để nguyên `false` hiện tại; trả `true` khi nào quyết định là của Bắp Đại Ca.

## Đo thời gian xác nhận bài (LCH-3, Task 27), 2026-12-10
SKU H0422, HomeHub, ô 23:30 (lượt 02 · bài 01), `meta_dry_run = false`. Bắp Đại Ca đăng bằng `/post`.
- **Loại bài:** Reel (mã video `1861967054818667`). Đường xác nhận: `/feed` trước, rồi đọc video (không dùng đường lùi vì tin báo "Xác nhận bài sau 24 giây" và không có cảnh báo lùi).
- **Số đo:** tin "Đã đăng" ghi **24 giây** xác nhận. `started_at` lấy từ `Post result.post_started_at`, ngay sau `finish`, nên 24 giây là đoạn khoảng 16:30:22 → 16:30:46 (UTC). Nhật ký host_bridge: `launch-target` 16:30:00.8 → `/files/read-video` 7 lần (16:30:04 đến 16:30:16; đây là các phần tải video lên, không phải bước xác nhận) → `launch-finish` 16:30:46.3 → `task-track` 16:30:47.9 → `camp-after-post` 16:30:48.1. Từ lúc chạy ô đến khi xếp tác vụ camp: khoảng 48 giây.
- **Chưa đo:** giờ camp thực sự lên Meta (nhật ký host_bridge không ghi); Bắp Đại Ca đối chiếu trên Ads Manager nếu cần.
- **Còn lại:** 13 lượt `meta-reply` = 1 start + 7 phần tải + 1 finish + 4 lượt xác nhận. Nghi (chưa kiểm từng lượt) khoảng 20 giây trong 24 giây là một vòng chờ ở bước hỏi trạng thái video (còn `processing`); spec LCH-3 giữ nguyên vòng này.
- Lưu ý P6: Reel này cần kiểm quảng cáo dùng `object_story_id` hay `video_id`.

## Cổng thật P6 (Task 24), 2026-12-11
Tài khoản quảng cáo `1696288140943599` (HomeHub). Cờ `meta_dry_run = false` trong lúc thử, Bắp Đại Ca trả về `true` sau khi xong (đã đọc lại bảng `settings`: `meta_dry_run = true`, `pancake_dry_run = false`).
- **Bài lên ngay, camp "chạy ngay" (mục 1–2):** H0422, camp `120250710724890173`, nhóm `120250710725380173`, quảng cáo `120250710726180173`. Bắp Đại Ca xác nhận trên Ads Manager: tên, thông số, ngân sách, nút nhắn tin đúng. Ghi theo lời xác nhận của Bắp Đại Ca.
- **Chạy lại cùng ô (mục 3): đạt.** Đặt ô camp 23 về `reserved` và task `H0422-ads-01` về `running` (`launch_runner` chỉ nhặt ô camp khi task `ads` đang `running`, `launch.ts:254`). Lượt 01:43 UTC chạy bước camp, `outbound_actions` vẫn 8 dòng, không thêm camp. Bắp Đại Ca xác nhận Ads Manager vẫn đúng một camp, một nhóm, một quảng cáo.
- **Lỗi mạng giữa chừng rồi `/retry` (mục 4): đạt trong cùng ngày, bằng mô phỏng, không phải ngắt mạng thật.** H0414 HomeHub: đặt `campaign`, `adset:01`, `ad:01` về `started` (xoá mã), ô và task như trên.
  - Lần 1 (01:54 UTC, ngày 11/12, camp tạo ngày 10/12): camp được tra tên ra đúng camp cũ; nhóm và quảng cáo **bị tạo trùng** (`120250716633690173`, `120250716634470173`). Nguyên nhân thấy trong Ads Manager: tên nhóm có ngày tạo (`101226` so với `111226`) nên tra tên không khớp. Bắp Đại Ca tắt nhóm trùng, chưa xoá.
  - Lần 2 (01:59 UTC, cùng ngày 11/12): cả ba mã được tìm lại, không đối tượng mới, kể cả khi nhóm đã bị tắt.
  - **Giới hạn đã biết:** `/retry` sau khi sang ngày khác (ví dụ qua nửa đêm) sẽ tạo nhóm và quảng cáo trùng vì tên chứa ngày. Chưa sửa; cần `/bap-amend` nếu Bắp Đại Ca muốn.
- **Chưa kiểm:** ngắt mạng thật giữa lúc tạo camp. Mục 4 được duyệt theo cách mô phỏng (Bắp Đại Ca chọn, 2026-12-11).
- **Dọn tay còn lại:** camp `H0414 | HOMEHUB | Mess` còn nhóm `120250716633690173` và quảng cáo `120250716634470173` thừa (nhóm đã tắt); Bắp Đại Ca xoá khi muốn.
