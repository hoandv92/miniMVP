# Implementation Plan: Menu Telegram và bảng việc
- **Spec:** `docs/specs/2026-12-16-telegram-menu.md` (`MNU-1..12`)
- **Branch:** `feat/telegram-menu`
- **Baseline:** `python .hooks/kit.py check` ĐẠT (quick, 2026-12-16) trên `feat/telegram-menu` tách từ `main` `8d6a383`.

## Kết quả dò mã lúc plan
- **Relay Telegram:** `host_bridge/src/telegram/client.ts` có `sendMessage` chỉ dựng `inline_keyboard` (`client.ts:249-260`); chưa có bàn phím cố định, ForceReply, trả lời vào tin, `setMyCommands`, `editMessageReplyMarkup`. Route `POST /telegram/send-message` ở `src/routes/telegram.ts`.
- **Chat id:** host_bridge biết chat của Bắp Đại Ca qua `inbox.chatId()` (n8n trả về sau update đầu, TGL-3; `server.ts:227`). Gợi ý lệnh đặt khi chat id lần đầu có (không cần thêm `.env`).
- **Lệnh:** `routeCommand` ở `src/logic/commands.ts:317` xử lý thật `intake`, `status`, `video`, `images`, `write`, `post`, `ads`, `prompt`, `retry`, `resume_flow`, `login_flow` (cộng `ping`). `KNOWN_COMMANDS` còn 7 lệnh chỉ trả "chưa hỗ trợ".
- **Nút duyệt:** `callback_data = a:<approval_id>:<choice>`; menu dùng `m:` để không đụng `routeCallback`.
- **`telegram_poller`:** 108 node; tin chữ đi `Is command` → `Route command` (`/logic/route-command`) → các nhánh lệnh. **Thiết kế gắn:** một node gọi `POST /logic/menu-route` đặt **trước** `Is command` / `Is callback?`. Kết quả hoặc là *lệnh viết lại* (ví dụ `/images H0422 bãi biển`) thì ghi đè chữ tin rồi đi tiếp đúng nhánh lệnh cũ, hoặc là *tin menu* gửi qua relay rồi trả lời Webhook. Nhờ vậy mọi nút đi cùng đường lệnh gõ tay mà không phải nhân bản nhánh.
- **Thư mục `inbox`:** chưa có route liệt kê; thêm route chỉ đọc trong `src/routes/files.ts` (path guard sẵn có).

## Tasks

### [x] Task 1: Contract check Bot API và hợp đồng menu
- **Criteria:** `MNU-12` (một phần), nền cho `MNU-1`, `MNU-4`, `MNU-8`, `MNU-10`, `MNU-11`
- **Tier:** standard
- **Check:** Verify
- **Files:** `docs/contracts/telegram.md`
- **Config / constants:** —
- **Red / verification step:** tra tài liệu Bot API hiện hành và ghi: `ReplyKeyboardMarkup` (`keyboard`, `is_persistent`, `resize_keyboard`), `ForceReply` (`input_field_placeholder`), `reply_parameters` (`message_id`, `allow_sending_without_reply`), lỗi khi tin gốc bị xoá, `setMyCommands` + `BotCommandScopeChat` (giới hạn tên lệnh `[a-z0-9_]{1,32}`, mô tả 1–256 ký tự, tối đa 100 lệnh), `editMessageReplyMarkup`. Ghi nguồn và ngày tra.
- **Green implementation:** thêm mục "Menu (MNU)" vào `telegram.md`: 6 nhãn nút, tiền tố `m:` và dạng `m:<action>:<args>` ≤ 64 byte, dấu câu hỏi ForceReply, luật ưu tiên chữ nút hơn `awaiting_text`, danh sách lệnh gợi ý.
- **How to see:** mở `docs/contracts/telegram.md`, mục "Menu (MNU)".
- **Planned commit:** `docs(contracts): telegram menu, force reply and bot commands`

