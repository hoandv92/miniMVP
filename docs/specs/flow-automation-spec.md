# Đặc tả: Điều khiển trình duyệt `flow.google.com` để tạo ảnh hàng loạt theo kịch bản

**Mục đích tài liệu**: bàn giao cho một dự án khác tự xây module này. Tài liệu **độc lập**, không phụ thuộc mã của dự án gốc.
**Phiên bản**: 1.0 — 2026-11-18
**Nguồn kinh nghiệm**: một ứng dụng desktop (Electron + Playwright) đã chạy cơ chế này; các bẫy ở mục 14 là bài học thật từ đó.
**Mức độ chắc chắn**: giao diện và giao thức của Flow **không có tài liệu chính thức** và Google có thể đổi bất cứ lúc nào. Mọi selector, `rpcid`, vị trí trường trong gói tin ở dưới là **quan sát được tại thời điểm viết**, phải kiểm lại bằng Flow thật trước khi tin.

---

## 1. Mục tiêu và phạm vi

### 1.1 Bài toán
Có một **kịch bản** gồm nhiều cảnh (mỗi cảnh = 1 prompt + vài ảnh tham chiếu + tỉ lệ khung). Cần tự động: mở Google Flow bằng tài khoản người dùng, nhập từng cảnh, bấm tạo, thu ảnh kết quả chất lượng gốc về ổ đĩa, báo kết quả từng cảnh.

### 1.2 Trong phạm vi
- Điều khiển Chrome thật, giữ đăng nhập lâu dài.
- Chạy kịch bản: nhập prompt, đính ảnh tham chiếu, chọn model / tỉ lệ / số lượng, bấm tạo.
- Nghe thụ động các gói mạng của chính trang Flow để lấy ảnh, mã ảnh, hạt giống (`seed`) và lỗi.
- Tải ảnh gốc, chống trùng, kiểm chất lượng, ghi tệp + bảng kết quả.
- Phát hiện cờ «hoạt động bất thường» và tự phục hồi / dừng an toàn.
- Hàng đợi, giãn cách, tạm dừng / chạy tiếp.

### 1.3 Ngoài phạm vi (mặc định)
Tạo video, nâng 2K, viết prompt (kịch bản đã có sẵn), giao diện người dùng, lưu trữ lâu dài ngoài tệp. Hai mục đầu có ghi chú mở rộng ở mục 12.

### 1.4 Ràng buộc nền
- **Chỉ dùng tài khoản của chính người dùng**, một người một máy. Không dùng để vượt giới hạn, không chạy nhiều tài khoản.
- **Không gọi API nội bộ của Google bằng HTTP giả lập** để tạo ảnh (xem 2.2).
- Phiên bản gốc chạy trên Windows; các phần phụ thuộc hệ điều hành được đánh dấu **[Windows]**.

---

## 2. Nguyên lý bắt buộc

### 2.1 Vì sao phải dùng Chrome thật
Các lệnh tạo ảnh của Flow được bảo vệ bằng reCAPTCHA Enterprise và chống bot. Thử gọi HTTP trực tiếp (kèm cookie, Bearer token hoặc chữ ký SAPISID) bị từ chối `401/403`. Lời giải đã chứng minh: **điều khiển Chrome thật, bấm đúng giao diện**, để chính trang tự sinh token reCAPTCHA hợp lệ.

### 2.2 Quan sát thụ động, không giả lập
- Lắng nghe `request` / `response` của trang để **đọc**, không tự gửi lệnh tạo ảnh.
- Bài học: một nhánh «tạo ảnh bằng `fetch` trong trang» thiếu token reCAPTCHA đã bị gỡ vì kích hoạt cảnh báo. Mọi lệnh tạo ảnh phải đi qua **nút bấm giao diện**.

### 2.3 Hai nguồn lấy ảnh, theo thứ tự ưu tiên
1. **Gói mạng** (`batchexecute`, mục 5): có đủ `mediaId`, URL ảnh gốc đã ký, `seed`, `prompt` → đáng tin nhất.
2. **DOM** (thẻ `<img>` trên lưới kết quả): dự phòng khi gói mạng không bắt được.

---

## 3. Kiến trúc đề xuất

```
 Job (kịch bản JSON) ──► JobQueue ──► ShotRunner ──┬─► FlowPageDriver  (thao tác giao diện, mục 7–8)
                         (giãn cách,               │
                          tạm dừng)                ├─► NetworkObserver (giải mã gói mạng, mục 5)
                                                   │
                                                   ├─► ImageCollector  (chống trùng, tải, kiểm 1K, mục 9)
                                                   │
                                                   └─► ErrorGuard      (lỗi bất thường, cầu dao, phục hồi, mục 10)
                         BrowserSession (Chrome thật, hồ sơ riêng, 1 tab bền vững, mục 4)
                                   │
                         ResultStore (tệp ảnh + manifest + nhật ký)
```

| Module | Trách nhiệm | Ghi chú |
| :-- | :-- | :-- |
| `BrowserSession` | Khởi chạy / nối Chrome, giữ 1 tab, đăng nhập một lần | Mục 4 |
| `NetworkObserver` | Thuần hàm giải mã gói `batchexecute`; gắn/gỡ listener | **Tách riêng, test được bằng dữ liệu mẫu**, không cần trình duyệt |
| `FlowPageDriver` | Mọi selector và thao tác giao diện nằm **một chỗ** | Bài học: để selector rải rác thì Flow đổi giao diện là vá nhiều nơi |
| `ImageCollector` | Nhận ảnh, đóng dấu độc quyền, tải, kiểm, ghi tệp | Mục 9 |
| `ErrorGuard` | Phân loại lỗi, cầu dao, phục hồi | Mục 10 |
| `JobQueue` | Lập lịch tuần tự, giãn cách, tạm dừng / chạy tiếp | Mục 11 |
| `ResultStore` | Ghi ảnh + `manifest.json` + nhật ký | Mục 3.2 |

Gợi ý công nghệ: TypeScript + `playwright-core` (không cần tải trình duyệt kèm theo vì dùng Chrome đã cài). Ngôn ngữ khác dùng được nếu có thư viện điều khiển CDP tương đương.

### 3.1 Hợp đồng đầu vào (kịch bản)
```json
{
  "jobId": "string, duy nhất",
  "projectKey": "string — khóa gom nhóm; 1 khóa dùng 1 Project Flow",
  "defaults": { "aspectRatio": "3:4", "imagesPerShot": 1, "model": "Nano Banana 3" },
  "shots": [
    {
      "shotId": "string, duy nhất trong job",
      "promptText": "chuỗi 1 dòng gửi nguyên văn vào ô soạn thảo",
      "referenceImages": ["đường dẫn tuyệt đối, tối đa 10"],
      "aspectRatio": "tuỳ chọn, ghi đè mặc định",
      "imagesPerShot": "tuỳ chọn, 1–4",
      "colorGroup": "tuỳ chọn — các cảnh cùng nhóm được phép gom lô"
    }
  ],
  "outputDir": "thư mục gốc lưu ảnh"
}
```
Quy tắc: `promptText` là **chuỗi đã hoàn chỉnh** — module này không viết hay sửa nội dung (ngoại lệ ở mục 8.2: bỏ ký tự `@` đứng trước định danh). `referenceImages` phải tồn tại trên đĩa; thiếu ⇒ cảnh lỗi ngay, **không gửi gì sang Flow**.

