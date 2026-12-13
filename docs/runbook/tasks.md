# Runbook: task độc lập theo lượt (TSK-1)

Một SKU có thể chạy nhiều task, mỗi task một lượt `NN`: bộ ảnh mới (`/images`), bài mới (`/write`), đăng lại hoặc đăng bài mới (`/post`). Lượt 01 là luồng mặc định sau `/intake`. Spec: `docs/specs/2026-11-18-mini-mvp.md` (TSK-1, IMG-3, IMG-4, TXT-3, LCH-2). Plan: `docs/plans/2026-12-02-independent-tasks-plan.md`.

## Lệnh
| Lệnh | Việc | Thư mục / khóa |
| --- | --- | --- |
| `/images SKU [ý tưởng]` | Bộ ảnh mới, không dựa bộ cũ; bỏ trống ý tưởng thì AI tự phân tích | `02_images/set_NN/` |
| `/write SKU [ý tưởng]` | Bài mới, rồi dịch Khmer | `03_content/post_NN/` |
| `/post SKU [fanpage]` | Chọn bài (đã dịch và đạt `checks.json`), chọn video trong `video\`, chọn Đăng ngay / Đăng ngày hôm sau | khóa `SKU:fanpage:video_upload:NN`, `SKU:fanpage:post:NN` |
| `/ads SKU` | Chọn một bài đã đăng (khi chạy thử có cả ô chạy thử), chọn Camp chạy ngay / Camp 0:05 ngày mai; tới ô camp `launch_runner` chạy `meta_ads`; không đổi `skus.status` (ADS-2) | ô camp `kind = ads`, khóa `SKU:fanpage:adset:NN`, `SKU:fanpage:ad:NN` |
| `/prompt SKU [n]` hoặc nút **Lấy prompt** | Lấy prompt của ảnh n hoặc cả bộ | — |
| `/status SKU` | Trạng thái SKU và từng task | — |
| `/retry SKU <type> NN` | Chạy lại đúng task đó từ bước lỗi | — |
| Nút **Huỷ** trên mỗi lần duyệt | Hỏi lại một lần (**Huỷ hẳn** / **Quay lại**), rồi đóng task là `cancelled` | — |

- Cùng loại task trên cùng SKU thì xếp hàng; khác loại chạy song song.
- Lỗi mang thẻ `[task=SKU-type-NN]` chỉ chặn task đó, không chặn SKU.
- Chống trùng tính theo lượt: lượt 01 (P5) giữ khóa cũ không có `NN`, nên Reel đã đăng không bao giờ bị đăng lại; dòng `DRY_RUN` không chặn lượt thật.
- Duyệt ảnh mở tới `max_image_rounds = 10` vòng; từ vòng 3 có dòng nhắc.

## Kết quả cổng chạy thử (Task 11), 2026-12-03
`meta_dry_run = true`, `pancake_dry_run = true` suốt cổng.

| Phép kiểm | Cách làm | Kết quả |
| --- | --- | --- |
| Duyệt ảnh mở vòng, lấy prompt, Huỷ | H0372 lượt 01: làm lại tới vòng 9, bấm Lấy prompt, Huỷ → Quay lại, rồi duyệt | Đạt: dòng nhắc từ vòng 3; prompt trả về và bàn phím được gửi lại; Quay lại giữ nguyên lần duyệt; duyệt xong có ảnh 2K; `H0372-images-01` done → `write-01` → `post-01` chờ video |
| Bộ ảnh mới | `/images GF393` | Đạt: `GF393-images-02`, `02_images/set_02/` duyệt + 2K (6 ảnh); bộ 01 không bị đụng (file còn ngày 25/11); SKU vẫn `launching` |
| Bài mới | `/write GF393`, chọn bài, dịch Khmer | Đạt sau 2 lần sửa (xem dưới): `post_02/post_km.txt`, 2 câu trả lời nhanh, `checks.json` ok |
| Đăng bài mới kèm video | `/retry GF393 post 02` → Bài 02, `GF393_04.mp4`, Đăng ngay | Đạt: `dry_run_20261203_081501_run_02.json` đúng `post_02/post_km.txt`, đúng video và Page SteelMan; khóa `…:02` = `DRY_RUN`; ô 8:15 `dry_run`; task done |
| Lượt thứ hai cùng SKU | `/post GF393` → Bài 02, `GF393_04.mp4`, Đăng ngay | Đạt: `dry_run_20261203_083001_run_03.json`, khóa `…:03` mới (`create`), không bị khóa của lượt 02 chặn; ô 8:30 `dry_run`; task done |
| Không đụng lượt 01 | Bảng `post_history`, `outbound_actions`, `schedule_slots` | Đạt: Reel `2202886183639873` vẫn là bài duy nhất trong `post_history`; dòng lượt 01 giữ nguyên; ô 27/11 vẫn `used`; GF393 vẫn `launching` |

**Lệch so với plan (Bắp Đại Ca chấp nhận đóng cổng 2026-12-03):**
- Lượt 03 dùng lại Bài 02, không phải Bài 01: chưa chạy thật trường hợp đăng lại bài cũ 01. Luật chọn bài dùng chung cho mọi số bài và có test đơn vị.
- Cả hai lượt dùng cùng `GF393_04.mp4`: `GF393_03.mp4` hỏng (thiếu `moov`), không có video thứ hai dùng được.
- Chưa thấy chạy thật cảnh "một task `blocked` không chặn task khác" (có test đơn vị); chưa gõ `/status GF393` trong cổng.

## Kết quả cổng Huỷ hẳn (Task 13, TSK-2), 2026-12-03
`/inspect` thấy TSK-2 có code nhưng chưa có task trong plan và cổng Task 11 chỉ thử Huỷ → Quay lại; Bắp Đại Ca chọn chạy thật một lần.

| Phép kiểm | Cách làm | Kết quả |
| --- | --- | --- |
| Huỷ hẳn một task lượt `NN ≥ 02` | `/write GF393` → tin chọn bài 03 → Huỷ → Huỷ hẳn | Đạt: bot báo "Đã huỷ bài 03 … task đóng hẳn"; `GF393-write-03` = `cancelled` (bước `content_review`, lý do ghi rõ); approval `content_post_03` đã trả lời; `post_03/` chỉ có `round_1/drafts.json` (không vòng mới, không dịch Khmer); `content_writing` kết thúc `success` |
| `/retry` không chạy lại | `/retry GF393 write 03` | Đạt: "Task write 03 của GF393 đang ở trạng thái cancelled, chỉ /retry khi đang blocked." |
| `/status` không coi là kẹt | `/status GF393` | Đạt: "5 task (4 xong, 1 đã hủy)", "Bài 03: đã hủy" |
| Luồng chính không bị đụng | Bảng `skus`, các task khác | Đạt: GF393 vẫn `launching`; images-02, write-02, post-02, post-03 giữ nguyên |

**Chưa kiểm ở cổng này:** Huỷ hẳn trên luồng mặc định (lượt 01, `skus.status = cancelled`); có test đơn vị.

## Lỗi gặp trong cổng và cách đã sửa
| Lỗi | Nguyên nhân | Sửa |
| --- | --- | --- |
| `validate-ai` hết 30 giây, yêu cầu không tới host_bridge | Socket cũ giữa n8n (Docker) và host_bridge | Keep-alive của host_bridge 65 giây (9062c9d) |
| Chữ "đồng hành" bị coi là tiền | `đồng` là từ thường | Chỉ tính `đồng/đô/đ/k` ngay sau số (27754ef) |
| Bản Khmer có chữ Thái, "ạ" sau tên, từ hỏng `ាបera` | Ban đêm model chính quá tải, rơi xuống `flash-lite` | Thêm ví dụ vào prompt dịch; chặn chữ Latin dính chữ Khmer `KHMER_LATIN_MIXED` (3c3e7b7). Nên dịch ban ngày |
| `/post` không hỏi chọn bài | `task_track` trả 0 item nên node sau không chạy | `alwaysOutputData` cho hai lời gọi `task_track` có node phía sau (070cd0b) |
| `/post` báo không có bài nào đăng được | n8n 3.2.2 đổi `a[k]?.b` thành `a.k` trong biểu thức | Dùng `.at(k)`; test cấm dạng này trong mọi biểu thức (8af28f7) |

## Bài học về luật ảnh
Luật sáng tạo nằm ở `sop/image_rules.md`, `sop/prompts/image_script.md`, `sop/prompts/score_images.md` và bảng `scenes` (đọc lại mỗi lượt, không viết cứng). Code chỉ giữ phép kiểm cứng (dạng JSON, bối cảnh hợp lệ, dòng prompt ≤ 480 ký tự, không số, không tiền). Các chỉnh 2026-12-02/03 do Bắp Đại Ca duyệt:
- Người mẫu: một người, trẻ, mảnh mai, nét Khmer, da trắng sứ sáng ấm tự nhiên, giới tính theo `brief.gender`, trang phục hiện đại.
- Khí hậu nhiệt đới, không mùa đông; lễ hội Campuchia.
- Bối cảnh đời thật, không studio, không lookbook; nền đơn giản, ít chi tiết, ít cây; không người khác; sản phẩm là trung tâm.
- Câu tiếng Anh bắt buộc chép vào prompt nằm trong `sop/image_rules.md`; prompt nhắm khoảng 300, tối đa 360 ký tự.
- Bảng `scenes`: tắt các cảnh đông người, chợ, studio; thêm `travel_spot`, `home_entry`.

## Kết quả cổng bài viết AIDA và nút Sửa (Task 8, TXT-1, TXT-4), 2026-12-11
SKU H0422 (HomeHub), `/write`, chỉ viết bài, không đăng. `meta_dry_run = true`. Đã đẩy `content_writing` và `khmer_translation` lên n8n, khởi động lại host_bridge (một lần sau Task 7, một lần sau Task 9), thêm dòng `settings.write_max_images = 3`.

| Phép kiểm | Cách làm | Kết quả |
| --- | --- | --- |
| 3 bài AIDA, 3 góc hook | `/write H0422` (bài 02, bài 03, hai vòng) | Đạt: kiểu `aida_curiosity`, `aida_pain`, `aida_result` ở cả 3 lượt `drafts.json`; mỗi bài nêu chi tiết thấy được trên ảnh (phễu kèn, vỏ vân gỗ, núm xoay mạ vàng, ăng ten kéo dài, đĩa than). Bắp Đại Ca đánh giá bài sát sản phẩm hơn trước (lời Bắp Đại Ca, 2026-12-11) |
| Ảnh vào bước viết | Nhật ký host_bridge | Đạt: `/files/read-images` của H0422 trước lời gọi Gemini viết nháp (3 lần trong ngày) |
| Nút Sửa, bài dán được nhận | Dán bài ghép (lần đầu bị dán lặp ba lần) | Đạt: `/logic/check-user-post` trả `ok` kèm cảnh báo; `post_02/post_vi.txt` là bài dán; 2 tin mẫu viết theo bài dán; Khmer qua KM-2; `post_02/checks.json` có `post_source: user` và 5 cảnh báo; tin xong liệt kê cảnh báo |
| Bài dán dài hơn 420 ký tự (amend lần hai) | Dán bài dài hơn 420 ký tự sau khi khởi động lại host_bridge (11:49) | Đạt theo xác nhận của Bắp Đại Ca ("đạt"); bài bị chặn không tạo file (khớp: không có thư mục mới ngoài `post_02`, `post_03`); `check-user-post` trả 200 nên log không có dấu hiệu riêng. Giá và link chưa thử riêng trên Telegram, đã có test đơn vị và test route |
| Bài do AI chọn không bị ảnh hưởng | `post_03` chọn bài nháp | Đạt: `post_03/checks.json` ghi `post_source: ai`, không có cảnh báo |

**Lệch và việc còn lại**
- `post_02` của H0422 là bài dán lặp ba lần (753 ký tự), lưu trước khi có luật chặn quá 420 ký tự; là dữ liệu thử, không đăng.
- Bài dán ghi trước tiên chưa thử riêng: chặn giá, link, tên shop trên Telegram (chỉ có test).
- `/retry <SKU> write NN` lúc đang dịch Khmer không mang nguồn bài, nên `checks.json` ghi `post_source: ai` cho bài do Bắp Đại Ca sửa (đã sửa 2026-12-12, xem cuối trang).
- Tên shop bị chặn lấy từ `display_name`, `name`, `shop_name`, `shop_name_km` của fanpage: bài dán có đúng chữ tên trang (ví dụ "HomeHub") bị chặn.

## Kết quả cổng chọn ảnh và image_facts (Task 11, INT-2, INT-4, INT-5, TXT-1, TXT-2, KM-1, TXT-4), 2026-12-11

SKU thử: **H0421** (cốc khuấy đa năng, `inbox` có 11 ảnh JPG/JPEG, 5 ảnh PNG 2K tải từ Flow, 2 video). Workflow `sku_intake` và `content_writing` đẩy lên n8n, host_bridge khởi động lại lúc flow `idle`; `meta_dry_run` và `pancake_dry_run` vẫn `false`.

| Bước | Cách làm | Kết quả |
|---|---|---|
| Chọn ảnh (INT-4) | `/intake H0421` | Đạt: `reference_images` là `主图/主图_03.jpg` và `主图/主图_04.jpg`; `analysis_images` gồm 4 ảnh JPG; không ảnh PNG nào được dùng |
| Đọc chữ trên ảnh (INT-5) | Bảng Xác nhận | Đạt: 4 mục, mỗi mục kèm ảnh nguồn `描述图/描述图_13.jpeg`: nhựa ABS, 1L, TYPE-C, 160*125*150mm. Đối chiếu bằng mắt với bảng thông số trên ảnh: đúng cả 4, không bịa, không giá/tên shop/số model. Sót: chức năng "khuấy/lọc/rửa" (không phải con số) |
| Xác nhận | Bấm Xác nhận | Đạt: `brief.json` có `image_facts` với `source: user`, `image_fact_sources` vẫn `source: ai` |
| Viết bài (TXT-1) | `/write H0421` | Đạt: 3 bài AIDA đủ 3 góc hook; bài dùng "TYPE-C", "nhựa ABS", "1L" mà không bị chặn số |
| Bài dán có số lạ (TXT-4) | Sửa, dán bài có "Giao hàng trong 3 ngày" | Đạt: bot chặn, nêu số lạ "3" và hỏi lại ngay |
| Bài dán hợp lệ | Sửa, dán bài có "1L" | Đạt: nhận bài; `post_02/checks.json` `post_source: user`, không cảnh báo khung |
| Mẫu `/H0421` (TXT-2) | Tự động sau khi nhận bài | Đạt: tin giới thiệu nêu "1L" và "nhựa ABS", có câu kiểm hàng; tin giá chỉ có `{PRICE}`, không chữ số |
| Khmer (KM-1) | Tự động | Đạt: qua KM-2 cho `homehub`; bản Khmer giữ "1L", kết thúc `(H0421)` |

**Lệch và việc còn lại**
- Luật số theo từng con số: bài AI viết "Nhấn nhẹ **1** nút" lọt kiểm vì "1" nằm trong "1L" của `image_facts`. Câu đúng sự thật, nhưng cơ chế cho lọt cả "giao trong 1 ngày". Muốn chặt hơn cần đổi riêng (chỉ nhận số đi kèm cụm đơn vị của thông số).
- Bài dán giữ nguyên khoảng trắng đầu dòng và dòng chỉ có dấu cách (`post_vi.txt` có `  🥚` và một dòng trống chứa dấu cách); `check-user-post` chỉ bỏ khoảng trắng đầu và cuối cả bài. Nên làm sạch từng dòng ở một lần sửa riêng.
- `analysis_images` có 4 ảnh, ít hơn mục tiêu 5–6 của spec (schema cho phép 2–6).
- Thời gian bước phân tích chưa đo: log n8n không có dòng `analyze_product` cho H0421. Task 1 đã đo 28–37 giây cho 10 ảnh.
- Sau Xác nhận, Flow thật chạy và Bắp Đại Ca đã duyệt bộ ảnh vòng 1 (nâng 2K), nên H0421 không còn là SKU thử khô.
- Đã sửa 2026-12-12: `/retry <SKU> write NN` lúc dịch Khmer giữ `post_source` và `user_warnings` từ `input` của task (nhánh `fix/retry-keeps-post-source`). Task chưa có hai khóa này (viết trước bản sửa) vẫn ra `ai`; chưa thử thật trên Telegram.

## Kết quả cổng cụm số của image_facts (Task 15, INT-5, TXT-1, TXT-2, KM-1, TXT-4), 2026-12-11

SKU thử: **H0421** (`image_facts` đã xác nhận: nhựa ABS, 1L, TYPE-C, 160*125*150mm). Đẩy lại `sku_intake`, `content_writing`, `khmer_translation` lên n8n và khởi động lại host_bridge lúc flow `idle` (có cả bản sửa `efeb6c0`, fallback `pick_source` cho SKU cũ).

| Phép thử | Cách làm | Kết quả |
|---|---|---|
| Số rời lấy từ cụm | Sửa, dán bài có "Nhấn nhẹ **1** nút" (fact có "1L") | Đạt: bị chặn, nêu số "1" |
| Số rời lấy từ bộ kích thước | Dán bài có "Thân ca **cao 22cm**" | Đạt: bị chặn, nêu số "22" |
| Cụm số nguyên | Dán bài có "Ca **dung tích 1L**" | Đạt: nhận bài; `post_03/checks.json` `post_source: user`, cảnh báo khung duy nhất là 328 ký tự (vượt 280, cho phép tới 420) |
| Mẫu `/SKU` | Tự động | Đạt: tin giới thiệu nêu "dung tích 1L" đúng cụm, không chữ số rời, có câu kiểm hàng; tin giá chỉ có `{PRICE}` (`$15` sau khi điền) |
| Khmer | Tự động | Đạt: qua KM-2; bài và tin giới thiệu giữ "1L", "TYPE-C", "ABS" bằng chữ Latin, bài kết thúc `(H0421)` |

**Lệch và việc còn lại**
- Thông báo chặn số còn nói chung ("con số không nằm trong đoạn khuyến mãi hay thông tin sản phẩm do người bán ghi: 1"), chưa giải thích luật cụm số. Nên đổi thành "số 1 chỉ được viết nguyên cụm như `1L`" ở một lần sửa riêng.
- Bản Khmer chưa có người đọc tiếng Khmer kiểm; chỉ qua KM-2 (kiểm máy).
- Telegram inbox báo một lỗi mạng thoáng qua ngay sau khi khởi động lại (`TELEGRAM_NETWORK`, `consecutive_failures: 1`), bot vẫn trả lời bình thường sau đó.
- Còn mở: bảng Xác nhận có thể vượt 4096 ký tự; không có cách xoá hết `image_facts`; chưa đo thời gian phân tích với kho nặng (H0316 khoảng 13,9 MB); `/retry <SKU> write NN` ghi nhầm `post_source: ai`; bài dán giữ khoảng trắng đầu dòng.

**Số trần của `image_facts` (Task 16–17, amend lần ba)**: số không đơn vị đi cùng chữ đứng cạnh nó trong thông số (`3 món`, `bluetooth 5.4`). Chưa có cổng thật: H0421 không có số trần nào (1L, 160*125*150mm có đơn vị), nên luật này mới kiểm bằng test đơn vị (`logic-image-figures`, `logic-content-flow`, `logic-user-post`, `ai-quick-replies-schema`). Cần một SKU có thông số kiểu "Bộ gồm 3 món" hoặc "Bluetooth 5.4" (H0422 có "Bluetooth 5.4" và dải tần) để thử thật: dán bài "Kết nối 5.4 ổn định" (phải bị chặn) và "Bluetooth 5.4 ổn định" (phải được nhận). Bản Khmer không ghép chữ, chỉ đòi đúng nguyên số.

## Kết quả cổng công thức bài v3 (Task 21, TXT-5, INT-2, TXT-4), 2026-12-13

Làm trên H0393 (bài 04, `write_max_images` = 6) và SKU mới **H0394** (túi trống 3 sọc, `/intake` lúc 08:00, `/write` lúc 08:19 và 08:29). Lệch so với plan: Task 21 ghi "phân tích lại H0393", nhưng không có lệnh phân tích lại một SKU đã nhập, nên dùng SKU mới. `meta_dry_run`/`pancake_dry_run` không liên quan (chỉ viết bài, không đăng). `content_writing` (Task 14) và `sku_intake` (Task 23) đã đẩy lên n8n, host_bridge khởi động lại 17:47 ngày 12/12 và 08:5x ngày 13/12.

| Bước | Cách làm | Kết quả |
|---|---|---|
| Luồng `/intake` H0394 | Theo dõi log host_bridge | Đạt: từ `/intake` đến 3 nháp bài 01 mất khoảng 7 phút 20 giây, không lỗi HTTP. Phân tích 6 ảnh 15,5 giây; kịch bản ảnh 15,7 giây; Flow sinh ảnh khoảng 2,5 phút; gỡ watermark 8 giây; chấm ảnh 12 giây; ghi chú vòng 15 giây; viết 3 nháp 11,6 giây, qua kiểm khung ngay lần đầu |
| `selling_points` (INT-2) | Đọc `01_analysis/brief.json` | Đạt một phần: 6 câu (trước tối đa 5), mỗi câu một tính năng thật (ngăn khóa kéo hai bên hông, dây đeo bản rộng có khóa điều chỉnh, quai kéo bọc da); hai câu đầu còn chung ("độc đáo", "thu hút"); không có số đếm vì ảnh không in số |
| Bài 04 của H0393 | `write_max_images` = 6 | Lệch: bước viết chỉ nhận 5 ảnh (ảnh phân tích của H0393 là 5 ảnh, trong 20 ảnh nguồn); bài thiếu "4 đinh tán", "3 kiểu đeo"; dòng 2 là lời khen rỗng. Dẫn tới Task 17–19 (`selling_points` tối đa 12, prompt liệt kê mọi tính năng, dòng 2 cụ thể) |
| Bài 01 của H0394 | Bản trước Task 22 | Lệch: hai hook gần trùng, bài nỗi đau không có nỗi đau, dòng 2 còn lời chung, hook không có emoji (đã sửa ở Task 22) |
| Bài 02 của H0394 | Sau Task 22 | Đạt: ba hook khác nhau, bài nỗi đau nêu nỗi phiền thật ("Đồ đạc nhỏ cứ chui tọt xuống đáy túi khó tìm?"), dòng 2 cụ thể, hook có emoji. Còn lợi ích bịa nhẹ ("tai nghe", "lau sạch nhanh", "lòng sâu"), 6 emoji trên 6 dòng, 365–401 ký tự |
| Bài 03 của H0394 | Sau chỉnh "cô đọng 10%, 4–5 emoji" | Đạt: 325–353 ký tự (trung bình 340, giảm khoảng 12% so với 387), 5 dòng, đúng 5 emoji mỗi bài, ba hook khác loại, bài nỗi đau có nỗi phiền thật, dòng cuối mời nhận báo giá ưu đãi. Còn: dòng 2 bài 1 chung ("lạ mắt", "thu hút"), vài lợi ích không có trong dữ liệu ("đeo cả ngày vẫn thấy nhẹ nhàng", "săn đón liên tục"), tính năng còn lặp giữa các bài (dây đeo ở bài 1 và 3, khóa kéo ở bài 2 và 3) |
| Bảng xác nhận | Ảnh Bắp Đại Ca gửi lúc 08:01 | `selling_points` hiện một dòng ngăn bằng `|` nhưng lệnh Sửa tách theo dấu phẩy (cắt đôi câu có dấu phẩy); đã sửa ở Task 23: mỗi điểm một dòng, Sửa tách theo `|`; chưa thử Sửa thật trên Telegram |

**Lệch và việc còn lại**
- Bắp Đại Ca chưa nhận xét riêng bài 03 của H0394; các đánh giá trên là của MeoHuHong, chưa đối chiếu với túi thật. Chưa so với bài Gemini Bắp Đại Ca đã duyệt cho H0393.
- Bài vẫn có thể có lợi ích không có trong dữ liệu: luật "không bịa lợi ích" chỉ nằm trong prompt, code không chặn (theo quyết định chỉ chặn tiền).
- Độ dài chỉ là mục tiêu của prompt (320–360 ký tự); code chỉ chặn trên 450.
- Việc phân tích của H0393 vẫn là bản cũ (4 câu `selling_points`); chỉ SKU nhập mới hưởng Task 17–18.

