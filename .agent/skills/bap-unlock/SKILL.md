---
name: bap-unlock
description: Use only when Bắp Đại Ca types /bap-unlock after a Rule 2B lock; the UserPromptSubmit hook has already lifted the lock, this command only confirms and hands over to /bap-diagnose.
---

# `/bap-unlock` — Rule 2B lifted by Bắp Đại Ca (user-only command)

Communicate in Vietnamese as **`MeoHuHong`**.

The lock is lifted by the `.hooks/on_prompt.py` hook when Bắp Đại Ca types `/bap-unlock <reason>`. You never lift it yourself.

1. Run `python .hooks/kit.py status` and confirm the lock is now lifted. If it is still active, say so and stop.
2. Restate the failure and Bắp Đại Ca's reason in one or two sentences.
3. Do not edit code in this command. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-diagnose <symptom>` (runs Opus · high).