### 3.2 Hợp đồng đầu ra
- Ảnh: `<outputDir>/<colorGroup|default>/<jobId>_<shotId>_<i>of<n>.jpg`.
- `manifest.json` (ghi **nguyên tử** sau mỗi cảnh): với mỗi cảnh `{ shotId, status: pending|running|completed|error|skipped, files[], flowMediaIds[], seeds[], durationMs, error? , attempts }`.
- Sự kiện tiến độ (callback / event emitter): `shot_started`, `shot_completed`, `shot_failed`, `job_paused` (kèm lý do), `job_completed`.
- Lỗi luôn kèm **thông điệp đọc được** nêu nguyên nhân và việc cần làm (ví dụ «Flow từ chối do hoạt động bất thường — đã dừng, hãy mở Chrome kiểm tra»).

---

## 4. Phiên Chrome

| Hạng mục | Yêu cầu |
| :-- | :-- |
| Hồ sơ | Thư mục `user-data-dir` **riêng** cho module, giữ đăng nhập vĩnh viễn. Có thao tác «Mở Chrome để đăng nhập» (hiện cửa sổ, vào `https://flow.google.com/`). |
| Cách khởi chạy | **Tự `spawn` Chrome sạch** rồi nối bằng CDP: `chrome.exe --user-data-dir=<hồ sơ> --remote-debugging-port=<cổng> --no-first-run --no-default-browser-check`, sau đó `connectOverCDP('http://127.0.0.1:<cổng>')`. **Chỉ 4 cờ này.** |
| Vì sao không dùng `launchPersistentContext` | Playwright tự chèn ~35 cờ tự động hóa (ví dụ `--enable-unsafe-swiftshader`, `--remote-debugging-pipe`, `--use-mock-keychain`, `--enable-features=CDPScreenshotNewSurface`, `--no-sandbox`) làm dấu vết rõ rệt. Chỉ dùng làm **đường dự phòng** (mất lợi ích này). |
| Dọn tiến trình nhiễm | **[Windows]** Trước khi khởi chạy, nếu có `chrome.exe` dùng cùng hồ sơ mà dòng lệnh chứa các cờ nhiễm ở trên thì tắt nó rồi chạy lại sạch. |
| Nối lại | Thử nối vào cổng trước; chưa có thì `spawn` rồi thử nối tối đa 15 lần, cách 600 ms. Khi context đóng ⇒ xóa tham chiếu tab để lần sau dựng lại. |
| Cổng CDP | **Nên cấu hình được hoặc chọn cổng trống ngẫu nhiên.** Bản gốc cố định 9229 trùng cổng debug mặc định của Node (rủi ro nối nhầm). |
| Tìm Chrome | **[Windows]** `C:\Program Files\Google\Chrome\Application\chrome.exe`, bản `(x86)`, và `%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe`. Hệ khác: thêm đường dẫn tương ứng. |
| Một tab bền vững | Dùng **đúng 1 tab** cho mọi cảnh. Chọn lại tab đang ở `flow.google.com/project/…` (không thuộc sổ đen, mục 10.3); chưa có thì tab Flow bất kỳ; chưa có nữa mới mở tab mới. Không mở tab mới mỗi cảnh. |
| Khóa giao diện | Một khóa tuần tự (mutex) bao giai đoạn **thao tác giao diện** (mở Project → Send). Vòng **chờ kết quả** không cần khóa. |

---

## 5. Giải mã gói mạng `batchexecute`

### 5.1 Nhận diện
Yêu cầu có đường dẫn chứa `/data/batchexecute` (tham số `rpcids=<id>[,<id>…]`) trên `flow.google.com` (hoặc `labs.google`).

### 5.2 Phong bì
Thân phản hồi bắt đầu bằng tiền tố chống XSSI `)]}'`. Bỏ tiền tố, duyệt từng dòng bắt đầu bằng `[`, `JSON.parse`, rồi duyệt đệ quy mọi mảng có dạng:
```
["wrb.fr", "<rpcid>", "<chuỗi JSON payload hoặc null>", …, <khối lỗi ở vị trí [5]>]
```
- `payload` là chuỗi ⇒ `JSON.parse` lần nữa; thất bại thì giữ nguyên chuỗi.
- `node[2] == null` và `node[5]` là mảng ⇒ **khung lỗi**: mã số ở `node[5][0]`, thu mọi chuỗi trong `google.rpc.ErrorInfo` và mọi chuỗi khớp `PUBLIC_ERROR_*`, `RESOURCE_EXHAUSTED`, `UNAUTHENTICATED`, `PERMISSION_DENIED`, `SAFETY_*`, `RAI_FILTERED`.
- Dự phòng: nếu không dòng nào ra khung, thử parse cả thân như một mảng nhiều dòng.

### 5.3 Các `rpcid` quan sát được
| rpcid | Ý nghĩa | Cách dùng |
| :-- | :-- | :-- |
| `maseQ` | Tải ảnh lên Project, trả `mediaId` (UUID). Mẫu thật (B1): `payload[0][0]` = `mediaId`, `[0][1]` = `projectId`, `[0][2]` = `workflowId`, `[0][6][2]` = kích thước; `payload[1]` = `[workflowId, _, _, [tênTệp, thờiĐiểm, _, _, mediaId], projectId]`. Xong khoảng 8 s sau khi đặt tệp | Biết ảnh tham chiếu đã tải xong; ghi `mediaId` |
| `ogiZ0b` | **Kết quả tạo ảnh** (đồng bộ, ~15–20 s) | Nguồn ảnh chính |
| `Zzl0ze` | **Lịch sử media của Project** (quan sát trên Flow thật 2026-11-19: về khi mở Project, khoảng 80 KB) | **Trước Send**: gom mã media và URL ảnh vào tập loại trừ (mục 5.4a). Không bao giờ là nguồn ảnh kết quả |
| `as29s` | **Lấy media theo mã** (xác nhận ở B1, 2026-11-19): trước khi tải ảnh lên, Flow hỏi mã đó có chưa (trả lỗi mã 5 NOT_FOUND); sau khi tải, trả bản ghi của ảnh vừa tải. **Không phải** lịch sử Project (đó là `Zzl0ze`) | Nếu xuất hiện **trước Send**: gom vào tập loại trừ (ảnh vừa tải không bao giờ là kết quả); sau Send ở chế độ Agent: nguồn ảnh mới. Lỗi mã 5 (NOT_FOUND) là nền, bỏ qua. Mẫu thật: `real-as29s-media-by-id.txt`, `real-as29s-not-found.txt` |
| `vrrFtb`, `bOKtO` | Danh sách ảnh sau một lượt Agent (`bOKtO` hay trả URL `…/asb/<token>` không có hậu tố kích thước) | Chỉ chế độ Agent |
| `WuwhI` | **Gói ghi nhật ký sự kiện** của trang (PAGE_VIEW, FLOW_UPLOAD, ADD_REFERENCE_INGREDIENT; phản hồi `[]`), xác nhận ở B1. Không phải lỗi khung chat Agent | Không đọc. Lỗi trên gói này **không** nghiêm trọng; chỉ dấu hiệu bất thường rõ ràng (câu «we noticed some unusual activity» hoặc lý do `UNUSUAL_ACTIVITY…`) mới tính (mục 5.5) |
| `FlowCreationAgentService/StreamChat` | Luồng chat của Agent (không phải `batchexecute`) | Chế độ Agent: biết lượt vẽ đã kết thúc |
| `YhhmEf`, `eb1hJf`, `nprQif`, `MZZa6b`, `jwpduf` | Tạo video / hỏi trạng thái video | Chỉ khi mở rộng video |

