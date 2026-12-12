# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- **Updated At:** `2026-12-12 12:00` (`/bap-code`, sau `/bap-review`)
- **Active Branch:** `feat/watermark-removal`
- **Current Phase:** `READY_TO_SHIP` (WMK: 10/10 task, đã chạy thật H0422 bộ 03; `/bap-review` đã xử lý; chờ Bắp Đại Ca gõ `/bap-ship`; `settings.watermark_removal = on` trên hệ thống thật, host_bridge đang chạy mã của nhánh chưa gộp)
- **Active Spec File:** `docs/specs/2026-12-11-watermark-removal.md` (`WMK`)
- **Active Plan File:** `docs/plans/2026-12-12-watermark-removal-plan.md`
- **Task Progress:** `10/10`
- **Last Commit:** `docs(spec): amend WMK with the C2PA loss on edited images and the labelled-set result` (nhánh feat/watermark-removal, chưa push origin)

## Next Action
- **Tiếp theo (2026-12-11):** `VIN` đã gộp. Còn: đẩy `sku_intake` lên n8n và khởi động lại host_bridge (chờ Bắp Đại Ca), rồi thử `/intake` có `SKU_01.mp4`. Plan tiếp: `NOUP` (bỏ nâng 2K; cần chạy thật Nano Banana 3 ra 2048 và tên menu), rồi `WMK` (cần ADR ngôn ngữ trước). Mặt nạ ở `D:/camflow/inbox/_watermark_ref/`, ghi nhớ `flow-watermark-model.md`.
- Đã đẩy lại 3 workflow và khởi động lại host_bridge (2026-12-11, idle). Việc tiếp: thử thật luật số trần trên một SKU mới có thông số kiểu "Bộ gồm 3 món" hoặc "Bluetooth 5.4" (GF393 trong inbox là ứng viên). Chưa làm: thông báo chặn số nêu luật cụm số và cặp chữ, `IMAGE_FACTS_KEY` khai báo hai lần, trần 100 cho `check-post`, đo thời gian kho nặng (H0316), người đọc Khmer kiểm, `/retry write NN` ghi nhầm nguồn `ai`. Ý tưởng còn lại ở `docs/ideas/2026-12-11-process-optimization.md` (menu và task board, P8, P9).
- Còn mở: `/retry write NN` lúc dịch Khmer ghi nhầm `post_source: ai`; chặn giá, link, tên shop, chỗ trống, số lạ chưa thử tay trên Telegram; `post_02` của H0422 là dữ liệu thử; runbook `tasks.md` ghi `meta_dry_run = true` lệch với STATE (thật: `false`).

## Open items
- Camp `H0414 | HOMEHUB | Mess` còn nhóm `120250716633690173` và quảng cáo `120250716634470173` thừa (nhóm đã tắt, Bắp Đại Ca xoá tay). `/retry` qua ngày tạo nhóm quảng cáo trùng vì tên có ngày (runbook launch.md, Cổng thật P6).
- Pancake: phím tắt `/H0422` đã có trên Pancake (không rõ ai tạo), hệ thống không ghi đè; trả lời nhanh H0422 chưa gắn.
- H0422: camp `1696288140943599` lên lúc 22:27 (giờ Phnom Penh), tiền thật.
- Telegram latency (2026-12-10): mạng từ máy tới Telegram thỉnh thoảng đứng vài giây đến vài chục giây; node Telegram của n8n gửi hỏng 2 lần trong buổi thử (H0316 tin duyệt vòng 2, `/intake H0377` câu hỏi). Chưa bật thử lại cho các node gửi tin. H0316 đang `images_review` không có lượt duyệt mở. `n8n/data_tables/settings.rows.json` còn dòng `telegram_offset` không ai đọc. Rollback qua Scheduled Task cần Bắp Đại Ca tự thêm `-- --no-telegram-inbox` vào `run-host-bridge.ps1`.
- Ô camp 8 (H027) và 11 (H0414) kẹt `reserved` lúc 13:15/13:18 chưa rõ nguyên nhân; lần chạy thử sau đó đúng. Đã dọn về `dry_run`. Mark camp slot giờ báo lỗi khi 0 dòng (`launch_runner`, nhánh `fix/slot-mark-zero-rows`).
- `skus.schedule_mode`: đã xoá giá trị cũ của H0807, H0414, H0376, H027 (2026-12-09). H0417 đang `now` (lượt chạy thật), giữ nguyên.
- `meta_dry_run` và `pancake_dry_run` đang là **`false`** trong n8n (Bắp Đại Ca đặt cho cổng thật 2026-12-10, để nguyên). Mọi SKU tới giờ ô sẽ đăng và tạo camp thật. Chỉ Bắp Đại Ca đổi.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Cổng P4 Khmer: a Cambodian reader checks 5 posts + 5 quick replies (`docs/runbook/khmer-review.md`). Night translation falls back to `flash-lite` and can garble.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- P5: `ffprobe` before upload (GF393_03.mp4 corrupt); `.mov` refused for real runs; `/status` lacks slot time and post id.
- Review 2026-12-10 (`/bap-review`: CẦN SỬA) đã xử lý: A1, A2 sửa (`/bap-fix`), B1 ghi runbook (hai cờ đi cùng nhau), B2 chấp nhận, nhóm C tài liệu và chữ cũ sửa. **Còn mở (chưa làm, không gấp):** hằng số tiền tố cấm `fb` trong `pancake.ts` (plan Task 2); `IMAGE_EXTENSION` nhận `.webp` mà hợp đồng chỉ ghi png/jpeg/mp4; thân `build` gửi cả mảng mẫu, giới hạn 1 MB chưa đo; `page_code` đổi tên đầy đủ ở file thật `sop/fanpages.json` có thể làm camp cũ không khớp tên.

## Locked Decisions & Context Notes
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
<!-- PreCompact Checkpoint: 2026-12-12 01:39:09 | Branch: feat/drop-2k-upscale | Commit: 9b5c594 -->
