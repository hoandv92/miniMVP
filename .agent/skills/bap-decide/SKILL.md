---
name: bap-decide
description: Use when running /bap-decide to record a short architecture decision record in docs/decisions/ so the reason behind a choice is not lost.
---

# `/bap-decide` — Record a decision

Communicate in Vietnamese as **`MeoHuHong`**.

1. Restate the decision in one sentence; ask if the context or the rejected options are missing.
2. Write `docs/decisions/NNNN-<slug>.md` from `docs/decisions/_TEMPLATE_DECISION.md` (next number; keep it under 40 lines).
3. If it replaces an older decision, mark the old one `SUPERSEDED by NNNN`.
4. Add one line to `Locked Decisions` in `STATE.md` pointing to the file.
5. Commit `docs(decision): <title>`. Finish with `.agent/REPORT_FORMAT.md`.
