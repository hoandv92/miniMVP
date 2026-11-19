# Implementation Plan: P1 — Module Flow (Agent JSON, Direct Canvas dự phòng)
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (`FLW-1` … `FLW-6`). Chi tiết kỹ thuật: `docs/specs/flow-automation-spec.md` (mục 3–7, 9–11, 13–15, Phụ lục A, B). Hợp đồng HTTP: `docs/contracts/host_bridge_api.md` mục `flow/*`.
- **Branch:** `feat/p1-flow-module`
- **Cần Bắp Đại Ca:** M3 (đăng nhập Google trong Chrome của module) **sau Task 5, trước Task 11**. Task 5 làm ra `POST /flow/open-login` để thực hiện M3.
- **Ghi nhớ:**
  - Đọc kỹ mục 14 "Bẫy đã gặp" trước Task 5.
  - Mọi selector nằm ở `host_bridge/src/flow/driver/selectors.ts`. Mọi lệnh tạo ảnh đi qua nút bấm giao diện.
  - ~~Chỉ dùng chế độ Direct Canvas. Không làm Agent Batch (FR-13), video hay nâng 2K.~~ *(Amend 2026-11-19)* Chế độ chính: Agent Mode nhận lô prompt JSON (≤ 5 cảnh mỗi lần Send, bộ 6 ảnh chia 3 + 3, ghép theo `[SHOT_ID]` rồi độ giống, không FIFO, không tự chuyển chế độ khi hỏng). Direct Canvas là dự phòng (`settings.flow_mode`). Khởi động lại Chrome khi đổi SKU, nghỉ 1 phút. Ảnh đã duyệt nâng 2K bằng giao diện Flow. Không làm video.
  - Một tab, một luồng.
  - Đường dẫn ra và tên ảnh theo hợp đồng `host_bridge_api.md`: `sku\<SKU>\02_images\round_<n>\image_<shotId>.<đuôi>`. Hợp đồng này thắng mục 3.2 của spec Flow.
  - Tham số nghiệp vụ (giãn cách Send, model, tỉ lệ khung) do n8n đọc từ `settings` rồi gửi kèm job, không đặt trong `.env`.
  - Fixture chỉ chứa gói mạng **đã che thông tin**, không ảnh sản phẩm thật.
- **Cổng giai đoạn (FLW-6):** 20 lượt ≥ 95% hoàn thành. Không đạt thì **dừng toàn dự án**, báo Bắp Đại Ca, không qua P2.
- **Lần /steps 2026-11-18:**
  - Tách Task 7 cũ thành ba task: guard (Task 8), runner (Task 9), queue và endpoint (Task 10).
  - Thêm Task 4 (kiểm kịch bản, đặt tên ảnh tham chiếu theo hash).
  - Thêm bộ quan sát mạng vào Task 7.
  - Tách thử thật thành Task 11 (kiểm tay 15.3) và Task 12 (20 lượt).
  - Bỏ lựa chọn lấy `flow_send_interval_ms` từ `.env`.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: batchexecute envelope parser with fixtures
- **Criteria:** `FLW-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/network/envelope.ts`, `host_bridge/test/flow/envelope.test.ts`, `host_bridge/test/fixtures/batchexecute/*.txt`
- **Config / constants:** tiền tố `)]}'`; khung `["wrb.fr", rpcid, payload, …, errorBlock@5]` (spec Flow 5.2).
- **Red / verification step:** test theo spec Flow 15.1 mục 1:
  - nhiều dòng, có tiền tố, có số độ dài xen kẽ;
  - payload là chuỗi JSON lồng;
  - payload hỏng thì giữ nguyên chuỗi;
  - có đường dự phòng parse cả thân.
- **Green implementation:** hàm thuần, không phụ thuộc trình duyệt. Fixture ban đầu dựng theo cấu trúc trong spec; Task 11 thay bằng mẫu thật đã che thông tin.
- **How to see:** không nhìn thấy được (chạy `npm --prefix host_bridge test`).
- **Planned commit:** `feat(flow): add batchexecute envelope parser with fixtures`

