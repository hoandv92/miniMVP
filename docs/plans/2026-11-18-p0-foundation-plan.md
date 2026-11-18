# Implementation Plan: P0 — Nền tảng
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`
- **Branch:** `chore/p0-foundation`
- **Cần Bắp Đại Ca trước:** `docs/runbook/manual_steps.md` mục M1 (Node LTS, Git), M2 (`.env`).

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [x] Task 1: Scaffold host_bridge with validated config and health endpoint
- **Criteria:** `ENV-2`, `ENV-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/package.json`, `host_bridge/tsconfig.json`, `host_bridge/src/config.ts`, `host_bridge/src/server.ts`, `host_bridge/test/config.test.ts`, `host_bridge/test/health.test.ts`, `.env.example`, `.gitignore` (thêm `node_modules/`, `dist/`, `coverage/` — bổ sung khi /steps 2026-11-18)
- **Config / constants:** `HOST_BRIDGE_PORT` (8790), `HOST_BRIDGE_BIND` (127.0.0.1), `HOST_BRIDGE_SECRET` (≥ 32 ký tự), `CAMFLOW_DATA_ROOT`, `CHROME_PROFILE_DIR`, `CHROME_CDP_PORT`, `N8N_BASE_URL`, `N8N_API_KEY`. Node LTS trong khoảng n8n yêu cầu không áp dụng ở đây; dùng Node LTS hiện hành.
- **Red / verification step:** test config từ chối secret ngắn, đường dẫn không tồn tại; test `GET /health` trả `{"ok": true}`.
- **Green implementation:** loader `.env` có kiểm kiểu; server HTTP tối giản; script `check` = typecheck + lint + vitest.
- **How to see:** chạy `npm --prefix host_bridge run dev`, mở `http://127.0.0.1:8790/health` → thấy `{"ok":true,...}`.
- **Planned commit:** `chore(bridge): scaffold host_bridge with validated config and health endpoint`

### [x] Task 2: Secret auth, path guard, structured errors and request log
- **Criteria:** `ENV-2`
- **Tier:** deep
- **Check:** TDD
- **Files:** `host_bridge/src/http/auth.ts`, `host_bridge/src/files/paths.ts`, `host_bridge/src/http/errors.ts`, `host_bridge/src/http/log.ts`, tests tương ứng
- **Config / constants:** header `X-Bridge-Secret`; regex SKU mặc định `^[A-Z][A-Z0-9]{2,15}$`.
- **Red / verification step:** test: thiếu/sai secret → 401; `..`, `C:\`, `\\server\share`, ký tự lạ → 400; đường dẫn hợp lệ trong `sku\A0123\` → được; so sánh secret thời gian hằng.
- **Green implementation:** middleware xác thực; `resolveSkuPath(sku, rel)` chuẩn hóa và chặn ra ngoài `inbox\`/`sku\`; lỗi dạng `{error:{code,message_vi,action_vi}}`; log JSONL theo ngày, không ghi secret.
- **How to see:** gọi `/files/...` không có header → 401 kèm thông điệp tiếng Việt.
- **Planned commit:** `feat(bridge): add secret auth, path guard and structured errors`

### [x] Task 3: Configure kit quick and full checks
- **Criteria:** `ENV-3`
- **Tier:** light
- **Check:** Verify
- **Files:** `.hooks/hook_config.json` (file được bảo vệ: trình Bắp Đại Ca duyệt)
- **Config / constants:** `checks.quick` = `["npm --prefix host_bridge run check"]`; `checks.full` = quick + `["node n8n/scripts/validate-workflows.mjs"]` (thêm sau Task 6).
- **Red / verification step:** `python .hooks/kit.py check --full` chạy đúng các lệnh trên.
- **Green implementation:** sửa cấu hình, giải thích cho Bắp Đại Ca.
- **How to see:** gõ `/check` → báo xanh.
- **Planned commit:** `chore(kit): configure quick and full checks`

### [x] Task 4: n8n docker compose pinned with data mount
- **Criteria:** `ENV-1`
- **Tier:** standard
- **Check:** Verify
- **Files:** `infra/docker-compose.yml`, `infra/n8n.env.example`, `infra/README.md`
- **Config / constants:** image n8n ghim phiên bản 3.x cụ thể (tra bản ổn định mới nhất lúc làm); `GENERIC_TIMEZONE` và `TZ` = `Asia/Phnom_Penh`; bind mount `${CAMFLOW_DATA_ROOT}` → `/data`; `N8N_RESTRICT_FILE_ACCESS_TO=/data`; volume riêng cho dữ liệu n8n; cổng chỉ nghe `127.0.0.1:5678` (và mạng nhà nếu Bắp Đại Ca muốn, Giả định: chỉ máy); `N8N_ENCRYPTION_KEY` lấy từ file env của Bắp Đại Ca; không mở Execute Command (giữ mặc định `NODES_EXCLUDE`). Tra tài liệu n8n 3.x cho tên biến chính xác, không đoán.
- **Red / verification step:** `docker compose config` hợp lệ; `docker compose up -d`; vào được giao diện; Bắp Đại Ca tạo tài khoản chủ.
- **Green implementation:** file compose + hướng dẫn ngắn bằng tiếng Việt.
- **How to see:** mở `http://localhost:5678` → màn hình đăng nhập n8n.
- **Planned commit:** `chore(infra): add pinned n8n docker compose with data mount`

