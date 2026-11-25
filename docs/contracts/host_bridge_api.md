# Hợp đồng: host_bridge HTTP API

host_bridge là dịch vụ Node + TypeScript chạy **ngoài Docker**, trong phiên Windows của Bắp Đại Ca (cần Chrome đã đăng nhập Google). n8n gọi nó qua HTTP. Nó có ba nhóm việc:

1. `files/*`: chuyển, chép, dọn thư mục SKU. n8n không tự xóa hay di chuyển thư mục.
2. `flow/*`: chạy job sinh ảnh bằng module Flow (theo `docs/specs/flow-automation-spec.md`; chế độ chính Agent Mode nhận lô prompt JSON, Direct Canvas dự phòng, amend 2026-11-19).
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
`200 {"ok": true, "version": "x.y.z", "flow": {"state": "idle|running|paused", "reason_vi": null}, "gemini": {"configured": 3, "available": 2}}`
- Công khai (không cần secret) và luôn trả 200, kể cả khi module Flow hỏng hay Chrome chưa chạy. Gọi `/health` không bao giờ mở Chrome.
- `gemini`: số khóa đã cấu hình trong `GEMINI_API_KEYS` (`configured`) và số khóa hiện không bị cách ly tại thời điểm hỏi (`available`); không bao giờ chứa giá trị khóa (AI-1, amend 2026-11-20).
- `flow.state` lấy từ cầu dao và hàng đợi thật:
  - `paused`: cầu dao đang mở, **hoặc** job đầu hàng đang tạm dừng (cầu dao, lỗi nội bộ, hay host_bridge khởi động lại giữa job). `reason_vi` nêu lý do (lý do của cầu dao được ưu tiên). Cũng là `paused` khi module Flow không khởi động được (ví dụ không đọc được `taint.json`), `reason_vi` nêu lỗi.
  - `running`: hàng đợi còn job (đang chạy hoặc sắp chạy) và không tạm dừng, hoặc đang nâng 2K (`POST /flow/upscale`).
  - `idle`: hàng đợi rỗng, cầu dao đóng. `reason_vi` là `null` khi không `paused`.

## files/*

