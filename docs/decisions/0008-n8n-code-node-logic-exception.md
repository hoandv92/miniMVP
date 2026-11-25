# 0008 — Ngoại lệ có thời hạn: logic nghiệp vụ trong Code node của n8n (P3)
- **Date:** 2026-11-25
- **Status:** `ACCEPTED` (có thời hạn: tới đầu P4)

## Context
Luật dự án (`.claude/rules/camflow-mini.md`) và quyết định 0005 yêu cầu mọi luật cứng nằm ở `host_bridge/src/logic/` dưới dạng hàm thuần có test; Code node của n8n chỉ đổi dạng dữ liệu. `/inspect` vòng 2 của P3 (2026-11-25) thấy khoảng 2.150 dòng JS trong Code node của `sku_intake`, `image_round`, `image_generation`, `telegram_poller`, trong đó có luật nghiệp vụ: chọn đường `/retry` theo trạng thái, đếm vòng còn lại, tính cửa sổ bối cảnh vừa dùng, lọc trường tiền khỏi brief, ghép file theo số ảnh, đọc CSV ngành. Không có test cho phần này (chỉ test chạy thử vài node).

## Options considered
| Option | Pros | Cons |
| --- | --- | --- |
| A. `/amend` chuyển toàn bộ sang `host_bridge/src/logic` trước khi ship P3 | Đúng luật ngay | Đụng 4 workflow đã nghiệm thu thật 3 SKU; rủi ro hỏng luồng đang chạy; chậm P3 |
| B. Ship P3 kèm ngoại lệ có thời hạn, chuyển code là task đầu của P4 | Giữ luồng đã nghiệm thu; có thời điểm cụ thể để trả nợ | Trong thời gian đó luật cứng còn ngoài host_bridge, ít test |

## Decision
B. Bắp Đại Ca chọn ngày 2026-11-25. Ship P3 như hiện tại.

## Consequences
- **Task đầu của P4** (trước mọi task nội dung): chuyển các luật nghiệp vụ trong Code node sang `host_bridge/src/logic/` kèm test, workflow chỉ còn gọi `/logic/...` và đổi dạng dữ liệu. Danh sách bắt đầu từ: đường `/retry` theo `status_before_block` (`Route updates`), đếm vòng còn lại (`Check rounds left`), cửa sổ bối cảnh vừa dùng và lọc brief (`Build round context`), đọc CSV ngành (`Check input and SOP`, dùng lại `n8n/scripts/lib/scenes-csv.mjs` hoặc hàm tương đương trong host_bridge), ghép file theo số ảnh.
- Trong thời gian ngoại lệ, mọi luật nghiệp vụ mới **không** được thêm vào Code node; viết ở host_bridge.
- Phần chỉ đổi dạng dữ liệu (dựng thân gọi, bóc phản hồi, ném lỗi có `[sku=...]`) được giữ trong Code node.
- Quá hạn mà chưa chuyển thì `/inspect` coi là lỗi phải sửa.
