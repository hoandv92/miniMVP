# 0008 — Ngoại lệ có thời hạn: logic nghiệp vụ trong Code node của n8n (P3)
- **Date:** 2026-11-25
- **Status:** `CLOSED` (2026-11-25, Task 1–7 của P4; kiểm lại trên workflow thật còn chờ, xem Kết quả)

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

## Kết quả (P4 Task 1–7, 2026-11-25)
Sáu nhóm luật đã chuyển sang `host_bridge/src/logic/` (`commands.ts`, `image-rounds.ts`, `round-context.ts`, `inputs.ts`, `flow-poll.ts`, `ai-reply.ts`), mỗi nhóm có test và một đường `POST /logic/...` trong `docs/contracts/host_bridge_api.md`. Workflow gọi qua node HTTP rồi chỉ đổi dạng dữ liệu.
- Dòng Code node của bốn workflow P3: **2.150 → 1.642** (`sku_intake` 449 → 369, `image_round` 1.030 → 651, `image_generation` 470 → 462, `telegram_poller` 203 → 160). Phần còn lại là việc đổi dạng dữ liệu: dựng thân gọi, bóc phản hồi, ném lỗi có `[sku=...]`, soạn tin Telegram, kiểm đọc/ghi file.
- Các bản `Parse Gemini` chép y nhau (6 bản × 43–66 dòng) còn 25 dòng mỗi bản, phần đọc phản hồi nằm ở một hàm.
- Giá trị ghi cứng `MAX_POLLS`, `max_total_bytes`, mẫu SKU mặc định, số bối cảnh mỗi lần chọn nay là hằng số có tên trong host_bridge.
- **Chưa làm / còn lại:** kiểm trên workflow thật (đẩy lên n8n, một `/retry` có sinh ảnh) vì tốn hạn mức Flow và Gemini; `image_generation` còn các node đọc ghi file và dựng tin; luật mới không được thêm vào Code node.
