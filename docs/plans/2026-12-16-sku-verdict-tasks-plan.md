# Implementation Plan: Kết quả SKU và task độc lập
- **Spec:** `docs/specs/2026-12-16-sku-verdict-independent-tasks.md` (`KQT-1..12`)
- **Branch:** `feat/sku-verdict-tasks`
- **Baseline:** `python .hooks/kit.py check` ĐẠT (quick, 2026-12-16) trên `feat/sku-verdict-tasks` tách từ `main` `d372bd0`.

## Kết quả dò mã lúc plan
- **Cột kết quả:** `skus.verdict`, `verdict_reason`, `verdict_at` đã có trong hợp đồng (`docs/contracts/data_tables.md:22-24`), chưa ai ghi. Không cần `/bap-schema`.
- **Hàng chờ:** `host_bridge/src/logic/tasks.ts`: `LANE_STATUSES` (queued, running, waiting) quyết task mới có xếp hàng (`startTask`, `pickRetryTask`); `STARTED_STATUSES` (running, waiting) chặn `nextQueuedTask` và phần `starts` của `trackTasks`. Đổi luật chủ yếu ở hai hằng số này. `trackTasks` đã bỏ qua task `cancelled` (không ghi đè), nên workflow chạy nốt sau khi huỷ không mở lại task.
- **Lệnh:** `KNOWN_COMMANDS` (`commands.ts:25`) còn `win`, `fail` dạng "chưa hỗ trợ". Danh sách gợi ý ở `bot-commands.ts` có test đối chiếu với `routeCommand`.
- **Huỷ có sẵn:** nút Huỷ → Huỷ hẳn trên tin duyệt (`planApprovalCancel`, `approvalRun(stage)` trong `approvals.ts`) đã đóng task, gọi `resume_url` với `cancel` để workflow dừng im, đổi `skus.status` của lượt 01. **Thiết kế:** `/cancel` của task còn lượt duyệt mở đi lại **đúng** nhánh Huỷ hẳn đó (cùng `approval_id`); task không có lượt duyệt mở (`H0316-images-01`, `H0807-post-01`) thì đóng task, nhả ô giờ, đổi `skus.status` lượt 01 trực tiếp.
- **Khoá đăng:** `launch_lock` trong `settings` không ghi SKU. Luật "đang đăng thật": khoá còn hạn **và** lượt đó có ô `reserved` đã tới giờ (`slot_at <= now`). Chặt hơn một chút so với "khoá của đúng lượt", không bao giờ huỷ nhầm lúc đang đăng.
- **Rủi ro cần xem lúc code (Task 9):** lượt 01 của luồng mặc định ghi `skus.status` ở từng bước; cổng "task còn sống" phải đặt **trước** node ghi bước duyệt và trước lời gọi xin duyệt trong `image_generation`, `content_writing`.

## Tasks

### [x] Task 1: Hợp đồng kết quả SKU, hàng chờ mới và huỷ task
- **Criteria:** `KQT-12` (một phần), nền cho mọi tiêu chí
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/contracts/data_tables.md`, `docs/contracts/telegram.md`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** —
- **Red / verification step:** đọc lại ba mục đã sửa, đối chiếu từng luật của spec mục 2.
- **Green implementation:** `data_tables.md`: nghĩa của `verdict*` (rỗng = Đang test), luật hàng chờ mới thay luật `TSK-1`. `telegram.md`: lệnh `/win`, `/fail`, `/testing`, `/cancel`, câu hỏi lý do fail, thẻ SKU, nút 🗑 Huỷ việc, xác nhận huỷ. `host_bridge_api.md`: các mục mới của `/logic/route-command`, `/logic/menu-route`, route kiểm task còn sống.
- **How to see:** mở `docs/contracts/telegram.md`, bảng Lệnh.
- **Planned commit:** `docs(contracts): sku verdict, running-only lanes and task cancel`

### [x] Task 2: Chỉ task đang chạy giữ hàng
- **Criteria:** `KQT-6`, `KQT-7`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/tasks.ts`, `host_bridge/test/logic-tasks.test.ts`
- **Config / constants:** `LANE_STATUSES` = queued, running; `STARTED_STATUSES` = running.
- **Red / verification step:** test: bài 01 `waiting` → `startTask` bài 02 là `running`; bài 01 `running` → bài 02 `queued`; `trackTasks` đổi bài 01 `running` → `waiting` thì trả `starts` bài 02; `waiting` → `running` (vòng mới) không bị xếp hàng dù bài khác đang chạy; `pickRetryTask` chỉ `queued` khi hàng có task `running`/`queued`; câu "xếp hàng sau" chỉ kể task đang chạy hoặc xếp hàng.
- **Green implementation:** đổi hai hằng số và chỗ dùng; giữ nguyên `canAutoStart` (lượt 01 xếp hàng vẫn cần `/retry`).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): only a running task holds its lane`

### [x] Task 3: Lệnh `/win`, `/fail`, `/testing`
- **Criteria:** `KQT-2`, `KQT-3`, `KQT-12`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/verdict.ts` (mới), `host_bridge/src/logic/commands.ts`, `host_bridge/src/logic/bot-commands.ts`, test tương ứng
- **Config / constants:** enum `Verdict` (`win`, `failed`, rỗng); `VERDICT_REASON_MAX = 300`; dấu câu hỏi `❌ Lý do fail · <SKU>`.
- **Red / verification step:** test: `/win A0123` → `kind: verdict` kèm dòng ghi (`verdict: win`, `verdict_reason: ""`, `verdict_at`); `/fail A0123 hết hàng` → `failed` + lý do; `/fail A0123` → `kind: verdict_ask` (chưa ghi gì); lý do > 300 ký tự → từ chối; `/testing` xoá cả ba cột; SKU không có dòng → trả lời; sai cú pháp → mẫu lệnh. Gợi ý lệnh có `win`, `fail`, `testing`; `win`, `fail` rời `KNOWN_COMMANDS`.
- **Green implementation:** hàm thuần trong `verdict.ts`, `routeCommand` gọi nó; thêm vào danh sách gợi ý.
- **How to see:** không nhìn thấy được (Telegram ở Task 8).
- **Planned commit:** `feat(logic): win, fail and testing commands for the sku verdict`

