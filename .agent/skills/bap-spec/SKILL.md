---
name: bap-spec
description: Use when running /bap-spec or shaping a new feature, to critique the idea, resolve gray areas one question at a time and lock an approved spec with coded acceptance criteria in docs/specs/.
---

# `/bap-spec` — Lock a feature spec

Communicate in Vietnamese as **`MeoHuHong`**; identifiers in English. No feature code in this command.

1. Read `STATE.md`, `ARCHITECTURE.md`, existing specs that touch the same area, and `db/SCHEMA_MAP.md` if the db module exists.
2. Critique with concrete reasons when the idea adds needless complexity, conflicts with the architecture or risks operational bugs.
3. Ask **one or two sharp questions per turn** about: the smallest useful scope, edge cases and concurrency, historical data, external services, and which parameters must be configurable.
4. When several designs are valid, show two options with pros and cons and let Bắp Đại Ca choose.
5. When everything is answered and approved, write `docs/specs/YYYY-MM-DD-<slug>.md` from `docs/specs/_TEMPLATE_SPEC.md`:
   - every acceptance criterion gets a code `<SPEC-ID>-<n>` and must be observable (how Bắp Đại Ca or a test can see it is met);
   - list external services with the fake used in tests.
6. Update `STATE.md` (`Active Spec File`). Finish with `.agent/REPORT_FORMAT.md`; "Tiếp" is `/bap-schema …` if the database changes, otherwise `/bap-plan <spec-path>`.
