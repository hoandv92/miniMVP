# Ý tưởng: công cụ nằm phía flow.google nhận task từ miniMVP

- **Ngày:** 2026-12-18
- **Trạng thái:** `IDEA`. Chưa phải spec. Nếu làm thì đi qua `/bap-spec` → `/bap-plan` → `/bap-code`, và sửa `docs/specs/flow-automation-spec.md` cùng `docs/contracts/` trong cùng commit.
- **Người đề xuất:** Bắp Đại Ca. Phân tích: MeoHuHong.
- **Nhãn:** **Đã chốt** = Bắp Đại Ca quyết · **Đề xuất** = MeoHuHong, chưa duyệt · **Chờ quyết**.

## 1. Ý tưởng (**Đề xuất** của Bắp Đại Ca, chưa chốt hướng làm)

Hiện miniMVP (module `host_bridge/src/flow/`) tự điều khiển trang Flow: bấm nút, dán prompt, đọc kết quả qua Playwright, mọi selector ở `driver/selectors.ts`. Ý tưởng đảo lại: dựng một **công cụ chạy phía flow.google** (ví dụ tiện ích Chrome hoặc script gắn vào trang) tự biết làm việc với Flow. miniMVP chỉ **giao task** (lô prompt, ảnh tham chiếu, model, tỉ lệ) và **nhận kết quả** (ảnh, trạng thái, lỗi, hết hạn mức) qua một hợp đồng ổn định.

## 2. Có giải quyết được vấn đề "Flow đổi giao diện" không?

**Chỉ một phần, và MeoHuHong không nên hứa hơn thế.**

| Điểm | Nhận định |
| --- | --- |
| Flow đổi DOM | Công cụ phía Flow vẫn đọc DOM của Flow, vẫn hỏng khi Flow đổi. **Việc đổi selector không biến mất, chỉ dời chỗ.** |
| Đã cô lập chưa | Rồi: `driver/selectors.ts` đã là "nơi duy nhất biết DOM của Flow" (ghi ngay đầu file). Phần lớn lợi ích "sửa một chỗ" đã có. |
| Lợi thật 1 | **Tách vòng đời:** vá công cụ Flow không cần động tới `host_bridge`, n8n, workflow, test logic; hợp đồng task/kết quả giữ nguyên thì miniMVP không phải phát hành lại. |
| Lợi thật 2 | **Gần trang hơn:** chạy trong trang thì đọc sự kiện DOM, trạng thái sinh ảnh, thông báo hết hạn mức trực tiếp, bớt phụ thuộc cơ chế poll từ ngoài (`driver/agent-watch.ts`, `page-scripts.ts`). Cần đo, chưa thử. |
| Lợi thật 3 | Có chỗ đặt **kiểm tra sức khoẻ** ("selector nào còn khớp") báo về miniMVP trước khi nhận task, thay vì hỏng giữa lô. |
| Cái giá | Thêm một thành phần phải cài, cập nhật và giám sát trên máy Bắp Đại Ca; thêm giao thức hai đầu; tiện ích Chrome có vòng đời riêng (quyền, tải lại, cập nhật). |
| Lỗi mới | Hai phiên bản lệch nhau (miniMVP mới, công cụ cũ); cần số phiên bản trong hợp đồng và từ chối khi lệch. |
| Rủi ro luật | Phải giữ các luật hiện có ở `.claude/rules/camflow-mini.md`: mọi lệnh tạo ảnh đi qua nút bấm giao diện, không gọi API nội bộ Google bằng HTTP tự dựng; một tab, một luồng; cầu dao mở thì không tự chạy lại; không nhập mật khẩu Google. Công cụ phía Flow không được vòng qua các luật này. |
| Điều khoản | Chưa kiểm điều khoản sử dụng của Google với tiện ích/tự động hoá trên Flow. Chưa biết. |

Kết luận: giải quyết được **chi phí phối hợp khi cập nhật**, không giải quyết được **việc Flow đổi giao diện**. Nếu cái đau chính là "mỗi lần Flow đổi phải sửa trong repo miniMVP rồi `check --full`", thì công cụ riêng giúp. Nếu cái đau là "Flow đổi nhiều và nhanh", nó không giúp, chỉ có tự phát hiện sớm và selector dự phòng giúp.

## 3. Phương án so sánh (**Đề xuất**)

1. **Giữ nguyên, siết thêm:** thêm lệnh kiểm selector theo lịch (báo Telegram khi một selector mất), thêm selector dự phòng. Rẻ nhất, không đổi kiến trúc.
2. **Tách thành gói con trong repo:** chuyển `host_bridge/src/flow/driver/` thành gói riêng có phiên bản, hợp đồng task/kết quả rõ; vẫn chạy trong `host_bridge`. Có lợi ích tách mà chưa thêm tiến trình.
3. **Công cụ phía Flow (ý tưởng này):** tiện ích hoặc tiến trình riêng, miniMVP giao task qua hợp đồng. Tách hoàn toàn, tốn công nhất.

## 4. Chờ quyết

1. Cái đau cụ thể là gì: tần suất Flow đổi giao diện trong thực tế, và thời gian mỗi lần vá? (MeoHuHong chưa có số liệu; nên ghi lại vài lần tới.)
2. Dạng công cụ: tiện ích Chrome, userscript, hay tiến trình Playwright riêng có API?
3. Có làm phương án 1 hoặc 2 trước để lấy số liệu rồi mới quyết phương án 3 không?
4. Kiểm điều khoản Google trước khi chọn dạng tiện ích.

## 5. Liên quan

- `docs/specs/flow-automation-spec.md`, `host_bridge/src/flow/driver/selectors.ts`, `docs/runbook/flow-trial.md`.
- [Lớp agent/MCP](2026-12-02-agent-mcp-layer.md): cùng hướng "tách bằng hợp đồng", để sau MVP.
