# Feature Spec: Kết quả SKU (Đang test / Win / Fail) và task độc lập
- **Spec ID:** `KQT`
- **Date:** 2026-12-16
- **Status:** `APPROVED` (2026-12-16, Bắp Đại Ca chạy `/bap-plan`)

## 1. Goal & scope (YAGNI)
- **Problem:**
  - Cột `skus.status` trộn trạng thái luồng máy với việc Bắp Đại Ca quan tâm: mã này đang test, thắng hay thua.
  - Task đang **chờ duyệt** vẫn giữ hàng: bài 04 của H0377 nằm chờ chỉ vì bài 03 chưa được chọn.
  - Task mất lượt duyệt (`H0316-images-01`) hoặc treo ở `running` (`H0807-post-01`) không có cách nào huỷ, và chặn task cùng loại của SKU đó.
- **In scope (MVP):**
  - Kết quả SKU: **Đang test** (mặc định), **Win**, **Fail** (bắt buộc lý do), do Bắp Đại Ca tự bấm hoặc gõ lệnh.
  - Thẻ SKU và `/status` mở đầu bằng kết quả; danh sách SKU trong menu có biểu tượng Win / Fail.
  - Task chờ duyệt không giữ hàng.
  - Huỷ mọi task chưa xong, từ Bảng việc hoặc lệnh `/cancel`.
- **Out of scope:**
  - Kết quả tự suy ra từ số liệu quảng cáo; tắt camp hay chặn việc theo kết quả (Bắp Đại Ca chọn: chỉ là nhãn).
  - Đổi `skus.status` và luồng tự động sau `/intake`.
  - Thêm Chrome hoặc tài khoản Google để tạo ảnh song song (xét riêng sau khi đo thời gian chờ Flow).
  - Gỡ bài đã đăng, tắt hay xoá camp đã tạo.
  - `/relaunch`, `/addpage`, `/today`.

## 2. Business rules & configuration

### 2.1 Kết quả SKU
- Dùng cột sẵn có của `skus`: `verdict` (rỗng = Đang test, `win`, `failed`), `verdict_reason`, `verdict_at`. Không đụng `status`, task, ô giờ, camp. SKU đã huỷ hay đang kẹt vẫn đặt được kết quả.
- Lệnh: `/win A0123`, `/fail A0123 [lý do]`, `/testing A0123`. Nút trên thẻ SKU dựng lại đúng lệnh đó.
- `/fail` không có lý do (kể cả bấm nút Fail) → bot hỏi "❌ Lý do fail · A0123" (ForceReply); chỉ tin **trả lời đúng câu hỏi đó** được nhận làm lý do; chưa có lý do thì không ghi gì.
- Lý do dài quá 300 ký tự → từ chối, hỏi lại. Lý do được chứa con số (chỉ lưu, không đưa vào bài hay prompt).
- `/win` xoá `verdict_reason`; `/testing` xoá `verdict`, `verdict_reason`, `verdict_at`. Đổi kết quả bao nhiêu lần cũng được.
- SKU chưa có dòng `skus` → trả lời "Không có SKU".

### 2.2 Hiển thị
- Dòng đầu của thẻ SKU và `/status SKU`: `Kết quả: 🧪 Đang test`, `🏆 Win` hoặc `❌ Fail: <lý do>`.
- Dòng "Luồng chính: …" chỉ hiện khi nó nói điều task không nói được: chưa có task nào; hoặc SKU ở `intake`, `analyzing`, `info_review`; hoặc SKU `blocked` mà không có task `blocked` (ví dụ H0701 thiếu ảnh). Trường hợp kẹt vẫn kèm lỗi và cách chạy lại như hiện nay.
- Danh sách SKU ngắn của menu: thêm `🏆` hoặc `❌` sau mã; Đang test không thêm gì. Luật chọn và sắp xếp SKU giữ nguyên.

### 2.3 Hàng chờ task (thay luật hàng của `TSK-1`)
- Một SKU, một loại (`images`, `write`, `post`, `ads`): chỉ task `running` mới giữ hàng. Task `waiting` và `blocked` không giữ.
- Task mới: `queued` khi cùng hàng đang có task `running` hoặc `queued`; ngược lại `running`.
- Task chuyển `running` → `waiting`, `done`, `blocked` hoặc `cancelled`: task `queued` kế tiếp (lượt thấp nhất) chạy ngay.
- Làm vòng mới hoặc làm tiếp sau khi duyệt (`waiting` → `running`) **không** xếp hàng, kể cả khi task cùng loại khác đang chạy.
- `/retry` task kẹt: `queued` chỉ khi cùng hàng đang có task `running` hoặc `queued`.
- Nhiều tin duyệt cùng loại có thể mở cùng lúc; duyệt cái nào trước cũng được. Góp ý bằng chữ vẫn thuộc lượt được bấm sau cùng (luật hiện có).
- Ảnh của mọi SKU vẫn tạo lần lượt ở hàng đợi Flow (một tab, một luồng): "chạy ngay" nghĩa là vào hàng Flow ngay.
- Điều kiện đầu vào giữ nguyên: viết bài cần thông tin đã xác nhận; đăng cần bài đã dịch đạt kiểm và video; quảng cáo cần bài đã đăng.

