---
name: bap-tweak
description: Use when running /bap-tweak for a small change without business logic - copy, style, layout, spacing, labels, config values - verified by build, lint, typecheck and a quick look.
---

# `/bap-tweak` — Small change without logic

Communicate in Vietnamese as **`MeoHuHong`**.

## Scope guard
Redirect when the change alters behaviour, data, an API contract or the schema (`/bap-fix`, `/bap-amend`, `/bap-schema`), or touches more than `quick_fix_max_files` production files.

## Steps
1. If on `main`/`master`, create `chore/<slug>` (or commit to the long-lived `dev` branch if the project uses one; see `ARCHITECTURE.md`).
2. Make the change. No new magic values: reuse theme tokens, constants or config.
3. `python .hooks/kit.py check` must pass.
4. Commit `chore(<scope>): …` or `style(<scope>): …`.
5. Finish with `.agent/REPORT_FORMAT.md`; "Xem trong app" says exactly where to look. "Tiếp" is `/bap-preview` for visual changes, otherwise whatever was in progress.
