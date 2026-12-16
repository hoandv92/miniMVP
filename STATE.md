# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-pause`, `/bap-ship` and `kit.py commit`.

- **Updated At:** `2026-12-16 08:06` (`/bap-plan`)
- **Active Branch:** `feat/telegram-menu`
- **Current Phase:** `READY_TO_BUILD`. Đã đóng: nhánh `feat/writing-formula-v2` (merge 225dd8d), `SCH-2`, `ADS-2`. Đang mở: `MNU` (menu + bảng việc Telegram) spec đã duyệt, plan 11 task.
- **Active Spec File:** `docs/specs/2026-12-16-telegram-menu.md`
- **Active Plan File:** `docs/plans/2026-12-16-telegram-menu-plan.md`
- **Task Progress:** `2/11`
- **Last Commit:** `feat(telegram): send reply keyboards, force reply and replies to a message (Task 2)` → sửa `4b998a6` (đã push origin)

## Next Action
- **Tiếp theo:** `/bap-code all` cho plan `MNU` (11 task, nhánh `feat/telegram-menu`). Đã chốt 2026-12-16: làm cả 6 mục menu; nút Mở trả lời vào tin duyệt gốc (`approvals` không lưu nội dung tin); bàn phím cố định + gợi ý lệnh; danh sách SKU ngắn; ý tưởng qua ForceReply; bảng việc không hiện việc huỷ, hiện 5 việc xong.
- **Demo:** https://claude.ai/artifact/N1cnU4VjphEKKpeZPB5Mar (bấm thử, chưa kiểm trên trình duyệt thật, dữ liệu minh hoạ).
- **Chưa kiểm tay trên Telegram:** nút Sửa với `selling_points` dùng `\|`; `/retry write NN` giữ `post_source`; Khmer mẫu `/SKU` khi `selling_points` có số đếm.
- **Test 0:05 ngày mai (ADS-1):** để sau. Cách kiểm đã ghi ở Open items; giữ log ngày chạy thử.

## Open items
- **`ADS-1` chờ test "Camp 0:05 ngày mai" thật (Bắp Đại Ca hoãn 2026-12-13, chưa lên lịch).** Cách kiểm sau: chọn "Camp 0:05 ngày mai" cho một bài (nên `meta_dry_run = true` để khỏi tốn tiền) rồi sau 0:05 giờ Campuchia đọc `D:\camflow\logs\host_bridge-<ngày>.jsonl` (các dòng `/logic/launch-target`, `/logic/camp-*`, `/logic/task-track` của SKU đó quanh 17:05 UTC) và file `D:\camflow\sku\<SKU>\04_launch\*_ads_*.json`; đối chiếu `slot_at` của ô camp (`schedule_slots`) với giờ chạy thật, các camp sau cách 3 phút, ô chuyển `used` hoặc `dry_run` (không kẹt `reserved`). Log ngày đó cần giữ lại tới lúc kiểm.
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
