# Implementation Plan: P1 — Module Flow (Direct Canvas)
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`, chi tiết kỹ thuật `docs/specs/flow-automation-spec.md` (mục 4, 5, 7, 9, 10, 11, 13, 14, 15)
- **Branch:** `feat/p1-flow-module`
- **Cần Bắp Đại Ca trước Task 8:** M3 (đăng nhập Google trong Chrome của module, xem `docs/runbook/manual_steps.md`).
- **Ghi nhớ:** đọc kỹ mục 14 "Bẫy đã gặp" trước Task 4. Mọi selector nằm ở `src/flow/selectors.ts`. Chỉ chế độ Direct Canvas.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: batchexecute envelope parser with fixtures
- **Criteria:** `FLW-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/network/envelope.ts`, `host_bridge/test/flow/envelope.test.ts`, `host_bridge/test/fixtures/batchexecute/*.txt`
- **Config / constants:** tiền tố `)]}'`; khung `["wrb.fr", rpcid, payload, …, errorBlock@5]`.
- **Red / verification step:** test spec Flow 15.1 mục 1: nhiều dòng, có tiền tố, có số độ dài xen kẽ, payload là chuỗi JSON lồng, payload hỏng giữ nguyên chuỗi, dự phòng parse cả thân.
- **Green implementation:** hàm thuần, không phụ thuộc trình duyệt. Fixture ban đầu dựng theo cấu trúc trong spec; Task 8 thay bằng mẫu thật đã che thông tin.
- **How to see:** không nhìn thấy được (chạy `npm --prefix host_bridge test`).
- **Planned commit:** `feat(flow): add batchexecute envelope parser with fixtures`

### [ ] Task 2: Image records extraction and RPC error classification
- **Criteria:** `FLW-1`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/network/records.ts`, `host_bridge/src/flow/network/errors.ts`, tests
- **Config / constants:** rpcid `maseQ`, `ogiZ0b`, `as29s`; mặc định chỉ đọc `ogiZ0b`; 3 loại lỗi: bất thường, an toàn, hạn mức (spec Flow 5.5).
- **Red / verification step:** test 15.1 mục 2–4: `maseQ` → `mediaId`; `ogiZ0b` → ảnh (URL `details[13]`, `seed`, `prompt`, kích thước); không đọc `as29s` mặc định; lỗi trước Send bị bỏ qua; ghi nguyên văn khung lỗi.
- **Green implementation:** hàm thuần; phân loại theo loại, không theo chuỗi con (bẫy B7).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): extract image records and classify rpc errors`

### [ ] Task 3: URL normalization, image keys, claim registry and jitter
- **Criteria:** `FLW-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/flow/images/url.ts`, `host_bridge/src/flow/images/claims.ts`, `host_bridge/src/flow/timing.ts`, tests
- **Config / constants:** hậu tố `=s0`; jitter ±25%, sàn 50 ms.
- **Red / verification step:** test 15.1 mục 5–8: các dạng `=w…`, `=s…`, `asb/<token>` trần, có query; khóa ảnh UUID và `asb:`; nhận cùng ảnh hai lần → lần 2 `false`; jitter trong `[0.75, 1.25] × base`.
- **Green implementation:** hàm thuần; sổ độc quyền kiểm và thêm trong một bước.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): normalize image urls and add claim registry`

### [ ] Task 4: Clean Chrome session over CDP with one persistent tab
- **Criteria:** `FLW-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/src/flow/browser/session.ts`, `host_bridge/src/flow/browser/chrome-path.ts`, test cho hàm dựng tham số và chọn tab
- **Config / constants:** đúng 4 cờ (spec Flow mục 4); `CHROME_PROFILE_DIR`, `CHROME_CDP_PORT` (không dùng 9229); nối lại 15 lần × 600 ms; sổ đen Project khi chọn tab.
- **Red / verification step:** unit test: danh sách cờ đúng 4 cờ; chọn tab theo thứ tự ưu tiên, bỏ URL trong sổ đen. Thử tay: mở Chrome, dòng lệnh chỉ có 4 cờ; tắt/mở lại host_bridge không phải đăng nhập lại; số tab Flow luôn = 1.
- **Green implementation:** `spawn` Chrome sạch rồi `connectOverCDP`; dọn tiến trình Chrome nhiễm cờ cùng hồ sơ; `launchPersistentContext` chỉ là dự phòng có cảnh báo.
- **How to see:** `POST /flow/open-login` → cửa sổ Chrome mở `flow.google.com`.
- **Planned commit:** `feat(flow): add clean chrome session over cdp`

### [ ] Task 5: FlowPageDriver for Direct Canvas with central selectors
- **Criteria:** `FLW-3`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/src/flow/driver/selectors.ts`, `host_bridge/src/flow/driver/page-driver.ts`, `host_bridge/test/flow/page-driver.mock.test.ts`
- **Config / constants:** thời gian chờ theo Phụ lục B; Escape tối đa 2 lần; bỏ `@` trước định danh; dán bằng ClipboardEvent.
- **Red / verification step:** test với `page` giả (spec Flow 15.2): đúng trình tự mở Project → dọn đường → cài đặt → chip → dán → Send; đặt `generationSubmitted` **trước** click (bẫy B9); tái dùng chip khi bộ ảnh giống, không tải lại.
- **Green implementation:** mỗi thao tác một hàm; mọi selector lấy từ `selectors.ts`; khóa giao diện (mutex) bao giai đoạn thao tác.
- **How to see:** không nhìn thấy được tới Task 8.
- **Planned commit:** `feat(flow): add direct canvas page driver with central selectors`

### [ ] Task 6: ImageCollector and atomic manifest
- **Criteria:** `FLW-4`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/images/collector.ts`, `host_bridge/src/flow/store/manifest.ts`, tests
- **Config / constants:** loại ảnh < 10.000 byte hoặc cạnh dài < 1.024 px; bản ghi gói mạng cạnh dài ≤ 512 px bị bỏ; tên `image_<shotId>.<đuôi>`.
- **Red / verification step:** test: chỉ nhận ảnh sau Send; loại ảnh đã có trước Send; ghi `manifest.json` nguyên tử (ghi tạm rồi đổi tên), giết tiến trình giữa chừng file không hỏng.
- **Green implementation:** tải bằng `context.request` (fake trong test); trạng thái từng cảnh riêng (bẫy B2).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): add image collector and atomic manifest`

### [ ] Task 7: ErrorGuard, circuit breaker, taint list, job queue and /flow endpoints
- **Criteria:** `FLW-5`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/guard/*.ts`, `host_bridge/src/flow/queue.ts`, `host_bridge/src/routes/flow.ts`, tests
- **Config / constants:** `flow_send_interval_ms` (6000) truyền vào từ n8n hoặc `.env`; 1 luồng; trạng thái hàng đợi lưu bền ở `CAMFLOW_DATA_ROOT\flow\queue.json`.
- **Red / verification step:** test máy trạng thái: lỗi bất thường/hạn mức/xác thực → `paused`, cảnh đang chạy về `pending`, không tự chạy lại; Project bị gắn cờ vào sổ đen, không bao giờ được chọn lại; mở lại sau khởi động → cảnh đang chạy thành `interrupted`; `POST /flow/jobs` khi `paused` → 409.
- **Green implementation:** đúng hợp đồng `docs/contracts/host_bridge_api.md` mục flow/*; thông điệp `message_vi` + `action_vi`.
- **How to see:** `GET /health` thấy `flow.state`.
- **Planned commit:** `feat(flow): add circuit breaker, taint list and job endpoints`

### [ ] Task 8: Real Flow trial and fixture refresh
- **Criteria:** `FLW-6`, `FLW-1`
- **Tier:** deep
- **Check:** Verify
- **Files:** `host_bridge/test/fixtures/batchexecute/*` (mẫu thật đã che thông tin), `docs/runbook/flow-trial.md`
- **Config / constants:** 2 sản phẩm thật, mỗi sản phẩm 2–3 ảnh tham chiếu; model và tỉ lệ khung theo `settings`.
- **Red / verification step:** spec Flow 15.3: 5 cảnh; chạy lại cùng bộ ảnh (không tải lại); đóng host_bridge giữa chừng; Project có sẵn nhiều ảnh; 1 cảnh cố ý chạm bộ lọc an toàn. Rồi **20 lượt** trên 2 sản phẩm.
- **Green implementation:** sửa selector hoặc giải mã theo Flow thật; cập nhật fixture và test.
- **How to see:** `docs/runbook/flow-trial.md` có bảng: lượt, thời gian, số ảnh, lỗi; tỉ lệ hoàn thành ≥ 95%. Dưới mức đó thì **dừng, báo Bắp Đại Ca**, không qua P2.
- **Planned commit:** `test(flow): record real flow trial and refresh fixtures`
