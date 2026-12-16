# Runbook: Telegram (P2)

## Đã làm (2026-11-19)
- Bot dùng polling. `POST /telegram/delete-webhook` đã gọi thật một lần qua host_bridge, sau đó `getUpdates` chạy được (không còn 409).
- Credential trong n8n: `telegram_bot` (Telegram API, Bắp Đại Ca tạo, dùng để gửi tin) và `host_bridge_secret` (Header Auth `X-Bridge-Secret`, tạo bằng API n8n từ `HOST_BRIDGE_SECRET` trong `.env`, dùng cho node HTTP gọi host_bridge).
- `TELEGRAM_BOT_TOKEN` trong `.env` chỉ host_bridge đọc (relay `/telegram/*`). Sau khi đổi `.env` phải khởi động lại host_bridge theo `infra/windows/README.md`.

## Thiết kế hiện tại (ADR 0014, 2026-12-10)
- host_bridge long-poll `getUpdates` của Telegram (không còn n8n poll mỗi 10 giây). Mỗi update, host_bridge đẩy sang webhook nội bộ của n8n `telegram_inbox` (đường dẫn `/webhook/telegram-update`, chỉ nghe `127.0.0.1`, kiểm `X-Bridge-Secret`), từng update một theo thứ tự `update_id`.
- Workflow `telegram_poller` nhận update qua webhook đó. Nó phải ở trạng thái ACTIVE, nếu không n8n trả lỗi và host_bridge giữ update để gửi lại.
- Offset nằm trong file của host_bridge `<CAMFLOW_DATA_ROOT>\logs\telegram_offset.json` (mặc định `D:\camflow\logs\telegram_offset.json`). Offset chỉ tăng sau khi n8n trả 2xx, nên update không mất khi n8n tắt. Dòng `settings.telegram_offset` cũ không còn workflow nào đọc.
- Bấm nút inline thì host_bridge trả lời Telegram "Đã nhận" ngay (vòng xoay trên nút dừng lại), rồi mới chuyển update sang n8n. Lý do từ chối (nút cũ, đã xử lý, hết hạn) đến sau dưới dạng tin ngắn.
- Lệnh và lượt duyệt vẫn do workflow và `/logic/*` của host_bridge quyết định, không đổi.

## telegram_poller
- Trigger là webhook `telegram-update` (một update mỗi lần thực thi, không còn Schedule 10 giây, không còn `executionTimeout` 9 giây, không còn `timeout=0`).
- Không lưu execution thành công (chỉ lưu lỗi) để khỏi phình ổ đĩa.
- Workflow gắn credential Telegram theo **tên** `telegram_bot` (API không cho liệt kê credential để lấy id). `push.mjs` lấy id từ workflow đang chạy trên n8n: credential trùng tên, không có thì credential duy nhất cùng loại (in ra dòng `telegram_bot → credential "…"`); có nhiều mà không cái nào trùng tên thì dừng, không đẩy gì. Dựng lại n8n trên máy khác: tạo credential trùng tên.
- Workflow ghi cứng id của hai Data Table (`settings`, `skus`). Dựng lại n8n trên máy khác thì phải sửa id (xem `docs/runbook/restore.md` khi có).
- Tin từ chat khác `settings.telegram_chat_id` bị bỏ qua, dòng cảnh báo nằm trong nhật ký n8n (không ghi nội dung tin).
- Khi n8n tắt hoặc `telegram_poller` không ACTIVE: tin gửi trong lúc đó vẫn tới, host_bridge giữ offset và gửi lại khi n8n sống (không mất tin). Tin Telegram chỉ bị "treo" chứ không bị bỏ.

