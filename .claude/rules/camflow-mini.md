# Luật riêng của dự án cam-flow mini-MVP

Áp dụng cho mọi việc trong repo này, cùng với luật của bộ kit (AGENTS.md). Khi một luật dưới đây cản việc đang làm, dừng lại và hỏi Bắp Đại Ca; không tìm đường vòng.

## Nguồn sự thật
- Nghiệp vụ: `docs/specs/mini-mvp-detail.md`. Tiêu chí có mã: `docs/specs/2026-11-18-mini-mvp.md`.
- Kỹ thuật: `docs/contracts/*.md`. Module Flow: `docs/specs/flow-automation-spec.md` (chế độ chính Agent Mode nhận lô prompt JSON, Direct Canvas dự phòng; amend 2026-11-19).
- Kế hoạch: `docs/plans/2026-11-18-mini-mvp-roadmap.md` và plan của giai đoạn đang làm.
- Đổi hợp đồng thì sửa file hợp đồng trong cùng commit, và nói rõ trong báo cáo.

## Con số và AI
- Giá và tiền trong bài đăng: **chỉ** đến từ `product_info.txt`, `settings` hoặc `fanpages.json`; code chặn mọi tiền trong bài (`MONEY_IN_POST`, `KHMER_MONEY_NOT_PRICE`). Các số khác trong bài không bị chặn (Bắp Đại Ca quyết định 2026-12-12); người duyệt là chốt cuối. Ngân sách quảng cáo và số lượng tồn trong dữ liệu vẫn **chỉ** đến từ `settings` hoặc `product_info.txt`; luật số của mẫu `/SKU` (quick reply) chỉ còn ở bản tiếng Việt (`validate-ai`); bản dịch Khmer chỉ dịch nguyên bản Việt đã qua kiểm, không kiểm số lạ (Bắp Đại Ca quyết định 2026-12-13).
- AI viết với chỗ trống; code (`/logic/fill-templates`) điền số. Mọi đầu ra AI qua `/logic/validate-ai`.
- Không tạo phản hồi khách hàng giả, ảnh feedback giả, cam kết cụ thể (số ngày, số tiền, thời hạn) không có trong `product_info.txt`. Từ ngữ kích cầu và trấn an chung (ưu đãi, khuyến mãi, cam kết chất lượng) thì được dùng; bài đăng fanpage không chứa nội dung cam kết (Bắp Đại Ca duyệt 2026-11-25).

## Luật cứng ở đâu
- Mọi luật cứng (xếp giờ, đặt tên, ngân sách, kiểm số, kiểm Khmer, chọn bối cảnh, dòng báo cáo, chống trùng) viết ở `host_bridge/src/logic/`, là hàm thuần, có test. Node Code trong n8n chỉ đổi dạng dữ liệu.
- Mọi hành động ra ngoài (Meta, Pancake, Google Sheets) đi qua quy tắc chống trùng trong `docs/contracts/data_tables.md`.
- `meta_dry_run` và `pancake_dry_run` chỉ Bắp Đại Ca được đổi sang `false`.

## Secret và dữ liệu
- Không đọc, in, ghi log hay commit secret. Token Meta, Pancake, Google chỉ nằm trong credential của n8n. Khóa Gemini nằm trong `GEMINI_API_KEYS` ở `.env` (relay xoay vòng của host_bridge, amend 2026-11-20); n8n không giữ khóa Gemini. Token Telegram nằm trong credential `telegram_bot` VÀ `TELEGRAM_BOT_TOKEN` trong `.env` (relay Telegram, amend 2026-11-19). `.env` do Bắp Đại Ca điền; script đọc `.env` bên trong, agent không đọc trực tiếp.
- Thư mục dữ liệu `D:\camflow` (inbox, sku, logs, flow, backup) nằm ngoài repo, không commit, không sao chép vào repo. Test dùng thư mục tạm.
- Không đưa ảnh sản phẩm thật, dữ liệu khách hay gói mạng chưa che thông tin vào `test/fixtures/`.
- Không ghi số tài khoản ngân hàng hay thông tin thanh toán vào bất kỳ file nào.

## Module Flow
- Mọi selector ở `host_bridge/src/flow/driver/selectors.ts`. Mọi lệnh tạo ảnh đi qua nút bấm giao diện; không gọi API nội bộ của Google bằng HTTP tự dựng.
- Một tab, một luồng. Cầu dao mở thì không tự chạy lại; chỉ `/resume_flow` của Bắp Đại Ca mở lại.
- Không nhập mật khẩu Google. Đăng nhập do Bắp Đại Ca làm (`/login_flow`).

## n8n
- Tên workflow, bảng, cột: tiếng Anh, `snake_case`. Mỗi workflow có `error_handler` làm Error Workflow.
- Sửa workflow trong giao diện n8n thì `pull` về repo và commit cùng task. Không để workflow chỉ tồn tại trong n8n.
- Không bật node Execute Command. Không mở n8n ra Internet. Bot Telegram không bật webhook.

## Ngôn ngữ
- Trao đổi với Bắp Đại Ca, thông điệp lỗi (`message_vi`, `action_vi`), tin Telegram: tiếng Việt.
- Code, tên file, commit: tiếng Anh.
