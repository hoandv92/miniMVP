# 0012 — Nút "Gửi tin nhắn" gắn lên chính bài video, hai lần, lần hai chặn tạo quảng cáo
- **Date:** 2026-12-10
- **Status:** `ACCEPTED` — Bắp Đại Ca duyệt "Duyệt cả 2" 2026-12-10.

## Context
Quảng cáo dùng bài có sẵn (`object_story_id`) không mang nút từ creative: ở Ads Manager quảng cáo H0414 SteelMan hiện không có nút "Gửi tin nhắn". Nút phải nằm trên bài. ecom-flow gắn nút lúc tải lên bằng `call_to_action` trên video. API không cho đọc lại nút (`GET ...?fields=call_to_action` báo `#100` trên video, `#10` trên bài); `POST /<VIDEO_ID>` với Page token trả `success: true` (kiểm bằng Graph API Explorer).

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Chỉ gắn trước khi tạo quảng cáo | Một chỗ, luôn chặn đúng chỗ cần | Bài đăng ra không có nút trong lúc chưa chạy quảng cáo |
| B. Chỉ gắn ngay khi đăng | Bài có nút từ đầu | Bài đã đăng trước đó hoặc lỗi lúc đăng thì quảng cáo thiếu nút |
| C. Cả hai | Bài có nút sớm, quảng cáo vẫn được bảo vệ | Hai lệnh gọi, một thừa nếu lần một đạt |

## Decision
C. Op `video_cta` của `meta_page_post` gửi `POST /<VIDEO_ID>` `call_to_action = {"type":"MESSAGE_PAGE","value":{}}`; chỉ coi đạt khi `success === true`. Lúc đăng: lỗi chỉ cảnh báo trong tin Telegram. Trước quảng cáo (`meta_ads`): lỗi thì task `blocked`, chưa tạo gì. Chạy thử không gọi Meta.

## Consequences
- Không kiểm được bằng API: Bắp Đại Ca xác nhận bằng mắt trong Ads Manager (đã xác nhận camp HomeHub 2026-12-10).
- Cần quyền `pages_manage_posts` ở Page token.
