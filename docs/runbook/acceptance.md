# Nghiệm thu mini-MVP

Chạy sau P8, trên máy thật, với sản phẩm thật. Ghi kết quả từng dòng (ngày, người kiểm, ghi chú).

| Mã | Cách kiểm | Đạt khi | Kết quả |
| --- | --- | --- | --- |
| MINI-1 | Một ngày đưa 10 SKU từ `inbox` tới camp đang chạy | Chỉ thao tác qua Telegram; không sửa Data Tables bằng tay | |
| MINI-2 | Ngắt mạng giữa lúc đăng bài và giữa lúc tạo camp ở 2 SKU, bật lại, `/retry` | Mỗi SKU mỗi fanpage đúng một bài, một camp, một nhóm | |
| MINI-3 | Đọc 30 bài và mẫu bản Khmer (nhân viên Campuchia), so với `product_info.txt` | Giá, SKU, tên shop đúng; không số nào do AI thêm | |
| MINI-4 | Cố ý gây lỗi ở từng bước (tắt host_bridge, sai credential, đóng Chrome) | Dừng đúng bước, báo Telegram, `/retry` không lặp bước đã xong | |
| MINI-5 | 7 ngày báo cáo liền | Đúng mẫu 8 cột, không trùng dòng, 2 cột nhân viên nhập luôn trống | |
| MINI-6 | Dựng lại n8n trên máy khác từ bản sao lưu Google Drive theo `restore.md` | Workflow, Data Tables, `sop/` về đủ; không bài/camp nào bị tạo lại | |

## Intake hỏi đáp (INT-3)
Kiểm trên Telegram với một SKU đang nằm trong `inbox`. Ghi kết quả vào cột tương ứng ở trên hoặc ghi chú ngày kiểm.

1. Nhắn `/intake` cho SKU chưa có `product_info.txt`: bot hỏi fanpage (mỗi trang một nút + Nhiều trang) rồi giá USD; sau đó hiện bảng tóm tắt đủ 5 mục, trong đó khuyến mãi (Không có), tuổi quảng cáo (18–45) và giới tính quảng cáo (Tất cả) lấy mặc định, sửa bằng nút Sửa KM, Sửa tuổi, Sửa giới tính.
2. Ở bảng tóm tắt, bấm Sửa rồi đổi một mục: bảng cập nhật đúng mục đó, các mục khác giữ nguyên.
3. Bấm Huỷ: thư mục vẫn nằm trong `inbox`, không có `product_info.txt` mới và không có gì được tạo.
4. Chạy lại `/intake` với file đã đủ: bot vào thẳng bảng tóm tắt, không hỏi lại từng câu.
5. Nhập giá sai (ví dụ `abc` hoặc `-5`) ở câu giá USD: bot hỏi lại, không ghi file.
6. Xác nhận: `product_info.txt` có đúng các dòng đã hỏi, các dòng khác của file giữ nguyên, và thư mục được chuyển sang kho SKU.