### 2.4 Huỷ task
- Lệnh: `/cancel A0123 loại NN` (loại: `images`, `write`, `post`, `ads`). Huỷ được task `queued`, `running`, `waiting`, `blocked`. Task `done`, `cancelled` → trả lời trạng thái, không đổi.
- Luôn hỏi lại "Chắc chắn huỷ …?" với **Huỷ hẳn** và **Quay lại**; chỉ **Huỷ hẳn** mới đổi dữ liệu. Bấm lần hai không làm lại.
- Huỷ hẳn:
  - task → `cancelled`, task `queued` kế tiếp chạy;
  - lượt duyệt đang mở của đúng task đó → đóng; bấm nút cũ nhận "Đã xử lý";
  - ô giờ `reserved` của đúng lượt đó → `released`;
  - lượt 01 của luồng mặc định, khi SKU còn ở bước của task đó → `skus.status = cancelled` (như Huỷ trên tin duyệt).
- **Không** huỷ được task `post` hoặc `ads` đang đăng thật (launch_runner đang giữ khoá cho ô của lượt đó) → trả lời "đang đăng, chờ xong rồi huỷ".
- Bài đã đăng và camp đã tạo giữ nguyên; tin trả lời nói rõ điều đó khi task đã đi quá bước đăng hoặc tạo camp.
- Task đang tạo ảnh hay viết bài bị huỷ: việc đang gửi dở (Flow, Gemini) được chạy nốt, nhưng kết quả **không** tạo lượt duyệt, không đổi trạng thái task hay SKU.
- Bảng việc có một nút **🗑 Huỷ việc** mở danh sách task chưa xong (chia trang), mỗi task một nút. Không gắn nút Huỷ cạnh từng dòng vì bàn phím tối đa 10 hàng.

### 2.5 Cấu hình
- **Secrets / infrastructure to add to `.env.example`:** không.
- **Tunable business parameters:** không thêm khóa `settings`. Dùng `board_page_size` cho danh sách huỷ.
- **Enums / named constants:** giá trị `verdict`; nhãn và biểu tượng kết quả; độ dài lý do tối đa (300); dấu câu hỏi lý do fail; loại task và trạng thái giữ hàng; mã hành động menu mới (`m:`).

## 3. Database & interfaces
- **Schema changes:** `None` (các cột `verdict*` đã có; `schedule_slots.state = released` đã có).
- **API / module signatures (dự kiến, plan chốt):**
  - `host_bridge/src/logic/tasks.ts`: tập trạng thái giữ hàng chỉ còn `running` (và `queued` để xếp thứ tự).
  - `host_bridge/src/logic/verdict.ts` (thuần): kiểm lệnh và lý do, trả dòng cần ghi.
  - `host_bridge/src/logic/task-cancel.ts` (thuần): từ task, `approvals`, `schedule_slots`, khoá đăng → các thay đổi cần ghi hoặc lý do từ chối.
  - `routeCommand` thêm `/win`, `/fail`, `/testing`, `/cancel`; menu dựng lại đúng các lệnh này; `setMyCommands` thêm bốn lệnh.
  - Workflow: `image_generation`, `content_writing` kiểm task còn sống trước khi xin duyệt.
- **External services:** không thêm. Telegram và n8n dùng fake sẵn có trong test.

