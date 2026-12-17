# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-pause`, `/bap-ship` and `kit.py commit`.

- **Updated At:** `2026-12-18` (`/bap-start`, chuẩn bị `/bap-ship`)
- **Active Branch:** `fix/image-scale-ratio`
- **Current Phase:** `READY_TO_SHIP` (tạm gộp): nhánh `fix/image-scale-ratio` gồm FMS Task 1–9, ANC Task 1–8 và đợt chỉnh chất lượng ảnh 17–18/12. Bắp Đại Ca chốt tạm gộp khi còn việc mở: xem `docs/ideas/2026-12-18-image-quality-open-issues.md`. Chưa merge, chưa push.
- **Active Spec File:** `docs/specs/2026-12-17-flow-model-selection.md` (dở: `docs/specs/2026-12-17-image-scale-anchor.md`)
- **Active Plan File:** `docs/plans/2026-12-17-flow-model-selection-plan.md` (dở: `docs/plans/2026-12-17-image-scale-anchor-plan.md`, 8/10)
- **Task Progress:** `9/11` FMS (Task 10 đã triển khai, chờ chạy thật; Task 11 chưa làm); ANC `8/10` (Task 9–10 đóng ở FMS Task 11)
- **Last Commit:** `a1cbf36 docs(ideas): open issues after the image quality round` (nhánh chưa push, chưa merge)

## Next Action
- **Lệnh tiếp theo:** Bắp Đại Ca gõ `/bap-ship` (kiểm đủ, hỏi duyệt rồi merge `fix/image-scale-ratio` vào `main` và push). Lưu ý: FMS-9(a), FMS-9(c), FMS Task 10–11 và ANC-9, ANC-10 chưa có bằng chứng; bước kiểm của `/bap-ship` có thể dừng ở đó và cần Bắp Đại Ca quyết định.
- **Việc mở sau khi gộp** (chi tiết, mức ưu tiên và hướng xử lý ở `docs/ideas/2026-12-18-image-quality-open-issues.md`): (A1) trang phục dồn màu be, mã tự gắn áo từ bảng 12 màu; (A2) trang sức lạ ở cổ tay, mã gắn `bare wrists, no jewelry`; (A3) cỡ sản phẩm không đồng nhất khi không có mỏ neo, ý tưởng lấy khung từ video (`docs/ideas/2026-12-18-video-scale-anchor.md`); (B) AI tách một màu thành hai, mâu thuẫn chữ màu trong prompt, nền giống nhau; thử độ dài prompt 480 chưa chạy (`docs/runbook/flow-trial.md`); quy trình `/intake` và `cancelled` (`docs/ideas/2026-12-17-intake-cancel-semantics.md`); `H0351T` còn `blocked`, `H0397W` chưa được xem.
- **Lệnh tiếp theo:** `/intake H0351T` (Bắp Đại Ca gõ lại; `D:\camflow\inbox\H0351T` đã có 64 file, 25 MB, không có video, chép từ H0351; `product_info.txt` còn mục cũ koko/giá 13: không đưa H0351T tới đăng bài hay quảng cáo), rồi làm FMS-9(b) bên dưới.
- **Thử FMS-9:** (a) lúc Nano Banana 3 còn hết hạn mức (đặt lại khoảng sáng 18/12), `/images` một SKU không nhạy cảm cỡ: ảnh ra bằng 2.1 không chờ 150 giây, tin duyệt có dòng 🔁, `D:\camflow\flow\quota.json` có `nano banana 3`; (b) nhập SKU túi hoặc đồng hồ mới: bảng xác nhận có `size_sensitive: yes`, `/images` dùng 2.1 ngay (dòng ℹ️); (c) sau giờ đặt lại, SKU thường dùng lại Nano Banana 3. Gửi kết quả; đạt thì `python .hooks/kit.py commit 10` rồi Task 11. Sao lưu ba workflow: `D:\camflow\backup\*_before_fms_2026-12-17.json`. Rollback nhanh: đặt `settings.flow_model_small` bằng `settings.flow_model` (một model, không chuyển dự phòng).
- **Thử thật KQT (2026-12-17, Bắp Đại Ca chốt "tạm pass", dừng thử):** thấy đạt trên Telegram: KQT-2, 3, 4 (phần mở đầu bằng kết quả), 5, 7. Đạt một phần: KQT-6, 8, 9 (huỷ bài 07 được và biến khỏi Bảng việc; chưa bấm Quay lại, nút cũ "Đã xử lý", ô giờ `released`). Chưa thử: KQT-1 với SKU `cancelled`, KQT-11, dòng "Luồng chính" (luật 2.2). KQT-10 chỉ có unit test (`logic-task-cancel.test.ts:176-204`), `meta_dry_run = true` nên không dựng tay được. `check --full` đạt.
- **Demo:** https://claude.ai/artifact/N1cnU4VjphEKKpeZPB5Mar (bấm thử, chưa kiểm trên trình duyệt thật, dữ liệu minh hoạ).
- **Chưa kiểm tay trên Telegram:** nút Sửa với `selling_points` dùng `\|`; `/retry write NN` giữ `post_source`; Khmer mẫu `/SKU` khi `selling_points` có số đếm.
- **Test 0:05 ngày mai (ADS-1):** để sau. Cách kiểm đã ghi ở Open items; giữ log ngày chạy thử.

