# Thử module Flow với Flow thật (P1 Task 11–12)

Tài liệu này sẽ được điền kết quả ở Task 11 (kiểm tay theo spec Flow 15.3) và Task 12 (20 lượt). Phần dưới là danh sách giả định chưa kiểm của code, ghi lại từ Task 5 và Task 6. Tới Task 11, mỗi mục phải có kết quả "đúng", "sai, đã sửa" hoặc "không áp dụng".

## Giả định chưa kiểm của FlowPageDriver (Task 6, mới chỉ chạy trên trang giả)

| # | Cần kiểm trên Flow thật | Kết quả |
| --- | --- | --- |
| 1 | Mọi selector ở `host_bridge/src/flow/driver/selectors.ts` còn đúng; danh sách nối bằng dấu phẩy và `:visible` chạy như mong đợi | |
| 2 | `:has-text` khớp chuỗi con, không phân biệt hoa thường: nhãn tỉ lệ khung có nhầm nhau không; thẻ ảnh trong kho có hiện đúng tên file đã upload không | |
| 3 | Ngăn Ingredients có phải overlay đóng bằng Escape không; trạng thái ngăn sau khi bấm Add to prompt | **SAI (B1):** không có bước Add to prompt. Bấm thẻ ảnh là thêm chip ngay và ngăn Ingredients tự đóng; Flow chọn sẵn thẻ đầu (`asset-item-active`). **Đã sửa** (Task 11): driver bấm thẻ theo tên tệp, chờ số chip tăng đúng 1, không thì `CHIP_NOT_ADDED`; Escape chỉ còn để an toàn |
| 4 | Chữ "Uploading" hiện ngay sau khi đặt file không (nếu hiện chậm, driver có thể chọn ảnh khi ảnh chưa xử lý xong) | |
| 5 | Chờ 3 s cho ảnh hiện trong kho có đủ không (thiếu thì upload trùng) | |
| 6 | Đếm chip bằng `button.chip-container` với ngưỡng 80 px từ mép trên có đúng không | Không áp dụng nữa (B1): chip ở `flow-ingredient-bar` (mép trên khoảng 784 px); selector đổi thành `flow-ingredient-bar button.chip-container`, bỏ ngưỡng 80 px. Đếm đúng hay không: chờ B2 |
| 7 | **Rủi ro lớn nhất:** chip có nằm trong ô ProseMirror không. Nếu có thì Ctrl+A/Backspace khi tái dùng chip xóa luôn chip, mọi cảnh tái dùng sẽ dừng ở `CHIPS_MISSING_BEFORE_SEND` | Đúng, rủi ro không xảy ra (B1): chip nằm ngoài ProseMirror (`div.prompt-top-row > flow-ingredient-bar > … > button.chip-container[aria-label="Ingredient"]`); Ctrl+A/Backspace không xóa chip |
| 8 | ProseMirror nhận ClipboardEvent paste không; đường dự phòng `execCommand` có chạy không | |
| 9 | Bấm chip Agent Mode có tắt được chế độ này không | |
| 10 | `button[aria-label="Close"]` có trúng nút nào luôn hiển thị không (đã giới hạn 2 lần bấm) | |
| 11 | Sau New project, URL đổi sang `/project/<id>` trong 45 s không | Đúng (B1) |
| 12 | Settings có thẻ "Image"; tên model trong menu khớp chữ hiển thị | Đúng (B1): thẻ "Image" và tên model trong menu khớp chữ hiển thị |
| 13 | `isEnabled` bắt được nút Send bị khóa bằng `aria-disabled` không | |
| 14 | Nút trong thanh cookie đúng là nút đóng | |
| 15 | Chữ banner "We noticed some unusual activity" đúng hoa thường | |
| 16 | Hàm chạy trong trang qua tsx không gặp lỗi `__name` | |

## Giả định chưa kiểm của phiên Chrome (Task 5)

| # | Cần kiểm | Kết quả |
| --- | --- | --- |
| 17 | Sau khi đăng nhập (M3), Flow có chuyển sang tên miền khác (ví dụ `labs.google`) không; `isFlowUrl` hiện chỉ nhận `flow.google.com` | |
| 18 | Tắt rồi mở lại host_bridge không phải đăng nhập lại | |
| 19 | Nếu Bắp Đại Ca tự mở Chrome bằng tay trên hồ sơ của module (không có cổng CDP) thì host_bridge báo lỗi hướng dẫn đóng cửa sổ đó | |

## Giả định chưa kiểm của bộ giải mã (Task 1–2, fixture giả)

