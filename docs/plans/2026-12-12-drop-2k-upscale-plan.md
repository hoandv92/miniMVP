# Implementation Plan: Bỏ bước nâng 2K sau khi duyệt ảnh
- **Spec:** `docs/specs/2026-12-11-drop-2k-upscale.md` (`NOUP-1..9`)
- **Branch:** `feat/drop-2k-upscale`
- **Baseline:** `python .hooks/kit.py check` ĐẠT (quick, 2026-12-12) trên `feat/drop-2k-upscale` tách từ `main` `53b618a`.

## Kết quả dò mã lúc plan
- **Mã chỉ phục vụ nâng 2K** (không nơi nào khác dùng, đã tìm theo tên):
  - `host_bridge/src/flow/upscale/` (`service.ts`, `errors.ts`, `identity.ts`), `flow/driver/upscale.ts`;
  - `FlowQueue.runExclusive` và cờ `exclusive` (`flow/queue.ts:255-256, 297, 406-428, 489`): chỉ `upscale/service.ts` gọi;
  - `PageDriver.invalidateUiMemory` (`page-driver.ts:445-449`): chỉ `runtime.ts:290` (`onNavigated` của upscale) gọi;
  - `scrollTilesToEnd` (`page-scripts.ts:318-330`) và các selector `tileImage`, `downloadMediaButton`, `detailBackButton`, `detailPathSegment`, `twoKLabel`, `upscaledCaption`, `tileByMediaId`, `downloadSizeItem` (`selectors.ts:119-192`): chỉ `driver/upscale.ts` (và câu lỗi trong `upscale/errors.ts`) dùng. `listImageSources` **giữ** (Agent dùng).
  - Nối dây: `runtime.ts` (`upscaler`, `upscaleDriver`), `server.ts` (`flowUpscale`), `routes/flow.ts` (`ROUTE_FLOW_UPSCALE`, `postUpscale`, `FlowUpscaleApi`), `http/errors.ts` (`FLOW_UPSCALE_STATUS`), chú thích ở `files/rounds.ts:41`.
  - Test: `test/flow/upscale-*.test.ts` (3 file), phần `runExclusive` của `test/flow/queue.test.ts`, khối `POST /flow/upscale with a set` của `test/flow/sets-routes.test.ts`.