### [x] Task 2: Image records extraction and RPC error classification
- **Criteria:** `FLW-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/network/records.ts`, `host_bridge/src/flow/network/errors.ts`, `host_bridge/test/flow/records.test.ts`, `host_bridge/test/flow/rpc-errors.test.ts`
- **Config / constants:** rpcid `maseQ`, `ogiZ0b`, `as29s`; mặc định chỉ đọc `ogiZ0b` (bẫy B11); 3 loại lỗi: bất thường, an toàn, hạn mức (spec Flow 5.5).
- **Red / verification step:** test theo spec Flow 15.1 mục 2–4:
  - `maseQ` → `mediaId`;
  - `ogiZ0b` → ảnh (URL `details[13]`, `seed`, `prompt`, kích thước);
  - không đọc `as29s` mặc định;
  - lỗi trước Send bị bỏ qua;
  - giữ nguyên văn khung lỗi.
- **Green implementation:** hàm thuần; phân loại theo loại lỗi, không theo chuỗi con (bẫy B7).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): extract image records and classify rpc errors`

### [x] Task 3: URL normalization, image keys, claim registry and jitter
- **Criteria:** `FLW-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/flow/images/url.ts`, `host_bridge/src/flow/images/claims.ts`, `host_bridge/src/flow/timing.ts`, tests
- **Config / constants:** hậu tố `=s0`; jitter ±25%, sàn 50 ms.
- **Red / verification step:** test theo spec Flow 15.1 mục 5–8:
  - chuẩn hóa các dạng URL `=w…`, `=s…`, `asb/<token>` trần, có query;
  - khóa ảnh theo UUID và `asb:`;
  - nhận cùng ảnh hai lần thì lần 2 trả `false`;
  - jitter nằm trong `[0.75, 1.25] × base`.
- **Green implementation:** hàm thuần; sổ độc quyền kiểm và thêm trong một bước.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): normalize image urls and add claim registry`

### [x] Task 4: Job validation and content-hashed reference names
- **Criteria:** `FLW-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/flow/job/validate.ts`, `host_bridge/src/flow/images/ref-names.ts`, `host_bridge/test/flow/job-validate.test.ts`, `host_bridge/test/flow/ref-names.test.ts`
- **Config / constants:** tối đa 10 ảnh tham chiếu; `promptText` ≤ 480 ký tự; `imagesPerShot` 1–4 (Phụ lục B, mục 3.1); SKU và đường dẫn đi qua `resolveSkuPath` (P0).
- **Red / verification step:** test:
  - trùng `shotId` thì từ chối cả job;
  - quá 10 ảnh tham chiếu, prompt quá dài, đường dẫn ra ngoài thư mục SKU thì trả 400/422 kèm `message_vi`/`action_vi`;
  - thiếu file ảnh tham chiếu thì đánh lỗi cảnh trước khi chạm Flow (spec Flow 6.1);
  - tên ảnh tham chiếu gắn hash nội dung: cùng nội dung cùng tên, khác nội dung khác tên (spec Flow 7.4, bẫy B6).
- **Green implementation:** hàm thuần nhận dữ liệu job và một hàm kiểm file tồn tại (fake trong test); hash bằng `node:crypto`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): validate jobs and hash reference image names`

### [x] Task 5: Clean Chrome session over CDP with one persistent tab
- **Criteria:** `FLW-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/src/flow/browser/session.ts`, `host_bridge/src/flow/browser/chrome-path.ts`, `host_bridge/src/server.ts` (route `POST /flow/open-login`), test cho hàm dựng tham số và chọn tab
- **Config / constants:**
  - đúng 4 cờ (spec Flow mục 4);
  - `CHROME_PROFILE_DIR` và `CHROME_CDP_PORT` lấy từ config P0, không dùng cổng 9229;
  - nối lại 15 lần × 600 ms;
  - loại URL trong sổ đen Project khi chọn tab;
  - thêm `playwright-core`, chỉ dùng để `connectOverCDP`, **không tải trình duyệt của Playwright**.
- **Red / verification step:**
  - Unit test: danh sách cờ có đúng 4 cờ; chọn tab theo thứ tự ưu tiên và bỏ URL trong sổ đen; tìm `chrome.exe` theo 3 đường dẫn Windows.
  - Thử tay: mở Chrome, dòng lệnh chỉ có 4 cờ; số tab Flow luôn bằng 1.
- **Green implementation:**
  - `spawn` Chrome sạch rồi `connectOverCDP`.
  - Dọn các tiến trình Chrome dùng cùng hồ sơ mà dòng lệnh có cờ nhiễm.
  - `launchPersistentContext` chỉ là đường dự phòng, có cảnh báo.
  - `POST /flow/open-login` cần secret và mở `https://flow.google.com/`. host_bridge không bao giờ nhập mật khẩu.
