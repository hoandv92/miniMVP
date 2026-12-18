# Feature Spec: Chọn model Flow theo sản phẩm và tự chuyển khi hết hạn mức
- **Spec ID:** `FMS`
- **Date:** 2026-12-17
- **Status:** `DONE (2026-12-18, đóng với một model Nano Banana 2.1)` (Bắp Đại Ca chốt 2026-12-17: chọn model theo SKU, AI đề xuất cờ "nhạy cảm cỡ" khi nhập SKU và Bắp Đại Ca sửa được; Nano Banana 3 hết hạn mức thì chuyển sang 2.1)

## 1. Goal & scope (YAGNI)
- **Problem:**
  - Với hàng nhỏ (túi 20cm, đồng hồ), Nano Banana 3 vẽ sản phẩm to hơn thật; Nano Banana 2.1 cho tỉ lệ hợp lý hơn (lô A/B 2026-12-17: 2.1 nhỏ hơn 10–25%; H0398T: 2.1 hợp lý cả khi không có ảnh mỏ neo). Bằng chứng còn mỏng (mỗi bộ 3 ảnh, đo bằng mắt) nên lựa chọn phải chỉnh được, không cứng trong mã.
  - Nano Banana 3 có hạn mức 24 giờ. Hết hạn mức, Flow hiện "You requested 3 images, but you have 0 Nano Banana 3 images left for this 24-hour window (resets in about 19 hours)". host_bridge không nhận ra câu này: nó chờ 150 giây rồi báo "Chưa nhận được ảnh của cảnh ... sau 150 giây" (H0398T, 2026-12-17, hai lần liền), làm Bắp Đại Ca tưởng treo.
- **In scope (MVP):**
  1. Cờ `size_sensitive` của SKU (hàng mà cỡ so với người là điểm bán): AI phân tích đề xuất khi nhập SKU, hiện trong bảng xác nhận, Bắp Đại Ca sửa được.
  2. Chọn model cho job: SKU nhạy cảm cỡ dùng `settings.flow_model_small`, SKU khác dùng `settings.flow_model`; job mang thêm model dự phòng.
  3. Nhận ra "hết hạn mức" của một model trên trang Flow, ghi nhớ tới giờ đặt lại, chạy lại phần còn thiếu của lô bằng model dự phòng, các lô sau dùng model dự phòng tới giờ đó rồi tự quay về model gốc.
  4. Tin duyệt ảnh nói ảnh dùng model nào và vì sao khác model gốc; cảnh báo "ảnh chỉ 1024" không bật nhầm khi chuyển model có chủ ý.
- **Out of scope:**
  - Tự đoán "nhạy cảm cỡ" theo loại hàng (`category` quá thô: túi và đồng hồ cùng `fashion_women`) hoặc danh sách từ khoá.
  - Dự đoán hạn mức trước khi hết; theo dõi số ảnh còn lại; model thứ ba (Nano Banana 2 Lite).
  - Lệnh Telegram đặt cờ cho **SKU đã có**: SKU cũ không có `size_sensitive` coi như "không"; muốn đặt thì Bắp Đại Ca sửa tay `01_analysis/brief.json` một lần (ghi ở runbook). Thêm lệnh khi thực sự cần.
  - Đổi cầu dao, hàng đợi một luồng, hay phần ảnh mỏ neo tỉ lệ của spec `ANC`.

