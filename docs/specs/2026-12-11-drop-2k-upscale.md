# Feature Spec: Bỏ bước nâng 2K sau khi duyệt ảnh (dùng Nano Banana 3, ảnh ra sẵn 2K)
- **Spec ID:** `NOUP`
- **Date:** 2026-12-11
- **Status:** `AMENDED (2026-12-12)` (Bắp Đại Ca duyệt 2026-12-11; amend 2026-12-12: thêm `NOUP-10..12` sau lượt thử H0422). `FLW-8` đổi thành `SUPERSEDED` qua `/bap-amend` trong plan (xem mục 3).

## 1. Goal & scope (YAGNI)
- **Problem:** Sau khi Bắp Đại Ca duyệt ảnh, quy trình hiện gọi `POST /flow/upscale` để nâng ảnh đã duyệt lên 2K bằng nút giao diện Flow (`FLW-8`). Nano Banana 3 nay là model mặc định cho agent Flow và **chỉ xuất 2K** (nhỏ nhất 2048); Nano Banana 2.1 còn xuất 1024. Bước nâng vì vậy thừa: thêm một lượt thao tác giao diện (rủi ro lỗi, tốn hạn mức, chặn hàng đợi Flow bằng `409 FLOW_BUSY`) mà không thêm gì.
- **In scope (MVP):**
  1. Chuyển cấu hình model sang **Nano Banana 3** và kiểm bằng một lượt chạy thật rằng ảnh ra đúng **2048×2048**.
  2. Bỏ bước nâng 2K khỏi quy trình duyệt ảnh: Duyệt → bộ `approved\` là bản cuối, không còn `approved\2k\`.
  3. Gỡ mã, đường dẫn API, nút n8n và lỗi chỉ phục vụ nâng 2K; sửa hợp đồng, spec Flow mục 12.2 và `FLW-8`.
- **Out of scope:**
  - Xoá dấu watermark (spec `WMK` riêng).
  - Nâng video, hay nâng ảnh bằng cách khác; đổi tỉ lệ ảnh (vẫn 1:1 theo `settings.image_aspect_ratio`).
  - Xoá file `approved\2k\` đã có của SKU cũ (giữ nguyên, không đụng).
  - Dọn lịch sử trong runbook (giữ như bằng chứng).

## 2. Business rules & configuration
- **Model:** chọn qua `settings.flow_model` (tên đúng như menu Flow); host_bridge viết tên đó vào dòng đầu lô prompt Agent (`flow/agent/prompt.ts`, `modelIdOf`: `Nano Banana 3` → `nano-banana-3`) và bấm menu `[role="menuitem"]` theo tên (`page-driver.ts:350-352`). Quy ước hiện tại ghi "Nano Banana 2.1" (`docs/specs/flow-automation-spec.md:80`, `docs/contracts/data_tables.md:169`). Tên trong menu Flow: **`Nano Banana 3`** (Bắp Đại Ca chốt 2026-12-11); lượt chạy thật `NOUP-1` xác nhận menu có đúng chữ này.
- **Kích thước mong đợi:** ảnh Nano Banana 3 là 2048×2048 vuông. Ảnh nhỏ hơn 2048 (ví dụ 1024 vì model bị đổi về 2.1) là **bất thường**, không im lặng: tin duyệt ghi một dòng cảnh báo cho ảnh đó, không chặn.
- **Ảnh dùng về sau:** mọi bước sau (đăng, quảng cáo, mẫu trả lời Pancake) đọc `approved\` (`/files/approve-round` ghi vào đó). Bằng chứng lúc soạn spec: `pancake_quick_reply` đọc `approved_names` của `approved\`; chỉ `image_generation.json` nhắc đến `2k`. Xác nhận lại bằng tìm kiếm ở plan trước khi gỡ.
- **Secrets / infrastructure mới:** không có.
- **Tham số chỉnh được:** `settings.flow_model` (đã có), không thêm tham số.
- **Hằng / enum:** gỡ `MAX_UPSCALE_FILES`, `TWO_K_DIR_NAME`, `FlowUpscaleErrorCode` cùng mã dùng chúng.

## 3. Database & interfaces
- **Schema changes:** `None`. Giá trị dòng `flow_model` trong bảng `settings` đổi (qua n8n, không qua mã); trạng thái `images_review` trong bảng task không đổi tên.
- **Việc cần đổi (đường đi gỡ, chốt thứ tự ở plan):**
  - Mã: `host_bridge/src/flow/upscale/` (`service.ts`, `errors.ts`, `identity.ts`), `flow/driver/upscale.ts`, các mục `selectors.ts` chỉ dành cho nâng 2K (`twoKLabel` và selector menu "Download media"), nối dây trong `flow/runtime.ts` (`upscaler`, `upscaleDriver`), route `POST /flow/upscale` trong `routes/flow.ts`, mô tả "đang nâng 2K" trong trạng thái `running`. `queue.ts:runExclusive` giữ lại **nếu** còn nơi khác dùng; nếu chỉ nâng 2K dùng thì gỡ (chốt ở plan sau khi tìm nơi dùng).
  - n8n: `image_generation.json` (chuỗi node `Prepare upscale from approved`, `Send upscale starting notice`, `Prepare upscale after approve`, `Upscale loop state`, `Call Flow upscale`, `Evaluate upscale response`, `If upscale busy`, `Wait upscale 20s`, `Upscale task change`); luồng sau Duyệt nối thẳng sang bước kế (`images` → `running`). `pull` workflow về repo và commit cùng task. Đẩy lại workflow và khởi động lại host_bridge theo runbook.
  - Tài liệu: `docs/contracts/host_bridge_api.md` (mục `POST /flow/upscale`, dòng `running`), `docs/contracts/data_tables.md:61` ("Bắp Đại Ca duyệt xong (nâng 2K) → running"), `docs/contracts/telegram.md` (tin nhắn nâng 2K nếu có), `docs/specs/flow-automation-spec.md` mục 12.2 (ghi "Thay thế bởi `NOUP`, 2026-12-11"; giữ chữ gốc để tham khảo), `docs/specs/2026-11-18-mini-mvp.md` `FLW-8` (đánh dấu thay thế, không xoá chữ), `n8n/scripts/test/workflows.test.mjs` (các kiểm tra node nâng 2K).
- **API / module signatures:** gỡ `POST /flow/upscale`. Không thêm mới.
- **External services:** Flow (giao diện, chỉ qua nút bấm). Một lượt chạy thật để kiểm model và kích thước; test dùng fake có sẵn của driver.

## 4. Acceptance criteria
- [x] `NOUP-1` **Model:** `settings.flow_model` được đặt đúng tên Nano Banana 3 như menu Flow thật, và một lượt chạy thật 1 Send (1 cảnh) chọn được model đó (không lỗi menu), dòng đầu lô prompt nêu `nano-banana-3`. Bắp Đại Ca thấy trên Flow ảnh được tạo bằng Nano Banana 3.
- [x] `NOUP-2` **Kích thước:** ảnh từ lượt chạy thật đó, ở thư mục `round_N` của SKU, đều **2048×2048** (host_bridge hoặc `file` đo và ghi vào báo cáo). Nếu không đúng thì spec này dừng, không gỡ mã (xem mục 5).
- [x] `NOUP-3` **Cảnh báo:** ảnh sinh ra có cạnh nhỏ hơn 2048 thì tin duyệt có một dòng tiếng Việt nêu ảnh nào và kích thước; ảnh 2048 không có dòng này. Có test cho hàm kiểm kích thước.
- [x] `NOUP-4` **Quy trình:** SKU thật chạy từ intake đến duyệt: sau khi Bắp Đại Ca bấm Duyệt, `images_review` chuyển thẳng sang bước tiếp, **không** gọi Flow lần nào nữa, **không** tạo `approved\2k\`, và không có tin "đang nâng 2K" trên Telegram.
- [x] `NOUP-5` **Gỡ sạch:** tìm kiếm trong `host_bridge/src`, `n8n/workflows`, `docs/contracts` không còn `flow/upscale`, `FlowUpscale`, `upscaleDriver`, `Call Flow upscale`; riêng `docs/specs` còn chữ cũ có chú thích "thay thế bởi `NOUP`". `python .hooks/kit.py check --full` xanh. **Ngoại lệ (Bắp Đại Ca chốt 2026-12-12):** `docs/contracts/host_bridge_api.md` giữ mục "`POST /flow/upscale` — đã gỡ" để ghi đường này trả `404` (cho `NOUP-6`); đây là chỗ duy nhất trong hợp đồng còn chữ đó.
- [x] `NOUP-6` **Đường dẫn gỡ:** gọi `POST /flow/upscale` trả `404` (route không còn), host_bridge khởi động bình thường, `GET /flow/status` không còn khái niệm "đang nâng 2K".
- [x] `NOUP-7` **Ảnh về sau:** sau khi gỡ, bước đăng bài, quảng cáo và mẫu trả lời dùng ảnh trong `approved\` và chạy đúng một SKU thử (hoặc dry-run) cho thấy mọi bước đọc được ảnh, không bước nào còn tìm `approved\2k\`.
- [x] `NOUP-8` **SKU cũ:** SKU có sẵn `approved\2k\` không bị xoá hay sửa; việc có chạy tiếp được hay không được ghi trong runbook (nêu rõ hiện đọc thư mục nào).
- [x] `NOUP-9` **Hợp đồng và spec:** các file ở mục 3 sửa trong cùng commit với mã; `FLW-8` ghi `SUPERSEDED (2026-12-11, NOUP)` trong spec chính cùng dòng change log.
- [x] `NOUP-10` *(Amend 2026-12-12)* **Chấm điểm theo lượt:** ảnh 2048 của một vòng (khoảng 5,5 MB/ảnh, bộ 6 ảnh khoảng 33 MB) không còn nằm gọn trong một lần gọi Gemini (trần `SCORING_MAX_IMAGE_BYTES` 18.000.000 byte, lỗi "Tổng dung lượng ảnh vượt giới hạn" ở lượt thử H0422 00:32). Bước chấm điểm (`image_round`) chia ảnh của vòng thành các lượt **tối đa 3 ảnh**, mỗi lượt vẫn kèm đủ ảnh tham chiếu và **phải dưới ngân sách byte**: nếu 3 ảnh cộng ảnh tham chiếu vượt ngân sách thì lượt đó nhận ít ảnh hơn (kể cả 1). Số thứ tự `image_no` giữ theo vị trí trong bộ (không đánh lại từ 1 mỗi lượt) và kết quả các lượt gộp lại thành một `scores.json` đủ `images_per_set` ảnh, sắp theo `image_no`, như cũ.
- [x] `NOUP-11` *(Amend 2026-12-12)* **Luật chia lượt có test và báo lỗi rõ:** luật chia (3 ảnh một lượt, giảm khi vượt ngân sách) là hàm thuần ở `host_bridge/src/logic/`, có test bảng (6 ảnh 5,5 MB → 2 lượt × 3; ảnh tham chiếu lớn → lượt nhỏ hơn; ảnh 1024 vẫn đúng 2 lượt × 3, không gộp thành một lượt). Một ảnh đơn lẻ cộng ảnh tham chiếu vẫn vượt ngân sách thì báo lỗi tiếng Việt nêu ảnh nào và gợi ý (giảm ảnh tham chiếu), không im lặng bỏ ảnh. Ảnh dùng để kiểm chứng: `/retry H0422 images 02` (bộ ảnh 02 vòng 1 sinh lúc 00:31) chấm được đủ 6 ảnh và tới tin duyệt.
- [x] `NOUP-12` *(Amend 2026-12-12)* **Các bước khác dùng ảnh 2048:** trước đây bài, quảng cáo và mẫu trả lời dùng ảnh 1024 (khoảng 1,4 MB) trong `approved\`; nay là PNG 2048 khoảng 5,5 MB. Mỗi bước nhận ảnh được kiểm giới hạn dung lượng và kết quả ghi vào runbook (bước nào, giới hạn nào, bằng chứng, hoặc "chưa kiểm"): album duyệt trên Telegram (`/telegram/send-media-group`), tải ảnh lên Meta (bài và quảng cáo), mẫu trả lời nhanh Pancake. Bước nào thực sự vượt giới hạn thì mở tiêu chí riêng (không sửa lặng lẽ trong tiêu chí này).

## 5. Edge cases
- **Nano Banana 3 không ra đúng 2048 hoặc menu không có tên mong đợi:** dừng, không gỡ mã nâng 2K, báo Bắp Đại Ca và mở lại câu hỏi (có thể giữ bước nâng làm dự phòng).
- **Flow tự đổi model mặc định về 2.1 giữa chừng:** ảnh 1024 hiện ra, cảnh báo `NOUP-3` bắt được; việc xoá watermark vẫn hỗ trợ 1024 (spec `WMK`).
- **Lô đang chạy lúc đẩy workflow mới:** chỉ đẩy khi hàng đợi rỗng và không có SKU ở `images_review` (xem cổng thật trong runbook).
- **Có bước đọc `approved\2k\` mà tìm kiếm lúc soạn spec không thấy** (ví dụ qua đường dẫn ghép chuỗi): tìm lại ở plan bằng cả tên `2k` và `TWO_K`; nếu có thì bổ sung tiêu chí.
- Tin `images_review` đang mở của SKU cũ khi triển khai: để bước duyệt cũ chạy xong rồi mới đẩy workflow (như trên).

- **Ngân sách byte tính trên byte thô của file (như `SCORING_MAX_IMAGE_BYTES` hiện nay), chưa kiểm xem phần phình do base64 (khoảng 1,33 lần) có chạm giới hạn thật của Gemini không.** Nếu lượt chạy thật bị từ chối vì kích thước, hạ ngân sách (hằng có tên) chứ không đổi cách chia.
- Mỗi vòng giờ gọi Gemini chấm 2 lần (6 ảnh / 3) thay vì 1; thử lại (`try 2`) và `validate-ai scores` phải xử lý theo lượt hoặc gộp trước khi kiểm (chốt ở plan).

## 6. Câu hỏi còn mở (chốt khi plan)
- `queue.ts:runExclusive` còn nơi nào khác dùng.
- Đã chốt: không giữ đường nâng 2K làm dự phòng (Bắp Đại Ca, 2026-12-11).
- Chưa trả lời (2026-12-12): có đặt tạm `settings.flow_model` về "Nano Banana 2.1" cho tới khi `NOUP-10` xong không (ảnh 1024 chấm được như cũ, nhưng không có 2K). Hiện đang là "Nano Banana 3" và mọi lượt sinh ảnh mới sẽ lỗi ở bước chấm.

## 7. Change log
- 2026-12-11: duyệt, chốt: tên model `Nano Banana 3`; ảnh dưới 2048 chỉ cảnh báo không chặn; SKU cũ để nguyên `approved\2k\`; không giữ đường nâng dự phòng.
- 2026-12-12: amend `NOUP-10..12`: lượt thử `/images H0422` (00:28) sinh bộ 02 đủ 6 ảnh 2048×2048 nhưng bước chấm điểm báo "Tổng dung lượng ảnh vượt giới hạn 18000000 byte" (6 ảnh khoảng 33 MB), SKU bị chặn. Bắp Đại Ca chốt (2026-12-12): chia lượt chấm, mỗi lượt xem 3 ảnh, không thêm thư viện ảnh. Thiếu sót của spec gốc: chỉ đo kích thước và dấu của một ảnh (Task 1), không kiểm giới hạn dung lượng của các bước sau.
- 2026-12-11: created (Bắp Đại Ca: Nano Banana 3 mặc định cho agent Flow, xuất 2K sẵn; ảnh nền 2K lần đầu do Nano Banana 3, ảnh 1K do 2.1; bỏ bước nâng 2K sau duyệt; `FLW-8` và spec Flow mục 12.2 sẽ được amend khi duyệt spec).
