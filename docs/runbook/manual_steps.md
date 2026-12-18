# Việc chỉ Bắp Đại Ca làm được

Claude Code không được thấy mật khẩu, token hay khóa bí mật. Mọi việc dưới đây Bắp Đại Ca tự làm. Gặp bước cần một mục ở đây, Claude Code dừng và nói rõ cần mục nào.

| Mã | Khi nào | Việc | Xong khi |
| --- | --- | --- | --- |
| M1 | Trước P0 | Cài Node.js LTS, Git, Python 3 (cho bộ kit); Docker Desktop đã có. Tạo thư mục repo (ví dụ `D:\dev\camflow-mini`) và thư mục dữ liệu `D:\camflow\inbox`, `D:\camflow\sku` | `node -v`, `git --version`, `python --version` chạy được |
| M2 | P0 Task 1 | Chép `.env.example` thành `.env`, điền: `HOST_BRIDGE_SECRET` (chuỗi ngẫu nhiên ≥ 32 ký tự), `CAMFLOW_DATA_ROOT=D:\camflow`, `CHROME_PROFILE_DIR` (thư mục riêng, ví dụ `D:\camflow-chrome`), `CHROME_CDP_PORT` (ví dụ 9333). `N8N_API_KEY` điền sau khi tạo ở M2b | File `.env` có đủ dòng; **không gửi file này cho ai** |
| M2b | P0 Task 4–6 | Mở n8n lần đầu, tạo tài khoản chủ (mật khẩu mạnh). Tạo khóa API trong cài đặt n8n, dán vào `.env`. Ghi `N8N_ENCRYPTION_KEY` vào trình quản lý mật khẩu hoặc giấy | Đăng nhập được n8n; khóa mã hóa đã cất giữ |
| M3 | P1 Task 4, 8 | Gõ `/login_flow` (hoặc gọi `POST /flow/open-login`), tự đăng nhập Google trong cửa sổ Chrome của module. Không dùng Chrome thường ngày | Mở lại host_bridge không phải đăng nhập lại |
| M4 | P2 | Tạo bot qua BotFather, đặt token vào **credential `telegram_bot` trong n8n** và thêm dòng `TELEGRAM_BOT_TOKEN=...` vào `.env` (host_bridge dùng cho `getUpdates`). Lấy `chat_id` của mình, nhập vào `settings.telegram_chat_id` | `/ping` có trả lời |
| M5 | P3 | Tạo khóa Gemini API, đặt vào **credential trong n8n**. Chọn model Flash hiện hành, ghi tên vào `settings.gemini_model_text` / `gemini_model_vision` | Workflow thử gọi Gemini trả kết quả |
| M6 | P3, P4 | Chép `sop/fanpages.example.json` thành `sop/fanpages.json`, điền thật cho 4 fanpage: tên shop, mã trang, `page_code` dùng trong tên camp, tài khoản quảng cáo, mã fanpage trên Pancake (không còn nội dung cam kết, amend 2026-11-25). **Không ghi số tài khoản ngân hàng** | Có đủ 4 fanpage |
| M7 | P5 | Tạo token System User của Meta, cấp quyền đúng 4 fanpage và tài khoản quảng cáo cần dùng, đặt vào **credential trong n8n** | Workflow thử đọc được thông tin fanpage |
| M8 | P6 | Đặt **giới hạn chi tiêu tài khoản quảng cáo** ngay trên Meta. Nhập `settings.budget_vnd_cap`. Đọc file `dry_run_*.json` rồi mới đổi `meta_dry_run` thành `false` | Có giới hạn chi tiêu; đã duyệt dry run |
| M9 | P7 | Gửi lệnh mẫu gọi API Pancake đang dùng, **đã xóa token**. Đặt token Pancake vào **credential trong n8n** | Claude Code có lệnh mẫu |
| M10 | P8 | Cho n8n quyền Google Sheets (OAuth trong credential n8n); đưa ID trang tính báo cáo hiện tại | Workflow thử đọc được dòng tiêu đề |
| M11 | P8 | Tạo thư mục Google Drive cho sao lưu; cho n8n quyền Google Drive | Có file sao lưu thử |
| M12 | P9 (tùy chọn) | Workspace Notion một thành viên; tạo integration, chia sẻ database `SKU Board`; đặt token vào credential n8n | Workflow thử tạo được một trang |

**Duyệt khi Claude Code xin:** sửa file được bảo vệ của bộ kit (`.hooks/hook_config.json`…), `git push`, merge, và mọi lần chuyển từ dry run sang gọi thật.

## Thứ tự khi đổi thân lời gọi host_bridge (2026-12-18)
Thêm hay đổi trường trong thân lời gọi từ workflow sang host_bridge (route dùng `z.strictObject`, trường lạ bị 400): **khởi động lại host_bridge trước, đẩy workflow sau**. Khởi động lại bằng Scheduled Task `camflow_host_bridge` (Flow phải `idle`); `Stop-ScheduledTask` không đủ nếu tiến trình node cũ còn sống: kiểm `GET /health` và giờ tạo của tiến trình giữ cổng 8790. Lần thêm `anchor_duplicate_files` đã gặp `HTTP 400` ở `/logic/anchor-shots` vì thứ tự ngược.