- **How to see:** gọi `POST /flow/open-login` kèm `X-Bridge-Secret` → cửa sổ Chrome của module mở `flow.google.com`. Sau đó Bắp Đại Ca làm M3. Tắt rồi mở lại host_bridge không phải đăng nhập lại.
- **Planned commit:** `feat(flow): add clean chrome session over cdp`

### [x] Task 6: FlowPageDriver for Direct Canvas with central selectors
- **Criteria:** `FLW-3`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/src/flow/driver/selectors.ts`, `host_bridge/src/flow/driver/page-driver.ts`, `host_bridge/test/flow/page-driver.mock.test.ts`
- **Config / constants:** thời gian chờ theo Phụ lục B; Escape tối đa 2 lần; bỏ `@` trước định danh; dán bằng ClipboardEvent; bỏ qua Settings khi Agent Mode bật (bẫy B10).
- **Red / verification step:** test với `page` giả (spec Flow 15.2):
  - đúng trình tự mở Project → dọn đường → cài đặt → chip → dán → Send;
  - đặt `generationSubmitted` **trước** click (bẫy B9);
  - bộ ảnh tham chiếu giống lần trước thì tái dùng chip, không tải lại.
- **Green implementation:** mỗi thao tác một hàm; mọi selector lấy từ `selectors.ts`; khóa giao diện (mutex) bao giai đoạn thao tác, vòng chờ kết quả không cần khóa.
- **How to see:** không nhìn thấy được tới Task 11.
- **Planned commit:** `feat(flow): add direct canvas page driver with central selectors`

### [x] Task 7: Network observer, ImageCollector and atomic manifest
- **Criteria:** `FLW-4`, `FLW-3`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/network/observer.ts`, `host_bridge/src/flow/images/collector.ts`, `host_bridge/src/flow/store/manifest.ts`, tests
- **Config / constants:** loại ảnh < 10.000 byte hoặc cạnh dài < 1.024 px; bỏ bản ghi gói mạng có cạnh dài ≤ 512 px; tên `image_<shotId>.<đuôi thật>`.
- **Red / verification step:** test:
  - bộ quan sát chỉ đẩy bản ghi `batchexecute` sau mốc Send;
  - collector loại ảnh đã có trước Send (FR-05) và ảnh đã bị cảnh khác nhận;
  - `manifest.json` ghi nguyên tử (ghi file tạm rồi đổi tên); dừng giữa chừng file không hỏng.
- **Green implementation:** tải bằng `context.request` (fake trong test); trạng thái lưu riêng từng cảnh (bẫy B2).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): add network observer, image collector and atomic manifest`

### [x] Task 8: ErrorGuard, circuit breaker and project taint list
- **Criteria:** `FLW-5`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/guard/error-guard.ts`, `host_bridge/src/flow/guard/breaker.ts`, `host_bridge/src/flow/guard/taint.ts`, tests
- **Config / constants:** sổ đen lưu bền ở `CAMFLOW_DATA_ROOT\flow\taint.json`; nhóm mở cầu dao: bất thường, hạn mức, xác thực.
- **Red / verification step:** test máy trạng thái:
  - lỗi thuộc nhóm thì `paused` kèm lý do; không bao giờ tự đóng lại cầu dao, chỉ `resume()` mới mở;
  - lỗi khác thì chỉ đánh lỗi cảnh;
  - Project dính lỗi bất thường được ghi vào sổ đen và không bao giờ được chọn lại, kể cả sau khi khởi động lại;
  - thông điệp có `message_vi` và `action_vi`, không có lỗi trần (FR-12).
