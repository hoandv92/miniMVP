# System Architecture Map (`ARCHITECTURE.md`)
> Keep under 120 lines. Filled in by `/bap-boot` (2026-11-18); update before `/bap-ship` whenever module boundaries or contracts change.
> Source: `docs/plans/2026-11-18-mini-mvp-roadmap.md` → "Cấu trúc repo". Folders marked *(P0)* do not exist yet; they are created by the P0 tasks.

## 1. Purpose & stack
- **Core purpose:** cam-flow mini-MVP — automate the daily test of 10–20 SKUs (AI image set, Khmer post with video, Pancake `/SKU` reply template, Meta Messenger campaign) with Bắp Đại Ca approving each step via Telegram.
- **Backend / runtime:** n8n 3.x in Docker (orchestration, pinned image — decision 0001) + `host_bridge`, a Node.js + TypeScript HTTP service on Windows (files, Google Flow via Chrome, pure business rules — decisions 0002, 0003, 0005). Tests: vitest.
- **Frontend / client:** none. Bắp Đại Ca uses Telegram (bot with no public webhook: host_bridge long-polls getUpdates and relays each update to the internal n8n webhook `telegram_inbox`, decisions 0004 and 0014) and the n8n UI on this machine only.
- **Database:** none (decision 0006). State lives in n8n Data Tables (`docs/contracts/data_tables.md`), Google Sheets and JSON files under `D:\camflow`. The kit's db module is **not** installed.

## 2. How to run
- **Install:** `npm --prefix host_bridge install` *(P0 Task 1)*
- **Dev server (used by `/bap-preview`):** `npm --prefix host_bridge run dev` → `http://127.0.0.1:8790/health` *(P0 Task 1)*
- **n8n:** `docker compose --env-file .env --env-file infra/n8n.env -f infra/docker-compose.yml up -d` → `http://localhost:5678` (image `n8nio/n8n:3.2.2`, see `infra/README.md`)
- **Gate:** `python .hooks/kit.py check` (quick) · `python .hooks/kit.py check --full` — configured in P0 Task 3 (quick = `npm --prefix host_bridge run check`; full adds `node n8n/scripts/validate-workflows.mjs` and `node --test "n8n/scripts/test/*.test.mjs"`, P0 Task 9).

## 3. Configuration contract
- **Secrets & infrastructure:** `.env` (filled by Bắp Đại Ca) → validated loader `host_bridge/src/config.ts`; never read `.env` anywhere else. Keys: `TELEGRAM_BOT_TOKEN` (optional, Telegram relay), `GEMINI_API_KEYS` (optional, comma-separated Gemini keys for rotation relay `AI-1`), `HOST_BRIDGE_SECRET`, `HOST_BRIDGE_PORT`, `HOST_BRIDGE_BIND`, `CAMFLOW_DATA_ROOT`, `CHROME_PROFILE_DIR`, `CHROME_CDP_PORT`, `N8N_BASE_URL`, `N8N_API_KEY`. n8n scripts read `.env` internally.
- **Third-party tokens:** Meta, Pancake, Google — **only** in the n8n credential store, never in `.env`, repo or logs. Two documented relay exceptions in `.env`: `TELEGRAM_BOT_TOKEN` (also in n8n `telegram_bot` credential; amend 2026-11-19) and `GEMINI_API_KEYS` (multi-project key rotation in `host_bridge`, never sent to n8n; amend 2026-11-20).
- **Tunable business parameters:** n8n Data Table `settings` + `sop/fanpages.json` + `sop/gemini.json` (Gemini fallback models and timeouts, reread on change) — not in `.env`. Prices, promos, budgets, stock, deadlines come only from `product_info.txt`, `settings` or `fanpages.json`; AI never sets numbers.
- **Constants / enums:** SKU status, outbound action types, Flow error types — `docs/contracts/data_tables.md`; code copies live in `host_bridge/src/` next to their users.

