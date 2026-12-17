# Implementation Plan: Chọn model Flow theo sản phẩm và tự chuyển khi hết hạn mức
- **Spec:** `docs/specs/2026-12-17-flow-model-selection.md`
- **Branch:** `fix/image-scale-ratio` (đi tiếp trên nhánh đang có sửa Flow `2801a6b` và spec `ANC`; merge một lần qua `/bap-ship`)

## Kết quả dò mã lúc plan
- Model của job: `settings.flow_model` → `/logic/check-round-input` (`RoundConfig.flow_model`) → node `Build Flow job` của `image_round.json` (`defaults.model`) → `flow/runner-agent.ts:95` (`settings.model` cho `driver.submitBatch`).
- Chờ ảnh của một lô Agent: `flow/agent/collector.ts` (`wait()`, 150 giây, có đọc lỗi khung chat mỗi nhịp); hết giờ thì `missingImageError` (`runner-agent.ts:33`, chữ "Chưa nhận được ảnh của cảnh ...", `collector.ts:492`). Câu hết hạn mức của Flow hiện trong khung Agent (đọc trang thật 2026-12-17).
- Trạng thái dài hạn của Flow: `flow/guard/` (`breaker.ts`, `state-file.ts` ghi nguyên tử).
- Cảnh báo ảnh nhỏ hơn 2048: `logic/image-rounds.ts:213-220` (`roundNote`).
- Brief: `logic/ai-schemas/brief.ts` (kiểm), `logic/brief.ts` (`EDITABLE_FIELDS`, kiểu `FieldKind`), `sku_intake.json` (khuôn Gemini `Build Gemini request`, bảng `Format proposal`).
- Baseline `python .hooks/kit.py check`: ĐẠT (2026-12-17).

## Tasks
Mỗi task một commit. `Tier`: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check`: `TDD` hoặc `Verify`.

### [x] Task 1: Cờ `size_sensitive` trong brief
- **Criteria:** `FMS-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/brief.ts`, `host_bridge/src/logic/brief.ts`, `sop/prompts/analyze_product.md`, `docs/contracts/ai_calls.md` (mục 1), test `host_bridge/test/brief.test.ts`
- **Config / constants:** `SIZE_SENSITIVE_FIELD = "size_sensitive"`; từ nhận: `yes/no/có/không/true/false` (hằng, không phân biệt hoa thường)
- **Red / verification step:** test: AI trả `true`/`false` hợp lệ, giá trị khác kiểu → `SIZE_SENSITIVE_INVALID`; brief cũ thiếu trường hợp lệ; `mergeBrief` với `user_edits.size_sensitive: "no"` → `{value: false, source: "user"}`; `"có"` → `true`; `"maybe"` → lỗi tiếng Việt, không ghi.
- **Green implementation:** kiểu `FieldKind` mới `flag`; quy tắc prompt (spec mục 2) và trường trong khuôn JSON.
- **How to see:** không nhìn thấy được tới Task 2.
- **Planned commit:** `feat(logic): the product brief carries a size_sensitive flag`

### [x] Task 2: Nhập SKU hỏi và hiện cờ `size_sensitive`
- **Criteria:** `FMS-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** —
- **Red / verification step:** test workflow: khuôn Gemini có `size_sensitive` kiểu `BOOLEAN` trong `required`; bảng xác nhận có dòng `size_sensitive: yes|no` (kèm `[chốt]` khi `source: user`) và gợi ý sửa; không có dòng khi brief thiếu trường. `validate-workflows.mjs` xanh.
- **Green implementation:** sửa hai node Code (chỉ đổi dạng dữ liệu). Chưa đẩy lên n8n (Task 10).
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(n8n): intake asks for and shows the size_sensitive flag`

### [x] Task 3: Chọn model theo SKU
- **Criteria:** `FMS-2`, `FMS-8`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/flow-models.ts` (mới), `host_bridge/src/routes/logic.ts` (`POST /logic/pick-flow-model`), `docs/contracts/host_bridge_api.md`, `docs/contracts/data_tables.md`, `n8n/data_tables/settings.rows.json`, test `host_bridge/test/logic-flow-models.test.ts`
- **Config / constants:** `settings.flow_model_small` mặc định `Nano Banana 2.1` (dòng mẫu); không viết tên model cứng trong mã ngoài giá trị mặc định đó
- **Red / verification step:** test: SKU nhạy cảm cỡ → `{model: small, fallback_model: main}`; SKU khác → `{model: main, fallback_model: small}`; `small` trống hoặc trùng `main` → không có `fallback_model`; `main` trống → lỗi `FLOW_MODEL_MISSING` tiếng Việt; brief cũ thiếu cờ → như SKU khác; route từ chối trường lạ.
- **Green implementation:** hàm thuần + route mỏng.
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(logic): pick the Flow model and its fallback per SKU`

### [x] Task 4: Đọc câu hết hạn mức của Flow
- **Criteria:** `FMS-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/flow/guard/quota-notice.ts` (mới), test `host_bridge/test/flow/quota-notice.test.ts`
- **Config / constants:** câu mẫu thật ngày 2026-12-17 làm fixture trong test; không đặt chữ Flow ở nơi khác ngoài file này (`FLOW_TEXT` nếu hợp với `selectors.ts`)
- **Red / verification step:** test `parseQuotaNotice(text, model)`: câu thật → `{exhausted: true, resets_in_hours: 19}`; thiếu phần giờ → `{exhausted: true, resets_in_hours: null}`; model khác tên → `{exhausted: false}`; "you have 2 ... left" → `false`; chữ hoa, xuống dòng, khoảng trắng thừa vẫn nhận; không có câu → `false`.
- **Green implementation:** hàm thuần, regex dựng từ tên model đã thoát ký tự đặc biệt.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): recognise Flow's model quota notice`

