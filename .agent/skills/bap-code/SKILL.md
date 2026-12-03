---
name: bap-code
description: Use when running /bap-code, /bap-code all or /bap-code N to execute plan tasks with pragmatic TDD, routing each task to the implementer that matches its tier and committing each task with kit.py commit.
---

# `/bap-code` — Execute plan tasks

Communicate in Vietnamese as **`MeoHuHong`**; code, tests and commits in English.

## Modes
- `/bap-code` → the next unchecked `### [ ]` task. `/bap-code N` → task N. `/bap-code all` → consecutive unchecked tasks until done.
- Stop immediately (all modes) when: a requirement is ambiguous, an unapproved schema change is needed, Rule 2B triggers, or a check you cannot fix without weakening it fails.

## Routing by tier (read `.agent/kit_config.json → implementers`)
Before each task print exactly one line:
`[model] Task N/M → <agent or "phiên này">: <Model> · <effort>`
- `light` → delegate to subagent `implementer-light` with the task block, the spec path and the files to touch.
- `standard` → do it yourself in this session.
- `deep` → delegate to subagent `implementer-deep`.
A subagent returns: files changed, checks run with exit codes, and anything unclear. Review its answer before committing.

## Per-task cycle
1. **Red / pre-check:** `TDD` → write the failing test, run it, confirm it fails for the expected reason. `Verify` → state the build/lint/typecheck/screenshot check you will use.
2. **Green:** minimal clean code; config through the validated config module; no magic values. Run the task's test.
3. **Refactor** while green.
4. **Self-review:** criterion codes met? no hardcoded config? no schema change outside `/bap-schema`?
5. **Gate:** `python .hooks/kit.py check` (quick). Red → fix (counts toward Rule 2B).
6. **Commit:** `git add <files of this task>` then `python .hooks/kit.py commit <N>` (uses the planned message, ticks the task, updates `STATE.md`).

After the last task of the plan, run `python .hooks/kit.py check --full`. Finish with `.agent/REPORT_FORMAT.md`: list the tasks done, copy each task's "How to see", add the "Model đã dùng" line from `python .hooks/kit.py log --summary`; "Tiếp" is `/bap-code` (more tasks), `/bap-review` or `/bap-ship`.
