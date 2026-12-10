# Feature Spec: Telegram phản hồi ngay (long-poll + đẩy sang n8n)
- **Spec ID:** `TGL`
- **Date:** 2026-12-10
- **Status:** `AMENDED (2026-12-10)` (gốc: Bắp Đại Ca chốt 2026-12-10: phạm vi chỉ Telegram, cách A1, trả "Đã nhận" ngay)

## 1. Goal & scope (YAGNI)
- **Problem:** bấm nút trên Telegram thì nút xoay lâu rồi mới có phản hồi. Nguyên nhân (đọc từ code, chưa đo): `telegram_poller` chạy mỗi 10 giây, `timeout=0` (`host_bridge/src/telegram/client.ts:9`), mỗi lượt tải 4 bảng (`settings`, `skus`, `approvals`, `tasks`) trước `Get updates`, và `Answer callback` nằm sau `Route updates` (`n8n/workflows/telegram_poller.json`). Chờ trung bình khoảng 5 giây, tệ nhất hơn 10 giây, chưa kể thời gian tải bảng.
- **In scope (MVP):**
  1. `host_bridge` giữ vòng long-poll `getUpdates` (không còn n8n tự hỏi theo chu kỳ).
  2. Mỗi update được đẩy ngay sang n8n qua một Webhook nội bộ (`127.0.0.1`, có bí mật), mỗi update một execution.
  3. Nút bấm (`callback_query`) được `host_bridge` trả lời `answerCallbackQuery` "Đã nhận" ngay khi nhận, trước mọi tra cứu. Nút cũ, hết hạn hoặc đã xử lý: n8n gửi thêm một tin ngắn báo lý do (thay cho chữ trả lời cũ).
  4. Refactor `telegram_poller`: quyết định định tuyến của `callback_query` chuyển sang hàm thuần có test trong `host_bridge/src/logic/`; Code node chỉ đổi dạng dữ liệu (quyết định 0008). Bỏ tải bảng không cần trên đường nhận update.
  5. Đo độ trễ (nhật ký JSONL) để chứng minh mục tiêu.
- **Out of scope:** review và refactor phần còn lại của app (đợt sau); đổi nội dung lệnh, văn bản trả lời hay luồng duyệt; chạy webhook Telegram thật (`setWebhook`) hay mở n8n ra Internet; tăng tốc Flow, Gemini, Meta, Pancake; đổi nghiệp vụ `request_approval`.

## 2. Business rules & configuration
- **Mục tiêu độ trễ:** từ lúc bấm đến lúc nút ngừng xoay: dưới 1 giây (đo trong `host_bridge`: nhận update → `answerCallbackQuery` xong, không tính mạng của điện thoại). Hành động sau nút (Resume approval, bước kế) chạy như cũ, bắt đầu trong vòng 2 giây sau khi bấm.
- **Không mất tin, chịu chạy lại:** `host_bridge` chỉ xác nhận offset (gọi `getUpdates` kế tiếp với `offset = update_id + 1`) sau khi n8n trả 2xx cho update đó. n8n tắt thì update nằm lại ở Telegram và được gửi lại khi n8n sống. Mọi xử lý vẫn phải chịu được việc lặp (idempotent), như `docs/contracts/telegram.md`.
- **Thứ tự:** `host_bridge` đẩy từng update một, theo `update_id`, chờ 2xx rồi mới đẩy update kế.
- **Bấm hai lần cùng một nút:** chỉ một lần chạy tiếp (giữ hành vi đã kiểm tay 2026-11-19). Lượt bấm thứ hai nhận tin "đã xử lý".
- **Secrets / infrastructure to add to `.env.example`:** không thêm khóa. Dùng `TELEGRAM_BOT_TOKEN`, `HOST_BRIDGE_SECRET`, `N8N_BASE_URL` (mặc định `http://localhost:5678`) đã có.
- **Tunable business parameters:** không có. Thời gian long-poll là hằng số có tên `TELEGRAM_POLL_TIMEOUT_SECONDS` (đổi từ `0` sang 25), trần chờ n8n trả lời là hằng số. Bảng `settings.telegram_offset` bỏ (offset do `host_bridge` giữ trong một file dưới `CAMFLOW_DATA_ROOT`, không phải `.env`).
- **Enums / named constants:** đường Webhook `telegram_update`, nhãn trả lời `Đã nhận`, các mã lỗi relay; viết thành hằng số cạnh nơi dùng.