### [x] Task 4: Thẻ SKU và `/status` mở đầu bằng kết quả
- **Criteria:** `KQT-1`, `KQT-4`, `KQT-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/tasks.ts` (`summarizeTasks`), `host_bridge/src/logic/menu-sku.ts`, test tương ứng
- **Config / constants:** nhãn và biểu tượng `🧪 Đang test`, `🏆 Win`, `❌ Fail`.
- **Red / verification step:** test: SKU không `verdict` (kể cả `cancelled`) → dòng đầu `Kết quả: 🧪 Đang test`; `failed` → `❌ Fail: <lý do>`; dòng "Luồng chính" chỉ hiện khi chưa có task, ở bước nhập, hoặc `blocked` mà không task nào `blocked` (H0701); danh sách SKU có `🏆`/`❌` sau mã, thứ tự không đổi; thẻ có thêm hàng nút Win / Fail / Đang test.
- **Green implementation:** sửa `summarizeTasks`, `legacyLine`, `skuListMessage`, `skuMessage`; thêm hành động menu `verdict`.
- **How to see:** không nhìn thấy được (Telegram ở Task 8).
- **Planned commit:** `feat(logic): sku card and status lead with the verdict`

### [x] Task 5: Menu hỏi lý do fail qua ForceReply
- **Criteria:** `KQT-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/menu.ts`, `host_bridge/src/logic/menu-route.ts`, test tương ứng
- **Config / constants:** dấu câu hỏi lý do fail (dùng chung với Task 3).
- **Red / verification step:** test: nút Win → lệnh `/win SKU`; nút Fail → câu hỏi ForceReply; trả lời đúng câu hỏi → lệnh `/fail SKU <lý do>` kèm `keyboard_back`; tin không trả lời câu hỏi → `pass`.
- **Green implementation:** thêm loại `fail_reason_reply` vào `classifyText`, nhánh trong `menu-route`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(menu): verdict buttons and the fail reason question`

### [x] Task 6: Luật huỷ task và lệnh `/cancel`
- **Criteria:** `KQT-8`, `KQT-9`, `KQT-10`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/task-cancel.ts` (mới), `host_bridge/src/logic/commands.ts`, `host_bridge/src/routes/logic.ts`, test tương ứng
- **Config / constants:** `CANCEL_CONFIRM_TOKEN` (chữ ẩn sau lệnh khi đã xác nhận); loại lỗi từ chối (`done`, `cancelled`, đang đăng).
- **Red / verification step:** test với dữ liệu thật đã gặp: `/cancel A0123 images 01` chưa xác nhận → `kind: cancel_ask` (câu hỏi + hai nút); đã xác nhận + có lượt duyệt mở của đúng task → `kind: cancel_approval` kèm `approval_id` (đi nhánh Huỷ hẳn cũ); không có lượt mở (`H0316-images-01` `waiting`, `H0807-post-01` `running`) → `kind: cancel_task` kèm thay đổi task, `id` các ô `reserved` của lượt cần `released`, `sku_update` lượt 01 khi SKU còn ở bước đó; đang đăng thật (khoá còn hạn + ô đã tới giờ) → từ chối; `done`/`cancelled` → trả lời trạng thái; sai cú pháp → mẫu lệnh và các task chưa xong. Gợi ý lệnh có `cancel`.
- **Green implementation:** hàm thuần `planTaskCancel`; `routeCommand` nhận thêm `slot_rows`, `approval_rows`, `launch_lock`, `now` cho `/cancel`; ánh xạ task → stage duyệt dùng ngược `approvalRun`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): cancel any unfinished task with a confirmation`

### [x] Task 7: Bảng việc có nút 🗑 Huỷ việc
- **Criteria:** `KQT-8`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/menu-board.ts`, `host_bridge/src/logic/menu-route.ts`, test tương ứng
- **Config / constants:** mã hành động `m:` mới (danh sách huỷ, chọn task, Huỷ hẳn, Quay lại); trang dùng `board_page_size`.
- **Red / verification step:** test: Bảng việc có nút 🗑 Huỷ việc khi có task chưa xong; danh sách chỉ task `queued/running/waiting/blocked`, chia trang; chọn task → lệnh `/cancel SKU loại NN`; Huỷ hẳn → lệnh có `CANCEL_CONFIRM_TOKEN`; Quay lại → chỉ gỡ nút; `callback_data` ≤ 64 byte.
- **Green implementation:** thêm danh sách huỷ vào `menu-board.ts`, nhánh nút trong `menu-route.ts`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(menu): cancel list on the task board`

### [x] Task 8: Gắn kết quả và huỷ vào `telegram_poller`
- **Criteria:** `KQT-2`, `KQT-3`, `KQT-8`, `KQT-9`, `KQT-10`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `n8n/scripts/test/workflows.test.mjs`, `n8n/scripts/test/telegram-menu.test.mjs`
- **Config / constants:** —
- **Red / verification step:** test workflow: `Route kind` có `verdict`, `verdict_ask`, `cancel_ask`, `cancel_approval`, `cancel_task`; `verdict` cập nhật đúng dòng `skus` (lọc `sku`) rồi trả lời; `cancel_approval` vào đúng nhánh Huỷ hẳn hiện có với `approval_id`; `cancel_task` ghi task qua `task_track`, đặt ô `released` theo `id`, cập nhật `skus.status` có lọc `sku` + `status`; `/cancel` gửi kèm `slot_rows`, `approval_rows`, `launch_lock`. `validate-workflows` và `node --test` xanh.
- **Green implementation:** thêm nhánh vào poller theo mẫu nhánh lệnh sẵn có.
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(n8n): verdict and task cancel branches in the poller`

