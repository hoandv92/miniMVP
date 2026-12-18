# Implementation Plan: Bối cảnh bộ ảnh (2–3 mỗi bộ, dùng lại có luật) và chuỗi model kịch bản ảnh
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (amend 2026-12-18: `IMG-3`, `IMG-5`, `IMG-6`, `AI-1`, `AI-2`)
- **Branch:** `chore/gemini-script-quality` (đã có `3b2af22`, `185cd7c`, `3d79c63`, `ae96515` cùng mạch chất lượng ảnh)

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Chuỗi model dự phòng theo việc gọi (`purpose`)
- **Criteria:** `AI-2`, `AI-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/gemini/settings.ts`, relay Gemini (`host_bridge/src/gemini/*`), `host_bridge/src/routes/gemini.ts`, `sop/gemini.json`, `docs/contracts/host_bridge_api.md`, test relay/settings
- **Config / constants:** `sop/gemini.json → fallback_models_by_purpose.image_script = ["gemini-3.8-flash","gemini-3.6-flash"]`; tên `purpose` khớp `MODEL_NAME_PATTERN`-kiểu (chữ thường, `_`), tối đa 5 model mỗi chuỗi.
- **Red / verification step:** test: yêu cầu có `purpose: "image_script"` không gửi `fallback_models` thì relay thử 3.5-flash → 3.8-flash → 3.6-flash và **không** gọi lite; `purpose` lạ hoặc không có thì dùng chuỗi chung; `fallback_models` gửi kèm thì thắng; settings sai kiểu bị từ chối và giữ mặc định.
- **Green implementation:** đọc và kiểm `fallback_models_by_purpose` trong settings; route nhận `purpose` (strictObject); relay chọn chuỗi.
- **How to see:** không nhìn thấy được (xem nhật ký `host_bridge-*.jsonl` ở Task 6).
- **Planned commit:** `feat(gemini): pick the fallback chain by call purpose`

### [x] Task 2: Kịch bản có `scene_id` từng cảnh, 2–3 bối cảnh mỗi bộ
- **Criteria:** `IMG-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/script.ts`, `host_bridge/src/routes/logic.ts` (ngữ cảnh validate nếu cần), `docs/contracts/ai_calls.md` §2, `host_bridge/test/ai-image-schemas.test.ts`
- **Config / constants:** `MIN_SCENES_PER_SET = 2`, `MAX_SCENES_PER_SET = 3` (hằng có tên); áp cho bộ đủ cảnh, không áp cho làm lại một phần.
- **Red / verification step:** test: thiếu `shots[i].scene_id` → lỗi; `scene_id` cảnh không thuộc ứng viên → lỗi; bộ đủ 6 cảnh chỉ 1 bối cảnh hoặc 4 bối cảnh → lỗi; mọi cảnh có người cùng một bối cảnh → lỗi; làm lại một phần (expected_shots) với 1 bối cảnh → hợp lệ; `scene_id` đầu kịch bản phải là một trong các `scene_id` của cảnh.
- **Green implementation:** thêm kiểm trong `validateScript`; thông điệp tiếng Việt.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(images): require a scene per shot and two to three scenes per set`

### [x] Task 3: Luật dùng lại bối cảnh giữa các bộ
- **Criteria:** `IMG-6`, `IMG-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/rounds.ts` (`readImageSetInputs` gom cả `shots[].scene_id`, trả thêm danh sách theo bộ kèm thời điểm), `host_bridge/src/logic/image-set.ts`, `host_bridge/src/routes/logic.ts` (`/logic/plan-image-set` nhận `current_set`), test `logic-image-set.test.ts` và test files rounds, `docs/contracts/host_bridge_api.md`
- **Config / constants:** không thêm.
- **Red / verification step:** test: vòng 2 của bộ 3 không loại bối cảnh của bộ 3; vẫn loại bối cảnh bộ 1, 2; hết bối cảnh mới thì trả các bối cảnh SKU dùng lâu nhất về trước kèm `reused: true` thay vì `NO_FRESH_SCENE`; `/images` (startImageSet) cũng theo luật (b).
- **Green implementation:** tách `used_scene_ids` thành của bộ khác và của bộ hiện tại; chọn bù theo thứ tự dùng cũ nhất.
- **How to see:** không nhìn thấy được (Task 6).
- **Planned commit:** `feat(images): keep a set's own scenes across rounds and reuse the oldest when none is fresh`