### [x] Task 5: Verify n8n can reach host_bridge and record the bind decision
- **Criteria:** `ENV-1`, `ENV-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `infra/windows/firewall.ps1` (nếu cần), `docs/decisions/0007-host-bridge-bind.md`
- **Config / constants:** địa chỉ gọi từ container: `http://host.docker.internal:8790`.
- **Red / verification step:** workflow thử trong n8n gọi `/health`. Không tới được → thử bind giao diện mạng Docker/WSL hoặc `0.0.0.0` kèm luật tường lửa chỉ cho dải đó.
- **Green implementation:** cấu hình bind đúng; ghi quyết định 0007.
- **How to see:** trong n8n, chạy workflow thử → node HTTP trả `ok: true`.
- **Planned commit:** `chore(infra): verify n8n to host_bridge connectivity`

### [x] Task 6: Workflow push, pull and validation scripts
- **Criteria:** `ENV-3`
- **Tier:** standard
- **Check:** TDD
- **Files:** `n8n/scripts/push.mjs`, `n8n/scripts/pull.mjs`, `n8n/scripts/validate-workflows.mjs`, test cho validator
- **Config / constants:** `N8N_BASE_URL`, `N8N_API_KEY` đọc từ `.env` bên trong script (agent không đọc `.env`).
- **Red / verification step:** validator từ chối: JSON hỏng, tên workflow không phải snake_case tiếng Anh, có node Execute Command, có chuỗi giống token (`EAA…`, `Bearer …`, khóa API), credential nhúng thẳng.
- **Green implementation:** pull ghi mỗi workflow một file, bỏ trường biến động (id phiên, thời điểm cập nhật) để diff gọn.
- **How to see:** tạo một workflow thử trong n8n, chạy `pull` → xuất hiện `n8n/workflows/<tên>.json`.
- **Planned commit:** `feat(n8n): add workflow push, pull and validation scripts`

### [x] Task 7: Data Tables definitions and creation
- **Criteria:** `ENV-1`
- **Tier:** light
- **Check:** Verify
- **Files:** `n8n/data_tables/*.json` (theo `docs/contracts/data_tables.md`), `n8n/scripts/create-tables.mjs` hoặc mục hướng dẫn trong `docs/runbook/manual_steps.md`
- **Config / constants:** giá trị khởi đầu của `settings`; `meta_dry_run=true`, `pancake_dry_run=true`.
- **Red / verification step:** tra xem n8n 3.x có API tạo Data Tables không. Có → script; không → hướng dẫn tạo tay từng bảng.
- **Green implementation:** đủ 8 bảng, cột đúng hợp đồng; nhập `settings` khởi đầu.
- **How to see:** n8n → Data Tables → thấy 8 bảng, `settings` có đủ khóa.
- **Planned commit:** `chore(n8n): define data tables and initial settings`

### [x] Task 8: Autostart host_bridge at Windows logon
- **Criteria:** `ENV-2`
- **Tier:** light
- **Check:** Verify
- **Files:** `infra/windows/install-autostart.ps1`, `infra/windows/README.md`
- **Config / constants:** Task Scheduler, kích hoạt khi Bắp Đại Ca đăng nhập, chạy trong phiên của Bắp Đại Ca (cần màn hình cho Chrome), tự khởi động lại khi lỗi.
- **Red / verification step:** đăng xuất rồi đăng nhập lại → `/health` lên trong 1 phút.
- **Green implementation:** script đăng ký tác vụ (Bắp Đại Ca tự chạy bằng quyền của mình).
- **How to see:** khởi động lại máy → `http://127.0.0.1:8790/health` trả `ok`.
- **Planned commit:** `chore(infra): autostart host_bridge at Windows logon`

### [x] Task 9: Add workflow validation to the full check
> Bổ sung khi /steps 2026-11-18: Task 3 ghi "thêm sau Task 6" nhưng chưa task nào làm.
- **Criteria:** `ENV-3`
- **Tier:** light
- **Check:** Verify
- **Files:** `.hooks/hook_config.json` (file được bảo vệ: trình Bắp Đại Ca duyệt)
- **Config / constants:** `checks.full` = `["npm --prefix host_bridge run check", "node n8n/scripts/validate-workflows.mjs", "node --test \"n8n/scripts/test/*.test.mjs\""]` (test validator thêm theo duyệt của Bắp Đại Ca 2026-11-18).
- **Red / verification step:** `python .hooks/kit.py check --full` chạy cả hai lệnh và báo đạt; cài cố ý một workflow có node Execute Command → full báo không đạt, rồi bỏ đi.
- **Green implementation:** thêm lệnh validator vào `checks.full`, giải thích cho Bắp Đại Ca.
- **How to see:** gõ `/check` (full) → thấy 2 lệnh, cả hai xanh.
- **Planned commit:** `chore(kit): add workflow validation to full check`
