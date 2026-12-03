# Roadmap triển khai: cam-flow mini-MVP

- **Spec:** `docs/specs/2026-11-18-mini-mvp.md` (APPROVED), chi tiết ở `docs/specs/mini-mvp-detail.md`
- **Cách dùng với bộ kit:** mỗi giai đoạn là **một plan, một nhánh**. Plan đã viết sẵn ở `docs/plans/`. Khi bắt đầu một giai đoạn, `/bap-plan` chỉ tạo nhánh, kiểm baseline, rà plan (bổ sung nếu thiếu, không viết lại), rồi đặt `Active Plan File` trong `STATE.md`. Sau đó `/bap-code all`. Xong giai đoạn: `/bap-check`, `/bap-review` (tùy chọn), `/bap-ship`.

## Cấu trúc repo (Đề xuất, P0 dựng)
```text
camflow-mini/                 ← repo git (ví dụ D:\dev\camflow-mini). KHÔNG đặt trong D:\camflow
├── host_bridge/              ← Node + TypeScript, vitest
│   ├── src/config.ts         ← đọc và kiểm .env (zod hoặc tương đương)
│   ├── src/server.ts         ← HTTP, xác thực, định tuyến
│   ├── src/files/            ← intake, video, rounds, cleanup, write
│   ├── src/logic/            ← hàm thuần (luật cứng)
│   ├── src/flow/             ← module Flow theo flow-automation-spec.md
│   │   └── selectors.ts      ← MỌI selector của Flow ở đây (bẫy B8)
│   └── test/                 ← unit test; test/fixtures/batchexecute/
├── n8n/
│   ├── workflows/*.json      ← xuất từ n8n, tên snake_case tiếng Anh
│   ├── data_tables/*.json    ← định nghĩa bảng
│   └── scripts/              ← push, pull, validate
├── infra/
│   ├── docker-compose.yml    ← n8n ghim phiên bản
│   └── windows/              ← tự khởi động host_bridge, luật tường lửa
├── sop/                      ← luật ảnh, luật viết, fanpages.json, prompts/, scenes_seed.csv
└── docs/                     ← specs, plans, decisions, contracts, runbook
```
Dữ liệu chạy (`D:\camflow\inbox`, `sku`, `logs`, `backup`) nằm **ngoài repo** và không bao giờ commit.

## Các giai đoạn
| Plan | Nhánh | Mục tiêu | Tiêu chí | Cổng qua giai đoạn |
| --- | --- | --- | --- | --- |
| P0 | `chore/p0-foundation` | Repo, host_bridge khung, n8n Docker, kết nối, kiểm | ENV-1..3 | n8n gọi được `/health` của host_bridge; `kit.py check --full` xanh |
| P1 | `feat/p1-flow-module` | Module Flow: Agent JSON (Direct Canvas dự phòng, amend 2026-11-19) | FLW-1..8 | **20 lượt sinh ảnh ≥ 95% hoàn thành**. Không đạt thì dừng toàn dự án, bàn lại với Bắp Đại Ca |
| P2 | `feat/p2-telegram` | Poller, chờ duyệt, báo lỗi | TG-1, TG-2, TG-3, OPS-1 (một phần) | Bấm nút trên điện thoại bằng 4G, workflow chạy tiếp trong 1 phút |
| P3 | `feat/p3-intake-images` | Nhập SKU, xác nhận thông tin, bộ ảnh | INT-1, INT-2, IMG-1, IMG-2 | 3 SKU thật có `approved\` sau ≥ 2 vòng góp ý |
| P4 | `feat/p4-content-khmer` | Bài, mẫu trả lời, Khmer | TXT-1, TXT-2, KM-1 | Số sai cài cố ý bị chặn; nhân viên Campuchia đọc 5 bài + 5 mẫu không lỗi hiểu sai |
| P5 | `feat/p5-schedule-post` | Video, xếp lịch, đăng bài | VID-1, SCH-1, LCH-1 | 3 SKU "ngày hôm sau" lên đúng 0:05, 0:20, 0:35; ngắt mạng rồi chạy lại vẫn một bài |
| P6 | `feat/p6-ads` | Camp, nhóm, quảng cáo | ADS-1 | Dry run được Bắp Đại Ca duyệt; camp thật ngân sách thấp đúng tên, đúng thông số; không trùng |
| P7 | `feat/p7-pancake` | Mẫu `/SKU` | PCK-1 | Cần lệnh mẫu Pancake đã bỏ token. Mẫu đúng 3 phần, thẻ TEST; phím tắt có sẵn thì dừng |
| P8 | `feat/p8-ops` | Báo cáo, vòng đời, vận hành, sao lưu | RPT-1, LIF-1, OPS-1, OPS-2 | 3 ngày báo cáo khớp trình quản lý quảng cáo; dọn đúng hạn; `/relaunch` chạy |
| P9 | `feat/p9-notion` (tùy chọn) | Bảng Notion | NOT-1 | Kanban đổi trong 1 phút |

Spec chi tiết liệt kê 12 workflow chính. Plan thêm 3 workflow phụ (`request_approval`, `approval_watchdog`, `video_watch`) và `notion_sync` tùy chọn.

Sau P8: chạy nghiệm thu `MINI-1` … `MINI-6` theo `docs/runbook/acceptance.md`.

Sau nghiệm thu (ý tưởng, chưa phải giai đoạn đã duyệt): lớp agent / MCP điều phối miniMVP, xem `docs/ideas/2026-12-02-agent-mcp-layer.md`.

## Quy tắc cho mọi giai đoạn
- Dịch vụ ngoài: task đầu là **contract check** (tra tài liệu bản hiện hành, ghi vào `docs/contracts/`), chạy `dry_run` trước, gọi thật sau khi Bắp Đại Ca đồng ý.
- Mọi luật cứng nằm ở `host_bridge/src/logic/` và có test. Node Code trong n8n chỉ đổi dạng dữ liệu.
- Workflow sửa trong giao diện n8n thì phải `pull` về repo và commit trong cùng task.
- Không đọc, không in, không commit secret. Token chỉ nằm trong credential của n8n. `.env` do Bắp Đại Ca điền.
- Việc chỉ Bắp Đại Ca làm được: `docs/runbook/manual_steps.md`. Gặp bước cần Bắp Đại Ca thì dừng và nói rõ cần gì.