### 5.4 Cấu trúc bản ghi ảnh (`ogiZ0b`)
Duyệt hai lượt:
1. Gom `workflowId → { displayName, projectId }` từ nút dạng `[uuid, …, [tên], uuid]` (`node[0]` UUID, `node[3]` mảng, `node[4]` UUID).
2. Gom bản ghi ảnh: nút có `node[0]` = `mediaId` (UUID), `node[2]` = `workflowId` (UUID), `node[6]` là mảng có phần tử đầu là mảng `details`, `node[6][2]` = `[rộng, cao]`.
   - `details[13]` = **URL ảnh gốc đã ký** (HTTPS); thiếu thì lấy chuỗi `https://` đầu tiên không phải `.mp4`.
   - `details[1]` = `seed` (số), `details[7]` = `prompt`.

Quy tắc đọc:
- **Mặc định chỉ đọc khung `ogiZ0b`**. Không đọc `as29s` (media theo mã) để khỏi nhặt ảnh tham chiếu hay thumbnail cũ (`~382×512`).
- Cờ «đọc lịch sử» (thêm `as29s`) **chỉ** dùng trước khi Send để lập tập loại trừ (lịch sử Project chính là `Zzl0ze`, mục 5.4a).
- Cờ «đọc media của Agent» (thêm `as29s`, `vrrFtb`, `bOKtO`): bản ghi từ khung không phải `ogiZ0b` **phải có `prompt` hoặc `seed`** (loại ảnh nguyên liệu mới tải lên).

### 5.4a Lịch sử Project (`Zzl0ze`)
Khung `payload` là mảng; `payload[1]` là các nút workflow (như 5.4), `payload[2]` là **danh sách bản ghi media** của Project. Mỗi bản ghi `[mediaId, projectId, uuid, null, null, meta, chiTiết]`:
- `node[0]` = `mediaId` (UUID).
- Ảnh tải lên: kích thước ở `node[6][2]` = `[rộng, cao]`.
- Ảnh hoặc video do Flow tạo: `node[6]` (hoặc `node[7]`, tùy loại) chứa mảng `details` với `seed` ở `[1]`, `prompt` ở `[7]`, URL ở `[8]` (khác `details[13]` của `ogiZ0b`).
- Mọi chuỗi `https://` trong bản ghi (thường dạng `…/asb/<token>`) đều là ảnh hoặc video đã có.
- Project rỗng (B2): `payload[2]` = `null` ⇒ lịch sử rỗng, không phải lỗi. Mẫu thật đã che: `real-zzl0ze-empty-project.txt`.

Cách dùng: **chỉ trước Send**, đọc `node[0]` và mọi URL của bản ghi để lập tập loại trừ (`preExistingMediaIds`, `preExistingImageKeys`). Code đọc đúng hai thứ đó và không giải mã thêm cấu trúc bên trong, vì cấu trúc thay đổi theo loại media. Không bao giờ coi `Zzl0ze` là nguồn ảnh kết quả (bẫy B11). Mẫu thật đã che: `host_bridge/test/fixtures/batchexecute/real-zzl0ze-project-media.txt`.

### 5.5 Phân loại lỗi RPC
| Loại | Điều kiện | Thông điệp gợi ý |
| :-- | :-- | :-- |
| **Bất thường** | chữ «we noticed some unusual activity» / `PUBLIC_ERROR_UNUSUAL_ACTIVITY` / lý do khớp `UNUSUAL_ACTIVITY\|BOT\|ABUSE\|RECAPTCHA` / mã `3` mà không thuộc 2 loại dưới | «Flow từ chối do phát hiện hoạt động bất thường. Đã dừng để bảo vệ tài khoản.» |
| **An toàn** | lý do khớp `SAFETY\|POLICY\|UNSAFE\|RAI_FILTERED` | «Prompt chạm bộ lọc an toàn; hãy chỉnh nhẹ mô tả trang phục/bối cảnh.» |
| **Hạn mức** | mã `8` hoặc lý do khớp `QUOTA\|EXHAUSTED\|CREDIT\|RATE_LIMIT` | «Hết hạn mức hoặc chạm giới hạn tốc độ.» |

**Lỗi nghiêm trọng** chỉ được tính **sau khi đã Send** (`generationSubmitted = true`); lỗi đến trước Send (thường do tải lịch sử Project) phải bị bỏ qua. Khi đã Send: loại bất thường / an toàn / hạn mức, hoặc mọi lỗi của `ogiZ0b`, đều nghiêm trọng. Ngoại lệ: `WuwhI` là gói nhật ký sự kiện, nên trên gói này chỉ dấu hiệu bất thường **rõ ràng** (câu hoặc mã lý do) mới nghiêm trọng; mã 3, mã 8, lý do an toàn/hạn mức hay lỗi khác trên `WuwhI` chỉ ghi nhật ký, không dừng cảnh, không bật cầu dao.

> Cảnh báo heuristic: «mã 3 không rõ lý do ⇒ bất thường» có thể bắt nhầm một lỗi tham số thường. Nên ghi nhật ký nguyên văn khung lỗi để người vận hành xem được.

---

## 6. Vòng đời một job

1. Kiểm kịch bản (mục 3.1): trùng `shotId`, thiếu ảnh, quá 10 ảnh tham chiếu ⇒ từ chối cả job hoặc đánh lỗi cảnh trước khi chạm Flow.
2. Dựng phiên Chrome; mở / tái dùng Project của `projectKey` (mục 7.1).
3. Với mỗi cảnh (hoặc lô, mục 8) theo hàng đợi: chạy quy trình 7 (hoặc 8) → ghi `manifest.json` → phát sự kiện.
4. Lỗi nhóm bất thường / hạn mức / xác thực ⇒ **cầu dao**: tạm dừng cả job (mục 10.2). Lỗi khác ⇒ đánh lỗi cảnh và đi tiếp.
5. Kết thúc: `job_completed` kèm thống kê.

---

## 7. Chế độ dự phòng — Direct Canvas (mỗi cảnh một lượt Send)

> Amend 2026-11-19: từ nay là chế độ **dự phòng** (`settings.flow_mode = direct`). Chế độ chính là Agent Batch (mục 8).

Đây là chế độ nên làm trước: đơn giản, dễ kiểm, đã dùng ổn định.