### `POST /files/intake` (INT-1)
Vào: `{"sku": "A0123"}`
- Có `inbox\A0123\`, chưa có `sku\A0123\` → chuyển cả thư mục thành `sku\A0123\00_source\`, tạo các thư mục `01_analysis` … `05_result` và `video\`.
- Ra `200`: `{"sku", "source_files": [{"path", "kind": "image|video|other", "bytes"}], "product_info_text": "<nội dung file hoặc null>"}`.
- Lỗi: `INBOX_NOT_FOUND` (404), `SKU_EXISTS` (409, kể cả khi chỉ còn dòng dữ liệu: n8n kiểm Data Tables trước, host_bridge kiểm thư mục), `SKU_INVALID` (422).
- Chuyển nguyên tử theo cách của Windows: đổi tên trong cùng ổ đĩa. Khác ổ thì chép xong, kiểm đủ file và dung lượng rồi mới xóa nguồn (thiếu thì giữ nguyên nguồn, xóa bản chép dở, trả `INTAKE_COPY_MISMATCH` 500). Chuyển cả cây thư mục con, tên không phải ASCII. Lỗi khác (`INTAKE_FAILED` 500) thì thư mục inbox còn nguyên và không để lại thư mục `sku\A0123` dở dang. Vào có thể kèm `sku_pattern` (từ `settings.sku_pattern`).
- Thư mục `00_source` là dữ liệu gốc: `write-json`/`write-text` trả `WRITE_FORBIDDEN` (403) nếu ghi vào đó.

### `POST /files/find-video` (VID-1)
Vào: `{"sku"}` → `{"status": "found|none|multiple", "path": "video/clip.mp4", "candidates": [...]}`. Thứ tự: `video\` (lấy file mới nhất nếu nhiều) → `00_source\` (chỉ khi đúng một file `.mp4`/`.mov`). Trả cả `bytes`.

### `POST /files/prepare-round` (IMG-2)
Vào: `{"sku", "round": 2, "keep": [1, 3, 5, 6], "images_per_set"?: 6}` → tạo `02_images\round_2\`, chép `image_S<n>.*` (hoặc `image_<n>.*`) của vòng trước cho các số trong `keep`. Ra `200 {"sku", "round", "files": [...]}`; thiếu vòng trước → `404 ROUND_NOT_FOUND`; thiếu ảnh giữ lại → `422 ROUND_INCOMPLETE`.

### `POST /files/approve-round`
Vào: `{"sku", "round", "images_per_set"?: 6}` → chép nguyên tử bộ `1..images_per_set` của vòng đó sang `02_images\approved\image_1..<N>.<ext>` (ghi đè thư mục `approved` cũ qua thư mục tạm, hỏng giữa chừng giữ nguyên `approved` cũ). Ra `200 {"sku", "round", "files": [...], "approved_names": ["image_1.jpg", ...]}`.

### `POST /files/check-approved` (IMG-2)
Vào: `{"sku", "images_per_set"?: 6}` → kiểm thư mục `02_images\approved\` (đường dự phòng bỏ ảnh tay + `/retry`), trả `200 {"sku", "ready": true|false, "files": [...], "approved_names": [...]}`.

### `POST /files/write-json` và `POST /files/write-text`
Vào: `{"sku", "path": "01_analysis/brief.json", "content": {...}}`. Chỉ cho phép đuôi `.json`, `.txt`, `.md` và chỉ trong thư mục SKU. Ghi nguyên tử: ghi file tạm rồi đổi tên.

### `POST /files/read-json`
Vào: `{"sku", "path": "01_analysis/brief.json", "sku_pattern"?}` → `200 {"sku", "path", "content"}`. Chỉ đọc `.json` trong thư mục SKU; thiếu → `404 SKU_FILE_NOT_FOUND`; JSON hỏng → `500 JSON_CORRUPT`.

### `POST /files/read-sop`
Vào: `{"path": "prompts/analyze_product.md"}` (hoặc `"fanpages.json"`, `"scenes_seed.csv"`, `"image_rules.md"`, `"writing_rules.md"`) → `200 {"path", "text"}` (đã gỡ UTF-8 BOM). Chỉ đọc `.md`, `.json`, `.csv` bên trong thư mục `sop/` của repo (n8n trong Docker chỉ gắn `/data` nên đọc `sop/` qua đường dẫn này); thiếu → `404 SOP_NOT_FOUND`.

### `POST /files/read-images` (INT-2, IMG-2)
Vào: `{"sku", "pick_source": true, "max_count"?: 5, "max_total_bytes"?: 4500000}` hoặc `{"sku", "paths": ["02_images/round_1/image_1.jpg", ...], "max_total_bytes"?: 12000000}` → `200 {"sku", "images": [{"path", "sku_path", "mime_type", "bytes", "data_base64"}], "source_files"?, "product_info_text"?}`.
- `pick_source: true`: quét `00_source`, lọc `.jpg/.jpeg/.png/.webp`, khử trùng theo SHA-256, ưu tiên ảnh ≥ 5 KB và đẩy các file nhãn/bản sao (`Mã SKU/`, `-Cover`, `Screenshot`, `(2)`) xuống sau ảnh sản phẩm chính, lấy tối đa `max_count` (mặc định 5) ảnh không vượt tổng `max_total_bytes` (mặc định 4,5 MB thô ≈ 6 MB base64 để Gemini Vision phản hồi nhanh không quá giờ), đồng thời trả kèm `source_files` và `product_info_text` phục vụ `/retry`; dưới 2 ảnh khác nhau → `422 SOURCE_IMAGES_INSUFFICIENT`.
- `paths`: đọc đúng danh sách ảnh tương đối trong thư mục SKU (dùng cho `score_images`).

### `POST /files/copy-references` (INT-2)
Vào: `{"sku", "source_files": ["Chính 1.jpg", "主图/1.webp"]}` → chép nguyên tử sang `01_analysis/reference/ref_1.<ext>`, `ref_2.<ext>`… (thay thế thư mục `reference` cũ qua thư mục tạm), trả `200 {"sku", "files": ["01_analysis/reference/ref_1.jpg", ...]}`.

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
  "defaults": {"aspectRatio": "3:4", "imagesPerShot": 1, "model": "<settings.flow_model>", "sendIntervalMs": 6000, "projectSwitchRestMs": 60000, "restartBrowserOnProjectSwitch": true,
               "flowMode": "agent", "agentBatchSize": 3, "promptStyle": "json"},
  "shots": [
    {"shotId": "S2", "promptText": "...", "referenceImages": ["01_analysis/reference/ref_1.jpg"], "aspectRatio": "3:4", "imagesPerShot": 1}
  ]
}
```
- Chỉ nhận đúng các trường trên (`aspectRatio`, `imagesPerShot` của cảnh và mọi trường trong `defaults` là tùy chọn). Trường lạ hoặc sai kiểu → `422 FLOW_JOB_INVALID`, `issues` có mã `FIELD_UNKNOWN` / `FIELD_INVALID`.
- `defaults.sendIntervalMs`: giãn cách giữa hai lượt Send (mili giây, số không âm). n8n đọc từ `settings.flow_send_interval_ms`; thiếu thì dùng 6000.
- `defaults.projectSwitchRestMs`: thời gian nghỉ trước lượt Send đầu tiên trên một `projectKey` khác với lượt Send trước đó (tính cả qua các job, trong cùng một lần chạy host_bridge), dao động ±25%, tính từ lúc cảnh hoặc lô của lượt Send trước kết thúc (đã thu xong ảnh hoặc đã hỏng), để thời gian chờ ảnh không ăn vào khoảng nghỉ; giãn cách `sendIntervalMs` vẫn tính từ lúc Send. Mili giây, từ 0 đến 3 600 000; `0` là tắt; sai khoảng → `422 FLOW_JOB_INVALID` mã `PROJECT_SWITCH_REST_INVALID`. n8n đọc từ `settings.flow_project_switch_rest_ms`; thiếu thì dùng 60000 (1 phút, amend 2026-11-19). Lượt Send đầu tiên sau khi host_bridge khởi động không nghỉ. Trong lúc nghỉ, job vẫn `running`; hủy job hoặc cầu dao mở thì dừng chờ ngay (chậm nhất ~30 giây).
- `defaults.restartBrowserOnProjectSwitch`: `true`/`false`. Khi `true` (mặc định), trước lượt Send đầu tiên trên một `projectKey` khác với lượt Send trước đó, host_bridge đóng hẳn Chrome của module (lệnh CDP `Browser.close` qua đúng cổng `CHROME_CDP_PORT`, không đụng Chrome của hồ sơ khác), chờ cổng CDP đóng và tiến trình Chrome của hồ sơ module thoát (tối đa 20 giây), rồi mở lại Chrome sạch cùng hồ sơ, cùng 4 cờ; việc này làm lúc bắt đầu khoảng nghỉ `projectSwitchRestMs`, trước khi mở Project của cảnh. Lượt Send đầu tiên sau khi host_bridge khởi động và các lượt cùng `projectKey` không khởi động lại. Chrome không tắt kịp → job `paused` với mã `CHROME_CLOSE_TIMEOUT` (không mở Chrome mới, không gửi gì). Sai kiểu → `422 FLOW_JOB_INVALID`. n8n đọc từ `settings.flow_restart_browser_on_project_switch`; thiếu thì dùng `true`.
- `defaults.flowMode` (FLW-7, amend 2026-11-19): `"agent"` (mặc định khi thiếu) hoặc `"direct"`. n8n đọc từ `settings.flow_mode`. Giá trị khác → `422 FLOW_JOB_INVALID` mã `FLOW_MODE_INVALID`. Một job giữ nguyên chế độ suốt đời: host_bridge ghi chế độ đã chọn vào `job.json` lúc bắt đầu chạy; job lưu từ trước khi có trường này chạy tiếp ở `direct`. Lô Agent hỏng **không bao giờ** tự chuyển sang Direct Canvas, không tự gửi lại.
- `defaults.agentBatchSize`: số cảnh tối đa mỗi lần Send ở chế độ `agent`, số nguyên 1–5, thiếu thì 3 (bộ 6 ảnh chạy 3 + 3). n8n đọc từ `settings.flow_agent_batch_size`. Sai → `422` mã `AGENT_BATCH_SIZE_INVALID` (kiểm cả khi `direct`, dù `direct` không dùng).
- `defaults.promptStyle`: kiểu dòng cảnh trong kịch bản lô Agent, `"json"` (mặc định, đã chạy thật 20/20) hoặc `"text"` (chưa chạy thật). Sai → `422` mã `PROMPT_STYLE_INVALID`.
- Chế độ `agent` cần thêm (từ chối cả job, `422`): `defaults.model` không trống (`AGENT_MODEL_MISSING`; dòng đầu kịch bản lô nêu model); mỗi cảnh đúng 1 ảnh, nên `imagesPerShot` của `defaults` hay của cảnh, nếu có, phải là `1` (`AGENT_IMAGES_PER_SHOT_INVALID`). Từng cảnh (cảnh đó thành `error` trước khi chạm Flow, cảnh khác vẫn chạy): `shotId` bắt đầu bằng chữ cái, chỉ chữ, số, `_`, `-`, tối đa 32 ký tự (`AGENT_SHOT_ID_INVALID`, vì `[SHOT_ID: <id>]` là chìa khóa ghép ảnh); câu cảnh không có chữ số, `[`, `]`, `@`, xuống dòng (`AGENT_SCENE_FORBIDDEN_CHARS`); dòng cảnh kể cả phần bọc `N. [SHOT_ID: …] Shot #N (1x): {…}` tối đa 480 ký tự (`AGENT_SHOT_LINE_TOO_LONG`); ít nhất 1 ảnh tham chiếu (`AGENT_REFERENCE_REQUIRED`); cảnh không vừa kịch bản 2.800 ký tự kể cả khi đứng một mình (`AGENT_BATCH_TOO_LONG`).
- Chia lô ở chế độ `agent`: các cảnh `pending` theo thứ tự, tối đa `agentBatchSize` cảnh mỗi lô; cảnh khác tỉ lệ khung hoặc khác danh sách ảnh tham chiếu thì sang lô mới (mọi chip trên ô soạn áp cho mọi cảnh của một lần Send); lô sẽ vượt 2.800 ký tự thì tách tiếp. Mỗi lô **một** lần Send. Giãn cách `sendIntervalMs`, khởi động lại Chrome và nghỉ `projectSwitchRestMs` khi đổi `projectKey` áp cho từng lần Send của lô như với từng cảnh ở `direct`. Hủy job: dừng sau lô đang chạy. Chạy tiếp (`/flow/resume`): chỉ các cảnh còn `pending`, chia lô lại.
- `outputDir` do host_bridge tự đặt: `sku\A0123\02_images\round_<n>\`. Ảnh ghi thành `image_<shotId>.<đuôi thật>`.
- Ảnh tham chiếu đặt tên duy nhất theo nội dung (gắn hash) trước khi tải lên Flow (spec Flow 7.4, bẫy B6).
- Thứ tự kiểm: dạng thân yêu cầu → luật của runner (mã job, SKU, vòng, cảnh, ảnh tham chiếu có tồn tại) → hàng đợi có đang tạm dừng → mã job đã có chưa. Hỏng ở bước nào thì không ghi gì.
- Ra `202 {"jobId", "queued_position"}`. `queued_position` đếm từ 1 và **tính cả job đang chạy hoặc đang tạm dừng ở đầu hàng**: `1` nghĩa là hàng rỗng, job chạy ngay; `3` nghĩa là còn 2 job đứng trước.
- Job chạy tuần tự, một luồng, một tab, giãn cách theo `defaults.sendIntervalMs` (và `defaults.projectSwitchRestMs` khi đổi `projectKey`).
- Ảnh tham chiếu cần tải lên được chép một lần vào `<dataRoot>\flow\uploads\<tên có hash>` rồi đưa đường dẫn file đó cho hộp chọn file của Flow; file đã có cùng tên được dùng lại, thư mục này không tự dọn.
- Lỗi:
  - `400 BODY_INVALID` (không phải JSON, thân rỗng, mảng hay giá trị đơn); `400 BODY_TOO_LARGE` (thân lớn hơn 1 048 576 byte).
  - `422 FLOW_JOB_INVALID` kèm `issues: [{"code", "message_vi", "action_vi"}]` (ví dụ `REFERENCE_MISSING`, `JOB_ID_INVALID`, `SKU_INVALID`).
  - `409 FLOW_PAUSED` khi hàng đợi đang `paused` (cầu dao mở, hoặc job đầu hàng đang tạm dừng): không nhận job mới, không xếp hàng; gửi lại sau khi Bắp Đại Ca chạy tiếp. Thân lỗi có thêm lý do:
    ```json
    {"error": {"code": "FLOW_PAUSED", "message_vi": "Module Flow đang tạm dừng nên không nhận job mới: <lý do>", "action_vi": "<việc cần làm> Chỉ Bắp Đại Ca mở lại bằng /resume_flow; …",
               "reason": {"code": "FLOW_QUOTA", "kind": "quota", "message_vi": "...", "action_vi": "..."}}}
    ```
    `reason.kind`: `unusual_activity`, `quota`, `authentication`, `state_unreadable` (cầu dao), `restart` (host_bridge khởi động lại giữa job), `internal`.
  - `409 FLOW_JOB_CONFLICT`: mã job đã có (đang chờ, đang chạy hay đã xong). Muốn chạy lại thì gửi mã mới.
  - `503 FLOW_UNAVAILABLE`: host_bridge chạy mà module Flow không khởi động được (xem `/health`).
  - `500 FLOW_STATE_ERROR`, `500 FLOW_JOB_STATE_CORRUPT`, `500 FLOW_JOB_STATE_WRITE_FAILED`: không đọc/ghi được file trạng thái trong `flow\`.

### `GET /flow/jobs/{jobId}`
Ra:
```json
{"jobId": "A0123-r2-20261118T101500", "status": "queued|running|paused|completed|cancelled|failed",
 "queued_position": 2, "reason": null, "manifest": { "...": "manifest.json của job (spec Flow 3.2)" }}