## 4. Module map
```text
miniMVP/                      ← git repo (D:\Vibe Coding\miniMVP). Never inside D:\camflow
├── host_bridge/              ← Node + TypeScript, vitest  (P0)
│   ├── src/config.ts         ← reads and validates .env
│   ├── src/server.ts         ← HTTP, X-Bridge-Secret auth, routing
│   ├── src/http/             ← auth, structured errors {code,message_vi,action_vi}, JSONL log
│   ├── src/files/            ← intake, video, rounds, cleanup, write; path guard inside CAMFLOW_DATA_ROOT
│   ├── src/logic/            ← pure functions = all hard rules (schedule, naming, budget, number check, Khmer check, scenes, report rows, dedupe)
│   ├── src/flow/             ← Google Flow module, Direct Canvas only (flow-automation-spec.md)
│   ├── src/telegram/         ← Telegram relay: getUpdates / deleteWebhook / sendMediaGroup, token from env (TG-3); inbox long-poll loop pushes updates to n8n `telegram_inbox`, answers buttons at once (ADR 0014)
│   ├── src/gemini/           ← Gemini relay: POST /gemini/generate, key rotation (keys from env) + model fallback chain and timeouts read from sop/gemini.json, per-try log (AI-1, amend 2026-11-26)
│   │   └── driver/selectors.ts ← EVERY Flow selector lives here
│   └── test/                 ← unit tests; test/fixtures/batchexecute/
├── n8n/                      ← (P0)
│   ├── workflows/*.json      ← exported workflows, snake_case English names
│   │                           (P5: video_watch picks the video and the posting time; launch_runner posts at the slot time every minute; meta_page_post is the only place that holds a Meta Page token and saves no execution data)
│   ├── data_tables/*.json    ← table definitions
│   └── scripts/              ← push, pull, validate
├── infra/                    ← (P0)
│   ├── docker-compose.yml    ← pinned n8n image, /data mount, 127.0.0.1:5678
│   └── windows/              ← host_bridge autostart, firewall rules
├── sop/                      ← image/writing rules, fanpages.example.json, gemini.json, prompts/, scenes_seed.csv
├── samples/                  ← example job and product_info files (no real data)
└── docs/                     ← specs, plans, decisions, contracts, runbook, HANDOFF.md
```
Runtime data (`D:\camflow\inbox`, `sku`, `logs`, `flow`, `backup`) is **outside the repo** and never committed or copied in.

Call direction: Telegram ⇄ `host_bridge` (long-poll `getUpdates`, decision 0014) → internal n8n Webhook `telegram_inbox` (`127.0.0.1` only, `X-Bridge-Secret`); n8n ⇄ `host_bridge` (`http://host.docker.internal:8790`, `X-Bridge-Secret`) → files / Chrome (Flow) / Gemini multi-key relay / Telegram relay / pure logic. n8n calls Meta, Pancake and Google Workspace APIs through its credentials.

## 5. Branch policy
- One branch per phase plan, as named in each plan: `chore/p0-foundation`, `feat/p1-flow-module` … `feat/p9-notion` → `/bap-ship` merges into `main`.
- Small `/bap-tweak` changes: `chore/<slug>` per change.

## 6. Invariants
- Every hard rule is a pure, tested function in `host_bridge/src/logic/`; n8n Code nodes only reshape data.
- Every outbound action (Meta, Pancake, Google Sheets) goes through the dedupe rule in `docs/contracts/data_tables.md` (read before write; `launch_runner` runs one at a time).
- `meta_dry_run` / `pancake_dry_run` are switched to `false` only by Bắp Đại Ca.
- `host_bridge` rejects any path outside `CAMFLOW_DATA_ROOT`; every request except `/health` needs `X-Bridge-Secret`.
- Flow: one tab, one run at a time; an open circuit breaker resumes only via `/resume_flow`; images only through UI clicks; agent never types Google passwords.
- n8n: Execute Command node stays disabled; never call Telegram setWebhook; the internal Webhook `telegram_inbox` listens on 127.0.0.1 only and needs X-Bridge-Secret; not exposed to the Internet; every workflow has `error_handler`; workflows edited in the UI are pulled into the repo in the same task.
- A contract change edits the matching `docs/contracts/*.md` in the same commit.