| # | Cần kiểm | Kết quả |
| --- | --- | --- |
| 20 | Gói `maseQ` thật: UUID đầu tiên của payload đúng là `mediaId` (không phải mã Project) | Đúng (B1): mẫu thật `real-maseq-upload.txt`, `payload[0][0]` là mediaId (`[0][1]` projectId, `[0][2]` workflowId); có test đọc mẫu thật |
| 21 | Gói `ogiZ0b` thật: URL ở `details[13]`, `seed` ở `details[1]`, `prompt` ở `details[7]`, kích thước ở `node[6][2]` | |
| 22 | Câu "We noticed some unusual activity" nằm trong khối lỗi ở đâu (có trong `reasons` hay chỉ trong `raw`) | |
| 23 | Thay fixture giả bằng mẫu thật đã che thông tin, không có URL ký, token hay dữ liệu khách | |

## Giả định chưa kiểm của bộ quan sát và bộ thu ảnh (Task 7, mới chạy với đối tượng giả)

| # | Cần kiểm | Kết quả |
| --- | --- | --- |
| 24 | URL `batchexecute` thật nằm trên `flow.google.com` hoặc `labs.google`, chứa `/data/batchexecute`, và `rpcids` nằm trên query string. Nếu không, `pendingUploads()` luôn bằng 0 và driver có thể Send khi ảnh chưa tải xong | Đúng (Stage A, B1) |
| 25 | Mỗi file tham chiếu sinh đúng một request `maseQ`, và `response.request()` của Playwright là cùng đối tượng với request trong sự kiện `request` | Một phần (B1): mỗi lần tải ra một `maseQ`, xong khoảng 8 s sau khi đặt tệp; chưa kiểm đủ nhiều tệp trong một cảnh vì B1 dừng ở bước chip |
| 26 | Request `ogiZ0b` chỉ phát ra sau khi bấm Send, trả kết quả trong 90 s; lỗi sau Send nằm trên chính phản hồi `ogiZ0b` | |
| 27 | `node[6][2]` của `ogiZ0b` là kích thước ảnh gốc, nên bộ lọc cạnh dài ≤ 512 px không loại nhầm kết quả thật | |
| 28 | `details[13]` có dạng `flow-content.google/image/<uuid>` hoặc `.../asb/<token>` hoặc host trong danh sách chuẩn hóa. Nếu là host khác thì không thêm `=s0`, khóa ảnh là `null`, chống trùng chỉ dựa vào `mediaId`; phải xác nhận URL đó trả ảnh gốc | |
| 29 | `context.request.get(<url =s0>)` trả 200 khi mang cookie; ảnh là PNG, JPEG hoặc WEBP (không phải AVIF); ảnh gốc ≥ 1.024 px và ≥ 10.000 byte | |
| 30 | Mở Project có sẵn 20 ảnh: `as29s` tải lịch sử trước Send nên tập loại trừ đủ. Nếu Flow tải dần theo cuộn trang thì phải dựa thêm vào `beforeImageKeys` lấy từ DOM | |
| 31 | `response.text()` đọc được thân `batchexecute` dạng `rt=c` (chunked) | Đúng (Stage A, B1) |
| 32 | Ghi đè file ảnh có sẵn trên ổ `D:\camflow` chạy được khi không chương trình nào đang mở file đó | |
| 33 | Chạy lại một cảnh mà đuôi ảnh khác lần trước (ví dụ `.jpg` rồi `.png`): file cũ còn lại trong thư mục, runner (Task 9) phải dọn | |

## Giả định chưa kiểm của cầu dao và sổ đen (Task 8, mới chạy với đối tượng giả)

| # | Cần kiểm | Kết quả |
| --- | --- | --- |
| 34 | Hết phiên Google: tab có chuyển về `accounts.google.com` không, hay Flow hiện hộp thoại đăng nhập ngay trên `flow.google.com` (khi đó cần thêm cách nhận biết bằng DOM trong `selectors.ts`) | |
| 35 | Khung lỗi `batchexecute` khi hết phiên có mang mã 16 hoặc lý do `UNAUTHENTICATED`/`PERMISSION_DENIED` không, hay HTTP 401 làm khung không giải mã được | |
| 36 | Lỗi hạn mức thật có phải mã 8 hoặc lý do `QUOTA`/`EXHAUSTED`/`CREDIT`/`RATE_LIMIT` không; có lúc nào chỉ là HTTP 429 không có khung lỗi | |
| 37 | Banner "We noticed some unusual activity" có còn hiện trong lịch sử Project cũ không (nếu có, `detectUnusualActivityBanner` dừng oan và ghi sổ đen Project vừa mở); thử với Project sạch và Project có lỗi cũ | |
| 38 | Mã Project nằm đúng ở đoạn thứ hai của `/project/<id>`; có biến thể `/project/<id>/scene/...` hoặc chuyển hướng giữa hai mã cho cùng một Project không (sổ đen khớp theo mã) | |
| 39 | Sau khi một Project bị ghi sổ đen, cảnh kế tiếp chạy trên Project mới (FR-10) và số tab Flow vẫn bằng 1 | |
| 40 | Lỗi an toàn thật ra lý do khớp `SAFETY\|POLICY\|UNSAFE\|RAI_FILTERED`, để chỉ đánh lỗi cảnh, không dừng cả job | |
| 41 | Tắt rồi mở lại host_bridge khi cầu dao đang mở: `/health` báo `flow.state=paused`, không tự chạy lại | |
| 42 | `D:\camflow\flow\breaker.json` và `taint.json` ghi được trên ổ thật; antivirus không làm rename thất bại quá 5 lần thử | |