## 2. Business rules & configuration
- **Cờ `size_sensitive`:** trường brief `{value: true|false, source: ai|user}`. Prompt `analyze_product.md` bảo AI đặt `true` khi **kích thước thật của sản phẩm so với cơ thể người là điểm cần thể hiện và dễ bị vẽ sai**: túi xách cỡ nhỏ và vừa, đồng hồ, trang sức, ốp và phụ kiện điện thoại nhỏ, tai nghe; `false` cho hàng lớn hoặc cỡ không quan trọng (đồ gia dụng lớn, quần áo, đồ nội thất). Thiếu trường (brief cũ) = `false`. Bắp Đại Ca sửa bằng dòng `size_sensitive: yes` hoặc `no` (cũng nhận `có`, `không`, `true`, `false`, không phân biệt hoa thường) trong bước xác nhận; đã sửa thì `source: user`.
- **Chọn model của job:** `preferred` = `settings.flow_model_small` nếu SKU nhạy cảm cỡ, ngược lại `settings.flow_model`. `fallback` = model còn lại của hai giá trị (SKU nhạy cảm cỡ: `flow_model`; SKU khác: `flow_model_small`). Hai giá trị giống nhau (hoặc `flow_model_small` trống) = một model duy nhất, không có chuyển dự phòng.
- **Nhận ra hết hạn mức:** câu của Flow gồm tên model và số giờ đặt lại. Nhận khi trang chứa `you have 0 <tên model> images left` (không phân biệt hoa thường, khoảng trắng co giãn) kèm `resets in about N hour(s)` (N số nguyên, tuỳ chọn). Chữ Flow có thể đổi: câu không nhận ra thì giữ hành vi cũ (hết thời gian chờ, lỗi rõ nghĩa), không đoán.
- **Trạng thái hạn mức:** file `quota.json` cạnh `breaker.json` trong thư mục dữ liệu Flow: `{ "<model>": "<ISO giờ đặt lại>" }`. `until` = giờ ghi + N giờ + lề an toàn; không đọc được N thì ghi 60 phút. Ghi nguyên tử như `breaker.json`. File hỏng hoặc thiếu = không model nào hết hạn mức (kèm cảnh báo log). Qua giờ `until` thì model được coi là còn hạn mức và job sau dùng lại model gốc.
- **Chạy một job:** vào đầu job, dùng `preferred` nếu chưa hết hạn mức theo `quota.json`, ngược lại `fallback`. Nếu trong lúc chạy một lô (Agent) trang hiện câu hết hạn mức của model đang dùng, ghi vào `quota.json`, chọn lại model, rồi **gửi lại đúng các cảnh chưa có ảnh** bằng model mới (tối đa một lần chuyển mỗi lô, không đếm là lỗi cầu dao). Cả hai model hết hạn mức: dừng, lỗi tiếng Việt nêu giờ đặt lại sớm nhất, hết `/retry` được sau giờ đó.
- **Ảnh lẫn kích thước:** một bộ có thể có ảnh 2048 (Nano Banana 3) và ảnh 1024 (2.1) khi chuyển giữa chừng; chấp nhận, tin duyệt nói rõ.
- **Secrets / infrastructure mới:** không có.
- **Tham số chỉnh được:** `settings.flow_model_small` (mặc định `Nano Banana 2.1`; dòng thêm vào bảng `settings` của n8n và `n8n/data_tables/settings.rows.json`, như `scale_anchor`). `settings.flow_model` có sẵn.
- **Enums / hằng:** lề an toàn sau giờ đặt lại, số phút mặc định khi không đọc được giờ, tên file `quota.json`, mã lỗi `FLOW_MODEL_QUOTA_EXHAUSTED`.

## 3. Database & interfaces
- **Schema changes:** `None` (cột `skus` không đổi; `size_sensitive` nằm trong `brief.json`; `quota.json` là file trạng thái ngoài repo).
- **API / module signatures (chốt ở plan):**
  - `ai-schemas/brief.ts`: thêm `size_sensitive` (boolean, không bắt buộc); `logic/brief.ts`: trường người sửa được (`yes/no/có/không`); `sop/prompts/analyze_product.md` và khuôn Gemini của `sku_intake.json`; hợp đồng `ai_calls.md` mục 1.
  - Hàm thuần `pickFlowModels({settings, brief}) → {model, fallback_model}` trong `host_bridge/src/logic/`, nối bằng route `POST /logic/pick-flow-model`; `image_round` (node `Build Flow job`) đặt `defaults.model` và `defaults.fallbackModel`.
  - `flow/job/validate.ts`: nhận `defaults.fallbackModel` (tuỳ chọn, chuỗi).
  - `flow/guard/` thêm kho `quota` (đọc, ghi, hết hạn) và hàm thuần đọc câu hết hạn mức (`parseQuotaNotice(text, model) → {exhausted, resets_in_hours}`); `flow/runner-agent.ts` chọn model đầu job, nhận ra hết hạn mức khi chờ ảnh, và gửi lại cảnh còn thiếu; `manifest` ghi model đã dùng cho từng cảnh.
  - `logic/image-rounds.ts` (`roundNote`): dòng về model đã dùng; cảnh báo kích thước chỉ cho ảnh do model kỳ vọng 2048.
  - Hợp đồng: `host_bridge_api.md`, `data_tables.md`, `telegram.md` nếu tin duyệt đổi chữ.
- **External services:** Flow qua nút bấm. Test dùng driver giả có sẵn (thêm tình huống "trang hiện câu hết hạn mức"); câu mẫu là bản chụp thật ngày 2026-12-17 ở trên.

