# 0006 — Mini-MVP không dùng PostgreSQL
- **Date:** 2026-11-18
- **Status:** `ACCEPTED`

## Context
Mục tiêu là chạy thử nhanh nhất. Trạng thái cần nhớ ít (SKU, hành động ra ngoài, ô giờ, góp ý). Spec cam-flow đầy đủ đã có schema PostgreSQL 51 bảng cho giai đoạn sau.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. n8n Data Tables + Google Sheet + file JSON | Có sẵn, không cài thêm | Không ràng buộc duy nhất, không khóa ngoại |
| B. PostgreSQL + module db của kit | Ràng buộc chặt | Thêm việc dựng, chậm có kết quả |

## Decision
A. Bù thiếu ràng buộc bằng đọc-trước-khi-ghi và chạy `launch_runner` từng lượt.

## Consequences
Cài bộ kit **không** kèm `--db`. Khi chuyển lên cam-flow đầy đủ, các bảng Data Tables chuyển sang bảng PostgreSQL đã thiết kế.
