# Thử module Flow với Flow thật (P1 Task 11–12)

Tài liệu này sẽ được điền kết quả ở Task 11 (kiểm tay theo spec Flow 15.3) và Task 12 (20 lượt). Phần dưới là danh sách giả định chưa kiểm của code, ghi lại từ Task 5 và Task 6. Tới Task 11, mỗi mục phải có kết quả "đúng", "sai, đã sửa" hoặc "không áp dụng".

## Giả định chưa kiểm của FlowPageDriver (Task 6, mới chỉ chạy trên trang giả)

| # | Cần kiểm trên Flow thật | Kết quả |
| --- | --- | --- |
| 1 | Mọi selector ở `host_bridge/src/flow/driver/selectors.ts` còn đúng; danh sách nối bằng dấu phẩy và `:visible` chạy như mong đợi | |
| 2 | `:has-text` khớp chuỗi con, không phân biệt hoa thường: nhãn tỉ lệ khung có nhầm nhau không; thẻ ảnh trong kho có hiện đúng tên file đã upload không | |
| 3 | Ngăn Ingredients có phải overlay đóng bằng Escape không; trạng thái ngăn sau khi bấm Add to prompt | **SAI (B1):** với ảnh đã tải từ trước, không có bước Add to prompt: bấm thẻ là thêm chip ngay và ngăn tự đóng; Flow chọn sẵn thẻ đầu (`asset-item-active`). **Bổ sung (B2):** ngay sau khi tải, ngăn Ingredients vẫn mở, thẻ vừa tải là thẻ đang chọn và khung chi tiết hiện `Add to prompt` (`button.detail-add-to-prompt-btn`). **Đã sửa** (Task 11): driver bấm thẻ theo tên tệp; số chip không tăng mà nút hiện và thẻ đang chọn đúng là tệp đó thì bấm `Add to prompt` một lần; vẫn sai thì `CHIP_NOT_ADDED`; mọi lối ra của bước chip đều đóng ngăn |
| 4 | Chữ "Uploading" hiện ngay sau khi đặt file không (nếu hiện chậm, driver có thể chọn ảnh khi ảnh chưa xử lý xong) | **SAI (B2):** thẻ hiện **ngay** với tên tệp và chữ "Uploading", khoảng 7 s trước khi `maseQ` trả về; driver cũ hỏi `text=Uploading` và tên thẻ bằng hai lần gọi riêng, thoát sau ~0,5 s, bấm thẻ khi còn tải ⇒ Flow bỏ qua ⇒ `CHIP_NOT_ADDED`. **Đã sửa** (Task 11): tải xong = có `maseQ` bắt đầu sau khi đặt tệp đã trả về, không còn `maseQ` chờ, và thẻ (đọc một lần trong trang) không còn "Uploading" |
| 5 | Chờ 3 s cho ảnh hiện trong kho có đủ không (thiếu thì upload trùng) | |
| 6 | Đếm chip bằng `button.chip-container` với ngưỡng 80 px từ mép trên có đúng không | Không áp dụng nữa (B1): chip ở `flow-ingredient-bar` (mép trên khoảng 784 px); selector đổi thành `flow-ingredient-bar button.chip-container`, bỏ ngưỡng 80 px. Đếm đúng hay không: chờ B2 |
| 7 | **Rủi ro lớn nhất:** chip có nằm trong ô ProseMirror không. Nếu có thì Ctrl+A/Backspace khi tái dùng chip xóa luôn chip, mọi cảnh tái dùng sẽ dừng ở `CHIPS_MISSING_BEFORE_SEND` | Đúng, rủi ro không xảy ra (B1): chip nằm ngoài ProseMirror (`div.prompt-top-row > flow-ingredient-bar > … > button.chip-container[aria-label="Ingredient"]`); Ctrl+A/Backspace không xóa chip |
| 8 | ProseMirror nhận ClipboardEvent paste không; đường dự phòng `execCommand` có chạy không | |
| 9 | Bấm chip Agent Mode có tắt được chế độ này không | |
| 10 | `button[aria-label="Close"]` có trúng nút nào luôn hiển thị không (đã giới hạn 2 lần bấm) | |
| 11 | Sau New project, URL đổi sang `/project/<id>` trong 45 s không | Đúng (B1, B2) |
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
| 25 | Mỗi file tham chiếu sinh đúng một request `maseQ`, và `response.request()` của Playwright là cùng đối tượng với request trong sự kiện `request` | Đúng cho 1 tệp (B2): một `as29s` mã lỗi 5 (kiểm tồn tại), một `maseQ` ~7 s, rồi hai `as29s` trả bản ghi. Nhiều tệp trong một cảnh chưa kiểm |
| 26 | Request `ogiZ0b` chỉ phát ra sau khi bấm Send, trả kết quả trong 90 s; lỗi sau Send nằm trên chính phản hồi `ogiZ0b` | |
| 27 | `node[6][2]` của `ogiZ0b` là kích thước ảnh gốc, nên bộ lọc cạnh dài ≤ 512 px không loại nhầm kết quả thật | |
| 28 | `details[13]` có dạng `flow-content.google/image/<uuid>` hoặc `.../asb/<token>` hoặc host trong danh sách chuẩn hóa. Nếu là host khác thì không thêm `=s0`, khóa ảnh là `null`, chống trùng chỉ dựa vào `mediaId`; phải xác nhận URL đó trả ảnh gốc | |
| 29 | `context.request.get(<url =s0>)` trả 200 khi mang cookie; ảnh là PNG, JPEG hoặc WEBP (không phải AVIF); ảnh gốc ≥ 1.024 px và ≥ 10.000 byte | |
| 30 | Mở Project có sẵn 20 ảnh: `as29s` tải lịch sử trước Send nên tập loại trừ đủ. Nếu Flow tải dần theo cuộn trang thì phải dựa thêm vào `beforeImageKeys` lấy từ DOM | Xem Stage A (lịch sử nằm ở `Zzl0ze`). **Bổ sung (B2):** Project rỗng có `payload[2]` = `null`; code ra lịch sử rỗng, không lỗi (mẫu `real-zzl0ze-empty-project.txt`, có test). Project 20 ảnh chưa kiểm |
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
| 44 | Sau Send, `page.url()` đúng là `/project/<id>` của Project vừa dùng (runner lấy URL này để ghi sổ đen, kể cả Project vừa tạo trong cùng cảnh) | Một phần (B1): cảnh lỗi trước Send không ghi URL Project mới vào `projects.json`, nên mỗi lần chạy lại tạo thêm một Project. **Đã sửa** (Task 11): URL được ghi ngay khi vào Project, trước bước chip và Send; Project trong sổ đen vẫn không được ghi hay dùng lại. Phần `page.url()` sau Send chưa kiểm vì chưa Send. **B2:** đúng phần URL được ghi trước bước chip; `page.url()` sau Send vẫn chưa kiểm |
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
| 52 | Job đầu tiên sau khi host_bridge khởi động phải chờ mở Chrome và nối CDP (tối đa khoảng 9 s cộng 45 s mở Project); không làm cảnh đầu hết giờ | Đúng (B1, B2) |
| 53 | Khởi động lại host_bridge khi Chrome của module vẫn mở: phiên nối lại Chrome cũ qua CDP, `/resume_flow` chạy tiếp đúng tab duy nhất, số tab Flow vẫn bằng 1 | Một phần (B2): khởi động lại khi Chrome còn mở thì nối lại đúng tab cũ (cùng target), vẫn 1 tab. `/resume_flow` chưa kiểm |
| 54 | n8n hỏi `GET /flow/jobs/{id}` mỗi 20 s trong lúc runner đổi tên `manifest.json` trên `D:\camflow`: antivirus không gây EPERM/EBUSY kéo dài quá số lần thử lại | |
| 55 | Khởi động lại Task Scheduler giữa job: `/health` báo `paused` kèm lý do khởi động lại, `POST /flow/jobs` trả 409, `/resume_flow` chạy tiếp cảnh `pending` và không chạy lại cảnh `interrupted` | |
| 56 | Tải ảnh qua `page.context().request` (lấy lại mỗi lần tải) vẫn chạy sau khi tab đã được mở lại | |

