# Runbook: đăng bài lên sóng (P5)

Việc P5 làm: chọn video, xếp giờ, rồi tới giờ ô thì tải video và đăng `post_km` lên fanpage. Sau khi đăng, SKU ở `launching`. Camp, nhóm, quảng cáo là P6; Pancake là P7.

## Luồng
1. SKU dịch Khmer xong → `waiting_video`. `video_watch` (mỗi 10 phút, hoặc `/video SKU`) tìm video trong `D:\camflow\sku\<SKU>\video\`.
2. Có đúng một video thì dùng; nhiều video thì hỏi bằng nút `v1`…; chưa có thì chờ (Telegram bot nhận video ≤ 20 MB có chú thích là SKU).
3. Bot hỏi giờ đăng: **Đăng ngay** (mốc 15 phút kế tiếp) hoặc **Đăng ngày hôm sau** (từ 0:05, mỗi ô cách 15 phút). SKU thành `scheduled`, ô ở `schedule_slots` là `reserved`.
4. `launch_runner` chạy mỗi phút. Ô tới hạn thì làm `video_upload` rồi `post` cho từng fanpage, qua `/logic/decide-outbound` (chống trùng). Xong: ô `used`, SKU `launching`, báo Telegram.
5. Lỗi giữa chừng: SKU `blocked`, gõ `/retry SKU`, SKU quay về `scheduled`/`launching` và `launch_runner` làm tiếp từ bước lỗi.

## Chế độ chạy thử (`meta_dry_run = true`, mặc định)
Không gọi Meta. Ghi `D:\camflow\sku\<SKU>\04_launch\dry_run_<thời điểm>.json` (trang, nội dung, video, lệnh định gửi), ghi `outbound_actions` với `external_id = DRY_RUN`, báo Telegram "🧪 CHẠY THỬ". Chỉ Bắp Đại Ca đổi `meta_dry_run` sang `false`.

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

## Trước khi bật chạy thật (Task 10)
1. Credential n8n `meta_system_user` (Header Auth: `Authorization = OAuth <token>`, miền `graph.facebook.com`); `settings.meta_app_id` đã ghi.
2. **Publish `meta_page_post`** (workflow con giữ Page token, không lưu dữ liệu chạy) trước khi bật `launch_runner`.
3. Quyết `.mov` (chạy thật chỉ nhận `.mp4` cho tới khi có quyết định) và kiểm token System User ở `/<APP_ID>/uploads`.
4. Chỉ Bắp Đại Ca đổi `meta_dry_run` sang `false`. Bắt đầu với **một** SKU.
