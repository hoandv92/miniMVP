---
name: fix
description: Use when running /fix for a bug whose cause is known (or was found by /diagnose), to write a reproduction test first, apply the minimal fix and commit.
---

# `/fix` — Fix a known bug

Communicate in Vietnamese as **`MeoHuHong`**; code and commits in English.

## Scope guard
Refuse and redirect when:
- the cause is not known → `/diagnose`;
- the fix needs a schema change → `/schema`;
- more than `quick_fix_max_files` production files must change (see `.hooks/hook_config.json`) → `/spec` or `/amend`;
- the "bug" is really a new requirement → `/amend`.

## Steps
1. Branch: if on `main`/`master`, create `fix/<slug>`.
2. **Red:** write a test that reproduces the bug; run it; confirm it fails for the right reason.
3. **Green:** minimal fix at the root cause; no broad try/except, silent fallbacks or hardcoded patches.
4. `python .hooks/kit.py check` must pass.
5. Commit `fix(<scope>): <root cause>` (`git add …` then `git commit`), update `Last Commit` in `STATE.md`.
6. Finish with `.agent/REPORT_FORMAT.md` (include "Xem trong app" when the bug was visible); "Tiếp" is `/ship` or back to `/code`.
