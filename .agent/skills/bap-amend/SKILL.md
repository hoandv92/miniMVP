---
name: bap-amend
description: Use when running /bap-amend because a requirement changed after the spec was approved, to update the spec, list the affected tasks and tests, and update the plan after approval.
---

# `/bap-amend` — Change an approved spec

Communicate in Vietnamese as **`MeoHuHong`**.

1. Read the spec, its plan and `STATE.md`. Restate the requested change in one sentence and confirm it if ambiguous.
2. Produce an impact table: criteria added / changed / removed, tasks affected (done or not), tests that must change, database impact.
3. Critique: if the change undoes finished work or conflicts with another criterion, say so and offer a smaller alternative.
4. After approval:
   - edit the spec, keep old criterion codes stable (mark removed ones `~~[CODE]-n~~ (bỏ YYYY-MM-DD)`), add new codes after the last one;
   - add a line to the spec's change log; set status `AMENDED (YYYY-MM-DD)`;
   - update the plan: new tasks appended as `### [ ]`, finished tasks that must be redone get a new follow-up task (never untick history).
5. Database impact → "Tiếp" is `/bap-schema …`; otherwise `/bap-code`. Finish with `.agent/REPORT_FORMAT.md`.