### 7.1 Mở Project
- Mỗi `projectKey` ↔ **1 Project Flow** (tiêu đề đặt có tiền tố cố định + khóa). Lưu URL `/project/<id>` ở bộ nhớ và ở ổ lưu của bạn để lần sau mở lại đúng chỗ.
- Nếu tab đã ở đúng Project và ô soạn thảo hiển thị ⇒ **không `goto` lại**, chỉ chờ ~2,5 s cho giao diện ổn định.
- Ngược lại: `goto` URL đã biết (45 s); chưa có URL thì vào `https://flow.google.com/`, tìm thẻ Project theo tiêu đề, không thấy thì bấm **New project**.
- Chờ ô soạn thảo hiển thị (30 s). Ghi URL Project vào ổ lưu **ngay khi vào được Project, trước bước chip và Send**: cảnh lỗi trước Send vẫn giữ URL, lần chạy sau dùng lại đúng Project thay vì tạo Project mới (B1). Project trong sổ đen không bao giờ được ghi hay dùng lại.
- **Bỏ qua mọi Project nằm trong sổ đen** (mục 10.3).

### 7.2 Dọn đường (mỗi cảnh)
Đóng thanh Cookie; tắt Agent Mode nếu đang bật (đóng khung chat Agent rồi bỏ chọn chip); đóng mọi drawer / overlay còn mở.

### 7.3 Cài đặt khung
Mở bảng Settings → chọn tab **Image** → tỉ lệ khung → số lượng `x{n}` → model (mở menu «Select model family», chọn mục theo chữ hiển thị). Sau đó đóng overlay: **nhấn `Escape` tối đa 2 lần** cho tới khi không còn `.cdk-overlay-pane` hiển thị (Angular xếp 2 lớp; một lần `Escape` chỉ đóng lớp trên).
Tối ưu: nhớ cấu hình đã đặt theo `(tab, Project, tỉ lệ, số lượng, model)`; trùng thì bỏ qua bước này.

### 7.4 Ảnh tham chiếu (chip)
- Chip nằm **ngoài** ProseMirror (B1): `div.prompt-top-row > flow-ingredient-bar > div.ingredient-bar-container > flow-ingredient-chip > button.chip-container[aria-label="Ingredient"]`. Đếm chip bằng `flow-ingredient-bar button.chip-container` có kích thước; không cần ngưỡng khoảng cách từ mép trên. `Ctrl+A`/`Backspace` trong ô soạn thảo không xóa chip.
- **Tái dùng chip**: nếu bộ ảnh giống hệt cảnh trước trong cùng Project **và** số chip đang hiển thị đúng bằng số ảnh ⇒ không làm gì.
- Ngược lại: đưa ô prompt về **trạng thái biết trước** rồi đính lại từng ảnh:
  0. Bấm **Clear prompt** nếu nút có mặt (nút chỉ có khi ô còn chữ hoặc chip). Sau đó số chip phải về **0** (chip sót từ lần chạy bị dừng cũng phải hết); không về 0 ⇒ lỗi `PROMPT_NOT_CLEARED`, chưa đính gì.
  1. Đưa **con trỏ về cuối** khung soạn thảo (xem 8.5) — bắt buộc, nếu không chip thứ 2 chen vào giữa chip 1 khi đính ≥ 4 ảnh và làm sai thứ tự.
  2. Mở ngăn Ingredients (`button[aria-label="Add ingredients to the prompt box"]`). Flow tự chọn sẵn thẻ đầu tiên (`asset-item-active`); **không tin** thẻ chọn sẵn này.
  3. Xóa ô `Search assets` nếu còn chữ.
  4. Tìm ảnh **theo tên tệp** trong kho Project (`button.asset-item:has-text(<tên>)`). Chưa có ⇒ bấm `Upload media`, chờ `filechooser` (15 s), ghi mốc số `maseQ` đã thấy, đặt tệp, rồi chờ **tải xong** (tối đa ~25 s, nhịp 400 ms), sau đó nghỉ ~1 s.
     - **Bẫy B2:** ngay sau khi đặt tệp, thẻ ảnh hiện **luôn** với tên tệp **và** chữ `Uploading`, khoảng 7 s trước khi `maseQ` trả về. Bấm thẻ lúc này thì Flow bỏ qua (0 chip). Thấy tên tệp **không** có nghĩa là đã tải xong; tự đặt tệp cũng không thêm chip.
     - **Tải xong** khi đủ cả ba: (i) có ít nhất một `maseQ` **bắt đầu sau mốc** đã trả về (bộ quan sát đánh số mỗi `maseQ` theo thứ tự bắt đầu; `maseQ` cũ đang chạy trước mốc không tính, `maseQ` lỗi không tính); (ii) không còn `maseQ` đang chờ; (iii) thẻ tìm theo tên tệp hiện và **không** còn chữ `Uploading`, đọc tên và chữ trong **một** lần đọc chữ của thẻ (một hàm chạy trong trang). Quá hạn ⇒ `UPLOAD_TIMEOUT`; mạng xong mà không thấy thẻ ⇒ `ASSET_NOT_FOUND_AFTER_UPLOAD`.
     - Ảnh đã có sẵn trong kho cũng chờ thẻ hết `Uploading` (một lần tải bị dừng trước đó có thể còn chạy).
  5. **Bấm thẻ ảnh đó** (B1: với ảnh đã tải xong, cú bấm thêm chip và ngăn tự đóng). Chờ tới khi số chip đúng bằng thứ tự ảnh đang đính (ảnh thứ k ⇒ k chip, tức tăng đúng 1), tối đa ~5 s.
     - **Dự phòng (B2):** ngay sau khi tải, ngăn Ingredients vẫn mở, thẻ vừa tải là thẻ đang chọn (`asset-item-active`) và khung chi tiết hiện nút `Add to prompt` (`button.detail-add-to-prompt-btn`). Nếu số chip **không tăng** sau cú bấm thẻ **và** nút này hiện **và** thẻ đang chọn đúng là thẻ của tệp ⇒ bấm nút **một lần**, rồi lại đòi đúng k chip. Không bao giờ bấm hai lần; thẻ đang chọn là ảnh khác thì không bấm.
     - Vẫn sai (kể cả tăng 2 chip) ⇒ lỗi `CHIP_NOT_ADDED` nêu tên tệp, dừng trước Send, không đi tiếp im lặng.
  6. Đóng ngăn / overlay nếu còn mở. **Mọi lối ra** của bước chip (thành công hay lỗi) đều đóng ngăn Ingredients (Close/Back/Done ≤ 2, `Escape` ≤ 2): B2 cho thấy ngăn để mở thì Flow gửi `UpteDb` (danh sách kho ảnh) mỗi 1–2 s.
- Thứ tự chip = thứ tự bấm thẻ theo tên tệp, được bảo đảm bằng: bắt đầu từ 0 chip, đính tuần tự, mỗi tệp phải tăng đúng 1 chip. DOM của chip không mang tên tệp (`aria-label="Ingredient"` giống nhau).
- **Danh tính chip (B2, ghi nhận, chưa ép):** `img` của chip (`alt="Ingredient image"`) có `src` = `https://flow.google.com/asb/<token>=s512-rw`; cùng `<token>` (host `lh3.googleusercontent.com`) có trong bản ghi `as29s` của ảnh vừa tải (`node[5][10]`, `node[6][1][3]`, `node[6][5][0]`); mediaId và tên tệp đến từ `maseQ` (`payload[0][0]`, `payload[1][3][0]`). Token giữ nguyên ít nhất 23 phút. Driver trả về, cho mỗi chip, tên tệp và token (`AttachedChip { fileName, assetToken }`, token lấy phần sau `/asb/` tới `=` hoặc `?`); chưa so với `as29s` vì bộ quan sát chưa nối bảng token ↔ mediaId.
- **Chờ tải xong 100%** trước khi nhập prompt: không còn yêu cầu `maseQ` đang chờ **và** không còn spinner trong `.chip-container`, rồi nghỉ thêm ~1 s. Bài học: bấm Send khi upload chưa xong gây lỗi race.
- Lưu ý đặt tên tệp tham chiếu **duy nhất theo nội dung** (ví dụ gắn mã hash), vì cơ chế «có sẵn thì dùng lại» so theo **tên**: đổi nội dung giữ nguyên tên sẽ dùng nhầm ảnh cũ.

