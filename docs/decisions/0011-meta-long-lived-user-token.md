# 0011 — Token Meta: token người dùng dài hạn của app PostForMe, không phải System User
- **Date:** 2026-12-10
- **Status:** `ACCEPTED` — Bắp Đại Ca chọn khi cổng thật P6 (không có quyền quản trị để tạo System User).

## Context
Cổng thật cần một token đọc Page, đăng video, gắn nút và tạo quảng cáo cho nhiều fanpage và tài khoản quảng cáo. Kế hoạch đầu ghi System User (credential `meta_system_user`). Thực tế: Bắp Đại Ca không có quyền tạo System User; các tài khoản quảng cáo thuộc cá nhân, không gán được cho System User. ecom-flow cũng dùng một token người dùng của app PostForMe.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Token người dùng dài hạn của app PostForMe (Graph API Explorer, gia hạn ở Access Token Debugger), 22 quyền gồm `ads_management`, `pages_manage_posts`, `pages_read_engagement`, `business_management` | Chạy được ngay, đã dùng thật ở H0414 | Gắn với tài khoản người; đổi mật khẩu, gỡ quyền hay gỡ app làm token mất hiệu lực |
| B. System User | Không gắn với người, bền hơn | Không có quyền tạo; tài khoản quảng cáo cá nhân không gán được |
| C. Token riêng từng Page và từng tài khoản quảng cáo | Phạm vi hẹp | Nhiều token phải quản, không cần thiết vì A đã đủ quyền |

## Decision
A. Token nằm duy nhất trong credential n8n `meta_system_user` (tên giữ nguyên dù không phải System User), kiểu Header Auth, **giá trị phải là `OAuth <token>`** (thiếu tiền tố Meta báo `(#200) Provide valid app ID`). Token Page lấy lúc cần bằng `GET /<PAGE_ID>?fields=access_token` và chỉ dùng trong `meta_page_post`. Không ghi token vào file, log hay tài liệu.

## Consequences
- Hết hạn hay bị thu hồi thì các bước Meta dừng `blocked` với lỗi `#190`/`#200`; Bắp Đại Ca lấy token mới và dán lại.
- Cần mục runbook "Gia hạn token Meta" (còn thiếu, ghi ở review 2026-12-10).
- Xem lại nếu có người có quyền tạo System User.
