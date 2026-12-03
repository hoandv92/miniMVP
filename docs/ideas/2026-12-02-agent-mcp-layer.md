# Ý tưởng để sau MVP: lớp agent / MCP điều phối miniMVP

- **Ngày:** 2026-12-02
- **Trạng thái:** `IDEA` (chưa phải spec, chưa có quyết định kiến trúc). Chỉ triển khai **sau khi** miniMVP chạy trọn luồng (task độc lập, P6 quảng cáo, P7 Pancake, P8 báo cáo và nghiệm thu).
- **Người đề xuất:** Bắp Đại Ca. Phân tích: MeoHuHong.

## 1. Ý tưởng
Biến miniMVP thành một lớp công cụ (MCP hoặc API) để bot / agent sử dụng. Bắp Đại Ca giao tiếp với agent bằng câu nói tự nhiên thay vì lệnh cố định.

## 2. Bắp Đại Ca đã chốt (2026-12-02)
| Câu hỏi | Trả lời |
| --- | --- |
| Trò chuyện ở đâu | Cả hai: điện thoại (Telegram) và máy tính (Claude Desktop / Claude Code) |
| Một hay nhiều agent | Ban đầu **một** agent, chỉ điều phối và gọi công cụ; sau này mới tách nhiều agent / bot chuyên trách |
| Mức tự chủ | Ban đầu **đề xuất và chờ duyệt**; sau này tự đánh giá và quyết khi dữ liệu học đủ lớn |
| Ngân sách AI | Ban đầu dùng gói Claude hiện có; sau này trả phí API |

## 3. Bot và agent
| | Bot | Agent |
| --- | --- | --- |
| Hiểu yêu cầu | Lệnh, nút cố định | Câu nói tự nhiên |
| Ai quyết bước tiếp | Code viết sẵn | Mô hình AI lập kế hoạch, gọi công cụ |
| Độ chắc chắn | Cao, lặp lại y hệt | Thấp hơn: hiểu sai, chọn sai công cụ, bị xúi qua nội dung lạ |
| Chi phí | Gần như 0 | Mỗi câu chat tốn lượt AI |
| Hợp với | Duyệt, việc tiền bạc, đăng công khai | Hỏi đáp, tra cứu, điều phối nhiều bước |

Hướng chốt: **agent ở trên điều phối, bot và code cố định ở dưới giữ luật cứng.** Agent không tự quyết việc tiêu tiền hay đăng công khai khi chưa có duyệt.

## 4. Vì sao làm được nhanh khi tới lúc
- Mọi luật nghiệp vụ đã nằm trong `host_bridge` (hàm thuần, có test, quyết định 0008); n8n chỉ đổi dạng dữ liệu.
- Mọi khả năng là route HTTP có kiểm đầu vào (zod) và hợp đồng trong `docs/contracts/host_bridge_api.md`.
- Bảng `tasks` (TSK-1) và các lệnh `/images`, `/write`, `/post`, `/retry`, `/status`, `/prompt` đã tách thành việc độc lập theo lượt.
→ Máy chủ MCP chỉ là **lớp vỏ mỏng** bọc các route và lệnh này.

**Nguyên tắc giữ từ bây giờ (không tốn thêm công):** mỗi khả năng mới là một route / lệnh rõ đầu vào và đầu ra, luật cứng nằm bên trong, không phụ thuộc người gọi là bot hay agent.

## 5. Phản biện và rủi ro
1. Lõi MVP chưa xong: làm MCP sớm là chia sức hai mặt trận.
2. Agent làm tăng rủi ro ở việc đắt tiền (đăng bài, tạo camp): hiểu sai câu, bị xúi qua bình luận, tin nhắn khách, trang web (Meta cũng cảnh báo điều này với Ads MCP). Công cụ ghi phải có cổng xác nhận: dry run, nút duyệt Telegram.
3. Chi phí: agent cần mô hình mạnh; Gemini free tier đang dùng cho viết bài đã căng, không gánh thêm.
4. Nhiều agent chuyên môn khó kiểm soát, dễ chồng việc; một người vận hành thì một agent nhiều công cụ là đủ ở giai đoạn đầu.
5. "Tự quyết khi dữ liệu đủ" cần định nghĩa đo được trước (ví dụ ngưỡng CTR, chi phí mỗi tin nhắn, số ngày) và một giai đoạn chạy song song "agent đề xuất / người quyết" để so độ chính xác trước khi trao quyền.

## 6. Lộ trình đề xuất
| Giai đoạn | Nội dung | Rủi ro |
| --- | --- | --- |
| 0 (bây giờ) | Hoàn thiện miniMVP trọn luồng; giữ nguyên tắc ở mục 4 | — |
| 1 | MCP **chỉ đọc** chạy trên máy này, gắn Claude Desktop / Claude Code: `list_skus`, `sku_status`, `get_prompts`, `get_report`; có thể kết hợp Meta Ads MCP chỉ đọc (`docs/` phần phân tích Meta MCP ngày 2026-11-27) | Gần như 0 |
| 2 | Công cụ **ghi** có cổng xác nhận: `intake`, `new_image_set`, `new_post`, `schedule_post`, `retry_task`, `feedback`, `approve`; agent đề xuất, việc chỉ chạy khi Bắp Đại Ca duyệt; đăng thật và quảng cáo thật vẫn qua dry run + nút duyệt | Trung bình, có cổng |
| 3 | Agent trên Telegram: nhắn câu tự nhiên, agent dịch thành lệnh, hỏi lại trước việc có tác động; nút duyệt giữ nguyên | Trung bình |
| 4 | Agent chuyên trách (ảnh, bài, quảng cáo, báo cáo) và tự quyết theo ngưỡng đã đo ở mục 5.5 | Cao, cần dữ liệu |

## 7. Việc cần làm khi bắt đầu
`/bap-spec` riêng cho lớp agent (tiêu chí có mã), `/bap-decide` chọn cách chạy MCP (stdio trên máy, quyền theo công cụ đọc / ghi), rồi `/bap-plan`.