## Thiết lập webhook mới trên n8n (làm một lần)
1. Đẩy workflow: `node n8n/scripts/push.mjs telegram_poller.json` (script chỉ đẩy, không kích hoạt; kiểm lỗi trước khi đẩy).
2. Kích hoạt `telegram_poller` trong giao diện n8n (Active). Không kích hoạt thì không có nơi nhận update.
3. Kiểm credential `host_bridge_secret`: loại Header Auth, tên header đúng `X-Bridge-Secret`, giá trị bằng `HOST_BRIDGE_SECRET`. Đây là credential mà các node HTTP khác đang dùng, không tạo credential riêng.
4. Khởi động lại host_bridge (xem `infra/windows/README.md`, mục "Khởi động lại host_bridge sau khi đổi code").
5. Kiểm `http://127.0.0.1:8790/health`: trường `telegram_inbox.running` phải là `true`. Nếu `last_error_code` có giá trị, đọc mã đó trước khi làm tiếp.

## Kiểm tay (TGL)
Làm trên điện thoại, với bot thật. Dùng một SKU thử đang ở bước duyệt ảnh. **Cảnh báo:** `meta_dry_run` và `pancake_dry_run` hiện đang là `false` trong n8n. Chỉ bấm các nút không dẫn tới đăng bài hay tạo chiến dịch. Nếu không chắc nút nào dẫn tới đâu, hỏi trước khi bấm.
1. Nhắn `/ping`: trong khoảng 2 giây trả "pong", giờ máy, `host_bridge: OK`, trạng thái cầu dao Flow.
2. Bấm một nút duyệt ảnh: biểu tượng đang chờ trên nút dừng ngay (không đợi vài giây), tin "Đã nhận" hiện thoáng qua, và bước kế tiếp của lượt đó chạy.
3. Bấm "Góp ý", rồi gõ một câu: bot nhận chữ đó làm góp ý của lượt duyệt, lượt tiếp tục chạy với góp ý đó.
4. Bấm "Huỷ hẳn": bot hỏi xác nhận. Bấm "Quay lại" thì bảng duyệt trở về, không có gì bị huỷ. Bấm xác nhận thì lượt bị huỷ.
5. Bấm "Lấy prompt": prompt hiện ra, còn bảng duyệt vẫn mở và vẫn bấm được.
6. Nhắn `/retry <SKU>` cho một SKU đã có bước lỗi: bot xếp lại bước đó theo quy tắc của host_bridge (`/logic/route-command`).
7. Nhắn `/intake <SKU>` khi SKU còn trong `inbox`: đúng như mục INT-3 bên dưới.
8. Gửi một video có chú thích là mã SKU: host_bridge nhận video và trả lời theo kiểm tra chú thích (VID-1). Chú thích sai mẫu thì bot báo lỗi, không lưu.
9. Bấm cùng một nút hai lần liên tiếp: chỉ một lần chạy tiếp. Lần bấm thứ hai nhận tin "Đã xử lý".
10. Bấm nút của một lượt duyệt đã cũ (đã trả lời hoặc đã hết hạn): nhận tin ngắn nêu lý do (ví dụ "Đã xử lý", "Đã hết hạn"), không chạy lại gì.
11. Tắt n8n rồi bật lại (dừng và chạy lại dịch vụ n8n như đang chạy trên máy): gửi một tin trong lúc n8n tắt, khi bật lại tin đó phải được xử lý (không mất). Ghi lại thời điểm để so sánh với nhật ký.

Kết quả kiểm tay ghi vào mục "Đã kiểm" bên dưới, kèm ngày và số mục đạt.

## Thử độ trễ và đo
- Mục tiêu: bấm nút đến lúc host_bridge trả "Đã nhận" dưới 1 giây (TGL-1).
- Nhật ký: `<CAMFLOW_DATA_ROOT>\logs\telegram_inbox.jsonl` (mặc định `D:\camflow\logs\telegram_inbox.jsonl`). Mỗi dòng là một update với các trường `update_id`, `kind` (`callback`, `message`, `other`), `received_at` (lúc getUpdates trả về), `answered_at` (lúc trả lời Telegram xong, `null` nếu không trả lời), `forwarded_at` (lúc n8n nhận, `null` nếu không nhận), `n8n_status`. Nhật ký không chứa nội dung tin, token hay tên người.
- Độ trễ bấm nút = `answered_at` − `received_at` của dòng `kind = callback`. Đo p50 và p95 (ms):