### [x] Task 2: Relay gửi bàn phím cố định, ForceReply và trả lời vào tin
- **Criteria:** `MNU-1`, `MNU-4`, `MNU-8`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/telegram/client.ts`, `host_bridge/src/routes/telegram.ts`, `host_bridge/test/telegram-client.test.ts`, `host_bridge/test/telegram-routes.test.ts`
- **Config / constants:** kiểu `ReplyMarkup` = `inline` | `reply_keyboard` | `force_reply`; `TelegramErrorCode.MessageNotFound` (tin gốc không còn).
- **Red / verification step:** test với fetch giả: `sendMessage` dựng đúng `reply_markup.keyboard` + `is_persistent`, `force_reply` + placeholder, `reply_parameters.message_id`; không gửi hai loại bàn phím cùng lúc (route trả 400); Telegram trả "message to be replied not found" → lỗi `MessageNotFound`. Thân cũ (`buttons`) vẫn chạy như trước.
- **Green implementation:** mở rộng `SendMessageInput` và thân `POST /telegram/send-message` (`reply_keyboard`, `force_reply`, `reply_to_message_id`); kiểm thân ở route.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(telegram): send reply keyboards, force reply and replies to a message`

### [x] Task 3: Danh sách lệnh gợi ý và `setMyCommands`
- **Criteria:** `MNU-11`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/logic/bot-commands.ts`, `host_bridge/src/telegram/client.ts`, `host_bridge/src/server.ts`, `host_bridge/test/logic-bot-commands.test.ts`
- **Config / constants:** `BOT_COMMANDS` (tên + mô tả tiếng Việt có cú pháp, ví dụ `images` → "Bộ ảnh mới: /images SKU [ý tưởng]"), gồm `menu` và các lệnh chạy thật.
- **Red / verification step:** test: mỗi tên trong `BOT_COMMANDS` khớp `[a-z0-9_]{1,32}`, mô tả 1–256 ký tự; mỗi lệnh (trừ `menu`) được `routeCommand` xử lý thật (không trả `supported: false`); không có `today`, `win`, `fail`, `relaunch`, `addpage`, `pause`, `resume`. Test client: `setMyCommands` gửi `scope {type: "chat", chat_id}`. Test khởi động với client giả: lỗi `setMyCommands` chỉ ghi log, không ném; đặt một lần khi chat id lần đầu có.
- **Green implementation:** hằng số + `setMyCommands` trong client; trong `server.ts` gọi khi `inbox.chatId()` lần đầu có giá trị (móc vào inbox loop), lỗi ghi log.
- **How to see:** sau khi khởi động lại host_bridge và gửi một tin bất kỳ, gõ `/` trong chat bot → hiện danh sách lệnh kèm mô tả tiếng Việt.
- **Planned commit:** `feat(telegram): set bot command suggestions for the owner chat`

### [x] Task 4: Luật thuần của menu: nhãn, phân loại chữ, `callback_data`
- **Criteria:** `MNU-2`, `MNU-8`, `MNU-10`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/menu.ts`, `host_bridge/test/logic-menu.test.ts`
- **Config / constants:** `MenuButton` (6 nhãn), `MENU_CALLBACK_PREFIX = "m:"`, `MenuAction` (`board`, `page`, `open`, `retry`, `inbox`, `intake`, `skus`, `sku`, `act`, `idea`, `noidea`, `typesku`), dấu câu hỏi ForceReply `IdeaPrompt` (ảnh, bài, mã SKU).
- **Red / verification step:** test: `classifyText` nhận đúng nhãn (bỏ khoảng trắng hai đầu) → `menu_button`, sai một ký tự → `other`; tin trả lời câu hỏi ý tưởng → `idea_reply` có loại + SKU; trả lời câu hỏi mã SKU → `sku_reply`; trả lời tin khác → `other`. `encodeMenuCallback`/`decodeMenuCallback` khứ hồi, từ chối > 64 byte và dữ liệu `a:`.
- **Green implementation:** hàm thuần, không đọc gì ngoài tham số.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): menu labels, text classification and callback data`

### [x] Task 5: Bảng việc thuần
- **Criteria:** `MNU-3`, `MNU-4`, `MNU-5`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/menu-board.ts`, `host_bridge/test/logic-menu-board.test.ts`
- **Config / constants:** `BoardGroup` (`waiting`, `blocked`, `running`, `queued`, `done`); tham số `board_page_size`, `board_done_count` truyền vào.
- **Red / verification step:** test với dữ liệu mẫu: dòng trùng `task_id` tính một lần (dòng `updated_at` mới nhất); `cancelled` không hiện; đúng `board_done_count` việc xong mới nhất; lượt duyệt mở không có task (`intake_info`, `ads_choice`) vẫn ở nhóm chờ; nút [Mở] mang `approval_id`, [Chạy lại] dựng đúng `/retry SKU loại NN`; chia trang đúng, chữ mỗi trang < 4096 ký tự; bảng trống → "Không có việc nào".
- **Green implementation:** `buildBoard({tasks, approvals, page, settings}) → {text, buttons}`, dùng lại luật đọc dòng của `tasks.ts` (không viết lại).
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): task board groups, paging and buttons`

### [x] Task 6: Danh sách SKU ngắn, thẻ SKU và nút hành động
- **Criteria:** `MNU-7`, `MNU-8`, `MNU-9`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/menu-sku.ts`, `host_bridge/test/logic-menu-sku.test.ts`
- **Config / constants:** `SkuAction` (`images`, `write`, `post`, `ads`, `prompt`, `video`); tham số `menu_active_days`, `menu_sku_list_size`.
- **Red / verification step:** test: SKU có task mở luôn hiện; SKU chỉ thay đổi ngoài `menu_active_days` không hiện; mới nhất xếp trên; cắt ở `menu_sku_list_size`; luôn có [Gõ mã SKU]; danh sách theo mục (Sản phẩm / Hình ảnh / Viết bài / Đăng & QC) dẫn tới đúng bước sau; thẻ SKU dùng chữ của `summarizeTasks`; mỗi nút hành động dựng đúng lệnh gõ tay (`/images SKU`, `/write SKU`, `/post SKU`, `/ads SKU`, `/prompt SKU`, `/video SKU`).
- **Green implementation:** hàm thuần.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): active sku list, sku card and action buttons`

### [ ] Task 7: Liệt kê SKU chờ nhập trong `inbox`
- **Criteria:** `MNU-6`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/inbox-list.ts`, `host_bridge/src/routes/files.ts`, `host_bridge/test/files-inbox-list.test.ts`
- **Config / constants:** route `POST /files/inbox-list`.
- **Red / verification step:** test trên thư mục tạm: chỉ thư mục con trực tiếp; tên in hoa trước khi so `sku_pattern`; tên không khớp và file thường bị bỏ; thư mục ẩn/`_watermark_ref` bị bỏ (không khớp mẫu); `inbox` không có → danh sách rỗng, không lỗi. Hàm thuần lọc SKU đã có dòng `skus`.
- **Green implementation:** đọc thư mục trong `CAMFLOW_DATA_ROOT` qua path guard sẵn có; lọc bằng hàm thuần.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(files): list sku folders waiting in the inbox`

### [ ] Task 8: Route `/logic/menu-route` ghép luồng menu
- **Criteria:** `MNU-1`…`MNU-10`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/menu-route.ts`, `host_bridge/src/routes/logic.ts`, `host_bridge/test/logic-menu-route.test.ts`
- **Config / constants:** giá trị mặc định của 4 khóa `settings` khi thiếu: `menu_active_days` 14, `board_page_size` 15, `board_done_count` 5, `menu_sku_list_size` 12.
- **Red / verification step:** test: `/menu` và `/start` → tin có `reply_keyboard` 6 nút; nhãn nút → tin tương ứng; nút `m:` → tin mới + `remove_keyboard_of` (message_id tin đã bấm); `act`/`intake`/`retry`/`idea` → `{kind:"command", text}` đúng lệnh gõ tay; [Gõ ý tưởng] → `force_reply`; trả lời câu hỏi → lệnh có ý tưởng; [Mở] → `reply_to_message_id` = `telegram_message_id`; chữ thường không phải menu → `{kind:"pass"}` (để luồng cũ xử lý, kể cả `awaiting_text`); settings thiếu → dùng mặc định.
- **Green implementation:** route nhận `{update, tasks, approvals, skus, settings}`, tự đọc danh sách `inbox` khi cần, trả quyết định.
- **How to see:** không nhìn thấy được.
- **Planned commit:** `feat(logic): menu route deciding commands and menu messages`