```
- `status`:
  - `queued`: đã nhận, chưa chạy; `manifest` là `null`.
  - `running`: đang chạy.
  - `paused`: dừng chờ Bắp Đại Ca (cầu dao, lỗi nội bộ, hay host_bridge khởi động lại giữa job); `reason` nêu lý do.
  - `completed`: mọi cảnh đã có kết quả cuối (một số cảnh có thể `error` hoặc `interrupted`, xem `manifest`).
  - `cancelled`: bị hủy; cảnh chưa chạy thành `skipped`.
  - `failed`: job không bắt đầu được (ví dụ ảnh tham chiếu bị xóa sau khi xếp hàng, hoặc mất khỏi hàng đợi do `queue.json` hỏng); `reason` nêu lý do. Không tự chạy lại.
- `queued_position`: vị trí trong hàng (cùng nghĩa với lúc gửi job; `1` là job đầu hàng đang chạy/tạm dừng); `null` khi job không còn trong hàng.
- `reason`: `{"code", "kind", "message_vi", "action_vi"}` khi `paused` hoặc `failed`, còn lại `null`.
- `manifest` ở chế độ `agent` vẫn **theo từng cảnh** (cùng dạng như `direct`, mỗi cảnh tối đa 1 file): chỉ các cảnh của lô đang chạy là `running`; cảnh có ảnh ghép đúng thì `completed` (`files`, `flowMediaIds`, `seeds`), kể cả khi phần còn lại của lô hỏng; cảnh không có ảnh thì `error` kèm `error.code`, hoặc về `pending` khi lô làm bật cầu dao. Cảnh đã `completed` không bao giờ bị lỗi sau ghi đè. Mã lỗi riêng của chế độ `agent` trong `error.code`:
  - `FLOW_AGENT_SHOT_UNMAPPED`: Agent trả ảnh nhưng không ảnh nào mang `[SHOT_ID]` của cảnh hay đủ giống câu cảnh (ngưỡng 0,35); **không** ghép theo thứ tự.
  - `FLOW_AGENT_IMAGES_TIMEOUT`: không có ảnh dùng được cho cảnh trong 150 giây kể từ Send.
  - `FLOW_AGENT_CHAT_ERROR`: khung chat Agent báo lỗi chung ("Something went wrong" hoặc tương tự): lỗi lô, **không** bật cầu dao. Câu "unusual activity" trong khung chat thì xử như biểu ngữ bất thường: bật cầu dao, sổ đen Project, cảnh chưa có ảnh về `pending`.
  - `FLOW_IMAGE_WRITE_FAILED`: không ghi được file ảnh.
  - Lỗi thao tác Agent trên trang (cả lô thành `error`, chưa bấm Send hoặc không chắc đã Send; không tự gửi lại): `AGENT_REFERENCE_COUNT`, `AGENT_MODE_STUCK_ON`, `AGENT_MODE_NOT_ENABLED`, `AGENT_COMPOSER_UNEXPECTED`, `AGENT_PASTE_MISMATCH`, và các mã kịch bản `AGENT_BATCH_SIZE`, `AGENT_SHOT_ID_INVALID`, `AGENT_SHOT_ID_DUPLICATE`, `AGENT_SCENE_EMPTY`, `AGENT_SCENE_FORBIDDEN_CHARS`, `AGENT_SHOT_LINE_TOO_LONG`, `AGENT_BATCH_TOO_LONG`, `AGENT_HEADER_INVALID`.
- n8n hỏi mỗi 20 giây tới khi `status` là `completed`, `cancelled` hoặc `failed` (`paused` thì báo Telegram và chờ).
- Lỗi: `404 FLOW_JOB_NOT_FOUND`; `400 FLOW_JOB_ID_INVALID` khi mã job sau khi giải mã URL không khớp `^[A-Za-z0-9_-]{1,80}$` hoặc là tên thiết bị Windows (chặn `..`, `\`, `/`, ký tự điều khiển). host_bridge không bao giờ dựng đường dẫn từ mã job sai.

### `POST /flow/resume`
**Chỉ** lệnh Telegram `/resume_flow` của Bắp Đại Ca (qua n8n) gọi đường dẫn này, sau khi kiểm Chrome. Không có chỗ nào khác trong host_bridge hay n8n tự chạy tiếp: không hẹn giờ, không thử lại, không chạy tiếp khi khởi động lại.
- Thân yêu cầu tùy chọn (rỗng hoặc `{}`; nếu có thì phải là JSON đúng).
- Việc làm: đóng cầu dao (nếu đang mở); nếu job đầu hàng đang `paused` thì cho phép chạy tiếp **đúng job đó, một lần**: cảnh `pending` chạy tiếp, cảnh `interrupted` không chạy lại; xong thì hàng đợi chạy tiếp các job sau.
- Ra `200 {"ok": true, "was_paused": true|false, "resumed_job_id": "<jobId>|null", "message_vi": "..."}`. Không có gì tạm dừng → `was_paused: false`, không làm gì.
- Lỗi: `500 FLOW_STATE_ERROR` khi không ghi được `breaker.json` (cầu dao vẫn mở).

### `POST /flow/cancel`
Hủy một job (spec Flow 11: tạm dừng / chạy tiếp / hủy theo job). Vào `{"jobId"}`.
- Job đang chờ (`queued`): bỏ khỏi hàng, không bao giờ chạy, `status` thành `cancelled`.
- Job đang chạy: dừng sau cảnh hiện tại, các cảnh còn lại thành `skipped`; trả `status: "running"`, hỏi lại `GET /flow/jobs/{jobId}` để thấy `cancelled`.
- Job đang tạm dừng: hủy ngay; nếu là job đầu hàng thì hàng đợi chạy tiếp job sau (chỉ khi cầu dao đóng).
- Ra `200 {"ok": true, "jobId", "cancelled": true|false, "status"}` (`cancelled: false` khi job đã xong từ trước).
- Lỗi: `422 FLOW_JOB_INVALID` (thiếu `jobId` hoặc trường lạ), `400 FLOW_JOB_ID_INVALID`, `404 FLOW_JOB_NOT_FOUND`.

### `POST /flow/upscale` (FLW-8)
Nâng ảnh **đã duyệt** lên 2K bằng chính nút của Flow: mở Project chứa ảnh → bấm ô ảnh → nút "Download media" → mục **"2K / Upscaled"** (bấm đúng một lần) → nhận file trình duyệt tải về. Không bao giờ gọi `upsampleImage` hay endpoint Google nào bằng `fetch` tự dựng, không phóng lớn cục bộ.

Vào: `{"sku": "A0123", "files": ["image_1.jpg", "image_2.jpg"]}`
- Chỉ đúng hai trường; `files` gồm 1–6 tên file khác nhau (không phân biệt hoa thường), mỗi tên nằm **trực tiếp** trong `sku\<SKU>\02_images\approved\`, dạng `<chữ|số|_|->.jpg|.jpeg|.png|.webp`. Tên có thư mục con (kể cả `2k/…`), `..`, ổ đĩa hay đường dẫn tuyệt đối → `400 PATH_INVALID` (cùng bộ chặn `resolveSkuPath`); sai dạng khác → `422 FLOW_UPSCALE_INVALID`. File không có → `404 FLOW_UPSCALE_FILE_NOT_FOUND`.
- Tìm ảnh Flow gốc: `/files/approve-round` đổi tên khi chép, nên host_bridge so **nội dung** (SHA-256) của file trong `approved\` với các file `files[i]` trong `manifest.json` của mọi job cùng SKU; khớp đúng một ảnh thì lấy `flowMediaIds[i]` (chính là `data-media-id` của ô ảnh trên lưới Project, đã dò trên Flow thật) và `projectKey` của job → URL Project trong `projects.json`. Vì vậy chỉ nâng được ảnh do module Flow tạo khi thư mục `round_*` gốc còn (chưa `cleanup win_rounds`). Không khớp → `422 FLOW_UPSCALE_SOURCE_UNKNOWN`; khớp nhiều ảnh khác nhau → `422 FLOW_UPSCALE_SOURCE_AMBIGUOUS`; thiếu khóa trong `projects.json` → `422 FLOW_UPSCALE_PROJECT_UNKNOWN`; Project trong sổ đen → `409 FLOW_UPSCALE_PROJECT_TAINTED`. Mọi kiểm tra này chạy **trước** khi đụng Chrome.
- Ra: `sku\<SKU>\02_images\approved\2k\<tên gốc không đuôi>.<đuôi thật>` (đuôi theo định dạng thật của file Flow trả: `jpg`, `png`, `webp`), ghi nguyên tử; file cùng tên khác đuôi từ lần trước bị xóa. Cạnh dài phải **≥ 2.048 px**, không đạt thì bỏ file và báo lỗi.
- Đã có file 2K cùng tên **mới hơn hoặc bằng** file trong `approved\` → không đụng Flow, trả `status: "skipped_fresh"` (chống tốn hạn mức khi n8n gửi lại). Bộ `approved\` được duyệt lại (file mới hơn) thì nâng lại.
- Dùng chung **một làn** với job sinh ảnh: chỉ chạy khi hàng đợi rỗng; đang có job (chạy, chờ hay tạm dừng) hoặc một yêu cầu nâng 2K khác đang chạy → `409 FLOW_BUSY` (không chờ, gửi lại khi `/health` báo `idle`); cầu dao mở hoặc job đầu hàng tạm dừng → `409 FLOW_PAUSED` kèm `reason` như `POST /flow/jobs`. Trong lúc nâng 2K, `/health` báo `flow.state = "running"`; job gửi tới lúc đó vẫn được nhận và xếp hàng, chạy sau khi nâng 2K xong.
- Chạy lần lượt từng file, đồng bộ (yêu cầu HTTP chờ tới khi xong; mỗi file có thể mất tới ~3 phút; đo trên Flow thật 2026-11-19: 1 ảnh mất ~26 giây, ra JPEG 1536×2752). Lỗi đầu tiên dừng cả yêu cầu: **không tự thử lại**, file sau không chạy, file đã xong vẫn giữ trên đĩa.
- Ra `200`: `{"ok": true, "sku", "results": [{"file": "image_1.jpg", "status": "upscaled|skipped_fresh", "path": "02_images/approved/2k/image_1.png", "width": 1536, "height": 2752}]}` (`width`/`height` là `null` khi `skipped_fresh`).
- Lỗi khi đang thao tác trên Flow (`502`): `FLOW_UPSCALE_UNUSUAL_ACTIVITY` (trang hiện "We noticed some unusual activity": dừng trước mọi cú bấm; như lúc sinh ảnh, host_bridge **bật cầu dao** và ghi Project vào sổ đen, hàng đợi thành `paused` tới khi Bắp Đại Ca `/resume_flow`), `FLOW_UPSCALE_GRID_NOT_LOADED`, `FLOW_UPSCALE_IMAGE_NOT_FOUND` (đã cuộn hết lưới), `FLOW_UPSCALE_DETAIL_NOT_OPENED`, `FLOW_UPSCALE_TWO_K_OPTION_MISSING`, `FLOW_UPSCALE_CLICK_FAILED`, `FLOW_UPSCALE_RESULT_TIMEOUT` (không có file tải về trong 180 giây), `FLOW_UPSCALE_RESULT_UNREADABLE`, `FLOW_UPSCALE_TOO_SMALL`, `FLOW_UPSCALE_UI_FAILED`; `500 FLOW_UPSCALE_WRITE_FAILED`. Chrome không nối được → các mã `503` như `/flow/open-login`. Thân lỗi có thêm `click_attempted` (`true` = đã bấm mục 2K, Flow có thể đã tính hạn mức; Bắp Đại Ca kiểm trên Flow trước khi gửi lại), `file` (file đang làm khi lỗi) và `results` (các file đã xong trong cùng yêu cầu).

### Hàng đợi, khởi động lại và file trạng thái
- Một hàng đợi duy nhất, chạy lần lượt từng job (FIFO). Job đầu hàng ở lại trong hàng khi đang chạy hoặc tạm dừng; chỉ rời hàng khi `completed`, `cancelled` hoặc `failed`.
- Hàng đợi `paused` khi cầu dao mở **hoặc** job đầu hàng tạm dừng (kể cả do lỗi nội bộ khi cầu dao vẫn đóng). Khi đó không lấy job nào chạy, job đang chờ vẫn nằm nguyên trong hàng, `POST /flow/jobs` trả `409 FLOW_PAUSED`.
- Khởi động lại host_bridge: job nào đang `running` thì cảnh đang chạy thành `interrupted`, job thành `paused` (lý do `FLOW_HOST_RESTARTED`) và đứng đầu hàng; job đang chờ vẫn chờ. **Không** tự chạy lại: hàng đợi chỉ tự chạy khi không `paused`. Khởi động host_bridge không mở Chrome; Chrome chỉ mở khi job đầu tiên chạy hoặc khi gọi `/flow/open-login`.
- File (trong `CAMFLOW_DATA_ROOT\flow\`, ghi nguyên tử: file tạm rồi đổi tên; `queue.json`, `breaker.json`, `taint.json`, `job.json`, `projects.json` hỏng thì bản lỗi được giữ lại thành `<tên>.corrupt-<thời điểm>`, không bị xóa):

| File | Nội dung | Khi hỏng |
| --- | --- | --- |
| `queue.json` | `{"schemaVersion", "items": [{"jobId", "enqueuedAt"}]}`, chỉ mã job và thời điểm nhận | Hàng bắt đầu rỗng, có cảnh báo; job `queued` không còn trong hàng thành `failed` (`FLOW_QUEUE_LOST`) |
| `breaker.json` | Trạng thái cầu dao và lý do | Coi như cầu dao **mở** |
| `taint.json` | Sổ đen Project | Giữ lại các URL đọc được; không đọc được file thì module Flow không khởi động (`/health` báo `paused`) |
| `jobs\<jobId>\job.json` | Đầu vào job, `status`, lý do tạm dừng/thất bại | `GET` trả `500 FLOW_JOB_STATE_CORRUPT`; hàng đợi bỏ job này |
| `jobs\<jobId>\manifest.json` | Manifest từng cảnh (spec Flow 3.2) | `GET` trả `500 FLOW_JOB_STATE_CORRUPT` |
| `jobs\<jobId>\agent_batches.jsonl` | Chế độ `agent`: mỗi lô một dòng JSON (`at`, `jobId`, `batchIndex`, `shotIds`, `status` của lô, `decisionCode`, `mapping` từng cảnh: `method` `shot_id`/`similarity`, `score`, `mediaId`; `extras` ảnh thừa không gán; `rejections` ảnh bị loại và lý do; `seeAllClicks`, `durationMs`). Không bao giờ chứa URL ảnh. Chỉ để xem lại; nguồn sự thật vẫn là `manifest.json` | Ghi hỏng không làm hỏng lô; host_bridge không đọc lại file này |
| `projects.json` | `projectKey` → URL Project Flow | Coi như rỗng, tạo Project mới |

### `POST /flow/open-login`
Mở cửa sổ Chrome của hồ sơ module tại `https://flow.google.com/` để Bắp Đại Ca tự đăng nhập. host_bridge không bao giờ nhập mật khẩu.
- Không có thân yêu cầu. Chrome chưa chạy thì host_bridge tự mở Chrome sạch 4 cờ rồi nối CDP; đã chạy thì đưa tab Flow duy nhất lên trước, không mở tab mới.
- Ra `200 {"ok": true, "message_vi": "..."}`.
- Lỗi: `CHROME_NOT_FOUND` (503), `CHROME_CONNECT_FAILED` (503), `FLOW_UNREACHABLE` (503), `FLOW_UNAVAILABLE` (503, host_bridge chạy mà chưa dựng phiên Chrome), `CDP_PORT_INVALID` (500, cổng 9229 hoặc sai), `PROFILE_DIR_INVALID` (500).

