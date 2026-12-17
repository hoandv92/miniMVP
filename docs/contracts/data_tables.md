# Hợp đồng: n8n Data Tables

Data Tables là bộ nhớ chính, **chỉ workflow ghi**. Không có ràng buộc duy nhất, nên mọi lần ghi bảng `outbound_actions` và `schedule_slots` đều phải **đọc trước rồi mới ghi**, và workflow `launch_runner` chạy từng lượt một (không chạy song song). n8n không có tùy chọn "một lượt một lúc" cho từng workflow (đã xem cài đặt workflow của n8n 3.2.2), nên `launch_runner` tự giữ khóa ở settings `launch_lock` (P5 Task 8, xem bảng settings).

Định nghĩa bảng lưu trong repo ở `n8n/data_tables/<table>.json`. Một script tạo bảng nếu chưa có (task P0). Kiểu cột: `string`, `number`, `boolean`, `date`. Danh sách và JSON lưu dạng `string` (JSON đã mã hóa).

Thời gian lưu ISO 8601 có múi giờ. Giờ đăng tính theo `Asia/Phnom_Penh`.

## skus — một SKU
| Cột | Kiểu | Ghi chú |
| --- | --- | --- |
| `sku` | string | Khóa. Đọc trước khi tạo |
| `fanpages` | string | JSON mảng mã fanpage, ví dụ `["golden_home"]` |
| `name` | string | Tên đã xác nhận |
| `category` | string | |
| `status` | string | Enum bên dưới |
| `status_before_block` | string | Trạng thái trước khi `blocked`, để `/retry` quay về |
| `schedule_mode` | string | Từ P6 (SCH-2, ADS-1): lịch camp của lượt 01 mà `video_watch` ghi, `now` (Camp chạy ngay) \| `tomorrow` (Camp 0:05 ngày mai) \| rỗng. Hàng cũ có thể còn `now` \| `next_day` (lịch bài trước P6, không còn dùng cho bài) |
| `image_round` | number | Vòng ảnh hiện tại, bắt đầu 1 |
| `content_round` | number | Vòng viết bài hiện tại |
| `scene_ids` | string | JSON mảng bối cảnh đã dùng cho SKU |
| `created_at`, `launched_at`, `verdict_at`, `cleaned_at` | date | `launched_at`: `meta_ads` ghi khi camp thật đầu tiên của SKU xong (bất kỳ fanpage, bất kỳ lượt; 2026-12-03) (cùng lúc `status = live`); đã có thì giữ (P6 Task 11) |
| `verdict` | string | Kết quả do Bắp Đại Ca đặt (KQT): `win` \| `failed` \| rỗng = **Đang test**. Chỉ là nhãn: không đổi `status`, task, ô giờ hay camp |
| `verdict_reason` | string | Lý do của `failed` (bắt buộc, tối đa 300 ký tự); `win` và `/testing` xoá |
| `last_error` | string | Thông điệp tiếng Việt, kèm workflow và bước. *(P6 Task 15)* `video_watch` ghi `[video_watch] <message_vi>` khi video vừa chọn bị hỏng (SKU giữ trạng thái, thường `waiting_video`) để lượt im lặng không báo lại cùng file; `Mark SKU ready` xoá |
| `video_file` | string | Video sẽ đăng, đường dẫn tương đối trong thư mục SKU, ví dụ `video/clip.mp4`; `video_watch` ghi khi SKU sang `ready` (VID-1, P5 Task 4) |

**Enum `status`:** `intake`, `analyzing`, `info_review`, `images`, `images_review`, `content`, `content_review`, `translating`, `waiting_video`, `ready`, `scheduled`, `launching`, `live`, `win`, `failed`, `cleaned`, `blocked`, `cancelled`.

`cancelled` (TSK-2, amend 2026-12-02): Bắp Đại Ca bấm Huỷ rồi Huỷ hẳn trên tin duyệt ảnh bộ 01 (`images_review`) hoặc chọn bài 01 (`content_review`) của luồng mặc định. Luồng chính dừng hẳn ở đó: không tự viết bài, không tìm video, không đăng; `/retry` không chạy lại (không phải `blocked`), `error_handler` và `approval_watchdog` không chuyển SKU sang `blocked`. `last_error` giữ ghi chú "Bắp Đại Ca huỷ luồng chính ở bước … Làm tiếp bằng /images, /write, /post"; `status_before_block` không đổi. Làm tiếp bằng `/images`, `/write`, `/post` (các task `NN ≥ 02`, không đổi `skus.status`). Chỉ `telegram_poller` ghi giá trị này (update lọc `sku` + `status` đúng bước đang chờ).

## tasks — mỗi việc chạy trên một SKU (TSK-1, amend 2026-12-02)
Mỗi việc (bộ ảnh, viết bài, đăng bài; sau này quảng cáo) là một dòng có số lượt riêng theo (SKU, loại). `blocked` và `/retry` theo task: một task kẹt không khóa SKU và không giữ hàng của loại đó. `skus.status` vẫn là trạng thái của luồng mặc định sau `/intake`; `/status` tóm tắt từ các dòng `tasks` (và `skus.status`).