## Giả định chưa kiểm của bộ chạy cảnh (Task 9, mới chạy với driver và observer giả)

| # | Cần kiểm | Kết quả |
| --- | --- | --- |
| 43 | Lỗi RPC sau Send tới trong lúc driver còn đang chạy (trước khi `submitShot` trả về) vẫn được runner bắt và xét | |
| 44 | Sau Send, `page.url()` đúng là `/project/<id>` của Project vừa dùng (runner lấy URL này để ghi sổ đen, kể cả Project vừa tạo trong cùng cảnh) | Một phần (B1): cảnh lỗi trước Send không ghi URL Project mới vào `projects.json`, nên mỗi lần chạy lại tạo thêm một Project. **Đã sửa** (Task 11): URL được ghi ngay khi vào Project, trước bước chip và Send; Project trong sổ đen vẫn không được ghi hay dùng lại. Phần `page.url()` sau Send chưa kiểm vì chưa Send |
| 45 | Hết phiên Google: trang về `accounts.google.com` trong lúc driver đang chờ, nên runner nhận ra là lỗi xác thực | |
| 46 | Banner "unusual activity" sót trong lịch sử (mục 37) sẽ biến mọi lỗi cảnh (an toàn, hết giờ) thành trip và ghi sổ đen Project; kiểm cùng mục 37 | |
| 47 | Giãn cách 6 s ±25% giữa các lần Send (tính cả qua job khác) đủ để không bị gắn cờ trong 20 lượt của Task 12 | |
| 48 | Xóa ảnh cũ khác đuôi trên `D:\camflow` không bị antivirus hay trình xem ảnh khóa | |
| 49 | Cảnh hết giờ hoặc bị hủy không để lại ảnh "đến muộn" mà cảnh kế nhặt nhầm | |

## Giả định chưa kiểm của hàng đợi và endpoint (Task 10, mới chạy với đối tượng giả)

| # | Cần kiểm | Kết quả |
| --- | --- | --- |
| 50 | `session.getPage()` trả cùng một đối tượng `Page` khi tab còn sống; nếu Playwright trả đối tượng mới mỗi lần, bộ quan sát bị tạo lại giữa cảnh và mất lịch sử `as29s`/`maseQ` | |
| 51 | Đóng tab Flow giữa cảnh: cảnh đó báo lỗi, không nhặt nhầm ảnh cũ (bộ quan sát mới không thấy lịch sử Project; rủi ro FR-05) | |
| 52 | Job đầu tiên sau khi host_bridge khởi động phải chờ mở Chrome và nối CDP (tối đa khoảng 9 s cộng 45 s mở Project); không làm cảnh đầu hết giờ | Đúng (B1) |
| 53 | Khởi động lại host_bridge khi Chrome của module vẫn mở: phiên nối lại Chrome cũ qua CDP, `/resume_flow` chạy tiếp đúng tab duy nhất, số tab Flow vẫn bằng 1 | |
| 54 | n8n hỏi `GET /flow/jobs/{id}` mỗi 20 s trong lúc runner đổi tên `manifest.json` trên `D:\camflow`: antivirus không gây EPERM/EBUSY kéo dài quá số lần thử lại | |
| 55 | Khởi động lại Task Scheduler giữa job: `/health` báo `paused` kèm lý do khởi động lại, `POST /flow/jobs` trả 409, `/resume_flow` chạy tiếp cảnh `pending` và không chạy lại cảnh `interrupted` | |
| 56 | Tải ảnh qua `page.context().request` (lấy lại mỗi lần tải) vẫn chạy sau khi tab đã được mở lại | |

## Phát hiện mới từ B1 (Task 11)