- **Green implementation:** khớp theo loại lỗi đã phân loại ở Task 2, không khớp chuỗi (bẫy B7).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): add error guard, circuit breaker and taint list`

### [x] Task 9: JobRunner wiring one Direct Canvas shot end to end
- **Criteria:** `FLW-3`, `FLW-5`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/runner.ts`, `host_bridge/test/flow/runner.test.ts`
- **Config / constants:** giãn cách giữa 2 lượt Send lấy từ job (mặc định 6.000 ms) kèm jitter; phục hồi chỉ trong Direct Canvas (bẫy B1).
- **Red / verification step:** test với driver, observer, collector và guard giả:
  - mỗi cảnh đi qua `pending → running → completed|error`;
  - một cảnh lỗi không đổi trạng thái cảnh đã xong (bẫy B2);
  - lỗi nhóm cầu dao thì cảnh đang chạy về `pending` và dừng job;
  - Project dính cờ thì cảnh kế tiếp chạy ở Project mới (FR-10);
  - phát đủ sự kiện `shot_started`, `shot_completed`, `shot_failed`, `job_paused`, `job_completed`.
- **Green implementation:** điều phối theo spec Flow mục 6 và 7; mọi tính năng đi qua cùng một driver và guard (bẫy B3).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): add job runner for direct canvas shots`

### [x] Task 10: Persistent job queue and /flow endpoints
- **Criteria:** `FLW-5`, `FLW-3`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/queue.ts`, `host_bridge/src/routes/flow.ts`, `host_bridge/src/server.ts`, tests, `docs/contracts/host_bridge_api.md`
- **Config / constants:** một luồng; trạng thái hàng đợi lưu bền ở `CAMFLOW_DATA_ROOT\flow\queue.json`; job nhận thêm `defaults.sendIntervalMs` (n8n đọc từ `settings.flow_send_interval_ms`). Sửa hợp đồng trong cùng commit.
- **Red / verification step:** test HTTP và máy trạng thái:
  - `POST /flow/jobs` trả `202` và vị trí trong hàng;
  - khi cầu dao đang mở (`paused`), `POST /flow/jobs` trả `409 FLOW_PAUSED`;
  - `GET /flow/jobs/{jobId}` trả manifest và `status`;
  - `POST /flow/resume` chạy tiếp các cảnh `pending`, không chạy lại cảnh `interrupted`;
  - khởi động lại host_bridge thì cảnh đang chạy thành `interrupted`, không tự chạy lại;
  - `/health` báo `flow.state` thật.
- **Green implementation:** đúng hợp đồng `host_bridge_api.md` mục `flow/*`; tách route khỏi `server.ts`; mọi lỗi có `message_vi` và `action_vi`.
- **How to see:** `GET http://127.0.0.1:8790/health` → thấy `flow.state` (`idle` khi rảnh).
- **Planned commit:** `feat(flow): add persistent job queue and flow endpoints`

