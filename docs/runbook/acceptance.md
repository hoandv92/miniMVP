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