### [x] Task 5: Kho trạng thái hạn mức `quota.json`
- **Criteria:** `FMS-4`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/flow/guard/quota.ts` (mới), test `host_bridge/test/flow/quota.test.ts`
- **Config / constants:** `QUOTA_FILE = "quota.json"`, lề an toàn sau giờ đặt lại, số phút mặc định khi không đọc được giờ (60)
- **Red / verification step:** test với thư mục tạm và đồng hồ giả: ghi model hết hạn mức tới `now + N giờ + lề`; `isExhausted` đúng trước và sau giờ đó; `chooseModel(preferred, fallback)` trả model dùng được và lý do; file hỏng hoặc thiếu → không model nào hết, có cảnh báo; ghi nguyên tử qua `state-file.ts`.
- **Green implementation:** kho nhỏ theo mẫu `breaker.ts`.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(flow): remember until when a Flow model is out of quota`

### [x] Task 6: Job mang model dự phòng, runner chọn model khi bắt đầu
- **Criteria:** `FMS-2`, `FMS-4`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/job/validate.ts`, `host_bridge/src/flow/runner-agent.ts`, `host_bridge/src/flow/store/manifest.ts`, `host_bridge/src/flow/runtime.ts` (nối kho quota), test `host_bridge/test/flow/runner-agent.test.ts`, `job-validate.test.ts`, `docs/contracts/host_bridge_api.md` (`POST /flow/jobs`, `GET /flow/jobs/{id}`)
- **Config / constants:** —
- **Red / verification step:** test: `defaults.fallbackModel` hợp lệ khi là chuỗi; lô chạy bằng `defaults.model` khi còn hạn mức, bằng `fallbackModel` khi `quota.json` nói model chính đang hết; model đã dùng ghi vào manifest của từng cảnh (`model`, `model_reason`) và trả trong `GET /flow/jobs/{id}`.
- **Green implementation:** chọn model một lần lúc lô bắt đầu (không lúc xếp hàng); không đổi hành vi khi job không có `fallbackModel`.
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(flow): a job carries a fallback model and starts on one with quota`

### [x] Task 7: Hết hạn mức giữa chừng thì gửi lại cảnh còn thiếu bằng model dự phòng
- **Criteria:** `FMS-5`, `FMS-6`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/flow/agent/collector.ts`, `host_bridge/src/flow/runner-agent.ts`, `host_bridge/src/flow/runner-types.ts` (mã lỗi), test `host_bridge/test/flow/runner-agent.test.ts`, `agent-collector.test.ts`
- **Config / constants:** `FLOW_MODEL_QUOTA_EXHAUSTED`
- **Red / verification step:** test với driver và trang giả: trang hiện câu hết hạn mức của model đang dùng khi đang chờ ảnh → collector dừng sớm với kết quả "hết hạn mức" (không đợi đủ 150 giây); runner ghi `quota.json`, gửi lại **chỉ các cảnh chưa có ảnh** bằng model dự phòng và hoàn tất; cảnh đã có ảnh không gửi lại; chỉ chuyển một lần mỗi lô; cầu dao không mở. Hai model cùng hết → các cảnh thiếu lỗi `FLOW_MODEL_QUOTA_EXHAUSTED` với `message_vi` nêu giờ đặt lại sớm nhất, `action_vi` "gõ /retry sau giờ đó". Câu của model khác → bỏ qua.
- **Green implementation:** đọc câu bằng `parseQuotaNotice` ở mỗi nhịp chờ (trên chữ khung Agent hoặc trang); vòng chạy lại lô thu gọn trong runner.
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(flow): switch to the fallback model when Flow runs out of quota`

### [x] Task 8: Tin duyệt nói model đã dùng
- **Criteria:** `FMS-7`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/image-rounds.ts` (`roundNote`), `host_bridge/src/routes/logic.ts` (thân `/logic/round-note` nếu đổi), `docs/contracts/host_bridge_api.md`, `docs/contracts/telegram.md` (nếu tin đổi chữ), test `host_bridge/test/logic-image-rounds.test.ts`
- **Config / constants:** chữ tiếng Việt của dòng model là hằng
- **Red / verification step:** test: ảnh dùng model khác model gốc vì hết hạn mức → dòng "ảnh N tạo bằng Nano Banana 2.1 vì Nano Banana 3 hết hạn mức (đặt lại khoảng HH:MM)"; SKU nhạy cảm cỡ → dòng "dùng Nano Banana 2.1 (hàng nhạy cảm cỡ)"; cảnh báo "chỉ 1024, cần 2048" chỉ bật cho ảnh do model kỳ vọng 2048 (`flow_model`) tạo ra mà nhỏ; không thông tin model (job cũ) → như hiện nay.
- **Green implementation:** `roundNote` nhận thêm model của từng ảnh và model kỳ vọng.
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(logic): the review note names the Flow model behind each image`