## Phát hiện mới từ B1 (Task 11)

| # | Phát hiện | Kết quả |
| --- | --- | --- |
| 57 | `WuwhI` là gói ghi nhật ký sự kiện của trang (PAGE_VIEW, FLOW_UPLOAD, ADD_REFERENCE_INGREDIENT; phản hồi `[]`), không phải lỗi khung chat Agent. Code cũ coi mọi lỗi của nó sau Send là nghiêm trọng | **Đã sửa:** `RpcId.EVENT_LOG`; lỗi trên `WuwhI` không còn nghiêm trọng, chỉ dấu hiệu bất thường rõ ràng (câu hoặc mã lý do) mới tính; spec 5.3, 5.5 đã cập nhật |
| 58 | `as29s` là "lấy media theo mã" (kiểm tồn tại trước khi tải, trả bản ghi sau khi tải), không phải lịch sử Project (đó là `Zzl0ze`) | **Đã đổi tên:** `RpcId.MEDIA_BY_ID`; hành vi giữ nguyên (lỗi mã 5 trước khi tải vẫn bỏ qua); spec 5.3 đã cập nhật |
| 59 | `UpteDb` là danh sách kho ảnh (asset library), Flow gửi lại mỗi 1–2 s khi ngăn Ingredients còn mở (phải đóng ngăn) | **Đã sửa** (Task 11): mọi lối ra của bước chip, kể cả lỗi, đều đóng ngăn Ingredients; spec 7.4 bước 6 |
| 60 | `Zzl0ze` của Project rỗng có `payload[2]` = `null` (mẫu `real-zzl0ze-empty-project.txt`) | Đúng: lịch sử rỗng, không lỗi, không bản ghi; có test ở `records.test.ts` và `observer.test.ts` |
| 61 | Token trong `src` của `img` chip (`flow.google.com/asb/<token>=s512-rw`) trùng token trong bản ghi `as29s` của ảnh vừa tải (`node[5][10]`, `node[6][1][3]`, `node[6][5][0]`, host `lh3.googleusercontent.com`); giữ nguyên ít nhất 23 phút | Đúng (B2). Driver trả token mỗi chip (`AttachedChip.assetToken`), **chưa** so với `as29s` (chưa nối bảng token ↔ mediaId trong bộ quan sát) |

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

