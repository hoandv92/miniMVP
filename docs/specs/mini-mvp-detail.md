> Bản xuất từ tài liệu Claude Docs "cam-flow mini-MVP — Spec (n8n)" ngày 18/11/2026 (rev 66). Sơ đồ kiến trúc mục 5 không xuất được sang Markdown; xem mô tả trong `docs/contracts/host_bridge_api.md` và `docs/plans/2026-11-18-mini-mvp-roadmap.md`.

# cam-flow mini-MVP — Spec (n8n)

18/11/2026 · Bắp Đại Ca

## 1. Tóm tắt

Mini-MVP là dây chuyền thử sản phẩm chạy bằng **n8n trên máy Windows luôn bật**. Bắp Đại Ca thả thư mục media của một SKU vào máy, rồi chỉ thao tác qua Telegram: duyệt ảnh, chọn bài, đánh dấu win hoặc failed. Mọi bước còn lại tự chạy theo luật cố định.

- **Mục tiêu:** kiểm chứng cách làm 10 tới 20 SKU mỗi ngày nhanh nhất có thể, trước khi xây cam-flow đầy đủ (webapp, PostgreSQL).
- **AI chỉ dùng ở bước sáng tạo:** phân tích sản phẩm, bối cảnh, kịch bản ảnh, viết bài, dịch Khmer, tự chấm ảnh. Giờ đăng, ngân sách, tên camp, chống trùng và kiểm con số đều do sơ đồ n8n quyết.
- **Đo thành công:** một ngày đưa được 10 SKU từ thư mục tới camp đang chạy. Không sửa tay dữ liệu, không đăng trùng, không tạo trùng camp. Không bài hay mẫu câu nào có con số do AI tự thêm.
- **Không thay spec cam-flow:** luật nghiệp vụ lấy từ spec MVP cam-flow. Phần nào mini-MVP làm gọn hơn được ghi rõ ở mục 2.

## 2. Phạm vi

| Trong mini-MVP | Ngoài mini-MVP (để cho cam-flow đầy đủ) |
| --- | --- |
| Nhập SKU từ thư mục, AI phân tích sản phẩm | Webapp, giao diện duyệt riêng, PostgreSQL |
| Bộ 6 ảnh qua Flow, vòng góp ý tối đa 3 lần qua Telegram | Khóa người mẫu AI, DNA có phiên bản, dữ liệu học kiểu bảng chấm chi tiết |
| 3 bài nháp tiếng Việt, chọn 1, dịch Khmer, kiểm hình thức | Hồ sơ giọng nói của từng fanpage, so độ giống bài theo ngưỡng |
| Mẫu trả lời nhanh Pancake /SKU: 5–6 ảnh, giới thiệu, giá + CTA (có thể kèm lời trấn an chung, amend 2026-11-25, bỏ cam kết) | Đẩy mẫu cho nhiều fanpage cùng một SKU; mẫu /fbSKU (tạo khi SKU win và đã có ảnh feedback thật) |
| Đăng bài, tạo camp, nhóm quảng cáo, quảng cáo, mẫu tin nhắn theo tên SKU | Video 02 trở đi cho cùng SKU (thêm vào sau khi luồng chính ổn) |
| Bài đăng ngay, cách 3 phút; camp "chạy ngay" hoặc "0:05 ngày mai", cách 3 phút (amend 2026-12-03; trước: bài "Đăng ngay"/"Đăng ngày hôm sau" từ 0:05, cách 15 phút) | Giao diện đổi thứ tự, tạm dừng hàng chờ |
| Báo cáo hằng ngày vào Google Sheet đúng mẫu cũ | Bảng điều khiển số liệu, biểu đồ |
| Win, failed qua Telegram; dọn media failed; lên lại mã win | Notion (thêm ở giai đoạn sau, xem mục 4) |

**Hai chỗ mini-MVP làm gọn hơn spec cam-flow:**

- Thùng rác: mã failed xóa thư mục media sau 7 ngày, chỉ giữ dòng dữ liệu và góp ý. Không giữ ảnh thu nhỏ.
- Bài luôn mới: chỉ chặn trùng câu mở đầu với các bài đã đăng 60 ngày qua. Chưa chấm độ giống toàn bài.

## 3. Phân tích n8n

**Kết luận:** n8n hợp với dây chuyền gần như cố định, AI chỉ ở vài bước. Phải chạy bằng **Docker** và cần **một cầu nối nhỏ trên máy Windows** để điều khiển Flow. Thay đổi lớn nhất so với bàn trước là n8n 3.0 bỏ cách cài bằng npm.

