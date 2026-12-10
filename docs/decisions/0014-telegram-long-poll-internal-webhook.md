# 0014 — Telegram long-poll trong host_bridge, đẩy vào webhook nội bộ của n8n
- **Date:** 2026-12-10
- **Status:** `ACCEPTED` (bổ sung một phần cho 0004)

## Context
n8n poll `getUpdates` mỗi 10 giây (decision 0004), nên bấm nút trên Telegram phải chờ tới 10 giây mới có phản hồi. Bắp Đại Ca cần phản hồi nhanh hơn. Máy chỉ có một cổng nội bộ và vẫn không có tên miền công khai, nên không thể dùng webhook Telegram thật.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A1. `host_bridge` long-poll Telegram (timeout dài), đẩy từng update sang webhook nội bộ `telegram_inbox` của n8n (`/webhook/telegram-update`, chỉ nghe `127.0.0.1`, cần `X-Bridge-Secret`) | Phản hồi gần như tức thì; không mở cổng ra Internet; không gọi `setWebhook`; offset chỉ xác nhận sau khi n8n trả 2xx nên không mất update | Thêm một đoạn code relay trong `host_bridge`; phải quản lý vòng lặp long-poll và lỗi mạng |
| A2. n8n poll mỗi 1–2 giây | Không đổi kiến trúc, chỉ đổi lịch | Gọi Telegram liên tục, dễ chạm giới hạn; vẫn trễ tới 1–2 giây và tốn tài nguyên n8n cho việc chỉ để chờ |

## Decision
A1. Long-poll nằm trong `host_bridge` (đã có relay Telegram và đã chạy 24/7), rồi đẩy update sang webhook nội bộ của n8n. Lý do quyết định: đạt độ trễ gần 0 mà vẫn không cần tên miền, không mở cổng và không gọi `setWebhook`.

Quyết định này bổ sung một phần cho 0004: vẫn không dùng `setWebhook` và không lộ webhook ra Internet; chỉ đổi cách lấy update từ n8n sang `host_bridge`.

## Consequences
- Dễ hơn: bấm nút phản hồi gần như tức thì; n8n không còn poll định kỳ.
- Khó hơn: `host_bridge` phải giữ vòng lặp long-poll ổn định; n8n phải có webhook nội bộ `telegram_inbox` nghe `127.0.0.1` và kiểm `X-Bridge-Secret`.
- Quy tắc offset: chỉ xác nhận offset sau khi n8n trả 2xx; nếu không, giữ nguyên update để gửi lại.
- Rollback: tắt relay long-poll trong `host_bridge` và bật lại node poll `getUpdates` của n8n theo 0004 (chu kỳ 10 giây). Không cần đổi dữ liệu.
- Cần xem lại khi: độ trễ thực tế vượt mục tiêu của spec `docs/specs/2026-12-10-telegram-latency.md`, hoặc khi có tên miền công khai và cân nhắc webhook thật.