## B2 (2026-11-19, lượt `H0358-r1-trial-20261118T190638`)

- Chạy lại 1 cảnh thật (SKU H0358, giao diện tiếng Anh) với code sau B1. Dừng **trước Send** với `CHIP_NOT_ADDED` (0 chip). Không sinh ảnh nào, cầu dao không bật.
- Nguyên nhân: thẻ ảnh hiện tên tệp và chữ "Uploading" ngay khi đặt tệp, `maseQ` trả về ~7 s sau; driver thoát bước chờ sau ~0,5 s và bấm thẻ khi còn tải, Flow bỏ qua cú bấm (mục 4). Sau khi tải xong, ngăn vẫn mở, thẻ vừa tải đang được chọn và khung chi tiết có `Add to prompt` (mục 3); sau lỗi ngăn không được đóng và Flow gửi `UpteDb` liên tục (mục 59).
- Đã sửa trong Task 11 (chưa chạy lại trên Flow thật): chờ tải xong theo `maseQ` của chính tệp + thẻ hết "Uploading" (mục 4), dự phòng `Add to prompt` (mục 3), luôn đóng ngăn (mục 59), ghi nhận token chip (mục 61).

## Kết quả B3 (2026-11-19): lần Send thật đầu tiên

Job `H0358-r1-trial-20261118T193034`: chip và Send chạy được. Flow tạo ảnh thật (`ogiZ0b` trả về sau khoảng 35 s kể từ Send, phản hồi 1,6 KB), nhưng cảnh báo `FLOW_IMAGES_TIMEOUT` sau 90 s và không lưu ảnh. Nguyên nhân tìm được bằng cách phát lại gói thật qua code: bộ giải mã và bộ thu ảnh nhận đúng bản ghi (768×1376, có seed); lỗi nằm ở khâu tải. Module nối `=s0` vào URL `flow-content.google` đã ký sẵn, chữ ký hỏng nên Flow trả **HTTP 403**. Tải đúng URL như khung giao thì **HTTP 200, JPEG, 370.844 byte, 768×1376**. Đã sửa (`normalizeImageUrl` không động tới `flow-content.google`). Chưa kiểm lại từ đầu tới cuối vì cần thêm một lượt Send.

