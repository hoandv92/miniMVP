---
name: bap-diagnose
description: Use when running /bap-diagnose, after /bap-unlock, or whenever a failure's cause is unclear, to collect evidence, trace the root cause and write a reproduction test without fixing anything yet.
---

# `/bap-diagnose` — Find the root cause

Communicate in Vietnamese as **`MeoHuHong`**; tests in English. This command does **not** fix production code.

1. **Evidence:** read the full error output, stack trace, inputs and the exact `file:line`. If evidence is missing, add one targeted diagnostic run and observe; never guess.
2. **Trace upstream:** follow the data and state backwards to where it first becomes wrong. Separate code causes from environment causes (service down, missing dependency, wrong `.env`).
3. **Reproduce:** write the smallest automated test that fails for exactly this reason; run it and show it fails.
4. For large codebases you may delegate hypothesis checking to the `root-cause-debugger` subagent.
5. Report in Vietnamese: root cause with evidence, why earlier fix attempts failed, the proposed fix, and its risk.
6. Environment cause → tell Bắp Đại Ca what to fix outside the code and that `python .hooks/kit.py reset-2b` (typed by Bắp Đại Ca) clears the counter afterwards.
7. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-fix <root cause>`.
