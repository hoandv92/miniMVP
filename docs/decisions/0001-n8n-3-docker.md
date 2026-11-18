# 0001 — Chạy n8n 3.x bằng Docker
- **Date:** 2026-11-18
- **Status:** `ACCEPTED`

## Context
n8n 3.0 (beta 27/10/2026, ổn định dự kiến đầu tháng 12) chỉ hỗ trợ cài bằng Docker, không còn bản npm/npx. Máy Windows của Bắp Đại Ca đã có Docker Desktop chạy được.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. n8n 3.x trong Docker | Đúng hướng phát triển của n8n, nâng cấp được | Lệnh trong container chạy trên Linux, không chạm được Chrome của Windows |
| B. n8n 2.x cài bằng npm | Execute Command chạy thẳng lệnh trên Windows | Đường cụt: không lên 3.0 được từ cách cài này |

## Decision
A. Ghim một phiên bản image cụ thể; chỉ nâng sau khi đã xuất sao lưu.

## Consequences
Cần host_bridge (0002) cho mọi việc phải chạy trên Windows. Execute Command giữ tắt. Thư mục dữ liệu gắn vào container và giới hạn quyền đọc ghi trong đó.
