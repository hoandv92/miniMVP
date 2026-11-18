# Hợp đồng: lên sóng (Meta + Pancake)

**Quan trọng:** tài liệu này chỉ nêu *việc gì, theo thứ tự nào, với luật nào*. Tên endpoint, trường và giá trị enum chính xác của Meta Graph / Marketing API và Pancake API **phải tra lại ở tài liệu bản hiện hành** (Meta) hoặc từ lệnh mẫu của Bắp Đại Ca (Pancake). Kết quả tra ghi vào mục "Đã kiểm" cuối file, trong task contract check, trước khi viết workflow gọi thật. Không đoán.

## Thứ tự cho mỗi `(sku, fanpage)` khi tới ô giờ (LCH-1, ADS-1, PCK-1)
Mỗi bước theo quy tắc chống trùng trong `data_tables.md`. Lỗi ở bước nào thì dừng ở bước đó, SKU `blocked`; `/retry` chạy tiếp từ bước lỗi.

1. `video_upload`: tải video lên trang. File lớn có thể phải tải nhiều phần; chờ Meta xử lý xong.
2. `post`: đăng bài với nội dung `post_km` đã điền và kiểm. Lưu `post_id` vào `post_history` cùng câu mở đầu.
3. `message_template`: tìm mẫu tin nhắn tên = SKU trên trang; có thì dùng, chưa có thì tạo (lời chào + một nút câu hỏi mang SKU) (AD-3).
4. `campaign`: tìm camp theo tên `SKU | PAGE | Mess` trong tài khoản quảng cáo mặc định của fanpage; chưa có thì tạo.
5. `adset`: tên `SKU | PAGE | Mess | DDMMYY | SKU_NN` (`NN` = 01 cho lần đầu, tăng khi `/relaunch`). Ngân sách từ `budget_vnd` hoặc `settings.budget_vnd_default`, **qua `/logic/check-budget` với `budget_vnd_cap`**. Đối tượng và vị trí theo bảng mặc định.
6. `ad`: dùng chính bài đã đăng, nút Gửi tin nhắn, đích Messenger, mẫu tin nhắn ở bước 3.
7. `pancake_photos` + `pancake_quick_reply`: chỉ ở lần lên sóng đầu của SKU trên fanpage đó.
8. Ghi `launch.json` vào `04_launch\`, đổi `schedule_slots.state = used`, SKU `live`, báo Telegram.

Camp chạy ngay khi tạo (AD-4). Không đặt lịch trong trình quản lý quảng cáo.

## Thông số quảng cáo mặc định (spec cam-flow, mục 6.9)
| Thông số | Giá trị |
| --- | --- |
| Mục tiêu chiến dịch | Tương tác; đấu giá; ngân sách đặt ở nhóm quảng cáo |
| Mục tiêu hiệu quả | Tối đa khách hàng tiềm năng qua tin nhắn |
| Ngân sách | 222.222 ₫ mỗi ngày (theo múi giờ tài khoản quảng cáo) |
| Đối tượng | Campuchia, tuổi theo brief (mặc định 18–40), giới tính theo brief |
| Vị trí | Chọn tay: Facebook Feed và ba vị trí Reels; không Instagram |
| Giá thầu, phân bổ | Số lượng cao nhất; 7 ngày sau nhấp, 1 ngày sau xem |
| Tài khoản quảng cáo | Tài khoản mặc định của fanpage (`fanpages.json`) |

## Chế độ giả (`meta_dry_run`, `pancake_dry_run`)
Khi `true`: workflow chạy đủ các bước, nhưng thay lệnh gọi thật bằng việc ghi tham số định gửi vào `04_launch\dry_run_<thời điểm>.json`, đánh `outbound_actions.state = done` với `external_id = "DRY_RUN"`. Mặc định `true` cho tới khi Bắp Đại Ca xem file dry run và đồng ý.

## Pancake `/SKU` (PCK-1)
- Trước khi tạo: tìm mẫu có phím tắt = SKU trên fanpage. Có (dù do ai tạo) thì dừng, báo Telegram, **không ghi đè**.
- Phần 1: 5–6 ảnh đầu của `02_images\approved\`, tải lên kho ảnh Pancake trước.
- Phần 2: `intro_km`. Phần 3: `offer_km` đã điền.
- Gắn thẻ TEST. Sau khi đẩy, hệ thống không sửa mẫu nữa. Đổi thẻ khi win/failed là việc của Bắp Đại Ca trên Pancake.
- Không làm mẫu `/fbSKU`. Không đụng phím tắt một ký tự.

## Báo cáo (RPT-1)
- Lấy số liệu Meta của ngày hôm trước (đủ chốt) theo tên camp, cộng theo SKU trên mọi fanpage.
- Cột: Ngày, Tháng, Năm, Tên camp (= SKU), Số tiền chi tiêu (VND), Số tin nhắn, Số đơn, Số lượng. Ghi 6 cột đầu; **không bao giờ ghi** Số đơn, Số lượng.
- Kiểm dòng tiêu đề trước khi ghi; khác thì dừng và báo. Chỉ thêm dòng; khóa `report_row` = `SKU:date`.

## Đã kiểm (điền trong task contract check)
| Mục | Kết quả tra | Nguồn / ngày |
| --- | --- | --- |
| Múi giờ tài khoản quảng cáo | | |
| Tải video lên trang, chờ xử lý | | |
| Đăng bài kèm video | | |
| Tạo / tìm mẫu tin nhắn | | |
| Tạo camp, nhóm, quảng cáo dùng bài có sẵn, đích Messenger | | |
| Lấy số liệu theo ngày | | |
| Pancake: tìm phím tắt, tải ảnh, tạo mẫu, gắn thẻ | | |
