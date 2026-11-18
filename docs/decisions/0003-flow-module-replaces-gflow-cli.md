# 0003 — Module Flow viết theo spec, thay gflow-cli
- **Date:** 2026-11-18
- **Status:** `ACCEPTED`

## Context
gflow-cli chưa được kiểm chứng trên tài khoản của Bắp Đại Ca và phụ thuộc tác giả bên ngoài. Bắp Đại Ca có spec `flow-automation-spec.md` rút từ một ứng dụng đã chạy tương đối ổn, kèm 12 bẫy đã gặp.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Viết module theo spec | Tự kiểm soát; có cầu dao, sổ đen Project, chống trùng ảnh; đầu vào/ra thiết kế để ghép | Phải viết mới và test với Flow thật |
| B. gflow-cli | Không phải viết | Chưa kiểm; không rõ ảnh tham chiếu, dừng an toàn; chờ người khác sửa |

## Decision
A, chỉ chế độ Direct Canvas (mục 7 của spec Flow). Agent Batch, video, 2K: không làm.

## Consequences
Rủi ro tài khoản Google bị hạn chế vì tự động hóa vẫn còn và có thể trái điều khoản của Flow; không loại bỏ được. Giữ lớp giao tiếp để đổi sang API tạo ảnh chính thức có trả phí nếu cần. Đường dự phòng ngay: ảnh tay bỏ vào `approved\` + `/retry`.