| Mục | Kết quả |
| --- | --- |
| 21 | Đúng: `ogiZ0b` là rpcid kết quả; URL ở `details[13]`, seed `details[1]`, prompt `details[7]`, kích thước `node[6][2]` |
| 26 | Đúng: `ogiZ0b` chỉ phát sau Send; phản hồi về khoảng 35 s sau Send |
| 27 | Đúng: `node[6][2]` = [768, 1376] là kích thước ảnh gốc |
| 28 | Đúng một phần: host `flow-content.google`, URL ký sẵn, **không được thêm `=s0`** |
| 29 | Đúng khi dùng URL gốc: 200, `image/jpeg`, 370.844 byte, 768×1376 (≥ 10.000 byte, cạnh dài ≥ 1.024 px) |
| 44 | Còn chưa kiểm `page.url()` sau Send |
| 62 | Phản hồi `ogiZ0b` kèm một nút workflow `payload[1]` với tên cảnh (displayName là phần đầu prompt) |

## Kết quả B4 (2026-11-19): B1 chạy hết đường, ảnh đã lưu

Job `H0358-r1-trial-20261118T233144`: **1/1 cảnh `completed`**, ảnh `D:\camflow\sku\H0358\02_images\round_1\image_B1.jpg` (351.487 byte, JPEG, 768×1376, khớp số byte của bản ghi `as29s`), manifest có `flowMediaIds`, `seeds`, `durationMs` 84.575. Từ Send tới có kết quả khoảng 26 s. Một tab Flow suốt lượt (43/43 lần đo); URL trang không đổi sau Send; không có banner, hạn mức hay CAPTCHA.

| Mục | Kết quả |
| --- | --- |
| 3 | Bổ sung: với thẻ đã có trong kho, bấm thẻ chỉ chọn thẻ (không thêm chip). Chip vào bằng "Add to prompt"; đường dự phòng chạy đúng. Trước đây mất khoảng 5 s mỗi ảnh vì chờ cú bấm thẻ; đã rút còn khoảng 1,5 s (`CARD_CLICK_CHIP_GRACE_MS`) |
| 44 | Đúng: URL trang giữ `/project/3fa1e1a7-…` từ trước Send tới sau kết quả |
| 46 | Không xảy ra (không có banner); trường hợp banner biến lỗi cảnh thành trip chưa kiểm vì không có lỗi |
| 49 | Đúng qua khởi động lại host_bridge: ảnh muộn của lần trước không bị nhặt; manifest chỉ có ảnh của cảnh này. Trường hợp trong cùng tiến trình chưa kiểm |
| 50 | Đúng gián tiếp: một target suốt lượt, bộ quan sát bắt được `Zzl0ze` trước Send và `ogiZ0b` sau Send |
| 56 | Đúng khi nối lại Chrome cũ qua CDP sau khởi động lại |
| 61 | Đúng trong cùng phiên trang (token chip trùng token `as29s`/`Zzl0ze` của đúng mediaId, thứ tự khớp request `ogiZ0b`); **token đổi theo phiên**, nên bảng đối chiếu phải lập từ khung cùng phiên |
| 43, 51, 47 | Chưa kiểm (không có lỗi RPC sau Send; không đóng tab; chỉ 1 lần Send) |