### [ ] Task 9: Nối chọn model vào `image_round`
- **Criteria:** `FMS-2`, `FMS-7`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/image_round.json`, `n8n/scripts/test/workflows.test.mjs`
- **Config / constants:** —
- **Red / verification step:** test workflow: gọi `/logic/pick-flow-model` (có thử lại 3 lần) trước `Build Flow job`; `Build Flow job` đặt `defaults.model` và `defaults.fallbackModel` từ câu trả lời; lỗi `FLOW_MODEL_MISSING` dừng với chữ tiếng Việt, chưa gửi gì sang Flow; model từng ảnh (từ kết quả job) và model kỳ vọng được chuyển vào `round-note`. `validate-workflows.mjs` và `node --test` n8n xanh.
- **Green implementation:** thêm node HTTP và sửa node Code (chỉ đổi dạng dữ liệu).
- **How to see:** không nhìn thấy được tới Task 10.
- **Planned commit:** `feat(n8n): image rounds pick the Flow model per SKU`

### [ ] Task 10: Đưa lên và chạy thật
- **Criteria:** `FMS-8`, `FMS-9`
- **Tier:** deep
- **Check:** Verify
- **Files:** `STATE.md`, `docs/runbook/flow-trial.md` (ghi lượt chạy thật, cách đặt `size_sensitive` tay cho SKU cũ)
- **Config / constants:** thêm dòng `settings.flow_model_small = Nano Banana 2.1`
- **Red / verification step:** cần Bắp Đại Ca đồng ý: sao lưu rồi đẩy `sku_intake`, `image_round`; `create-tables.mjs` thêm dòng settings; khởi động lại host_bridge khi Flow `idle`. Thử: (a) lúc Nano Banana 3 còn hết hạn mức, `/images` một SKU không nhạy cảm cỡ: ảnh ra bằng 2.1, không chờ 150 giây, tin duyệt nói lý do, `quota.json` có giờ đặt lại; (b) nhập một SKU túi hoặc đồng hồ mới: bảng xác nhận có `size_sensitive: yes`, `/images` dùng 2.1 ngay; (c) sau giờ đặt lại, job của SKU không nhạy cảm dùng lại Nano Banana 3.
- **Green implementation:** sửa theo kết quả thử (tính vào Rule 2B).
- **How to see:** Telegram → tin duyệt ảnh có dòng "tạo bằng Nano Banana 2.1 vì ..."; `D:\camflow\flow\quota.json`.
- **Planned commit:** `chore(n8n): ship the Flow model selection and record the live run`

### [ ] Task 11: Cổng kiểm cuối và chốt `ANC`
- **Criteria:** `FMS-8` (và đóng `ANC-9`, `ANC-10` của plan `docs/plans/2026-12-17-image-scale-anchor-plan.md`)
- **Tier:** light
- **Check:** Verify
- **Files:** `docs/specs/2026-12-17-flow-model-selection.md`, `docs/specs/2026-12-17-image-scale-anchor.md`, `docs/plans/2026-12-17-image-scale-anchor-plan.md`, `STATE.md`
- **Config / constants:** —
- **Red / verification step:** `python .hooks/kit.py check --full` xanh; đối chiếu từng `FMS-n` và `ANC-n` với test và kết quả chạy thật; tick tay Task 9, 10 của plan `ANC` kèm kết quả (đồng hồ có mỏ neo đạt; túi không mỏ neo sai tỉ lệ trên Nano Banana 3; quyết định về quy tắc "cỡ bằng chữ").
- **Green implementation:** chỉ tick tiêu chí đã thấy đạt; còn lại ghi Open items.
- **How to see:** mở hai spec, mục 4.
- **Planned commit:** `docs(spec): tick the model selection and scale anchor criteria after the live runs`

## Ghi chú
- Phủ tiêu chí: `FMS-1` T1, T2; `FMS-2` T3, T6, T9; `FMS-3` T4; `FMS-4` T5, T6; `FMS-5` T7; `FMS-6` T7; `FMS-7` T8, T9; `FMS-8` T3, T10, T11; `FMS-9` T10.
- `kit.py` chỉ theo một plan đang chạy: từ plan này, tiến độ là của `FMS`. Task 9, 10 còn lại của plan `ANC` được đóng tay trong Task 11 (không mất dấu).
- Hạn mức Nano Banana 3 đang hết (đặt lại khoảng sáng 2026-12-18): phần (a) của `FMS-9` thử được ngay khi triển khai, phần (c) phải chờ.
- Sửa chữ SOP (`analyze_product.md`, Task 1) cần Bắp Đại Ca duyệt chữ trước khi commit.