### 7.5 Nhập prompt
- Bỏ ký tự `@` đứng ngay trước chữ/số/gạch dưới (tránh bật popup tìm `@` cướp focus bàn phím).
- Nếu ô còn chữ cũ: nhấn `Ctrl+A`, `Backspace`.
- **Dán bằng sự kiện Clipboard** thay vì bơm chữ: trong trang, tạo `DataTransfer`, đặt `text/plain`, phát `ClipboardEvent('paste')` lên `div.ProseMirror[contenteditable="true"]`; nếu chưa có chữ thì `document.execCommand('insertText')`; phát thêm `InputEvent('input', { inputType: 'insertFromPaste' })`. Thêm một khoảng trắng đầu chuỗi.
- Nút Send có thể vẫn tắt (Angular chưa nhận thay đổi): gõ **một khoảng trắng thật** bằng bàn phím để kích hoạt.

### 7.6 Send và đón ảnh
1. Chờ nút Send hiển thị (15 s): `button.generate-icon-button:visible`, `button[aria-label="Start generation"]:visible` (và `[aria-label="Send"]`).
2. **Trước khi bấm**: xóa danh sách ảnh đã bắt được, xóa lỗi cũ, đặt `generationSubmitted = true`. **Rồi mới `click()`.** (Đặt cờ sau khi bấm sẽ làm mất gói trả về nhanh.)
3. Vòng chờ (tối đa **90 s**, nhịp ~800 ms):
   - Có lỗi nghiêm trọng từ NetworkObserver ⇒ ném lỗi ngay.
   - Đủ số ảnh yêu cầu ⇒ thoát.
   - Quét DOM `img.image` (nguồn chứa `flow-content.google/image/` hoặc `flow.google.com/asb/`, rộng ≥ 256) làm dự phòng.
4. Hết giờ mà chưa có ảnh nào ⇒ lỗi cảnh: «Chưa nhận được ảnh sau 90 giây. Kiểm tra cửa sổ Chrome.»

### 7.7 Lưu ảnh
Xem mục 9.3.

---

## 8. Chế độ chính — Agent Batch (nhiều cảnh trong 1 lần Send)

> Amend 2026-11-19: đây là **chế độ chính** của dự án. Đã chạy thật 20/20 ảnh với 4 lần Send (`docs/runbook/flow-trial.md`, mục "So sánh Agent JSON và Direct Canvas"). Quy tắc của dự án, khác bản gốc: bộ 6 ảnh chia 3 + 3; **không ghép FIFO** (cảnh không ghép được thì `error`); **không watchdog gửi lại**; không tự chuyển sang mục 7 khi lô hỏng; khởi động lại Chrome khi đổi SKU. Dữ liệu thật: kết quả về qua `as29s`/`bOKtO`, không qua `ogiZ0b`, không thấy `StreamChat`; lỗi có thể chỉ hiện trong khung chat ("Something went wrong").

### 8.1 Ý tưởng
Bật **Agent Mode** (`button.agent-mode-chip`), dán **một** kịch bản chứa tối đa 5 cảnh, bấm Send **một lần**. Flow tự vẽ lần lượt rồi trả ảnh qua `StreamChat` và các gói `as29s/vrrFtb/bOKtO`.

### 8.2 Định dạng kịch bản lô
```
Generate N separate <tỉ lệ> images (1 image per shot, 1x, <model>), STRICT 1:1 CLONE of ref product & 1:1 ref face, VERBATIM JSON [SHOT_ID]:
1. [SHOT_ID: <id>] Shot #1 (1x): {…json một dòng…}
2. [SHOT_ID: <id>] Shot #2 (1x): {…}
```
Thẻ `[SHOT_ID: <id>]` là **chìa khóa ghép ảnh về cảnh**. (Dòng tiêu đề trên là chuỗi đã chạy được ở bản gốc; điều chỉnh theo hành vi Flow thực tế.)

### 8.3 Giới hạn bắt buộc
| Giới hạn | Giá trị đã dùng | Lý do |
| :-- | :-- | :-- |
| Số cảnh / lô | ≤ 5 | khớp bộ 5 góc chụp chuẩn |
| Ký tự / cảnh | ≤ 850 (trước 2026-12-18: 480) | prompt phình (hàng chục nghìn ký tự) gây cảnh báo bất thường; phép thử 2026-12-18 chạy qua 1.870 ký tự/cảnh không cảnh báo, chọn 850 để lô 3 cảnh vẫn dưới 2.800 |
| Ký tự / lô | ≤ 2.800 | như trên |
| Ảnh tham chiếu / lô | ≤ 10; lùi về 6 khi phục hồi | quá nhiều chip làm gộp chip `+N` và quá tải |

### 8.4 Quy trình
1. ~~Bật Agent Mode; nếu mọi cảnh cần 1 ảnh thì đặt số lượng `x1` **trước** khi đính ảnh.~~ *(Amend 2026-12-04, `FLW-3` phương án C)* **Không mở Settings** ở chế độ Agent: Flow giữ Settings của khung soạn thảo và «Agent settings» (Image defaults, Memory) theo từng Project, hai bộ không đồng bộ, Project mới về 16:9 x2. Tỉ lệ khung, số ảnh (1 mỗi cảnh) và model chỉ chốt bằng câu đầu của lô prompt (mục 8.2); ảnh tải về được kiểm tỉ lệ (`FLW-9`). Vẫn tắt Agent Mode để đính chip rồi bật lại (bấm Settings khi Agent Mode đang bật sẽ mở ngăn «Agent settings» che ô soạn thảo, bẫy B10).
2. Đóng drawer / overlay **nhưng giữ khung chat Agent**.
3. Đính chip: chỉ đính phần còn thiếu so với lượt trước trong cùng Project (không tải lại); đổi người mẫu / đổi màu thì đính lại **đủ bộ**. Chờ upload xong.
4. Ghi đường cơ sở: số thông báo «We noticed some unusual activity» và số câu hoàn tất «I have generated … image» đang có trên trang.
5. Dán kịch bản lô (Clipboard), chờ nút Send bật, đặt `generationSubmitted`, bấm Send **một lần**.
6. Vòng chờ (tối đa **150 s**, nhịp 1 s): kiểm lỗi RPC; kiểm thông báo bất thường **mới** so với đường cơ sở (có ⇒ dừng ngay); nếu Flow hỏi xác nhận («Confirm/Proceed/Generate all») thì bấm; bấm **See all** (`button.expand-button`) để mở các ảnh bị thu gọn; quét DOM ảnh mới (bỏ `.chip-image`, bỏ ảnh đang `loading`).
7. **Watchdog 10 s**: sau 10 s chưa có StreamChat / câu hoàn tất / ảnh nào ⇒ dán lại (nếu ô trống) hoặc gõ khoảng trắng, bấm Send lại **đúng 1 lần**.
8. **Thoát sớm** khi StreamChat xong hoặc có câu hoàn tất mới; chờ thêm tối đa 10 s cho ảnh còn `loading`.
9. **Ghép ảnh về cảnh**: khử trùng theo `asb:<token>` / `mediaId` / URL; nâng URL `asb/<token>` lên `=s0`; ghép theo điểm giống giữa `prompt` ảnh và `[SHOT_ID]` / nội dung kịch bản (ngưỡng ≥ 0,35); phần dư ghép FIFO vào cảnh còn thiếu.
9a. *(Amend 2026-12-04, `FLW-9`)* Ảnh tải về phải đúng tỉ lệ của job (`defaults.aspectRatio`, lấy từ `settings.image_aspect_ratio`), sai số `ASPECT_TOLERANCE` = 2% (`host_bridge/src/flow/images/aspect.ts`); ảnh sai tỉ lệ bị loại (`wrong_aspect`, giữ quyền chiếm để không cảnh nào nhận) và lời báo của cảnh ghi "ra 16:9, cần 1:1". Tỉ lệ không đúng dạng rộng:cao ⇒ `ASPECT_RATIO_INVALID` trước khi gửi Flow. Chế độ Direct kiểm giống hệt.
10. Cảnh không nhận được ảnh ⇒ trả về `pending` và tăng bộ đếm; **≥ 2 lần** ⇒ chuyển sang chế độ 7 cho cảnh đó (chặn vòng lặp vô hạn).

