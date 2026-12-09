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
