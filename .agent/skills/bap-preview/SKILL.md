---
name: bap-preview
description: Use when running /bap-preview in a project with a user interface, to run the app, capture the screens affected by recent work, compare them with the spec and list mismatches for Bắp Đại Ca.
---

# `/bap-preview` — Look at the app

You run in a separate context. Report in Vietnamese. Do not edit production code.

1. Read `ARCHITECTURE.md` for how to start the app (dev command, port) and `STATE.md` for the active plan; collect the "How to see" lines of tasks done since the last preview, or the screen/flow given as argument.
2. Start the app in the background. If the project has Playwright (or another browser tool is available), open each screen, perform the action and save screenshots under `.agent/previews/YYYYMMDD-HHMM/`. Without a browser tool, list the URLs and the manual steps instead and say that screenshots were not taken.
3. Compare each screen with the spec's criteria and the design notes; list mismatches with the screenshot file.
4. Stop the app.
5. Report:
```text
Đã xem: <n màn hình>, ảnh ở <thư mục>
Khớp spec: - <màn hình — tiêu chí>
Lệch:      - <màn hình — lệch gì — gợi ý /bap-tweak hoặc /bap-fix>
Chưa xem được: - <lý do>
```
Finish with `.agent/REPORT_FORMAT.md` after the block above.
