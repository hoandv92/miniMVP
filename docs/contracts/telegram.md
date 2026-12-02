# Hợp đồng: Telegram

Bot dùng **polling** (`getUpdates`), không bật webhook: máy không mở ra Internet. Bot có webhook thì `getUpdates` không chạy, nên P2 phải gọi `deleteWebhook` một lần và ghi chú vào runbook.

## Relay Telegram trong host_bridge (TG-3, IMG-2)
Telegram đặt token trong đường dẫn URL (`/bot<TOKEN>/...`). Node HTTP Request của n8n không đọc được token từ credential Telegram (credential không có `authenticate`, biểu thức không có `$credentials`), nên n8n **không** tự gọi `getUpdates`/`deleteWebhook`. Ngoài ra, node `n8n-nodes-base.telegram` (v1.2) **không hỗ trợ `binaryData` cho `sendMediaGroup`** (chỉ nhận URL công khai hoặc `file_id`, trong khi máy cục bộ không mở ra Internet). Vì vậy các lệnh này đi qua host_bridge, đọc `TELEGRAM_BOT_TOKEN` trong `.env`:
- `POST /telegram/get-updates` `{"offset"}` → `{"updates": [...]}`; host_bridge tự thêm `timeout=0` và `allowed_updates=["message","callback_query"]`.
- `POST /telegram/delete-webhook` → `{"ok": true}`; gọi một lần (ghi runbook).
- `POST /telegram/send-media-group` `{"chat_id", "sku", "files": [...], "caption"?, "sku_pattern"?}` → `{"ok": true, "sku", "message_ids": [...]}`; đọc 2–10 ảnh từ `sku\<SKU>\` qua `resolveSkuPath`, gửi multipart tới Telegram `sendMediaGroup` (chú thích gắn vào ảnh đầu).
- Thiếu token: 503 `TELEGRAM_UNAVAILABLE`. Telegram từ chối: 502 kèm `message_vi`/`action_vi` riêng cho từng loại: 409 do còn webhook (`TELEGRAM_WEBHOOK_SET`, gọi delete-webhook), 409 do có lệnh `getUpdates` khác chạy cùng token (`TELEGRAM_POLL_CONFLICT`, tìm tiến trình tranh chấp, không gọi delete-webhook), 401 sai token. Token không bao giờ có trong phản hồi, lỗi hay nhật ký.
- Gửi tin, nút bấm, `answerCallbackQuery`, `editMessageText` vẫn do node Telegram của n8n làm với credential `telegram_bot`.

## telegram_poller (TG-1)
- Kích hoạt: Schedule mỗi 10 giây. n8n không có công tắc "không chạy chồng", nên `executionTimeout` 9 giây giữ một lượt không kéo sang lượt sau (lượt quá chậm bị cắt, offset chưa lưu, lượt sau xử lý lại; có thể lặp một tin trả lời, không mất tin). Workflow không lưu execution thành công (`saveDataSuccessExecution: none`), vẫn lưu lỗi.
- Gọi relay `POST /telegram/get-updates` với `offset = settings.telegram_offset` (host_bridge thêm `timeout=0`, `allowed_updates=["message","callback_query"]`).
- Bỏ qua (không trả lời) mọi update không đến từ `settings.telegram_chat_id`. Ghi một dòng cảnh báo vào nhật ký.
- Xử lý xong mới lưu `offset = update_id + 1`. Lỗi giữa chừng thì không lưu, lượt sau xử lý lại. Vì vậy mọi lệnh phải chịu được việc chạy lại (idempotent).
- Định tuyến: lệnh `/...` → workflow tương ứng (Execute Workflow). `callback_query` → tìm `approvals`. Tin chữ thường khi có `approvals.state = awaiting_text` → góp ý của lượt đó. Video có chú thích là SKU → lưu vào `sku\<SKU>\video\` (VID-1).

## Lệnh
| Lệnh | Việc | Workflow |
| --- | --- | --- |
| `/ping` | Trả "pong" + giờ máy + trạng thái host_bridge và cầu dao Flow | `telegram_poller` |
| `/intake A0123` | Nhập SKU | `sku_intake` |
| `/images A0123 [ý tưởng]` | Làm **bộ ảnh mới** `NN ≥ 02` (`02_images\set_NN\`, vòng và `approved\` riêng) bất kỳ lúc nào, kể cả khi SKU đang lên sóng; không đổi trạng thái chính của SKU, không đụng bộ 01 hay bộ cũ (IMG-3, TSK-1, Task 7). Poller gọi `/files/image-set-inputs` rồi `/logic/image-set-start`: không có SKU, `00_source` không có ảnh, chưa có ngành hàng, ý tưởng có số tiền/phần trăm hoặc quá dài, hết bối cảnh chưa dùng → trả lời lý do. Được thì ghi task `images` `NN` (`queued`, `input` `{"set":NN,"idea":...}`) qua `task_track`; `task_track` chạy `image_generation` ngay nếu SKU không còn task ảnh `queued`/`running`/`waiting`, không thì bộ mới xếp hàng và bot nói rõ ("Bộ ảnh 03 của GF393 xếp hàng sau: bộ ảnh 02."), tới lượt thì bot báo "Bắt đầu bộ ảnh 03 của GF393 (tới lượt trong hàng chờ)." Ảnh mẫu luôn là ảnh gốc (`01_analysis\reference\` chép từ `00_source`), không bao giờ là ảnh đã sinh; bối cảnh luôn mới (`/logic/plan-image-set`); ý tưởng thành dòng hướng dẫn đầu yêu cầu kịch bản (kịch bản vẫn qua `/logic/validate-ai`). Hai `/images` cùng SKU trong một lượt poll: chỉ lệnh đầu chạy, lệnh sau được nhắn gõ lại. Sai cú pháp → "Dùng: /images A0123 [ý tưởng]" | `telegram_poller` → `task_track` → `image_generation` (IMG-3) |
| `/video A0123` | Tìm video lại ngay (SKU `waiting_video` hoặc `ready`; hỏi lại câu chọn giờ nếu câu cũ đã hết hạn) | `video_watch` (P5 Task 4) |
| `/prompt A0123 [số ảnh]` | Gửi prompt ảnh của bộ mới nhất: cả bộ, hoặc một ảnh (prompt của vòng mới nhất đã sinh ảnh đó); dài quá thì chia nhiều tin, không cắt giữa một prompt. Nút "Lấy prompt" trên tin duyệt ảnh làm việc này cho cả bộ và **không** đóng lượt duyệt; trên tin duyệt của bộ `NN ≥ 02` (stage `images_set_NN`) nút gửi prompt của đúng bộ đó | `telegram_poller` (IMG-4, amend 2026-12-02) |
| `/status A0123` | Tên SKU, rồi tóm tắt task (TSK-1, Task 5): mỗi task một dòng (`Bộ ảnh 01: chờ Bắp Đại Ca (vòng 2)`; kẹt thì kèm lỗi gần nhất và lệnh `/retry` gõ được), dòng `Luồng chính: <skus.status>`, cuối cùng vòng ảnh và vòng bài. Văn bản do `/logic/route-command` trả (`text_vi`, cùng hàm với `/logic/task-summary`). SKU cũ chưa có dòng `tasks` → `chưa có task nào` + luồng chính. host_bridge cũ (chưa có `text_vi`) → các dòng cũ (trạng thái, vòng ảnh, lỗi gần nhất) | `telegram_poller` |
| `/today` | Số SKU theo trạng thái, ô giờ đã xếp, SKU `blocked`, lượt chờ duyệt quá 12 giờ | `telegram_poller` |
| `/win A0123` | Đánh dấu win | `verdict` |
| `/fail A0123 <lý do>` | Đánh dấu failed, bắt buộc có lý do | `verdict` |
| `/relaunch A0123` | Lên lại mã win | `relaunch_winner` |
| `/addpage A0123 homehub` | Thêm fanpage cho mã đã lên sóng | `relaunch_winner` (nhánh addpage) |
| `/retry A0123 [images\|write\|post] [NN]` | Chạy lại task bị `blocked` (TSK-1, Task 5) | `telegram_poller` gửi các dòng `tasks` của SKU cho `/logic/route-command`. Đúng một task kẹt (theo loại, lượt nếu có nêu) → ghi task về `restore_status` (`running`, hoặc `queued` khi hàng cùng loại đang bận) qua `task_track`, rồi: lượt 01 (luồng mặc định) chạy tiếp như `/retry` cũ của bước đó (`images` → ảnh từ vòng của task; `write` ở `content`/`content_review` → viết bài từ vòng của task, ở `translating` → dịch Khmer; `post` ở `scheduled`/`launching` → đặt SKU về bước đó cho `launch_runner`); `queued` → chỉ trả lời là đang xếp hàng; `images` lượt `NN ≥ 02` (bộ ảnh của `/images`, Task 7) → `image_generation` chạy lại bộ `NN` từ vòng của task, ý tưởng lấy từ `input` của task, không đụng `skus`; lượt khác (`write`, `post` ≥ 02) hoặc `post` ở `waiting_video`/`ready` → trả lời chưa hỗ trợ (lệnh `/write`, `/post` làm sau). Nhiều task kẹt → bot liệt kê các lệnh gõ được. Không task nào kẹt → `/retry` cũ theo `status_before_block` của `skus`: ảnh, nội dung, dịch Khmer chạy lại workflow tương ứng; `scheduled` hoặc `launching` (lỗi lúc đăng bài, P5) đặt SKU về đúng trạng thái đó rồi `launch_runner` (mỗi phút) tự làm tiếp từ bước lỗi nhờ các dòng `outbound_actions`; có nêu loại thì chỉ khi `/retry` cũ chạy lại đúng loại đó. Loại lạ hoặc `ads` → hướng dẫn cách gõ |
| `/pause`, `/resume` | Dừng hoặc chạy lại việc lên sóng | `settings.launch_paused` |
| `/resume_flow` | Mở lại cầu dao sinh ảnh | gọi `POST /flow/resume` |
| `/login_flow` | Mở Chrome của module để đăng nhập Google | gọi `POST /flow/open-login` |

Lệnh sai cú pháp: trả lời mẫu đúng, không làm gì.

## Nút bấm và chờ duyệt (TG-2)
- `callback_data` = `a:<approval_id>:<choice>`, tối đa 64 byte.
- `choice`: `ok`, `edit`, `redo`, `fb` (góp ý), `d1`/`d2`/`d3` (chọn bài), `now`, `next`, `v1`…`v9` (chọn video), `prompt` (lấy prompt ảnh; poller tự xử lý, không gọi `resume_url`, lượt duyệt vẫn `waiting`).
- Bấm nút: `answerCallbackQuery` ngay, gỡ bàn phím của tin cũ (n8n dùng `editMessageText`: giữ nguyên chữ, thêm dòng `Đã chọn: <nhãn nút>`, không gửi `reply_markup`) để không bấm hai lần, rồi gọi `resume_url` với `{"choice", "text"}`.
- `edit` hoặc `fb`: bot hỏi lại một câu kèm ví dụ, đặt `approvals.state = awaiting_text:<choice>:<update_id>` (ví dụ `awaiting_text:fb:123456`; bảng `approvals` không có cột riêng cho nút đã bấm nên `choice` và mã update của lần bấm nằm sau dấu hai chấm; dòng cũ `awaiting_text:<choice>` vẫn đọc được). Câu hỏi của bộ ảnh `NN ≥ 02` ghi rõ `A0123 · bộ ảnh NN:`. Tin chữ kế tiếp từ chat được phép là câu trả lời của lượt đang chờ chữ được bấm **sau cùng** (mã update lớn nhất; dòng cũ không có mã thì theo `created_at` mới nhất): workflow tiếp tục với `{choice, text}` và `state` thành `answered`. Hai tin duyệt của hai bộ ảnh cùng SKU vì vậy không lẫn nhau: mỗi tin có `approval_id` riêng, stage riêng (`images` cho bộ 01, `images_set_NN` cho bộ `NN`) và tiêu đề ghi bộ. Bấm lần hai (state không còn `waiting`) chỉ trả "Đã xử lý", không chạy lại. Trạng thái `resume_failed`: gọi `resume_url` lỗi (ví dụ execution đã bị xóa); `/retry` ở P8 xử lý.
- `request_approval` nhận `sku, stage, text, buttons [{label, choice}]` (1–9 nút, `choice` khớp `^[a-z0-9]{1,16}$`, `callback_data` ≤ 64 byte, quá thì từ chối), trả `{choice, text}`. `resume_url` lưu trong `approvals` là địa chỉ n8n tự sinh (có `?signature=`); poller đổi phần gốc thành `http://localhost:5678` rồi gọi.
- Nhắc một lần sau `approval_remind_hours`. Quá `approval_expire_hours` thì `expired`, SKU `blocked`; riêng lượt duyệt của bộ ảnh `NN ≥ 02` (stage `images_set_NN`) không khóa SKU: `image_generation` chuyển task `images` `NN` sang `blocked`, tin báo "Gõ /retry A0123 images NN để làm lại".