### 8.5 Con trỏ về cuối khung soạn thảo
Chạy trong trang, trước mỗi lần đính chip và trước khi dán:
```js
const ed = document.querySelector('div.ProseMirror[contenteditable="true"]');
ed.focus();
const sel = window.getSelection();
const r = document.createRange();
r.selectNodeContents(ed);
r.collapse(false);          // cuối
sel.removeAllRanges(); sel.addRange(r);
```

---

## 9. Thu ảnh, chống trùng, chất lượng

### 9.1 Sổ độc quyền ảnh
Giữ trong bộ nhớ: tập `claimedMediaIds`, `claimedImageKeys`. Trước khi nhận một ảnh, kiểm nó **không** thuộc:
- tập đã nhận (kể cả bởi cảnh / job khác chạy cùng Project),
- `preExistingMediaIds` (lịch sử Project + ảnh vừa tải lên làm tham chiếu),
- `beforeImageKeys` (mọi `<img>` đã hiện trên trang **trước** khi Send).

Nhận ảnh = thêm vào sổ **nguyên tử** (kiểm + thêm trong một bước). Khóa ảnh chuẩn hóa: UUID trích từ `/image/<uuid>`; hoặc `asb:<token>` (đã bỏ `=s…` / `=w…` và query).

### 9.2 Thời điểm
Chỉ nhận ảnh **sau** `generationSubmitted = true`. Trước đó mọi ảnh thấy được chỉ để lập tập loại trừ.

### 9.3 Tải và kiểm
- Chuẩn hóa URL ảnh Google (`googleusercontent.com`, `ggpht.com`, `flow.google.com/asb/`): thay hậu tố `=w…`/`=s…` thành **`=s0`**; URL `asb/<token>` chưa có hậu tố thì **nối `=s0`** (trước query). Nếu không, chỉ nhận thumbnail.
- **Ngoại lệ, đã kiểm trên Flow thật (2026-11-19):** URL `flow-content.google/image/<uuid>?…` trong khung `ogiZ0b` đã **ký sẵn và đã là ảnh gốc** (768×1376). **Không sửa đường dẫn**: nối `=s0` làm hỏng chữ ký, Flow trả 403. Tải đúng URL như khung giao.
- Tải bằng bộ yêu cầu của chính context trình duyệt (mang cookie): `context.request.get(url)`.
- Loại ảnh `< 10.000` byte hoặc cạnh dài `< 1.024` px (bản «1K» gốc). Bản ghi ảnh từ gói mạng có cạnh dài `≤ 512` px bị bỏ.
- Đặt tên theo mục 3.2; ghi `seed`, `flowMediaId`.

---

## 10. Chống bị đánh dấu «hoạt động bất thường» và phục hồi

### 10.1 Giảm dấu vết (luôn bật)
- Chrome sạch 4 cờ (mục 4), **một tab bền vững**, mặc định **1 luồng**.
- **Jitter ±25 %** cho mọi thời gian chờ giữa thao tác: `rand(base × 0.75, base × 1.25)`, sàn 50 ms.
- Giãn cách giữa 2 lượt Send (mặc định 6 s, có thể cấu hình).
- Dán bằng Clipboard, chờ upload xong rồi mới Send, kịch bản gọn (mục 8.3).

### 10.2 Cầu dao
Khi lỗi thuộc nhóm bất thường / hạn mức / xác thực ⇒ **tạm dừng toàn bộ job đang chạy**: đưa cảnh đang chạy về `pending`, phát `job_paused` kèm lý do. **Không tự chạy lại**; chờ người vận hành bấm «Chạy tiếp».
Khuyến nghị: khớp theo **mã lỗi / loại đã phân loại ở mục 5.5**, không khớp chuỗi con thông điệp (chuỗi như `429` có thể xuất hiện tình cờ trong thông điệp khác và làm dừng oan).

### 10.3 Sổ đen Project (taint)
Một Project từng dính cờ bất thường coi như **hỏng vĩnh viễn** (bấm «Try again» vẫn lỗi). Khi gặp:
1. Ghi URL vào sổ đen; xóa trí nhớ chip của Project đó.
2. Về `https://flow.google.com/`, bấm **New project** ⇒ có Project sạch; cập nhật URL cho `projectKey`.
3. Mọi chỗ chọn Project (mục 7.1, chọn tab ở mục 4, **cả chế độ video nếu có**) phải loại URL trong sổ đen.

### 10.4 Phục hồi 2 tầng
Khi lô / cảnh gặp bất thường hoặc hết giờ chờ:
- Tầng 1: mở Project sạch, chạy lại với ít chip hơn (6).
- Tầng 2: hạ về **Direct Canvas** từng cảnh.
- Hết đường mà vẫn lỗi ⇒ đánh lỗi cảnh, kích hoạt cầu dao nếu đúng nhóm.
**Lưu ý thiết kế**: phục hồi **không được đổi chế độ** mà người gọi đã chọn (xem bẫy B1), và **không được làm mất trạng thái những cảnh đã xong** (xem bẫy B2).

### 10.5 Gỡ kẹt giao diện
Hàm «giải phóng mặt bằng»: bấm các nút `Close` / `Back` / `Done` của drawer đang mở (tối đa 2 lần), rồi `Escape` đóng popup (tối đa 2 lần). Có biến thể **giữ khung chat Agent** (chỉ đóng `Back`, `Done`, `Close` nằm trong overlay).

---

## 11. Hàng đợi và lập lịch

