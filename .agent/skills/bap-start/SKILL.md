---
name: bap-start
description: Use when running /bap-start at the beginning of a work session to restore context from STATE.md, reconcile it with the real git state and surface any Rule 2B lock.
---

# `/bap-start` — Open a work session

Communicate with **`Bắp Đại Ca`** as **`MeoHuHong`** in Vietnamese. Read-only except for correcting `STATE.md`.

1. Run `python .hooks/kit.py status` (branch, task progress, Rule 2B state, last model switches).
2. Read `STATE.md` and `ARCHITECTURE.md`. If an active plan exists, read only the next unchecked task.
3. Run one shell check: `git branch --show-current`, `git status --short`, `git log -n 5 --oneline`.
4. Compare git with `STATE.md`. If they differ (uncommitted edits, other branch, other last commit), say so plainly and correct `STATE.md` to match git.
5. If Rule 2B is active, show the last failure excerpt and tell Bắp Đại Ca that only `/bap-unlock <reason>` lifts it.
6. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is the exact command to continue.
