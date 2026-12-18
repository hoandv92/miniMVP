# Feature Spec: Menu Telegram và bảng việc
- **Spec ID:** `MNU`
- **Date:** 2026-12-16
- **Status:** `APPROVED` (2026-12-16, Bắp Đại Ca chạy `/bap-plan`)

## 1. Goal & scope (YAGNI)
- **Problem:** Bắp Đại Ca phải nhớ và gõ tay từng lệnh (`/intake`, `/images`, `/write`, `/post`, `/ads`, `/status`, `/retry`…) và kéo tìm tin duyệt cũ trong chat. Không có chỗ nào nhìn một lần thấy việc đang chờ, đang kẹt, đang chạy.
- **In scope (MVP):**
  - Bàn phím menu cố định ở đáy chat (reply keyboard), 6 nút: 📋 Bảng việc, 📥 Nhập SKU, 📦 Sản phẩm, 🖼 Hình ảnh, ✍️ Viết bài, 🚀 Đăng & QC.
  - Bảng việc: chờ duyệt (nút Mở = trả lời vào tin duyệt gốc), kẹt (nút Chạy lại), đang chạy, xếp hàng, 5 việc xong gần nhất; chia trang.
  - Nhập SKU từ danh sách thư mục `inbox` chưa nhập.
  - Thẻ SKU (cùng nội dung `/status`) với nút hành động.
  - Ảnh mới / bài mới có hoặc không có ý tưởng (ý tưởng nhận qua ForceReply).
  - Gợi ý lệnh khi gõ `/` (`setMyCommands`), chỉ các lệnh đang chạy thật.
- **Out of scope:**
  - Chép nút duyệt sang bảng việc hay gửi lại nguyên tin duyệt (Bắp Đại Ca chọn A, 2026-12-16): nút duyệt thật chỉ nằm ở tin gốc.
  - Lưu nội dung tin duyệt vào `approvals`.
  - Các lệnh mới chỉ trả "chưa hỗ trợ" (`today`, `win`, `fail`, `relaunch`, `addpage`, `pause`, `resume`): không vào menu, không vào gợi ý.
  - Bật inline mode cho bot, webhook, hay đổi `meta_dry_run` / `pancake_dry_run`.

## 2. Business rules & configuration
- **Mọi nút menu đi cùng đường với lệnh gõ tay.** Nút chỉ dựng lại lệnh (`/intake SKU`, `/images SKU [ý tưởng]`, `/write SKU [ý tưởng]`, `/post SKU`, `/ads SKU`, `/prompt SKU`, `/video SKU`, `/retry SKU loại NN`, `/status SKU`) rồi đưa vào `routeCommand` hiện có. Không có logic nghiệp vụ riêng cho menu; mọi luật chặn, chống trùng, hàng chờ giữ nguyên.
- **Chữ nút menu ưu tiên hơn lượt chờ chữ.** Tin chữ trùng đúng nhãn một nút menu là lệnh menu, không bao giờ được tính là câu trả lời cho lượt `awaiting_text` (góp ý, sửa, câu hỏi `/intake`). Lượt chờ chữ vẫn mở, không đổi.
- **Chỉ chat của Bắp Đại Ca.** Như mọi lệnh: chỉ nhận từ `settings.telegram_chat_id`; menu và gợi ý lệnh đặt phạm vi theo chat đó (`BotCommandScopeChat`).
- **Bảng việc** (hàm thuần trong `host_bridge/src/logic/`):
  - ⏳ Chờ duyệt: dòng `approvals` có `state` mở (`waiting`, `awaiting_text…`), kể cả lượt không có task (`intake_info`, `ads_choice`). Nút [Mở] gửi tin ngắn trả lời vào `telegram_message_id` của lượt đó.
  - 🔴 Kẹt: task `blocked`, nút [Chạy lại] = `/retry SKU loại NN`.
  - ▶️ Đang chạy: task `running`. 🕒 Xếp hàng: task `queued`.
  - ✅ Xong gần đây: `board_done_count` task `done` có `updated_at` mới nhất.
  - Không hiện task `cancelled`. Dòng trùng `task_id` tính một lần (dòng mới nhất thắng, như luật `tasks`).
  - Quá `board_page_size` dòng thì chia trang, nút [◀ Trước] [Sau ▶].