## 3. Database & interfaces
- **Schema changes:** `None` (không có database; bỏ một dòng khóa trong bảng `settings` thì sửa `docs/contracts/data_tables.md`).
- **API / module signatures:**
  - Module mới `host_bridge/src/telegram/` (vòng long-poll, hàng đẩy sang n8n, `answerCallbackQuery`, file offset). Khởi động cùng `server.ts`, dừng êm khi tắt.
  - `POST /telegram/get-updates` giữ lại cho chẩn đoán nhưng không còn được n8n gọi theo chu kỳ.
  - Hàm thuần mới trong `host_bridge/src/logic/` cho định tuyến `callback_query` (kết quả: `resume`, `ask`, `cancel_*`, `prompt`, `stale` kèm lý do).
  - n8n: workflow `telegram_inbox` (Webhook, Header Auth `X-Bridge-Secret`, credential `host_bridge_secret`) thay Schedule của `telegram_poller`. Webhook nghe trên `127.0.0.1`. Quy tắc "bot không bật webhook" nghĩa là **không gọi `setWebhook` của Telegram**; Webhook nội bộ này Telegram không biết tới. Cần ADR mới thay một phần 0004.
  - Cập nhật `docs/contracts/telegram.md`, `host_bridge_api.md`, `data_tables.md`, `docs/runbook/telegram.md`, `ARCHITECTURE.md` trong cùng commit với thay đổi.
- **External services:** Telegram Bot API (`getUpdates`, `answerCallbackQuery`) qua client có sẵn; bản giả trong test là `fetchImpl` giả của `client.ts` (đã dùng ở `telegram-client.test.ts`). n8n Webhook trong test là một server HTTP giả. Hợp đồng kiểm: `docs/contracts/telegram.md`.

## 4. Acceptance criteria
- [x] `TGL-1` Bấm nút: `host_bridge` gọi `answerCallbackQuery` ("Đã nhận") ngay khi nhận update, trước khi gọi n8n. Test: bản giả đo thời gian từ lúc nhận đến lúc gọi `answerCallbackQuery` dưới 1 giây khi n8n giả bị treo. Xem: Bắp Đại Ca bấm một nút duyệt trên điện thoại, nút ngừng xoay gần như tức thì.
- [x] `TGL-2` `host_bridge` long-poll `getUpdates` (`timeout` = hằng số 25 giây) và đẩy từng update, theo thứ tự `update_id`, sang Webhook n8n; chỉ chuyển offset sau khi n8n trả 2xx. Test: n8n giả trả 500 hoặc tắt → update được gửi lại, không mất, không nhảy offset; n8n sống lại thì nhận đủ theo thứ tự.
- [x] `TGL-3` `telegram_poller` không còn Schedule 10 giây; update đi vào qua Webhook `telegram_inbox`, một update một execution. Test: `validate-workflows.mjs` và test workflow chấp nhận Webhook nội bộ, cấm node Execute Command, không có Schedule của poller. Xem: workflow trong n8n UI.
- [x] `TGL-4` Nút cũ, hết hạn, đã xử lý hoặc không hợp lệ: nút đã ngừng xoay bằng "Đã nhận" (TGL-1), rồi n8n gửi tin ngắn nêu lý do (nhóm lý do giữ như cũ: "Đã hết hạn", "Đã xử lý", "Không tìm thấy lượt duyệt", "Nút không hợp lệ"). Test: hàm định tuyến thuần cho từng lý do; workflow gửi đúng tin.
- [x] `TGL-5` (chỉ test, chưa thấy trên máy thật) Bấm hai lần cùng một nút liên tiếp: `Resume approval` chạy đúng một lần; lần hai nhận tin "đã xử lý". Test: hai update `callback_query` cùng `approval_id` liên tiếp qua hàm định tuyến thuần và qua bản giả n8n.
- [x] `TGL-6` Định tuyến `callback_query` (resume, ask, cancel_ask, cancel_back, cancel, prompt, stale) là hàm thuần trong `host_bridge/src/logic/` có test; Code node `Route updates` không còn chứa quyết định cho `callback_query`, chỉ đổi dạng dữ liệu. Test: bộ test cho hàm thuần cùng các trường hợp mà `Route updates` hiện xử lý (`telegram_poller.json:144`).
- [x] `TGL-7` Mỗi update ghi một dòng nhật ký JSONL: `update_id`, `kind`, `received_at`, `answered_at`, `forwarded_at`, `n8n_status`; không ghi nội dung tin, không ghi token. Xem: Bắp Đại Ca đọc nhật ký sau vài lần bấm thật, thấy `answered_at − received_at` dưới 1 giây.
- [x] `TGL-8` Vòng long-poll khởi động và dừng êm cùng `host_bridge`; lỗi 409 (có lệnh `getUpdates` khác, hoặc còn webhook) và lỗi mạng đều dừng chờ rồi thử lại có giãn cách, báo qua `/health` (trường trạng thái long-poll) và, khi lỗi liên tiếp đủ ngưỡng, `host_bridge` tự gửi một tin Telegram tới chat đã biết (không qua `error_handler`, vì lúc đó chính n8n có thể đang hỏng; amend 2026-12-10); token không lọt vào nhật ký hay phản hồi. Test: client giả trả 409, 502, ngắt mạng.
- [x] `TGL-9` Không có chỗ nào gọi `setWebhook`; Webhook n8n chỉ nghe `127.0.0.1` và từ chối khi thiếu hoặc sai `X-Bridge-Secret`. Test: yêu cầu thiếu bí mật nhận 401/403; kiểm `infra/docker-compose.yml` vẫn bind `127.0.0.1:5678`.
- [x] `TGL-10` (còn nợ kiểm tay: /retry, video, tắt/bật n8n) Mọi lệnh gạch chéo và luồng nút hiện có chạy y như cũ qua đường mới (ít nhất `/ping`, `/intake`, nút duyệt ảnh, Góp ý rồi gõ chữ, Huỷ hẳn, Lấy prompt, `/retry`, gửi video). Cổng đầy đủ xanh: `python .hooks/kit.py check --full`. Xem: Bắp Đại Ca chạy bảng kiểm tay trong `docs/runbook/telegram.md` (mục kiểm mới).
- [x] `TGL-11` (amend 2026-12-10) Khi vòng nhận của `host_bridge` đang chạy, `POST /telegram/get-updates` trả 409 `TELEGRAM_INBOX_RUNNING` và không gọi Telegram (tránh 409 từ Telegram hoặc đẩy offset vượt các update chưa sang n8n); khi chạy với `--no-telegram-inbox` route hoạt động như cũ. Test: route với trạng thái giả `running` true/false.

