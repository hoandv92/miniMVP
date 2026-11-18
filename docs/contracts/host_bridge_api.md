# Hợp đồng: host_bridge HTTP API

host_bridge là dịch vụ Node + TypeScript chạy **ngoài Docker**, trong phiên Windows của Bắp Đại Ca (cần Chrome đã đăng nhập Google). n8n gọi nó qua HTTP. Nó có ba nhóm việc:

1. `files/*`: chuyển, chép, dọn thư mục SKU. n8n không tự xóa hay di chuyển thư mục.
2. `flow/*`: chạy job sinh ảnh bằng module Flow (theo `docs/specs/flow-automation-spec.md`, chỉ Direct Canvas).
3. `logic/*`: **hàm thuần, không trạng thái**, chứa mọi luật cứng của nghiệp vụ. n8n đọc Data Tables, gửi dữ liệu vào, nhận kết quả. Mọi hàm `logic/*` phải có unit test.

## Quy ước chung

- **Cổng và địa chỉ:** `HOST_BRIDGE_PORT` (mặc định 8790), `HOST_BRIDGE_BIND` (mặc định `127.0.0.1`). Container n8n gọi tới `http://host.docker.internal:<port>`. Task P0 phải **kiểm** container có tới được địa chỉ bind không. Nếu không, bind vào giao diện mạng của Docker/WSL hoặc `0.0.0.0`, kèm luật tường lửa Windows chỉ cho dải mạng đó. Ghi kết quả vào `docs/decisions/`.
- **Xác thực:** mọi đường dẫn trừ `GET /health` đòi header `X-Bridge-Secret: <HOST_BRIDGE_SECRET>`, so sánh thời gian hằng. Sai thì trả `401 UNAUTHORIZED` và không ghi gì (chỉ một dòng nhật ký, không chứa giá trị header). Xác thực chạy trước định tuyến: đường dẫn không tồn tại mà thiếu secret cũng nhận 401.
- **Đường dẫn:** API chỉ nhận **SKU** và **đường dẫn tương đối trong thư mục SKU** (ví dụ `02_images/round_1/image_3.jpg`), không bao giờ nhận đường dẫn tuyệt đối. host_bridge tự ghép với `CAMFLOW_DATA_ROOT`, chuẩn hóa, rồi từ chối nếu kết quả nằm ngoài `inbox\` hoặc `sku\`. Có `..`, ký tự ổ đĩa hoặc đường dẫn UNC thì trả `400 PATH_INVALID`. Nhận cả `/` và `\`; cũng trả 400 khi có đoạn rỗng, đoạn chỉ gồm dấu chấm, tên kết thúc bằng dấu chấm/khoảng trắng, ký tự điều khiển, ký tự `<>:"|?*`, tên thiết bị Windows (`CON`, `NUL`, `COM1`…) hoặc dài quá 200 ký tự. SKU sai mẫu → `422 SKU_INVALID`.
- **SKU:** khớp `^[A-Z][A-Z0-9]{2,15}$` (Giả định; đổi trong `settings.sku_pattern` nếu Bắp Đại Ca dùng dạng khác).
- **Lỗi:** luôn trả `{"error": {"code": "SNAKE_CASE", "message_vi": "...", "action_vi": "..."}}`. `message_vi` nêu nguyên nhân, `action_vi` nêu việc cần làm. Không có lỗi trần kiểu "Timeout".
- **Nhật ký:** mỗi yêu cầu ghi một dòng JSON vào `CAMFLOW_DATA_ROOT\logs\host_bridge-YYYY-MM-DD.jsonl` (thời điểm, đường dẫn, SKU, mã kết quả, thời gian xử lý). Không ghi secret, không ghi nội dung ảnh. Dạng dòng: `{"ts": "<ISO UTC>", "method", "path" (không có query string), "sku" (hoặc null), "status", "duration_ms"}`; ngày trong tên file tính theo múi giờ `Asia/Phnom_Penh`. Ghi nhật ký lỗi thì không làm hỏng yêu cầu.
- **Mapping đường dẫn với n8n:** n8n thấy `CAMFLOW_DATA_ROOT` ở `/data` (bind mount). Hai bên chỉ trao đổi đường dẫn tương đối, nên không cần đổi qua lại.

## Sức khỏe

### `GET /health`
`200 {"ok": true, "version": "x.y.z", "flow": {"state": "idle|running|paused", "reason_vi": null}}`

## files/*