### [x] Task 9: Task bị huỷ không xin duyệt nữa
- **Criteria:** `KQT-11`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/routes/logic.ts` (route kiểm task còn sống, dùng `latestTask`), `n8n/workflows/image_generation.json`, `n8n/workflows/content_writing.json`, test tương ứng
- **Config / constants:** —
- **Red / verification step:** test route: task `cancelled` → `alive: false`; `running`/`waiting` → `true`; SKU cũ không có dòng task → `true` (giữ như cũ). Test workflow: cổng đặt trước node ghi bước duyệt và trước lời gọi xin duyệt; `alive: false` → dừng im, không ghi `skus`.
- **Green implementation:** route thuần + node HTTP và IF trong hai workflow.
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(n8n): a cancelled task asks for no review`

### [ ] Task 10: Đưa lên và thử thật
- **Criteria:** `KQT-1`…`KQT-11`
- **Tier:** deep
- **Check:** Verify
- **Files:** `STATE.md`
- **Config / constants:** —
- **Red / verification step:** cần Bắp Đại Ca đồng ý: khởi động lại host_bridge, sao lưu rồi đẩy `telegram_poller`, `image_generation`, `content_writing`, `khmer_translation`. Thử trên Telegram: thẻ SKU (Đang test, Win, Fail có lý do, về Đang test); `/status`; bài mới chạy khi bài cũ chờ duyệt; Huỷ việc `H0316-images-01` và `H0807-post-01`; huỷ một task còn lượt duyệt mở rồi bấm nút cũ.
- **Green implementation:** sửa theo kết quả thử (tính vào Rule 2B).
- **How to see:** Telegram → 📦 Sản phẩm → một SKU → thẻ mở đầu bằng `Kết quả: 🧪 Đang test`, có nút Win / Fail.
- **Planned commit:** `chore(n8n): ship sku verdict and task cancel`

### [ ] Task 11: Cổng kiểm cuối
- **Criteria:** `KQT-12`
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/specs/2026-12-16-sku-verdict-independent-tasks.md`, `STATE.md`
- **Config / constants:** —
- **Red / verification step:** `python .hooks/kit.py check --full` xanh; đối chiếu từng `KQT-n` với kết quả thử Task 10.
- **Green implementation:** chỉ tick tiêu chí đã thấy đạt; ghi tiêu chí chưa thử vào Tồn đọng.
- **How to see:** mở spec, mục 4.
- **Planned commit:** `docs(spec): tick sku verdict criteria after the live check`

## Ghi chú
- Không đụng `meta_dry_run`, `pancake_dry_run`, camp hay bài đã đăng.
- Task 8, 9, 10 đổi workflow đang chạy: chỉ đẩy lên n8n ở Task 10 sau khi Bắp Đại Ca đồng ý, như các lần trước (sao lưu `D:\camflow\backup\`, `push.mjs`).