- **Danh sách SKU ngắn** (Sản phẩm, Hình ảnh, Viết bài, Đăng & QC): SKU có task chưa xong (`queued`, `running`, `waiting`, `blocked`) hoặc có thay đổi trong `menu_active_days` ngày; mới nhất xếp trên; luôn có nút [Gõ mã SKU] (ForceReply) để mở SKU cũ hơn. SKU có `status = cancelled` vẫn hiện nếu còn trong khoảng ngày (Huỷ hẳn chỉ dừng luồng mặc định, vẫn làm tiếp bằng `/images`, `/write`, `/post`).
- **Nhập SKU:** thư mục con trực tiếp của `<CAMFLOW_DATA_ROOT>\inbox` có tên khớp `settings.sku_pattern` (sau khi in hoa) và chưa có dòng `skus`. Bấm → `/intake SKU`.
- **Ý tưởng qua ForceReply:** bot gửi câu hỏi có dấu cố định (ví dụ `🖼 Ý tưởng ảnh mới · H0422`) kèm ForceReply. Chỉ tin **trả lời đúng câu hỏi đó** được tính là ý tưởng; hàm thuần đọc loại và SKU từ chữ của tin được trả lời. Tin chữ không trả lời câu hỏi nào đi theo luồng cũ.
- **Chống bấm đúp:** nút trong tin menu (inline) được nhận thì gỡ bàn phím của tin đó (như nút duyệt hiện nay), tin còn dòng `Đã chọn: <nhãn>`.
- **`callback_data` của menu:** tiền tố `m:` (nút duyệt vẫn là `a:`), tối đa 64 byte.
- **Secrets / infrastructure to add to `.env.example`:** không.
- **Tunable business parameters** (bảng `settings`, `create-tables.mjs` thêm khóa còn thiếu):
  - `menu_active_days` = `14`
  - `board_page_size` = `15`
  - `board_done_count` = `5`
  - `menu_sku_list_size` = `12`
- **Enums / named constants:** nhãn 6 nút menu; tiền tố `m:`; mã hành động menu (`board`, `inbox`, `sku`, `images`, `write`, `postads`, `open`, `retry`, `page`…); dấu câu hỏi ForceReply; danh sách lệnh gợi ý và mô tả tiếng Việt (một hằng số, có test đối chiếu với lệnh `routeCommand` xử lý thật).

## 3. Database & interfaces
- **Schema changes:** `None`. Không thêm bảng hay cột n8n Data Tables; chỉ thêm 4 khóa `settings` (dòng, không phải cột).
- **API / module signatures (dự kiến, plan chốt):**
  - `host_bridge/src/logic/menu.ts` (thuần): `classifyText(text, reply_to?)` → `menu_button | idea_reply | sku_reply | other`; `buildBoard({tasks, approvals, page, settings})` → `{text, buttons}`; `activeSkus({skus, tasks, now, settings})`; `skuCard(...)`; `routeMenuCallback(data, rows)` → lệnh dựng lại hoặc trang mới.
  - Route mới `POST /logic/menu-*` cho các hàm trên; route chỉ đọc liệt kê thư mục `inbox` (trong `CAMFLOW_DATA_ROOT`, có path guard).
  - Relay Telegram: `send-message` nhận thêm `reply_keyboard` (bàn phím cố định), `force_reply`, `reply_to_message_id`; gọi `setMyCommands` khi host_bridge khởi động (token từ `TELEGRAM_BOT_TOKEN`, chat từ n8n `settings`).
  - `telegram_poller`: thêm nhánh cho tin menu, tin trả lời ForceReply, và nút `m:`; các nhánh cũ không đổi.
  - Sửa `docs/contracts/telegram.md` và `host_bridge_api.md` trong cùng commit với code.
- **External services:** Telegram Bot API (`sendMessage` với `ReplyKeyboardMarkup`/`ForceReply`/`reply_parameters`, `setMyCommands`, `editMessageReplyMarkup`). Test dùng fake Telegram client có sẵn trong test của relay; không gọi Telegram thật trong test. Contract check: tra tài liệu Bot API hiện hành cho bốn phương thức trên, ghi vào `telegram.md`.