- Mặc định **1 luồng tuần tự**. Tăng luồng chỉ khi đã kiểm chứng: mọi luồng **dùng chung 1 tab** nên phải có khóa giao diện (mục 4) và sổ độc quyền ảnh (mục 9.1).
- Chọn cảnh kế tiếp theo `orderIndex`; gom lô (nếu có chế độ 8) chỉ gồm cảnh **cùng `colorGroup`** và cùng bộ ảnh tham chiếu.
- Giãn cách giữa 2 lượt Send theo mục 10.1.
- Tạm dừng / chạy tiếp / hủy theo job. Ứng dụng bị tắt giữa chừng ⇒ cảnh đang chạy thành `interrupted`; **không tự chạy lại**.
- Lưu trạng thái hàng đợi bền (tệp hoặc DB) để mở lại không mất.

---

## 12. Mở rộng tùy chọn

### 12.1 Video (Veo)
Cùng phiên Chrome. Settings → **Video** → **Frames** → tỉ lệ → `x1` → model; đính ảnh nguồn làm khung đầu; nhập motion prompt; Send. Chờ gói `jwpduf`/`as29s`: bản ghi video có `status 6` (đã gửi) → `2` (đang render) → `3` (xong). Khi `status === 3`: `videoUrl` ở `rec[7][0][8]`, `posterUrl` ở `rec[5][10]`, `sizeBytes` ở `rec[5][13]`, với `rec[0]=workflowId`, `rec[1]=projectId`, `rec[2]=mediaId`, `rec[5][8]=[status]`. Chờ tối đa ~180 s. **Áp dụng cùng mọi chốt chặn của ảnh** (một tab, sổ đen, cầu dao, dán Clipboard).

### 12.2 Nâng 2K
> **Thay thế bởi `NOUP` (2026-12-11):** Nano Banana 3 sinh ảnh 2048×2048 sẵn, bước nâng 2K sau duyệt và `POST /flow/upscale` đã gỡ (`docs/specs/2026-12-11-drop-2k-upscale.md`). Phần dưới giữ để tham khảo.
> Amend 2026-11-19 (`FLW-8`): ảnh đã duyệt được nâng 2K bằng **tính năng có sẵn trên giao diện Flow** (nút bấm). Vị trí nút phải dò trên Flow thật trước khi làm (P1 Task 17). Ghi chú bản gốc bên dưới giữ để tham khảo.

Cách an toàn nhất đã dùng: **phóng lớn cục bộ** (không gọi dịch vụ ngoài). Đường gọi `…/v1/flow/upsampleImage` bằng `fetch` trong trang cần token phiên chỉ học được từ yêu cầu tới `aisandbox-pa.googleapis.com`, và là `fetch` không có reCAPTCHA — không khuyến nghị nếu không kiểm chứng.

---

## 13. Yêu cầu chức năng và tiêu chí nghiệm thu

| ID | Yêu cầu | Nghiệm thu |
| :-- | :-- | :-- |
| FR-01 | Mở Chrome sạch 4 cờ, nối CDP, giữ đăng nhập qua các lần chạy | Tắt/mở lại ứng dụng không phải đăng nhập lại; dòng lệnh Chrome chỉ có 4 cờ |
| FR-02 | Một tab bền vững cho mọi cảnh | Chạy 10 cảnh, số tab Flow mở ra luôn = 1 |
| FR-03 | Chạy kịch bản Direct Canvas: cài đặt, chip, prompt, Send, thu ảnh | 5 cảnh mẫu ra đủ ảnh `≥ 1.024 px`, đúng cảnh, lưu đúng thư mục |
| FR-04 | Tái dùng ảnh tham chiếu, không tải lại | Cảnh 2 cùng bộ ảnh: 0 yêu cầu `maseQ` mới |
| FR-05 | Chỉ nhận ảnh sau Send; không nhặt ảnh lịch sử | Project đã có sẵn 20 ảnh, chạy 1 cảnh ⇒ ra đúng số ảnh yêu cầu, không ảnh cũ |
| FR-06 | Chống trùng ảnh khi 2 job cùng Project | Không có hai cảnh nhận cùng `mediaId` |
| FR-07 | Giải mã `batchexecute` bằng hàm thuần, có test dữ liệu mẫu | Bộ test mục 15 xanh, không cần trình duyệt |
| FR-08 | Phân loại 3 loại lỗi + thông điệp đọc được | Mỗi loại có test; lỗi trước Send bị bỏ qua |
| FR-09 | Cầu dao dừng job khi bất thường / hạn mức; không tự chạy lại | Mô phỏng lỗi ⇒ `job_paused`; mở lại ứng dụng không tự chạy |
| FR-10 | Sổ đen Project + tạo Project sạch | Sau lỗi bất thường, cảnh kế tiếp chạy ở Project mới; URL cũ không bao giờ được chọn lại |
| FR-11 | Ghi `manifest.json` nguyên tử sau mỗi cảnh | Kill tiến trình giữa chừng, tệp không hỏng |
| FR-12 | Thông điệp lỗi nêu nguyên nhân + việc cần làm | Không có lỗi trần kiểu `Timeout` |
| FR-13 *(tùy chọn)* | Agent Batch (mục 8) | 5 cảnh, 1 lần Send, ghép đúng ảnh về cảnh bằng `[SHOT_ID]` |

---

## 14. Bẫy đã gặp — đừng lặp lại

| # | Bẫy | Cách tránh |
| :-- | :-- | :-- |
| B1 | Khi chế độ chính gặp lỗi bất thường, đường phục hồi lại **nhảy sang chế độ khác** (Agent) làm mất ý định của người gọi | Phục hồi giữ nguyên chế độ đã chọn; chỉ hạ cấp theo thứ tự được đặc tả |
| B2 | Một cảnh giữa lô lỗi ⇒ nhánh xử lý đặt **cả lô** về `error`, kể cả cảnh đã xong và đã lưu ảnh | Cập nhật trạng thái **từng cảnh**; chỉ chuyển `error` cho cảnh chưa hoàn tất |
| B3 | Tính năng phụ (video) viết sau lệch chuẩn: mở tab mới, không lọc Project bị gắn cờ, không qua cầu dao, bơm chữ trực tiếp | Mọi tính năng dùng **chung một `FlowPageDriver` và `ErrorGuard`** |
| B4 | Giao diện cho chọn 1–8 luồng nhưng engine thiết kế cho 1 tab | Giới hạn luồng theo đúng năng lực đã kiểm chứng; ghi rõ ở UI |
| B5 | Cổng CDP cố định trùng cổng debug của Node | Chọn cổng trống / cho cấu hình |
| B6 | «Bộ nhớ đệm mediaId» thực chất chỉ là bộ đếm; việc tái dùng dựa vào **so tên tệp** | Hoặc làm cache thật, hoặc đặt tên tệp tham chiếu duy nhất theo nội dung (7.4) |
| B7 | Chuỗi khớp quá rộng (`429`, `quota`) làm cầu dao dừng oan | Khớp theo loại lỗi đã phân loại |
| B8 | Selector và thao tác lặp ở 3 hàm lớn (ảnh trực tiếp, ảnh lô, video) trong một tệp hàng nghìn dòng | Một `FlowPageDriver`, selector tập trung (phụ lục A), mỗi thao tác một hàm |
| B9 | Đặt cờ `generationSubmitted` sau khi click ⇒ lỡ gói trả về nhanh | Đặt **trước** `click()` |
| B10 | Bấm Settings khi Agent Mode bật ⇒ drawer che ô soạn thảo | Bỏ qua bước Settings khi Agent Mode bật |
| B11 | Nhận ảnh từ `as29s` mặc định ⇒ nhặt thumbnail lịch sử | Mặc định chỉ đọc `ogiZ0b` |
| B12 | Prompt phình rất lớn | Khống chế ký tự mục 8.3 |

