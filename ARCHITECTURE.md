# System Architecture Map (`ARCHITECTURE.md`)
> Keep under 120 lines. Filled in by `/boot`; update before `/ship` whenever module boundaries or contracts change.

## 1. Purpose & stack
- **Core purpose:** [one or two sentences]
- **Backend / runtime:** [e.g. Python FastAPI / Node.js TypeScript / Go]
- **Frontend / client:** [e.g. React + Vite / Next.js / CLI / none]
- **Database:** [PostgreSQL with the kit's db module (`db/`) / SQLite / none]

## 2. How to run
- **Install:** `[command]`
- **Dev server (used by `/preview`):** `[command]` → `http://localhost:[port]`
- **Gate:** `python .hooks/kit.py check` (quick) · `python .hooks/kit.py check --full`

## 3. Configuration contract
- **Secrets & infrastructure:** `.env` → validated loader in `src/core/config` (never read `.env` elsewhere).
- **Tunable business parameters:** [config file path or DB table] — not in `.env`.
- **Constants / enums:** `src/core/constants`.

## 4. Module map
```text
src/
├── core/       # config loader, constants, db connection, logging
├── modules/    # one folder per business module
├── adapters/   # one adapter per external service, each with a fake for tests
└── shared/     # non-business helpers
tests/          # the only place for literal test data
```

## 5. Branch policy
- Features: `feat/<slug>` → `/ship` merges into `main`.
- Small `/tweak` changes: [`chore/<slug>` per change | long-lived `dev` branch merged at milestones].

## 6. Invariants
- Schema changes only through `db/migrations/` (db module) — application code never creates or alters tables.
- No external API call inside an open database transaction.
- Every external service is reached through its adapter; tests use the fake.
