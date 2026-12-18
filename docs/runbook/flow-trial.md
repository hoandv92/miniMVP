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
| 22 | Câu "We noticed some unusual activity" nằm trong khối lỗi ở đâu (có trong `reasons` hay chỉ trong `raw`) | Task 12: khung lỗi `ogiZ0b` **không** chứa câu này; chỉ có mã 7 và `google.rpc.ErrorInfo` với lý do `PUBLIC_ERROR_UNUSUAL_ACTIVITY`. Chữ "unusual activity" chỉ hiện trên trang, sau khi có lỗi. Runner nhận ra lỗi qua lý do này và mở cầu dao đúng |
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
| 47 | Giãn cách 6 s ±25% giữa các lần Send (tính cả qua job khác) đủ để không bị gắn cờ trong 20 lượt của Task 12 | **Không đủ** (Task 12): bị gắn cờ ở lần Send thứ 6. Quãng cách thực tế giữa các lần Send là 29,8–165 s, nên runner chưa lần nào phải chờ 6 s |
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

## Cổng 20 lượt (Task 12, 2026-11-19)

### Cách làm

- Hai sản phẩm, mỗi sản phẩm 3 ảnh tham chiếu `Chính_01–03.jpg`:
  - `H0358`: `round` 2, `projectKey` `H0358` (Project `3fa1e1a7-…` đã có).
  - `H0359`: `round` 1, `projectKey` `H0359` (Project mới).
- Mọi lượt: 9:16, "Nano Banana 2.1", `imagesPerShot` 1, `sendIntervalMs` 6000. Prompt một dòng tiếng Anh, trung tính, không có người, chữ hay con số.
- Kế hoạch: 4 job, mỗi job 5 cảnh, chạy lần lượt. Job 1 `H0358` G01–G05, job 2 `H0359` G06–G10, job 3 `H0358` G11–G15, job 4 `H0359` G16–G20. Nghỉ khoảng 60 s giữa hai job.
- Trước job 1, host_bridge được khởi động lại (PID mới 38364, 00:14:49 UTC); `--health` = `idle`.
- Chạy bằng `flow-trial.ts`, có `--dry-run` trước. Không chạy lại cảnh lỗi, không `--resume`, không hủy job.
- Mỗi job có một bộ nghe CDP chỉ đọc, ghi rpcid, trạng thái và cỡ gói, đếm tab mỗi 3 s.
  - Bộ nghe có gắn một bộ ghi cú bấm thụ động vào trang để biết chip vào bằng "Add to prompt" hay bằng bấm thẻ. Bộ ghi này không chặn và không đổi sự kiện.
- Kết quả đọc từ tệp: manifest, đầu tệp ảnh và số byte. Giờ ghi theo UTC.

### Diễn biến

- **Job 1** `H0358-r2-trial-20261119T001640` chạy 00:16:40–00:19:55: **5/5 `completed`**.
  - G01 chuyển tab từ Project `484cc7ad-…` sang `3fa1e1a7-…`. Ảnh tham chiếu đã có trong kho, nên không có `maseQ`. Mỗi chip vào bằng bấm thẻ rồi bấm "Add to prompt".
  - G02–G05 giữ nguyên 3 chip.
  - Từ Send tới kết quả: 23,3 / 38,5 / 25,9 / 23,9 / 33,9 s.
- Nghỉ 76 s, tính từ kết quả cuối của job 1 tới khi gửi job 2.
- **Job 2** `H0359-r1-trial-20261119T002111`:
  - Tạo Project mới `dc9639fd-…`, tải 3 ảnh: 3 `maseQ`, 7,5–8,5 s mỗi ảnh. Sau mỗi lần tải, bấm thẻ là có chip ngay, không cần "Add to prompt".
  - G06 Send lúc 00:22:01,9. Sau 0,4 s, `ogiZ0b` trả khung lỗi `[7,null,[["type.googleapis.com/google.rpc.ErrorInfo",["PUBLIC_ERROR_UNUSUAL_ACTIVITY"]]]]` (HTTP 200, 228 byte).
  - Lúc 00:22:02,3, cầu dao mở với `FLOW_UNUSUAL_ACTIVITY` (`breaker.json`), và Project `dc9639fd-…` bị ghi vào `taint.json`. Job chuyển sang `paused`; G06–G10 vẫn `pending`.
  - Chữ "unusual activity" hiện trên trang lúc 00:22:02,9. Lần đo trước đó, lúc 00:22:00,9, chưa có chữ này.
- Theo luật dừng khi cầu dao mở: **không chạy job 3 và job 4**, không `--resume`.

### Bảng 20 lượt

| Lượt | SKU | shotId | Job | Trạng thái | Tệp | Byte | Kích thước | Thời lượng (s) | Lỗi |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | H0358 | G01 | 1 | completed | `round_2/image_G01.jpg` | 367.378 | JPEG 768×1376 | 43,2 | – |
| 2 | H0358 | G02 | 1 | completed | `round_2/image_G02.jpg` | 536.950 | JPEG 768×1376 | 45,0 | – |
| 3 | H0358 | G03 | 1 | completed | `round_2/image_G03.jpg` | 443.024 | JPEG 768×1376 | 32,7 | – |
| 4 | H0358 | G04 | 1 | completed | `round_2/image_G04.jpg` | 517.638 | JPEG 768×1376 | 30,1 | – |
| 5 | H0358 | G05 | 1 | completed | `round_2/image_G05.jpg` | 614.797 | JPEG 768×1376 | 40,4 | – |
| 6 | H0359 | G06 | 2 | **thất bại**: manifest `pending`, `attempts` 1, job `paused` | – | – | – | khoảng 51 (manifest không ghi) | `FLOW_UNUSUAL_ACTIVITY` (mã 7, `PUBLIC_ERROR_UNUSUAL_ACTIVITY`); đã Send |
| 7–10 | H0359 | G07–G10 | 2 | không chạy (`pending`, `attempts` 0) | – | – | – | – | job tạm dừng vì cầu dao |
| 11–15 | H0358 | G11–G15 | 3 | không chạy (chưa gửi job) | – | – | – | – | dừng vì cầu dao |
| 16–20 | H0359 | G16–G20 | 4 | không chạy (chưa gửi job) | – | – | – | – | dừng vì cầu dao |