### [x] Task 11: Real Flow smoke checks and fixture refresh
- **Criteria:** `FLW-1`, `FLW-2`, `FLW-3`, `FLW-4`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/scripts/flow-trial.ts`, `host_bridge/test/fixtures/batchexecute/*` (mẫu thật đã che thông tin), `docs/runbook/flow-trial.md`, sửa selector hoặc giải mã nếu Flow thật khác spec
- **Config / constants:** cần M3; 1 sản phẩm thật, 2–3 ảnh tham chiếu đặt trong `CAMFLOW_DATA_ROOT` (không vào repo); model và tỉ lệ khung lấy theo `settings`.
- **Red / verification step:** kiểm tay theo spec Flow 15.3:
  - 5 cảnh;
  - chạy lại cùng bộ ảnh: 0 yêu cầu `maseQ` mới (FR-04);
  - đóng host_bridge giữa chừng;
  - Project có sẵn nhiều ảnh: không nhặt ảnh cũ (FR-05);
  - 1 cảnh cố ý chạm bộ lọc an toàn;
  - số tab Flow luôn bằng 1 (FR-02).
- **Green implementation:** script gửi job từ file JSON và theo dõi đến khi xong; sửa selector hoặc giải mã theo Flow thật; thay fixture bằng mẫu thật đã che thông tin; cập nhật test.
- **How to see:** `docs/runbook/flow-trial.md` có bảng 6 mục kiểm 15.3, kết quả từng mục; ảnh nằm trong `sku\<SKU>\02_images\round_1\`.
- **Planned commit:** `test(flow): run real flow smoke checks and refresh fixtures`

### [-] Task 12: 20-run reliability gate *(không đạt 3 lần ở Direct Canvas; thay bằng Task 18 theo amend 2026-11-19)*
- **Criteria:** `FLW-6`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/runbook/flow-trial.md`
- **Config / constants:** 20 lượt trên 2 sản phẩm thật; ngưỡng 95% hoàn thành không cần người can thiệp.
- **Red / verification step:** chạy 20 lượt bằng `flow-trial.ts`; ghi từng lượt.
- **Green implementation:** chỉ ghi kết quả. Nếu dưới 95% thì **dừng, báo Bắp Đại Ca** kèm nguyên nhân từng lượt hỏng, không sửa vá để ép đạt.
- **How to see:** `docs/runbook/flow-trial.md` có bảng 20 dòng (lượt, thời gian, số ảnh, lỗi) và tỉ lệ hoàn thành.
- **Planned commit:** `test(flow): record 20-run reliability gate`

## Tasks thêm sau amend 2026-11-19 (Agent JSON)
Bối cảnh: cổng 20 lượt (Task 12) không đạt ba lần ở chế độ Direct Canvas, đều hỏng ở lần đổi SKU. Thử nghiệm trên các nhánh `exp/restart-chrome-per-sku` (Direct Canvas + khởi động lại Chrome: 20/20) và `exp/agent-json-batch` (Agent JSON + khởi động lại Chrome: 20/20 với 4 Send). Bằng chứng: `docs/runbook/flow-trial.md`.

### [x] Task 13: Merge restart-per-SKU and the agent trial tooling into the P1 branch
- **Criteria:** `FLW-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** merge `exp/agent-json-batch` (đã gồm `exp/restart-chrome-per-sku` và `exp/flow-agent-batch`) vào `feat/p1-flow-module`; giải xung đột runbook nếu có.
- **Config / constants:** `settings.flow_restart_browser_on_project_switch` (`true`), `settings.flow_project_switch_rest_ms` (đổi mặc định thành `60000` theo amend).
- **Red / verification step:** `python .hooks/kit.py check --full` xanh sau merge; test khởi động lại Chrome khi đổi `projectKey` có sẵn.
- **Green implementation:** merge; đổi mặc định nghỉ khi đổi SKU từ 10 phút xuống 1 phút trong code, hợp đồng và `settings.rows.json`.
- **How to see:** `GET /health` vẫn `idle`; `docs/contracts/host_bridge_api.md` ghi `restartBrowserOnProjectSwitch` và `projectSwitchRestMs` mặc định 60000.
- **Planned commit:** `chore(flow): merge restart-per-sku and agent trial tooling`

### [x] Task 14: Agent Mode operations in the production driver
- **Criteria:** `FLW-3`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/driver/agent.ts` (mới), `host_bridge/src/flow/driver/selectors.ts`, `host_bridge/src/flow/agent/prompt.ts` (mới), tests
- **Config / constants:** ≤ 5 cảnh/lô, ≤ 480 ký tự/cảnh, ≤ 2.800 ký tự/lô, ≤ 10 chip; giới hạn số lần bấm "See all"; prompt JSON theo dạng đã chạy ở `host_bridge/scripts/flow-agent-core.ts`.
- **Red / verification step:** test với trang giả: cài đặt khi Agent tắt → đính chip → bật Agent → dán lô nhiều dòng (không dán đôi) → đặt cờ Send trước click → Send một lần; bấm nút xác nhận nếu có; không bao giờ gửi lại.
- **Green implementation:** chuyển phần thao tác Agent từ script thử vào driver; mọi selector trong `selectors.ts`.
- **How to see:** không nhìn thấy được tới Task 18.
- **Planned commit:** `feat(flow): add agent mode operations to the driver`

### [x] Task 15: Agent result collection and shot mapping
- **Criteria:** `FLW-1`, `FLW-3`, `FLW-4`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/network/records.ts`, `host_bridge/src/flow/agent/mapping.ts` (mới), `host_bridge/src/flow/images/collector.ts`, tests, fixture thật đã che (`as29s`/`bOKtO` của Agent)
- **Config / constants:** chỉ nhận bản ghi Agent có prompt hoặc seed và không có trước Send; ngưỡng độ giống 0,35; **không FIFO**.
- **Red / verification step:** test: ghép theo `[SHOT_ID]`; ghép theo độ giống khi Agent bỏ thẻ; cảnh không ghép được ⇒ `error`; ảnh dư không gán; nhận biết lỗi chat Agent ("Something went wrong") ⇒ lỗi lô.
- **Green implementation:** hàm thuần + collector dùng chung sổ độc quyền.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): collect agent results and map images to shots`

### [x] Task 16: Batch runner and flow_mode setting
- **Criteria:** `FLW-3`, `FLW-5`, `FLW-7`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/runner*.ts`, `host_bridge/src/flow/job/validate.ts`, `host_bridge/src/routes/flow.ts`, `docs/contracts/host_bridge_api.md`, `docs/contracts/data_tables.md`, `n8n/data_tables/settings.rows.json`, tests
- **Config / constants:** `defaults.flowMode` (`agent` | `direct`, n8n đọc `settings.flow_mode`, mặc định `agent`); chia cảnh thành lô ≤ 5, bộ 6 ảnh chia 3 + 3 (`settings.flow_agent_batch_size` = 3).
- **Red / verification step:** test: chia lô; mỗi lô 1 Send; manifest từng cảnh; lỗi lô ⇒ các cảnh `error`; bất thường ⇒ cầu dao, cảnh về `pending`; không tự chuyển chế độ; khởi động lại Chrome và nghỉ khi đổi `projectKey` vẫn đúng.
- **Green implementation:** runner chọn đường Agent hoặc Direct Canvas theo job; hợp đồng và settings cập nhật cùng commit.
- **How to see:** `GET /flow/jobs/{id}` có manifest từng cảnh khi chạy Agent.
- **Planned commit:** `feat(flow): run agent batches with flow_mode`

### [x] Task 17: 2K upscale of approved images through the Flow UI
- **Criteria:** `FLW-8`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/driver/upscale.ts` (mới), `host_bridge/src/flow/driver/selectors.ts`, `host_bridge/src/routes/flow.ts` (route mới, ví dụ `POST /flow/upscale`), `docs/contracts/host_bridge_api.md`, tests
- **Config / constants:** chỉ ảnh trong `approved\`; chỉ qua nút bấm giao diện Flow; không `fetch` `upsampleImage`.
- **Red / verification step:** trước hết **dò chỉ đọc** xem Flow có nút nâng 2K/tải 2K ở đâu (ghi vào runbook); rồi test trang giả cho trình tự bấm và tải; ảnh ra có cạnh dài ≥ 2.048 px.
- **Green implementation:** thao tác giao diện + tải về `approved\2k\` (tên theo hợp đồng).
- **How to see:** thư mục `sku\<SKU>\02_images\approved\2k\` có ảnh cạnh dài ≥ 2.048 px.
- **Planned commit:** `feat(flow): upscale approved images to 2k through the flow ui`

### [x] Task 18: Agent 20-image reliability gate (follow-up of Task 12)
- **Criteria:** `FLW-6`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/runbook/flow-trial.md`
- **Config / constants:** 20 ảnh, 2 SKU xen kẽ, chế độ `agent`, khởi động lại Chrome khi đổi SKU, nghỉ 1 phút; dừng ở lô hỏng đầu tiên hoặc khi cầu dao bật.
- **Red / verification step:** chạy qua `POST /flow/jobs` (luồng chính, không dùng script thử); kiểm từng ảnh trên đĩa và việc ghép cảnh; Bắp Đại Ca duyệt chất lượng một mẫu ảnh.
- **Green implementation:** chỉ ghi kết quả; dưới 19/20 hoặc chất lượng không đạt thì dừng, báo Bắp Đại Ca, không sửa vá để ép đạt.
- **How to see:** `docs/runbook/flow-trial.md` có bảng 20 ảnh, tỉ lệ, kết luận và ý kiến duyệt chất lượng.
- **Planned commit:** `test(flow): record the agent 20-image reliability gate`