### `POST /files/intake` (INT-1)
Vào: `{"sku": "A0123"}`
- Có `inbox\A0123\`, chưa có `sku\A0123\` → chuyển cả thư mục thành `sku\A0123\00_source\`, tạo các thư mục `01_analysis` … `05_result` và `video\`.
- Ra `200`: `{"sku", "source_files": [{"path", "kind": "image|video|other", "bytes"}], "product_info_text": "<nội dung file hoặc null>"}`.
- Lỗi: `INBOX_NOT_FOUND` (404), `SKU_EXISTS` (409, kể cả khi chỉ còn dòng dữ liệu: n8n kiểm Data Tables trước, host_bridge kiểm thư mục), `SKU_INVALID` (422).
- Chuyển nguyên tử theo cách của Windows: đổi tên trong cùng ổ đĩa. Khác ổ thì chép xong, kiểm đủ file rồi mới xóa nguồn.

### `POST /files/find-video` (VID-1)
Vào: `{"sku"}` → `{"status": "found|none|multiple", "path": "video/clip.mp4", "candidates": [...]}`. Thứ tự: `video\` (lấy file mới nhất nếu nhiều) → `00_source\` (chỉ khi đúng một file `.mp4`/`.mov`). Trả cả `bytes`.

### `POST /files/prepare-round` (IMG-2)
Vào: `{"sku", "round": 2, "keep": [1, 3, 5, 6]}` → tạo `02_images\round_2\`, chép `image_<n>.*` của vòng trước cho các số trong `keep`. Ra danh sách file.

### `POST /files/approve-round`
Vào: `{"sku", "round"}` → chép bộ của vòng đó sang `02_images\approved\` (ghi đè thư mục `approved` cũ). Ra danh sách file theo thứ tự `image_1` … `image_6`.

### `POST /files/write-json` và `POST /files/write-text`
Vào: `{"sku", "path": "01_analysis/brief.json", "content": {...}}`. Chỉ cho phép đuôi `.json`, `.txt`, `.md` và chỉ trong thư mục SKU. Ghi nguyên tử: ghi file tạm rồi đổi tên.

### `POST /files/cleanup` (LIF-1)
Vào: `{"sku", "mode": "failed|win_rounds"}`
- `failed`: chỉ chạy khi `05_result\verdict.txt` ghi `failed` và `verdict_at` cách hiện tại ≥ `trash_days` (n8n truyền `trash_days`). Xóa cả `sku\A0123\`. host_bridge **tự đọc** `verdict.txt` để kiểm, không tin dữ liệu n8n gửi.
- `win_rounds`: chỉ chạy khi `verdict.txt` ghi `win`. Xóa các thư mục `02_images\round_*`, giữ `approved\`.
- Sai điều kiện → `CLEANUP_REFUSED` (409), không xóa gì.

## flow/*

### `POST /flow/jobs` (IMG-2, FLW-*)
Vào (ánh xạ hợp đồng mục 3.1 của spec điều khiển Flow):
```json
{
  "jobId": "A0123-r2-20261118T101500",
  "sku": "A0123",
  "round": 2,
  "projectKey": "A0123",
  "defaults": {"aspectRatio": "3:4", "imagesPerShot": 1, "model": "<settings.flow_model>"},
  "shots": [
    {"shotId": "2", "promptText": "...", "referenceImages": ["01_analysis/reference/ref_1.jpg"]}
  ]
}
```
- `outputDir` do host_bridge tự đặt: `sku\A0123\02_images\round_<n>\`. Ảnh ghi thành `image_<shotId>.<đuôi thật>`.
- Ảnh tham chiếu đặt tên duy nhất theo nội dung (gắn hash) trước khi tải lên Flow (spec Flow 7.4, bẫy B6).
- Ra `202 {"jobId", "queued_position"}`. Job chạy tuần tự, một tab, giãn cách theo `settings.flow_send_interval_ms`.
- Khi cầu dao đang mở (`paused`): `409 FLOW_PAUSED` kèm lý do, không nhận job mới.

### `GET /flow/jobs/{jobId}`
Ra `manifest.json` của job (spec Flow 3.2) + `{"status": "queued|running|completed|paused|failed"}`. n8n hỏi mỗi 20 giây tới khi xong.

### `POST /flow/resume`
Mở lại cầu dao sau khi Bắp Đại Ca kiểm Chrome (`/resume_flow`). Cảnh đang `pending` chạy tiếp; không tự chạy lại cảnh `interrupted`.

### `POST /flow/open-login`
Mở cửa sổ Chrome của hồ sơ module tại `https://flow.google.com/` để Bắp Đại Ca tự đăng nhập. host_bridge không bao giờ nhập mật khẩu.
- Không có thân yêu cầu. Chrome chưa chạy thì host_bridge tự mở Chrome sạch 4 cờ rồi nối CDP; đã chạy thì đưa tab Flow duy nhất lên trước, không mở tab mới.
- Ra `200 {"ok": true, "message_vi": "..."}`.
- Lỗi: `CHROME_NOT_FOUND` (503), `CHROME_CONNECT_FAILED` (503), `FLOW_UNREACHABLE` (503), `FLOW_UNAVAILABLE` (503, host_bridge chạy mà chưa dựng phiên Chrome), `CDP_PORT_INVALID` (500, cổng 9229 hoặc sai), `PROFILE_DIR_INVALID` (500).