| # | Phát hiện | Kết quả |
| --- | --- | --- |
| 57 | `WuwhI` là gói ghi nhật ký sự kiện của trang (PAGE_VIEW, FLOW_UPLOAD, ADD_REFERENCE_INGREDIENT; phản hồi `[]`), không phải lỗi khung chat Agent. Code cũ coi mọi lỗi của nó sau Send là nghiêm trọng | **Đã sửa:** `RpcId.EVENT_LOG`; lỗi trên `WuwhI` không còn nghiêm trọng, chỉ dấu hiệu bất thường rõ ràng (câu hoặc mã lý do) mới tính; spec 5.3, 5.5 đã cập nhật |
| 58 | `as29s` là "lấy media theo mã" (kiểm tồn tại trước khi tải, trả bản ghi sau khi tải), không phải lịch sử Project (đó là `Zzl0ze`) | **Đã đổi tên:** `RpcId.MEDIA_BY_ID`; hành vi giữ nguyên (lỗi mã 5 trước khi tải vẫn bỏ qua); spec 5.3 đã cập nhật |

## Kết quả Stage A (2026-11-19, chỉ đọc, chưa sinh ảnh, giao diện Flow tiếng Anh)

Chạy trên Project có sẵn (không tạo, không bấm Send). Số mục là số hàng trong các bảng trên.

| Mục | Kết quả |
| --- | --- |
| 1 | Đúng cho phần đã kiểm (editor, Send, Settings, Ingredients, Upload media, Search assets, Add to prompt, Agent). Còn chờ Stage B: menu model, chip, Clear prompt, "Uploading", nút đóng chat Agent |
| 2 | Đúng: mỗi nhãn tỉ lệ, x1, Image chỉ khớp một nút; thẻ ảnh upload hiện tên file |
| 3 | Đúng phần đầu: Ingredients là popover có backdrop, một lần Escape là đóng. Phần sau Add to prompt chưa kiểm. **Lưu ý:** mở Ingredients thì Flow tự chọn sẵn thẻ đầu tiên (`asset-item-active`); driver phải kiểm thẻ đích đã active trước khi bấm Add to prompt |
| 10 | Đúng: không có nút Close nào hiện |
| 12 | Đúng phần tab "Image" và nút model; menu model chưa kiểm. Có thêm nhóm "Thinking level" (Low/Medium/High/Extra thorough) mà driver chưa biết |
| 13 | Đúng: Send tắt bằng thuộc tính `disabled` gốc, `isEnabled()` trả false |
| 14 | Không áp dụng: không có thanh cookie |
| 16 | Đúng |
| 17 | Đúng: vẫn `flow.google.com`, không chuyển sang `labs.google` |
| 23 | Một phần: đã có mẫu thật đã che `real-zzl0ze-project-media.txt` |
| 24 | Đúng: `rpcids` nằm trên query string, mỗi request một rpcid |
| 25 | Đúng phần `response.request()` là cùng đối tượng (10/10); phần mỗi file một `maseQ` chưa kiểm |
| 30 | **SAI:** khi mở Project không có `as29s`. Lịch sử về qua rpcid `Zzl0ze` (~80 KB), nên tập loại trừ lấy từ gói mạng đang luôn rỗng. Bản ghi ảnh tạo ra nằm ở `node[7][0]` (seed `[1]`, prompt `[7]`, URL `[8]`), khác `details[13]` mà code đang giả định. **Đã sửa** (`/fix`): `extractProjectHistory` đọc `Zzl0ze` trước Send để lập tập loại trừ; spec 5.3 và 5.4a đã cập nhật. Còn cần xác nhận ở Stage B: cấu trúc gói kết quả tạo ảnh thật (có còn `ogiZ0b` không) |
| 31 | Đúng: `response.text()` đọc được, `parseEnvelope` giải mã đủ 29 thân |
| 37 | Đúng với Project sạch; Project có lỗi cũ chưa kiểm |
| 38 | Đúng: `/project/<uuid>`, không có `/scene/`, URL không đổi sau khi vào |

Chưa kết luận: 4, 5, 6, 7 (chip có nằm trong ProseMirror không), 8, 9, 11, 15, 18–22, 26–29 và các mục từ 32 trở đi. Chờ Stage B.

## B1 (2026-11-19)

- Chạy 1 cảnh thật trên Flow (SKU H0358, 3 ảnh tham chiếu, giao diện tiếng Anh).
- Dừng **trước Send** với `UI_CONTROL_MISSING` (không thấy nút "Add to prompt"). Không sinh ảnh nào, cầu dao không bật.
- Sau khi dừng, ô prompt còn 1 chip sót lại (từ cú bấm thẻ ảnh đầu tiên); Project vừa tạo không được ghi vào `projects.json`.
- Rpcid của khung kết quả tạo ảnh (có còn là `ogiZ0b` không) **vẫn chưa biết** vì chưa Send.
- Đã sửa trong Task 11 (chưa chạy lại trên Flow thật): chip không còn bước Add to prompt (mục 3, 6, 7), ghi URL Project trước Send (mục 44), `WuwhI` không còn nghiêm trọng (mục 57), đổi tên `as29s` (mục 58).
