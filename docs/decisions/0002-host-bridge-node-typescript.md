# 0002 — host_bridge là dịch vụ Node + TypeScript chạy ngoài Docker
- **Date:** 2026-11-18
- **Status:** `ACCEPTED`

## Context
Module Flow phải điều khiển Chrome thật đã đăng nhập Google trong phiên Windows. Chuyển, dọn thư mục cũng không nên giao cho container. Spec điều khiển Flow gợi ý TypeScript + playwright-core.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Một dịch vụ Node + TypeScript | Một ngôn ngữ cho module Flow, file và luật cứng; test bằng vitest | Thêm một dịch vụ phải tự khởi động |
| B. Python cho file, Node cho Flow | | Hai runtime, hai bộ test |

## Decision
A. Chạy bằng Task Scheduler khi Bắp Đại Ca đăng nhập Windows; HTTP có khóa bí mật; chỉ đường dẫn tương đối trong thư mục SKU (`docs/contracts/host_bridge_api.md`).

## Consequences
Máy phải tự đăng nhập Windows sau khi khởi động lại. Cần kiểm container gọi được host_bridge qua `host.docker.internal` (P0).