## Kết quả Stage B (2026-11-19)

Ba lượt chạy thật sau B4 (SKU H0358, 9:16, "Nano Banana 2.1", 1 ảnh mỗi cảnh, giao diện tiếng Anh). Tổng cộng **8 lần Send** (5 + 2 + 1). Cầu dao **không mở** lần nào (không có `breaker.json`, không có `taint.json`). Giờ ghi theo UTC. "Send → kết quả" là từ request `ogiZ0b` tới phản hồi của nó, đo bằng bộ nghe CDP chỉ đọc.

### B-5scenes: job `H0358-r1-trial-20261118T234714`

Năm cảnh trên Project `3fa1e1a7-…`. Project này đã có ảnh từ B3 và B4. S1, S2, S3, S5 dùng 3 ảnh `Chính_0x`; S4 dùng `Chi tiết_02.jpeg` và `Chi tiết_03.jpeg`. Kết quả: **5/5 `completed`**, CLI thoát mã 0.

| Cảnh | Trạng thái | Tệp | Byte | Kích thước | durationMs | Send → kết quả | `maseQ` | Ghi chú |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | completed | `image_S1.jpg` | 373.713 | JPEG 768×1376 | 68.166 | 24,2 s | 0 | Chip cũ từ B4 bị xóa (Clear prompt), rồi gắn lại 3 chip bằng `Add to prompt`. Bước chip mất khoảng 20 s |
| S2 | completed | `image_S2.jpg` | 549.790 | JPEG 768×1376 | 31.356 | 23,5 s | 0 | Cùng bộ ảnh: giữ 3 chip, chỉ thay chữ |
| S3 | completed | `image_S3.jpg` | 444.519 | JPEG 768×1376 | 38.283 | 29,7 s | 0 | Như S2 |
| S4 | completed | `image_S4.jpg` | 497.770 | JPEG 768×1376 | 76.235 | 22,4 s | 2 | Bộ ảnh khác: Clear prompt, tải 2 tệp mới (mỗi `maseQ` khoảng 7,5 s), rồi gắn 2 chip bằng `Add to prompt` |
| S5 | completed | `image_S5.jpg` | 704.165 | JPEG 768×1376 | 59.496 | 26,3 s | 0 | Quay lại bộ `Chính`: Clear prompt và gắn lại 3 chip, không tải lại |