- Tệp nằm ở `D:\camflow\sku\H0358\02_images\round_2\`. Mỗi `flowMediaId` trong manifest nằm trong phản hồi `ogiZ0b` của chính lần Send đó; 5 mã và 5 mã băm SHA-256 khác nhau.
- Thời lượng 6 lượt đầu: 5 lượt `completed` lấy `durationMs` trong manifest. G06 đo từ lúc job chuyển sang `running` tới lúc cầu dao mở.

### Số liệu

- **Tỉ lệ hoàn thành: 5/20 (25%).** Trong 6 lượt đã chạy, 5 lượt hoàn thành. Cần ≥ 19/20.
- Thời lượng 5 lượt `completed`: trung bình 38,3 s, ngắn nhất 30,1 s, dài nhất 45,0 s.
- Số lần Send: **6** (5 ở job 1, 1 ở job 2), nằm trong giới hạn 20. Còn 14 lượt chưa dùng.
- Số tab Flow: **1** trong cả 105/105 lần đo (job 1: 75, job 2: 30), cùng một target.
- Cầu dao: **có mở**, ở lượt 6 (G06), `FLOW_UNUSUAL_ACTIVITY`.
- Đường gắn chip, có **2 kiểu**:
  - Ảnh đã có trong kho (G01): bấm thẻ chỉ chọn thẻ; chip vào bằng "Add to prompt" (3 chip).
  - Ảnh vừa tải lên Project mới (G06): bấm thẻ là có chip ngay (3 chip).
  - G02–G05 dùng lại chip, không gắn chip mới.
- Không có banner, hạn mức hay CAPTCHA trước lượt 6. Không có khung lỗi nào khác.

### Lượt thất bại

- **Lượt 6 (G06, `H0359`):**
  - Flow từ chối ngay khi Send. Mã lỗi `FLOW_UNUSUAL_ACTIVITY`, nguồn là `ogiZ0b` mã 7 với `PUBLIC_ERROR_UNUSUAL_ACTIVITY`. Không có ảnh.
  - Module xử lý đúng: mở cầu dao, ghi Project vào sổ đen, tạm dừng job, không tự chạy lại.
  - Nguyên nhân Flow gắn cờ: **không biết**, không có dữ kiện nào chỉ ra lý do. Dữ kiện quanh lúc đó:
    - Đây là lần Send thứ 16 trong ngày của tài khoản (B3 1, B4 1, Stage B 8, Task 12 6), và lần thứ 15 trong khoảng 51 phút kể từ B4.
    - 6 lần Send trong khoảng 5 phút. Quãng cách giữa chúng: 30,6 / 44,2 / 32,5 / 29,8 / 165,2 s.
    - Lần Send này diễn ra ngay sau khi tạo Project mới và tải 3 ảnh trong khoảng 40 s.
    - Ở B-safety, một Project mới với 3 lần tải đã không bị gắn cờ.

**Kết luận: KHÔNG ĐẠT, dừng dự án.** Chỉ chạy được 6/20 lượt. Lượt 6 bị Flow chặn vì "unusual activity" và cầu dao mở. Chạy tiếp phải có người can thiệp (`/resume_flow`), nên không thể đạt ≥ 19/20 lượt hoàn thành không cần người.

### Việc nên làm sau cổng

- Cầu dao đang mở. `/health` = `paused`. Job `H0359-r1-trial-20261119T002111` đang `paused`, còn 5 cảnh `pending`. Chỉ Bắp Đại Ca quyết định có kiểm tài khoản Google trong cửa sổ Chrome của module rồi `/resume_flow` hay không.
- `taint.json` có Project `dc9639fd-…`. `projects.json` không có khóa `H0359` (sửa lúc 00:22), nên job `H0359` sau sẽ tạo Project mới và tải lại 3 ảnh.
- Tab Flow duy nhất đang ở Project `dc9639fd-…`, nơi Project này có lượt tạo ảnh lỗi. Không có popover mở.
- Mục 22 và 47 đã có kết quả (xem bảng trên). Các mục 36, 39, 40, 41 (khi cầu dao mở), 43 và 51 vẫn chưa kiểm.
- Bộ nghe (`b6/job1`, `b6/job2` trong scratchpad) có 5 phản hồi `ogiZ0b` thành công và 1 khung lỗi `PUBLIC_ERROR_UNUSUAL_ACTIVITY` thật. Mẫu này chưa được đưa vào `test/fixtures/`.


## Sau cổng: đổi sang hồ sơ Chrome của công cụ cũ (2026-11-19)

- Bắp Đại Ca làm tay 1 lượt trên hồ sơ cũ của module (`D:\camflow-chrome`), Project mới, ảnh H0359: **cũng bị `PUBLIC_ERROR_UNUSUAL_ACTIVITY`** ngay khi Send, dù mọi sự kiện nhập liệu đều là sự kiện thật (`isTrusted = true`). Cùng tài khoản, công cụ cũ (hồ sơ `ecom-flow\data\browser-profiles\google-flow`) vẫn tạo ảnh bình thường, và ảnh H0359 đã chạy nhiều lần ở công cụ cũ. Kết luận có căn cứ (chưa chứng minh): hồ sơ Chrome mới của module bị chấm điểm thấp; không phải tài khoản, không phải ảnh, không phải cách thao tác.
- Bắp Đại Ca đổi `CHROME_PROFILE_DIR` sang hồ sơ của công cụ cũ và mở lại cầu dao (`/resume_flow`).
- Lần chạy tiếp: 4 cảnh lỗi **trước Send** (`UI_CONTROL_MISSING`, "Upload media"). Nguyên nhân: trên Project **trống**, ngăn Ingredients hiện giao diện trạng thái trống: nút tải là nút biểu tượng chỉ có `aria-label="Upload media"` (không có class `sidebar-upload-btn`), ô tìm có `placeholder="Search"`. Khi Project đã có ảnh thì ngăn hiện giao diện quen thuộc (`sidebar-upload-btn`, `button.asset-item`, `detail-add-to-prompt-btn`). Đã sửa `selectors.ts` để nhận cả hai, giới hạn trong `.cdk-overlay-container`.

| Mục | Kết quả |
| --- | --- |
| 63 (mới) | Ngăn Ingredients có hai bố cục: trống và có ảnh. Driver phải nhận cả hai |
| 64 (mới) | Hồ sơ Chrome là yếu tố chính của `PUBLIC_ERROR_UNUSUAL_ACTIVITY` lần này; chờ xác nhận bằng các lượt chạy trên hồ sơ cũ |

**Lượt kiểm trên hồ sơ cũ (2026-11-19 08:50):** job `H0359-r1-trial-20261119T015055`, 1 cảnh `T01`, ảnh H0359 `Chính_01/02/03`, sau bản sửa `e903702`: **`completed`**, ảnh `D:\camflow\sku\H0359\02_images\round_1\image_T01.jpg` (396.914 byte, JPEG), 87,8 s, cầu dao đóng. Cùng ảnh H0359 đã bị chặn trên hồ sơ cũ của module (cả khi làm tay) nay chạy được trên hồ sơ của công cụ cũ: ủng hộ mạnh kết luận ở mục 64 (hồ sơ Chrome là yếu tố chính). Cổng 20 lượt vẫn **chưa đạt** cho tới khi chạy lại.

## Cổng 20 lượt, chạy lại (2026-11-19, hồ sơ Chrome của công cụ cũ)

### Cách làm

- Hồ sơ Chrome: hồ sơ của công cụ cũ (`CHROME_PROFILE_DIR` do Bắp Đại Ca đổi). Code tới `e1d2e78`, có bản sửa `e903702`. host_bridge không khởi động lại; `--health` = `idle` trước mỗi job; cầu dao `closed` lúc bắt đầu.
- Hai sản phẩm, mỗi sản phẩm 3 ảnh tham chiếu `Chính_01–03.jpg`:
  - `H0358`: `round` 3, `projectKey` `H0358` → Project `3fa1e1a7-…` (tạo bằng hồ sơ cũ của module bị gắn cờ; dùng nguyên, không sửa `projects.json`).
  - `H0359`: `round` 2, `projectKey` `H0359` → Project `023801e2-…` (tạo trên hồ sơ này, đã có `T01` thành công lúc 01:50 UTC).
- Mọi lượt: 9:16, "Nano Banana 2.1", `imagesPerShot` 1, `sendIntervalMs` 6000. Prompt một dòng tiếng Anh, trung tính, mỗi lượt một bối cảnh khác nhau, không có người, chữ, con số hay nhãn hiệu.
- Kế hoạch: job 1 `H0358` G01–G05, job 2 `H0359` G06–G10, job 3 `H0358` G11–G15, job 4 `H0359` G16–G20; nghỉ khoảng 60 s giữa hai job.
- Chạy bằng `flow-trial.ts`, có `--dry-run` trước. Không chạy lại, không `--resume`, không hủy job.
- Mỗi job có một bộ nghe CDP chỉ nghe mạng và đếm tab mỗi 3 s. Lần này **bỏ** phần đọc DOM mỗi giây của bộ nghe cũ, để bớt tác động lên trang.
- Kết quả đọc từ tệp: manifest `D:\camflow\flow\jobs\<jobId>\manifest.json`, đầu tệp ảnh (khung SOF của JPEG) và số byte. Giờ ghi theo UTC.

### Diễn biến

- **Job 1** `H0358-r3-trial-20261119T015557` chạy 01:55:57–01:59:08: **5/5 `completed`**.
  - G01 chuyển tab từ Project `023801e2-…` sang `3fa1e1a7-…`. Lần Send đầu tiên của Project `3fa1e1a7-…` trên hồ sơ này **chạy được**.
  - Mỗi lần Send gồm `recaptcha/enterprise/reload` rồi khoảng 0,17 s sau là `ogiZ0b`. Từ Send tới kết quả: 23,8 / 23,4 / 23,3 / 23,0 / 27,7 s. Quãng cách giữa các lần Send: 29,5 / 30,4 / 30,2 / 30,2 s.
- Nghỉ 70 s, tính từ kết quả cuối của job 1 (01:59:08) tới khi kiểm `--health` cho job 2 (02:00:18).
- **Job 2** `H0359-r2-trial-20261119T020033`:
  - G06 chuyển tab sang Project `023801e2-…`. Ảnh tham chiếu đã có trong Project nên không có `maseQ`.
  - Send lúc 02:00:50,7 (130,1 s sau lần Send cuối của job 1). Sau 0,45 s, `ogiZ0b` trả khung lỗi `[7,null,[["type.googleapis.com/google.rpc.ErrorInfo",["PUBLIC_ERROR_UNUSUAL_ACTIVITY"]]]]` (HTTP 200, 229 byte).
  - Lúc 02:00:51,15 cầu dao mở với `FLOW_UNUSUAL_ACTIVITY` (`breaker.json`), Project `023801e2-…` vào `taint.json`, khóa `H0359` bị module xóa khỏi `projects.json`. Job chuyển sang `paused`; G06 `pending` với `attempts` 1, G07–G10 `pending` với `attempts` 0.
  - Trang hiện chữ "unusual activity" sau lần này.
- Theo luật dừng khi cầu dao mở: **không chạy job 3 và job 4**, không `--resume`.

### Bảng 20 lượt

| Lượt | SKU | shotId | Job | Trạng thái | Tệp | Byte | Kích thước | Thời lượng (s) | Lỗi |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | H0358 | G01 | 1 | completed | `round_3/image_G01.jpg` | 348.358 | JPEG 768×1376 | 67,3 | – |
| 2 | H0358 | G02 | 1 | completed | `round_3/image_G02.jpg` | 560.082 | JPEG 768×1376 | 30,3 | – |
| 3 | H0358 | G03 | 1 | completed | `round_3/image_G03.jpg` | 285.997 | JPEG 768×1376 | 29,6 | – |
| 4 | H0358 | G04 | 1 | completed | `round_3/image_G04.jpg` | 559.776 | JPEG 768×1376 | 30,1 | – |
| 5 | H0358 | G05 | 1 | completed | `round_3/image_G05.jpg` | 504.940 | JPEG 768×1376 | 34,2 | – |
| 6 | H0359 | G06 | 2 | **thất bại**: manifest `pending`, `attempts` 1, job `paused` | – | – | – | khoảng 17,5 (manifest không ghi) | `FLOW_UNUSUAL_ACTIVITY` (mã 7, `PUBLIC_ERROR_UNUSUAL_ACTIVITY`); đã Send |
| 7–10 | H0359 | G07–G10 | 2 | không chạy (`pending`, `attempts` 0) | – | – | – | – | job tạm dừng vì cầu dao |
| 11–15 | H0358 | G11–G15 | 3 | không chạy (chưa gửi job) | – | – | – | – | dừng vì cầu dao |
| 16–20 | H0359 | G16–G20 | 4 | không chạy (chưa gửi job) | – | – | – | – | dừng vì cầu dao |

- Tệp nằm ở `D:\camflow\sku\H0358\02_images\round_3\`. 5 `flowMediaId` và 5 mã băm SHA-256 khác nhau; mỗi `flowMediaId` trong manifest đi kèm một phản hồi `ogiZ0b` thành công.
- Thời lượng 5 lượt `completed` lấy `durationMs` trong manifest; G01 dài hơn vì có chuyển Project và gắn chip. G06 đo từ lúc gửi job (02:00:33,6) tới lúc cầu dao mở.

### Số liệu

- **Tỉ lệ hoàn thành: 5/20 (25%).** Trong 6 lượt đã chạy, 5 lượt hoàn thành. Cần ≥ 19/20.
- Thời lượng 5 lượt `completed`: trung bình 38,3 s, ngắn nhất 29,6 s, dài nhất 67,3 s.
- Số lần Send: **6** (5 ở job 1, 1 ở job 2), nằm trong giới hạn 20.
- Số tab Flow: **1** trong cả 87/87 lần đo (job 1: 78, job 2: 9), cùng một target.
- Cầu dao: **có mở**, ở lượt 6 (G06), `FLOW_UNUSUAL_ACTIVITY`.
- Không có khung lỗi nào khác, không có yêu cầu mạng nào thất bại trong job 1.

### Lượt thất bại

- **Lượt 6 (G06, `H0359`):**
  - Flow từ chối ngay khi Send, mã `FLOW_UNUSUAL_ACTIVITY` (`ogiZ0b` mã 7, `PUBLIC_ERROR_UNUSUAL_ACTIVITY`). Không có ảnh.
  - Module xử lý đúng: mở cầu dao, ghi Project vào sổ đen, tạm dừng job, không tự chạy lại.
  - Nguyên nhân Flow gắn cờ: **không biết**. Dữ kiện:
    - Hai lần chạy cổng đều hỏng **đúng ở lượt 6**: lần Send đầu tiên của `H0359` sau 5 lần Send `H0358` cách nhau khoảng 30 s, ngay sau khi chuyển Project. Hai lần đó dùng hai hồ sơ Chrome khác nhau và hai Project `H0359` khác nhau.
    - Cùng hồ sơ và cùng Project `023801e2-…`, `T01` (một lượt riêng, lúc 01:50) vẫn chạy được.
    - Mỗi lần Send đều lấy token reCAPTCHA Enterprise ngay trước `ogiZ0b`. Lỗi trả về sau 0,45 s, nên nhiều khả năng đây là điểm rủi ro chấm lúc Send, không phải lỗi khi tạo ảnh. Chưa chứng minh.
    - Như vậy, mục 64 (chỉ hồ sơ Chrome là yếu tố chính) **bị yếu đi**: hồ sơ của công cụ cũ vẫn bị chặn. Các giả thuyết còn lại, chưa kiểm: tốc độ Send (lần thứ 6 trong khoảng 4 phút 10 s), chuyển Project giữa các lần Send, hoặc riêng Project/ảnh của `H0359`.

| Mục | Kết quả |
| --- | --- |
| 64 | Chưa xác nhận: hồ sơ Chrome của công cụ cũ cũng bị `PUBLIC_ERROR_UNUSUAL_ACTIVITY` ở lượt 6 |
| 70 (mới) | Project tạo bằng hồ sơ khác (`3fa1e1a7-…`) vẫn dùng được trên hồ sơ này: 5/5 lượt |
| 71 (mới) | Cả hai lần chạy cổng đều hỏng ở lần Send đầu tiên của SKU thứ hai, sau 5 lần Send nhanh và một lần chuyển Project |

**Kết luận: KHÔNG ĐẠT.** Chỉ chạy được 6/20 lượt. Lượt 6 bị Flow chặn vì "unusual activity" và cầu dao mở. Chạy tiếp phải có người can thiệp (`/resume_flow`), nên không thể đạt ≥ 19/20 lượt hoàn thành không cần người.

Trạng thái để lại: cầu dao `open`, `/health` = `paused`, job `H0359-r2-trial-20261119T020033` `paused` với 5 cảnh `pending`. Chrome có 1 tab Flow ở Project `023801e2-…`, không có popover, 3 chip trong thanh prompt, trên trang có chữ "unusual activity". host_bridge vẫn chạy. Dữ liệu bộ nghe nằm trong scratchpad (`gate2/job1`, `gate2/job2`), chưa đưa vào `test/fixtures/`.

**Thử bằng công cụ cũ sau cổng chạy lại (2026-11-19, khoảng 1 giờ sau lần bị chặn lúc 02:00):** cùng tài khoản, cùng hồ sơ Chrome `ecom-flow\...\google-flow`, SKU H0359 chạy riêng (Project `a817f98e`): **tạo ảnh bình thường** (Bắp Đại Ca báo). Tổng hợp dữ liệu H0359:

| Thời điểm | Hồ sơ | Bối cảnh | Kết quả |
| --- | --- | --- | --- |
| 00:22 | module cũ | Ngay sau 5 lần Send H0358, chuyển sang Project H0359 | Bị chặn |
| 01:12 | module cũ | Làm tay, Project mới, khoảng 50 phút sau lần bị chặn | Bị chặn |
| 01:50 | công cụ cũ | Module chạy riêng 1 cảnh sau khoảng 40 phút yên | Ra ảnh |
| 02:00 | công cụ cũ | Module, ngay sau 5 lần Send H0358, chuyển sang Project H0359 | Bị chặn |
| khoảng 03:00 | công cụ cũ | Công cụ cũ, H0359 chạy riêng | Ra ảnh |

Ảnh H0359 không phải nguyên nhân. Giả thuyết mạnh nhất (chưa chứng minh): **chuyển sang sản phẩm hoặc Project khác ngay sau một loạt Send** làm Flow chấm điểm rủi ro cao. Lần 01:12 cho thấy hồ sơ module cũ có thể vẫn đang bị phạt sau lần 00:22.

## Thử nhánh `feat/flow-behavior-parity` trên hồ sơ `D:\camflow-chrome` (2026-11-19 10:29)

Nhánh thử áp 4 thay đổi theo công cụ cũ (bringToFront mỗi cảnh, bấm thật vào ô soạn trước khi dán, tải ảnh bằng đường dẫn file, nghỉ khi đổi Project). Bắp Đại Ca đặt lại `CHROME_PROFILE_DIR=D:\camflow-chrome` và mở cầu dao.

- Job `H0358-r4-trial-20261119T032924`, cảnh đầu P01 trên Project `3fa1e1a7` (Project H0358 đã chạy được khoảng 25 lượt): **cầu dao mở ngay ở cảnh đầu** với `FLOW_UNUSUAL_ACTIVITY`; manifest ghi P01 `FLOW_UNEXPECTED_ERROR` (TimeoutError), 17,3 s. Project `3fa1e1a7` bị ghi sổ đen. Job H0359 không được gửi (module đang tạm dừng). Không có ảnh nào; thư mục `flow\uploads` không được tạo (ảnh tham chiếu đã có sẵn trong kho Project, không cần tải).
- Lần này không bật bộ nghe mạng, nên **không xác định được** lỗi tới từ khung `ogiZ0b` sau Send hay từ banner trên trang.
- Kết luận: **chưa đánh giá được 4 thay đổi**. Lượt thử bị lẫn yếu tố hồ sơ: `D:\camflow-chrome` bị chặn cả khi làm tay lúc 01:12 và nay vẫn bị chặn ngay lượt đầu, kể cả trên Project vốn chạy tốt. Nhánh thử **chưa merge**.

## Thử nhánh `feat/flow-behavior-parity` trên hồ sơ mới `D:\camflow-chrome-2` (2026-11-19 10:40–10:55)

Bắp Đại Ca tạo hồ sơ Chrome mới (cổng CDP 9555), tự đăng nhập, giao diện tiếng Anh. Nhánh thử: bringToFront mỗi cảnh, bấm thật vào ô soạn trước khi dán, tải ảnh bằng đường dẫn file, nghỉ 10 phút (±25%) khi đổi `projectKey`. Có bộ nghe mạng chỉ đọc.

| Job | Cảnh | Kết quả | Ghi chú |
| --- | --- | --- | --- |
| `H0358-r4-trial-20261119T032924` (chạy tiếp) | P02–P05 | **4/4 `completed`**, JPEG 768×1376, 460–781 KB | P01 đã lỗi ở lượt trước trên hồ sơ cũ; Project H0358 mới `d65105f1` |
| `H0359-r2-trial-20261119T034356` | P06–P10 | **5/5 `completed`**, JPEG 768×1376, 405–670 KB, 31–73 s/cảnh | Project H0359 mới `cd4d2a39` |

- 9 lần Send (`ogiZ0b`), không lần nào bị chặn; cầu dao không bật.
- **Nghỉ khi đổi Project chạy đúng:** lần Send cuối của H0358 lúc 03:43:12 UTC, lần Send đầu của H0359 lúc 03:52:51 UTC (9 phút 39 giây). Đây chính là tình huống đã làm hỏng cổng hai lần.
- **Tải ảnh bằng đường dẫn chạy đúng:** 6 request `maseQ` (3 ảnh × 2 Project mới); thư mục `D:\camflow\flow\uploads\` có các file tên gắn hash.
- Sự kiện nhập liệu: mọi click, pointer, phím đều `isTrusted = true`; còn 15 sự kiện `input` giả từ bước dán (dán vẫn bằng `ClipboardEvent`).
- **Giới hạn:** lượt này đổi hai yếu tố cùng lúc (hồ sơ Chrome mới và các thay đổi code), nên chưa tách được yếu tố nào quyết định. Cổng 20 lượt chính thức **vẫn chưa đạt** cho tới khi chạy lại.

## Cổng 20 lượt, lần 3 (2026-11-19 10:59–11:41, hồ sơ mới `D:\camflow-chrome-2`, có nghỉ khi đổi Project)

Code sau khi merge `feat/flow-behavior-parity` (bringToFront, bấm thật vào ô soạn, tải ảnh bằng đường dẫn, nghỉ 10 phút ±25% khi đổi `projectKey`). 4 job × 5 cảnh, nghỉ 60 s giữa job. Bộ nghe mạng chỉ đọc chạy suốt.

| Job | SKU | Cảnh | Kết quả | Thời lượng mỗi cảnh |
| --- | --- | --- | --- | --- |
| `H0358-r5-trial-20261119T035940` | H0358 | G01–G05 | 5/5 `completed` | 31,8–47,7 s |
| `H0359-r3-trial-20261119T040806` | H0359 | G06–G10 | 5/5 `completed` | 32,6–47,3 s |
| `H0358-r5-trial-20261119T042153` | H0358 | G11–G15 | 5/5 `completed` | 30,0–41,6 s |
| `H0359-r3-trial-20261119T043219` | H0359 | G16 | **bị chặn** `PUBLIC_ERROR_UNUSUAL_ACTIVITY`, cầu dao mở | – |
| | H0359 | G17–G20 | không chạy | – |

- **Hoàn thành 15/20 (75%). Kết luận: KHÔNG ĐẠT** (cần ≥ 19/20).
- Ảnh trên đĩa: 10 file ở `H0358\02_images\round_5\`, 5 file ở `H0359\02_images\round_3\`, JPEG 768×1376.
- Nghỉ khi đổi Project chạy đúng: 04:06:14 → 04:18:00 (11 phút 46 giây), 04:20:13 → 04:28:13 (8 phút), 04:30:19 → 04:41:15 (10 phút 56 giây).
- Lần bị chặn: request `ogiZ0b` lúc 04:41:15 UTC, phản hồi 228 byte chứa `PUBLIC_ERROR_UNUSUAL_ACTIVITY` ngay sau Send. Đây là **lần Send thứ 16 trong 37 phút** của cổng; tính cả 9 lần Send của lượt thử lúc 10:41–10:55, hồ sơ này đã có **25 lần Send trong khoảng 1 giờ**. Project H0359 `cd4d2a39` bị ghi sổ đen.
- So sánh: hồ sơ `D:\camflow-chrome` cũng bị chặn sau khoảng 15 lần Send trong 51 phút. Ba lần cổng đều hỏng ở **lần Send đầu sau khi đổi sang H0359**. Nghỉ 10 phút giúp vượt qua lần đổi thứ nhất và thứ hai, nhưng không giúp ở lần thứ ba.
- Giả thuyết (chưa chứng minh): Flow chấm điểm rủi ro theo **tổng số lần Send của hồ sơ hoặc phiên trong một khoảng thời gian**, và việc đổi Project là lúc điểm đó được xét chặt nhất. Nghỉ khi đổi Project làm chậm việc bị chặn nhưng không ngăn được.

## Thử khởi động lại Chrome khi đổi SKU (2026-11-19)

Nhánh thử `exp/restart-chrome-per-sku` (tách từ `feat/p1-flow-module`, đã có các thay đổi parity). Mục đích: kiểm giả thuyết "lỗi ở lần Send đầu sau khi đổi Project là do cùng một phiên Chrome", bằng cách **đóng hẳn Chrome của module rồi mở lại (cùng hồ sơ, cùng cổng)** mỗi khi `projectKey` đổi, giống cách dùng thật: mỗi phiên một SKU.

### Cách làm

- Code: `FlowSession.restart()` gửi lệnh CDP `Browser.close` qua đúng cổng `CHROME_CDP_PORT`, chờ cổng đóng và tiến trình Chrome của hồ sơ module thoát (tối đa 20 s, lỗi `CHROME_CLOSE_TIMEOUT`), rồi mở Chrome sạch với đúng 4 cờ. Runner gọi việc này trước lượt Send đầu tiên trên `projectKey` khác lượt Send trước, lúc bắt đầu khoảng nghỉ đổi Project, trước khi mở Project. Bật/tắt theo job: `defaults.restartBrowserOnProjectSwitch` (mặc định `true`, n8n đọc `settings.flow_restart_browser_on_project_switch`).
- Hồ sơ `D:\camflow-chrome-2`, cổng 9555 (chính hồ sơ đã bị chặn ở cổng lần 3 lúc 11:41; lần chạy này bắt đầu khoảng 1 giờ 55 phút sau đó). Chrome của công cụ cũ (cổng 9229, PID 31972) không bị đụng tới suốt lượt thử.
- 4 job × 5 cảnh: H0358 `G01–G05` (vòng 8), H0359 `G06–G10` (vòng 6), H0358 `G11–G15`, H0359 `G16–G20`. 9:16, 1 ảnh mỗi cảnh, "Nano Banana 2.1", 3 ảnh tham chiếu `Chính_01–03.jpg`, câu lệnh tiếng Anh trung tính giống cổng lần 3. `sendIntervalMs` 6000, `projectSwitchRestMs` **60000** (1 phút), `restartBrowserOnProjectSwitch` `true`. Nghỉ 60 s giữa hai job. Quy tắc dừng: cầu dao mở hoặc một cảnh hỏng thì dừng ngay.
- H0359 chưa có trong `projects.json` (Project `e40b5e78` của script thử trước không được ghi vào bản đồ; script thử chưa nhận ghi đè `projectUrl`), nên runner **tạo Project mới** `5e8140a0-8cca-434e-a3b0-d1b802b8557a` ở job 2 và job 4 dùng lại nó.
- Bộ nghe mạng chỉ đọc (cùng loại với cổng lần 3, có thêm tự nối lại khi Chrome đóng) và một vòng đọc PID Chrome của cổng 9555 mỗi 2 s. Dữ liệu thô nằm ở scratchpad, không vào repo.

### Kết quả

| Job | SKU | Cảnh | Kết quả | Thời lượng mỗi cảnh | Chrome dùng (PID, giờ mở UTC) |
| --- | --- | --- | --- | --- | --- |
| `H0358-r8-trial-20261119T063649` | H0358 | G01–G05 | 5/5 `completed` | 31,9–49,6 s | 38484 (03:37:01, có từ trước) |
| `H0359-r6-trial-20261119T064136` | H0359 | G06–G10 | 5/5 `completed` | 32,4–81,0 s (G06 gồm tạo Project mới) | 43736 (06:41:40) |
| `H0358-r8-trial-20261119T064642` | H0358 | G11–G15 | 5/5 `completed` | 33,1–49,2 s | 50264 (06:46:46) |
| `H0359-r6-trial-20261119T065108` | H0359 | G16–G20 | 5/5 `completed` | 33,3–47,7 s | 43544 (06:51:12) |

- **Hoàn thành 20/20 (100%).** Cầu dao không mở (`breaker.json` `closed`, không có lần ngắt nào). 20 request `ogiZ0b` (đúng 20 lần Send), cả 20 phản hồi HTTP 200, 1,6–1,7 KB, không có `PUBLIC_ERROR_UNUSUAL_ACTIVITY`.
- Ảnh trên đĩa: 10 file `H0358\02_images\round_8\image_G01…G05, G11…G15.jpg`, 10 file `H0359\02_images\round_6\image_G06…G20.jpg`; cả 20 file có đầu JPEG, 768×1376, 348 626–835 028 byte.
- Mỗi lần đổi SKU có đúng một lần khởi động lại Chrome; lúc nào cũng chỉ 1 tab trang. Đóng tới khi Chrome mới nhận kết nối khoảng 5 s.

### Diễn biến quanh mỗi lần đổi SKU (UTC)

| Lần đổi | Send cuối SKU cũ | Chrome cũ đóng | Chrome mới mở | Send đầu SKU mới | Khoảng cách Send |
| --- | --- | --- | --- | --- | --- |
| H0358 → H0359 | 06:39:43 | 06:41:37 (PID 38484) | 06:41:40 (PID 43736) | 06:42:34 (Project mới) | 2 phút 51 s |
| H0359 → H0358 | 06:44:49 | 06:46:42 (PID 43736) | 06:46:46 (PID 50264) | 06:47:07 | 2 phút 18 s |
| H0358 → H0359 | 06:49:26 | 06:51:08 (PID 50264) | 06:51:12 (PID 43544) | 06:51:31 | 2 phút 05 s |

Nghỉ đổi Project (60 s ±25%) đã trôi qua trong lúc chờ giữa job, nên Send đầu trên Chrome mới diễn ra ngay sau khi trang Project mở xong (19–54 s sau khi Chrome mở). Chrome mở lại có lúc tự khôi phục tab của phiên trước (Project cũ) thay vì trang chủ Flow; runner vẫn điều hướng đúng Project.

### Đánh giá

- **Thử nghiệm ĐẠT 20/20**, kể cả lần đổi thứ ba (H0358 → H0359), là chỗ cả ba cổng trước đều hỏng ở lần Send đầu. Đây là lần đầu cổng 20 lượt qua hết.
- Chưa đủ để kết luận nguyên nhân: chỉ một lượt chạy; nghỉ đổi Project chỉ 1 phút (ngắn hơn cổng lần 3); hồ sơ đã nghỉ gần 2 giờ trước khi chạy; H0359 dùng Project mới chứ không phải Project đã bị ghi sổ đen. Cần lặp lại (ít nhất một lượt nữa, tốt nhất xen kẽ bật/tắt `restartBrowserOnProjectSwitch` trong điều kiện giống nhau) trước khi coi khởi động lại Chrome là cách sửa.
- Lỗi: không có.

## Thử Agent Mode (nhánh `exp/flow-agent-batch`, hồ sơ `D:\camflow-chrome-2`, 2026-11-19)

Script thử `host_bridge/scripts/flow-agent-trial.ts`: mỗi lô 5 cảnh, 1 lần Send, ghép ảnh theo `[SHOT_ID]` hoặc độ giống prompt. Luồng Direct Canvas không đổi.

| Lượt | Lô | Kết quả |
| --- | --- | --- |
| Thử 1 (12:03) | H0358, 1 Send | **5/5** ảnh sau 30,7 s (JPEG 768×1376, 91–137 KB) |
| Thử 1 (12:08) | H0359, 1 Send, cách lần Send trước 4 phút 38 giây | **5/5** ảnh sau 41,0 s |
| Thử 2 (12:28) | H0358, 1 Send | **5/5** ảnh sau 32,3 s |
| Thử 2 (12:30) | H0359, 1 Send, nghỉ khoảng 70 s sau lô H0358 | **0/5**: sau 150 s không có ảnh; khung chat Agent hiện "Something went wrong. Please try again."; không có khung `PUBLIC_ERROR_UNUSUAL_ACTIVITY` nào, không có banner |
| Thử 2 | 2 lô còn lại | không chạy (dừng sau lô hỏng) |

- Ở Agent Mode, kết quả về qua `as29s`/`bOKtO`, **không** qua `ogiZ0b`; lệnh tạo ảnh đi qua một endpoint bộ nghe chưa bắt được. Spec 5.3 và 8.4 cần sửa theo dữ liệu thật.
- Lần hỏng lại rơi đúng **lần tạo ảnh đầu tiên của H0359 ngay sau một lô H0358**, lần này dưới dạng lỗi chung của Agent thay vì mã "unusual activity". Hồ sơ này đã có khoảng 20 lần Send trong khoảng 1 giờ 30 phút trước đó (cổng lần 3 và thử 1).
- Kết luận: Agent Mode **giảm mạnh số lần Send** (5 ảnh một lần Send, khoảng 30–40 s), nhưng **chưa vượt qua** được lần chuyển sản phẩm dồn dập. Không đủ để thay cho cổng.

## So sánh Agent JSON và Direct Canvas (2026-11-19)

Nhánh thử `exp/agent-json-batch` (gộp `exp/restart-chrome-per-sku` và `exp/flow-agent-batch`). Script `host_bridge/scripts/flow-agent-trial.ts` nay khởi động lại Chrome của module (`FlowSession.restart()`) khi `projectKey` của lô khác lô trước, rồi dựng lại observer và bộ nghe trên tab mới; tối đa 4 Send mỗi lượt; dừng ở lô đầu tiên không lưu đủ ảnh; `promptStyle` `json` (mặc định) hoặc `text` (chưa chạy thật). Mỗi lô ghi vào mảng `agent_trial.json` của thư mục vòng.

### Cách làm

- Hồ sơ `D:\camflow-chrome-2`, cổng 9555, chính hồ sơ của lượt Direct Canvas mốc (mục "Thử khởi động lại Chrome khi đổi SKU" ở trên). Lượt Agent bắt đầu 07:18 UTC, khoảng 24 phút sau Send cuối của lượt mốc (06:53:51). Chrome của công cụ cũ (cổng 9229, PID 31972) không bị đụng tới.
- 4 lô × 5 cảnh, mỗi lô 1 Send: H0358 `AJ01–AJ05` (vòng 9) → H0359 `AJ06–AJ10` (vòng 7) → H0358 `AJ11–AJ15` → H0359 `AJ16–AJ20`. 9:16, x1, "Nano Banana 2.1", 3 ảnh tham chiếu `Chính_01–03.jpg`, câu cảnh tiếng Anh trung tính một dòng (không người, không thương hiệu, không số). Project H0358 `d65105f1-…`, H0359 `5e8140a0-…` (truyền thẳng `projectUrl`). Nghỉ 60 s ±25% giữa hai lô; khởi động lại Chrome sau khoảng nghỉ, trước khi mở Project.
- Lô 1 chạy trên Chrome đang mở (PID 43544, chính Chrome đã chạy job H0359 cuối của lượt mốc); không khởi động lại vì là lô đầu.
- Bộ nghe mạng chỉ đọc (bản sao `recorder2.mts`, tự chạy lại khi Chrome đóng/mở). Dữ liệu thô ở scratchpad, không vào repo.

### Diễn biến (UTC)

| Lô | SKU | Chrome (PID) | Khởi động lại | Send | Ảnh đầu (sau Send) | Đủ 5 ảnh (sau Send) | Lưu | Ghép ảnh |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | H0358 | 43544 (có từ trước) | không | 07:18:33,6 | 27,3 s | 33,7 s | 5/5 | 5 `shot_id` |
| 2 | H0359 | 40164 | 07:20:14,6 → 07:20:20,5 (5,8 s) | 07:20:42,6 | 36,3 s | 49,8 s | 5/5 | 5 `similarity` (chứa nguyên câu cảnh, điểm 500) |
| 3 | H0358 | 36904 | 07:22:30,2 → 07:22:35,9 (5,7 s) | 07:22:59,1 | 28,0 s | 35,0 s | 5/5 | 5 `shot_id` |
| 4 | H0359 | 50404 | 07:24:42,2 → 07:24:48,0 (5,8 s) | 07:25:10,0 | 28,2 s | 42,3 s | 5/5 | 5 `similarity` (điểm 500) |

- Ảnh trên đĩa: `H0358\02_images\round_9\image_AJ01…AJ05, AJ11…AJ15.jpg`, `H0359\02_images\round_7\image_AJ06…AJ10, AJ16…AJ20.jpg`; cả 20 file có đầu JPEG, 768×1376, 89 743–241 236 byte; không có hai file trùng SHA-256.
- Ghép ảnh: ở Project H0358, prompt của ảnh do Agent ghi lại vẫn giữ `[SHOT_ID: AJxx]`; ở Project H0359, prompt ảnh chỉ còn `{"Scene:":"…"}` (mất thẻ), nên ghép theo câu cảnh chứa nguyên văn. Đối chiếu prompt ảnh với câu cảnh dự định: 20/20 khớp đúng cảnh, 0 ghép sai, 0 FIFO, 0 ảnh thừa. Nội dung hình ảnh chưa được người xem kiểm.
- Không có khung lỗi nào trong 228 khung batchexecute script ghi lại; 0 thân phản hồi chứa `PUBLIC_ERROR_UNUSUAL_ACTIVITY` hay câu "unusual activity" (142 thân phản hồi bộ nghe lưu; bộ nghe thấy `as29s` 44 lần, `bOKtO` 20 lần, mọi phản hồi HTTP 200); banner bất thường 0 → 0. Không có lỗi chat Agent; 0 lần bấm Confirm; mỗi lô script bấm nút mở rộng 31–73 lần.
- Bộ nghe của script đếm 0 request `StreamChat` sau Send ở cả 4 lô: lần này không thấy endpoint chat cũ; lô kết thúc nhờ đủ 5 ảnh, không cần tín hiệu "xong lượt".

### Bảng so sánh

| Tiêu chí | Direct Canvas (mốc, 06:36–06:54) | Agent JSON (07:18–07:26) |
| --- | --- | --- |
| Send cho 20 ảnh | 20 (20 request `ogiZ0b`) | 4 (đếm của script; lệnh tạo ảnh Agent không đi qua `ogiZ0b`) |
| Thời gian từ Send đầu tới ảnh cuối | 06:37:10,1 → 06:54:30,5 = **17 phút 20 s** | 07:18:33,6 → 07:25:58,2 (file cuối) = **7 phút 25 s** (đủ ảnh lúc 07:25:52,2) |
| Trung bình mỗi ảnh (thời gian trên / 20) | 52,0 s | 22,2 s |
| Thời gian một đơn vị Send | 31,9–81,0 s mỗi cảnh (trung vị 35,7 s, gồm mở Project ở cảnh đầu job) | 33,7–49,8 s mỗi lô 5 ảnh (6,7–10,0 s mỗi ảnh) |
| Tỉ lệ thành công | 20/20 | 20/20 |
| Ghép ảnh | 1 ảnh mỗi Send, không cần ghép | 10 `shot_id` + 10 `similarity` (containment), 0 FIFO, 0 sai |
| Dung lượng ảnh, 768×1376 JPEG | 348 626 / 571 158 / 835 028 byte (nhỏ nhất / trung vị / lớn nhất) | 89 743 / 123 375 / 241 236 byte; trung vị nhỏ hơn khoảng 4,6 lần |
| Dấu hiệu bất thường | 0 | 0 |
| Khởi động lại Chrome | 3 (mỗi lần đổi SKU, khoảng 5 s) | 3 (mỗi lần đổi SKU, 5,7–5,8 s) |
| Nghỉ giữa SKU | 60 s ±25% | 60 s ±25% (51,9–61,8 s thực tế) |

Hai thời gian tổng đều gồm 3 lần nghỉ khoảng 60 s và 3 lần khởi động lại Chrome.

### Những gì có thể hỏng (vận hành)

- **Hỏng theo lô:** Agent hỏng là mất cả 5 ảnh của lô (thử 2 trước đó: 0/5, "Something went wrong"); Direct Canvas hỏng là mất 1 cảnh. Lượt này không có lô hỏng.
- **Ghép sai:** Agent không giữ `[SHOT_ID]` ổn định (giữ ở Project H0358, bỏ ở Project H0359); khi mất thẻ thì phụ thuộc vào việc Agent chép nguyên câu cảnh. Câu cảnh gần giống nhau hoặc Agent viết lại câu thì phải rơi xuống ngưỡng tương đồng 0,35 hoặc FIFO, là chỗ có thể ghép sai. Direct Canvas không có bước này.
- **Lô thiếu ảnh:** nếu chỉ về 3/5 ảnh, script hiện dừng cả lượt; không có cơ chế gửi lại riêng cảnh thiếu (cố ý: không watchdog, không gửi lại).
- **Lỗi chat Agent:** trạng thái do khung chat quyết định (Confirm, mở rộng, lỗi chung); tín hiệu "xong lượt" qua `StreamChat` không thấy ở lượt này, chỉ dựa vào đếm ảnh và hạn 150 s.
- **Dung lượng:** ảnh Agent nhỏ hơn khoảng 4,6 lần ở cùng kích thước điểm ảnh; lượt này chưa so chất lượng hình.

### Đánh giá

- Một lượt mỗi cách, cùng hồ sơ, cách nhau khoảng 24 phút; chưa lặp lại. Agent JSON có khởi động lại Chrome qua cả 3 lần đổi SKU, gồm lần H0358 → H0359 đã hỏng ở thử 2 (khi không khởi động lại).
- Agent JSON: ít Send hơn 5 lần, tổng thời gian ngắn hơn khoảng 2,3 lần; đổi lại là hỏng theo lô, ghép ảnh phụ thuộc vào prompt Agent ghi lại, và ảnh nhỏ hơn nhiều về byte.
- Lỗi: không có.

## Dò chỉ đọc nút nâng 2K (P1 Task 17, FLW-8, 2026-11-19)

Chrome của module (cổng CDP của `.env`), Project H0358, ảnh có sẵn (không tạo ảnh mới). Gắn CDP từ ngoài, host_bridge `idle`; trả tab về Project cũ sau khi dò.

- Ô ảnh trên lưới: `flow-grid-tile-container[role=group][aria-label=<tên ảnh>] … flow-image-tile > div.container > img.image[data-media-id=<mediaId>]`. `data-media-id` trùng `flowMediaIds` trong `manifest.json`: 24/24 mã của 5 job H0358 gần nhất (r4, r5 ×2, r8 ×2) và 10/11 mã của thử Agent round 9 có trên lưới; các job r1–r3 cũ không thấy (Project khác hoặc chưa tải hết lưới).
- Bấm ô ảnh → URL `/project/<id>/edit/<editId>` (`editId` **khác** mediaId). Ảnh gốc trong khung chi tiết: 768×1376 (1K).
- Thanh trên của khung chi tiết: `Back button to go to previous page`, `Show asset info`, dải `thumbnail-button`, `Next media`, `Favorite`, `Share media`, `Move to trash`, **`Download media`** (`aria-haspopup="menu"`, icon `download`), `Hide history`, `Done editing`. Bên trái: `Button to open image cropping menu`.
- Menu "Download media" (`div.mat-mdc-menu-panel.flow-menu-panel[role=menu]`), ba `button[role=menuitem]` mỗi nút có `span.label` + `span.caption`: **1K / Original size**, **2K / Upscaled**, **4K / Upscaled**. Không có menu con.
- Chỉ mở menu rồi Escape; **không** bấm 1K/2K/4K. Mở menu chỉ phát `GN0Bre`, không có sự kiện tải file.
- Escape hai lần từ khung chi tiết (menu đang mở) đưa về lưới Project.

Chưa kiểm (phải kiểm bằng 1 ảnh đã duyệt thật, Bắp Đại Ca đồng ý vì có thể tốn hạn mức): bấm 2K có phát sự kiện tải file của trình duyệt qua CDP không (hay mở hộp thoại lưu/tab mới), mất bao lâu (code chờ tối đa 180 s), file trả về định dạng gì và kích thước bao nhiêu (code đòi cạnh dài ≥ 2.048 px), có thông báo/hạn mức nào hiện ra, và Escape có đưa về lưới sau khi tải xong.

## Cổng Agent 20 ảnh (P1 Task 18, lần 1, 2026-11-19): KHÔNG ĐẠT, dừng ở job 1

Chạy qua luồng chính `POST /flow/jobs` (CLI `flow-trial.ts`), host_bridge vừa khởi động lại với code Task 13–17. 4 job dự kiến × 5 cảnh: H0358 `TA01–TA05` (vòng 10) → H0359 `TA06–TA10` (vòng 8) → H0358 `TA11–TA15` → H0359 `TA16–TA20`. `flowMode` `agent`, `agentBatchSize` 3 (mỗi job 2 lô: 3 + 2), 9:16, x1, "Nano Banana 2.1", 3 ảnh tham chiếu `Chính_01–03.jpg`, `projectSwitchRestMs` 60000, `restartBrowserOnProjectSwitch` `true`. Không thêm khoảng nghỉ ngoài runner. Quy tắc dừng: một cảnh hỏng hoặc cầu dao mở.

| Job | Lô | Cảnh | Kết quả | Thời lượng lô | Ghép ảnh |
| --- | --- | --- | --- | --- | --- |
| `H0358-r10-trial-20261119T093513` | 0 | TA01–TA03 | 0/3, `FLOW_AGENT_IMAGES_TIMEOUT` ("Chưa nhận được ảnh … sau 150 giây kể từ lần Send") | 176 064 ms | không có (`status: none`, 5 lần "See all") |
| | 1 | TA04–TA05 | 2/2 `completed` | 50 752 ms | 2 `shot_id` (điểm 1000) |

- Job 1 xong 2/5; script dừng, job 2–4 **không chạy**. Tổng Send thật: 2. Cầu dao vẫn `closed`, không có banner hay câu "unusual" trên trang.
- Ảnh trên đĩa: `H0358\02_images\round_10\image_TA04.jpg` (145 226 byte), `image_TA05.jpg` (160 703 byte), đầu JPEG.
- Đọc chỉ đọc khung chat Agent sau khi job dừng: Agent đã nhận đủ lô 0 (thấy nguyên lệnh với `[SHOT_ID: TA01…TA03]`) và trả lời đã tạo xong 3 ảnh. Trên lưới Project, ba ô mới nhất ngay sau TA04/TA05 là `6d7d85f3-…`, `3a0b5d26-…`, `506cf905-…` (chưa đối chiếu prompt, nhiều khả năng là TA01–TA03). Như vậy Flow **có tạo ảnh**; phần hỏng là host_bridge **không thu được** ảnh của lô đầu trong 150 s. Chưa rõ ảnh xuất hiện trước hay sau mốc 150 s.
- Khác biệt giữa lô 0 và lô 1: lô 0 là lô đầu của job, gồm mở Project và gắn ảnh tham chiếu trên Chrome có sẵn (PID 50404, mở từ lượt thử Agent trước, host_bridge mới khởi động lại nên không khởi động lại Chrome); lô 1 chạy ngay sau trên cùng trang.
- Kết luận: cổng **không đạt** (2/5 ở job đầu). Theo plan, không sửa vá để ép đạt; cần `/diagnose` lỗi thu ảnh của lô đầu rồi `/fix`, sau đó chạy lại cổng.

## Cổng Agent 20 ảnh (P1 Task 18, lần 2 sau bản sửa `29349fb`, 2026-11-19): 20/20

Cùng cách chạy với lần 1 (luồng chính `POST /flow/jobs`, `flowMode` `agent`, `agentBatchSize` 3, 9:16, x1, "Nano Banana 2.1", 3 ảnh tham chiếu, `projectSwitchRestMs` 60000, `restartBrowserOnProjectSwitch` `true`, không có khoảng nghỉ ngoài runner ngoài 60 s giữa hai lần gọi CLI). host_bridge khởi động lại để nạp bản sửa (bộ nghe của tab mới giữ chế độ Agent). Cảnh `TB01–TB20`: H0358 vòng 11, H0359 vòng 9.

| Job | SKU | Lô 0 (3 cảnh) | Lô 1 (2 cảnh) | Ghép ảnh |
| --- | --- | --- | --- | --- |
| `H0358-r11-trial-20261119T095728` | H0358 | 3/3, 64,1 s | 2/2, 56,2 s | 5 `shot_id` (1000) |
| `H0359-r9-trial-20261119T100034` | H0359 | 3/3, 52,5 s | 2/2, 52,3 s | 5 `similarity` (500) |
| `H0358-r11-trial-20261119T100340` | H0358 | 3/3, 71,1 s | 2/2, 54,9 s | 5 `shot_id` (1000) |
| `H0359-r9-trial-20261119T100706` | H0359 | 3/3, 66,1 s | 2/2, 46,5 s | 5 `similarity` (500) |

- **Hoàn thành 20/20 (100%)**, 8 lần Send, 09:57:28 → 10:09:06 UTC (khoảng 11 phút 40 s gồm 3 lần đổi SKU với nghỉ 60 s của runner và 60 s giữa hai lần gọi CLI). Cầu dao `closed`.
- Lô đầu của cả 4 job đều thu đủ ảnh, gồm cả 3 lô đầu chạy ngay sau khi Chrome khởi động lại (lỗi của lần 1 không lặp lại). Chrome của module lúc kết thúc: PID 53740, mở 10:07:09 UTC (đúng lúc job 4 đổi sang H0359). Chrome công cụ cũ (PID 31972) vẫn chạy, không bị đụng.
- Ảnh trên đĩa: `H0358\02_images\round_11\image_TB01…TB05, TB11…TB15.jpg`, `H0359\02_images\round_9\image_TB06…TB10, TB16…TB20.jpg`; cả 20 file đầu JPEG, 768×1376, 77 431–267 326 byte, 20 SHA-256 khác nhau.
- Ghép ảnh (`agent_batches.jsonl`): 10 theo thẻ `[SHOT_ID]` (Project H0358), 10 theo câu cảnh chứa nguyên văn (Project H0359, Agent bỏ thẻ như lần thử trước); 0 FIFO, 0 ảnh thừa, 0 ảnh bị loại.
- Chất lượng hình ảnh: Bắp Đại Ca đã xem mẫu (TB01, TB06, TB13, TB20) và duyệt **Đạt** (2026-11-19).
- **Kết luận: cổng Task 18 ĐẠT** (20/20 ≥ 19/20, chất lượng được duyệt).

## Cổng Agent 20 ảnh, lần 3: 4 job xếp liền nhau (sau /inspect, 2026-11-19): 20/20

Sau bản sửa `952985a` (khoảng nghỉ đổi SKU tính từ lúc lô trước xong, không phải từ lúc Send) và `ef54514`. Mục đích: chạy đúng điều kiện n8n xếp job liền nhau, khoảng nghỉ chỉ do runner tạo, không chờ gì ngoài runner. 4 job được gửi vào hàng đợi trong 3 giây (13:12:40–13:12:43 UTC), một script chỉ đọc trạng thái mỗi 5 s và sẽ hủy job còn lại ở cảnh hỏng đầu tiên. Thứ tự H0359 (vòng 10) → H0358 (vòng 12) → H0359 → H0358, cảnh `TC01–TC20`; job đầu cùng SKU với Project đang mở trên Chrome (lần Send đầu sau khi host_bridge khởi động lại không khởi động lại Chrome). Các thông số khác như lần 2.

| Job | Lô 0 xong | Lô 1 xong | Kết quả | Ghép ảnh | Nghỉ từ lúc job trước xong tới lúc lô 0 bắt đầu (ước theo `durationMs`) |
| --- | --- | --- | --- | --- | --- |
| `H0359-r10-trial-20261119T131240` | 13:13:53 | 13:15:44 | 5/5 | 5 `similarity` (500) | (job đầu) |
| `H0358-r12-trial-20261119T131241` | 13:17:50 | 13:18:39 | 5/5 | 5 `shot_id` (1000) | ~65 s (gồm khởi động lại Chrome) |
| `H0359-r10-trial-20261119T131242` | 13:20:30 | 13:21:18 | 5/5 | 5 `similarity` (500) | ~56 s |
| `H0358-r12-trial-20261119T131243` | 13:23:10 | 13:23:57 | 5/5 | 5 `shot_id` (1000) | ~47 s |

- **Hoàn thành 20/20**, 8 Send, 0 ảnh thừa, 0 ảnh bị loại, cầu dao `closed`. Khoảng nghỉ 60 s ±25% (45–75 s) nay rơi đúng vào giữa hai job; lần 2 (đếm từ lúc Send) gần như không nghỉ.
- 20 file JPEG 768×1376, 78 147–244 003 byte, 20 SHA-256 khác nhau. Chrome của module lúc kết thúc mở 13:21:21 UTC, 3 s sau khi job 3 xong (khởi động lại trước khoảng nghỉ, đúng thiết kế). Chrome công cụ cũ (PID 31972) không bị đụng.
- Kết luận: điều kiện chạy thật (job liền nhau) đạt.

## Thử thật nâng 2K (FLW-8, Task 17, 2026-11-19)

Bắp Đại Ca đồng ý tốn hạn mức cho 1 ảnh. Chép `H0358\02_images\round_12\image_TC06.jpg` thành `H0358\02_images\approved\image_1.jpg` (thư mục `approved\` chưa có trước đó, tạo cho lần thử này), rồi gọi `POST /flow/upscale {"sku":"H0358","files":["image_1.jpg"]}` qua host_bridge đang chạy.

- `200` sau **26,2 s**: `upscaled`, `02_images/approved/2k/image_1.jpg`, **1536×2752**, JPEG, 1 679 338 byte (ảnh gốc 768×1376, 78 648 byte). Bấm "2K / Upscaled" phát sự kiện tải file của trình duyệt như code chờ.
- Gọi lại ngay: `200` sau 81 ms, `skipped_fresh`, không đụng Flow.
- `/health` sau đó `idle`; cầu dao `closed`.
- Chất lượng ảnh 2K: gửi Bắp Đại Ca xem cùng ảnh gốc.
- Thư mục thử `H0358\02_images\approved\` (1 ảnh gốc + `2k\`) vẫn nằm trên đĩa dữ liệu, ngoài repo; cần dọn trước khi duyệt vòng thật ở P3.

## NOUP Task 1 (2026-12-12, lượt `H0358-r13-trial-20261211T170710`): Nano Banana 3 cho ảnh 2048×2048
Chạy qua `flow-trial.ts` (luồng chính `POST /flow/jobs`, `flowMode` `agent`, `agentBatchSize` 3), SKU H0358, Project `H0358` có sẵn, 1 cảnh `N1`, 1:1, x1, **model "Nano Banana 3"** truyền trong job (chưa đổi `settings.flow_model`), 1 ảnh tham chiếu `Chi tiết_02.jpeg`. Bắp Đại Ca đồng ý gửi.
- **1 lần Send**, job xong sau khoảng 80 giây (`durationMs` 70176), `completed 1/1`, cầu dao không mở, không lỗi menu model.
- Ảnh `02_images/round_13/image_N1.png`: **PNG 2048×2048** (RGB), 3,6 MB. Đạt `NOUP-1` và `NOUP-2`.
- Ảnh có **dấu sao** ở góc dưới phải đúng vị trí mặt nạ 2048 (bộ phát hiện nháp: dấu sao 3,50→1,12, viên "AI" không khớp). Số liệu cho spec `WMK`.
- `round_13` của H0358 là dữ liệu thử.

## NOUP: bỏ nâng 2K (2026-12-12)
- Model là `Nano Banana 3` (`settings.flow_model`), ảnh ra **2048×2048** sẵn. Sau khi Bắp Đại Ca bấm Duyệt, bộ `approved\` là bản cuối: không gọi Flow, không tạo `approved\2k\`, không có tin "đang nâng 2K". Mọi bước sau (mẫu trả lời Pancake, bài, quảng cáo) đọc `approved\`.
- `POST /flow/upscale` đã gỡ (trả `404`). SKU cũ giữ nguyên `approved\2k\` (không xoá, không sửa, không ai ghi thêm); việc dùng lại SKU cũ đọc `approved\` như SKU mới.
- Tin duyệt ảnh có dòng "⚠️ Ảnh N chỉ 1024×1024 (cần 2048)…" khi một ảnh nhỏ hơn 2048: nghĩa là Flow đã trả ảnh model cũ. Kiểm `settings.flow_model` và giao diện Flow.
- Lùi lại: nếu Flow bỏ Nano Banana 3, đổi `settings.flow_model` về "Nano Banana 2.1" (ảnh 1024; dấu watermark đã có mặt nạ 1024). Bước nâng 2K không còn trong mã; muốn có lại, lấy từ lịch sử git trước commit `90f76e1`.

## NOUP-12: giới hạn dung lượng của các bước dùng ảnh 2048 (kiểm 2026-12-12)
Ảnh Nano Banana 3 là PNG 2048×2048, khoảng 3,6–5,5 MB một ảnh (bộ 6 ảnh khoảng 22–33 MB). Kiểm theo mã và workflow, chưa chạy thật các bước sau:
- **Chấm điểm Gemini:** vượt trần 18.000.000 byte nếu gửi cả bộ một lần. Đã xử lý bằng chấm theo lượt 3 ảnh (`/logic/score-batches`, workflow `image_score_batch`). Trần tính theo byte thô; giới hạn thật của Gemini với dạng base64 (to hơn khoảng một phần ba) **chưa kiểm**. Lượt vượt ngân sách tự giảm số ảnh.
- **Album Telegram (tin duyệt):** `host_bridge/src/routes/telegram.ts` chặn tổng album ở 45 MB (`MAX_MEDIA_GROUP_BYTES`). 6 ảnh × 5,5 MB = 33 MB: đạt. **8 ảnh khoảng 44 MB sát trần, 9–10 ảnh vượt** và bị từ chối bằng thông báo tiếng Việt. Giới hạn của Telegram cho một ảnh gửi dạng photo là 10 MB và tổng hai cạnh không quá 10.000 px (2048 + 2048 đạt); Telegram nén lại khi hiển thị, nên ảnh người duyệt thấy không phải bản 2048 gốc.
- **Pancake (tải 5–6 ảnh lên kho mẫu):** `pancake_quick_reply` đọc **từng ảnh một** qua `/files/read-images` (trần mặc định 12 MB mỗi lần gọi), nên mỗi ảnh 5,5 MB đạt phía host_bridge. Giới hạn dung lượng một file của `POST /pages/<PID>/contents` của Pancake **chưa rõ**: không có tài liệu, chưa tải thử ảnh 2048. Cần thử một lần ở cổng thật Pancake; nếu bị từ chối, hệ thống đã dừng không tự tạo URL (P4) và `/retry` được.
- **Meta (bài và quảng cáo):** không workflow Meta nào đọc `approved\`; bài chỉ đăng video, quảng cáo dùng lại bài. Không có giới hạn dung lượng ảnh nào tác động.
- **Rủi ro còn lại:** hai lần gọi Gemini mỗi vòng thay vì một (chậm hơn và tốn lượt khóa hơn). Execute Workflow chế độ "each" đã chạy thật ở H0422 (3 lượt, gộp đủ 6 ảnh).

## NOUP Task 11: chạy thật `/retry H0422 images 02` (2026-12-12)
- Lần 1 lỗi "Không đọc được dung lượng ảnh tham chiếu": host_bridge đang chạy bản trước Task 8/9 (không trả `bytes`). **Bài học triển khai: đẩy workflow lên n8n xong phải khởi động lại host_bridge nếu route đổi.**
- Lần 2 và 3 lỗi "Telegram không trả lời" (60 s rồi 240 s) ở album 33 MB. Nguyên nhân: đường **IPv6** từ máy tới `api.telegram.org` chậm (3 MB: 31 s mặc định, 2,3 s khi ép IPv4; curl 68 KB/s với IPv6, 810 KB/s với IPv4). Máy chạy Cloudflare WARP và Tailscale; chưa tắt từng cái để xác định cái nào gây ra. Đã sửa: `server.ts` đặt `setDefaultResultOrder("ipv4first")`. Nếu album lại chậm: đo lại bằng hai lệnh curl `-4` và `-6` trên cùng file.
- Lần 4 đạt: chấm điểm theo lượt cho đủ 6 ảnh, tin duyệt có điểm cả 6 ảnh, không cảnh báo "chỉ 1024". Bắp Đại Ca bấm Duyệt: tin "✅ Bộ ảnh 02 … đã duyệt (6 ảnh trong 02_images\set_02\approved\)", không có tin nâng 2K.
- Đã kiểm trên đĩa: `approved\` có 6 PNG đều **2048×2048** (5,4–6,1 MB), không có thư mục `2k`, log host_bridge ngày 2026-12-12 không có dòng `upscale` nào. Đạt `NOUP-4`, `NOUP-7`, `NOUP-11`.
- Chưa kiểm: tải ảnh 2048 lên Pancake (giới hạn dung lượng của Pancake chưa rõ); giới hạn base64 của Gemini (các lượt đều qua nên chưa gặp).
- Điểm AI lần này: 5/6 ảnh "CẦN XEM" (hình mờ, áo len); là chất lượng ảnh, không liên quan việc chấm theo lượt.

## Thử độ dài prompt (2026-12-17): ngưỡng 480 ký tự/cảnh và 2.800 ký tự/lô chưa từng đo

**Kết quả 2026-12-18 (H0398T vòng 97–100, mỗi lô một cảnh, Nano Banana 2.1, JSON):** cả 4 mức đều 1/1 ảnh, không `unusual`, chờ 24,8–29,1 giây sau Send: 576, 873, 1.277 và 1.870 ký tự cả tin. Ảnh của mức 1.277 và 1.870 có đủ chi tiết ở nửa sau câu (ghế gỗ có khăn lanh bên trái, gương tròn viền đen bên phải, cổ tay trống). Bắp Đại Ca chọn tăng: `MAX_SHOT_LINE_CHARS` 480 → 850, `PROMPT_EN_MAX_CHARS` 330 → 450, giữ `MAX_AGENT_BATCH_CHARS` 2.800 (3 × 850 + tiêu đề vẫn dưới). Chưa thử: lô 3 cảnh dài, độ ổn định qua nhiều lượt.

Mục đích: biết Flow Agent nhận được dòng cảnh dài tới đâu trước khi có cảnh báo hay ảnh hỏng, để quyết định có nâng `MAX_SHOT_LINE_CHARS` / `MAX_AGENT_BATCH_CHARS` hay không. Mã chạy thật (`src/flow/agent/prompt.ts`) **không đổi** giá trị: script thử có khoá `limits` (chỉ trong file thử) để nâng trần cho riêng lượt thử.

- File thử: `host_bridge/scripts/flow-length-trial.json`: 4 lô, mỗi lô **một cảnh** (một lần Send) cho SKU `H0398T`, vòng 97 đến 100, cùng ba ảnh tham chiếu, cùng nội dung tả cảnh (túi hồng, người mẫu, sảnh nhà) kéo dài dần. Độ dài cả tin gửi Agent (đầu lô cộng dòng cảnh): `LEN400` 576, `LEN700` 873, `LEN1100` 1.277, `LEN1700` 1.870 ký tự. Dòng cảnh riêng: khoảng 450, 750, 1.150, 1.750.
- Chạy từ gốc repo, host_bridge **không** có job đang chạy (`/health` báo `flow.state` là `idle`), Chrome Flow đã đăng nhập:
  `npx --prefix host_bridge tsx host_bridge/scripts/flow-agent-trial.ts host_bridge/scripts/flow-length-trial.json`
- Script dừng ở lô đầu tiên không lưu đủ ảnh hoặc gặp cảnh báo bất thường, nên mức sau không chạy. Xem kết quả ở `D:\camflow\sku\H0398T\02_images\round_97` … `round_100` (`agent_trial.json`: `promptChars`, `imagesSaved`, `unusual`).
- Đọc kết quả: mức cao nhất mà `imagesSaved = 1`, không `unusual`, không đứng chờ quá 150 giây, và ảnh còn giống ý tả (không bỏ nửa sau câu) là ngưỡng an toàn. Đặt hằng số thấp hơn ngưỡng đó một mức.
- Cầu dao: nếu Flow phản ứng bất thường, cầu dao có thể mở; chỉ Bắp Đại Ca mở lại bằng `/resume_flow`.
