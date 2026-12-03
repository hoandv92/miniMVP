# Bàn giao cho Claude Code: cam-flow mini-MVP

Đọc file này trước tiên, rồi làm theo thứ tự. Trao đổi với Bắp Đại Ca bằng tiếng Việt.

## 1. Đọc theo thứ tự
1. `.claude/rules/camflow-mini.md`: luật riêng của dự án.
2. `docs/specs/2026-11-18-mini-mvp.md`: tiêu chí có mã.
3. `docs/specs/mini-mvp-detail.md`: nghiệp vụ đầy đủ (mục 1–14).
4. `docs/decisions/0001` … `0006`: các quyết định đã chốt. Không đề xuất lại phương án đã loại, trừ khi gặp bằng chứng mới; khi đó dừng và hỏi.
5. `docs/plans/2026-11-18-mini-mvp-roadmap.md`: các giai đoạn và cổng qua.
6. `docs/contracts/*.md`: đọc khi tới giai đoạn cần.
7. `docs/specs/flow-automation-spec.md`: đọc trọn trước P1.

## 2. Khởi động dự án (một lần)
- Bộ kit đã cài (không kèm module database, xem quyết định 0006).
- `/bap-boot`: dự án mới. Khi kit hỏi stack, chọn theo quyết định 0001–0002: host_bridge Node + TypeScript (vitest), n8n 3.x Docker, **không PostgreSQL**. Đừng dựng thêm khung ứng dụng nào khác. Ghi `ARCHITECTURE.md` theo roadmap mục "Cấu trúc repo". Cổng kiểm cấu hình ở P0 Task 3.
- Spec đã `APPROVED`: **không chạy `/bap-spec`** cho mini-MVP.

## 3. Mỗi giai đoạn
1. `/bap-plan`: plan đã có ở `docs/plans/2026-11-18-pN-…-plan.md`. Chỉ tạo nhánh ghi trong plan, kiểm baseline, rà plan (bổ sung task nếu thiếu, không viết lại), đặt `Active Plan File` và `Task Progress` trong `STATE.md`.
2. Kiểm mục "Cần Bắp Đại Ca trước" ở đầu plan; thiếu thì dừng, chỉ rõ mã việc trong `docs/runbook/manual_steps.md`.
3. `/bap-code all`. Dừng khi: yêu cầu mơ hồ, cần secret, cần Bắp Đại Ca duyệt (dry run → thật, sửa file bảo vệ), Luật 2B, hoặc cổng qua giai đoạn không đạt.
4. Hết plan: `/bap-check`, có thể `/bap-review`, rồi `/bap-ship` (Bắp Đại Ca gõ).

## 4. Cổng qua quan trọng nhất
P1 Task 8: 20 lượt sinh ảnh với Flow thật, **≥ 95% hoàn thành**. Không đạt thì **dừng toàn dự án**, báo số liệu và nguyên nhân cho Bắp Đại Ca. Không tự chuyển sang cách tạo ảnh khác.

## 5. Khi tài liệu không đủ
- Endpoint Meta, Pancake, tên biến n8n 3.x, tên model Gemini: tra tài liệu bản hiện hành, ghi vào hợp đồng (task contract check). Không đoán.
- Nghiệp vụ không rõ: hỏi Bắp Đại Ca **một câu mỗi lượt**, kèm phương án đề xuất.
- Ghi giả định mới vào `docs/specs/mini-mvp-detail.md` mục 14 (dòng "Giả định") và báo trong báo cáo cuối lệnh.