| Cột | Kiểu | Ghi chú |
| --- | --- | --- |
| `task_id` | string | Khóa, `<SKU>-<type>-<NN>`, ví dụ `GF393-images-02`. Duy nhất nhờ số lượt; đọc trước khi ghi |
| `sku` | string | SKU in hoa |
| `type` | string | `images` (bộ ảnh `02_images\set_NN\`; bộ 01 là `02_images\`), `write` (bài `03_content\post_NN\`; bài 01 là `03_content\`), `post` (một lượt đăng, khóa chống trùng `SKU:fanpage:post:NN`). `ads` (P6 Task 5, ADS-1, ADS-2): một lần tạo quảng cáo cho một bài trên một fanpage; luồng mặc định mở **một task mỗi fanpage của lượt đăng 01** sau khi bài lên (P6 Task 12: `NN` đếm theo SKU, fanpage đầu là 01, các fanpage sau 02, 03…; `input` `{"fanpage", "post_run": 1, "post_id", "video", "camp_schedule"}`, `post_id` trống khi bài mới chạy thử), các lượt khác qua `/ads SKU`; hàng chờ riêng theo SKU (không khóa `post`), task `ads` `queued` (mọi lượt, kể cả 01) tự chạy khi hàng trống; khóa chống trùng `SKU:fanpage:message_template`, `SKU:fanpage:campaign`, `SKU:fanpage:adset:NN`, `SKU:fanpage:ad:NN` |
| `run_no` | number | Lượt `NN` (1..99) theo (SKU, loại): lượt cao nhất + 1. SKU cũ chưa có dòng nào mà đã có bộ ảnh / bài / bài đăng thì cái đã có là lượt 01, task mới là 02 (không chuyển file) |
| `status` | string | `queued` → `running` ⇄ `waiting` (chờ Bắp Đại Ca duyệt hoặc chọn) → `done` \| `blocked` \| `cancelled`; `blocked` → (`/retry`) `running`, hoặc `queued` khi hàng cùng loại đang bận |
| `step` | string | Bước đang làm trong task, cùng tên với `skus.status` (`images`, `images_review`, `content`, `content_review`, `translating`, `scheduled`, `launching`…); `/retry` chạy lại từ bước này. Rỗng khi task chưa chạy |
| `round` | number | Vòng duyệt hiện tại của task `images` / `write` (bắt đầu 1, `0` là chưa có vòng); `/retry` bắt đầu lại từ vòng này |
| `input` | string | JSON phẳng: task dùng gì, ví dụ `{"set":2,"idea":"bãi biển"}`, `{"post":1,"video":"video/clip2.mp4","fanpage":"steelman"}`. Tối đa 20 khóa; khóa cụ thể do workflow của từng lệnh quyết |
| `last_error` | string | Thông điệp tiếng Việt gần nhất (kèm workflow và bước) |
| `status_before_block` | string | `status` của task ngay trước khi `blocked` (`running`, `waiting`, `queued`) |
| `created_at`, `updated_at` | date | |

**Luật** (`host_bridge/src/logic/tasks.ts`, `/logic/task-*`):
1. **Lượt:** `/logic/task-next-run`. Dòng trùng `task_id` (không có ràng buộc duy nhất) tính một lần, dòng có `updated_at` mới nhất thắng; `run_no` thiếu thì đọc `NN` cuối `task_id`. Quá 99 lượt thì từ chối (`TASK_RUN_LIMIT`).
2. **Bắt đầu hay xếp hàng:** `/logic/task-start`. Cùng SKU cùng loại đã có task `queued`/`running` → task mới `queued`; khác loại, khác SKU, hay task cùng loại đang `waiting` (chờ duyệt) hoặc đã `done`/`blocked`/`cancelled` → `running` (KQT, thay luật hàng của TSK-1). Trả về nguyên dòng để ghi. Vòng mới của một task đang chờ (`waiting` → `running`) không bao giờ xếp hàng.
3. **Task kế tiếp khi một task kết thúc** (`done`, `blocked`, `cancelled`): `/logic/task-next-queued`. Hàng còn task `running` → chưa chạy gì; ngược lại chạy task `queued` có lượt nhỏ nhất (rồi `created_at` cũ nhất). `/logic/task-track` làm luôn việc này (Task 7): sau mỗi lần ghi, ở mỗi hàng vừa có thay đổi mà không còn task `running` (kể cả khi task trước vừa sang `waiting`), task `queued` đầu tiên **tự chạy được** (`images` và `write` lượt ≥ 02) được ghi `running` và trả trong `starts`; `task_track` chạy `image_generation` (bộ ảnh), `content_writing` (bài, hoặc `khmer_translation` khi task dừng ở bước `translating` rồi được `/retry` lúc hàng bận) cho nó (không chờ) và báo Telegram khi task đó vốn nằm trong hàng chờ (`from_queue`). Task `queued` lượt 01 (`/retry` của luồng mặc định khi hàng bận) không tự chạy, cũng không chặn bộ ảnh xếp sau nó.
4. **`/retry SKU [loại] [NN]`** (`/logic/route-command` với `task_rows`): đúng một task `blocked` → chạy lại task đó; nhiều → hỏi lệnh nào; không có → `/retry` cũ theo `skus.status` (có nêu loại thì chỉ khi `/retry` cũ chạy lại đúng loại đó).
5. **Tóm tắt `/status`:** `/logic/task-summary`.

**Luồng mặc định sau `/intake` (Task 5):** việc ảnh là task `images` lượt 01, viết bài + dịch Khmer là `write` lượt 01, video + lịch + đăng (mọi fanpage của SKU, `video_watch` + `launch_runner`) là **một** task `post` lượt 01. Mỗi node ghi `skus.status` của luồng này nối thêm một nhánh phụ tới sub-workflow `task_track` (đọc mọi dòng `tasks` của SKU, gọi `/logic/task-track`, chèn hoặc cập nhật từng dòng trả về; lỗi của nó chỉ báo, không chặn luồng và không khóa SKU). Nhánh phụ nằm cao hơn node kế tiếp để n8n (thứ tự v1) chạy nó trước. Ánh xạ `skus.status` → task:

| `skus.status` vừa ghi | Task (lượt 01) |
| --- | --- |
| `images` | `images` `running`, bước `images`, vòng = `image_round` |
| `images_review` | `images` `waiting`, bước `images_review`, vòng = `image_round`; Bắp Đại Ca duyệt xong → `running` (không còn bước nâng 2K, `NOUP`) |
| `content` | `images` `done`; `write` `running`, bước `content`, vòng = `content_round` |
| `content_review` | `write` `waiting`, vòng = `content_round` |
| `translating` | `write` `running`, bước `translating` |
| `waiting_video` | `write` `done`; `post` `waiting`, bước `waiting_video` |
| `ready` | `post` `waiting`, bước `ready`, `input` `{"video": video_file}` |
| `scheduled` | `post` `running`, bước `scheduled` |
| `launching` (`launch_runner` xong một ô) | `post` `running`, bước `launching`; `done` khi `/logic/launch-finish` trả `post_done` (bài thật và SKU không còn ô `reserved`/`dry_run` nào khác). Chạy thử cũng kết thúc task khi mọi ô của lượt đã chạy thử (không còn ô `reserved`), để `/post` xếp hàng sau không bị giữ mãi; ô `dry_run` của lượt 01 vẫn được đăng thật khi tắt chạy thử |
| `blocked` (`error_handler`, `approval_watchdog`, trần vòng ảnh / vòng bài) | task của bước `status_before_block` thành `blocked` với `last_error`; `status_before_block` của task = trạng thái task trước đó |

SKU cũ (đã có hàng `skus`, chưa có dòng `tasks`): không ghi bù. Lần đầu luồng mặc định của SKU đó tới một bước ở trên thì dòng lượt 01 được tạo; riêng `blocked` không tạo dòng mới (SKU giữ `/retry` cũ theo `skus.status`). Task `cancelled` không bị luồng mặc định ghi đè.

**Huỷ (TSK-2, amend 2026-12-02):** Huỷ hẳn trên tin chờ duyệt (`/logic/approval-cancel`, `telegram_poller`) ghi task của lượt duyệt đó thành `cancelled` (bước `images_review`, `content_review` hoặc `post_choice`; `last_error` "Bắp Đại Ca bấm Huỷ ở bước …"): `images_set_NN` → `images` NN, `content_post_NN` → `write` NN, `post_run_NN` → `post` NN (chỉ task đó dừng); `images` / `content` → lượt 01, và `skus.status` → `cancelled` khi SKU còn ở đúng bước đó. Task `cancelled` là đã đóng: không thêm vòng, không làm bước sau, `/retry` và `/status` không coi là kẹt. `ads_choice` (câu hỏi của `/ads`, P6 Task 14) chưa có task: Huỷ hẳn không ghi dòng `tasks` nào, chỉ dừng hộp thoại.

**Bộ ảnh `/images` (Task 7, IMG-3):** task `images` lượt `NN ≥ 02`, `input` `{"set": NN, "idea": "..."}`; bộ `NN` = lượt `NN`, bộ 01 luôn là của luồng mặc định (kể cả SKU chưa có bộ 01). `telegram_poller` ghi dòng `queued`, `task_track` chạy ngay khi hàng rảnh. `image_generation` (tham số `set`) ghi task này thay vì `skus`: vòng bắt đầu `running` bước `images` (vòng N), album gửi xong `waiting` bước `images_review`, Duyệt → `done` (không còn bước nâng 2K, `NOUP`); trần vòng hoặc hết hạn duyệt → `blocked` bước `images_review`; lỗi workflow → `error_handler` đọc thẻ `[task=...]` → `blocked` (bước giữ nguyên). `skus.status`, `skus.image_round`, `skus.scene_ids` không bao giờ đổi vì bộ `NN ≥ 02`; bảng `scenes` (`uses`, `last_used_at`) vẫn cộng như mọi bộ.

**Bài `/write` (Task 8, TXT-3):** task `write` lượt `NN ≥ 02`, `input` `{"post": NN, "idea": "..."}` (khi chọn bài xong, bước `translating`, `content_writing` ghi thêm `post_source` `ai`\|`user` và `user_warnings` để `/retry` dịch Khmer lại không biến bài Bắp Đại Ca sửa thành bài `ai`); bài `NN` = lượt `NN` (`03_content\post_NN\`), bài 01 luôn là của luồng mặc định. `telegram_poller` ghi dòng `queued`, `task_track` chạy ngay khi hàng `write` của SKU rảnh (bài 01 đang viết giữ hàng; đang chờ chọn thì không, KQT). `content_writing` và `khmer_translation` (tham số `post`, `task_id`) chỉ chạy bài `NN` khi task đang `running` (thay cho `skus.status`), và ghi task thay vì `skus`: mỗi vòng `running` bước `content` (vòng N), 3 nháp gửi xong `waiting` bước `content_review`, chọn bài xong `running` bước `translating`, Khmer qua kiểm và ghi file xong `done`; hết vòng viết hoặc hết hạn chọn bài → `blocked` bước `content_review`; lỗi workflow → `error_handler` đọc thẻ `[task=...]` → `blocked`. `skus.status`, `skus.content_round` không bao giờ đổi vì bài `NN ≥ 02`; không tìm video, không đăng.

Ghi dòng `tasks`: chỉ `telegram_poller` và các workflow của task ghi (qua `task_track`); đọc mọi dòng của SKU ngay trước khi tạo task rồi ghi ngay sau đó. Hai lệnh cùng loại xử lý chồng lên nhau có thể lấy trùng số lượt (không có ràng buộc duy nhất): workflow nối dây (Task 5) phải tạo task tuần tự trong một execution của `telegram_poller`; dòng trùng `task_id` nếu có vẫn chỉ tính một lần. Từ TGL-3 mỗi update Telegram là một execution riêng, nên hai lệnh cùng loại gõ sát nhau chạy ở hai execution và chưa có khóa chung giữa chúng.

## outbound_actions — mỗi hành động ra ngoài
| Cột | Kiểu | Ghi chú |
| --- | --- | --- |
| `idempotency_key` | string | `SKU:fanpage:action[:seq]`, ví dụ `A0123:golden_home:post:02`, `A0123:golden_home:adset:02`. `video_upload` và `post` luôn theo lượt đăng: `SKU:fanpage:video_upload:NN`, `SKU:fanpage:post:NN` (LCH-2, amend 2026-12-02); hàng P5 không có `NN` (ví dụ `GF393:steelman:post`) là lượt 01 |
| `sku`, `fanpage` | string | |
| `action` | string | `video_upload`, `post`, `message_template`, `campaign`, `adset`, `ad`, `pancake_photos`, `pancake_quick_reply`, `report_row` |
| `state` | string | `started` → `done` \| `failed` |
| `external_id` | string | Mã do Meta / Pancake trả về. Với `video_upload` là `<video_id>:<upload_session_id>` của phiên tải nhiều phần trên Page (quyết định 0009, cập nhật 2026-11-27), ghi ngay khi lệnh `start` trả lời. Hàng cũ của cách tải Resumable giữ handle dài (mỗi khúc 1 MB một dòng khoảng 207 ký tự): host_bridge vẫn đọc tối đa 200.000 ký tự để báo `LAUNCH_UPLOAD_ID_INVALID` rõ ràng |
| `payload_summary` | string | Tóm tắt không chứa secret (tên camp, ngân sách, giờ). `launch_runner`: `ô <slot_at> · <video> (<byte> byte)` hoặc `ô <slot_at> · post_km <fanpage>` |
| `created_at`, `updated_at` | date | |

**Quy tắc chống trùng:**
1. Tìm theo `idempotency_key`. `done` thì bỏ qua và dùng `external_id`.
2. `started` mà không có `external_id` (đứt giữa chừng): **tra phía ngoài trước** (Meta: tìm camp hoặc nhóm theo tên; bài đăng: tìm theo nội dung và thời điểm; Pancake: tìm phím tắt). Thấy thì ghi `done` + `external_id`. Không thấy mới gọi tạo.
3. Chưa có dòng: ghi `started` trước, gọi API, rồi ghi `done`.
4. `failed`: tạo lại (ghi `started`, gọi API, ghi `done`).
5. `started` mà đã có `external_id` (API đã trả mã nhưng chưa kịp ghi `done`): coi như xong, bỏ qua, dùng mã đó và sửa dòng thành `done`.
6. Nhiều dòng cùng khóa: dòng đã xong (`done`, hoặc `started` có `external_id`) thắng vì vật đã có ở phía ngoài; ngoài ra dùng dòng mới nhất theo `updated_at` (rồi `created_at`). `state` lạ thì dừng, không đoán.
7. Chạy thử (`meta_dry_run`, `pancake_dry_run`): không gửi gì ra ngoài, ghi thẳng `done` với `external_id = "DRY_RUN"`; chạy thử lần hai bỏ qua. Chạy thật bỏ qua mọi dòng `DRY_RUN`, nên tắt chạy thử thì hành động được tạo thật đúng một lần.

8. **Theo lượt đăng (LCH-2, amend 2026-12-02, Task 9):** `video_upload` và `post` có khóa `...:NN` với `NN` = lượt của task `post` (lượt 01 = luồng mặc định; `/post` là 02 trở lên). Các quy tắc 1–7 áp dụng **trong một lượt**: thử lại cùng lượt không bao giờ sinh bài thứ hai; lượt mới trên cùng fanpage là bài mới, không bị bỏ qua vì lượt cũ đã `done`. Lượt 01 đọc cả hàng P5 không có `NN` lẫn hàng `:01` (Reel `2202886183639873` của GF393 vẫn là lượt 01 `done`, luồng mặc định không đăng lại). Khi đã có hàng, khóa trả về và mọi hàng ghi tiếp (repair, `started`) giữ **đúng khóa của hàng đó** (hàng P5 giữ khóa không có `NN`), để các node lọc theo khóa của `launch_runner` (`Upload started`, `Post done`, `Post found`, `Mark outbound failed`) vẫn trúng hàng; chưa có hàng nào thì ghi khóa `...:NN`. Hàng `DRY_RUN` của lượt `NN` không chặn lượt khác (khóa khác) và chạy thật bỏ qua chúng (quy tắc 7). Gửi `run` cho hành động khác `video_upload`/`post` bị từ chối (`OUTBOUND_RUN_UNSUPPORTED`); các hành động đó vẫn dùng `seq`.

9. **Các bước camp (ADS-1, P6 Task 9; Bắp Đại Ca chốt 2026-12-03):** khóa `SKU:fanpage:message_template` và `SKU:fanpage:campaign` (dùng chung cho mọi lượt `ads`, không có `NN`), `SKU:fanpage:adset:NN` và `SKU:fanpage:ad:NN` (`NN` = lượt của task `ads`). Ngoài quy tắc 1–7: mẫu tin nhắn (tên = SKU) và camp (tên đúng `SKU | PAGE | Mess`) **luôn tra tên trên Meta trước khi tạo**, kể cả khi chưa có hàng hay hàng `failed`; thấy đúng một thì dùng lại và ghi `done` + mã, không tạo trùng. Nhóm và quảng cáo tra tên khi `started` không mã (quy tắc 2) **hoặc `failed`** (lần trước lỗi nhưng Meta có thể đã tạo xong; Bắp Đại Ca chốt 2a, 2026-12-03), và **bỏ qua các mã đã ghi ở hàng `done`/`started` của lượt khác** (hai `/ads` cùng bài cùng ngày cho cùng tên). So đúng tên, không theo tiền tố. Nhiều kết quả cùng tên → dừng, báo Bắp Đại Ca. Camp cùng tên chỉ còn bản đã lưu trữ hoặc đã xoá → dừng, báo, không tạo camp mới cùng tên. Nhóm hoặc quảng cáo cùng tên đã lưu trữ hoặc đã xoá → bỏ qua, tạo mới (1a). Chạy thử không bao giờ tra Meta. Luật ở `POST /logic/ad-step` (`decideAdStep` trong `host_bridge/src/logic/ads.ts`). Creative của quảng cáo **không có khóa riêng**: nó thuộc bước `ad` (hàng `SKU:fanpage:ad:NN` ghi `started` trước khi tạo creative, `done` + mã quảng cáo sau khi tạo quảng cáo); lỗi giữa hai lệnh để lại hàng `ad` chưa xong, lần sau tra quảng cáo theo tên trước nên không có hai quảng cáo, chỉ có thể dư creative không dùng (P6 Task 11).

Luật nằm ở `POST /logic/decide-outbound` (`host_bridge/src/logic/outbound.ts`, P5 Task 5, LCH-2 Task 9); khóa: SKU in hoa, fanpage chữ thường, `seq` / lượt hai chữ số.

## schedule_slots — ô giờ đăng
| Cột | Kiểu | Ghi chú |
| --- | --- | --- |
| `slot_at` | date | Giờ Campuchia, đúng mốc `interval_min` (3 phút từ 2026-12-03; trước 15) |
| `kind` | string | `post` (trống = `post`, mọi hàng trước P6) hoặc `ads` (ô camp, ADS-1). Ô `post` luôn xếp `now` và không bao giờ có cảnh báo trễ (SCH-2); ô `ads` có lịch "chạy ngay" hoặc 0:05 ngày lịch kế tiếp và có cảnh báo trễ. **Hai hàng chờ riêng** (P6 Task 6): khoảng cách `interval_min`, ô trống sớm nhất và ô đã giữ của cặp chỉ xét hàng **cùng `kind`**; ô camp không chiếm, không chặn ô bài và ngược lại. Giá trị khác → `SCHEDULE_SLOT_KIND_INVALID` (kể cả hàng `used`; chỉ hàng `released` không bị kiểm). Cột có trong `n8n/data_tables/schedule_slots.json` từ P6 Task 6 (`create-tables.mjs` thêm cột còn thiếu). Workflow ghi ô bài (`video_watch`, `post_request` "Insert slots") để trống (= `post`); mọi workflow đọc bảng (`video_watch`, `post_request`, `launch_runner`) gửi `kind` cho host_bridge. *(P6 Task 12)* `launch_runner` ghi ô camp (`kind = ads`, `run_no` = lượt task `ads`, `post` = 1, `video_file` = video của bài) khi bài lượt 01 xong ("Insert camp slot", theo `/logic/camp-after-post`), đổi ô camp `dry_run` cũ sang `released` khi bài thật thay bài chạy thử, và đánh dấu ô camp `used`/`dry_run` theo `id` sau `meta_ads` |
| `sku`, `fanpage` | string | |
| `state` | string | `reserved` → `used` \| `released`; chạy thử: `reserved` → `dry_run` (→ `used` khi tắt chạy thử rồi đăng thật) |
| `used_at` | date | `run_at` của lượt `launch_runner` đã dùng ô (ghi khi `state` thành `used` hoặc `dry_run`): là lúc lượt **bắt đầu**, không phải lúc bài lên trên Meta (bài lên sau vài phút tải và xử lý video). `/logic/due-slots` đo khoảng cách `interval_min` (15 phút) của đăng bù từ cột này, làm tròn xuống phút (P5 Task 3) |
| `run_no` | number | Lượt đăng (task `post` NN) mà ô này đăng; khóa chống trùng `...:NN` (LCH-2, Task 9). Trống = lượt 01 (mọi ô P5 và `video_watch`) |
| `post` | number | Bài được đăng: 1 = `03_content\`, NN = `03_content\post_NN\`. Trống = bài 01 |
| `video_file` | string | Video của lượt, ví dụ `video/GF393_05.mp4`. Trống = `skus.video_file` (chỉ cho lượt 01; ô lượt ≥ 02 thiếu video thì `LAUNCH_VIDEO_FILE_MISSING`) |

**Lượt đăng trên ô (LCH-2, Task 9):** `/logic/plan-slots` (nhận `run_no`, `post`, `video_file`) giữ ô theo (sku, fanpage, **lượt**): lượt 02 trên một fanpage có ô riêng dù lượt 01 còn giữ ô ở đó; hàng chờ 15 phút vẫn chung mọi SKU, fanpage và lượt. *(ADS-1, P6 Task 6)* Ô giữ theo (sku, fanpage, `kind`, lượt): ô camp lượt 01 không phải ô bài lượt 01, hai lượt camp của cùng SKU + fanpage là hai ô; hàng chờ chung mọi SKU, fanpage và lượt **trong cùng `kind`**. `/logic/due-slots` và `/logic/launch-target` trả `run_no`, `post`, `video_file` của ô. Ô lượt ≥ 02 chỉ chạy khi task `post` NN đang `running` (khi bên gọi gửi `tasks`; `skus.status` không chặn nó); ô lượt 01 theo `skus.status` như cũ. Cột có giá trị nhưng không phải số 1..99 thì từ chối (`SCHEDULE_SLOT_RUN_INVALID`), không đoán. **Task 10 phải:** truyền ba cột này (và `tasks`) trong thân `launch-target` / `plan-slots` (`launch_runner`, `video_watch` hiện chỉ gửi `slot_at`, `sku`, `fanpage`, `state`, `used_at`), và cho `Mark slot used` lọc theo `id` của ô (`target.slot_id`) thay vì sku + fanpage + state, vì một cặp có thể có ô của hai lượt.

**Trạng thái `dry_run` (P5 inspect 2026-11-27):** lượt chạy thử (`meta_dry_run = true`) không tiêu ô giờ và không đổi SKU: ô thành `dry_run` với `used_at` = `run_at` của lượt thử, SKU giữ `scheduled` (hoặc `launching` nếu là fanpage thứ hai sau một bài thật). Khi chạy thử còn bật, ô `dry_run` không bao giờ tới hạn lại (mỗi ô chạy thử đúng một lần, không lặp mỗi phút) nhưng vẫn giữ khoảng cách 15 phút cho các ô sau như một hàng `used`. Khi `meta_dry_run = false`, `/logic/launch-target` (và `/logic/due-slots` với `dry_run: false`) coi ô `dry_run` như `reserved`: tới hạn lại, đã qua giờ thì đăng bù với cảnh báo trễ như thường, và khoảng cách tính từ các hàng `used` thật. Lượt thật xong thì ô thành `used`. Các hàng `outbound_actions` `DRY_RUN` của lượt thử vẫn nằm đó; chạy thật bỏ qua chúng (quy tắc 7). `/logic/plan-slots` coi ô `dry_run` là ô đã giữ của cặp (sku, fanpage) đó và là ô bận với SKU khác.

## approvals — lượt chờ duyệt
| Cột | Kiểu | Ghi chú |
| --- | --- | --- |
| `approval_id` | string | Ngắn, dùng trong `callback_data` |
| `sku`, `stage` | string | `info`, `images` (bộ ảnh 01), `images_set_NN` (bộ ảnh `NN ≥ 02` của `/images`, ví dụ `images_set_02`; IMG-3, Task 7), `content` (bài 01), `content_post_NN` (bài `NN ≥ 02` của `/write`, ví dụ `content_post_02`; TXT-3, Task 8), `post_run_NN` (câu hỏi của `/post`, LCH-2), `ads_choice` (hai câu hỏi của `/ads`: bài, lịch camp; ADS-2, P6 Task 14; chưa có task nên hết hạn hay Huỷ không khóa SKU, không chặn task nào), `intake_info` (mọi câu hỏi và bảng tóm tắt của hộp thoại `/intake`, INT-3, P6 Task 18: chạy khi SKU còn trong `inbox`, chưa có hàng `skus`; hết hạn hay Huỷ không chuyển thư mục, không tạo gì, không khóa SKU; còn mở thì `/intake` lần hai trả lời "đang chờ"), `schedule`, `scene_suggestion`, `video_choice` |
| `resume_url` | string | Địa chỉ tiếp tục của node Wait (chỉ gọi trong máy) |
| `state` | string | (TSK-2: câu hỏi "Chắc chắn huỷ?" dùng chính lượt duyệt đang `waiting`, không thêm dòng; Huỷ hẳn → `answered`) `waiting` → `awaiting_text:<choice>:<update_id>` (`edit` hoặc `fb`, hoặc với `intake_info` một trong `many`, `price`, `promo`, `agetext`, và mã update Telegram của lần bấm, ví dụ `awaiting_text:fb:123456`; dòng cũ không có mã vẫn đọc được) → `answered` \| `expired` \| `resume_failed`. Tin chữ trả lời lượt chờ chữ được bấm sau cùng |
| `telegram_message_id` | number | Để sửa tin, gỡ nút sau khi bấm |
| `created_at`, `reminded_at`, `expires_at` | date | |

## feedback — góp ý
`sku`, `stage` (`images` \| `images_set_NN` \| `content` \| `content_post_NN` \| `info`; `round` của `images_set_NN` là vòng của bộ đó, của `content_post_NN` là vòng viết của bài đó; bài `NN` chỉ đọc góp ý của chính nó), `round`, `image_no` (rỗng nếu không theo ảnh), `text`, `created_at`.

## scenes — thư viện bối cảnh
`scene_id`, `description_vi`, `description_en` (đưa vào prompt), `categories` (JSON mảng), `uses`, `wins`, `last_used_at`, `active`. Dữ liệu khởi đầu: `sop/scenes_seed.csv`.

## post_history — bài đã đăng
`fanpage`, `sku`, `opening_line`, `post_id`, `posted_at`. Mỗi lượt đăng thật (kể cả lượt `/post` ≥ 02) ghi một dòng; `opening_line` lấy từ `post_vi.txt` của bài đã đăng (`/logic/launch-inputs` trả `post_vi_path`). Câu mở đầu đã dùng trên fanpage trong `opening_history_days` ngày: với `/post` chỉ **cảnh báo** (`/logic/post-run-check` trả `warnings_vi`), không chặn; với bài nháp vẫn là luật `TXT-1`. `post_id` có dấu `_` (`<page_id>_<n>`) là bài `/feed`; chỉ có chữ số là mã video: Reel (mã Reel = mã video, hợp lệ) hoặc video chưa tìm được mã bài; loại cụ thể chỉ nằm trong tin Telegram (không có cột riêng, 2026-11-27), P6 phải kiểm trước khi tạo quảng cáo. `launch_runner` ghi một dòng cho mỗi bài thật (không ghi cho chạy thử), đọc trước theo `post_id`; `opening_line` là dòng có chữ đầu tiên của `03_content/post_vi.txt` (tiếng Việt, vì `/logic/check-opening` so với câu mở đầu của bài nháp tiếng Việt); `posted_at` là `created_time` của Meta theo giờ `+07:00` (P5 Task 8).

## settings — tham số
Hai cột `key`, `value`, đều kiểu string (workflow tự đổi sang số hoặc boolean khi đọc). Mỗi khóa một dòng. `n8n/scripts/create-tables.mjs` chỉ thêm khóa còn thiếu, không ghi đè giá trị đã có.

Offset Telegram không nằm trong bảng này (bỏ khóa `telegram_offset`, TGL-3): host_bridge giữ nó trong `<CAMFLOW_DATA_ROOT>\logs\telegram_offset.json` và ghi sau mỗi update n8n nhận (2xx). Dòng `telegram_offset` còn sót trong bảng đang chạy (hay trong seed `n8n/data_tables/settings.rows.json`) không workflow nào đọc hay ghi.

| Khóa | Giá trị khởi đầu | Ghi chú |
| --- | --- | --- |
| `telegram_chat_id` | (Bắp Đại Ca nhập) | Chỉ nhận lệnh từ chat này; Webhook của `telegram_poller` trả giá trị này cho host_bridge (TGL-3) |
| `start_time` | `00:05` | |
| `interval_min` | `3` | Khoảng cách tối thiểu giữa hai lượt, dùng cho cả hàng chờ bài và hàng chờ camp (SCH-2, amend 2026-12-03; trước `15`). Bảng đang chạy đổi giá trị ở Task 3 |
| `timezone` | `Asia/Phnom_Penh` | |
| `images_per_set` | `6` | |
| `image_aspect_ratio` | `1:1` | Tỉ lệ khung mọi ảnh Flow của SKU (IMG-2, FLW-9, amend 2026-12-04). `image_round` đặt cho `defaults.aspectRatio` và từng cảnh; thiếu hoặc rỗng thì job lỗi, không gửi sang Flow. AI viết kịch bản không chọn tỉ lệ. Dạng `rộng:cao`, ví dụ `1:1`. |
| `quick_reply_images` | `6` | 5–6 ảnh đầu cho mẫu `/SKU` |
| `max_image_rounds` | `10` | Trần an toàn số vòng duyệt ảnh (IMG-4, amend 2026-12-02): vòng chỉ kết thúc khi Bắp Đại Ca bấm Duyệt; tới trần thì dừng và báo cách tăng trần hoặc làm tay. Trước 2026-12-02 là chặn cứng 3 vòng |
| `max_content_rounds` | `3` | |
| `write_max_images` | `6` | *(Amend 2026-12-12, TXT-5)* Số ảnh tối đa gửi cho bước viết bài: `brief.reference_images` trước, rồi các ảnh còn lại của `brief.analysis_images` (ảnh bước phân tích đã đọc), bỏ trùng; mặc định 6 (trước là 3). *(Amend 2026-12-11, INT-2)* Ảnh là các ảnh `brief.reference_images` mà bước phân tích đã chọn (SKU phân tích trước amend, brief không có `analysis_images`, quay về cách chọn `pick_source` theo luật `INT-4`: ảnh JPG/WEBP trước, tối đa `write_max_images` ảnh, tổng 14 MB). Mô tả cũ: số ảnh gốc của sản phẩm (`00_source`, chọn như bước phân tích: `POST /files/read-images` với `pick_source`) gửi kèm mỗi lượt viết bài nháp (TXT-1, amend 2026-12-11); số nguyên 1–6, ngoài khoảng thì `SETTING_INVALID`. Không dùng ảnh AI đã sinh. |
| `trash_days` | `7` | |
| `approval_remind_hours` | `12` | |
| `approval_expire_hours` | `48` | |
| `budget_vnd_default` | `222222` | AD defaults |
| `budget_vnd_cap` | (Bắp Đại Ca đặt) | Trần cứng; thiếu thì không tạo camp |
| `age_min_default`, `age_max_default` | `18`, `45` | Tuổi nhắm quảng cáo (người mua). `meta_ads` dùng hai khóa này khi `product_info.txt` không có `ad_age_min`/`ad_age_max` (INT-3); không bao giờ đọc tuổi và giới tính người dùng trong brief (brief là người dùng sản phẩm, AI đoán; Bắp Đại Ca chốt 2026-12-04). Nhắm mọi giới tính. |
| `explore_ratio` | `0.3` | |
| `recent_scene_window` | `10` | |
| `opening_history_days` | `60` | |
| `report_time` | `09:00` | Giả định G5 |
| `flow_model` | `Nano Banana 3` (đổi từ "Nano Banana 2.1" khi gỡ nâng 2K, `NOUP`) | Tên hiển thị trong menu model. Chế độ `agent` bắt buộc có (dòng đầu kịch bản lô nêu model); để trống thì host_bridge từ chối job (`AGENT_MODEL_MISSING`) |
| `flow_send_interval_ms` | `6000` | |
| `flow_project_switch_rest_ms` | `60000` | Nghỉ trước lượt Send đầu tiên trên Project khác (0–3 600 000; `0` là tắt). n8n đưa vào `defaults.projectSwitchRestMs` của job Flow |
| `flow_restart_browser_on_project_switch` | `true` | `true`: đóng hẳn rồi mở lại Chrome của module (cùng hồ sơ) trước lượt Send đầu tiên trên Project khác. n8n đưa vào `defaults.restartBrowserOnProjectSwitch` (kiểu boolean) của job Flow |
| `flow_mode` | `agent` | `agent` (chính: lô prompt JSON, một lần Send mỗi lô) hoặc `direct` (dự phòng: Direct Canvas, một lần Send mỗi cảnh). n8n đưa vào `defaults.flowMode` của job Flow; một job giữ nguyên chế độ từ đầu đến cuối, không tự đổi khi lô hỏng (FLW-7) |
| `flow_agent_batch_size` | `3` | Số cảnh tối đa mỗi lần Send ở chế độ `agent` (1–5; bộ 6 ảnh chạy 3 + 3). n8n đưa vào `defaults.agentBatchSize` (kiểu số) của job Flow |
| `gemini_model_text`, `gemini_model_vision` | (model Flash hiện hành) | Tra khi cài; không ghi cứng trong workflow |
| `meta_app_id` | (mã app Meta) | Không phải secret. Từ 2026-11-27 không còn dùng: tải video nhiều phần trên `/<PAGE_ID>/videos` không cần mã app (quyết định 0009, cập nhật 2026-11-27). Giữ hàng để dùng sau |
| `meta_dry_run` | `true` | `true`: ghi lệnh định gọi vào nhật ký thay vì gọi Meta |
| `pancake_dry_run` | `true` | Tương tự cho Pancake |
| `launch_paused` | `false` | `/pause`, `/resume` |
| `launch_lock` | (trống) | Chỉ `launch_runner` ghi (upsert, không cần có sẵn trong `settings.rows.json`): `<execution id>\|<hạn ISO>` khi bắt đầu một lượt có ô tới hạn, trống khi xong hoặc khi dừng vì lỗi đã biết. Lượt khác thấy khóa còn hạn thì bỏ qua phút đó. Hạn 65 phút, dài hơn `executionTimeout` 60 phút của workflow, nên lượt chết giữa chừng không giữ khóa mãi. Một khóa cho cả ô bài và ô camp (P6 Task 12): mỗi lượt chạy đúng một ô, không bao giờ một bài và một camp song song. Lượt `launch_runner` hỏng mà chưa tự nhả khóa (lỗi không bắt được, quá giờ) thì `error_handler` nhả: chỉ khi khóa là của chính execution hỏng (`execution.id` của Error Trigger trùng phần trước `\|`) hoặc đã hết hạn, và chỉ ghi trống nếu ô vẫn còn đúng giá trị đã đọc (update lọc `key` + `value`), nên khóa của lượt mới không bị xóa. Lỗi của `meta_page_post` không nhả (lượt `launch_runner` gọi nó vẫn đang chạy và tự nhả). Không sửa tay trừ khi chắc không có lượt nào đang chạy |
| `sku_pattern` | `^[A-Z][A-Z0-9]{2,15}$` | Giả định |
| `flow_model_small` | `Nano Banana 2.1` | Model Flow cho SKU có `size_sensitive = true` trong brief (hàng nhạy cảm cỡ: túi, đồng hồ, phụ kiện; spec `FMS`, `FMS-2`). Tên đúng như menu model của Flow. Thiếu hoặc trống ⇒ `Nano Banana 2.1`. Trùng `flow_model` ⇒ mọi SKU dùng một model, không có chuyển dự phòng. Model còn lại của cặp (`flow_model` hoặc `flow_model_small`) là model dự phòng khi model đầu hết hạn mức Flow. |
| `scale_anchor` | `on` | Công tắc ảnh mỏ neo tỉ lệ (spec `ANC`, `ANC-8`). `on` (không phân biệt hoa thường, bỏ khoảng trắng): cảnh có người của SKU có `scale_anchor_file` trong brief nhận ảnh mỏ neo làm ảnh tham chiếu cuối cùng cùng một câu cố định, và bộ chấm nhận ảnh mỏ neo cùng `image_facts`. `off`: mọi thứ như trước khi có `ANC`. Thiếu dòng hoặc rỗng ⇒ `on`; giá trị lạ ⇒ `on` kèm cảnh báo (`warnings_vi` của `/logic/image-settings`). SKU cũ (brief không có `scale_anchor_file`) không đổi dù công tắc `on`. Dòng thêm trực tiếp vào bảng `settings` của n8n như `watermark_removal`. |
| `watermark_removal` | `off` | Công tắc xoá dấu Flow (WMK-12, Task 9 của plan xoá dấu 2026-12-12). `on` (không phân biệt hoa thường, bỏ khoảng trắng hai đầu): `image_round` gọi `/files/clean-watermarks` với `enabled: true` ngay sau khi Flow xong, trước mọi bước đọc ảnh vòng (chấm điểm, album duyệt, duyệt); ảnh xoá được thì ghi đè, bản gốc giữ ở `round_N\original\`. Thiếu dòng hoặc giá trị khác `on` ⇒ **tắt**: bước vẫn chạy với `enabled: false`, không sửa ảnh nào, tin duyệt nêu "chưa xoá (công tắc xoá dấu đang tắt)" cho ảnh có dấu xoá được và vẫn gắn cờ loại dấu khác. Giữ `off` cho tới khi Task 10 (chạy thật, Bắp Đại Ca xem trước/sau) đạt; tắt lại khi Flow đổi dấu (runbook `docs/runbook/watermark.md`, viết ở Task 10). Lỗi gọi bước này (mạng, HTTP, câu trả lời thiếu) luôn dừng vòng có thẻ `[sku=…] [task=…]`, dù công tắc bật hay tắt. **Hệ thống chạy thật đang đặt `on` từ 2026-12-12** (Bắp Đại Ca duyệt sau lần chạy thật H0422 bộ 03; hàng chèn thẳng vào bảng, seed trong repo vẫn `off`). |
| `menu_active_days` | `14` | Danh sách SKU trong menu chỉ hiện SKU có thay đổi trong N ngày gần nhất |
| `board_page_size` | `15` | Số dòng mỗi trang bảng việc trong Telegram (tối đa 18) |
| `board_done_count` | `5` | Số việc đã xong hiện trên bảng việc |
| `menu_sku_list_size` | `12` | Số SKU mỗi danh sách trong menu (tối đa 27) |

## Lượt đăng `/post` (LCH-2, Task 10, 2026-12-02)
- Task `post` NN (`NN ≥ 02`) được ghi trước ở bước `post_choice` khi `/post` bắt đầu (chờ Bắp Đại Ca chọn nút); `input` = `{post_run, post, video, fanpages, mode}` sau bước kiểm. Hết hạn chọn → task `blocked`, không khóa SKU; `/retry SKU post NN` hỏi lại đúng lượt. Bị từ chối ở bước chọn hoặc kiểm → task `cancelled`, lý do gửi Telegram.
- `schedule_slots` của lượt NN có `run_no`, `post`, `video_file`; `launch_runner` đánh dấu ô `used` / `dry_run` theo **`id` của ô** (`target.slot_id`), không theo sku + fanpage + state.
- Lượt `NN ≥ 02` không đổi `skus.status`; task `post` NN `running` → `done` (hoặc `blocked` kèm `step`, `last_error`, thẻ `[task=SKU-post-NN]`). Chạy thử của lượt `NN ≥ 02` kết thúc task khi mọi ô của lượt đã chạy thử, để `/post` sau không xếp hàng mãi (Bắp Đại Ca chấp nhận 2026-12-02: tắt chạy thử không tự đăng lượt đã chạy thử).