---

## 15. Kiểm thử

### 15.1 Test thuần (không cần trình duyệt) — làm trước
Lưu 1 tệp mẫu thật cho mỗi loại gói (đã che thông tin cá nhân), test:
1. Bóc phong bì: nhiều dòng, có tiền tố `)]}'`, có số độ dài xen kẽ.
2. `maseQ` ⇒ `mediaId`.
3. `ogiZ0b` ⇒ danh sách ảnh (có `imageUrl` ở `details[13]`, `seed`, `prompt`, kích thước); **không** đọc `as29s` mặc định; ba cờ đọc.
4. Khung lỗi ⇒ đúng 3 loại; lỗi trước Send bị bỏ qua.
5. Chuẩn hóa URL `=s0` (các dạng `=w…`, `=s…`, `asb/<token>` trần, có query).
6. Khóa ảnh `extractImageKey` (UUID, `asb:`).
7. Sổ độc quyền: 2 lần nhận cùng ảnh ⇒ lần 2 `false`.
8. Jitter nằm trong `[0.75, 1.25] × base`.
9. Ghép ảnh về cảnh bằng `[SHOT_ID]`, bằng nội dung, FIFO.
10. Phân lô: không vượt 5 cảnh / 2.800 ký tự; cảnh khác nhóm màu không gom.

### 15.2 Test tích hợp với trình duyệt giả
Dùng đối tượng `page` giả (mock) để kiểm trình tự thao tác và xử lý lỗi (không gọi Flow).

### 15.3 Kiểm chứng tay với Flow thật (bắt buộc trước khi giao dùng)
Ít nhất: 5 cảnh Direct Canvas; chạy lần 2 cùng bộ ảnh (xác nhận không tải lại); đóng ứng dụng giữa chừng; Project có sẵn nhiều ảnh; 1 cảnh cố ý chạm bộ lọc an toàn; (nếu làm 8) 1 lô 5 cảnh.

---

## 16. Câu hỏi mở cho dự án nhận

1. Chạy trên hệ điều hành nào? Nếu không phải Windows, cần thay các phần **[Windows]** (tìm Chrome, dọn tiến trình).
2. Cần Agent Batch (mục 8) hay chỉ Direct Canvas? Khuyến nghị bắt đầu với Direct Canvas.
3. Một hay nhiều tài khoản Google? (Khuyến nghị: một, một máy.)
4. Kịch bản đến từ đâu (tệp, API, giao diện)? Mục 3.1 chỉ định hợp đồng; việc tạo kịch bản nằm ngoài module.
5. Cần video / 2K không (mục 12)?
6. Nơi lưu trạng thái hàng đợi (tệp hay cơ sở dữ liệu)?

---

## Phụ lục A — Sổ selector (đặt trong một tệp duy nhất)

| Mục đích | Selector / dấu hiệu |
| :-- | :-- |
| Ô soạn thảo | `div.ProseMirror[aria-label="What do you want to create?"]`, `div.ProseMirror[contenteditable="true"]` |
| Nút gửi | `button.generate-icon-button`, `button[aria-label="Start generation"]`, `button[aria-label="Send"]` |
| Agent Mode | `button.agent-mode-chip` (`.agent-mode-chip-checked`, `aria-pressed="true"`); đóng khung chat: `button.header-action[aria-label="Close"]` |
| Mở Settings | `button[aria-label="Settings trigger"]`, `button.settings-trigger-button` |
| Trong Settings | `.cdk-overlay-container button.mat-button-toggle-button:has-text("Image"/"Video"/"Frames"/"<tỉ lệ>"/"x<n>")`, `button[aria-label="Select model family"]`, `[role="menuitem"]:has-text("<tên model>")` |
| Ngăn Ingredients | `button[aria-label="Add ingredients to the prompt box"]`, `button.empty-chip:has-text("Start")` |
| Kho ảnh Project | `button.asset-item` (bấm thẻ đã tải xong = thêm chip; thẻ đang chọn có lớp `asset-item-active`; chữ của thẻ chứa tên tệp và, khi đang tải, chữ `Uploading`), `button.sidebar-upload-btn`, `button:has-text("Upload media")`, `input[placeholder="Search assets"]` |
| Khung chi tiết (dự phòng, B2) | `button.detail-add-to-prompt-btn` («Add to prompt»): thêm thẻ đang chọn; chỉ dùng khi cú bấm thẻ không thêm chip, ngay sau khi tải |
| Chip trên ô soạn thảo | `flow-ingredient-bar button.chip-container` (ngoài ProseMirror), `img` trong chip (`alt="Ingredient image"`, `src` `…/asb/<token>=s512-rw`), `.chip-container mat-progress-spinner` |
| Xóa prompt | `button.clear-button[aria-label="Clear prompt"]` |
| Project | `button.new-project-button`, `button:has-text("New project")` |
| Cookie | `#glue-cookie-notification-bar-1 button` |
| Overlay / drawer | `.cdk-overlay-pane`, `button[aria-label="Close"]`, `button[aria-label="Back"]`, `button.done-button:has-text("Done")` |
| Kết quả | `img.image`, `img.image-thumbnail`, lớp `loading`, `button.expand-button` («See all») |
| Thông báo bất thường (DOM) | chuỗi «We noticed some unusual activity» trong `document.body.innerText` |
| Câu hoàn tất Agent | khớp `I(?:'ve\|\s+have)\s+generated\s+(?:\d+\|the\s+requested)\s+[^\n]*image` |

## Phụ lục B — Thời gian chờ và giới hạn

| Giá trị | Số |
| :-- | :-- |
| `goto` Project | 45 s |
| Ô soạn thảo hiển thị | 30 s |
| Nút Send hiển thị | 15 s |
| `filechooser` | 15 s |
| Chờ upload chip | ~20–25 s (code: 25 s) cho mỗi tệp, nhịp 400 ms, rồi nghỉ ~1 s; B2 đo một tệp ~7–8 s |
| Chờ ảnh Direct Canvas | 90 s, nhịp ~800 ms |
| Chờ ảnh Agent Batch | 150 s, nhịp 1 s; watchdog 10 s; chờ ảnh `loading` thêm 10 s |
| Chờ video | ~180 s, nhịp 2 s |
| Nối CDP sau `spawn` | 15 lần × 600 ms |
| Giãn cách giữa 2 lượt Send | 6.000 ms (cấu hình) |
| Jitter | ±25 % |
| Ảnh hợp lệ | ≥ 10.000 byte; cạnh dài ≥ 1.024 px; bản ghi gói mạng cạnh dài ≤ 512 px bị bỏ |
| Ảnh tham chiếu | ≤ 10 (lùi 6 khi phục hồi) |
| Prompt | ≤ 850 ký tự/cảnh (amend 2026-12-18); ≤ 2.800 ký tự/lô; ≤ 5 cảnh/lô (lô 3 cảnh mặc định mới chắc vừa 2.800 khi mọi dòng dài tối đa) |
| `Escape` đóng overlay | tối đa 2 lần |
| Số luồng mặc định | 1 |