## 5. Edge cases
- n8n đang khởi động lại hoặc workflow `telegram_inbox` chưa active: update không mất; `host_bridge` thử lại có giãn cách và `/health` báo n8n không nhận.
- `host_bridge` khởi động lại giữa lúc đẩy: có thể gửi lại một update đã đẩy nhưng chưa xác nhận offset; xử lý idempotent như hiện nay. Mất file offset thì Telegram gửi lại các update chưa xác nhận (không quá 24 giờ theo Telegram), chấp nhận.
- Hai tiến trình cùng `getUpdates` cùng token (409): không nhảy offset, báo `TELEGRAM_POLL_CONFLICT` như hợp đồng hiện có.
- Một update xử lý lâu (video 120 giây, `Track task` chờ): execution của update đó chạy riêng, `host_bridge` chỉ chờ n8n nhận (2xx tức thì từ Webhook "trả lời ngay") chứ không chờ xử lý xong. Ngoại lệ (amend 2026-12-10): nút duyệt và câu trả lời gõ chữ thì n8n chỉ trả lời sau khi ghi bảng approvals (giữ thứ tự cho TGL-5), nên `host_bridge` chờ lâu hơn; thời hạn chờ là `executionTimeout` của `telegram_poller` cộng 30 giây, để không gửi lại update trong lúc lượt đầu còn chạy. Khoá cho khoảng giữa nhận và "claim" approval nằm trong TGL-5; nếu cần, plan chọn cách khoá.
- Tin từ chat khác `settings.telegram_chat_id`: bỏ qua như cũ, không `answerCallbackQuery` cho nút của chat lạ (tránh làm lộ bot đang chạy).
- Nút bấm khi cầu dao/Flow đang bận: nút vẫn ngừng xoay (TGL-1), việc thật làm sau. Khi n8n chậm (amend 2026-12-10): các update xử lý tuần tự, nên nếu một lượt duyệt trước đó đang chờ n8n (đo được p95 2,5 giây, một lần 16,6 giây do mạng tới Telegram treo) thì nút bấm sau chờ tới khi lượt đó xong mới ngừng xoay. Chấp nhận, không làm "ghi đã nhận trước" (YAGNI).
- Quay lại cách cũ khi lỗi: giữ nhánh git cũ; runbook ghi cách bật lại Schedule và tắt vòng long-poll. Hai đường không được chạy cùng lúc (sẽ 409).

## 6. Change log
- 2026-12-10: created. Phạm vi chỉ Telegram; các phần khác của app (review, refactor, tốc độ) làm ở đợt sau.
- 2026-12-10 (amend, sau `/bap-review`): `TGL-8` báo lỗi kéo dài bằng tin Telegram do `host_bridge` gửi; thêm `TGL-11` (chặn `/telegram/get-updates` khi vòng nhận chạy); sửa hai edge case (update chậm, n8n chậm) cho đúng cách đang chạy.