- **n8n `image_generation.json`:** 9 node nâng 2K (`Prepare upscale from approved`, `Send upscale starting notice`, `Prepare upscale after approve`, `Upscale loop state`, `Call Flow upscale`, `Evaluate upscale response`, `If upscale busy`, `Wait upscale 20s`, `Upscale task change`, cùng `Carry busy retry state`). Đi vào từ `Verify approve round` và `If approved ready`; đi ra ở `If upscale busy` → `Main set? (done)` và `Upscale task change` → `Track task`.
- **Bước sau duyệt đọc `approved\`**, không đọc `approved\2k\`: `pancake_quick_reply` gọi `/files/check-approved` lấy `approved_names`; ngoài `image_generation.json` không workflow nào nhắc `2k`; trong `host_bridge/src` chỉ mã nâng 2K dùng `TWO_K_DIR_NAME`.
- **Kích thước ảnh tải về đã có:** collector Agent ghi `width`/`height` cho mỗi ảnh (`flow/agent/collector.ts:460`). Dòng nhắc của tin duyệt đến từ `/logic/round-note` (`logic/image-rounds.ts:151`, node `Round note` → `Build approval prompt`).

## Tasks

### [x] Task 1: Chạy thật Nano Banana 3, đo kích thước (cổng của cả plan)
- **Criteria:** `NOUP-1`, `NOUP-2`
- **Tier:** standard
- **Check:** Verify (chạy thật, Bắp Đại Ca có mặt)
- **Files:** `docs/runbook/flow-trial.md` (ghi lượt chạy), `n8n/data_tables/settings.rows.json` (nếu bản xuất bảng `settings` được kéo về)
- **Config / constants:** `settings.flow_model = "Nano Banana 3"` (đổi trong bảng `settings` của n8n).
- **Red / verification step:** gửi một job Agent 1 cảnh 1:1 (luồng `POST /flow/jobs` như cổng thật trong runbook) cho một SKU thử; đọc `manifest.json` và file ảnh trong `round_N`: menu chọn được "Nano Banana 3" (không lỗi `modelMenuItem`), dòng đầu lô prompt có `nano-banana-3`, ảnh **2048×2048**.
- **Green implementation:** không có mã. Ghi lượt chạy vào runbook (giờ, SKU, model, kích thước, số Send). **Nếu không chọn được model hoặc ảnh không phải 2048: dừng plan, không làm Task 2–6, báo Bắp Đại Ca.**
- **How to see:** Flow: Project của SKU thử có ảnh mới ghi Nano Banana 3; thư mục `D:\camflow\sku\<SKU>\02_images\round_N\` có ảnh 2048×2048 (Thuộc tính → Chi tiết).
- **Planned commit:** `docs(runbook): Nano Banana 3 run gives 2048 square images`

### [x] Task 2: Cảnh báo ảnh dưới 2048 trong tin duyệt
- **Criteria:** `NOUP-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/image-rounds.ts`, `host_bridge/src/routes/logic.ts`, `host_bridge/test/` (test `roundNote` và route), `docs/contracts/host_bridge_api.md`
- **Config / constants:** `EXPECTED_IMAGE_LONG_SIDE_PX = 2048` (hằng có tên trong `logic/image-rounds.ts`).
- **Red / verification step:** `roundNote` nhận thêm `images?: [{ index, width, height }]`; ảnh có cạnh dài < 2048 → `note_vi` có thêm dòng "⚠️ Ảnh 2, 5 chỉ 1024×1024 (cần 2048), kiểm model trong settings.flow_model"; toàn ảnh 2048 hoặc không gửi `images` → như cũ (test cũ không đổi). Route `/logic/round-note` nhận trường mới (tùy chọn), sai kiểu → `400`.
- **Green implementation:** hàm thuần nối dòng cảnh báo với dòng nhắc vòng có sẵn; route mở rộng schema zod. Sửa mục `/logic/round-note` trong hợp đồng cùng commit.
- **How to see:** không nhìn thấy được cho tới Task 3 (test `roundNote` đạt).
- **Planned commit:** `feat(logic): review note warns about images smaller than 2048`

### [ ] Task 3: Đường đọc kích thước ảnh của vòng (`/files/image-sizes`)
- **Criteria:** `NOUP-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/image-sizes.ts`, `host_bridge/src/routes/files.ts`, `host_bridge/test/files-image-sizes.test.ts`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** `ROUTE_FILES_IMAGE_SIZES = "/files/image-sizes"`; dùng lại `readImageSize` của `flow/images/collector.ts`; trần số file như các route `files/*` khác.
- **Red / verification step:** ghi chú lúc plan: manifest và phản hồi job Flow **không mang `width`/`height`** (chỉ collector biết lúc tải), nên n8n không có kích thước để gửi cho `/logic/round-note`. Test: `{sku, files: ["02_images/round_1/image_S1.png", ...]}` với PNG/JPEG thật nhỏ trong thư mục tạm → `{sku, images: [{index, file, width, height}]}` theo thứ tự đưa vào; file không có/không phải ảnh → `width`/`height` là `null` (không lỗi cả lô); đường dẫn ra ngoài thư mục SKU hoặc SKU sai → bị chặn như các route `files/*` khác.
- **Green implementation:** đọc phần đầu file đủ cho `readImageSize`; dùng `resolveSkuPath` để chặn thoát thư mục. Thêm mục `POST /files/image-sizes` vào hợp đồng.
- **How to see:** không nhìn thấy được; test route đạt.
- **Planned commit:** `feat(files): read the pixel size of a round's images`

### [ ] Task 4: n8n bỏ nâng 2K và gửi kích thước ảnh cho round-note
- **Criteria:** `NOUP-3`, `NOUP-4`
- **Tier:** standard
- **Check:** TDD (`n8n/scripts/test/workflows.test.mjs`) và Verify (`validate-workflows.mjs`)
- **Files:** `n8n/workflows/image_generation.json`, `n8n/scripts/test/workflows.test.mjs`, `docs/contracts/data_tables.md` (dòng 61), `docs/contracts/telegram.md` (nếu có câu nâng 2K)
- **Config / constants:** không.
- **Red / verification step:** test workflow: không còn node nào có tên chứa `pscale` hay URL `/flow/upscale`; sau `Verify approve round` (và nhánh `If approved ready`) đi thẳng tới bước mà `If upscale busy` (nhánh false) và `Upscale task change` đang dẫn tới (`Main set? (done)`, `Track task`), với đủ trường mà các node đó đọc (lần theo `$('…')` trong code của chúng); thêm một node HTTP gọi `/files/image-sizes` với `round_result.round_files` ngay trước `Round note`, và `Round note` gửi `images` từ kết quả đó (chỉ đổi dạng dữ liệu). Xoá các test cũ chỉ kiểm node nâng 2K.
- **Green implementation:** xoá 10 node, nối lại cạnh, sửa node `Round note`; chỉ đổi dạng dữ liệu trong Node Code. Đẩy workflow lên n8n (`n8n/scripts/push.mjs`), `pull` lại để repo khớp, commit cùng task. Chỉ đẩy khi không có SKU đang ở `images_review` và hàng đợi Flow rỗng.
- **How to see:** n8n: workflow `image_generation` không còn node "Call Flow upscale"; Telegram: duyệt ảnh một SKU thử → không có tin "đang nâng 2K", SKU sang bước kế ngay.
- **Planned commit:** `feat(n8n): approval no longer upscales to 2K and passes image sizes to the review note`

### [ ] Task 5: Gỡ route và dịch vụ nâng 2K khỏi host_bridge
- **Criteria:** `NOUP-5`, `NOUP-6`, `NOUP-9`
- **Tier:** standard
- **Check:** Verify (typecheck, lint, test) và một test route
- **Files:** xoá `host_bridge/src/flow/upscale/` (3 file) và `host_bridge/src/flow/driver/upscale.ts`; sửa `flow/runtime.ts`, `server.ts`, `routes/flow.ts`, `http/errors.ts`, `files/rounds.ts` (chú thích); xoá `test/flow/upscale-*.test.ts`, khối upscale trong `test/flow/sets-routes.test.ts`; sửa mục `POST /flow/upscale` và dòng `running` trong `docs/contracts/host_bridge_api.md`.
- **Config / constants:** gỡ `MAX_UPSCALE_FILES`, `TWO_K_DIR_NAME`, `FlowUpscaleErrorCode`, `ROUTE_FLOW_UPSCALE`.
- **Red / verification step:** test route mới: `POST /flow/upscale` → `404`; `GET /flow/status` không có trường hay câu nâng 2K. `npm --prefix host_bridge run check` xanh.
- **Green implementation:** xoá mã, sửa nối dây. Phần xoá nhiều file nhưng là gỡ, không thêm logic.
- **How to see:** sau khi khởi động lại host_bridge: `POST http://127.0.0.1:8790/flow/upscale` trả 404; `/flow/status` bình thường.
- **Planned commit:** `refactor(flow): remove the 2K upscale route and service`

### [ ] Task 6: Gỡ phần giao diện Flow chỉ dành cho nâng 2K
- **Criteria:** `NOUP-5`
- **Tier:** light
- **Check:** Verify (typecheck, lint, test)
- **Files:** `host_bridge/src/flow/queue.ts` (`runExclusive`, `exclusive`), `flow/driver/page-driver.ts` (`invalidateUiMemory`), `flow/driver/page-scripts.ts` (`scrollTilesToEnd` và mục trong `PAGE_SCRIPTS`), `flow/driver/selectors.ts` (8 mục ở trên, giữ `listImageSources`); test `runExclusive` trong `test/flow/queue.test.ts`.
- **Config / constants:** không.
- **Red / verification step:** tìm `runExclusive|invalidateUiMemory|scrollTilesToEnd|downloadMediaButton|twoKLabel|downloadSizeItem` trong `host_bridge/src` → không còn; `npm --prefix host_bridge run check` xanh, số test giảm đúng các test đã gỡ.
- **Green implementation:** xoá; `queue.ts:489` bỏ điều kiện `this.exclusive`, `queue.ts:297` bỏ `|| this.exclusive`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `refactor(flow): drop the exclusive lane and the selectors only the 2K upscale used`

### [ ] Task 7: Tài liệu, spec cũ và kiểm thật sau khi gỡ
- **Criteria:** `NOUP-4`, `NOUP-5`, `NOUP-6`, `NOUP-7`, `NOUP-8`, `NOUP-9`
- **Tier:** light
- **Check:** Verify (tìm kiếm, `check --full`, chạy thật tới bước duyệt)
- **Files:** `docs/specs/2026-11-18-mini-mvp.md` (`FLW-8` → `SUPERSEDED (2026-12-11, NOUP)`, dòng change log), `docs/specs/flow-automation-spec.md` (mục 12.2 ghi thay thế; ví dụ `defaults.model` → `Nano Banana 3`), `docs/contracts/data_tables.md:169` (`flow_model` = `Nano Banana 3`), `docs/runbook/` (ghi: SKU cũ giữ `approved\2k\`, mọi bước đọc `approved\`; cách lùi lại nếu Flow đổi model).
- **Config / constants:** không.
- **Red / verification step:** tìm `flow/upscale|FlowUpscale|upscaleDriver|Call Flow upscale` trong `host_bridge/src`, `n8n/workflows`, `docs/contracts` → rỗng; `python .hooks/kit.py check --full` xanh. Chạy thật (Bắp Đại Ca): khởi động lại host_bridge, một SKU thử tới tin duyệt, bấm Duyệt → không gọi Flow, không có `approved\2k\`, `approved\` có ảnh 2048. **Không đăng thật** (`meta_dry_run` đang `false`): `NOUP-7` kiểm bằng `/files/check-approved` của SKU thử và bằng tìm kiếm mã (không bước nào đọc `2k`).
- **Green implementation:** sửa tài liệu; ghi kết quả chạy thật vào runbook.
- **How to see:** Telegram: duyệt ảnh SKU thử, không có tin nâng 2K; Explorer: `D:\camflow\sku\<SKU thử>\02_images\approved\` có ảnh 2048×2048, không có thư mục `2k`.
- **Planned commit:** `docs(spec): FLW-8 superseded by NOUP and Nano Banana 3 as the Flow model`

## Thứ tự và kiểm cuối
- Task 1 là cổng (đã đạt 2026-12-12).
- Task 2 → 3 (đường đọc kích thước) → 4 (n8n ngưng gọi `/flow/upscale`) → 5 → 6 (gỡ phía host_bridge sau khi không còn ai gọi) → 7.
- *Amend plan 2026-12-12 (lúc làm Task 3):* thêm Task 3 vì không có nguồn kích thước ảnh; các task sau đánh số lại.
- Sau Task 7: `python .hooks/kit.py check --full`, rồi `/bap-review` và `/bap-ship`.