## Mẫu tin (tiếng Việt, ngắn)
- **Xác nhận thông tin (INT-2):** bảng các mục AI đề xuất, mỗi mục một dòng `key: value`. Nút: `Xác nhận`, `Sửa`. Ví dụ khi sửa: `colors: đen, bạc`.
- **Duyệt ảnh (IMG-2):** album 6 ảnh (gửi qua `POST /telegram/send-media-group` của `host_bridge`), chú thích ảnh đầu "A0123 · vòng 2 · bối cảnh: …" (bộ `NN ≥ 02`: "A0123 · bộ ảnh 02 · vòng 2 · …"; tin tiến độ, tin duyệt "🖼 SKU A0123 · bộ ảnh 02 · Duyệt ảnh vòng …", tin nâng 2K và tin trần vòng cũng ghi bộ; xong thì "✅ Bộ ảnh 02 của SKU A0123 đã duyệt và nâng 2K xong (… trong 02_images\set_02\approved\2k\), dùng cho mẫu Pancake hoặc lấy dùng tay."). Tin sau có điểm AI chấm và lý do của từng ảnh. Nút: `Duyệt`, `Góp ý`, `Làm lại cả bộ`. Ví dụ góp ý: `2,4: tay méo; 4: sai màu nắp`.
- **Chọn bài (TXT-1):** 3 tin, mỗi tin một bài tiếng Việt có ghi kiểu bài. Tin cuối có nút `Bài 1`, `Bài 2`, `Bài 3`, `Viết lại`.
- **Chọn giờ (SCH-1):** tóm tắt (tên, fanpage, video, giá trong mẫu) + giờ dự kiến của cả hai lựa chọn. Nút: `Đăng ngay`, `Đăng ngày hôm sau`.
- **Báo lên sóng:** từng fanpage: giờ đăng, mã bài, tên camp, ngân sách. Có cảnh báo nếu đang `meta_dry_run`. P5 (`launch_runner`, trước khi có camp): `✅ Đã đăng SKU <SKU> lên <fanpage> (ô <giờ>)` + mã bài, mã video, trạng thái SKU; chạy thử thì `🧪 CHẠY THỬ (meta_dry_run = true), không gửi gì lên Meta` + tên file `04_launch/dry_run_*.json`; đăng bù thì thêm dòng `⚠️` cảnh báo trễ.
- **Báo lỗi (OPS-1):** `⛔ A0123 · <workflow> · <bước>` + `message_vi` + `action_vi` + gợi ý `/retry A0123`. Lỗi của bộ ảnh `NN ≥ 02` mang thêm thẻ `[task=A0123-images-NN]` sau `[sku=A0123]`: `error_handler` chuyển task đó sang `blocked` (qua `task_track`), **không** khóa SKU, gợi ý `/retry A0123 images NN`.

## Giới hạn đã biết
- Bot chỉ tải được file tối đa 20 MB. Video lớn hơn: trả lời "Video quá 20 MB, hãy bỏ vào D:\camflow\sku\A0123\video\ rồi gõ /video A0123".
- Một album tối đa 10 ảnh.
