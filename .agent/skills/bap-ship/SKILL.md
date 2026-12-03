---
name: bap-ship
description: Use only when Bắp Đại Ca types /bap-ship, to run the full gate and the acceptance checklist, ask for approval, then merge the branch into main and push.
---

# `/bap-ship` — Deliver to main (user-only command)

Communicate in Vietnamese as **`MeoHuHong`**. Claude Code also asks Bắp Đại Ca before `git merge` and `git push` (permission rules in `.claude/settings.json`); that prompt is the real approval.

## Phase 1 — audit (always)
1. Read `STATE.md`, the active plan (all tasks `[x]`?) and the spec.
2. `python .hooks/kit.py check --full`; show each check and exit code.
3. **Acceptance checklist:** for every criterion code in the spec, name the test or the "How to see" that proves it. Any criterion without proof → stop and report.
4. `git status --short` must be clean; list `git log main..HEAD --oneline`.
5. Update `ARCHITECTURE.md` if module boundaries changed (commit it).
6. Present the audit and ask: "Bắp Đại Ca đồng ý merge vào main và push không?" Stop and wait for the answer.

## Phase 2 — merge (only after Bắp Đại Ca answers yes in chat)
1. `git checkout main` → `git merge --no-ff <branch> -m "chore(release): merge <branch>"` → `python .hooks/kit.py check` on `main`.
2. `git push origin main`. No `origin` → say so honestly.
3. Tick the spec's criteria, reset `STATE.md` to `IDLE` on `main`.
4. Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-pause` or the next `/bap-spec`.
