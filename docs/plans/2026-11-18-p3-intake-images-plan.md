# Implementation Plan: P3 ? Nh?p SKU, x?c nh?n th?ng tin, b? ?nh
- **Spec:** `docs/specs/2026-11-18-mini-mvp.md`; chi ti?t m?c 6, 9; h?p ??ng `host_bridge_api.md`, `ai_calls.md`, `data_tables.md`
- **Branch:** `feat/p3-intake-images`
- **C?n B?p ??i Ca tr??c:** M5 (credential Gemini trong n8n, `settings.gemini_model_text` / `gemini_model_vision`) cho Task 1 ph?n g?i th?t, Task 5 v? 9; `sop/fanpages.json` ?i?n th?t (M6); 3 th? m?c SKU th?t trong `inbox`.
- **R? plan 2026-11-20 (/steps):** th?m Task 1 (contract check Gemini, theo quy t?c "d?ch v? ngo?i: task ??u l? contract check" c?a roadmap) v? t?ch Task c? 1, 5, 6 v? ch?m h?n 3 file production. Task 5 (c? 3) th?m vi?c n?i `/intake` v?o `telegram_poller` (plan c? qu?n). T?ng 10 task. Task 5, 9, 10 c?n M5; Task 5 v? 10 c?n th?m SKU th?t ?? ki?m.

## Tasks
Each task is small enough for one focused commit. `Tier` decides which model runs it: `light` (Haiku), `standard` (Sonnet), `deep` (Opus). `Check` is `TDD` (logic, API, query, bug) or `Verify` (scaffolding, wiring, DDL, static UI).

