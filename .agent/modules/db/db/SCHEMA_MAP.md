# Bản đồ database: thông tin nào thuộc bảng nào

Đọc file này trước khi viết SQL. Khi thêm bảng hoặc đổi nơi đặt một loại thông tin, cập nhật file này trong cùng thay đổi. `python .hooks/kit.py db check` báo lỗi nếu có bảng trong database mà chưa có tên ở đây (tên bảng viết trong dấu `` ` ``).

## Câu hỏi gốc

Mỗi bảng trả lời một câu: "một dòng ở đây là một cái gì?" Thông tin mới đi vào bảng mà nó mô tả, không đi vào bảng đang tiện tay.

## Bảng

| Bảng | Một dòng là | Thuộc về đây | Không thuộc về đây |
| --- | --- | --- | --- |
| *(chưa có bảng)* | | | |

## Thông tin mới thường gặp: đặt ở đâu

| Cần lưu | Đặt ở | Lý do |
| --- | --- | --- |
| Một lựa chọn mới trong danh mục (loại, trạng thái hiển thị, lý do) | Dòng mới ở bảng cấu hình | Không đổi cấu trúc |
| Tham số nghiệp vụ người dùng chỉnh | Bảng cấu hình hoặc file cấu hình có kiểm tra | Không để trong `.env` |
| Nhiều giá trị cùng loại cho một dòng | Bảng con | Tránh cột đánh số |
| Giá trị tại thời điểm giao dịch (giá, tỷ giá, ngân sách) | Cột bản chụp trên bảng giao dịch, có ghi chú | Báo cáo cũ không đổi khi danh mục đổi |