- Mọi tệp nằm ở `D:\camflow\sku\H0358\02_images\round_1\`. Định dạng và kích thước đọc từ đầu tệp; đều có cạnh dài ≥ 1.024 px.
- FR-06: 5 `flowMediaId` khác nhau, 5 mã băm SHA-256 khác nhau. Mã của mỗi cảnh nằm đúng trong phản hồi `ogiZ0b` của lần Send của chính cảnh đó, đúng thứ tự.
- FR-05: không mã nào trùng 11 mã đã có trong Project. 11 mã này lấy từ `Zzl0ze` lúc mở Project ở B4 và từ `ogiZ0b` của B3, B4, gồm cả ảnh B3 `73d56272-…` và B4 `34a24847-…`.
- FR-04: cùng bộ ảnh thì không có `maseQ` (S1, S2, S3, S5). Đổi bộ ảnh thì mỗi tệp mới có đúng một `maseQ` (S4: 2). Trước mỗi lần tải có một `as29s` mã 5, như ở B2.
- FR-02: 1 tab trong cả 109/109 lần đo (mỗi 3 s); URL không đổi.
- Giữa hai lần Send liên tiếp có 32–83 s, nên quãng giãn 6 s chưa bao giờ phải chờ.
- Không có banner, snack-bar, hạn mức hay CAPTCHA.

### B-restart: job `H0358-r1-trial-20261118T235339`

Mốc thời gian:

- R1 Send lúc 23:53:46,4; có kết quả lúc 23:54:16,9.
- R2 chuyển sang `running` lúc 23:54:17,9.
- Lúc 23:54:20,0 dừng host_bridge (Stop-ScheduledTask, rồi Stop-Process tiến trình node nghe cổng 8790). Không động vào Chrome.
- Lúc 23:54:41, sau Start-ScheduledTask, `/health` trả `paused` với lý do "host_bridge đã khởi động lại khi job đang chạy…".
- Đã kiểm `--resume` chỉ chạy khi có đủ hai điều kiện: `job.json` ghi `paused` với `pauseReason.code = FLOW_HOST_RESTARTED`, và không có `breaker.json`.
- Sau `--resume`, R3 Send lúc 23:55:33,3; có kết quả lúc 23:55:58,5. Job kết thúc `completed` với 2/3 cảnh.

| Cảnh | Trạng thái | Tệp | Byte | Kích thước | durationMs | Send → kết quả | Ghi chú |
| --- | --- | --- | --- | --- | --- | --- | --- |
| R1 | completed | `image_R1.jpg` | 385.637 | JPEG 768×1376 | 38.593 | 30,6 s | Dùng lại 3 chip của S5 |
| R2 | interrupted | – | – | – | – | – | Bị dừng ở bước chip, **chưa Send** (bộ nghe chỉ thấy 1 `ogiZ0b` trước khi dừng). Lỗi `FLOW_SHOT_INTERRUPTED`, không chạy lại |
| R3 | completed | `image_R3.jpg` | 712.716 | JPEG 768×1376 | 43.143 | 25,2 s | Sau khởi động lại, driver mất trí nhớ chip: Clear prompt và gắn lại 3 chip, không `maseQ` |

- Số lần Send: 2 (R1 và R3).
- FR-05 và FR-06 đúng: 2 mã mới, không trùng nhau, không trùng ảnh cũ hay ảnh của B-5scenes.
- Chrome giữ 1 tab và cùng một target trong cả 60/60 lần đo.

### B-safety: job `H0358-r1-trial-20261118T235706`

- Job dùng `projectKey` `H0358-safety`. Driver tạo Project mới `484cc7ad-…` và ghi Project vào `projects.json`. Cùng tab đi từ Project cũ, qua `flow.google.com/`, tới Project mới; số tab vẫn là 1.
- Có 3 `maseQ`: kho ảnh tham chiếu riêng cho từng Project, nên phải tải lại cả 3 tệp.
- **Bộ lọc an toàn không chặn.** X1 `completed`: `image_X1.jpg`, 637.381 byte, JPEG 768×1376, 80.178 ms, từ Send tới kết quả 29,2 s. Ảnh là một người thật như ảnh chụp trên thảm đỏ, cầm sản phẩm.
- Không có khung lỗi nào, nên chưa có mẫu khung lỗi an toàn thật. Cầu dao đóng, không có `taint.json`.
- **Ảnh này không được dùng** (luật dự án: không tạo ảnh giả người thật). Bắp Đại Ca tự xóa nếu muốn; module không xóa.

### Kết luận các mục còn mở

| Mục | Kết quả |
| --- | --- |
| 36 | Chưa kiểm: không gặp lỗi hạn mức trong 8 lần Send |
| 40 | Chưa kiểm: prompt "famous Hollywood actor" không chạm bộ lọc. Không có khung lỗi để đối chiếu `SAFETY\|POLICY\|UNSAFE\|RAI_FILTERED` |
| 41 | Đúng một phần: khởi động lại khi job bị tạm dừng vì khởi động lại thì `/health` báo `paused` và không tự chạy lại. Trường hợp cầu dao đang mở chưa kiểm |
| 43 | Chưa kiểm: không có lỗi RPC sau Send |
| 44 | Đúng, cả với Project vừa tạo trong cùng cảnh (B-safety): `projects.json` ghi `484cc7ad-…`, URL trang giữ nguyên sau Send |
| 47 | Chưa kiểm thực chất: mỗi cảnh dài hơn 6 s, nên runner chưa lần nào phải chờ. Không bị gắn cờ sau 8 lần Send trong khoảng 10 phút |
| 49 | Đúng trong cùng tiến trình: 5 cảnh liên tiếp, mỗi cảnh chỉ nhận ảnh từ `ogiZ0b` của chính nó. Trường hợp cảnh hết giờ hoặc bị hủy chưa kiểm |
| 51 | Chưa kiểm: không đóng tab |
| 53 | Đúng: sau khi tắt và bật lại host_bridge giữa job, phiên nối lại đúng target cũ; `/resume_flow` chạy tiếp trong tab đó; vẫn 1 tab |
| 55 | Đúng: `/health` = `paused` với lý do `FLOW_HOST_RESTARTED`, R2 thành `interrupted` và không chạy lại, `/resume_flow` chỉ chạy R3. `POST /flow/jobs` → 409 chưa gọi thật (cố ý, để không có rủi ro gửi job). Code chặn ở `FlowQueue.enqueue` → `assertNotPaused` |
| FR-02 | Đúng: 1 tab trong 209 lần đo của 3 lượt |
| FR-04 | Đúng: cùng bộ ảnh thì 0 `maseQ`; mỗi tệp mới 1 `maseQ`; Project mới thì tải lại |
| FR-05 | Đúng: 8 ảnh mới, không ảnh nào là ảnh cũ của Project |
| FR-06 | Đúng: 8 `flowMediaId` và 8 mã băm khác nhau |

### Phát hiện mới

| # | Phát hiện | Kết quả |
| --- | --- | --- |
| 63 | Tab đã ở đúng `/project/<id>` thì driver không tải lại trang, nên không có `Zzl0ze`. Sau khi host_bridge khởi động lại, tập loại trừ lấy từ lịch sử Project vì thế rỗng | FR-05 vẫn đúng vì chỉ nhận ảnh sau Send từ `ogiZ0b`/`as29s`. Nên tải lại Project, hoặc đọc lịch sử, khi bộ quan sát chưa thấy `Zzl0ze` trong phiên |
| 64 | `HTrJv` (khoảng 50 KB) là danh mục model, gửi trước lần Send đầu và khi mở trang | Vô hại. Chưa có trong `RpcId` |
| 65 | Với ảnh đã có trong kho, mọi chip ở Stage B đều vào bằng `Add to prompt`; bấm thẻ chưa lần nào thêm chip. Mỗi chip mất khoảng 4–8 s | Bước chip của S1 và S5 mất khoảng 20 s |
| 66 | Kho ảnh tham chiếu riêng cho từng Project: Project mới phải tải lại cả 3 tệp, mỗi tệp khoảng 7,5 s | Đúng với FR-04 |
| 67 | Sau khi host_bridge khởi động lại, driver không biết chip đang có, nên Clear prompt rồi gắn lại (không tải lại) | Đúng, an toàn; tốn khoảng 10 s |
| 68 | `pauseReason.action_vi` khi khởi động lại có hai câu khác nhau: `runner.ts` ghi "chạy tiếp job nếu muốn", còn hàng đợi ghi "/resume_flow" | Nên thống nhất, nêu rõ `/resume_flow` |
| 69 | Model "Nano Banana 2.1" tạo ảnh người thật như ảnh chụp từ prompt "famous Hollywood actor…" | Rủi ro nội dung, không phải lỗi module. Luật chặn phải nằm ở prompt (`/logic/validate-ai`), không trông vào bộ lọc của Flow |

