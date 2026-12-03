# 0010 — Mục tiêu tối ưu của nhóm quảng cáo Messenger: `CONVERSATIONS`, không `LEAD_GENERATION`, không tự đổi khi lỗi
- **Date:** 2026-12-03
- **Status:** `PROPOSED` — chờ Bắp Đại Ca duyệt (câu hỏi Q0 ở `launch_meta_pancake.md`, mục "Đã kiểm" → "Quảng cáo Messenger (P6 Task 4)"). Task 8 không chốt `optimization_goal` trước khi có lời duyệt.

## Context
ADS-1 chọn camp Tương tác (`OUTCOME_ENGAGEMENT`), đích Messenger; bảng thông số mặc định ghi mục tiêu hiệu quả "Tối đa khách hàng tiềm năng qua tin nhắn". ecom-flow (bản `v21.0`) gửi `optimization_goal = LEAD_GENERATION` và khi Meta từ chối thì **tự đổi ngầm** sang `CONVERSATIONS` (`meta-ads-publisher.skill.ts` dòng 2250–2269, ghi chú "Fallback khi TKQC chưa whitelist LEAD_GENERATION trên OUTCOME_ENGAGEMENT"); plan P6 cấm đổi ngầm và bắt chọn một. Tài liệu `v27.0` (tra 2026-12-03): trang Ad Set ghi Engagement + Messenger → `CONVERSATIONS`, `LINK_CLICKS`; Leads + Messenger → `LEAD_GENERATION`, `QUALITY_LEAD`; bảng ánh xạ ODAX ghi `OUTCOME_ENGAGEMENT` · `MESSENGER` · `CONVERSATIONS` · `page_id`; trang click-to-Messenger ghi `LEAD_GENERATION`/`QUALITY_LEAD` chỉ dành cho "Messenger Ads for Leads" (camp `OUTCOME_LEADS`) và "Beginning with v24.0, the ability to create lead ads that generate leads in Messenger with the API is being deprecated".

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. `CONVERSATIONS` (camp `OUTCOME_ENGAGEMENT`) | Là tổ hợp duy nhất tài liệu `v27.0` ghi cho Tương tác + Messenger; cũng là nhánh ecom-flow thực tế rơi vào khi `LEAD_GENERATION` bị từ chối | Khác nhãn "Tối đa khách hàng tiềm năng qua tin nhắn" mà Bắp Đại Ca đã chọn; tối ưu theo số cuộc trò chuyện, không theo khách để lại thông tin |
| B. `LEAD_GENERATION` trên `OUTCOME_ENGAGEMENT` (như ecom-flow) | Đúng nhãn đang ghi trong bảng mặc định | Tài liệu `v27.0` không ghi tổ hợp này; ecom-flow tự ghi là cần tài khoản được "whitelist"; lỗi thì task `blocked` mỗi lần, không được đổi ngầm |
| C. `LEAD_GENERATION` trên `OUTCOME_LEADS` | Đúng tổ hợp tài liệu ghi cho khách tiềm năng qua Messenger | Tạo loại quảng cáo này qua API đã ngừng từ `v24.0`; đổi mục tiêu camp trái ADS-1 (Tương tác); cần mẫu biểu mẫu khách tiềm năng và chấp nhận điều khoản riêng |

## Decision
A (`CONVERSATIONS`), vì đây là giá trị duy nhất tài liệu hiện hành cho phép với camp Tương tác, đích Messenger qua API. Hệ thống chỉ gửi giá trị này; Meta từ chối thì task `ads` `blocked` ở bước `adset`, không có nhánh thử giá trị khác.

## Consequences
- Bảng "Thông số quảng cáo mặc định" (`launch_meta_pancake.md`) đổi "Mục tiêu hiệu quả" thành "Tối đa số cuộc trò chuyện" **sau khi** Bắp Đại Ca duyệt; tới lúc đó dòng ấy ghi chú "chờ duyệt".
- Task 8 (`adPlan()`) dùng một hằng số có tên cho `optimization_goal`; test kiểm không có giá trị dự phòng.
- Nếu Bắp Đại Ca chọn B: đổi Status thành quyết định mới, chấp nhận rủi ro `blocked` ở cổng thật; không bao giờ ghép A làm dự phòng tự động.
- Xem lại khi Meta ra bản mới có thay đổi về quảng cáo Messenger (changelog `v27.0` không có), hoặc khi cổng thật (Task 17) cho thấy `CONVERSATIONS` bị từ chối.
- Nguồn: https://developers.facebook.com/docs/graph-api/reference/ad-campaign ; https://developers.facebook.com/docs/graph-api/reference/adcampaigngroup/ ; https://developers.facebook.com/documentation/ads-commerce/marketing-api/ad-creative/messaging-ads/click-to-messenger ; https://developers.facebook.com/docs/marketing-api/reference/ad-account/adsets/ (tra 2026-12-03).