## 4. Acceptance criteria
- [x] `MNU-1` Gõ `/menu` (hoặc `/start`) trong chat của Bắp Đại Ca → bot gửi bàn phím cố định 6 nút, giữ lại sau khi đóng mở app. Chat khác gõ thì không được gì.
- [x] `MNU-2` Đang có lượt chờ góp ý (`awaiting_text`), bấm "📋 Bảng việc" → nhận bảng việc; lượt chờ góp ý vẫn mở, tin sau đó gõ chữ thường vẫn được tính là góp ý. Test thuần cho `classifyText`.
- [x] `MNU-3` Bảng việc hiện đúng 5 nhóm theo luật mục 2, không có task `cancelled`, đúng `board_done_count` việc xong mới nhất, chia trang khi quá `board_page_size`. Test thuần với dữ liệu mẫu có dòng trùng `task_id`.
- [x] `MNU-4` Bấm [Mở] ở một việc chờ duyệt → bot gửi tin ngắn trả lời vào tin duyệt gốc; bấm trích dẫn nhảy tới tin gốc và nút duyệt ở đó vẫn dùng được. Tin gốc không còn → tin báo "tin duyệt gốc không còn, gõ /status SKU". *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix)*
- [x] `MNU-5` Bấm [Chạy lại] ở một việc kẹt → kết quả giống hệt gõ `/retry SKU loại NN`. *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix)*
- [x] `MNU-6` "📥 Nhập SKU" liệt kê đúng thư mục `inbox` khớp mẫu SKU và chưa có dòng `skus`; bấm một SKU → giống gõ `/intake SKU` (kể cả trả lời "đã có" hay "đang chờ"). `inbox` trống → tin "Không có SKU chờ nhập".
- [x] `MNU-7` "📦 Sản phẩm" hiện danh sách SKU ngắn theo luật mục 2 (tối đa `menu_sku_list_size`, kèm [Gõ mã SKU]); bấm SKU → thẻ có nội dung như `/status SKU` và các nút [Ảnh mới] [Viết bài] [Đăng] [Quảng cáo] [Prompt] [Tìm video], mỗi nút giống lệnh gõ tay tương ứng. *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix)*
- [x] `MNU-8` "🖼 Hình ảnh" / "✍️ Viết bài": chọn SKU → [Không ý tưởng] chạy `/images SKU` / `/write SKU`; [Gõ ý tưởng] → câu hỏi ForceReply, trả lời câu hỏi đó → chạy `/images SKU <ý tưởng>` / `/write SKU <ý tưởng>`. Tin chữ không trả lời câu hỏi không bị tính là ý tưởng. *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix)*
- [x] `MNU-9` "🚀 Đăng & QC": chọn SKU → [Đăng] giống `/post SKU`, [Quảng cáo] giống `/ads SKU`. *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix)*
- [x] `MNU-10` Nút trong tin menu bấm một lần là gỡ bàn phím của tin đó; bấm lại tin cũ đã gỡ không chạy lệnh lần hai.
- [x] `MNU-11` Gõ `/` trong chat của Bắp Đại Ca → Telegram gợi ý danh sách lệnh đang chạy thật kèm mô tả tiếng Việt có cú pháp; không có `today`, `win`, `fail`, `relaunch`, `addpage`, `pause`, `resume`. Test đối chiếu danh sách với `routeCommand`.
- [x] `MNU-12` `check --full` xanh; `telegram.md`, `host_bridge_api.md`, `data_tables.md` (4 khóa `settings`) cập nhật cùng commit với code.

Ghi chú kiểm tay 2026-12-16: phần chỉ có test tự động (chưa thử trên Telegram thật): chat khác gõ `/menu` (`MNU-1`), chia trang (`MNU-3`), `inbox` trống (`MNU-6`). Còn chờ thử tay: `MNU-4` trường hợp tin gốc không còn; `MNU-5` nút [Chạy lại]; `MNU-7` nút [Gõ mã SKU], [Prompt], [Tìm video]; `MNU-8` [Không ý tưởng] và trả lời câu hỏi ý tưởng ảnh; `MNU-9` nút [Quảng cáo].

## 5. Edge cases
- Bàn phím cố định gửi chữ: nhãn có emoji; so khớp nguyên nhãn sau khi bỏ khoảng trắng hai đầu. Chữ khác nhãn một ký tự → coi là chữ thường.
- Hai lượt chờ chữ cùng mở + bấm nút menu: không lượt nào bị đóng.
- [Mở] khi tin gốc đã quá 48 giờ: trả lời vào tin vẫn được (chỉ sửa tin mới bị giới hạn); tin bị xoá → báo như `MNU-4`.
- [Chạy lại] khi task đã hết `blocked` (ai đó gõ `/retry` trước): kết quả như `/retry` hiện nay ("không có gì kẹt" hoặc tương tự), không chạy hai lần.
- Bảng việc mở lâu rồi bấm [Sau ▶]: dựng lại từ dữ liệu mới nhất, không dùng dữ liệu cũ.
- SKU trong `inbox` có tên thường (`h0422`): in hoa trước khi so mẫu, như `/intake`.
- ForceReply bị Bắp Đại Ca bỏ qua rồi gõ chữ khác: chữ đó đi luồng cũ; câu hỏi ý tưởng không hết hạn nhưng cũng không giữ trạng thái nào.
- `setMyCommands` lỗi lúc khởi động (mạng Telegram chậm, xem TGL): ghi log, không chặn host_bridge khởi động; thử lại ở lần khởi động sau hoặc khi gõ `/menu`.
- `telegram_chat_id` chưa nhập: không đặt gợi ý lệnh, ghi log cảnh báo.

## 6. Change log
- 2026-12-16: created. Quyết định của Bắp Đại Ca: làm cả 6 mục menu; nút Mở = trả lời vào tin gốc (không lưu nội dung duyệt); menu là bàn phím cố định + gợi ý lệnh; danh sách SKU ngắn; ý tưởng qua ForceReply; bảng việc không hiện việc huỷ, hiện 5 việc xong gần nhất.
