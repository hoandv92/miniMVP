# Session State Tracker (`STATE.md`)
> On-disk working memory across sessions and machines. Updated by `/bap-start`, `/bap-plan`, `/bap-code`, `/bap-fix`, `/bap-tweak`, `/bap-ship`, `/bap-pause` and by `python .hooks/kit.py commit`.

- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- **Active Branch:** `feat/p7-pancake`
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- **Active Spec File:** `docs/specs/2026-11-18-mini-mvp.md` (AMENDED 2026-12-04: FLW-3, IMG-2, FLW-9 added; INT-3)
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- **Task Progress:** `0/8` (P6 dừng ở 23/24: Task 24 cổng thật chưa làm)
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.

## Next Action
- `/bap-start`; Task 24 chỉ khi Bắp Đại Ca tự đặt `meta_dry_run = false`, sau đó tạo nhánh `feat/p6-task24` từ `main`.

## Open items
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- `skus.schedule_mode`: đã xoá giá trị cũ của H0807, H0414, H0376, H027 (2026-12-09). H0417 đang `now` (lượt chạy thật), giữ nguyên.
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- SKU H0372 waits at `post-01` for a video. GF393 is `launching`; H018, GM300, H013 are `ready`.
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- From `/bap-review` 2026-12-03: `/images` idea regex misses "2 đông" and "250k"; `/telegram/send-message` accepts any `chat_id`; four `/logic/task-*` routes have no caller; Huỷ hẳn on the default flow is unit-tested only.
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- Meta: token System User ở credential `meta_system_user`; token Page chỉ ở `meta_page_post`.
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- Chrome: profile `D:\camflow-chrome-2`, port 9555; không đụng Chrome cổng 9229.

## Locked Decisions & Context Notes
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- Persona & language: user is **`Bắp Đại Ca`**, agent is **`MeoHuHong`**; chat/docs in Vietnamese; code, identifiers, branches and commits in English.
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- Business rules live in `host_bridge/src/logic/` (pure, tested); n8n Code nodes only reshape data (decision 0008).
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- Gate: quick = `python .hooks/kit.py check`; full adds `validate-workflows.mjs` and validator tests. Kit commands use the `bap-` prefix.
- Bắp Đại Ca gửi M9 (lệnh mẫu Pancake đã xoá token) rồi `/bap-code`; chưa có M9 thì `/bap-code 2` và `/bap-code 3` làm trước.
- 2026-12-04: Agent không mở Settings (FLW-3); ảnh kiểm tỉ lệ `settings.image_aspect_ratio` = `1:1` (FLW-9), ảnh cũ 3:4 giữ nguyên; cột `key` settings không có khoảng trắng thừa.