## Open items
- **KQT chưa tick (2026-12-17):** KQT-1 (chưa thử SKU `cancelled`), KQT-6 (chưa bấm Viết bài khi chỉ có bài chờ duyệt, không bài nào chạy), KQT-8 (chưa bấm Quay lại), KQT-9 (chưa bấm nút cũ của task đã huỷ, chưa kiểm ô giờ `released`), KQT-10 (chỉ unit test), KQT-11 (chưa thử). Dòng "Luồng chính" của KQT-4 chưa thấy. Hai tin `Chắc chắn huỷ` của H0377 bài 05 và 06 còn treo chưa trả lời; bài 05, 06 còn chờ duyệt.
- **`/retry` bước đăng (sửa 2026-12-16, đã merge và đẩy lên n8n; chưa xác nhận tin trả lời trên Telegram):** không còn ô giờ nào đang chờ thì bot trả lý do (`retry_no_slot`), giữ nguyên trạng thái. Task `H0807-post-01` còn treo `running` từ lần `/retry` trước; đổi `meta_dry_run` sang `false` thì H0807 đăng thật ngay.
- **`ADS-1` chờ test "Camp 0:05 ngày mai" thật (Bắp Đại Ca hoãn 2026-12-13, chưa lên lịch).** Cách kiểm sau: chọn "Camp 0:05 ngày mai" cho một bài (nên `meta_dry_run = true` để khỏi tốn tiền) rồi sau 0:05 giờ Campuchia đọc `D:\camflow\logs\host_bridge-<ngày>.jsonl` (các dòng `/logic/launch-target`, `/logic/camp-*`, `/logic/task-track` của SKU đó quanh 17:05 UTC) và file `D:\camflow\sku\<SKU>\04_launch\*_ads_*.json`; đối chiếu `slot_at` của ô camp (`schedule_slots`) với giờ chạy thật, các camp sau cách 3 phút, ô chuyển `used` hoặc `dry_run` (không kẹt `reserved`). Log ngày đó cần giữ lại tới lúc kiểm.
- Camp `H0414 | HOMEHUB | Mess` còn nhóm `120250716633690173` và quảng cáo `120250716634470173` thừa (nhóm đã tắt, Bắp Đại Ca xoá tay). `/retry` qua ngày tạo nhóm quảng cáo trùng vì tên có ngày (runbook launch.md, Cổng thật P6).
- Pancake: phím tắt `/H0422` đã có trên Pancake (không rõ ai tạo), hệ thống không ghi đè; trả lời nhanh H0422 chưa gắn.
- H0422: camp `1696288140943599` lên lúc 22:27 (giờ Phnom Penh), tiền thật.
- Telegram latency (2026-12-10): mạng từ máy tới Telegram thỉnh thoảng đứng vài giây đến vài chục giây; node Telegram của n8n gửi hỏng 2 lần trong buổi thử (H0316 tin duyệt vòng 2, `/intake H0377` câu hỏi). Chưa bật thử lại cho các node gửi tin. H0316 đang `images_review` không có lượt duyệt mở. `n8n/data_tables/settings.rows.json` còn dòng `telegram_offset` không ai đọc. Rollback qua Scheduled Task cần Bắp Đại Ca tự thêm `-- --no-telegram-inbox` vào `run-host-bridge.ps1`.
- Ô camp 8 (H027) và 11 (H0414) kẹt `reserved` lúc 13:15/13:18 chưa rõ nguyên nhân; lần chạy thử sau đó đúng. Đã dọn về `dry_run`. Mark camp slot giờ báo lỗi khi 0 dòng (`launch_runner`, nhánh `fix/slot-mark-zero-rows`).
- `skus.schedule_mode`: đã xoá giá trị cũ của H0807, H0414, H0376, H027 (2026-12-09). H0417 đang `now` (lượt chạy thật), giữ nguyên.
- `meta_dry_run` và `pancake_dry_run` đang là `true` và `false` trong n8n (đo 2026-12-16). Chỉ Bắp Đại Ca đổi.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Review 2026-12-10 (`/bap-review`: CẦN SỬA) đã xử lý: A1, A2 sửa (`/bap-fix`), B1 ghi runbook (hai cờ đi cùng nhau), B2 chấp nhận, nhóm C tài liệu và chữ cũ sửa. **Còn mở (chưa làm, không gấp):** hằng số tiền tố cấm `fb` trong `pancake.ts` (plan Task 2); `IMAGE_EXTENSION` nhận `.webp` mà hợp đồng chỉ ghi png/jpeg/mp4; thân `build` gửi cả mảng mẫu, giới hạn 1 MB chưa đo; `page_code` đổi tên đầy đủ ở file thật `sop/fanpages.json` có thể làm camp cũ không khớp tên.