```powershell
$ms = Get-Content "D:\camflow\logs\telegram_inbox.jsonl" | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.kind -eq 'callback' -and $_.answered_at } | ForEach-Object { ([datetimeoffset]$_.answered_at - [datetimeoffset]$_.received_at).TotalMilliseconds } | Sort-Object
$n = $ms.Count; "n=$n p50=$([math]::Round($ms[[math]::Floor(($n - 1) * 0.5)]))ms p95=$([math]::Round($ms[[math]::Floor(($n - 1) * 0.95)]))ms"
```

- Đạt khi p95 dưới 1000 ms. `forwarded_at` − `received_at` là thời gian đẩy sang n8n, không tính vào mục tiêu TGL-1. Nếu `n` nhỏ hơn 20, kết quả chỉ mang tính tham khảo.

## Quay lại cách cũ (rollback)
Dùng khi long-poll của host_bridge hỏng và không sửa nhanh được. Không chạy hai cách cùng lúc: nếu cả host_bridge và `telegram_poller` cùng lấy update, Telegram trả 409 và host_bridge báo `TELEGRAM_POLL_CONFLICT`.
1. Dừng long-poll: khởi động host_bridge với cờ `--no-telegram-inbox`. Cách khởi động hiện tại: `infra/windows/run-host-bridge.ps1`, dòng 33, `$CmdArgs = '/d /c npm --prefix "{0}" start >> "{1}" 2>&1'`. Thêm `-- --no-telegram-inbox` vào sau `start`. Chạy tay thì dùng `npm --prefix host_bridge start -- --no-telegram-inbox`. Khi đó `/health` báo `telegram_inbox.running` là `false`.
2. Khôi phục `telegram_poller` cũ từ git, cùng với bộ kiểm workflow cùng đời (bộ kiểm hiện tại có luật `TELEGRAM_POLL_SCHEDULE` từ chối bản có Schedule, nên `push.mjs` sẽ không đẩy): `git checkout ab2bbf4 -- n8n/workflows/telegram_poller.json` rồi `git checkout ab2bbf4~1 -- n8n/scripts/lib/workflows.mjs` (`ab2bbf4` là commit cuối còn bản có Schedule 10 giây; `ab2bbf4~1` là bộ kiểm trước khi có luật mới; đã thử: `validate-workflows.mjs` đạt với cặp này). Đẩy bằng `node n8n/scripts/push.mjs telegram_poller.json`, kích hoạt workflow trong n8n. Xong việc rollback thì `git checkout HEAD -- n8n/workflows/telegram_poller.json n8n/scripts/lib/workflows.mjs` để trả lại bản mới trong repo (đừng commit hai file cũ).
3. Khôi phục dòng `telegram_offset` trong bảng Data Table `settings`: lấy số `offset` trong `<CAMFLOW_DATA_ROOT>\logs\telegram_offset.json`, ghi vào dòng `telegram_offset` (tạo dòng nếu thiếu) bằng giao diện n8n. Không để giá trị cũ hơn, nếu không Telegram gửi lại tin đã xử lý.
4. Kiểm: `/ping` trả lời trong khoảng 15 giây, và `telegram_inbox.running` là `false`.
5. Muốn quay lại thiết kế mới: bỏ cờ, làm lại mục "Thiết lập webhook mới trên n8n", và gỡ kích hoạt `telegram_poller` cũ trước khi bật lại long-poll.

## Kiểm tay cũ (2026-11-19)
1. `/status ABC123` (SKU không có): "Không thấy SKU ABC123."
2. `/intake A0123` khi SKU còn trong `inbox`: bot hỏi fanpage và giá USD nếu file còn thiếu, rồi luôn hiện bảng tóm tắt 5 mục (fanpage, giá, khuyến mãi, tuổi và giới tính quảng cáo; ba mục sau có mặc định) với Xác nhận, Sửa từng mục, Huỷ (INT-3). Xác nhận thì ghi `product_info.txt` và chuyển thư mục.

