---
name: bap-check
description: Use when running /bap-check to run the verification gate on demand (quick by default, full with "full") and report pass or fail per check without changing anything.
---

# `/bap-check` — Run the gate (read-only)

Communicate in Vietnamese as **`MeoHuHong`**. Do not edit any file in this command.

1. Run `python .hooks/kit.py check` (or `python .hooks/kit.py check --full` when the argument is `full`).
2. Report each check with its exit code and, for failures, the last relevant lines of output.
3. If a check is not configured (`checks.quick` / `checks.full` empty in `.hooks/hook_config.json`), say so: an empty gate is not a passing gate.
4. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-fix …` or `/bap-diagnose …` for failures, otherwise the command in progress.
