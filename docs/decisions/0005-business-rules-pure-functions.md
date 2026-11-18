# 0005 — Luật cứng viết thành hàm thuần trong host_bridge
- **Date:** 2026-11-18
- **Status:** `ACCEPTED` (đề xuất khi bàn giao; Bắp Đại Ca có thể đổi)

## Context
Các luật xếp giờ, đặt tên camp, kiểm con số, kiểm Khmer, chọn bối cảnh, dựng dòng báo cáo là chốt chặn chính của hệ thống. Logic trong node Code của n8n gần như không test được và không qua được cổng kiểm của bộ kit.

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. Hàm thuần `/logic/*` trong host_bridge | Unit test, TDD, cổng kiểm của kit chặn lỗi | n8n thêm một lệnh gọi HTTP mỗi bước |
| B. Node Code trong n8n | Ít thành phần | Không test, dễ sửa nhầm trong giao diện |

## Decision
A. n8n đọc Data Tables, gửi dữ liệu vào hàm, nhận kết quả; hàm không đọc ghi trạng thái.

## Consequences
host_bridge phải chạy thì luồng mới chạy (vốn đã cần cho Flow). Node Code trong n8n chỉ còn để đổi dạng dữ liệu, không chứa luật.