### [ ] Task 9: Thêm 4 khóa `settings`
- **Criteria:** `MNU-12`
- **Tier:** light
- **Check:** Verify
- **Files:** `n8n/data_tables/settings.rows.json`, `docs/contracts/data_tables.md`
- **Config / constants:** `menu_active_days` = `14`, `board_page_size` = `15`, `board_done_count` = `5`, `menu_sku_list_size` = `12`.
- **Red / verification step:** `python .hooks/kit.py check --full` xanh; `create-tables.mjs` chỉ thêm khóa còn thiếu (không ghi đè).
- **Green implementation:** thêm dòng seed và dòng bảng trong hợp đồng.
- **How to see:** n8n `http://localhost:5678` → Data Tables → `settings` có 4 khóa mới sau khi chạy `create-tables.mjs`.
- **Planned commit:** `chore(n8n): settings keys for the telegram menu`

### [ ] Task 10: Gắn menu vào `telegram_poller`
- **Criteria:** `MNU-1`…`MNU-10`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/telegram_poller.json`, `docs/contracts/telegram.md`, `docs/contracts/host_bridge_api.md`
- **Config / constants:** —
- **Red / verification step:** `node n8n/scripts/validate-workflows.mjs` và `node --test "n8n/scripts/test/*.test.mjs"` xanh; push workflow lên n8n; chạy thử từng mục trên Telegram thật theo `MNU-1`…`MNU-10` (gồm: bấm Bảng việc khi đang chờ góp ý, lượt chờ vẫn mở; [Mở] tới tin gốc; [Chạy lại] = `/retry`; Nhập SKU; ý tưởng qua ForceReply; bấm lại nút đã gỡ không chạy lần hai).
- **Green implementation:** node `Load tasks` đọc sớm + `Menu route` (`POST /logic/menu-route`, hạn 8 giây, thử lại 3 lần như `Route callback`) đặt trước `Is command` / `Is callback?`; `command` → ghi đè chữ tin rồi vào nhánh lệnh cũ; `menu` → gửi qua `POST /telegram/send-message`, gỡ bàn phím tin đã bấm, trả lời Webhook; `pass` → luồng cũ. [Mở] lỗi `MessageNotFound` → tin "tin duyệt gốc không còn, gõ /status SKU". Pull workflow về repo, sửa hợp đồng cùng commit.
- **How to see:** Telegram, chat bot: gõ `/menu` → 6 nút ở đáy; bấm "📋 Bảng việc" → bảng việc có nhóm và nút.
- **Planned commit:** `feat(n8n): telegram menu and task board in the poller`

### [ ] Task 11: Cổng kiểm cuối
- **Criteria:** `MNU-12`
- **Tier:** light
- **Check:** Verify
- **Files:** `STATE.md`, `docs/specs/2026-12-16-telegram-menu.md` (tick tiêu chí)
- **Config / constants:** —
- **Red / verification step:** `python .hooks/kit.py check --full` xanh; đối chiếu từng `MNU-n` với kết quả thử Task 10; ghi tiêu chí chưa đạt (nếu có) vào Tồn đọng.
- **Green implementation:** tick tiêu chí đã thấy đạt; không tick tiêu chí chưa thử tay.
- **How to see:** mở spec, mục 4.
- **Planned commit:** `docs(spec): tick telegram menu criteria after the live check`

## Ghi chú
- Task 2, 3, 10 chạm Telegram thật: test chỉ dùng fetch giả; gọi thật chỉ ở Task 3 (khởi động) và Task 10 (thử tay) sau khi Bắp Đại Ca đồng ý.
- Không đụng `meta_dry_run`, `pancake_dry_run`. Nút Đăng/Quảng cáo đi cùng đường `/post`, `/ads` nên vẫn qua chống trùng và hai cờ đó.