## request_approval (Task 4)
- `request_approval` (sub-workflow) gửi tin có nút, ghi `approvals`, rồi node Wait chờ gọi `resume_url`. Telegram node của n8n không nhận bàn phím từ biểu thức, nên workflow có 9 node gửi (một node cho mỗi số nút 1–9, mỗi hàng 3 nút) chọn bằng node `Button count`.
- n8n **không cho kích hoạt workflow** nếu sub-workflow nó gọi chưa kích hoạt: workflow nào gọi `request_approval` thì `request_approval` phải active. Lời gọi tiếp tục của node Wait đi qua đường /webhook-waiting/<execution> chung của n8n.
- `resume_url` n8n sinh dạng `http://localhost:5678/webhook-waiting/<execution>?signature=...`; `telegram_poller` và watchdog giữ nguyên đường dẫn và chữ ký, chỉ đặt gốc là `http://localhost:5678` (chạy trong cùng container n8n). URL không có dạng `/webhook-waiting/...` thì bị bỏ, không gọi.

### Kiểm tay
Lệnh thử `/demo_approval` và workflow `demo_approval` đã gỡ ở Task 5. Đã kiểm tay trên điện thoại 2026-11-19 (bấm Ok, bấm Góp ý rồi gõ chữ, bấm hai lần chỉ một lần chạy). Từ nay kiểm bằng luồng thật ở P3 (INT-2 xác nhận thông tin, IMG-2 duyệt ảnh).

## approval_watchdog và error_handler (Task 5)
- `approval_watchdog` chạy mỗi phút: lượt chờ duyệt (`waiting` hoặc `awaiting_text:*`) quá `settings.approval_remind_hours` (12) thì nhắc một lần (ghi `reminded_at`); quá `approval_expire_hours` (48) thì `state=expired`, gọi `resume_url` với `{"choice":"expired","text":""}` để execution đang chờ kết thúc (workflow nào dùng `request_approval` phải xử lý choice `expired`), nhắn Telegram và chuyển SKU sang `blocked` (ghi `status_before_block`, `last_error`). Giờ tính từ `created_at` theo settings hiện tại, nên thử nhanh bằng cách đặt tạm giá trị nhỏ (ví dụ 0.01 giờ) rồi đặt lại 12 và 48.
- `error_handler` là Error Workflow của `telegram_poller`, `request_approval`, `approval_watchdog` (mọi workflow mới phải đặt nó trong Settings → Error workflow). Tin báo: `⛔ <SKU> · <workflow> · <bước>` + `message_vi` + `action_vi` + gợi ý `/retry`. Workflow xử lý một SKU phải ném lỗi có chuỗi `[sku=A0123]` để error_handler biết SKU; lỗi từ host_bridge đã có `message_vi`/`action_vi` thì được tách ra. Lỗi trùng (cùng workflow, bước, SKU; không xét câu chữ vì câu chữ đổi khi mạng chập chờn) chỉ báo một lần mỗi 10 phút, riêng lỗi của `telegram_poller` không gắn SKU chỉ báo một lần mỗi giờ (bộ nhớ tĩnh của workflow), tránh dồn tin khi `telegram_poller` lỗi liên tục (đã thấy 6 tin giống nhau trong một phút, 2026-11-24, khi poller còn chạy mỗi 10 giây).
- Đã kiểm thật 2026-11-19 bằng SKU TEST1 (lỗi cố ý, thành `blocked` với `status_before_block=images_review`) và TEST2 (nhắc rồi hết hạn, thành `blocked`).
- API Data Table của n8n không xóa được hàng: hàng thử `TEST1`, `TEST2` (skus) và `wdtest01` (approvals) phải xóa tay trong giao diện n8n.

