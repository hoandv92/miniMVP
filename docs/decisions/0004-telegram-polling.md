# 0004 — Telegram bằng polling, không webhook
- **Date:** 2026-11-18
- **Status:** `ACCEPTED`

## Context
Telegram Trigger của n8n dùng webhook, đòi địa chỉ HTTPS công khai. Máy chạy ở nhà, không có tên miền.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. `getUpdates` mỗi phút | Không mở máy ra Internet, không tên miền, miễn phí | Trễ tới khoảng 1 phút; phải tự làm cơ chế chờ duyệt |
| B. Đường hầm (Cloudflare Tunnel cần tên miền; Tailscale Funnel gói miễn phí nghi chỉ cho dùng phi thương mại) | Dùng node Telegram Trigger và "send and wait" có sẵn | Lộ n8n ra Internet; chi phí hoặc điều khoản chưa rõ |

## Decision
A. Chờ duyệt bằng bảng `approvals` + node Wait, poller gọi `resume_url` trong máy (`docs/contracts/telegram.md`).

## Consequences
Bot không được bật webhook. Mở giao diện n8n chỉ làm được tại máy hoặc trong mạng nhà.

> Bổ sung 2026-12-10: một phần đã bị thay thế bởi 0014 (long-poll trong `host_bridge`, đẩy sang webhook nội bộ `telegram_inbox`); vẫn không gọi `setWebhook`.