## logic/* (hàm thuần, có test)

| Đường dẫn | Vào | Ra | Tiêu chí |
| --- | --- | --- | --- |
| `/logic/parse-product-info` | `{"text"}` | `{"fields": {...}, "errors": [...]}`; bắt buộc `fanpages`, `sell_price_usd`; `promo` không được chứa số tiền | INT-1 |
| `/logic/merge-brief` | `{"product_info", "ai_suggestion", "user_edits"}` | brief có `source: ai|user` cho mỗi mục; `product_info` thắng `user_edits` thắng AI | INT-2 |
| `/logic/parse-edits` | `{"text"}` (dạng `key: value` mỗi dòng) | `{"edits", "errors"}`; từ chối khóa không cho sửa (`sell_price_usd`, `promo`, `budget_vnd` chỉ sửa trong file) | INT-2 |
| `/logic/pick-scenes` | `{"category", "scenes", "recent_scene_ids", "n": 5, "explore_ratio": 0.3, "seed"}` | `{"scene_ids"}`; có `seed` để test lặp lại được | IMG-1 |
| `/logic/parse-feedback` | `{"text", "image_count": 6}` | `{"items": [{"image_no", "note"}], "redo": [2, 4], "errors"}`; dạng "2,4: tay méo; 4: sai màu nắp" | IMG-2 |
| `/logic/check-post` | `{"text_vi", "promo"}` | `{"ok", "problems"}`: không ký hiệu tiền tệ, không số ngoài đoạn khuyến mãi | TXT-1 |
| `/logic/check-opening` | `{"opening_line", "history": [{"fanpage", "opening_line", "posted_at"}], "fanpage", "now", "days": 60}` | `{"duplicate": bool, "match"}`; so sau khi chuẩn hóa khoảng trắng, dấu câu, hoa thường | TXT-1 |
| `/logic/fill-templates` | `{"texts": {...}, "values": {"PRICE", "PROMO", "POLICY", "SHOP"}}` | `{"filled", "unfilled_placeholders"}`; giá định dạng `$29` | TXT-2 |
| `/logic/check-khmer` | `{"texts", "shop_name", "allowed_numbers"}` | `{"ok", "problems"}`: không còn chữ Việt (ký tự có dấu tiếng Việt), không còn `{...}`, không số lạ, có tên shop đúng | KM-1 |
| `/logic/schedule-slots` | `{"mode": "now|next_day", "now", "taken": [...], "count", "start_time": "00:05", "interval_min": 15, "timezone": "Asia/Phnom_Penh"}` | `{"slots": [...]}` ISO có múi giờ | SCH-1 |
| `/logic/names` | `{"sku", "page_code", "date", "seq"}` | `{"campaign", "adset", "ad", "message_template"}` theo AD-1 | ADS-1 |
| `/logic/check-budget` | `{"budget_vnd", "cap_vnd"}` | `{"ok", "problem_vi"}` | ADS-1 |
| `/logic/report-rows` | `{"insights", "existing_keys", "header", "date"}` | `{"rows", "skipped"}` đúng RP-2 | RPT-1 |
| `/logic/validate-ai` | `{"schema": "brief|script|scores|drafts|quick_replies|translation", "payload"}` | `{"ok", "errors"}` theo `docs/contracts/ai_calls.md` | INT-2, IMG-2, TXT-*, KM-1 |

Thêm hàm mới vào `logic/*` thì cập nhật bảng này trong cùng commit.
