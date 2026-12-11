# Ý tưởng: tối ưu quy trình và chất lượng từng khâu của miniMVP

- **Ngày:** 2026-12-11
- **Trạng thái:** `IDEA`. Đây chưa phải spec. Mỗi nhóm việc đi qua bộ kit trước khi làm: `/bap-amend` (đổi yêu cầu đã duyệt) hoặc `/bap-tweak` (chỉ SOP, chữ, cấu hình) → `/bap-plan` → `/bap-code`.
- **Người đề xuất:** Bắp Đại Ca. Phân tích: MeoHuHong.
- **Nhãn từng mục:** **Đã chốt** = Bắp Đại Ca đã quyết · **Đề xuất** = MeoHuHong đề xuất, chưa duyệt · **Chờ quyết** = cần Bắp Đại Ca trả lời · **Để sau** = ghi lại, chưa làm.

## 1. Hiện trạng (số liệu thật, 2026-12-03 → 2026-12-10)

| Chỉ số | Giá trị | Nguồn |
| --- | --- | --- |
| SKU đã nhập | 17 | bảng `skus` |
| Lên camp | 3 (H0414, H027, H0422) | `skus.status = live` |
| Huỷ | 9, trong đó 7 huỷ ở bước duyệt ảnh | `tasks.last_error` |
| Kẹt, chưa ai xử lý | 4: H0807, H0417 (Meta #10 Page token), H0376 (Pancake đọc cài đặt), H0701 (`/files/read-images` 422) | `tasks`, log host_bridge |
| Sửa bảng thông tin lúc nhập | 61 lượt / 17 SKU | `approvals.intake_info` |
| Nhanh nhất từ `/intake` tới camp | 39 phút (H0422) | `skus.created_at` → `launched_at` |
| Chọn bài | 8 lượt, trung vị 2 phút | `approvals.content` |

**Kết luận:** máy chạy đủ nhanh. Nút thắt là ảnh bị loại (chủ yếu do trang phục sai), SKU kẹt không ai biết, và chưa có vòng đo kết quả camp. Bài viết được chọn nhanh nhưng Bắp Đại Ca phải sửa tay nhiều và thấy bài chưa sát sản phẩm.

## 2. Khâu ảnh

### 2.1 Nguyên nhân lỗi trang phục (có bằng chứng)
- Câu bắt buộc trong prompt (`sop/image_rules.md:11`) là `chic outfit` / `smart casual`, không có chữ nào về mùa hè. `smart casual` thường kéo theo áo blazer; kịch bản lại hay thêm "cozy", "warm morning glow", "golden hour".
- Luật "trang phục mỏng nhẹ" (`image_rules.md:12`) chỉ có ở phần tiếng Việt, không vào câu tiếng Anh gửi Flow; prompt giới hạn 360 ký tự.
- AI chấm **đã bắt được** lỗi ("trang phục mùa đông / áo len": H0417 vòng 1–2, H0389 vòng 1–2) nhưng ảnh hỏng vẫn được gửi Bắp Đại Ca duyệt.
- Góp ý "đổi sang trang phục hè" không đổi được câu bắt buộc, nên vòng sau vẫn sai.
- Mâu thuẫn luật: "không chữ trên ảnh" làm mất chữ in trên chính sản phẩm (H0414 vòng 2: 5/6 ảnh mất `ELECTRIC SCISSORS`).

### 2.2 Việc cần làm
| # | Việc | Nhãn | Lệnh kit |
| --- | --- | --- | --- |
| A1 | Đổi câu bắt buộc thành câu có trang phục hè cụ thể (nữ: váy hoặc áo mỏng mùa hè; nam: áo sơ mi ngắn tay); thêm vào mọi prompt có người `tropical summer, no jacket, no sweater` | Đề xuất | `/bap-tweak` (SOP) |
| A2 | Sửa luật chữ: chữ, logo in trên **chính sản phẩm** thì giữ; chỉ cấm chữ, logo thêm vào ảnh | Đề xuất | `/bap-tweak` (SOP + prompt chấm) |
| A3 | Ảnh bị AI chấm trượt vì trang phục, nền, chữ: máy tự làm lại ảnh đó **một lần** trước khi gửi duyệt; vẫn trượt thì gửi kèm ghi chú | Đề xuất | `/bap-amend` (IMG-2) |
| A4 | Hỏi "có người mẫu không" ở bảng xác nhận lúc nhập, mặc định theo ngành hàng (điện tử, dụng cụ, gia dụng: không; thời trang, phụ kiện đeo: có) | Đề xuất | `/bap-amend` (INT-2, IMG-2) |
| A5 | Bỏ "làm lại cả bộ" làm mặc định: Bắp Đại Ca chọn ảnh giữ lại, chỉ ảnh còn lại được làm lại | Đề xuất | `/bap-amend` (IMG-2) |
| A6 | Học từ góp ý: mỗi tuần gom góp ý lặp lại (đã có 50 dòng `feedback`), đề xuất dòng SOP mới; chỉ ghi khi Bắp Đại Ca đồng ý (spec mục 9 đã có ý này) | Để sau | `/bap-amend` |

## 3. Khâu viết bài (việc 2, làm đầu tiên)

### 3.1 Bắp Đại Ca đã chốt (2026-12-11)
- Chỉ làm phần **bài đăng**. Không làm kịch bản video, phụ đề `.srt`, mẫu Pancake mới hay thêm bước dịch. Dịch Khmer, KM-2, 2 tin mẫu `/SKU` giữ nguyên.
- Vẫn **3 bài** để chọn. **Cả 3 bài theo AIDA** (Attention, Interest, Desire, Action), mỗi bài một **góc hook khác nhau** (phương án A).
- Giữ **18 chữ mỗi câu**, khung 150–280 ký tự, 4–6 dòng cho bài AI viết.
- Thêm nút **Sửa** ở bước chọn bài: Bắp Đại Ca dán **bài hoàn chỉnh** (thường ghép hook bài này với thân bài kia), hệ thống lưu bài đó làm bài được chọn để dịch và đăng.
- Bước viết phải **phân tích ảnh** để bài sát sản phẩm.

### 3.2 Nguyên nhân bài "không sát" sản phẩm
- `sop/prompts/write_drafts.md` chỉ nhận `brief_json` (3–5 điểm bán đã tóm tắt), **không nhận ảnh**, dù relay Gemini đã gửi được ảnh (bước phân tích đang dùng, `docs/contracts/ai_calls.md` mục 0).
- `sop/writing_rules.md:9-10` yêu cầu nói cảm giác thay vì tính năng và không chép cụm chữ của thông tin sản phẩm, nên bài bị kéo về câu chung. Ví dụ H0422: "Kiểu dáng giả gỗ sang trọng, đặt ở đâu cũng thành điểm nhấn đẹp" không có chi tiết riêng nào của loa kèn (núm vặn vàng, kèn, đĩa than).

### 3.3 Thiết kế đề xuất
| # | Việc | Nhãn |
| --- | --- | --- |
| W1 | Gửi **ảnh gốc** (`00_source`: 2–3 ảnh tham chiếu và thêm vài ảnh, tối đa khoảng 6, đã thu nhỏ) vào bước viết. Không dùng ảnh AI đã sinh vì có thể sai chi tiết | Đề xuất |
| W2 | Sửa luật viết: mỗi bài nêu **ít nhất 2 chi tiết thấy được trên ảnh** (hình dáng, chất liệu, bộ phận, cách dùng), nói kèm lợi ích. Giữ giọng cảm xúc nhưng bỏ ý "không nói tính năng" | Đề xuất |
| W3 | 3 bài AIDA: dòng 1 hook (A), dòng giữa I và D, dòng cuối mời nhắn tin (Action). Ba góc hook: tò mò, nỗi đau được giải, kết quả hoặc được khen. Bỏ 3 kiểu `feature` / `pain_solution` / `offer_message`; `scarcity` và `restock` chỉ dùng khi `product_info.txt` có dữ liệu thật | Đã chốt (AIDA, 3 bài) · Đề xuất (góc hook) |
| W4 | Nút **Sửa** trên tin chọn bài, cạnh Bài 1/2/3, Viết lại, Huỷ. Bấm → bot hỏi bài hoàn chỉnh → tin chữ kế tiếp là bài được chọn | Đã chốt |
| W5 | Kiểm bài Bắp Đại Ca sửa: **chặn cứng** giá, số tiền, ký hiệu tiền tệ, link, tên shop (TXT-1); **chỉ cảnh báo, vẫn cho đi tiếp**: độ dài, số dòng, số emoji, từ sáo rỗng, câu mở đầu trùng trong 60 ngày | Đề xuất |
| W6 | Mã `(SKU)` cuối bài: code tự thêm; nếu bài dán vào đã có thì bỏ để không lặp | Đề xuất |
| W7 | Sau khi sửa: 2 tin mẫu `/SKU` viết theo bài đã sửa; dịch Khmer bài đã sửa; KM-2 như cũ; `post_vi.txt` ghi bài đã sửa, đánh dấu nguồn `user` | Đề xuất |
| W8 | Bot gửi mỗi bài nháp thành tin chữ thuần để nhấn giữ và copy dễ trên điện thoại | Đề xuất |
| W9 | Học giọng: lưu bài Bắp Đại Ca sửa; đưa 3–5 bài sửa gần nhất (khác ngành) vào prompt làm bài mẫu, thay dần bài mẫu viết cứng trong SOP | Để sau (đợt 2 của việc 2) |

### 3.4 Lấy gì từ skill `ecom-cambodia`
- **Lấy:** cấu trúc AIDA; đọc mọi ảnh sản phẩm trước khi viết; mỗi dòng một ý, icon đầu dòng (đã có).
- **Không lấy:** 6 bài một lượt; kịch bản video, phụ đề, dịch riêng; `/pancake` báo giá và freeship (phạm luật "con số chỉ từ `product_info.txt`" và "không nhắc phí giao hàng"); FOMO tự do (khan hiếm giả); Storytelling dạng trải nghiệm khách (phản hồi giả); hashtag (chưa chốt, chiếm chỗ 280 ký tự).

## 4. Menu và quản lý công việc trên Telegram

| # | Việc | Nhãn |
| --- | --- | --- |
| M1 | Lệnh `/menu` dùng bàn phím nút bấm (không dùng Telegram Mini App vì cần HTTPS công khai) + `setMyCommands` để có nút Menu của Telegram | Đề xuất |
| M2 | **Sản phẩm → Thêm:** liệt kê thư mục đang có trong `inbox` để chọn, chạy `/intake` | Đề xuất |
| M3 | **Sản phẩm → Sửa:** đổi giá, khuyến mãi, fanpage, tuổi, giới tính sau khi nhập | Chờ quyết (mục 9) |
| M4 | **Sản phẩm → Danh sách:** SKU theo trạng thái, phân trang bằng nút, bấm một SKU thì xem `/status` | Đề xuất |
| M5 | **Việc → chọn SKU → chọn việc:** Tạo ảnh (`/images`), Viết bài (`/write`), Đăng (`/post`), Chạy camp (`/ads`), hoặc **Cả quy trình** (luồng mặc định). Mỗi việc chỉ làm đúng việc đó | Đề xuất |
| M6 | **Bảng việc:** đang chạy, chờ duyệt, xếp hàng, đã lên lịch (ô bài, ô camp trong `schedule_slots`), kẹt (kèm lệnh `/retry`). Gộp luôn `/today` của P8 Task 5 | Đề xuất |

Menu chỉ là lớp nút bấm phủ lên các lệnh đã có. Luật vẫn nằm ở `host_bridge/src/logic/` (hàm thuần, có test).

## 5. Vận hành và chống kẹt

| # | Việc | Nhãn |
| --- | --- | --- |
| O1 | Tin buổi sáng: SKU kẹt, lỗi gần nhất, lệnh gợi ý (`/retry H0417`), lượt duyệt chờ quá lâu | Đề xuất |
| O2 | Tự `/retry` một lần với lỗi thoáng qua (mạng, 5xx); lỗi quyền, cấu hình thì báo kèm hướng sửa | Đề xuất |
| O3 | Bật thử lại cho các node gửi Telegram (đã hỏng 2 lần ngày 2026-12-10) | Đề xuất |
| O4 | Kiểm trước khi chạy thật (preflight): cờ dry-run, quyền Page token, cấu hình Pancake của fanpage | Đề xuất |
| O5 | Ghi `sku`, `run`, `fanpage` vào mọi dòng log host_bridge (hiện phần lớn là `sku: null`) | Đề xuất |
| O6 | Công cụ vận hành có test thay cho sửa tay bằng API (đặt lại ô, mở lại task, xem dòng thời gian một SKU) | Đề xuất |
| O7 | `/retry` qua ngày tạo trùng nhóm, quảng cáo vì tên có `DDMMYY`: khi tra lại, dùng tên đã lưu ở lần đầu thay vì tính lại theo ngày hôm nay | Đề xuất (`/bap-diagnose` → `/bap-fix`) |
| O8 | Dọn tay: xoá nhóm `120250716633690173` và quảng cáo `120250716634470173` thừa trong camp `H0414 \| HOMEHUB \| Mess`; xử lý H0807, H0417 (`/retry` sau ADR 0011), H0376 (Pancake), H0701 (ảnh nguồn) | Việc của Bắp Đại Ca / từng `/bap-fix` |

## 6. Đo kết quả và vòng đời (P8, P9)

| # | Việc | Nhãn |
| --- | --- | --- |
| R1 | P8 Task 1–3: báo cáo ngày vào Google Sheet, `/win`, `/fail`, dọn rác. Cần M10 (mã Google Sheet báo cáo) | Đề xuất: làm ngay sau menu |
| R2 | Cảnh báo (không tự tắt, đúng AD-6): camp tiêu quá X mà 0 tin nhắn sau Y giờ; X, Y nằm trong `settings` do Bắp Đại Ca đặt | Đề xuất |
| R3 | P8 Task 5 (`/today`, lệnh vận hành) gộp vào M6 | Đề xuất |
| R4 | P8 Task 4 (lên lại mã win, thêm fanpage) và Task 6 (sao lưu tuần) | Để sau: khi có mã win đầu tiên |
| R5 | P9 (Notion) | Đề xuất **huỷ**: bảng việc M6 trên Telegram thay được |

## 7. Chất lượng Khmer

| # | Việc | Nhãn |
| --- | --- | --- |
| K1 | Chưa có người Campuchia duyệt (cổng P4) thì không dùng `flash-lite` cho bản dịch sẽ đăng thật: chờ model chính hoặc dịch ban ngày | Đề xuất |
| K2 | Cổng P4: người Campuchia đọc 5 bài, 5 mẫu (`docs/runbook/khmer-review.md`) | Việc của Bắp Đại Ca |
| K3 | Dịch ngược bản Khmer về tiếng Việt để tự kiểm | Để sau (Bắp Đại Ca loại khỏi việc 2) |
| K4 | Ghi rõ xưng hô Khmer trong prompt dịch (`អតិថិជន` hoặc `បង`) | Đề xuất (nhỏ, không thuộc việc 2) |

## 8. Làm việc theo bộ kit (ép quy trình bằng hook)

Bắp Đại Ca chọn **để nguyên hiện tại** (2026-12-11). Ghi lại để sau:
- Chặn `git commit` trực tiếp, chỉ cho qua `python .hooks/kit.py commit N`.
- Khoá sửa `host_bridge/`, `n8n/`, `docs/` khi không có lệnh `/bap-*` đang chạy; có lệnh mở khoá nhẹ.
- Chặn script ghi thẳng vào Data Tables ngoài các script có test trong `n8n/scripts/`.
- `stop_gate.py` kiểm đủ 5 dòng báo cáo và dòng "Model đã dùng".

## 9. Câu hỏi còn mở (hỏi lần lượt khi tới việc đó)

1. **M3 – sửa giá khi mẫu Pancake `/SKU` đã lên:** cập nhật mẫu Pancake (cần đường sửa mẫu, hiện chỉ có tạo), hay chỉ cho sửa trước khi đăng?
2. **W9 – học giọng từ bài đã sửa:** làm cùng việc 2 hay đợt sau?
3. **Hashtag cuối bài:** có dùng không?
4. **Cờ dry-run lệch nhau:** `meta_dry_run = true`, `pancake_dry_run = false`. Giữ hay đổi (chỉ Bắp Đại Ca đổi)?
5. **A4 – mặc định "có người mẫu" theo ngành hàng:** danh sách ngành nào có, ngành nào không.

## 10. Thứ tự thực hiện đề xuất

| Bước | Nhóm | Lệnh kit |
| --- | --- | --- |
| 1 | Việc 2: bài viết (W1–W8) | `/bap-amend` → `/bap-plan` → `/bap-code` |
| 2 | SOP ảnh (A1, A2) | `/bap-tweak` |
| 3 | Ảnh tự làm lại, câu hỏi người mẫu, chọn ảnh giữ (A3–A5) | `/bap-amend` → `/bap-plan` → `/bap-code` |
| 4 | Menu và bảng việc (M1–M6, gồm P8 Task 5) | `/bap-amend` → `/bap-plan` → `/bap-code` |
| 5 | Báo cáo, `/win`, `/fail`, cảnh báo chi tiêu (R1, R2) | `/bap-plan` (P8 thu nhỏ) → `/bap-code` |
| 6 | Vận hành (O1–O7), theo mức ưu tiên lúc đó | `/bap-diagnose`, `/bap-fix`, `/bap-amend` |
| 7 | Để sau: A6, W9, K3, R4, mục 8 | Khi Bắp Đại Ca mở lại |
