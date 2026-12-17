# Ý tưởng: huỷ ở đâu thì chỉ huỷ ở đó trong quy trình `/intake`

- **Ngày:** 2026-12-17
- **Trạng thái:** `IDEA`. Chưa phải spec. Cần đánh giá trước khi sửa; đi qua `/bap-amend` (đổi hợp đồng TSK-2 đã duyệt) → `/bap-plan` → `/bap-code`.
- **Người đề xuất:** Bắp Đại Ca. Ghi lại: MeoHuHong.
- **Nhãn:** **Đã chốt** = Bắp Đại Ca quyết · **Đề xuất** = MeoHuHong · **Chờ quyết** · **Để sau**.

## 1. Chuyện xảy ra (2026-12-17)

Bắp Đại Ca bấm Huỷ rồi Huỷ hẳn trên tin duyệt ảnh bộ 01 của `H0397U` và `H0398U`, ý là chỉ bỏ bộ ảnh để làm lại. Kết quả: `skus.status` của cả hai thành `cancelled` (nguyên cả SKU), không chỉ task `images` lượt 01. Muốn thử lại phải chép nguồn sang tên SKU mới (`H0397V`, `H0398V`).

## 2. Vì sao hệ thống làm vậy (hành vi hiện tại, không phải lỗi mã)

- Hợp đồng `docs/contracts/data_tables.md` (TSK-2, amend 2026-12-02): Huỷ hẳn ở `images_review` hoặc `content_review` của **luồng mặc định** ghi task thành `cancelled` **và** `skus.status = cancelled` khi SKU còn ở đúng bước đó. Luồng chính dừng hẳn: không viết bài, không tìm video, không đăng; `/retry` không chạy lại (không phải `blocked`).
- Ngầm hiểu của thiết kế cũ: huỷ ở bước duyệt = bỏ luôn cả luồng `/intake` của SKU, cứu lại bằng `/images`, `/write`, `/post` (lượt `NN ≥ 02`, không đổi `skus.status`).

## 3. Ý tưởng của Bắp Đại Ca (**Đã chốt** là hướng, chi tiết **Chờ quyết**)

1. **`/intake` là một quy trình hoàn chỉnh cho một sản phẩm mới**, để khỏi gọi rời từng việc: phân tích → thêm sản phẩm → ảnh → viết bài → đăng bài → quảng cáo.
2. **Dừng hoặc huỷ ở đâu thì huỷ đúng ở đó.** Các bước đã làm xong thì **giữ nguyên và đã lưu**, không bị coi là huỷ theo.
3. **Huỷ task ảnh không được làm SKU thành `cancelled`.** SKU đã sang thư mục `sku` thì ở trạng thái thử nghiệm, thắng hoặc thua (`testing` / `win` / `fail`, spec KQT); việc ảnh làm lại bằng `/images` (task mới) hoặc `/retry`.
4. Hệ quả: `cancelled` của SKU chỉ nên dành cho khi Bắp Đại Ca **bỏ hẳn sản phẩm**, không phải khi bỏ một bước.

## 4. Chỗ cần đánh giá khi xem lại quy trình `/intake`

| Câu hỏi | Gợi ý của MeoHuHong (**Đề xuất**, chưa duyệt) |
| --- | --- |
| Huỷ hẳn ở `images_review` làm gì với luồng chính (viết bài, video, đăng)? | Chỉ task `images` lượt 01 thành `cancelled`; luồng chính tạm dừng ở bước đó, SKU giữ `status` hiện tại hoặc một trạng thái "chờ" rõ ràng, không `cancelled`. Cần chọn trạng thái. |
| Làm tiếp sau khi huỷ ảnh thế nào? | `/images` (task mới) hoặc `/retry`. `/retry` hiện chỉ chạy với `blocked`; phải quyết có nới cho task ảnh đã huỷ không. |
| Bắp Đại Ca muốn bỏ hẳn sản phẩm thì sao? | Một nút/lệnh riêng "Bỏ SKU" (`cancelled`), có xác nhận, tách khỏi Huỷ của từng bước. |
| Task đã `done` (phân tích, ảnh đã duyệt…) khi dừng giữa chừng | Giữ nguyên `done`, dữ liệu còn trong thư mục `sku`; không rollback. |
| Mối liên hệ với KQT (`testing` / `win` / `fail`) | Rà lại bảng trạng thái SKU: `cancelled` hiện vừa là "bỏ bước" vừa là "bỏ SKU", cần tách. |
| Khâu nào của `/intake` hiện cùng cơ chế huỷ hẳn? | `content_review` (chọn bài 01) có cùng luật; xét chung một lần. |

## 5. Phạm vi ảnh hưởng (để ước lượng, chưa đo)

- `docs/contracts/data_tables.md` (enum `status`, luật TSK-2), `host_bridge/src/logic/` (`/logic/approval-cancel`, `task-cancel`), workflow `telegram_poller`, `error_handler`, `approval_watchdog`.
- Test hiện có cho TSK-2 và KQT (`logic-task-cancel.test.ts`) sẽ phải đổi theo.

## 5b. Bổ sung cùng ngày: sau khi huỷ không có đường quay lại luồng nhiều task

Bắp Đại Ca báo từ ảnh Telegram (H0397U): tin huỷ chỉ gợi `/images`, `/write`, `/post`, mà đó là các task rời. Đã kiểm mã (`host_bridge/src/logic/commands.ts`):
- `/retry` với SKU `cancelled` trả `retry_cancelled` (dòng 110-112), không chạy.
- `/intake` với SKU đã có trả `intake_exists` (dòng 372), không chạy lại.
- Vậy **không có lệnh nào** dựng lại cả chuỗi ảnh → bài → video → đăng cho SKU đã huỷ. Cách duy nhất là sửa tay dòng `skus` về `blocked` với `status_before_block` đúng bước (đã dùng cho H0351T), rồi `/retry`. Đó là mẹo vận hành, không phải tính năng.
- Hệ quả cho thiết kế: ngoài việc không đặt `cancelled` cho cả SKU, cần **một lệnh làm tiếp luồng chính từ một bước** (ví dụ `/resume SKU` hoặc cho `/retry` chạy với task đã huỷ), để dựng lại chuỗi nhiều task như `/intake`.

## 6. Bước kế tiếp (chưa làm)

Bắp Đại Ca đánh giá mục 3 và 4, chốt từng câu hỏi; sau đó `/bap-amend` TSK-2 (và KQT nếu đụng trạng thái SKU). Không sửa mã trước khi có amend.