## 4. Acceptance criteria
- [x] `FMS-1` **Cờ ở bước nhập:** bảng xác nhận SKU mới có dòng `size_sensitive: yes|no` do AI đề xuất; Bắp Đại Ca sửa bằng `size_sensitive: no` thì brief ghi `value: false, source: user`; giá trị lạ báo lỗi tiếng Việt, không ghi. Brief cũ không có trường vẫn hợp lệ và coi như `false`. Test cho từng nhánh. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-2` **Chọn model:** `pickFlowModels` trả `{model: flow_model_small, fallback_model: flow_model}` cho SKU nhạy cảm cỡ và ngược lại cho SKU khác; `flow_model_small` trống hoặc trùng `flow_model` thì không có `fallback_model`; job gửi Flow mang đúng `defaults.model` và `defaults.fallbackModel`. Test thuần và test workflow `image_round`. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-3` **Nhận hết hạn mức:** `parseQuotaNotice` nhận đúng câu thật "You requested 3 images, but you have 0 Nano Banana 3 images left for this 24-hour window (resets in about 19 hours)" (model đúng, 19 giờ), nhận khi thiếu phần giờ, và **không** nhận khi tên model khác, khi còn ảnh ("you have 2 ... left"), hoặc khi không có câu. Test với chữ thật. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-4` **Trạng thái hạn mức:** ghi `quota.json` khi hết, đọc để chọn model đầu job, hết hạn thì job sau dùng lại model gốc; file hỏng hoặc thiếu không làm hỏng job (kèm cảnh báo log); ghi nguyên tử. Test với đồng hồ giả. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-5` **Chuyển giữa chừng:** khi trang hiện câu hết hạn mức của model đang dùng lúc chờ ảnh, runner ghi `quota.json`, **gửi lại đúng các cảnh chưa có ảnh** bằng model dự phòng và hoàn tất lô mà không báo lỗi; cảnh đã có ảnh không bị gửi lại; không chuyển quá một lần mỗi lô; không mở cầu dao. Test với driver giả. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-6` **Cả hai hết:** dừng với `FLOW_MODEL_QUOTA_EXHAUSTED`, `message_vi` nêu giờ đặt lại sớm nhất, `action_vi` nói gõ `/retry` sau giờ đó; không ảnh nào bị đánh dấu thất bại oan. Test. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-7` **Tin duyệt:** khi ảnh dùng model khác model gốc (hoặc khác lựa chọn theo SKU), tin duyệt có một dòng tiếng Việt nêu model đã dùng và lý do (hết hạn mức hoặc SKU nhạy cảm cỡ); cảnh báo "chỉ 1024, cần 2048" không bật cho ảnh do 2.1 tạo có chủ ý nhưng vẫn bật cho ảnh Nano Banana 3 nhỏ bất thường. Test `roundNote`. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-8` **Cấu hình và hợp đồng:** dòng `settings.flow_model_small` có trong n8n và `settings.rows.json`; `host_bridge_api.md`, `data_tables.md`, `ai_calls.md` (và `telegram.md` nếu đổi tin) cập nhật cùng commit với mã; `python .hooks/kit.py check --full` xanh. *(đóng 2026-12-18 ở mức test đơn vị và workflow; mã chuyển model dự phòng chưa chạy thật vì Bắp Đại Ca chốt dùng một model Nano Banana 2.1 cho mọi SKU, xem `FMS-9`.)*
- [x] `FMS-9` **Chạy thật:** (amend 2026-12-18) ~~(a)~~ và ~~(c)~~ (bỏ 2026-12-18: Bắp Đại Ca chốt dùng Nano Banana 2.1 cho mọi SKU nên không còn chuyển dự phòng để thử); (b) `/images` một SKU nhạy cảm cỡ dùng 2.1 ngay từ đầu: đã thấy đạt với H0351T, H0397, H0398 (lượt thử 2026-12-17, chi tiết trong `docs/ideas/2026-12-18-image-quality-open-issues.md` mục 2.4).

## 5. Edge cases
- Chuyển model giữa lúc lô có 3 cảnh, một cảnh đã xong: chỉ gửi lại 2 cảnh còn thiếu bằng model dự phòng.
- Flow hiện câu hết hạn mức của model **khác** model đang chạy: bỏ qua, không đổi gì.
- Câu hết hạn mức không có phần giờ: ghi 60 phút, thử lại model gốc sau đó.
- `settings.flow_model_small` ghi tên model Flow không có trong menu: lỗi menu hiện có (`UI_CONTROL_MISSING`) nêu tên model; không tự đổi sang model khác.
- Job đang chạy (hàng đợi) khi `quota.json` đổi: model chọn ở lúc job bắt đầu chạy, không ở lúc xếp hàng.
- SKU thử `H0397T`, `H0398T` và SKU cũ: không có `size_sensitive` thì dùng model gốc, như hiện nay.
- Bộ ảnh lẫn 2048 và 1024: album Telegram và bước xoá dấu Flow vẫn chạy (mặt nạ 1024 đã có từ spec `WMK`).

## 6. Change log
- 2026-12-17: tạo spec sau thử A/B model và sự cố hết hạn mức Nano Banana 3 lúc 15:00 (Flow báo 0 ảnh còn lại, đặt lại sau khoảng 19 giờ). Bắp Đại Ca chọn AI đề xuất cờ nhạy cảm cỡ khi nhập SKU và cho sửa (không dùng danh sách từ khoá cố định).

- 2026-12-18: amend. Bắp Đại Ca chốt dùng Nano Banana 2.1 cho mọi SKU (`settings.flow_model` = `flow_model_small` = `Nano Banana 2.1`). Cơ chế chọn model theo SKU và dự phòng hạn mức (`FMS-1`..`FMS-7`) giữ nguyên trong mã, không còn kích hoạt khi hai giá trị bằng nhau; muốn dùng lại Nano Banana 3 chỉ cần đặt lại `flow_model`. `FMS-9` (a) và (c) bỏ.