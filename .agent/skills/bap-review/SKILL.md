---
name: bap-review
description: Use when running /bap-review to get an independent, read-only review of the current branch against its spec before shipping, reported by severity.
---

# `/bap-review` — Independent review (read-only)

You run in a separate context without the conversation history. Report in Vietnamese. Never edit files.

1. Find the active spec and plan in `STATE.md`; the diff is `git diff main...HEAD` (or the branch/path given as argument).
2. Read the spec first, then the diff, then the files around each change. Do not trust commit messages: verify against code.
3. Check, in order:
   - every acceptance criterion: implemented? tested? how can it be seen?
   - correctness: edge cases, error handling, concurrency, data integrity;
   - security: secrets, injection, authorization, unsafe input;
   - configuration: hardcoded values that should be config; business parameters wrongly put in `.env`;
   - database: schema changes outside migrations, missing transactions;
   - over-engineering (YAGNI) and dead code.
4. Report:
```text
KẾT LUẬN: ĐẠT | CẦN SỬA | CẦN BẮP ĐẠI CA QUYẾT
Phải sửa:      - <file:line> — <vấn đề> — <cách sửa>
Cần quyết:     - <việc, hai phương án, nghiêng về đâu>
Nên cân nhắc:  - ...
Đã kiểm:       - <mục đã rà>
```
Do not invent findings to look thorough; say "không chắc" when unsure.
After the review, finish with `.agent/REPORT_FORMAT.md` (the verdict block above stays; the 5-line report follows it).