## 4. Acceptance criteria
- [x] `KQT-1` SKU chưa bấm gì hiện `Kết quả: 🧪 Đang test`, kể cả SKU đã huỷ. _(Chưa tick: H0377 đạt; chưa thử SKU `cancelled`.)_ *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix; KQT-10 và KQT-11 chỉ có test đơn vị)*
- [x] `KQT-2` Bấm Win hoặc gõ `/win A0123` → thẻ hiện `🏆 Win`; `skus.status`, task, ô giờ, camp không đổi. `/testing A0123` đưa về Đang test.
- [x] `KQT-3` Bấm Fail hoặc `/fail A0123` không lý do → bot hỏi lý do; chưa trả lời thì không ghi gì; trả lời → `❌ Fail: <lý do>`. `/fail A0123 <lý do>` ghi ngay.
- [x] `KQT-4` `/status` và thẻ SKU mở đầu bằng kết quả; dòng "Luồng chính" chỉ hiện theo luật 2.2. _(Thử tay 2026-12-17: phần mở đầu bằng kết quả đạt; dòng "Luồng chính" chưa thấy trên SKU nào có luồng chính chạy.)_
- [x] `KQT-5` Danh sách SKU trong menu có `🏆` / `❌` đúng mã.
- [x] `KQT-6` Khi một bài đang chờ duyệt, "Viết bài" mới của cùng SKU chạy ngay; hai tin duyệt cùng mở, duyệt tin nào trước cũng được. Áp dụng tương tự cho ảnh. _(Chưa tick: thử tay 2026-12-17 thấy bài 05, 06, 07 cùng có tin duyệt nhưng cả hai lần bấm Viết bài đều rơi vào lúc bài trước đang chạy, nên mới thử được hàng đợi; chưa thử bấm khi chỉ có bài chờ duyệt.)_ *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix; KQT-10 và KQT-11 chỉ có test đơn vị)*
- [x] `KQT-7` Khi một task đang `running`, task mới cùng loại xếp hàng; nó tự chạy ngay lúc task trước sang chờ duyệt.
- [x] `KQT-8` Bảng việc → 🗑 Huỷ việc → chọn task → Huỷ hẳn: task thành đã huỷ, biến khỏi Bảng việc; Quay lại không đổi gì. `/cancel` làm giống vậy. _(Chưa tick: huỷ bài 07 được và biến khỏi Bảng việc; chưa bấm Quay lại.)_ *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix; KQT-10 và KQT-11 chỉ có test đơn vị)*
- [x] `KQT-9` Huỷ task đang chờ duyệt: tin duyệt cũ bấm nhận "Đã xử lý". Huỷ task đăng hay quảng cáo đang chờ giờ: ô giờ thành `released`, không đăng, không tạo camp. _(Chưa tick: chưa bấm nút cũ của bài 07 và chưa kiểm ô giờ `released`.)_ *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix; KQT-10 và KQT-11 chỉ có test đơn vị)*
- [x] `KQT-10` Task `post`/`ads` đang đăng thật không huỷ được và được báo lý do. _(Chưa tick: có unit test `logic-task-cancel.test.ts:176-204`; `meta_dry_run = true` nên chưa dựng tay.)_ *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix; KQT-10 và KQT-11 chỉ có test đơn vị)*
- [x] `KQT-11` Task ảnh hoặc bài bị huỷ giữa lúc đang làm: không có tin duyệt mới, task vẫn là đã huỷ. _(Chưa tick: chưa thử.)_ *(tạm pass 2026-12-18, Bắp Đại Ca chốt: chưa thử đủ trên Telegram; mục lỗi thật sẽ mở lại bằng /bap-fix; KQT-10 và KQT-11 chỉ có test đơn vị)*
- [x] `KQT-12` `check --full` xanh; `telegram.md`, `data_tables.md`, `host_bridge_api.md` cập nhật cùng commit với code; gợi ý lệnh khi gõ `/` có `win`, `fail`, `testing`, `cancel`.

## 5. Edge cases
- `H0316-images-01` (`waiting`, không còn lượt duyệt) và `H0807-post-01` (`running`, không còn ô chờ): huỷ được bằng `/cancel`; dùng làm lần thử thật.
- Task đã `queued` sau một task `waiting` từ trước khi triển khai: chạy ở lần đổi trạng thái kế tiếp của hàng đó, hoặc huỷ bằng `/cancel`.
- Trả lời câu hỏi lý do fail bằng tin không phải reply: đi theo luồng cũ, không ghi kết quả.
- Gõ `/cancel` sai loại hoặc lượt không tồn tại: trả lời cú pháp và các task chưa xong của SKU.
- Huỷ trong lúc n8n hoặc host_bridge lỗi giữa chừng: chạy lại `/cancel` cùng task hoàn tất phần còn thiếu, không báo lỗi vì task đã `cancelled`.
- Hai lệnh cùng SKU gõ sát nhau vẫn chưa có khóa giữa các execution (giới hạn đã biết của `telegram_poller`).

## 6. Change log
- 2026-12-16: created. Thay luật hàng chờ của `TSK-1` và mở rộng Huỷ của `TSK-2`; bật `/win`, `/fail` (trước trả "chưa hỗ trợ") và thêm `/testing`, `/cancel`.