### [x] Task 4: Làm lại một phần giữ bối cảnh từng ảnh, ghi lượt dùng mọi bối cảnh
- **Criteria:** `IMG-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/round-context.ts` (bối cảnh từng cảnh của vòng trước cho làm lại một phần; danh sách `scene_ids` của bộ cho cập nhật `uses`/`skus.scene_ids`), test `logic-round-context.test.ts`
- **Config / constants:** không thêm.
- **Red / verification step:** test: kịch bản vòng trước có S2 ở `cafe_table`, S5 ở `city_hotel_lobby` → ngữ cảnh làm lại S2, S5 nêu đúng bối cảnh từng ảnh; danh sách bối cảnh cần ghi lượt dùng gồm mọi `scene_id` khác nhau của kịch bản.
- **Green implementation:** hàm thuần trả `scene_ids` của kịch bản và gợi ý bối cảnh từng ảnh cho prompt làm lại.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(images): keep each redone shot's scene and count every scene of a set`

### [x] Task 5: Chữ SOP kịch bản cho 2–3 bối cảnh
- **Criteria:** `IMG-5`
- **Tier:** light
- **Check:** Verify
- **Files:** `sop/prompts/image_script.md` (luật 1, 6, mẫu JSON có `shots[].scene_id`), `docs/contracts/ai_calls.md` ghi chú amend
- **Config / constants:** không.
- **Red / verification step:** đọc lại prompt: không còn câu "Keep the same chosen scene … across all shots"; mẫu JSON có `scene_id` từng cảnh; `check` đạt.
- **Green implementation:** sửa chữ.
- **How to see:** `D:\camflow\sku\<SKU>\02_images\...\script.json` của bộ mới có `scene_id` từng cảnh (sau Task 6).
- **Planned commit:** `chore(sop): ask for two to three scenes per set with a scene per shot`

### [x] Task 6: Nối workflow `image_round`, đẩy n8n, khởi động lại host_bridge
- **Criteria:** `AI-2`, `IMG-5`, `IMG-6`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/image_round.json` (gửi `purpose: "image_script"` ở hai node gọi kịch bản; `Plan set scenes body` gửi bộ hiện tại; dòng ℹ️ khi dùng lại bối cảnh; `Update scene stats` cho mọi bối cảnh của kịch bản), `n8n/scripts/test/workflows.test.mjs`, `docs/runbook/manual_steps.md` nếu cần
- **Config / constants:** không.
- **Red / verification step:** test workflow: hai node gọi Gemini kịch bản có `purpose`; node plan gửi `current_set`; `check --full` đạt. Sao lưu `image_round` live vào `D:\camflow\backup\image_round_before_scenes_2026-12-18.json`; khởi động lại host_bridge **trước** khi đẩy workflow (runbook), kiểm PID mới và `/health`.
- **Green implementation:** sửa node, đẩy, khởi động lại.
- **How to see:** Telegram: `/retry H0399 images 03` chạy được (không còn `NO_FRESH_SCENE`); nhật ký `host_bridge-2026-12-18.jsonl` của lượt gọi kịch bản không có `flash-lite`.
- **Planned commit:** `feat(n8n): send the script purpose, plan scenes per set and count every scene`

### [x] Task 7: Chạy thật và tick tiêu chí
- **Criteria:** `IMG-5`, `IMG-6`, `AI-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** spec (tick kèm bằng chứng), `STATE.md`
- **Config / constants:** không.
- **Red / verification step:** Bắp Đại Ca chạy `/retry H0399 images 03` và `/images` một SKU khác; MeoHuHong xem `script.json` (2–3 `scene_id`), ảnh (cảnh có người ở nơi khác nhau), nhật ký model.
- **Green implementation:** tick `IMG-5`, `IMG-6`, `AI-2` với bằng chứng.
- **How to see:** tin duyệt ảnh trên Telegram: các ảnh ở 2–3 nơi khác nhau.
- **Planned commit:** `docs(spec): tick IMG-5, IMG-6 and AI-2 after the live run`