## telegram/* (relay, token từ `.env`)
| Đường dẫn | Vào | Ra | Tiêu chí |
| --- | --- | --- | --- |
| `POST /telegram/get-updates` | `{"offset"}` (số nguyên ≥ 0) | `{"updates": [...]}`; 503 `TELEGRAM_UNAVAILABLE` khi thiếu `TELEGRAM_BOT_TOKEN`; 502 khi Telegram từ chối | TG-1, TG-3 |
| `POST /telegram/delete-webhook` | `{}` | `{"ok": true}` | TG-3 |
| `POST /telegram/send-media-group` | `{"chat_id", "sku", "files": [...] (2..10 đường dẫn tương đối trong sku/<SKU>/), "caption"? (≤ 1024 ký tự), "sku_pattern"?}` | `{"ok": true, "sku", "message_ids": [...]}`; kiểm `.jpg/.jpeg/.png/.webp`, tồn tại file, tổng ≤ 45 MB (`400 BODY_TOO_LARGE`); gửi multipart tới `sendMediaGroup` (chú thích ở ảnh đầu) | IMG-2, TG-3 |

## gemini/* (relay xoay vòng khóa từ `.env`, amend 2026-11-20)
| Đường dẫn | Vào | Ra | Tiêu chí |
| --- | --- | --- | --- |
| `POST /gemini/generate` | `{"model", "contents", "generationConfig"?, "sku"?}` (thân tối đa 25 MB cho inline base64 ảnh) | `200 {"candidates", "usageMetadata", "key_index", "pool": {"configured", "available"}}`; thiếu `GEMINI_API_KEYS` → `503 GEMINI_UNAVAILABLE`; tự xoay vòng qua các khóa khỏe khi gặp `429`/`503`/timeout (cách ly khóa lỗi có thời hạn); lỗi `400`/`404` dừng ngay (`400 GEMINI_BAD_REQUEST` / `404 GEMINI_MODEL_NOT_FOUND`); mọi khóa đều đang cách ly → `429 GEMINI_KEYS_EXHAUSTED` kèm `message_vi`/`action_vi`; khóa không bao giờ xuất hiện trong phản hồi, lỗi hay nhật ký | AI-1, INT-2, IMG-2 |