| Điểm | Thực tế | Ảnh hưởng tới mini-MVP |
| --- | --- | --- |
| Cách cài | n8n 3.0 không còn hỗ trợ cài bằng npm hoặc npx, chỉ còn Docker ([v3.0 breaking changes](https://docs.n8n.io/changelog/v30-breaking-changes)). Bản beta ra ngày 27/10/2026, bản ổn định dự kiến đầu tháng 12 ([roamerhost](https://roamerhost.com/en/support/n8n-3-upgrade-guide)) | Cài Docker Desktop trên Windows (cần WSL2). Không dùng npm để khỏi phải chuyển lại sau vài tuần |
| Chạy lệnh trên máy | Từ 2.0, node Execute Command bị tắt sẵn, bật lại bằng biến `NODES_EXCLUDE` ([n8n community](https://community.n8n.io/t/cant-enable-execute-command-node/268110)). Trong Docker, lệnh chạy bên trong container Linux, không chạy trên Windows | Module Flow điều khiển Chrome thật đã đăng nhập Google trong phiên Windows của Bắp Đại Ca, nên không chạy được trong container. Cần cầu nối `host_bridge` (mục 5) |
| Quyền đọc ghi file | Mặc định workflow chỉ được đụng thư mục `~/.n8n-files`, nới bằng `N8N_RESTRICT_FILE_ACCESS_TO` ([wotai](https://wotai.co/blog/n8n-v2-migration-guide)) | Gắn `D:\camflow` vào container và cho phép đúng thư mục đó |
| Bộ nhớ trong n8n | Data Tables có sẵn, mặc định tổng 200 MiB, bản tự cài nâng được; node Code không đọc thẳng được ([n8n docs](https://docs.n8n.io/data/data-tables/)) | Đủ cho chữ và số của nhiều năm. Không có ràng buộc duy nhất, nên chống trùng bằng "đọc trước rồi mới ghi" và chạy từng việc một |
| Duyệt qua Telegram | Node Telegram có "gửi và chờ trả lời"; Telegram Trigger đòi địa chỉ HTTPS công khai ([n8n community](https://community.n8n.io/t/telegram-node-trigger-does-not-work/189625)) | Chọn cách **hỏi Telegram mỗi phút** (polling): không mở máy ra Internet, không cần tên miền hay đường hầm. Đổi lại: trễ tối đa khoảng 1 phút |
| Giấy phép | Dùng nội bộ, tự cài thì không mất phí ([n8n community](https://community.n8n.io/t/is-self-hosting-free-for-internal-company-use-with-simple-workflows/300120)) | Miễn phí |
| Quản lý phiên bản workflow | Bản miễn phí không có nối Git sẵn | Xuất workflow ra file JSON mỗi tuần, lưu vào `backup\` |
| Giới hạn khác của 3.0 | Node Code chạy tối đa 1 phút; nhiều node cũ bị gỡ | Việc nặng (sinh ảnh) để ở `host_bridge`, không để trong node Code |

**Điểm yếu phải chấp nhận:** logic phức tạp vẽ thành sơ đồ thì khó kiểm thử (xếp giờ, lặp tạo ảnh, chống trùng). Cách giảm: đưa phần tính toán vào vài node Code ngắn, đặt tên rõ, và chạy thử bằng dữ liệu giả trước khi nối Meta thật.

**Cách thay thế, không chọn:** cài n8n 2.x bằng npm thì Execute Command chạy thẳng lệnh trên Windows, không cần cầu nối. Nhưng đây là đường cụt: 3.0 không nâng cấp được từ cách cài này.

## 4. Phân tích Notion

**Kết luận:** Notion làm **bảng điều khiển cho người** (Kanban, thư viện ảnh, trang mỗi SKU) thì tốt hơn Google Sheet. Không dùng Notion làm bộ nhớ của máy. Đưa vào ở bước 10 của kế hoạch, sau khi luồng chính chạy ổn bằng Google Sheet.

| Điểm | Thực tế | Ảnh hưởng |
| --- | --- | --- |
| Gói miễn phí một người | Workspace miễn phí một thành viên không giới hạn khối; từ hai thành viên bị giới hạn 1.000 khối trọn đời ([Notion API](https://developers.notion.com/reference/workspace-block-limits)) | Dùng một mình thì đủ. **Mời thêm nhân viên vào workspace là chạm trần sau vài tuần**, nên phải mời dưới dạng khách hoặc lên gói trả phí |
| Tốc độ API | Trung bình 3 yêu cầu mỗi giây mỗi kết nối, vượt thì bị lỗi 429 ([Notion API](https://developers.notion.com/reference/request-limits)) | 20 SKU mỗi ngày thì đủ; tải nhiều ảnh cùng lúc phải cho n8n chạy chậm lại |
| Tải ảnh | Workspace miễn phí giới hạn 5 MiB mỗi file ([Notion API](https://developers.notion.com/docs/working-with-files-and-media)); Notion không đọc được thư mục trên máy | n8n phải tải từng ảnh lên qua API. Ảnh Flow lớn hơn 5 MiB thì nén trước. Video không đưa lên Notion |
| Ràng buộc dữ liệu | Kéo nhầm thẻ, sửa nhầm mã camp thì không gì chặn | Mã bài, mã camp chỉ nằm ở Data Tables. Notion chỉ hiển thị |
| Biết khi Bắp Đại Ca đổi trạng thái | n8n phải hỏi Notion định kỳ | Duyệt và win/failed vẫn làm qua Telegram, phản hồi ngay |

**Thiết kế khi thêm Notion:** một database `SKU Board`, mỗi SKU một trang. Thuộc tính: trạng thái (theo các cột Kanban ở mục 7), fanpage, ngày nhập, ngày lên sóng, kết quả, lý do. Ảnh đại diện là ảnh 1 của bộ đã duyệt. Thân trang chứa bài đăng, 2 tin của mẫu trả lời và các lần góp ý. n8n là bên duy nhất ghi.

## 5. Kiến trúc và bộ công nghệ

Mọi thứ chạy trên một máy Windows. n8n nằm trong Docker và là bên điều phối duy nhất. `host_bridge` là một chương trình nhỏ chạy ngoài Docker, trong phiên Windows của Bắp Đại Ca. Nó làm ba việc: điều khiển Flow bằng Chrome thật, chuyển hoặc xóa thư mục, và chạy các hàm luật cứng có test (mục 10). Phần điều khiển Flow viết theo tài liệu riêng `flow-automation-spec.md`, chỉ dùng chế độ Direct Canvas (Đã chốt 18/11/2026: thay gflow-cli).

```text
[Máy Windows luôn bật]
  n8n trong Docker (12 workflow, Data Tables, kho khóa token)
     │ HTTP nội bộ                         │ đọc file (/data)
     ▼                                     ▼
  host_bridge (Node+TS) ──── chuyển/dọn ──► D:\camflow (inbox, sku, sop, backup)
     │
     ▼
  Trình duyệt Flow (Chrome hồ sơ riêng, đã đăng nhập Google)

n8n ──► Telegram · Gemini API · Meta API · Pancake API · Google Sheets/Drive
```

Mọi lệnh gọi ra ngoài đều xuất phát từ n8n. Chỉ `host_bridge` chạm vào trình duyệt Flow và được chuyển hoặc xóa thư mục.

| Thành phần | Vai trò | Chi phí |
| --- | --- | --- |
| Docker Desktop + WSL2 | Chạy n8n | Miễn phí cho doanh nghiệp nhỏ theo điều khoản Docker hiện tại (kiểm khi cài) |
| n8n (Community, tự cài) | Điều phối 12 workflow, Data Tables, kho khóa mã hóa cho token | Miễn phí |
| `host_bridge` (TypeScript, Node trên Windows, gồm module Flow) | 4 lệnh: chạy job sinh ảnh qua module Flow, chuyển thư mục từ `inbox`, dọn thư mục SKU, kiểm sức khỏe. Chỉ đụng được `D:\camflow`, đòi khóa bí mật ở mỗi yêu cầu, chặn mạng ngoài bằng tường lửa Windows | Miễn phí (Claude Code viết) |
| Module Flow (playwright-core nối Chrome qua CDP, hồ sơ Chrome riêng) + tài khoản Google Flow | Sinh ảnh | Không tốn thêm (theo Bắp Đại Ca) |
| Gemini API, model Flash | Phân tích, kịch bản, viết, dịch Khmer, chấm ảnh | Miễn phí trong hạn mức của gói miễn phí |
| Meta Graph API + Marketing API, token System User | Đăng bài, tạo camp, lấy số liệu | API miễn phí; tiền quảng cáo là tiền thật |
| Pancake API | Đẩy mẫu trả lời nhanh | Trong gói đang dùng |
| Telegram bot | Ra lệnh, duyệt, góp ý, báo lỗi | Miễn phí |
| Google Sheets | Báo cáo hằng ngày, bảng theo dõi SKU | Miễn phí |
| Notion (bước 10) | Kanban, thư viện ảnh | Miễn phí một người |

**Không mở máy ra Internet:** n8n tự hỏi Telegram mỗi phút. Ở ngoài, Bắp Đại Ca vẫn duyệt được bằng 4G, vì tin nhắn đi qua máy chủ Telegram. Mở giao diện n8n thì chỉ làm được tại máy hoặc trong mạng nhà.

## 6. Cây thư mục và quy ước tên

Tên thư mục, file, workflow, bảng và cột dùng tiếng Anh, chữ thường, `snake_case`, chỉ a–z, số và gạch dưới. SKU giữ dạng viết hoa (`A0123`). Nội dung bên trong file viết tiếng Việt hoặc Khmer bình thường.

```text
D:\camflow\
├── inbox\                          ← media tải về đây, mỗi SKU một thư mục
│   └── A0123\                      ← host_bridge CUT cả thư mục khi có lệnh /intake
├── sku\
│   └── A0123\
│       ├── 00_source\              ← data gốc, không bao giờ sửa
│       │   ├── (ảnh, video nhà cung cấp)
│       │   └── product_info.txt    ← Bắp Đại Ca ghi
│       ├── 01_analysis\
│       │   ├── brief.json
│       │   └── reference\          ← 2–3 ảnh gốc dùng để khóa hình sản phẩm
│       ├── 02_images\
│       │   ├── round_1\            ← script.json, image_1..6.png, scores.json, feedback.txt
│       │   ├── round_2\            ← đủ bộ: ảnh đạt chép sang, ảnh lỗi làm lại
│       │   └── approved\
│       ├── 03_content\
│       │   ├── drafts_vi.json      ← 3 bài nháp
│       │   ├── post_vi.txt, post_km.txt
│       │   ├── quick_reply_1_km.txt  ← giới thiệu
│       │   ├── quick_reply_2_km.txt  ← khuyến mãi (nếu có), giá, CTA
│       │   ├── checks.json         ← kết quả kiểm số và kiểm Khmer
│       │   └── feedback.txt
│       ├── 04_launch\launch.json   ← bản sao để người đọc; bản chính ở Data Tables
│       ├── 05_result\verdict.txt
│       └── video\                  ← video Bắp Đại Ca làm, thêm lúc nào cũng được
├── sop\                            ← prompt SOP, luật viết, file xuất thư viện bối cảnh
└── backup\                         ← workflow xuất mỗi tuần
```

**`product_info.txt` (Đề xuất).** Đây là nguồn duy nhất của mọi con số. AI không được tự đặt giá. Mỗi dòng một mục dạng `key: value`:

```text
fanpages: golden_home
sell_price_usd: 29
promo: Giảm 30% cho 50 khách đầu tiên
restock: no
```

- `fanpages` và `sell_price_usd` (giá bán bằng USD) là bắt buộc. Thiếu file hoặc thiếu một trong hai dòng này thì `/intake` dừng và báo qua Telegram.
- `promo` có thể để trống. Nếu có, được chứa % và số lượng, không chứa số tiền.
- `restock` (hàng về lại) và `budget_vnd` (ngân sách riêng cho SKU, không vượt trần cứng) là tùy chọn. Không ghi thì dùng mặc định trong `settings`.
- Giá, khuyến mãi và ngân sách chỉ đến từ Bắp Đại Ca. AI không bao giờ đề xuất các con số này.

**Thông tin AI đề xuất, Bắp Đại Ca xác nhận (Đã chốt 18/11/2026).** Sau khi phân tích, n8n gửi qua Telegram một bảng đề xuất:

| Mục | Dùng cho |
| --- | --- |
| `name` (tên sản phẩm tiếng Việt) | Bài viết, mẫu trả lời |
| `category` (ngành hàng) | Chọn bối cảnh trong thư viện |
| `colors`, `sizes` | Câu chốt: hỏi màu, hỏi chiều cao cân nặng, hay hỏi số điện thoại |
| `gender` (`all`, `male`, `female`), `age_min`, `age_max` | Đối tượng quảng cáo (mặc định 18–40 tuổi) |
| `selling_points` (3–5 điểm bán) | Bài viết, tin giới thiệu |
| `image_facts` (amend 2026-12-11, `INT-5`): thông số kỹ thuật đọc từ ảnh, mỗi câu kèm tên ảnh nguồn | Bài viết, tin giới thiệu, bản Khmer: bấm Xác nhận thì số trong đó được dùng |

Bắp Đại Ca bấm **Xác nhận**, hoặc bấm **Sửa** rồi gõ những dòng cần đổi theo dạng `key: value`, ví dụ `colors: đen, bạc`. Bản đã xác nhận ghi vào `brief.json`, mỗi mục có nguồn (`ai` hoặc `user`). Chưa xác nhận thì chưa sinh ảnh. Muốn chốt sẵn một mục thì ghi luôn vào `product_info.txt`; dòng Bắp Đại Ca ghi luôn thắng đề xuất của AI.

**Nhiều fanpage (Đã chốt 18/11/2026).** Dòng `fanpages` nhận một hoặc nhiều fanpage, cách nhau dấu phẩy, ví dụ `golden_home, homehub`. Thường chỉ test một fanpage. Tên fanpage phải có trong `sop\fanpages.json`, sai tên thì `/intake` dừng và báo.

**Hai lỗi hay gặp khi CUT:**

- Thư mục còn đang tải thì không chuyển. Vì vậy chuyển theo lệnh `/intake A0123`, không tự quét.
- Tên thư mục sai định dạng SKU, hoặc trùng một SKU đã có (kể cả SKU đã failed và đã dọn) thì dừng, không ghi đè.

**Video (Đã chốt 18/11/2026).** Bài đăng dùng video Bắp Đại Ca tự làm. Bộ ảnh AI dùng cho phần ảnh của mẫu trả lời Pancake. Mỗi SKU một video. n8n tìm video theo thứ tự:

1. Thư mục `video\` của SKU (bỏ vào lúc nào cũng được).
2. Thư mục `00_source\`, nếu trong đó có đúng một file video. Có nhiều file video thì n8n hỏi qua Telegram, Bắp Đại Ca chép file cần dùng vào `video\`.
3. Gửi video cho bot Telegram kèm chú thích là SKU, ví dụ `A0123`. n8n lưu vào `video\`. Bot Telegram chỉ tải được file tối đa 20 MB, nên video lớn hơn phải bỏ vào thư mục.

Video nhận định dạng `.mp4` và `.mov`. Chưa có video thì SKU dừng ở `waiting_video` sau bước dịch. n8n kiểm lại mỗi 10 phút, hoặc ngay khi gõ `/video A0123`.

## 7. Bộ nhớ

Data Tables là bộ nhớ chính, chỉ workflow ghi. Google Sheet và Notion chỉ để người xem. File JSON trong thư mục SKU là bản sao để đọc và để lên lại mã win.

| Bảng (Data Tables) | Mỗi dòng là | Cột chính |
| --- | --- | --- |
| `skus` | Một SKU | `sku`, `fanpage`, `name`, `status`, `schedule_mode`, `image_round`, `created_at`, `launched_at`, `verdict`, `verdict_reason`, `verdict_at`, `cleaned_at`, `last_error` |
| `outbound_actions` | Một hành động ra ngoài | `idempotency_key` (ví dụ `A0123:post`), `sku`, `action`, `state` (`started`, `done`, `failed`), `external_id`, `created_at` |
| `schedule_slots` | Một ô giờ đăng | `slot_at` (giờ Campuchia), `sku`, `state` (`reserved`, `used`, `released`) |
| `approvals` | Một lần chờ duyệt | `approval_id`, `sku`, `stage`, `resume_url`, `state`, `created_at`, `expires_at` |
| `feedback` | Một lời góp ý | `sku`, `stage` (`images`, `content`), `round`, `image_no`, `text`, `created_at` |
| `scenes` | Một bối cảnh | `scene_id`, `description`, `categories`, `uses`, `wins`, `last_used_at`, `active` |
| `post_history` | Một bài đã đăng | `fanpage`, `sku`, `opening_line`, `posted_at` |
| `settings` | Một tham số | `key`, `value` |

**Nhiều fanpage:** cột `fanpage` của bảng `skus` chứa danh sách fanpage. Các bảng `outbound_actions`, `schedule_slots`, `post_history` có thêm cột `fanpage`. Khóa chống trùng có dạng `A0123:golden_home:post`, nên mỗi fanpage được chống trùng riêng.

**Tham số khởi đầu trong `settings`:** giờ bắt đầu camp "ngày mai" `00:05`, giãn cách `3` phút cho cả bài và camp (amend 2026-12-03; trước `15`), ngân sách `222222` VND/ngày, trần ngân sách cứng (Bắp Đại Ca đặt), `6` ảnh mỗi bộ, tối đa `3` vòng ảnh, `7` ngày thùng rác, `chat_id` Telegram của Bắp Đại Ca.

**Trạng thái của một SKU** (cũng là các cột Kanban khi có Notion):

1. `intake` → `analyzing` → `images` → `images_review`
2. `content` → `content_review` → `translating` → `waiting_video` (khi chưa có video) → `ready`
3. `scheduled` → `launching` → `live`
4. `win` hoặc `failed` → `cleaned` (chỉ mã failed)
5. Bất kỳ bước nào lỗi thì chuyển `blocked`, ghi `last_error` và báo Telegram. Bấm "Chạy lại bước" thì quay về đúng trạng thái trước lỗi.

**Google Sheets:** hai trang tính.

- `report`: đúng mẫu cũ, 8 cột. Workflow chỉ ghi 6 cột đầu, chỉ thêm dòng mới.
- `tracker`: mỗi SKU một dòng, workflow cập nhật khi trạng thái đổi. Bắp Đại Ca sửa ở đây không có tác dụng. Đổi win/failed làm qua Telegram.

**Giới hạn cần nhớ:** Data Tables không có ràng buộc duy nhất. Mọi lần ghi `outbound_actions` và `schedule_slots` đều đọc trước. Workflow `launch` chạy từng lượt một, không chạy song song.

## 8. Luồng nghiệp vụ và các workflow

Một SKU đi qua 6 điểm Bắp Đại Ca chạm tay: gõ `/intake`, xác nhận thông tin sản phẩm, duyệt ảnh, chọn bài, thêm video, chọn giờ đăng. Sau đó là `/win` hoặc `/fail`. Mọi thứ còn lại tự chạy.

1. `/intake A0123` → chuyển thư mục, kiểm `product_info.txt`, AI phân tích tối đa 14 ảnh gốc (ưu tiên `.jpg/.jpeg/.webp`, amend 2026-12-11), chọn ảnh mẫu, đọc thông số trên ảnh (`image_facts`), Bắp Đại Ca xác nhận hoặc sửa thông tin sản phẩm AI đề xuất.
2. Chọn bối cảnh, AI viết kịch bản 6 ảnh, Flow sinh ảnh, AI tự chấm, gửi Telegram. **Duyệt ảnh.** Có góp ý thì chỉ làm lại ảnh bị chê, tối đa 3 vòng. 5–6 ảnh đầu của bộ đã duyệt là phần ảnh của mẫu /A0123.
3. AI nhìn ảnh gốc của sản phẩm và viết 3 bài nháp tiếng Việt theo AIDA với 3 góc hook (amend 2026-12-11), code kiểm, gửi Telegram. **Chọn bài**, yêu cầu viết lại kèm góp ý, hoặc bấm **Sửa** để dán bài hoàn chỉnh làm bài được chọn (`TXT-4`).
4. AI viết 2 tin chữ cho mẫu /A0123 (giới thiệu; giá và CTA), dịch Khmer cả bài lẫn mẫu, code điền số và chạy phép kiểm Khmer.
5. **Thêm video** nếu chưa có (mục 6). Có video thì gửi bản tóm tắt. **Chọn "Camp chạy ngay" hoặc "Camp 0:05 ngày mai"** (amend 2026-12-03: bài luôn đăng ngay, chỉ còn hỏi lịch camp); code giữ ô bài và ô camp.
6. Tới ô bài (ngay, cách 3 phút): đăng bài kèm video → mẫu Pancake /A0123, báo Telegram mã bài. Tới ô camp (ngay sau khi có mã bài, hoặc từ 0:05 ngày mai, cách 3 phút): mẫu tin nhắn → nút Gửi tin nhắn → camp → nhóm quảng cáo → quảng cáo, báo Telegram mã camp (amend 2026-12-03).
7. Mỗi sáng ghi báo cáo ngày hôm trước vào Sheet. Bắp Đại Ca gõ `/win A0123` hoặc `/fail A0123 <lý do>`.

**Khi một SKU lên nhiều fanpage:**

- Duyệt một lần: một bộ ảnh, một bài tiếng Việt, một bản dịch Khmer, cùng một video. Không có nội dung cam kết riêng theo fanpage (amend 2026-11-25, bỏ cam kết); không có tên shop.
- Mỗi fanpage có ô bài riêng trong hàng chờ bài chung và ô camp riêng trong hàng chờ camp chung, nên 2 fanpage chiếm 2 ô cách nhau 3 phút ở mỗi hàng (amend 2026-12-03).
- Mỗi fanpage có bài đăng, camp `SKU | PAGE | Mess`, nhóm quảng cáo, quảng cáo, mẫu tin nhắn và mẫu Pancake /A0123 riêng.
- Câu mở đầu chỉ được kiểm trùng với bài của từng fanpage. Cùng một bài lên hai fanpage là được phép.
- Báo cáo cộng chung một dòng cho mỗi SKU mỗi ngày, theo giả định của spec cam-flow.
- `/addpage A0123 homehub` (Đề xuất): đưa một mã đã lên sóng, thường là mã win, sang thêm fanpage. Dùng lại ảnh, bài và video đã duyệt, chỉ hỏi lại cách xếp lịch.

| Workflow | Kích hoạt | Việc chính | AI |
| --- | --- | --- | --- |
| `telegram_poller` | Mỗi phút | Hỏi Telegram, chỉ nhận tin từ `chat_id` của Bắp Đại Ca; chuyển lệnh tới workflow đúng; chuyển nút bấm tới đúng lượt đang chờ duyệt | Không |
| `sku_intake` | `/intake` | Chuyển thư mục, kiểm dữ liệu, phân tích, chọn ảnh mẫu | Phân tích ảnh |
| `image_generation` | Sau intake | Bối cảnh, kịch bản, sinh ảnh qua `host_bridge`, chấm, duyệt, lặp | Kịch bản, chấm |
| `content_writing` | Sau khi duyệt ảnh | 3 bài nháp, kiểm, chọn, 2 tin mẫu trả lời | Viết |
| `khmer_translation` | Sau khi chọn bài | Dịch, điền số, kiểm, hỏi cách xếp lịch, giữ ô giờ | Dịch |
| `launch_runner` | Mỗi phút, từng lượt một | Lấy ô giờ đã tới hạn, chạy 6 bước lên sóng có chống trùng | Không |
| `daily_report` | Mỗi ngày một lần | Lấy số Meta ngày hôm trước theo tên camp, cộng theo SKU, kiểm tiêu đề, thêm dòng | Không |
| `verdict` | `/win`, `/fail` | Đổi trạng thái, cập nhật thống kê bối cảnh. Mã win: xóa các thư mục `round_N` | Không |
| `trash_cleanup` | Mỗi ngày một lần | Mã failed quá 7 ngày: xóa thư mục SKU, giữ dòng dữ liệu | Không |
| `relaunch_winner` | `/relaunch` | Bài mới + nhóm quảng cáo `SKU_NN` trong camp cũ, dùng lại bộ ảnh đã duyệt; không đẩy lại mẫu Pancake | Viết bài mới |
| `error_handler` | Khi bất kỳ workflow nào lỗi | Chuyển SKU sang `blocked`, báo Telegram: workflow, bước, lỗi | Không |
| `weekly_backup` | Mỗi tuần | Xuất workflow và Data Tables ra file, đưa lên Google Drive | Không |

**Lệnh Telegram:** `/intake A0123`, `/video A0123`, `/status A0123`, `/today`, `/win A0123`, `/fail A0123 <lý do>`, `/relaunch A0123`, `/retry A0123`, `/pause` và `/resume` (dừng hoặc chạy lại việc lên sóng), /resume\_flow (mở lại cầu dao sinh ảnh). Gửi một file video kèm chú thích là SKU cũng được tính là thêm video.

**Cách chờ duyệt mà không mở máy ra Internet:**

1. Workflow gửi tin kèm nút, ghi một dòng `approvals` chứa địa chỉ tiếp tục của node Wait, rồi dừng chờ.
2. `telegram_poller` thấy nút được bấm, tìm đúng dòng `approvals`, gọi địa chỉ đó ngay trong máy. Workflow chạy tiếp.
3. Bấm "Góp ý" thì bot hỏi lại, ví dụ "2,4: tay méo; 4: sai màu nắp". Tin chữ tiếp theo của Bắp Đại Ca được lấy làm góp ý.
4. Quá 12 giờ chưa duyệt thì nhắc một lần. Quá 48 giờ thì chuyển `blocked`.

## 9. AI: chỗ dùng, SOP, bối cảnh, vòng góp ý

AI chỉ điền chữ và chấm điểm. AI không tự quyết làm tiếp hay dừng, không chạm tới giờ đăng, ngân sách hay con số. Mỗi lần gọi AI đều phải trả JSON đúng mẫu. Sai mẫu thì gọi lại một lần, vẫn sai thì chuyển `blocked`.

| Bước | Đầu vào | Đầu ra |
| --- | --- | --- |
| Phân tích | Ảnh gốc, `product_info.txt` | `brief.json`: chất liệu, màu, hình dáng, chi tiết dễ sai, điểm bán, ngành hàng; 2–3 ảnh mẫu |
| Kịch bản ảnh | `brief.json`, 5 bối cảnh được chọn sẵn, 10 bối cảnh vừa dùng, góp ý vòng trước | `script.json`: bối cảnh, câu chuyện, prompt cho từng ảnh |
| Chấm ảnh | Ảnh vừa sinh, ảnh mẫu | `scores.json`: mỗi ảnh đạt hoặc không, lý do (sai màu, sai hình, có chữ, biến dạng). Chỉ là gợi ý cho người duyệt |
| Viết bài | `brief.json` kèm `image_facts` đã xác nhận, 2–3 ảnh tham chiếu `reference_images` (amend 2026-12-11, `INT-5`), kiểu bài, SOP viết, câu mở đầu của các bài 60 ngày qua | 3 bài tiếng Việt theo AIDA, 3 góc hook, mỗi bài ít nhất 2 chi tiết thấy được trên ảnh (amend 2026-12-11), không số tiền, không tên shop; ngắn 150–280 ký tự, 4–6 dòng, 3–5 emoji đầu dòng; bài thứ nhất đúng 4 dòng (amend 2026-11-25, tiêu chuẩn nội dung); code thêm `(SKU)` ở cuối mỗi bài. Bắp Đại Ca có thể bấm Sửa để dán bài của mình (`TXT-4`) |
| Mẫu trả lời | Bài đã chọn, `brief.json` | 2 tin chữ (thứ tự gửi: ảnh, giới thiệu, giá): giới thiệu (có `#{FULL_NAME}`); giá và CTA với chỗ trống `{PRICE}` (một giá từ `product_info.txt`), `{PROMO}` (lời kích cầu, không đổi giá); không có `{POLICY}` (amend 2026-11-25, bỏ cam kết); không có phí giao hàng |
| Dịch | Bài và 2 tin, giữ nguyên chỗ trống | Bản Khmer; code điền chỗ trống sau khi dịch |

**SOP nằm trong file, không nằm trong workflow.** Thư mục `sop\` có `image_rules.md` (luật ảnh: không chữ, không logo hãng khác, giữ đúng sản phẩm), `writing_rules.md` (3 kiểu luôn dùng và 2 kiểu có điều kiện, bài thứ nhất theo cấu trúc page, khung bài ngắn, từ sáo rỗng bị cấm, câu chốt theo màu và size) và `fanpages.json` (tên shop, tài khoản quảng cáo, mã Pancake của từng fanpage; không còn nội dung cam kết, amend 2026-11-25, bỏ cam kết). Sửa SOP là sửa file, không phải mở n8n.

**Bối cảnh không lặp:** code chọn 5 bối cảnh ứng viên từ bảng `scenes` cho đúng ngành hàng. Khoảng 70% là bối cảnh đã từng thắng, 30% là bối cảnh chưa thử hoặc ít dùng. Bỏ qua bối cảnh đã dùng trong 10 SKU gần nhất của cùng ngành. AI chọn và phát triển từ 5 bối cảnh đó. Tỷ lệ 70/30 là điểm khởi đầu, chỉnh sau vài tuần (Đề xuất).

**Vòng góp ý ảnh:** góp ý ghi vào `feedback` kèm số ảnh. AI chỉ sửa prompt của ảnh bị chê, ảnh đạt chép sang vòng mới. Quá 3 vòng thì dừng và báo "cần làm tay". Khi đó Bắp Đại Ca bỏ ảnh vào `approved\` rồi gõ `/retry`.

**Học từ góp ý (Đề xuất):** mỗi tuần AI đọc toàn bộ `feedback` và kết quả win/failed, đề xuất tối đa 5 dòng mới cho SOP qua Telegram, ví dụ "tránh cận cảnh bàn tay cầm sản phẩm". Chỉ dòng nào Bắp Đại Ca bấm đồng ý mới được ghi vào file SOP.

## 10. Luật nghiệp vụ và chốt chặn

Mỗi luật có một chỗ thực thi cụ thể. Luật nào chỉ nằm trong lời dặn AI thì không tính là chốt chặn. Mã luật lấy theo spec cam-flow. Ô nào ghi "Node Code" được viết thành hàm thuần trong host\_bridge (đường dẫn /logic/...), n8n gọi qua HTTP. Mỗi hàm có test, vì logic nằm trong node Code của n8n thì gần như không test được (Đề xuất khi bàn giao 18/11/2026).

| Mã | Luật | Thực thi ở đâu |
| --- | --- | --- |
| TXT-4, TXT-6 | Giá chỉ lấy từ `product_info.txt`. AI viết với chỗ trống, code điền số. Đoạn khuyến mãi giữ nguyên mọi con số | Node Code điền số và so con số với `product_info.txt` |
| TXT-1 | Bài đăng không nêu giá hay số tiền; khung bài ngắn (150–280 ký tự, 4–6 dòng, 3–5 emoji đầu dòng không trùng, câu ≤ 18 chữ, không từ sáo rỗng, không link) | `/logic/check-post` trong host_bridge: không có ký hiệu tiền tệ, không có số ngoài `promo` và các trường brief do Bắp Đại Ca ghi; kiểm khung bài và cấu trúc page của bài thứ nhất |
| TXT-8 (gọn) | Câu mở đầu không trùng các bài đã đăng của fanpage trong 60 ngày | Node Code so với `post_history`; trùng thì tự viết lại một lần |
| KM-2 | Bản Khmer không còn chữ Việt có dấu, không còn chỗ trống, không số lạ ngoài giá và số của `promo`, bài kết thúc bằng `(SKU)` | `/logic/check-khmer` trong host_bridge; không đạt thì `blocked`, không tự đăng |
| PB-2 | *(Amend 2026-12-03)* Bài: ô trống sớm nhất, cách 3 phút, không có "ngày hôm sau". Camp: "chạy ngay" lấy ô camp trống sớm nhất; "0:05 ngày mai" từ 0:05 giờ Campuchia của ngày lịch kế tiếp, cách 3 phút | Hàm thuần ở `host_bridge/src/logic/` tính giờ từ `schedule_slots`; AI không truyền giờ |
| PB-5 | Mẫu Pancake /SKU: phím tắt đã có thì dừng và báo, không ghi đè; gắn thẻ TEST; mỗi SKU một lần. Mini-MVP không tạo mẫu /fbSKU. *(amend 2026-11-25, bỏ cam kết)* Không còn chính sách fanpage: AI được viết lời kích cầu và lời trấn an chung trong mẫu (không chữ số, không thời hạn cụ thể); bài đăng fanpage không có câu cam kết | Workflow `launch_runner` hỏi Pancake trước khi tạo |
| PB-6 | Trước mỗi hành động ra ngoài, ghi một dòng có khóa chống trùng. Đứt giữa chừng thì đối chiếu với bên ngoài trước khi thử lại | `outbound_actions`; với camp thì tìm camp theo tên trên Meta trước khi tạo |
| AD-1 | Camp `SKU \| PAGE \| Mess`; nhóm và quảng cáo `SKU \| PAGE \| DDMMYY \| <tên file video không đuôi>` (amend 2026-12-03, theo ecom-flow; trước là `... \| Mess \| DDMMYY \| SKU_NN`). Mỗi bài một nhóm, một quảng cáo | Hàm thuần ở `host_bridge/src/logic/` đặt tên (quyết định 0008) |
| AD-5 | Trần ngân sách cứng; ngân sách lấy từ `settings` | Node Code kiểm trần. Thêm lớp ngoài cùng: giới hạn chi tiêu tài khoản quảng cáo đặt ngay trên Meta |
| AD-6 | Mã failed không tự tắt camp, xóa mẫu hay gỡ bài; chỉ cảnh báo nếu camp còn chạy | Workflow `verdict` |
| RP-2 | Báo cáo chỉ thêm dòng, chỉ 6 cột đầu, kiểm dòng tiêu đề trước khi ghi | Workflow `daily_report` |
| RP-5 | SKU đã dùng, kể cả đã xóa, không dùng lại | `sku_intake` kiểm bảng `skus` |
| Mới | Chỉ nhận lệnh và nút bấm từ `chat_id` của Bắp Đại Ca | `telegram_poller` |
| Mới | `host_bridge` chỉ đọc ghi trong `D:\camflow\inbox` và `D:\camflow\sku`, chỉ xóa thư mục SKU có trạng thái `failed` quá 7 ngày hoặc thư mục `round_N` của mã win | Kiểm đường dẫn trong `host_bridge` |
| Mới | Node Execute Command giữ tắt. Token nằm trong kho khóa mã hóa của n8n, không nằm trong prompt hay file | Cấu hình n8n |

## 11. Tích hợp bên ngoài

Mỗi tích hợp có một bước thử riêng trước khi nối vào luồng. Cột "Còn phải kiểm" là những điều chưa ai thử trên tài khoản thật.

| Dịch vụ | Dùng cho | Cách nối trong n8n | Còn phải kiểm |
| --- | --- | --- | --- |
| Google Flow qua module Flow | Sinh ảnh | HTTP tới `host_bridge`; `host_bridge` chạy job tuần tự một tab, giãn cách 6 giây, cầu dao khi Google báo bất thường | Selector và mã gói mạng trong spec điều khiển Flow còn đúng không; số ảnh mẫu nhận thật; tỉ lệ hoàn thành (bước 1) |
| Gemini API | Phân tích, viết, dịch, chấm ảnh | Node Google Gemini hoặc HTTP | Hạn mức gói miễn phí có đủ cho 20 SKU mỗi ngày không; chất lượng dịch Khmer |
| Meta Graph API | Đăng bài lên fanpage | HTTP, khóa lưu trong kho khóa của n8n | Tải video lên trang (file lớn phải tải nhiều phần) và thời gian Meta xử lý video trước khi đăng; quyền của System User trên 4 fanpage |
| Meta Marketing API | Camp, nhóm quảng cáo, quảng cáo dùng bài đã đăng, đích Messenger, mẫu tin nhắn tên SKU; lấy số liệu | HTTP | Múi giờ của tài khoản quảng cáo; cách tạo và chọn mẫu tin nhắn qua API; quảng cáo bị xét duyệt bao lâu |
| Pancake API | Mẫu trả lời nhanh /SKU: tải ảnh lên kho ảnh, tạo mẫu nhiều phần, gắn thẻ TEST, kiểm phím tắt đã có | HTTP | API không công khai: cần lệnh mẫu Bắp Đại Ca đang dùng, đã xóa token |
| Telegram Bot API | Lệnh, duyệt, báo | HTTP: `getUpdates` mỗi phút, gửi album ảnh, tin có nút | Không được bật webhook cho bot này, vì có webhook thì `getUpdates` không chạy |
| Google Sheets | Báo cáo, bảng theo dõi | Node Google Sheets | ID trang tính báo cáo hiện tại |
| Google Drive | Sao lưu hằng tuần | Node Google Drive | Dung lượng còn trống trong 15 GB miễn phí |
| Notion (bước 10) | Bảng Kanban | Node Notion và HTTP cho tải ảnh | Ảnh lớn hơn 5 MiB phải nén |

## 12. Vận hành

**Chạy nền trên Windows:**

- Docker Desktop tự mở khi đăng nhập Windows. Container n8n đặt chế độ tự khởi động lại.
- `host_bridge` chạy bằng Task Scheduler lúc đăng nhập, trong phiên Windows của Bắp Đại Ca, vì module Flow cần Chrome đã đăng nhập Google. Chrome dùng hồ sơ riêng, Bắp Đại Ca tự đăng nhập một lần.
- Máy không ngủ. Windows tự đăng nhập sau khi khởi động lại. Windows Update chỉ khởi động lại trong khung giờ Bắp Đại Ca đặt, không trùng đợt camp từ 0:05.
- Giao diện n8n có mật khẩu chủ tài khoản, chỉ mở trong máy hoặc mạng nhà.

**Khi có lỗi:**

- Mọi workflow trỏ tới `error_handler`. SKU chuyển `blocked`, Telegram báo tên workflow, bước và lỗi. Sửa xong thì gõ `/retry A0123`.
- Máy tắt lúc tới giờ đăng hoặc giờ camp: bật lại thì `launch_runner` chạy bù ngay, vẫn cách 3 phút; chỉ ô camp có cảnh báo trễ (bài vốn đăng ngay).
- Google báo hoạt động bất thường, hết hạn mức hoặc mất đăng nhập: cầu dao của module Flow dừng sinh ảnh cho mọi SKU, không tự chạy lại, báo Telegram. Project Flow bị gắn cờ vào sổ đen. Bắp Đại Ca kiểm Chrome rồi gõ /resume\_flow. Lỗi thường của một cảnh (hết giờ chờ, chạm bộ lọc an toàn) chỉ đánh lỗi cảnh đó.
- Meta trả lỗi giữa chuỗi lên sóng: dừng tại bước đó. `/retry` chạy tiếp từ bước lỗi, bước đã xong không làm lại nhờ `outbound_actions`.
- `/pause` dừng mọi việc lên sóng ngay. Các bước tạo ảnh và viết bài vẫn chạy.

**Sao lưu mỗi tuần**, đưa lên Google Drive:

- File xuất của 12 workflow.
- File xuất của các bảng Data Tables.
- Thư mục `sop\`.
- Thư mục các mã win, chỉ gồm `approved\` và `03_content\`.

Mã đang test và mã failed không sao lưu. Khóa mã hóa của n8n ghi ra giấy hoặc trình quản lý mật khẩu, không đưa lên Drive, vì thiếu nó thì các khóa API đã lưu không mở được.

**Theo dõi hằng ngày:** `/today` trả về số SKU theo từng trạng thái, các ô giờ đã xếp, các SKU `blocked` và lượt chờ duyệt quá 12 giờ.

## 13. Thứ tự dựng và tiêu chí nghiệm thu

Làm theo thứ tự dưới đây. Xong mỗi bước là Bắp Đại Ca thấy được kết quả ngay. Hai bước rủi ro nhất (Flow và duyệt qua Telegram) làm trước, vì nếu hỏng thì cả thiết kế phải đổi.

| Bước | Dựng | Xong khi |
| --- | --- | --- |
| 0. Chuẩn bị | Docker Desktop, n8n có mật khẩu, Telegram bot, khóa Gemini, token System User, quyền Google. Đặt giới hạn chi tiêu tài khoản quảng cáo trên Meta. Ghi múi giờ của tài khoản quảng cáo | Nhắn `/ping`, bot trả lời trong 1 phút |
| 1. `host_bridge` + thử Flow | 4 lệnh của `host_bridge` và module Flow (Direct Canvas), test thuần chạy trước; chạy 20 lượt sinh ảnh trên 2 sản phẩm | Từ 95% lượt hoàn thành không cần người can thiệp. Dưới mức đó thì dừng lại bàn trước khi làm tiếp |
| 2. Duyệt qua Telegram | `telegram_poller`, bảng `approvals`, node Wait, nút và góp ý bằng chữ | Bấm nút trên điện thoại bằng 4G, workflow chạy tiếp trong 1 phút; góp ý ghi đúng vào `feedback` |
| 3. Nhập SKU | `sku_intake` | `/intake A0123` chuyển thư mục, có `brief.json`, Telegram gửi tóm tắt. Thiếu giá hoặc SKU trùng thì dừng và báo |
| 4. Bộ ảnh | `image_generation`, bảng `scenes` khởi đầu khoảng 30 bối cảnh | 3 SKU thật đi qua ít nhất 2 vòng góp ý và có bộ `approved` |
| 5. Chữ và Khmer | `content_writing`, `khmer_translation` | Cố ý đặt sai một con số thì bị chặn. Nhân viên Campuchia đọc 5 bài và 5 mẫu, không có lỗi làm khách hiểu sai |
| 6. Đăng bài và xếp lịch | Phần đăng bài của `launch_runner`, bảng `schedule_slots` | 3 SKU: bài lên ngay, cách 3 phút; camp "0:05 ngày mai" tạo đúng 0:05, 0:08, 0:11 (amend 2026-12-03; trước 0:05, 0:20, 0:35 cho bài). Ngắt mạng giữa lúc đăng rồi chạy lại, chỉ có một bài |
| 7. Lên camp | Phần camp của `launch_runner` | Camp, nhóm quảng cáo, quảng cáo đúng tên và thông số mặc định. Ngắt mạng giữa chừng rồi chạy lại, chỉ có một camp |
| 8. Pancake | Phần Pancake của `launch_runner` (cần lệnh mẫu) | Mẫu /SKU có thẻ TEST, đúng thứ tự các phần. Phím tắt đã có do nhân viên tạo thì dừng, không ghi đè |
| 9. Báo cáo và vòng đời | `daily_report`, `verdict`, `trash_cleanup`, `relaunch_winner`, `error_handler`, `weekly_backup` | 3 ngày báo cáo khớp số trên trình quản lý quảng cáo; mã failed bị dọn đúng hạn; mã win lên lại được |
| 10. Notion (tùy chọn) | Database `SKU Board` | Kanban đổi theo trạng thái trong vòng 1 phút |

**Nghiệm thu mini-MVP:** đạt cả sáu tiêu chí, trên máy thật với sản phẩm thật.

- [ ] `MINI-1` Một ngày đưa 10 SKU từ thư mục tới camp đang chạy, chỉ thao tác qua Telegram.
- [ ] `MINI-2` Không đăng trùng, không tạo trùng camp, kể cả khi ngắt mạng giữa chừng rồi chạy lại.
- [ ] `MINI-3` Ở 30 bài và mẫu bản Khmer: giá, SKU khớp dữ liệu nhập; không có số nào do AI tự thêm.
- [ ] `MINI-4` Bước lỗi dừng đúng chỗ, báo Telegram, `/retry` không lặp bước đã xong.
- [ ] `MINI-5` Báo cáo 7 ngày liền đúng mẫu, không trùng dòng, không ghi vào 2 cột nhân viên nhập.
- [ ] `MINI-6` Dựng lại được n8n trên máy khác từ bản sao lưu trên Google Drive.

## 14. Giả định, rủi ro, câu hỏi còn mở

**Giả định đang dùng** (sai thì sửa spec trước khi dựng bước liên quan):

- G1. Đã chốt 18/11/2026: bài đăng dùng video Bắp Đại Ca làm; bộ ảnh AI dùng cho phần ảnh của mẫu trả lời Pancake.
- G2. Đã chốt 18/11/2026: mini-MVP chỉ tạo mẫu /A0123, gồm 5–6 ảnh đầu của bộ đã duyệt, tin giới thiệu, tin giá + CTA (amend 2026-11-25, bỏ cam kết: không còn đoạn cam kết cố định). Mẫu /fbA0123 (ảnh feedback thật + nội dung cố định của fanpage) chỉ tạo khi SKU win và đã có phản hồi thật của khách; đó là nhiệm vụ sau.
- G3. Đã chốt 18/11/2026: một SKU lên được nhiều fanpage, thường test một fanpage; danh sách ghi ở dòng fanpages của `product_info.txt`.
- G4. Đã chốt 18/11/2026: bài và mẫu trả lời đăng bằng tiếng Khmer, dịch từ bản tiếng Việt đã duyệt, qua phép kiểm KM-2.
- G5. Báo cáo chạy lúc 9:00 giờ Campuchia, ghi số của ngày hôm trước.
- G6. Lên lại mã win: bài chữ mới, dùng lại bộ ảnh đã duyệt, không đẩy lại mẫu Pancake.
- G7. Hạn mức gói miễn phí của Gemini API đủ cho 20 SKU mỗi ngày. Gói miễn phí có thể được Google dùng để cải thiện sản phẩm theo điều khoản của họ.

| Rủi ro | Mức | Cách giảm |
| --- | --- | --- |
| Module Flow hỏng khi Flow đổi giao diện, hoặc Google hạn chế tài khoản vì tự động hóa | Cao | Thử ở bước 1; giãn nhịp sinh ảnh; dừng sau 3 lỗi liên tiếp; đường lùi là bỏ ảnh tay vào `approved\` |
| n8n 3.0 còn mới, lỗi của bản đầu | Trung bình | Ghim một phiên bản Docker cụ thể, chỉ nâng sau khi xuất sao lưu |
| Data Tables không có ràng buộc duy nhất | Trung bình | Đọc trước khi ghi, `launch_runner` chạy từng lượt, đối chiếu với Meta trước khi tạo lại |
| API quảng cáo Meta nhiều tham số, dễ cấu hình sai ngân sách hoặc đối tượng | Cao | Thử với ngân sách thấp; trần ngân sách trong code; giới hạn chi tiêu đặt trên Meta |
| API Pancake không công khai, có thể đổi | Trung bình | Dựng theo lệnh mẫu; lỗi thì dừng và báo, nhân viên tạo mẫu tay |
| Chỉ có một máy | Trung bình | Sao lưu hằng tuần; tiêu chí `MINI-6` |

**Câu hỏi còn mở** (hỏi từng câu, theo thứ tự):

1. Lệnh mẫu gọi API Pancake (đã xóa token), cần trước bước 8.

**Đường lên cam-flow đầy đủ:**

- Các bảng Data Tables chuyển thẳng sang bảng PostgreSQL đã thiết kế.
- `host_bridge` trở thành adapter Flow của cam-flow.
- Lệnh gọi Meta và Pancake đã chạy trong n8n là bản mẫu cho adapter.
- SOP và thư viện bối cảnh dùng nguyên.

**Nguồn**

- [n8n v3.0 breaking changes](https://docs.n8n.io/changelog/v30-breaking-changes)
- [n8n Data tables](https://docs.n8n.io/data/data-tables/)
- [n8n 2.x: Execute Command bị tắt sẵn](https://community.n8n.io/t/cant-enable-execute-command-node/268110)
- [n8n 2.x: giới hạn thư mục được đọc ghi](https://wotai.co/blog/n8n-v2-migration-guide)
- [Telegram Trigger đòi HTTPS công khai](https://community.n8n.io/t/telegram-node-trigger-does-not-work/189625)
- [Giấy phép n8n cho dùng nội bộ](https://community.n8n.io/t/is-self-hosting-free-for-internal-company-use-with-simple-workflows/300120)
- [Notion: giới hạn khối workspace](https://developers.notion.com/reference/workspace-block-limits)
- [Notion: giới hạn yêu cầu API](https://developers.notion.com/reference/request-limits)
- [Notion: file và media](https://developers.notion.com/docs/working-with-files-and-media)
- [Gemini API: model nào miễn phí](https://yingtu.ai/en/blog/google-gemini-api-free-tier-limits-2026)