## Amend 2026-12-18 (lần hai): `IMG-7`, `IMG-8`
- **Branch:** `fix/image-prompt-dupes-logo` (tạo từ `main`; `chore/gemini-script-quality` đã merge).

### [x] Task 8: Chặn `prompt_en` trùng nhau trong một kịch bản
- **Criteria:** `IMG-7`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/script.ts`, `host_bridge/test/ai-image-schemas.test.ts`, `docs/contracts/ai_calls.md` §2 (thêm mã lỗi `PROMPT_DUPLICATE`)
- **Config / constants:** mã lỗi `PROMPT_DUPLICATE` (hằng có tên như các mã lỗi khác); không thêm tham số tinh chỉnh.
- **Red / verification step:** test: hai cảnh cùng `prompt_en` → lỗi `PROMPT_DUPLICATE` nêu số hai cảnh; chỉ khác hoa thường hoặc khoảng trắng → vẫn lỗi; sáu prompt khác nhau → hợp lệ; làm lại một phần hai cảnh khác nhau → hợp lệ. Kiểm thêm: workflow `image_round` có cho AI viết lại khi `validate-ai` báo lỗi kịch bản (đọc node; nếu không có thì báo Bắp Đại Ca, không tự thêm).
- **Green implementation:** chuẩn hoá chuỗi rồi gom theo giá trị trong `validateScript`; thông điệp tiếng Việt.
- **How to see:** không nhìn thấy được (Task 10).
- **Planned commit:** `fix(images): reject a script whose shots repeat the same prompt`

### [x] Task 9: Bộ chấm đối chiếu từng chi tiết dễ sai và chữ logo
- **Criteria:** `IMG-8`
- **Tier:** light
- **Check:** Verify
- **Files:** `sop/prompts/score_images.md`, `docs/contracts/ai_calls.md` §3 nếu đổi mô tả
- **Config / constants:** không.
- **Red / verification step:** đọc lại prompt: có câu bắt buộc kiểm từng mục `fragile_details`, chữ và logo so từng ký tự với ảnh tham chiếu, sai một ký tự là `pass: false` với lý do "sai chữ trên logo"; biến `{{fragile_details}}` giữ nguyên; `python .hooks/kit.py check --full` đạt.
- **Green implementation:** sửa chữ prompt.
- **How to see:** sau Task 10, tin duyệt ảnh có lý do "sai chữ trên logo" ở ảnh logo méo.
- **Planned commit:** `chore(sop): make the scorer check every fragile detail and logo letter`

### [x] Task 10: Chạy thật và tick `IMG-7`, `IMG-8`
- **Criteria:** `IMG-7`, `IMG-8`
- **Tier:** standard
- **Check:** Verify
- **Files:** spec (tick kèm bằng chứng), `docs/ideas/2026-12-18-image-quality-open-issues.md` (đánh dấu mục 8, 9), `STATE.md`
- **Config / constants:** không.
- **Red / verification step:** khởi động lại host_bridge (PID mới, `/health` ok); Bắp Đại Ca chạy `/images` hoặc `/retry` một SKU có logo (ví dụ H0395); MeoHuHong xem `script.json` (không prompt trùng; nhật ký có lỗi `PROMPT_DUPLICATE` thì AI đã viết lại) và `scores.json` (ảnh logo méo bị `pass: false` đúng lý do).
- **Green implementation:** tick tiêu chí với bằng chứng.
- **How to see:** tin duyệt ảnh trên Telegram: ảnh có chữ logo sai bị đánh dấu "sai chữ trên logo".
- **Planned commit:** `docs(spec): tick IMG-7 and IMG-8 after the live run`