## Locked Decisions & Context Notes
- 2026-12-16 (Bắp Đại Ca chốt, chờ spec riêng sau `MNU`): SKU có kết quả Đang test / Win / Fail, Bắp Đại Ca tự bấm; mọi SKU mặc định Đang test, kể cả SKU `cancelled`; luồng tự động sau `/intake` giữ nguyên. Yêu cầu: chọn riêng một task thì không bị luồng hay task khác làm kẹt. Đã chốt thêm: task `waiting` không giữ hàng đợi (bài 02 chạy ngay, bài nào xong trước duyệt trước). Đề xuất chưa chốt: thêm cột kết quả thay vì thay `skus.status`; nút Huỷ cho mọi task (`H0316-images-01` đang `waiting` không có lượt duyệt).
- 2026-12-13 (spec `TXT-5`, `KM-1`): code chỉ chặn tiền trong bài đăng; mọi con số khác không chặn. Bản Khmer dịch nguyên bản Việt đã qua kiểm, không kiểm số lạ (cả mẫu `/SKU`). Khung bài AI viết 150–450 ký tự, mục tiêu prompt 320–360 ký tự, 4–5 emoji; `selling_points` tối đa 12 câu; giờ đăng (`SCH-2`) giữ nguyên. H0393 coi là thất bại, không làm lại.
- Amend 2026-12-03 (spec change log, merged): posts always go out at once, 3 min apart, no "next day" for posts (`SCH-2` replaces `SCH-1`); camps have their own queue: "Camp chạy ngay" (earliest camp slot after the post id) or "Camp 0:05 ngày mai" (next calendar day, 3 min apart); run 01 queues its camp automatically, `/post` runs NN >= 02 only via `/ads SKU` (`ADS-2`); one post = one ad set = one ad; mobile only; ad set names as ecom-flow; `contextual_multi_ads` off; no 23:59. P6 plan rewritten to 17 tasks.
- 2026-12-10 (ADR 0011–0013): token Meta người dùng dài hạn PostForMe, giá trị `OAuth <token>` (`docs/decisions/0011-meta-long-lived-user-token.md`); nút "Gửi tin nhắn" gắn lên bài hai lần (`0012-message-button-on-the-post.md`); thẻ TEST Pancake qua `type_id` (`0013-pancake-topic-via-type-id.md`).
- 2026-12-12 (ADR 0015): host_bridge ưu tiên IPv4 khi phân giải tên miền vì đường IPv6 tới Telegram chậm (`docs/decisions/0015-host-bridge-prefers-ipv4.md`).
- 2026-12-12 (ADR 0016, ACCEPTED): WMK cài bằng TypeScript trong host_bridge, tự đọc/ghi PNG bằng `zlib`, bỏ khối C2PA ở ảnh đã sửa (`docs/decisions/0016-watermark-removal-language.md`).
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Read `docs/HANDOFF.md` first. Project rules: `.claude/rules/camflow-mini.md`.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Stack (decisions 0001–0007): n8n 3.2.2 in Docker + `host_bridge` Node/TypeScript on Windows, loopback only; **no PostgreSQL**.
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests. Kit commands use the `bap-` prefix.
- `D:\camflow` is runtime data, outside the repo; never commit it.
- 2026-12-04: Agent không mở Settings (FLW-3); ảnh kiểm tỉ lệ `settings.image_aspect_ratio` = `1:1` (FLW-9), ảnh cũ 3:4 giữ nguyên; cột `key` settings không có khoảng trắng thừa.
<!-- PreCompact Checkpoint: 2026-12-17 18:52:59 | Branch: fix/image-scale-ratio | Commit: 1a53d06 -->