## Đã kiểm (TGL)
Kiểm ngày 2026-12-10 trên máy thật, bot thật. Hai cờ `meta_dry_run` và `pancake_dry_run` lúc đó theo lời Bắp Đại Ca là `true` (MeoHuHong chưa đọc lại giá trị trong n8n). Dùng hộp thoại `/intake H0377` (không đăng bài, không tạo camp).
- **Đạt (đã thấy trên điện thoại và trong nhật ký):**
  - Mục 1, `/ping`: bot trả "pong" sau khoảng 1–3 giây (Bắp Đại Ca đo tay). Tin tới host_bridge và sang n8n trong 250–300 ms; phần còn lại là n8n tải bảng và gửi trả lời.
  - Mục 2 (đường `resume`) và 3 (đường `ask`, gõ chữ) trên hộp thoại `/intake`: bấm nút chọn fanpage, gõ chữ trả lời, bấm các nút kế tiếp; mỗi bước dẫn sang câu hỏi sau, hộp thoại đi hết đến lúc Bắp Đại Ca xác nhận. Việc làm ảnh của H0377 bắt đầu sau đó (SKU `images` vòng 1).
  - Mục 4, Huỷ rồi Huỷ hẳn: hộp thoại đóng (approval `answered`), thư mục ở `inbox`, không tạo SKU. "Quay lại" chưa bấm.
  - Mục 10 (TGL-4), bấm nút trên tin gốc của hộp thoại đã đóng: nút ngừng xoay sau 949 ms, bot gửi tin "Đã xử lý", không chạy gì thêm.
- **Độ trễ nút bấm (TGL-1), 17 lần bấm thật:** host_bridge trả "Đã nhận" sau min 392, p50 830, p95 943, lớn nhất 949 ms; không có `answer_error`. n8n xử lý xong p50 1456 ms, p95 2543 ms, lớn nhất 16593 ms (lần mạng tới Telegram treo, xem dưới). Dưới 1 giây ở cả 17 lần; n dưới 20 nên chỉ mang tính tham khảo. Phần lớn 800 ms là thời gian một vòng gọi Telegram API từ máy này.
- **Đạt thêm:** Mục 5, Lấy prompt trên tin duyệt ảnh thật của H0377 (`images`, vòng 1): "Đã nhận" sau 816 ms, n8n trả lời webhook sau 401 ms, tin prompt gửi qua relay `/telegram/send-message` trong 428 ms; lượt duyệt vẫn `waiting` sau đó.
- **Đạt thêm:** Huỷ rồi Huỷ hẳn trên lượt duyệt ảnh đó: "Đã nhận" sau 821 ms và 392 ms, `/logic/approval-cancel` 2 ms; H0377 thành `cancelled`, approval `answered`.
- **Chưa kiểm:** mục 6 (`/retry`), 8 (video), 9 (bấm hai lần liên tiếp: ứng dụng Telegram không gửi lần chạm thứ hai khi lần đầu còn chờ, nên chỉ có test, chưa thấy trên máy thật), 11 (tắt n8n rồi bật lại).
- **Sự cố, có từ trước, không do đường mới:** mạng từ máy này tới Telegram thỉnh thoảng đứng vài giây đến vài chục giây (một lần nối TCP trong 12 lần mất 7,2 giây; một lệnh `curl` treo 30 giây). Hệ quả đã gặp: node `Send message` của n8n báo "The service refused the connection" lúc 12:11 UTC (tin duyệt ảnh vòng 2 của H0316, task kẹt `waiting` ở `images_review` không có lượt duyệt mở) và lúc 12:30 (câu hỏi `/intake H0377` không hiện, nhắn lại thì được); tin "Đã xử lý" đến muộn 16 giây một lần. Nút vẫn ngừng xoay đúng giờ vì host_bridge trả lời. Hướng sửa chưa làm: bật thử lại cho các node gửi tin của n8n, hoặc cho tin đi qua relay `/telegram/send-message`.