## logic/* (hàm thuần, có test)

| Đường dẫn | Vào | Ra | Tiêu chí |
| --- | --- | --- | --- |
| `/logic/parse-product-info` | `{"text", "fanpage_keys"?: ["golden_home", ...]}` | `{"fields": {...}, "errors": [...]}`; bắt buộc `fanpages` (danh sách khóa, phải thuộc `fanpage_keys` nếu có truyền), `sell_price_usd` (số dương); `promo` không được chứa số tiền; `restock` yes/no; `budget_vnd` số nguyên dương; khóa lạ giữ nguyên dạng chữ; có lỗi thì `fields` rỗng, luôn trả 200 | INT-1 |
| `/logic/merge-brief` | `{"product_info", "ai_suggestion", "user_edits", "source_files"?, "categories"?}` | `{"brief": {"<mục>": {"value", "source": "ai|user"}}, "errors"}`; `product_info` (nguồn `user`) thắng `user_edits` (nguồn `user`) thắng AI; `user_edits` đọc `colors: đen, bạc` thành danh sách, `gender` nhận `all/nam/nữ`, `age_*` nhận số nguyên; khóa không sửa được (`reference_images`, giá, khuyến mãi...) → `EDIT_FIELD_UNKNOWN`; kết quả gộp được kiểm như brief của AI; có lỗi thì `brief` rỗng, luôn trả 200 | INT-2 |
| `/logic/parse-edits` | `{"text"}` (dạng `key: value` mỗi dòng) | `{"edits", "errors"}`; từ chối khóa không cho sửa (`sell_price_usd`, `promo`, `budget_vnd`, `fanpages` chỉ sửa trong file); có lỗi thì `edits` rỗng, luôn trả 200 | INT-2 |
| `/logic/pick-scenes` | `{"category", "scenes", "recent_scene_ids", "n": 5, "explore_ratio": 0.3, "seed"}` | `{"scene_ids"}`; có `seed` để test lặp lại được | IMG-1 |
| `/logic/route-command` | `{"command", "arg", "sku_pattern", "sku_row"?}` | `{"item": {"kind": "reply\|intake\|flow_cmd\|retry_images", ...}}`: đường đi của một lệnh gạch chéo theo hàng `skus` của SKU (amend 2026-11-25, `LOGIC-1`). `/intake`: SKU sai dạng → trả lời mẫu, đã có hàng → từ chối kèm trạng thái, mới → `intake`. `/retry`: SKU `images` chưa có vòng nào → `retry_images` vòng 1; không blocked → từ chối kèm trạng thái; blocked trước `intake`/`analyzing`/`info_review` (hoặc không rõ và chưa có vòng) → `intake` lại; blocked ở `images`/`images_review` (hoặc không rõ và đã có vòng) → `retry_images` từ vòng hiện tại; bước khác → `retry_unsupported`. `/resume_flow`, `/login_flow` → `flow_cmd` kèm địa chỉ host_bridge. Lệnh khác → `reply` kèm `supported`, `known`. `sku_pattern` không hợp lệ hoặc thân sai dạng là 400 | LOGIC-1 |
| `/logic/image-settings` | `{"images_per_set"?, "max_image_rounds"?, "quick_reply_images"?, "start_round"?}` (giá trị thô từ `settings`) | `{"ok": true, "settings": {"images_per_set", "max_image_rounds", "quick_reply_images", "start_round"}}` hoặc `{"ok": false, "error": {"code": "SETTING_INVALID", "message_vi", "action_vi"}}`. Mặc định 6, 3, 6; mỗi mục là số nguyên 1–20; `start_round` ít nhất 1 và không quá `max_image_rounds` (amend 2026-11-25, `LOGIC-1`) | LOGIC-1 |
| `/logic/next-round` | `{"round", "max_image_rounds", "images_per_set", "full_redo"?, "redo"?, "items"?}` | `{"has_more", "next": {"round", "redo_images", "feedback_text"}}`: còn vòng khi `round < max_image_rounds`; `full_redo` làm lại mọi ảnh với câu dặn cố định; ngược lại làm lại các ảnh trong `redo` và ghép lời chê từ `items` ("Ảnh N: ...; ...") | LOGIC-1 |
| `/logic/restore-round` | `{"start_round", "images_per_set", "feedback": {...} \| null}` (nội dung `feedback.json` của vòng trước) | `{"redo_images": [..] \| null, "feedback_text"}`: khi `/retry` từ vòng ≥ 2, khôi phục danh sách ảnh làm lại (lọc trong 1..`images_per_set`) và lời chê; vòng 1 hoặc không đọc được file thì không khôi phục gì | LOGIC-1 |
| `/logic/round-context` | `{"sku", "round", "keep", "recent_scene_window", "explore_ratio", "sku_row", "brief", "skus", "scenes", "carry"?}` | `{"ok": true, "context": {"reference_files", "sanitized_brief", "category", "fragile_details_text", "recent_scene_ids", "scenes_for_pick", "pick_scenes_body"}, "carry"}` hoặc `{"ok": false, "error": {"code", "message_vi", "action_vi"}}` (amend 2026-11-25, `LOGIC-1`). Chỉ các khoá brief `name, category, colors, sizes, gender, age_min, age_max, selling_points, material, shape, fragile_details` đi tiếp (giá, khuyến mãi, ngân sách, fanpage không bao giờ); bối cảnh gần đây lấy từ các SKU cùng ngành mới nhất (cửa sổ `recent_scene_window`) và, khi làm lại cả bộ từ vòng 2, cả bối cảnh SKU này đã dùng; `carry` trả nguyên để workflow mang một giá trị qua lời gọi | LOGIC-1 |
| `/logic/match-round-files` | `{"sku", "round", "images_per_set", "reference_files", "generated_by_shot", "kept_files"}` | `{"ok": true, "ordered_round_files", "all_image_paths", "max_total_bytes"}` hoặc lỗi thiếu ảnh số N: xếp ảnh vòng theo số ảnh (mới từ Flow, nếu không có thì ảnh giữ lại `image_S<n>`/`image_<n>`), `all_image_paths` gồm ảnh tham chiếu rồi ảnh vòng, `max_total_bytes` là ngân sách chấm ảnh | LOGIC-1 |
| `/logic/check-intake-input` | `{"sku", "retry"?, "settings", "sku_row_exists", "fanpages_json_text", "scenes_csv_text"}` | `{"ok": true, "config": {"sku", "is_retry", "has_existing_row", "reuse_existing_sku", "sku_pattern", "chat_id", "vision_model", "fanpage_keys", "categories"}}` hoặc `{"ok": false, "error": {"code", "message_vi", "action_vi"}}` (amend 2026-11-25, `LOGIC-1`). Mẫu SKU lấy từ `settings.sku_pattern` (mặc định `^[A-Z][A-Z0-9]{2,15}$`); SKU đã có hàng thì từ chối trừ khi `retry`; thông điệp từ chối SKU sai mẫu hoặc đã có hàng **không** mang `[sku=...]` để `error_handler` không khoá hàng đang có; thiếu chat id, model nhìn ảnh hoặc `fanpages.json` hỏng thì có thẻ `[sku=...]`; `categories` đọc từ cột `categories` của `scenes_seed.csv` (bỏ `all`) | LOGIC-1 |
| `/logic/check-round-input` | `{"sku", "round", "redo_images"?, "feedback"?, "settings", "sku_row_exists"}` | `{"ok": true, "config": {"sku", "round", "images_per_set", "shots_to_make", "keep", "feedback_text", "text_model", "vision_model", "flow_mode", "flow_model", "flow_*", "explore_ratio", "recent_scene_window", ...}}` hoặc lỗi có thẻ `[sku=...]`: kiểm vòng ảnh 1..20, hàng SKU, model chữ và ảnh, `flow_mode` (`agent`/`direct`), `flow_model` (bắt buộc ở chế độ agent), `images_per_set` 1..20, danh sách ảnh làm lại (duy nhất, trong khoảng, sắp xếp; phần còn lại được giữ); các giá trị số thiếu dùng mặc định (gửi 6000 ms, nghỉ đổi Project 60000 ms, lô 3, `explore_ratio` 0,3, cửa sổ bối cảnh 10) | LOGIC-1 |
| `/logic/flow-poll-decision` | `{"sku", "round", "job_id", "shots_to_make", "poll_count", "max_polls"?, "job"}` (`job` là thân của `GET /flow/jobs/{id}`) | `{"ok": true, "done": false, "status", "poll_count"}` (chờ tiếp: `queued`/`running`), `{"ok": true, "done": true, "generated_by_shot": {"2": "02_images/round_2/image_S2.jpg"}}` (`completed`, tập tin đầu của từng ảnh cần làm) hoặc `{"ok": false, "error": {"code", "message_vi", "action_vi"}}` (amend 2026-11-25, `LOGIC-1`). Lỗi: quá `max_polls` lần hỏi (mặc định 90, mỗi 20 giây = 30 phút) `FLOW_POLL_TIMEOUT`; `paused`/`failed`/`cancelled` kèm lý do của Flow (hoặc mã `FLOW_<TRẠNG THÁI>`); `completed` mà thiếu `manifest.shots` `FLOW_MANIFEST_MISSING`; cảnh hỏng hoặc thiếu `FLOW_SHOTS_FAILED` liệt kê từng cảnh kèm mã; trạng thái lạ `FLOW_STATUS_UNKNOWN` | LOGIC-1 |
| `/logic/parse-ai-reply` | `{"relay": {"statusCode", "body", "error"?}, "sku", "step", "try_num", "reject_empty"?}` (`relay` là phản hồi của `POST /gemini/generate`) | `{"ok": true, "payload", "finish_reason", "usage": {"key_index", "pool", "prompt_tokens", "candidate_tokens", "thought_tokens", "total_tokens"}}` hoặc `{"ok": false, "error": {"code", "message_vi", "action_vi"}}` (amend 2026-11-25, `LOGIC-1`). Bỏ phần suy nghĩ của model, đọc phần chữ đầu tiên thành JSON (không phải JSON thì trả nguyên chữ để bước kiểm schema nêu lỗi); phản hồi rỗng thì `payload` là `null`, hoặc lỗi `GEMINI_EMPTY_REPLY` khi `reject_empty`; lỗi relay giữ `message_vi` của relay (dấu nháy kép thành nháy đơn), không có thì `GEMINI_RELAY_FAILED` nêu bước và lần gọi | LOGIC-1 |
| `/logic/build-retry-prompt` | `{"prompt_base", "intro", "note"?, "previous_finish_reason"?, "errors": [{"path"?, "code", "message_vi"}]}` (`previous_finish_reason` khác rỗng thì thêm dòng báo câu trả lời trước không có chữ và lý do) | `{"prompt": "<prompt_base>

<intro><note>
- <path hoặc root> [<code>]: <message_vi>..."}`: lời nhắc của lần gọi lại duy nhất khi sai schema | LOGIC-1 |
| `/logic/parse-feedback` | `{"text", "image_count": 6}` | `{"items": [{"image_no", "note"}], "redo": [2, 4], "errors"}`; dạng "2,4: tay méo; 4: sai màu nắp"; câu thường không có dấu hai chấm cũng nhận (amend 2026-11-25): số ảnh viết sau chữ "ảnh"/"hình" (ví dụ "Ảnh 3, 5, 6 còn người phía sau") thì chỉ làm lại các ảnh đó, không nêu số ảnh thì làm lại cả bộ, nội dung câu là lời chê; có lỗi (kể cả số ảnh ngoài 1..image_count) thì `items` và `redo` rỗng, luôn trả 200; sai dạng thân là 400 | IMG-2 |
| `/logic/check-post` | `{"text_vi", "promo"?}` | `{"ok", "errors": [{"code", "message_vi", "action_vi"}]}` (amend 2026-11-25: đổi `problems` thành `errors` như các đường `logic/*` khác), luôn trả 200. Chữ số được chuẩn hóa NFKC trước khi kiểm (chữ số đậm/hai nét/không chân `𝟓𝟎`, toàn độ rộng, chỉ số trên) và chữ số Khmer `០-៩` đổi sang 0-9. `MONEY_IN_POST`: ký hiệu tiền tệ (`$ ៛ ₫ € ...`), chữ chỉ tiền (`USD`, `VND`, `KHR`, `riel`, `dollar`, `đô la`), hoặc đơn vị đi liền con số (`29 đô`, `29đ`, `20k`, `5 triệu`; "đồng hồ", "thủ đô" không bị tính). `NUMBER_NOT_IN_PROMO`: mỗi dãy số của bài phải có trong các dãy số của `promo` (so theo từng dãy, nên số khuyến mãi lồng lại câu khác vẫn được). `POST_TOO_SHORT`/`POST_TOO_LONG` (60-150 chữ, emoji và dấu câu không tính), `TOO_MANY_EMOJI` (tối đa 3, chuỗi ZWJ và cờ tính một), `PLACEHOLDER_NOT_ALLOWED` (amend 2026-11-25: bài không có chỗ trống nào, kể cả `{SHOP}`, vì bài không có tên shop), `SKU_IN_DRAFT` (amend 2026-11-25: AI tự ghi mã SKU: `{SKU}` hoặc `(GF393)` ở cuối bài, chữ in hoa và số có ít nhất một chữ số, nên `(HOT)` vẫn được; code mới là bên gắn `(SKU)` bằng `/logic/append-sku`; chữ số của mã này không bị báo thêm `NUMBER_NOT_IN_PROMO`), `POST_EMPTY` | TXT-1 |
| `/logic/check-opening` | `{"opening_line", "history": [{"fanpage", "opening_line", "posted_at"}], "fanpage", "now"?, "days"?: 60}` (`days` lấy từ `settings.opening_history_days`, 1-3650) | `{"duplicate": bool, "match": {...} \| null, "errors": [{"code", "message_vi", "action_vi"}]}` (amend 2026-11-25: thêm `errors` để đưa thẳng vào lời nhắc viết lại). So sau khi chuẩn hóa NFKC, hoa thường, bỏ dấu câu và emoji, gộp khoảng trắng (giữ dấu tiếng Việt và chữ Khmer). Chỉ tính bài cùng `fanpage` (không phân biệt hoa thường) có `posted_at` cách `now` không quá `days` ngày (đúng ngày thứ 60 vẫn tính, ngày 61 không), bài hẹn giờ trong tương lai cũng tính, `posted_at` không đọc được cũng tính cho chắc. Trùng → `OPENING_DUPLICATE`; câu không có chữ → `OPENING_EMPTY`. `now` không phải ngày giờ ISO là 400 | TXT-1 |
| `/logic/pick-post-types` | `{"promo"?, "restock"?: true \| "yes" \| ..., "seed"?}` | `{"types": [3 kiểu khác nhau], "available": [...]}`. Luôn dùng được: `feature`, `pain_solution`, `offer_message`; `scarcity` chỉ khi `promo` có số lượng cụ thể ("50 khách đầu tiên", "còn 20 suất") hoặc hạn chót ("đến hết 30/11", "trong 3 ngày"); phần trăm không tính là số lượng; `restock` chỉ khi `restock` là `true`/`yes`. Kiểu có điều kiện luôn được chọn trước, phần còn lại rút từ 3 kiểu luôn dùng được theo `seed` (cùng `seed` cùng kết quả). Không bao giờ có kiểu chuyện khách hàng | TXT-1 |
| `/logic/fill-templates` | `{"texts": {"<khóa>": "..."}, "values": {"PRICE", "PROMO"?, "POLICY"?}}` | `{"ok", "filled", "unfilled_placeholders": [{"text", "placeholder"}], "errors": [{"code", "message_vi", "action_vi"}]}`, luôn trả 200 (amend 2026-11-25). Điền `{PRICE}` (một giá duy nhất `sell_price_usd`, số hoặc chuỗi số dương, định dạng `$29`, số lẻ giữ nguyên không làm tròn như `$29.5`), `{PROMO}`, `{POLICY}` ở mọi chỗ xuất hiện (cả ngoặc toàn độ rộng `｛PRICE｝`); giữ nguyên biến Pancake `#{FULL_NAME}`. Không còn `{SHOP}` (amend 2026-11-25: không có tên shop trong bài và mẫu Pancake): `{SHOP}` còn trong tin là chỗ trống lạ. `PROMO` và `POLICY` tuỳ chọn, chỉ gửi khi có (rỗng tính như không có); chỗ trống không có giá trị hoặc chỗ trống lạ (`{GIÁ}`, `{ PRICE }`, `#{PHONE}`) còn trong tin thì liệt kê ở `unfilled_placeholders` kèm lỗi `PLACEHOLDER_UNFILLED`. Giá không phải số dương → `PRICE_INVALID`, khi đó `filled` rỗng. Thiếu `PRICE` hoặc khóa lạ (kể cả `SHOP`) là 400 | TXT-2 |
| `/logic/check-khmer` | `{"texts": {"post_km", "intro_km", "offer_km", "promo_km"}, "sku"?, "price", "allowed_numbers": [...], "expect_policy_km"?}` (bản Khmer **đã điền** chỗ trống, `post_km` **đã gắn** `(SKU)`) | `{"ok", "errors": [{"code", "text", "message_vi", "action_vi"}]}` (`text` là khóa của tin bị lỗi), luôn trả 200 (amend 2026-11-25: đổi `problems` thành `errors`, thêm `price`; bỏ `shop_name_km`, `shop_name_texts` và lỗi tên shop, thêm `sku`). Phép kiểm KM-2: `KHMER_TEXT_EMPTY` (`post_km`, `intro_km`, `offer_km` rỗng; `promo_km` được rỗng); `KHMER_VIETNAMESE_LEFT` (chữ Latin mang dấu tiếng Việt hoặc `đ/Đ`, kể cả chữ in đậm hay dấu tách rời; chữ Khmer và chữ Latin không dấu như tên hãng hay mã SKU được phép); `KHMER_PLACEHOLDER_LEFT` (còn `{...}`, trừ `#{FULL_NAME}`); `KHMER_MONEY_NOT_PRICE` (ký hiệu tiền, chữ chỉ tiền `USD`, `riel`, `ដុល្លារ`, `រៀល`, hoặc đơn vị đi liền số, khác đúng giá `$29` của `price`; `29$`, `$290`, `$30` đều bị chặn); `KHMER_NUMBER_NOT_ALLOWED` (mỗi dãy số, sau chuẩn hóa NFKC và đổi chữ số Khmer `០-៩` sang 0-9, phải thuộc giá hoặc `allowed_numbers`; mỗi phần tử của `allowed_numbers` được tách thành các dãy số nên gửi thẳng đoạn `promo` tiếng Việt được; số nằm trong nguyên văn cam kết hay trong mã `sku` (nguyên mã, đứng riêng) được bỏ qua, mã `sku` cũng không bị đọc là tiền như `20K`); `KHMER_SKU_SUFFIX_MISSING` (có `sku` mà `post_km` không kết thúc bằng đúng `(SKU)`, khoảng trắng cuối được bỏ qua); `KHMER_SKU_NOT_ALLOWED` (có `sku` mà tin khác `post_km` chứa mã: mẫu Pancake không có mã SKU); không gửi `sku` thì bỏ qua hai phép kiểm này; `KHMER_PRICE_MISSING` (`offer_km` không có giá); `KHMER_POLICY_MISSING` (có `expect_policy_km` mà `offer_km` không chứa nguyên văn); `PRICE_INVALID`. Thiếu `price` hoặc khóa lạ (kể cả `shop_name_km`) là 400 | KM-1 |
| `/logic/append-sku` | `{"text", "sku", "sku_pattern"?}` (`sku_pattern` lấy từ `settings.sku_pattern`, mặc định `^[A-Z][A-Z0-9]{2,15}$`) | `{"ok", "text", "errors": [{"code", "message_vi", "action_vi"}]}`, luôn trả 200 (amend 2026-11-25). Kết thúc bài đăng fanpage (bản tiếng Việt sau `check-post` và bản Khmer sau khi dịch, điền) bằng một dòng trống rồi `(SKU)`: `text` bỏ khoảng trắng cuối + `\n\n(SKU)`. Bài đã kết thúc bằng đúng `(SKU)` thì giữ nguyên (gọi lại không gắn hai lần); bài kết thúc bằng mã khác vẫn được gắn thêm. SKU không khớp mẫu → `SKU_INVALID`, bài rỗng → `TEXT_EMPTY`, khi đó `text` rỗng. `sku_pattern` không phải biểu thức chính quy hợp lệ, thiếu `text`/`sku` hoặc khóa lạ là 400 | TXT-1, KM-1 |
| `/logic/schedule-slots` | `{"mode": "now|next_day", "now", "taken": [...], "count", "start_time": "00:05", "interval_min": 15, "timezone": "Asia/Phnom_Penh"}` | `{"slots": [...]}` ISO có múi giờ | SCH-1 |
| `/logic/names` | `{"sku", "page_code", "date", "seq"}` | `{"campaign", "adset", "ad", "message_template"}` theo AD-1 | ADS-1 |
| `/logic/check-budget` | `{"budget_vnd", "cap_vnd"}` | `{"ok", "problem_vi"}` | ADS-1 |
| `/logic/report-rows` | `{"insights", "existing_keys", "header", "date"}` | `{"rows", "skipped"}` đúng RP-2 | RPT-1 |
| `/logic/validate-ai` | `{"schema": "brief|script|scores|drafts|quick_replies|translation", "payload", "source_files"?, "categories"?, "candidate_scene_ids"?, "expected_shots"?, "images_per_set"?, "flow_mode"?: "agent|direct", "allowed_types"?: [...], "has_policy"?, "has_promo"?, "source_vi"?: {"post_vi", "intro_vi", "offer_vi", "promo_vi"}}` | `{"ok", "errors": [{"code", "path", "message_vi", "action_vi"}]}` theo `docs/contracts/ai_calls.md`. Hiện có `brief` (tên ≤ 60, ngành thuộc `categories`, màu ≥ 1, giới tính, tuổi 13–65 và nhỏ < lớn, 3–5 điểm bán, 2–3 `reference_images` thuộc `source_files`, không có tiền), `script` (`scene_id` thuộc `candidate_scene_ids`, đúng các `shot_no` theo `expected_shots` hoặc `1..images_per_set`, `aspect_ratio` hợp lệ, `prompt_en` 1 dòng không `@`, chế độ `agent` cấm số/`[`/`]` và dòng bọc JSON ≤ 480 ký tự, không có tiền), `scores` (đúng `image_no`, `pass` boolean, `issues` danh sách chữ, `confidence` trong `0..1`), `drafts` (amend 2026-11-25: đúng 3 bài, 3 kiểu khác nhau thuộc `feature|pain_solution|offer_message|scarcity|restock` và thuộc `allowed_types` nếu có, `text_vi` không rỗng, `opening_line` là dòng đầu hoặc câu đầu của `text_vi` sau chuẩn hóa như `check-opening`; tiền và số kiểm sau bằng `/logic/check-post`), `quick_replies` (amend 2026-11-25: `intro_vi` có đúng một `#{FULL_NAME}` và không chỗ trống nào khác; `offer_vi` chỉ được dùng `{POLICY}`, `{PROMO}`, `{PRICE}` (không `{SHOP}`, không `#{FULL_NAME}`), có đúng một `{PRICE}`, có `{POLICY}` đúng một lần khi và chỉ khi `has_policy`, `{PROMO}` khi và chỉ khi `has_promo` (thiếu ngữ cảnh tính là `false`), không chỗ trống lạ; cả hai tin không có chữ số nào ngoài chỗ trống ở mọi kiểu chữ số, không nhắc phí giao hàng hay miễn phí giao hàng, không có tiền), `translation` (amend 2026-11-25: 4 trường là chữ, `post_km`/`intro_km`/`offer_km` không rỗng; mỗi trường giữ đúng các chỗ trống, cả số lần, của trường tiếng Việt tương ứng trong `source_vi`, không có `source_vi` thì chỉ chặn chỗ trống lạ; chỉ biết `{PRICE}`, `{PROMO}`, `{POLICY}`, `#{FULL_NAME}`: `{SHOP}` bị chặn (`PLACEHOLDER_NOT_ALLOWED`) kể cả khi bản tiếng Việt cũng có; `promo_km` rỗng khi và chỉ khi không `has_promo`; không còn chữ Việt có dấu); schema khác trả `SCHEMA_UNKNOWN` cho tới khi được thêm | INT-2, IMG-2, TXT-*, KM-1 |

Thêm hàm mới vào `logic/*` thì cập nhật bảng này trong cùng commit.
