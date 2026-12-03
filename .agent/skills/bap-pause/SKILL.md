---
name: bap-pause
description: Use when running /bap-pause before /clear, a break or switching machines, to write exact progress and the next command into STATE.md.
---

# `/bap-pause` — Close the session

Communicate in Vietnamese as **`MeoHuHong`**.

1. Run `git branch --show-current`, `git status --short`, `git rev-parse --short HEAD`. If there are uncommitted changes, warn Bắp Đại Ca and list them; do not commit them yourself unless they belong to a finished task.
2. Rewrite the header of `STATE.md` (under 35 lines total) with real values: `Updated At` (YYYY-MM-DD HH:MM), `Active Branch`, `Current Phase`, `Active Spec File`, `Active Plan File`, `Task Progress`, `Last Commit`.
3. Write `Next Action` as one exact command, and add any decision that must not be forgotten to `Locked Decisions`.
4. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-start`.