### [ ] Task 1: Gemini contract check and response fixtures
- **Criteria:** `INT-2`, `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `docs/contracts/ai_calls.md` (r? theo t?i li?u Gemini hi?n h?nh), `host_bridge/test/fixtures/gemini/*.json` (ph?n h?i m?u ?? che), `docs/runbook/gemini.md`
- **Config / constants:** `settings.gemini_model_text`, `settings.gemini_model_vision` (B?p ??i Ca ?i?n sau M5; kh?ng ghi c?ng t?n model); kh?a API ch? trong credential n8n.
- **Red / verification step:** Tra t?i li?u Gemini hi?n h?nh (??ng ???ng g?i t? n8n, c?ch g?i ?nh, `responseSchema`/JSON mode, ??nh d?ng l?i v? h?n m?c) v? ghi ch?nh l?ch v?i `ai_calls.md`; m?t l?n g?i th?t qua node n8n v?i credential (sau M5) tr? JSON ??ng d?ng; l?u ph?n h?i m?u l?m fixture.
- **Green implementation:** C?p nh?t `ai_calls.md` n?u c? ch?nh l?ch; fixture d?ng cho test schema ? Task 4 v? 8; runbook ghi c?ch ??i model v? c?ch x? l? h?t h?n m?c.
- **How to see:** kh?ng nh?n th?y ???c.
- **Planned commit:** `docs(contracts): verify the gemini call contract and add response fixtures`

### [ ] Task 2: Product info parser
- **Criteria:** `INT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/product-info.ts`, `host_bridge/src/routes/logic.ts` (th?m ???ng), tests
- **Config / constants:** b?t bu?c `fanpages`, `sell_price_usd` (s? d??ng); `promo` kh?ng ch?a s? ti?n (`$`, `USD`, `?`, `?`, `VND`, s? k?m "??"); m?u SKU l?y t? tham s? truy?n v?o (t? `settings.sku_pattern`).
- **Red / verification step:** `product_info.txt` thi?u `fanpages` ho?c `sell_price_usd` ? l?i r?; gi? kh?ng ph?i s? d??ng ? l?i; `promo` c? s? ti?n ? l?i; d?ng th?a/kh?a l? ???c gi?; l?i lu?n tr? `errors` c? `message_vi`/`action_vi` nh? `parse-edits`.
- **Green implementation:** `POST /logic/parse-product-info` theo h?p ??ng.
- **How to see:** kh?ng nh?n th?y ???c.
- **Planned commit:** `feat(logic): parse and validate product info files`

### [ ] Task 3: Intake file operations
- **Criteria:** `INT-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/intake.ts`, `host_bridge/src/files/write.ts`, `host_bridge/src/routes/files.ts`, tests
- **Config / constants:** th? m?c `inbox`, `sku` d??i `CAMFLOW_DATA_ROOT` (?? c? trong config); m?u SKU t? `settings.sku_pattern`.
- **Red / verification step:** thi?u `inbox\A0123` ? 404; ?? c? `sku\A0123` ? 409; SKU sai d?ng ? 422; kh?c ? ??a ? ch?p ?? r?i m?i x?a ngu?n (m?t ?i?n gi?a ch?ng kh?ng m?t ?nh); ghi JSON/text nguy?n t?, ch?n ???ng d?n tho?t kh?i th? m?c SKU.
- **Green implementation:** `POST /files/intake`, `/files/write-json`, `/files/write-text` theo h?p ??ng.
- **How to see:** t?o `D:\camflow\inbox\T0001` c? ?nh v? `product_info.txt`, g?i intake ? th? m?c chuy?n sang `sku\T0001\00_source`.
- **Planned commit:** `feat(bridge): add sku intake and atomic file writes`

### [ ] Task 4: Brief merge and brief schema validation
- **Criteria:** `INT-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/brief.ts`, `host_bridge/src/logic/ai-schemas/brief.ts`, `host_bridge/src/routes/logic.ts`, tests
- **Config / constants:** th? t? ?u ti?n `product_info` > `user_edits` > AI; `reference_images` ph?i c? th?t trong `00_source` (danh s?ch file truy?n v?o).
- **Red / verification step:** AI tr? gi? ho?c k? hi?u ti?n ? sai schema; `reference_images` kh?ng c? trong `00_source` ? sai; `age_min` < `age_max` trong 13?65; ngu?n t?ng m?c (`product_info`/`user`/`ai`) ??ng; d?ng fixture Gemini c?a Task 1.
- **Green implementation:** `/logic/merge-brief`, `/logic/validate-ai` cho schema `brief` (khung chung ?? Task 8 th?m schema kh?c).
- **How to see:** kh?ng nh?n th?y ???c.
- **Planned commit:** `feat(logic): merge brief sources and validate brief schema`

### [ ] Task 5: sku_intake workflow with info confirmation
- **Criteria:** `INT-1`, `INT-2`
- **Tier:** standard
- **Check:** Verify
- **Files:** `n8n/workflows/sku_intake.json`, `n8n/workflows/telegram_poller.json` (n?i l?nh `/intake`), `sop/prompts/analyze_product.md` (r?, ch?nh n?u c?n)
- **Config / constants:** `gemini_model_vision`; t?i ?a 8 ?nh g?i AI.
- **Red / verification step:** `/intake A0123` ? `skus` c? d?ng; AI ph?n t?ch; Telegram g?i b?ng ?? xu?t; "S?a" v?i `colors: ?en, b?c` ? brief c?p nh?t; "X?c nh?n" ? `brief.json` v? `01_analysis\reference\` c? 2?3 ?nh; SKU sang `images`; l?nh `/intake` sai c? ph?p tr? m?u ??ng; l?i ?i `error_handler` k?m `[sku=...]`.
- **Green implementation:** d?ng `request_approval`; `parse-edits` cho n?t S?a; `error_handler` ?? g?n.
- **How to see:** tr?n Telegram g? `/intake <SKU th?t>` ? nh?n b?ng ?? xu?t, b?m X?c nh?n ? `/status` b?o `images`.
- **Planned commit:** `feat(n8n): add sku intake workflow with info confirmation`

### [ ] Task 6: Scene picking and scenes seed import
- **Criteria:** `IMG-1`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/logic/scenes.ts`, `host_bridge/src/routes/logic.ts`, test; `n8n/scripts/import-scenes.mjs` ho?c h??ng d?n nh?p tay `sop/scenes_seed.csv`
- **Config / constants:** `n=5`, `explore_ratio=0.3`, `recent_scene_window=10`; c? `seed`.
- **Red / verification step:** ??ng t? l? th?ng/m?i; b? b?i c?nh v?a d?ng; ng?nh ?t b?i c?nh th? l?y th?m b?i c?nh chung (`categories` ch?a `all`); c?ng `seed` ? c?ng k?t qu?.
- **Green implementation:** `/logic/pick-scenes`; "t?ng th?ng" = `wins > 0`, x?p theo `wins/uses`; script nh?p `scenes_seed.csv` v?o b?ng `scenes`.
- **How to see:** kh?ng nh?n th?y ???c.
- **Planned commit:** `feat(logic): pick candidate scenes with explore ratio`

### [ ] Task 7: Round folders
- **Criteria:** `IMG-2`
- **Tier:** standard
- **Check:** TDD
- **Files:** `host_bridge/src/files/rounds.ts`, `host_bridge/src/routes/files.ts`, tests
- **Config / constants:** `images_per_set` 6.
- **Red / verification step:** `prepare-round` ch?p ??ng ?nh gi? l?i v?o v?ng m?i; `approve-round` ghi ?? `approved`, kh?ng ?? thi?u ?nh n?u m?t ?i?n gi?a ch?ng; v?ng kh?ng t?n t?i ? l?i r?.
- **Green implementation:** `/files/prepare-round`, `/files/approve-round`.
- **How to see:** kh?ng nh?n th?y ???c.
- **Planned commit:** `feat(bridge): add image round folders`

### [ ] Task 8: Script and scores schemas
- **Criteria:** `IMG-2`
- **Tier:** light
- **Check:** TDD
- **Files:** `host_bridge/src/logic/ai-schemas/script.ts`, `host_bridge/src/logic/ai-schemas/scores.ts`, `host_bridge/src/logic/ai-schemas/index.ts`, tests
- **Config / constants:** prompt ? 480 k? t?, m?t d?ng, kh?ng `@`; `images_per_set` 6.
- **Red / verification step:** schema b?t prompt qu? d?i, c? xu?ng d?ng, c? `@`, `scene_id` ngo?i danh s?ch; `scores` thi?u ?nh ho?c ?i?m ngo?i thang; d?ng fixture Gemini.
- **Green implementation:** th?m schema `script`, `scores` v?o `/logic/validate-ai` (khung ? Task 4).
- **How to see:** kh?ng nh?n th?y ???c.
- **Planned commit:** `feat(logic): validate image script and score schemas`

### [ ] Task 9: image_round sub-workflow
- **Criteria:** `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/image_round.json`, `sop/prompts/image_script.md`, `sop/prompts/score_images.md`
- **Config / constants:** h?i `/flow/jobs/{id}` m?i 20 gi?y; `images_per_set`; `flow_model`, `flow_mode` t? settings; c?u dao Flow m? ? l?i c? l? do.
- **Red / verification step:** m?t v?ng: ch?n b?i c?nh (`pick-scenes`) ? AI vi?t k?ch b?n ? `validate-ai` ? t?o job Flow ? h?i tr?ng th?i ? AI ch?m ?i?m ? tr? danh s?ch ?nh v? ?i?m; sai schema th? g?i l?i m?t l?n r?i `blocked`; `scenes.uses`, `last_used_at` c?p nh?t; Flow l?i ho?c c?u dao m? ? l?i r? cho orchestrator.
- **Green implementation:** sub-workflow nh?n `sku, round, redo_images?, feedback?`; d?ng `settings.flow_*`.
- **How to see:** ch?y th? m?t SKU th?t: 6 ?nh n?m trong `02_images\round_1\` k?m ?i?m trong log n8n.
- **Planned commit:** `feat(n8n): add image round sub-workflow`

### [ ] Task 10: image_generation workflow with review loop
- **Criteria:** `IMG-2`
- **Tier:** deep
- **Check:** Verify
- **Files:** `n8n/workflows/image_generation.json`, `n8n/workflows/telegram_poller.json` (n?i l?nh n?u c?n)
- **Config / constants:** `max_image_rounds` 3; `quick_reply_images`.
- **Red / verification step:** v?ng 1 ?? 6 ?nh ? album Telegram + ?i?m; g?p ? "2,4: ?" ? v?ng 2 ch? l?m l?i 2 v? 4; qu? 3 v?ng ? "c?n l?m tay"; ?nh tay trong `approved\` + `/retry` ? ?i ti?p; c?u dao Flow m? ? SKU `blocked` v?i l? do r?.
- **Green implementation:** d?ng `image_round`, `request_approval`, `parse-feedback`, `prepare-round`, `approve-round`.
- **How to see:** 3 SKU th?t ?i qua ? 2 v?ng g?p ?, c? `02_images\approved\` ?? ?nh.
- **Planned commit:** `feat(n8n): add image generation workflow with review loop`

