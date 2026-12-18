import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

const SECRET = "q".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };

/** A 4-line post (150-450 characters, 4 line-start emoji). */
const SHORT_POST = [
  "🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm vội.",
  "✨ Da mềm, đường may chắc, đeo cả ngày không mỏi vai.",
  "🔥 Màu đen dễ phối với áo sơ mi hay quần jean cuối tuần.",
  "💬 Nhắn tin ngay để chọn màu hợp với bạn nhé!",
].join("\n");

describe("logic routes", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    server = createServer({ secret: SECRET, dataRoot: "unused", logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const post = (path: string, body: unknown, headers: Record<string, string> = AUTH) => fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

  it("route-command answers the path of a /retry and refuses a bad body", async () => {
    const ok = await post("/logic/route-command", {
      command: "retry",
      arg: "a0123",
      sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
      sku_row: { sku: "A0123", status: "blocked", status_before_block: "images_review", image_round: 2 },
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ item: { kind: "retry_images", sku: "A0123", start_round: 2 } });
    const bad = await post("/logic/route-command", { command: "retry", arg: "A0123", sku_pattern: "([" });
    expect(bad.status).toBe(400);
    const noAuth = await post("/logic/route-command", { command: "ping", arg: "", sku_pattern: "x" }, { "content-type": "application/json" });
    expect(noAuth.status).toBe(401);
  });

  it("route-command takes the SKU's approvals rows for /prompt and answers the keyboard to repeat (TSK-2)", async () => {
    const approval_rows = [{ approval_id: "img00001", sku: "H0372", stage: "images", state: "waiting", created_at: "2026-12-02T10:00:00Z", resume_url: "x" }];
    const ok = await post("/logic/route-command", { command: "prompt", arg: "H0372", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", approval_rows });
    expect(ok.status).toBe(200);
    const { item } = (await ok.json()) as { item: { kind: string; approval_id: string; buttons: { callback_data: string }[][] } };
    expect([item.kind, item.approval_id, item.buttons[0]?.[0]?.callback_data]).toEqual(["prompt", "img00001", "a:img00001:ok"]);
    const bad = await post("/logic/route-command", { command: "prompt", arg: "H0372", sku_pattern: "^[A-Z]+$", approval_rows: [{ stage: 3 }] });
    expect(bad.status).toBe(400);
  });

  it("route-command takes launch_lock for /cancel and refuses a post run being posted (KQT-10)", async () => {
    const body = {
      command: "cancel",
      arg: "A0123 post 02 confirm",
      sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
      sku_row: { sku: "A0123", status: "live" },
      task_rows: [{ task_id: "A0123-post-02", sku: "A0123", type: "post", run_no: 2, status: "running", step: "scheduled" }],
      slot_rows: [{ id: 5, sku: "A0123", fanpage: "khmall", run_no: 2, state: "reserved", slot_at: "2026-12-17T09:59:00+07:00" }],
      now: "2026-12-17T03:00:00.000Z",
    };
    const posting = await post("/logic/route-command", { ...body, launch_lock: "8123|2026-12-17T10:40:00+07:00" });
    expect(posting.status).toBe(200);
    expect(await posting.json()).toMatchObject({ item: { kind: "reply", command: "cancel_refused", reason: "posting" } });
    const free = await post("/logic/route-command", { ...body, launch_lock: "" });
    expect(await free.json()).toMatchObject({ item: { kind: "cancel_task", release_slot_ids: [5] } });
  });

  it("approval-cancel answers what Huỷ hẳn closes and refuses a bad body (TSK-2)", async () => {
    const ok = await post("/logic/approval-cancel", { sku: "GF393", stage: "images_set_02", sku_row: { sku: "GF393", status: "live" }, sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, task_id: "GF393-images-02", changes: [{ status: "cancelled" }], sku_update: null });
    const refused = await post("/logic/approval-cancel", { sku: "GF393", stage: "schedule" });
    expect(refused.status).toBe(200);
    expect(await refused.json()).toMatchObject({ ok: false, error: { code: "APPROVAL_NOT_CANCELLABLE" } });
    expect((await post("/logic/approval-cancel", { sku: "GF393" })).status).toBe(400);
    expect((await post("/logic/approval-cancel", { sku: "GF393", stage: "images", extra: 1 })).status).toBe(400);
  });

  it("route-callback answers what a pressed approval button means and refuses a bad body (TGL-6)", async () => {
    const body = {
      update_id: 10,
      query: { id: "cb1", data: "a:ap1:ok", message: { message_id: 5, text: "Duyệt?", reply_markup: { inline_keyboard: [[{ text: "Duyệt", callback_data: "a:ap1:ok" }]] } } },
      approvals: [{ approval_id: "ap1", sku: "A0123", stage: "images", state: "waiting", resume_url: "http://n8n/webhook-waiting/1?signature=s" }],
      skus: [],
      chat_id: "555",
      sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
    };
    const ok = await post("/logic/route-callback", body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ item: { action: "resume", approval_id: "ap1", choice: "ok", resume_url: "http://localhost:5678/webhook-waiting/1?signature=s", new_state: "answered" } });
    const handled = await post("/logic/route-callback", { ...body, approvals: [{ ...body.approvals[0], state: "answered" }] });
    expect(await handled.json()).toMatchObject({ item: { action: "stale", notice_text: "Đã xử lý" } });
    expect((await post("/logic/route-callback", { ...body, extra: 1 })).status).toBe(400);
    expect((await post("/logic/route-callback", { ...body, sku_pattern: "([" })).status).toBe(400);
    expect((await post("/logic/route-callback", body, { "content-type": "application/json" })).status).toBe(401);
  });

  it("pick-flow-model answers the model and its fallback and rejects unknown fields (FMS-2)", async () => {
    const body = { settings: { flow_model: "Nano Banana 3", flow_model_small: "Nano Banana 2.1" }, brief: { size_sensitive: { value: true, source: "ai" } } };
    const ok = await post("/logic/pick-flow-model", body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, model: "Nano Banana 2.1", fallback_model: "Nano Banana 3" });
    expect((await post("/logic/pick-flow-model", { ...body, extra: 1 })).status).toBe(400);
    expect(await (await post("/logic/pick-flow-model", { settings: {}, brief: {} })).json()).toMatchObject({ ok: false, error: { code: "FLOW_MODEL_MISSING" } });
  });

  it("anchor-shots adds the anchor to the shots with a person and rejects unknown fields (ANC-3)", async () => {
    const shots = [
      { shotId: "S1", promptText: "Exact same product, the bag on a table.", referenceImages: ["a.jpg", "b.jpg", "c.jpg"], imagesPerShot: 1 },
      { shotId: "S2", promptText: "Exact same product, young slim Khmer woman, fair warm skin, chic outfit, alone holding the bag.", referenceImages: ["a.jpg", "b.jpg", "c.jpg"], imagesPerShot: 1 },
    ];
    const ok = await post("/logic/anchor-shots", { shots, scale_anchor_file: "anchor.jpg" });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { ok: boolean; shots: { referenceImages: string[]; promptText: string; imagesPerShot: number }[] };
    expect(body.ok).toBe(true);
    expect(body.shots[0]?.referenceImages).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(body.shots[1]?.referenceImages).toEqual(["a.jpg", "b.jpg", "anchor.jpg"]);
    expect(body.shots[1]?.imagesPerShot).toBe(1);
    expect((await post("/logic/anchor-shots", { shots, scale_anchor_file: null })).status).toBe(200);
    const cleared = (await (await post("/logic/anchor-shots", { shots, scale_anchor_file: null })).json()) as { ok: boolean; shots: { promptText: string }[] };
    expect(cleared.shots[0]?.promptText).toBe(shots[0]?.promptText);
    expect(cleared.shots[1]?.promptText).toMatch(/Bare wrists, no jewelry\.$/);
    const watch = (await (await post("/logic/anchor-shots", { shots, scale_anchor_file: null, product_name: "Đồng hồ nữ" })).json()) as { shots: { promptText: string }[] };
    expect(watch.shots[1]?.promptText).toMatch(/No other jewelry\.$/);
    expect((await post("/logic/anchor-shots", { shots, scale_anchor_file: "anchor.jpg", extra: 1 })).status).toBe(400);
    const deduped = (await (await post("/logic/anchor-shots", { shots, scale_anchor_file: "anchor.jpg", anchor_duplicate_files: ["a.jpg"] })).json()) as { ok: boolean; shots: { referenceImages: string[] }[] };
    expect(deduped.ok).toBe(true);
    expect(deduped.shots[0]?.referenceImages).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    expect(deduped.shots[1]?.referenceImages).toEqual(["b.jpg", "c.jpg", "anchor.jpg"]);
  });

  it("image-settings, next-round and restore-round answer with the round rules", async () => {
    const settings = await post("/logic/image-settings", { max_image_rounds: "2", start_round: 5 });
    expect(await settings.json()).toEqual({ ok: true, settings: { images_per_set: 6, max_image_rounds: 2, quick_reply_images: 6, start_round: 2, scale_anchor: "on" } });
    const bad = await post("/logic/image-settings", { images_per_set: 99 });
    expect(((await bad.json()) as { ok: boolean }).ok).toBe(false);
    const next = await post("/logic/next-round", { round: 1, max_image_rounds: 3, images_per_set: 6, redo: [2], items: [{ image_no: 2, note: "mờ" }] });
    expect(await next.json()).toEqual({ has_more: true, next: { round: 2, redo_images: [2], feedback_text: "Ảnh 2: mờ" } });
    const restore = await post("/logic/restore-round", { start_round: 2, images_per_set: 6, feedback: { redo_images: [3] } });
    expect(await restore.json()).toEqual({ redo_images: [3], feedback_text: "" });
    expect((await post("/logic/next-round", { round: 0 })).status).toBe(400);
    expect(await (await post("/logic/round-note", { round: 2, max_image_rounds: 10 })).json()).toEqual({ note_vi: null });
    expect(((await (await post("/logic/round-note", { round: 4, max_image_rounds: 10 })).json()) as { note_vi: string }).note_vi).toMatch(/Đã 4 vòng/);
    expect((await post("/logic/round-note", { round: 0, max_image_rounds: 10 })).status).toBe(400);
    expect(((await (await post("/logic/round-note", { round: 1, max_image_rounds: 10, images: [{ index: 3, width: 1024, height: 1024 }] })).json()) as { note_vi: string }).note_vi).toContain("Ảnh 3");
    expect((await post("/logic/round-note", { round: 1, max_image_rounds: 10, images: [{ index: 3, width: "x", height: 1 }] })).status).toBe(400);
  });

  it("score-batches plans the scoring batches and refuses a bad body (NOUP-10)", async () => {
    const ok = await post("/logic/score-batches", { reference_bytes: 1_000_000, images: [1, 2, 3, 4, 5, 6].map((index) => ({ index, bytes: 5_500_000 })) });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, batches: [[1, 2, 3], [4, 5, 6]] });
    const tooBig = await post("/logic/score-batches", { reference_bytes: 17_000_000, images: [{ index: 1, bytes: 5_500_000 }] });
    expect(tooBig.status).toBe(200);
    expect(((await tooBig.json()) as { ok: boolean }).ok).toBe(false);
    expect((await post("/logic/score-batches", { reference_bytes: "x", images: [] })).status).toBe(400);
  });

  it("round-context echoes carry, and match-round-files orders the files", async () => {
    const ctx = await post("/logic/round-context", {
      sku: "A0123",
      round: 1,
      keep: [],
      recent_scene_window: 10,
      explore_ratio: 0.3,
      sku_row: { category: "bag" },
      brief: { reference_files: ["a.jpg"], category: "bag", sell_price_usd: 9 },
      skus: [],
      scenes: [{ scene_id: "s1", categories: "all" }],
      carry: { prev_script: null },
    });
    const json = (await ctx.json()) as { ok: boolean; carry: unknown; context: { sanitized_brief: Record<string, unknown> } };
    expect(json.ok).toBe(true);
    expect(json.carry).toEqual({ prev_script: null });
    expect(json.context.sanitized_brief).toEqual({ category: "bag" });
    // IMG-5: a partial redo sends the previous script and the shots made again; the hint names their old scenes.
    const redo = await post("/logic/round-context", {
      sku: "A0123", round: 2, keep: [1], recent_scene_window: 10, explore_ratio: 0.3, sku_row: { category: "bag" },
      brief: { reference_files: ["a.jpg"], category: "bag" }, skus: [], scenes: [{ scene_id: "s1", categories: "all" }],
      prev_script: { scene_id: "s1", shots: [{ shot_no: 2, scene_id: "s1" }] }, redo_shots: [2],
    });
    expect(await redo.json()).toMatchObject({ ok: true, context: { redo_scene_hint: expect.stringContaining("shot 2: s1") } });
    const match = await post("/logic/match-round-files", { sku: "A0123", round: 1, images_per_set: 1, reference_files: ["a.jpg"], generated_by_shot: { "1": "02_images/round_1/image_S1.jpg" }, kept_files: [] });
    expect(await match.json()).toMatchObject({ ok: true, ordered_round_files: ["02_images/round_1/image_S1.jpg"] });
    expect((await post("/logic/round-context", { sku: "A0123" })).status).toBe(400);
  });

  it("check-intake-input and check-round-input answer with the config or a Vietnamese error", async () => {
    const settings = { telegram_chat_id: "1", gemini_model_text: "m", gemini_model_vision: "m", flow_model: "f" };
    const intake = await post("/logic/check-intake-input", { sku: "gm300", settings, sku_row_exists: false, fanpages_json_text: "{}", scenes_csv_text: "" });
    expect(await intake.json()).toMatchObject({ ok: true, config: { sku: "GM300", fanpage_keys: [] } });
    const round = await post("/logic/check-round-input", { sku: "A0123", round: 99, settings, sku_row_exists: true });
    expect(await round.json()).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("Số vòng ảnh") } });
    expect((await post("/logic/check-round-input", { sku: "A0123" })).status).toBe(400);
  });

  it("flow-poll-decision says to wait, to stop with the reason, or hands over the images", async () => {
    const body = { sku: "A0123", round: 1, job_id: "j", shots_to_make: [1], poll_count: 1 };
    expect(await (await post("/logic/flow-poll-decision", { ...body, job: { status: "running" } })).json()).toEqual({ ok: true, done: false, status: "running", poll_count: 1 });
    const done = await post("/logic/flow-poll-decision", { ...body, job: { status: "completed", manifest: { shots: [{ shotId: "S1", status: "completed", files: ["a.jpg"] }] } } });
    expect(await done.json()).toMatchObject({ ok: true, done: true, generated_by_shot: { "1": "a.jpg" } });
    expect(((await (await post("/logic/flow-poll-decision", { ...body, job: { status: "paused" } })).json()) as { ok: boolean }).ok).toBe(false);
    expect((await post("/logic/flow-poll-decision", { sku: "A0123" })).status).toBe(400);
  });

  it("parse-ai-reply reads a relay answer and build-retry-prompt writes the retry prompt", async () => {
    const relay = { statusCode: 200, body: { candidates: [{ content: { parts: [{ text: '{"a":1}' }] }, finishReason: "STOP" }] } };
    const reply = await post("/logic/parse-ai-reply", { relay, sku: "A0123", step: "image_script", try_num: 1 });
    expect(await reply.json()).toMatchObject({ ok: true, payload: { a: 1 }, finish_reason: "STOP" });
    const prompt = await post("/logic/build-retry-prompt", { prompt_base: "B", intro: "I:", errors: [{ code: "X", message_vi: "m" }] });
    expect(await prompt.json()).toEqual({ prompt: "B\n\nI:\n- root [X]: m" });
    expect((await post("/logic/parse-ai-reply", { sku: "A0123" })).status).toBe(400);
  });

  it("parse-feedback returns items and redo, image_count defaults to 6", async () => {
    const res = await post("/logic/parse-feedback", { text: "2,4: tay méo; 4: sai màu nắp" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { items: unknown[]; redo: number[]; errors: unknown[] };
    expect(json.redo).toEqual([2, 4]);
    expect(json.items).toHaveLength(3);
    expect(json.errors).toEqual([]);
  });

  it("parse-feedback reports an out-of-range image with 200 and errors", async () => {
    const res = await post("/logic/parse-feedback", { text: "7: sai", image_count: 6 });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { errors: { code: string }[] };
    expect(json.errors[0]?.code).toBe("IMAGE_NO_OUT_OF_RANGE");
  });

  it("parse-edits accepts colors and refuses sell_price_usd with a Vietnamese message", async () => {
    const ok = (await (await post("/logic/parse-edits", { text: "colors: đen, bạc" })).json()) as { edits: Record<string, string> };
    expect(ok.edits).toEqual({ colors: "đen, bạc" });
    const bad = (await (await post("/logic/parse-edits", { text: "sell_price_usd: 10" })).json()) as { errors: { code: string; message_vi: string }[] };
    expect(bad.errors[0]?.code).toBe("KEY_LOCKED");
    expect(bad.errors[0]?.message_vi).toContain("sell_price_usd");
  });

  it("answers 400 BODY_INVALID for a wrong body shape", async () => {
    const res = await post("/logic/parse-edits", { text: 5 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BODY_INVALID");
  });

  it("parse-product-info returns fields, and errors (200) for a file without a price", async () => {
    const ok = (await (await post("/logic/parse-product-info", { text: "fanpages: koko\nsell_price_usd: 29", fanpage_keys: ["koko"] })).json()) as { fields: Record<string, unknown>; errors: unknown[] };
    expect(ok.errors).toEqual([]);
    expect(ok.fields).toEqual({ fanpages: ["koko"], sell_price_usd: 29 });
    const res = await post("/logic/parse-product-info", { text: "fanpages: koko" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { errors: { code: string }[] }).errors[0]?.code).toBe("PRICE_MISSING");
  });

  it("parse-product-info answers 400 for a wrong body shape", async () => {
    const res = await post("/logic/parse-product-info", { text: "x", fanpage_keys: "koko" });
    expect(res.status).toBe(400);
  });

  it("validate-ai checks the brief schema and merge-brief merges the three sources", async () => {
    const brief = {
      name: "Túi đeo chéo",
      category: "bag",
      colors: ["đen"],
      sizes: [],
      gender: "all",
      age_min: 18,
      age_max: 40,
      selling_points: ["a", "b", "c"],
      material: "da",
      shape: "hộp",
      fragile_details: [],
      reference_images: ["1.jpg", "2.jpg"],
    };
    const ctx = { source_files: ["1.jpg", "2.jpg"] };
    const ok = (await (await post("/logic/validate-ai", { schema: "brief", payload: brief, ...ctx })).json()) as { ok: boolean; errors: unknown[] };
    expect(ok).toEqual({ ok: true, errors: [] });
    const bad = (await (await post("/logic/validate-ai", { schema: "brief", payload: { ...brief, selling_points: ["Giá 5$", "b", "c"] }, ...ctx })).json()) as { ok: boolean; errors: { code: string }[] };
    expect(bad.ok).toBe(false);
    expect(bad.errors[0]?.code).toBe("MONEY_IN_TEXT");
    const unknown = (await (await post("/logic/validate-ai", { schema: "zzz", payload: {} })).json()) as { errors: { code: string }[] };
    expect(unknown.errors[0]?.code).toBe("SCHEMA_UNKNOWN");

    const merged = (await (await post("/logic/merge-brief", { product_info: { sell_price_usd: 9 }, ai_suggestion: brief, user_edits: { colors: "đen, bạc" }, ...ctx })).json()) as { brief: Record<string, { value: unknown; source: string }>; errors: unknown[] };
    expect(merged.errors).toEqual([]);
    expect(merged.brief.colors).toEqual({ value: ["đen", "bạc"], source: "user" });
    expect(merged.brief.name?.source).toBe("ai");
    expect(merged.brief.sell_price_usd).toEqual({ value: 9, source: "user" });
    const withFacts = { ...brief, image_facts: ["Nặng 560 g"] };
    const confirmed = (await (await post("/logic/merge-brief", { ai_suggestion: withFacts, confirm_image_facts: true, ...ctx })).json()) as { brief: Record<string, { value: unknown; source: string }>; errors: unknown[] };
    expect(confirmed.errors).toEqual([]);
    expect(confirmed.brief.image_facts).toEqual({ value: ["Nặng 560 g"], source: "user" });
    expect(confirmed.brief.name?.source).toBe("ai");
    expect((await post("/logic/merge-brief", { ai_suggestion: brief, confirm_image_facts: "yes" })).status).toBe(400);
    expect((await post("/logic/merge-brief", { ai_suggestion: "x" })).status).toBe(400);
    expect((await post("/logic/validate-ai", { payload: {} })).status).toBe(400);
  });

  it("validate-ai accepts script and scores contexts and rejects invalid context fields with 400", async () => {
    const scriptPayload = {
      scene_id: "s1",
      story_vi: "Túi gọn nhẹ đi làm.",
      shots: [{ shot_no: 2, scene_id: "s1", purpose_vi: "Cận cảnh khóa", prompt_en: "Clean bag photo on oak desk", aspect_ratio: "3:4" }],
    };
    const okScript = (
      await (
        await post("/logic/validate-ai", {
          schema: "script",
          payload: scriptPayload,
          candidate_scene_ids: ["s1", "s2"],
          expected_shots: [2],
          flow_mode: "agent",
        })
      ).json()
    ) as { ok: boolean; errors: unknown[] };
    expect(okScript).toEqual({ ok: true, errors: [] });

    const okScores = (
      await (
        await post("/logic/validate-ai", {
          schema: "scores",
          payload: { images: [{ image_no: 1, pass: true, issues: [], confidence: 0.9 }] },
          images_per_set: 1,
        })
      ).json()
    ) as { ok: boolean; errors: unknown[] };
    expect(okScores).toEqual({ ok: true, errors: [] });

    expect((await post("/logic/validate-ai", { schema: "script", payload: scriptPayload, flow_mode: "invalid" })).status).toBe(400);
  });

  it("pick-scenes returns deterministic scene_ids and 400 on malformed body", async () => {
    const scenes = [
      { scene_id: "s1", categories: '["kitchen"]', uses: 5, wins: 4, active: true, id: 1 },
      { scene_id: "s2", categories: ["kitchen"], uses: 0, wins: 0, active: true },
      { scene_id: "s3", categories: ["all"], uses: 0, wins: 0, active: true },
    ];
    const res = await post("/logic/pick-scenes", { category: "kitchen", scenes, recent_scene_ids: [], n: 2, explore_ratio: 0.5, seed: "abc" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { scene_ids: string[] }).scene_ids).toEqual(["s1", "s2"]);
    expect((await post("/logic/pick-scenes", { category: "" })).status).toBe(400);
  });

  it("plan-image-set picks only unused scenes and turns an idea into a hint (IMG-3)", async () => {
    const scenes = ["a", "b", "c"].map((scene_id) => ({ scene_id, categories: ["kitchen"], uses: 0, wins: 0, active: true }));
    const ok = (await (await post("/logic/plan-image-set", { sku: "GF393", category: "kitchen", scenes, used_scene_ids: ["a"], idea: "bãi biển", seed: "x" })).json()) as { ok: boolean; scene_ids: string[]; hint: string };
    expect(ok.ok).toBe(true);
    expect(ok.scene_ids.sort()).toEqual(["b", "c"]);
    expect(ok.hint).toContain("bãi biển");
    // IMG-6: nothing fresh reuses the oldest scenes (a, b, c order), and a later round of set 3 keeps its own scene.
    expect(await (await post("/logic/plan-image-set", { sku: "GF393", category: "kitchen", scenes, used_scene_ids: ["a", "b", "c"], n: 2 })).json()).toMatchObject({ ok: true, reused: true, scene_ids: ["a", "b"] });
    const own = await (await post("/logic/plan-image-set", { sku: "GF393", category: "kitchen", scenes, used_scene_ids: ["a", "b"], used_by_set: [{ set: 2, scene_ids: ["a"] }, { set: 3, scene_ids: ["b"] }], current_set: 3, seed: "x" })).json();
    expect(own).toMatchObject({ ok: true, reused: false });
    expect((own as { scene_ids: string[] }).scene_ids.sort()).toEqual(["b", "c"]);
    expect(await (await post("/logic/plan-image-set", { sku: "GF393", category: "pet", scenes, used_scene_ids: [] })).json()).toMatchObject({ ok: false, error: { code: "NO_FRESH_SCENE" } });
    expect(await (await post("/logic/plan-image-set", { sku: "GF393", category: "kitchen", scenes, used_scene_ids: [], idea: "giảm 30%" })).json()).toMatchObject({ ok: false, error: { code: "IDEA_HAS_NUMBER" } });
    expect((await post("/logic/plan-image-set", { sku: "GF393" })).status).toBe(400);
  });

  it("image-set-start opens task images NN >= 02 from raw Data Table rows, or refuses with a reason (IMG-3, Task 7)", async () => {
    const scenes = ["a", "b", "c"].map((scene_id) => ({ scene_id, categories: '["kitchen"]', uses: null, wins: null, active: true, last_used_at: null, id: 1 }));
    const body = { sku: "gf393", idea: "bãi biển", sku_row: { sku: "GF393", category: "kitchen", scene_ids: '["a"]', status: "launching" }, source_images: 2, used_scene_ids: ["b"], scenes, task_rows: [{ task_id: "GF393-images-01", sku: "GF393", type: "images", run_no: 1, status: "running" }], now: "2026-12-02T10:00:00+07:00", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" };
    const queued = (await (await post("/logic/image-set-start", body)).json()) as Record<string, unknown>;
    expect(queued).toMatchObject({ ok: true, set: 2, task_id: "GF393-images-02", queued: true, scene_ids: ["c"], change: { status: "queued", run_no: 2, input: { set: 2, idea: "bãi biển" } } });
    const started = (await (await post("/logic/image-set-start", { ...body, task_rows: [] })).json()) as Record<string, unknown>;
    expect(started).toMatchObject({ ok: true, queued: false, message_vi: "Bắt đầu bộ ảnh 02 của GF393.", change: { status: "queued" } });
    expect(await (await post("/logic/image-set-start", { ...body, sku_row: null })).json()).toMatchObject({ ok: false, error: { code: "SKU_NOT_FOUND" } });
    expect((await post("/logic/image-set-start", { ...body, source_images: -1 })).status).toBe(400);
    expect((await post("/logic/image-set-start", { sku: "GF393" })).status).toBe(400);
  });

  it("post-start opens task write NN >= 02 or refuses with a reason (TXT-3, Task 8)", async () => {
    const body = { sku: "gf393", idea: "quà tặng", sku_row: { sku: "GF393", status: "launching" }, has_brief: true, task_rows: [{ task_id: "GF393-write-01", sku: "GF393", type: "write", run_no: 1, status: "running" }], now: "2026-12-02T10:00:00+07:00", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" };
    expect(await (await post("/logic/post-start", body)).json()).toMatchObject({ ok: true, post: 2, task_id: "GF393-write-02", queued: true, change: { type: "write", status: "queued", run_no: 2, input: { post: 2, idea: "quà tặng" } } });
    expect(await (await post("/logic/post-start", { ...body, has_brief: false })).json()).toMatchObject({ ok: false, error: { code: "BRIEF_MISSING" } });
    expect((await post("/logic/post-start", { ...body, has_brief: "yes" })).status).toBe(400);
    expect((await post("/logic/post-start", { sku: "GF393" })).status).toBe(400);
  });

  it("check-content-input, drafts-context and check-khmer-input take the post, its idea and the task rows (TXT-3, Task 8)", async () => {
    const settings = { telegram_chat_id: "77", gemini_model_text: "gemini-x" };
    const fanpages_json_text = JSON.stringify({ golden_home: { display_name: "Golden Home" } });
    const brief = { name: { value: "Túi", source: "ai" }, sell_price_usd: { value: 29, source: "user" } };
    const sku_row = { sku: "GF393", status: "launching", fanpages: '["golden_home"]' };
    const task_rows = [{ task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, status: "running" }];
    const content = await (await post("/logic/check-content-input", { sku: "GF393", settings, sku_row, brief, fanpages_json_text, post: 2, idea: "quà", task_rows })).json();
    expect(content).toMatchObject({ ok: true, config: { post_run: { post: 2, approval_stage: "content_post_02", idea: "quà" } } });
    const khmer = await (await post("/logic/check-khmer-input", { sku: "GF393", settings, sku_row, brief, fanpages_json_text, post: 2, task_rows })).json();
    expect(khmer).toMatchObject({ ok: true, config: { post_run: { post: 2, task_id: "GF393-write-02" } } });
    expect((await post("/logic/check-content-input", { sku: "GF393", settings, sku_row, brief, fanpages_json_text, post: 0 })).status).toBe(400);
    const context = (await (
      await post("/logic/drafts-context", { sku: "GF393", types: ["aida_curiosity"], brief, fanpages: ["golden_home"], history: [], feedback: [{ sku: "GF393", stage: "content_post_02", round: 1, text: "vui hơn" }], post: 2, idea: "quà" })
    ).json()) as { feedback_text: string; variables: { feedback: string } };
    expect(context.feedback_text).toBe("Vòng 1: vui hơn");
    expect(context.variables.feedback).toBe("Vòng 1: vui hơn");
  });

  it("video-targets, video-buttons and schedule-choice drive video_watch (P5 Task 4)", async () => {
    const targets = (await (await post("/logic/video-targets", { source: "schedule", rows: [{ sku: "GF393", status: "waiting_video" }], open_approvals: [] })).json()) as { targets: string[] };
    expect(targets.targets).toEqual(["GF393"]);
    expect((await post("/logic/video-targets", { source: "later", rows: [], open_approvals: [] })).status).toBe(400);
    const buttons = (await (await post("/logic/video-buttons", { files: [{ name: "a.mp4" }] })).json()) as { buttons: unknown[] };
    expect(buttons.buttons).toEqual([{ label: "1. a.mp4", choice: "v1" }]);
    const choice = (await (
      await post("/logic/schedule-choice", { sku: "GF393", fanpages: ["steelman"], video_name: "a.mp4", price: 11, now: "2026-11-26T10:07:00+07:00", slots: [] })
    ).json()) as { ok: boolean; buttons: unknown[] };
    expect(choice.ok).toBe(true);
    expect(choice.buttons).toHaveLength(2);
    const campRow = { slot_at: "2026-11-26T10:09:00+07:00", sku: "H013", fanpage: "koko", state: "reserved", kind: "ads" };
    const besideCamp = (await (
      await post("/logic/schedule-choice", { sku: "GF393", fanpages: ["steelman"], video_name: "a.mp4", price: 11, now: "2026-11-26T10:07:00+07:00", slots: [campRow] })
    ).json()) as { text_vi: string };
    expect(besideCamp.text_vi).toContain("Bài đăng ngay: 10:09 ngày 26/11 (steelman)");
    expect(await (await post("/logic/camp-schedule", { choice: "next" })).json()).toMatchObject({ ok: true, camp_schedule: "tomorrow" });
    expect((await post("/logic/camp-schedule", {})).status).toBe(400);
  });

  it("ad-names and check-budget answer the AD-1 names and the budget cap; 400 on a bad body (ADS-1)", async () => {
    const names = { sku: "H0382", page_code: "STEELMAN", now: "2026-12-03T10:00:00+07:00", video_file: "video/01.mp4" };
    expect(await (await post("/logic/ad-names", names)).json()).toEqual({ ok: true, campaign: "H0382 | STEELMAN | Mess", adset: "H0382 | STEELMAN | 031226 | 01", ad: "H0382 | STEELMAN | 031226 | 01", message_template: "H0382" });
    expect(await (await post("/logic/ad-names", { ...names, video_file: "" })).json()).toMatchObject({ ok: false, error: { code: "ADS_VIDEO_MISSING" } });
    expect((await post("/logic/ad-names", { ...names, extra: 1 })).status).toBe(400);
    expect(await (await post("/logic/check-budget", { budget_vnd: "222222", cap_vnd: 300000 })).json()).toEqual({ ok: true, budget_vnd: 222222, cap_vnd: 300000 });
    expect(await (await post("/logic/check-budget", { budget_vnd: 222222, cap_vnd: "" })).json()).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING" } });
    expect((await post("/logic/check-budget", { budget_vnd: [1], cap_vnd: 1 })).status).toBe(400);
    const plan = {
      sku: "H0382",
      page: { page_code: "STEELMAN", facebook_page_id: "1001", ad_account_id: "2002", display_name: "SteelMan" },
      post_id: "122136280593468083",
      video_file: "video/01.mp4",
      now: "2026-12-03T10:00:00+07:00",
      brief: { gender: "female", age_min: 20 },
      settings: { budget_vnd_default: "222222", budget_vnd_cap: "300000", age_min_default: "18", age_max_default: "40" },
    };
    expect(await (await post("/logic/ad-plan", plan)).json()).toMatchObject({ ok: true, ad_account: "act_2002", adset: { daily_budget: 222222, targeting: { age_min: 18, age_max: 40 } }, creative: { object_story_id: "1001_122136280593468083" } });
    expect(await (await post("/logic/ad-plan", { ...plan, post_id: "2202886183639873_1" })).json()).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
    expect((await post("/logic/ad-plan", { ...plan, extra: 1 })).status).toBe(400);
    expect((await post("/logic/schedule-choice", { sku: "GF393", fanpages: [], video_name: "a.mp4", now: "x", slots: [] })).status).toBe(400);
  });

  it("ad-step looks a camp up by exact name before creating it, never on a dry run; 400 on a bad body (ADS-1, P6 Task 9)", async () => {
    const step = { sku: "H0382", fanpage: "steelman", action: "campaign", name: "H0382 | STEELMAN | Mess", rows: [], dry_run: false };
    expect(await (await post("/logic/ad-step", step)).json()).toMatchObject({ ok: true, key: "H0382:steelman:campaign", decision: "lookup", record: null });
    const found = [{ id: "c1", name: "H0382 | STEELMAN | Mess", effective_status: "ACTIVE", objective: "OUTCOME_ENGAGEMENT" }];
    expect(await (await post("/logic/ad-step", { ...step, found })).json()).toMatchObject({ decision: "reuse", external_id: "c1", record: { state: "done", external_id: "c1" } });
    expect(await (await post("/logic/ad-step", { ...step, found: [{ ...found[0], effective_status: "ARCHIVED" }] })).json()).toMatchObject({ ok: false, error: { code: "ADS_CAMPAIGN_ARCHIVED" } });
    expect(await (await post("/logic/ad-step", { ...step, dry_run: "true" })).json()).toMatchObject({ decision: "dry_run", external_id: "DRY_RUN" });
    const adset = { ...step, action: "adset", run: 2, name: "H0382 | STEELMAN | 031226 | 01" };
    expect(await (await post("/logic/ad-step", adset)).json()).toMatchObject({ key: "H0382:steelman:adset:02", decision: "create" });
    expect((await post("/logic/ad-step", { ...step, extra: 1 })).status).toBe(400);
    expect((await post("/logic/ad-step", { ...step, dry_run: undefined })).status).toBe(400);
    expect((await post("/logic/ad-step", { ...step, found: [{ name: "x" }] })).status).toBe(400);
    expect((await post("/logic/ad-step", { ...step, run: 1.5 })).status).toBe(400);
  });

  it("ad-meta-reply reads one Meta answer of a camp step and ad-dry-run shapes the dry-run file; 400 on a bad body (P6 Task 10)", async () => {
    const check = { op: "post_check", attempt: 1, stage: "meta", relay: { statusCode: 200, body: { id: "1001_7", is_eligible_for_promotion: false } } };
    expect(await (await post("/logic/ad-meta-reply", check)).json()).toMatchObject({ ok: true, next: "wait", attempt: 2, wait_seconds: 60 });
    const list = { op: "list", action: "campaign", page: 0, found: [], stage: "meta", relay: { statusCode: 200, body: { data: [{ id: "c1", name: "n" }], paging: { after: "Q", has_next: true } } } };
    expect(await (await post("/logic/ad-meta-reply", list)).json()).toMatchObject({ ok: true, next: "more", after: "Q", found: [{ id: "c1", name: "n", effective_status: null }] });
    const create = { op: "create", action: "message_template", stage: "meta", relay: { statusCode: 200, body: { flow_id: "55" } } };
    expect(await (await post("/logic/ad-meta-reply", create)).json()).toEqual({ ok: true, op: "create", external_id: "55" });
    expect((await post("/logic/ad-meta-reply", { ...create, op: "delete" })).status).toBe(400);
    expect((await post("/logic/ad-meta-reply", { ...create, extra: 1 })).status).toBe(400);
    const plan = await (
      await post("/logic/ad-plan", {
        sku: "H0382",
        page: { page_code: "STEELMAN", facebook_page_id: "1001", ad_account_id: "2002" },
        post_id: "122136280593468083",
        video_file: "video/01.mp4",
        now: "2026-12-03T10:00:00+07:00",
        settings: { budget_vnd_default: "222222", budget_vnd_cap: "300000", age_min_default: "18", age_max_default: "40" },
      })
    ).json();
    const steps = [{ action: "campaign", key: "H0382:steelman:campaign", decision: "dry_run", name: "H0382 | STEELMAN | Mess", external_id: "DRY_RUN" }];
    const dry = { sku: "H0382", fanpage: "steelman", run: 1, now: "2026-12-03T03:00:00Z", plan, steps };
    expect(await (await post("/logic/ad-dry-run", dry)).json()).toMatchObject({ ok: true, path: "04_launch/dry_run_20261203_100000_ads_01.json", content: { steps: [{ action: "campaign", request: { url: "https://graph.facebook.com/v27.0/act_2002/campaigns" } }] } });
    expect((await post("/logic/ad-dry-run", { ...dry, run: "1" })).status).toBe(400);
  });

  it("ad-plan takes a video id, ad-meta-reply reads its post id, ads-finish closes the ads task; 400 on a bad body (P6 Task 11)", async () => {
    const plan = {
      sku: "H0382",
      page: { page_code: "STEELMAN", facebook_page_id: "1001", ad_account_id: "2002" },
      video_id: "2202886183639873",
      video_file: "video/01.mp4",
      now: "2026-12-03T10:00:00+07:00",
      settings: { budget_vnd_default: "222222", budget_vnd_cap: "300000", age_min_default: "18", age_max_default: "40" },
    };
    expect(await (await post("/logic/ad-plan", plan)).json()).toMatchObject({ ok: true, creative: { object_story_id: null }, post_lookup: { video_id: "2202886183639873" } });
    expect(await (await post("/logic/ad-plan", { ...plan, post_id: "1001_5" })).json()).toMatchObject({ ok: false, error: { code: "ADS_POST_REF_AMBIGUOUS" } });
    const read = { op: "post_id", page_id: "1001", video_id: "2202886183639873", stage: "meta", relay: { statusCode: 200, body: { id: "2202886183639873", post_id: "122136280593468083" } } };
    expect(await (await post("/logic/ad-meta-reply", read)).json()).toMatchObject({ ok: true, op: "post_id", post_id: "1001_122136280593468083" });
    expect((await post("/logic/ad-meta-reply", { ...read, page_id: 1001 })).status).toBe(400);
    const finish = {
      sku: "H0382",
      fanpage: "steelman",
      run: 1,
      dry_run: false,
      now: "2026-12-03T03:00:00Z",
      names: { campaign: "H0382 | STEELMAN | Mess", adset: "H0382 | STEELMAN | 031226 | 01" },
      budget_vnd: 222222,
      ids: { message_template: "55", campaign: "1", adset: "2", ad: "3" },
      sku_row: { status: "launching", launched_at: null, id: 7 },
    };
    expect(await (await post("/logic/ads-finish", finish)).json()).toMatchObject({ ok: true, update_sku: true, sku_status: "live", task_change: { type: "ads", status: "done" } });
    expect(await (await post("/logic/ads-finish", { ...finish, dry_run: "true", dry_run_path: "04_launch/x.json" })).json()).toMatchObject({ ok: true, update_sku: false });
    expect((await post("/logic/ads-finish", { ...finish, extra: 1 })).status).toBe(400);
    expect((await post("/logic/ads-finish", { ...finish, budget_vnd: "222222" })).status).toBe(400);
  });

  it("pick-video answers the video decision of a SKU (VID-1)", async () => {
    const one = { name: "a.mp4", path: "video/a.mp4", bytes: 1 };
    const res = (await (await post("/logic/pick-video", { sku: "GF393", video: [one], source: [] })).json()) as { decision: string; file: unknown };
    expect(res).toMatchObject({ decision: "use", file: one });
    expect((await post("/logic/pick-video", { sku: "GF393", video: [{ name: "a" }], source: [] })).status).toBe(400);
  });

  it("plan-slots reserves the next-day camp slots of a SKU and 400 on a bad body (SCH-1, ADS-1)", async () => {
    const body = { mode: "next_day", kind: "ads", sku: "GF393", fanpages: ["golden_home", "homehub"], now: "2026-11-26T15:00:00Z", slots: [], settings: { start_time: "00:05", interval_min: "15" } };
    const ok = await post("/logic/plan-slots", body);
    expect(ok.status).toBe(200);
    expect(await (await post("/logic/plan-slots", { ...body, kind: undefined })).json()).toMatchObject({ ok: false, error: { code: "SCHEDULE_POST_NEXT_DAY_REMOVED" } });
    expect((await post("/logic/plan-slots", { ...body, kind: "story" })).status).toBe(400);
    const res = (await ok.json()) as { ok: boolean; slots: { slot_at: string }[]; message_vi: string };
    expect(res.ok).toBe(true);
    expect(res.slots.map((slot) => slot.slot_at)).toEqual(["2026-11-27T00:05:00+07:00", "2026-11-27T00:20:00+07:00"]);
    const badSetting = (await (await post("/logic/plan-slots", { ...body, settings: { start_time: "99:00" } })).json()) as { ok: boolean; error: { code: string } };
    expect(badSetting).toMatchObject({ ok: false, error: { code: "SCHEDULE_START_TIME_INVALID" } });
    expect((await post("/logic/plan-slots", { ...body, mode: "later" })).status).toBe(400);
    expect((await post("/logic/plan-slots", { ...body, slots: [{ slot_at: "x", sku: "A", fanpage: "b", state: "reserved" }] })).status).toBe(400);
  });

  it("due-slots answers the slot to post now with catch-up spacing (SCH-1)", async () => {
    const slots = [
      { slot_at: "2026-11-27T00:05:00+07:00", sku: "A001", fanpage: "golden_home", state: "reserved", id: 1, kind: "ads" },
      { slot_at: "2026-11-27T00:20:00+07:00", sku: "B002", fanpage: "golden_home", state: "reserved", id: 2, kind: "ads" },
    ];
    const ok = await post("/logic/due-slots", { now: "2026-11-27T01:00:00+07:00", slots, settings: { interval_min: 15 } });
    expect(ok.status).toBe(200);
    const res = (await ok.json()) as { ok: boolean; due: { sku: string; late: boolean; late_minutes: number }[]; next_slot_at: string };
    expect(res).toMatchObject({ ok: true, due: [{ sku: "A001", late: true, late_minutes: 55 }], next_slot_at: "2026-11-27T01:15:00+07:00" });
    expect((await post("/logic/due-slots", { now: "2026-11-27T01:00:00+07:00", slots: [{ ...slots[0], state: "posted" }] })).status).toBe(400);
    const dry = [{ ...slots[0], state: "dry_run", used_at: "2026-11-27T00:05:00+07:00" }];
    expect(await (await post("/logic/due-slots", { now: "2026-11-27T01:00:00+07:00", slots: dry })).json()).toMatchObject({ ok: true, due: [] });
    expect(await (await post("/logic/due-slots", { now: "2026-11-27T01:00:00+07:00", slots: dry, dry_run: "false" })).json()).toMatchObject({ ok: true, due: [{ sku: "A001", late: true }] });
    expect((await post("/logic/due-slots", { now: "2026-11-27T01:00:00+07:00", slots: dry, dry_run: "maybe" })).status).toBe(400);
    const plan = await post("/logic/plan-slots", { mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home"], now: "2026-11-26T22:00:00+07:00", slots: dry });
    expect(await plan.json()).toMatchObject({ ok: true, slots: [{ already_reserved: true }] });
  });

  it("due-slots and plan-slots keep the camp queue apart from the post queue (ADS-1, P6 Task 6)", async () => {
    const now = "2026-11-27T10:00:00+07:00";
    const slots = [
      { slot_at: now, sku: "A001", fanpage: "golden_home", state: "reserved", id: 1, kind: "ads" },
      { slot_at: now, sku: "B002", fanpage: "golden_home", state: "reserved", id: 2, kind: "" },
    ];
    const both = await post("/logic/due-slots", { now, slots });
    expect(await both.json()).toMatchObject({ ok: true, due: [{ kind: "post", sku: "B002" }, { kind: "ads", sku: "A001" }], next_slot_at: null });
    const camps = await post("/logic/due-slots", { now, slots, kind: "ads" });
    expect(await camps.json()).toEqual({ ok: true, due: [expect.objectContaining({ kind: "ads", sku: "A001" })], next_slot_at: null });
    expect((await post("/logic/due-slots", { now, slots, kind: "story" })).status).toBe(400);
    expect((await post("/logic/due-slots", { now, slots: [{ ...slots[0], kind: 3 }] })).status).toBe(400);
    expect(await (await post("/logic/due-slots", { now, slots: [{ ...slots[0], kind: "story" }] })).json()).toMatchObject({ ok: false, error: { code: "SCHEDULE_SLOT_KIND_INVALID" } });
    const plan = await post("/logic/plan-slots", { mode: "now", kind: "ads", sku: "C003", fanpages: ["golden_home"], now: "2026-11-27T09:59:00+07:00", slots: [slots[1]] });
    expect(await plan.json()).toMatchObject({ ok: true, slots: [{ slot_at: now, already_reserved: false }] });
  });

  it("decide-outbound answers create, skip and lookup by the dedupe rules (LCH-1)", async () => {
    const body = { sku: "gf393", fanpage: "Golden_Home", action: "post", rows: [], dry_run: false };
    const created = await post("/logic/decide-outbound", body);
    expect(created.status).toBe(200);
    expect(await created.json()).toMatchObject({
      ok: true,
      // No row yet: a post is written under its run key (LCH-2, run 01 by default).
      key: "GF393:golden_home:post:01",
      decision: "create",
      external_id: null,
      record: { idempotency_key: "GF393:golden_home:post:01", state: "started", external_id: "" },
    });
    const done = { id: 7, idempotency_key: "GF393:golden_home:post", state: "done", external_id: "post_1", updated_at: "2026-11-27T00:06:00+07:00" };
    const skipped = (await (await post("/logic/decide-outbound", { ...body, rows: [done] })).json()) as { decision: string; external_id: string; row: { id: number } };
    expect(skipped).toMatchObject({ decision: "skip", external_id: "post_1", row: { id: 7 } });
    const started = { idempotency_key: "GF393:golden_home:post", state: "started", external_id: null };
    expect(await (await post("/logic/decide-outbound", { ...body, rows: [started] })).json()).toMatchObject({ decision: "lookup" });
    const dry = await (await post("/logic/decide-outbound", { ...body, dry_run: "true" })).json();
    expect(dry).toMatchObject({ decision: "create", external_id: "DRY_RUN", dry_run: true, record: { state: "done", external_id: "DRY_RUN" } });
    const seq = await (await post("/logic/decide-outbound", { ...body, action: "adset", seq: 2 })).json();
    expect(seq).toMatchObject({ key: "GF393:golden_home:adset:02" });
  });

  it("decide-outbound answers an issue for a bad action and 400 on a bad body", async () => {
    const body = { sku: "GF393", fanpage: "golden_home", action: "boost", rows: [], dry_run: false };
    const bad = await post("/logic/decide-outbound", body);
    expect(bad.status).toBe(200);
    expect(await bad.json()).toMatchObject({ ok: false, error: { code: "OUTBOUND_ACTION_INVALID" } });
    expect((await post("/logic/decide-outbound", { ...body, action: "post", dry_run: undefined })).status).toBe(400);
    expect((await post("/logic/decide-outbound", { ...body, action: "post", dry_run: "yes" })).status).toBe(400);
    expect((await post("/logic/decide-outbound", { ...body, action: "post", extra: 1 })).status).toBe(400);
    expect((await post("/logic/decide-outbound", { ...body, action: "post", rows: "x" })).status).toBe(400);
    expect((await post("/logic/decide-outbound", { ...body, action: "post", sku_pattern: "([" })).status).toBe(400);
  });

  it("check-user-post blocks money, a link and a shop name, only warns about the frame, and 400 on a bad body", async () => {
    const good = "📻 Góc phòng bỗng trầm ấm hẳn lên với chiếc loa kèn cổ điển.\n🎶 Núm vặn vàng xoay nhẹ, tiếng nhạc cất lên trong trẻo cả buổi tối.\n🪵 Thân gỗ giả vân đẹp, đặt kệ nào cũng thành điểm nhấn.\n📩 Nhắn em để xem loa kèn phát nhạc thật nhé!";
    const base = { sku: "H0422", fanpages: ["homehub"], history: [], shop_names: ["Nhà Xinh"] };
    const ok = (await (await post("/logic/check-user-post", { ...base, text: `${good}\n
(H0422)` })).json()) as { ok: boolean; text_vi: string; warnings: unknown[] };
    expect(ok).toMatchObject({ ok: true, text_vi: good, warnings: [] });
    const frame = (await (await post("/logic/check-user-post", { ...base, text: "Ngắn quá." })).json()) as { ok: boolean; warnings: { code: string }[] };
    expect(frame.ok).toBe(true);
    expect(frame.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining(["POST_TOO_SHORT", "TOO_FEW_LINES"]));
    const blocked = (await (await post("/logic/check-user-post", { ...base, text: `${good}\nGiá $29 tại shop.com của Nhà Xinh` })).json()) as { ok: boolean; errors: { code: string; action_vi: string }[] };
    expect(blocked.ok).toBe(false);
    expect(blocked.errors.map((error) => error.code)).toEqual(expect.arrayContaining(["MONEY_IN_POST", "LINK_IN_POST", "SHOP_NAME_IN_POST"]));
    expect((await post("/logic/check-user-post", { sku: "H0422" })).status).toBe(400);
    expect((await post("/logic/check-user-post", { ...base, text: "x", extra: 1 })).status).toBe(400);
  });

  it("check-post answers the problems of a draft and 400 on a bad body", async () => {
    const ok = await post("/logic/check-post", { text_vi: SHORT_POST.replace("nhé!", "nhé! Chỉ còn 50 suất."), promo: "Chỉ còn 50 suất" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, errors: [], warnings: [] });
    const bad = (await (await post("/logic/check-post", { text_vi: SHORT_POST.replace("nhé!", "nhé! Giá $29."), promo: null })).json()) as { ok: boolean; errors: { code: string }[] };
    expect(bad.ok).toBe(false);
    expect(bad.errors.map((error) => error.code)).toEqual(["MONEY_IN_POST"]);
    // A cliche is advisory (TXT-5): the draft passes and the cliche comes back as a warning.
    const cliche = await (await post("/logic/check-post", { text_vi: SHORT_POST.replace("nhé!", "nhé! Phong cách đẳng cấp.") })).json();
    expect(cliche).toMatchObject({ ok: true, errors: [], warnings: [{ code: "CLICHE_IN_POST" }] });
    expect((await post("/logic/check-post", { text: "x" })).status).toBe(400);
  });

  it("check-opening finds a duplicate of the same fanpage inside the window", async () => {
    const history = [
      { fanpage: "golden_home", opening_line: "Bạn đã từng mệt mỏi?", posted_at: "2026-11-01T00:00:00Z" },
      { fanpage: "golden_home", opening_line: "Câu rất cũ", posted_at: "2026-08-01T00:00:00Z" },
    ];
    const now = "2026-11-25T00:00:00Z";
    const dup = (await (await post("/logic/check-opening", { opening_line: "bạn đã từng MỆT MỎI", fanpage: "golden_home", history, now })).json()) as { duplicate: boolean; match: unknown; errors: { code: string }[] };
    expect(dup.duplicate).toBe(true);
    expect(dup.match).toEqual(history[0]);
    expect(dup.errors[0]?.code).toBe("OPENING_DUPLICATE");
    const old = await (await post("/logic/check-opening", { opening_line: "Câu rất cũ", fanpage: "golden_home", history, now })).json();
    expect(old).toEqual({ duplicate: false, match: null, errors: [] });
    const wide = (await (await post("/logic/check-opening", { opening_line: "Câu rất cũ", fanpage: "golden_home", history, now, days: 120 })).json()) as { duplicate: boolean };
    expect(wide.duplicate).toBe(true);
    expect((await post("/logic/check-opening", { opening_line: "x", fanpage: "golden_home", history, now: "hôm qua" })).status).toBe(400);
    expect((await post("/logic/check-opening", { opening_line: "x", fanpage: "golden_home", history, days: 0 })).status).toBe(400);
  });

  it("pick-post-types returns three types and validate-ai checks drafts against them", async () => {
    const picked = (await (await post("/logic/pick-post-types", { promo: "Giảm 30% cho 50 khách đầu tiên", restock: "yes", seed: "GM300:1" })).json()) as { types: string[]; available: string[] };
    expect(picked.types).toHaveLength(3);
    expect([...picked.types].sort()).toEqual(["aida_curiosity", "aida_pain", "aida_result"]);
    const text = "Mở đầu bài viết. Thân bài.";
    const drafts = { drafts: picked.types.map((type) => ({ type, text_vi: text, opening_line: "Mở đầu bài viết." })) };
    const valid = await (await post("/logic/validate-ai", { schema: "drafts", payload: drafts, allowed_types: picked.types })).json();
    expect(valid).toEqual({ ok: true, errors: [] });
    const notAllowed = (await (await post("/logic/validate-ai", { schema: "drafts", payload: drafts, allowed_types: ["aida_curiosity", "aida_pain"] })).json()) as { ok: boolean };
    expect(notAllowed.ok).toBe(false);
    expect((await post("/logic/validate-ai", { schema: "drafts", payload: drafts, allowed_types: ["customer_story"] })).status).toBe(400);
    expect((await post("/logic/pick-post-types", { restock: 5 })).status).toBe(400);
  });

  it("fill-templates fills the placeholders, reports the unfilled ones and 400 on a bad body", async () => {
    const texts = { intro_km: "សួស្តី #{FULL_NAME}!", offer_km: "{PROMO}\nតម្លៃ {PRICE}" };
    const full = await post("/logic/fill-templates", { texts, values: { PRICE: "29", PROMO: "បញ្ចុះ 30%" } });
    expect(full.status).toBe(200);
    expect(await full.json()).toEqual({
      ok: true,
      filled: { intro_km: "សួស្តី #{FULL_NAME}!", offer_km: "បញ្ចុះ 30%\nតម្លៃ $29" },
      unfilled_placeholders: [],
      errors: [],
    });
    const partial = (await (await post("/logic/fill-templates", { texts: { ...texts, offer_km: `{POLICY}\n${texts.offer_km}` }, values: { PRICE: 29 } })).json()) as {
      ok: boolean;
      unfilled_placeholders: unknown[];
    };
    expect(partial.ok).toBe(false);
    expect(partial.unfilled_placeholders).toEqual([
      { text: "offer_km", placeholder: "{POLICY}" },
      { text: "offer_km", placeholder: "{PROMO}" },
    ]);
    expect((await post("/logic/fill-templates", { texts, values: {} })).status).toBe(400);
    expect((await post("/logic/fill-templates", { texts, values: { PRICE: 29, SHOP: "កូកូ" } })).status).toBe(400);
    expect((await post("/logic/fill-templates", { texts, values: { PRICE: 29, POLICY: "ប្តូរ ៧ ថ្ងៃ" } })).status).toBe(400);
    expect((await post("/logic/fill-templates", { texts: { a: 5 }, values: { PRICE: 29 } })).status).toBe(400);
  });

  it("check-khmer answers the problems of the final Khmer texts and 400 on a bad body", async () => {
    const texts = {
      post_km: "កាបូបស្អាត។\n\n(GF393)",
      intro_km: "សួស្តី #{FULL_NAME}!",
      offer_km: "ធានាគុណភាព\nបញ្ចុះ ៣០%\nតម្លៃ $29",
      promo_km: "បញ្ចុះ ៣០%",
    };
    const body = { texts, sku: "GF393", price: 29, allowed_numbers: ["Giảm 30%"] };
    const ok = await post("/logic/check-khmer", body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, errors: [] });
    const bad = (await (await post("/logic/check-khmer", { ...body, texts: { ...texts, post_km: "កាបូប sản phẩm 49" } })).json()) as { ok: boolean; errors: { code: string; text: string }[] };
    expect(bad.ok).toBe(false);
    expect(bad.errors.map((error) => `${error.code}@${error.text}`)).toEqual([
      "KHMER_VIETNAMESE_LEFT@post_km",
      "KHMER_SKU_SUFFIX_MISSING@post_km",
    ]);
    expect((await post("/logic/check-khmer", { texts, sku: "GF393", allowed_numbers: [] })).status).toBe(400);
    expect((await post("/logic/check-khmer", { ...body, shop_name_km: "កូកូ" })).status).toBe(400);
    expect((await post("/logic/check-khmer", { ...body, expect_policy_km: "ប្តូរ ៧ ថ្ងៃ" })).status).toBe(400);
  });

  it("append-sku ends a post with (SKU), refuses a bad SKU and 400 on a bad body", async () => {
    const ok = await post("/logic/append-sku", { text: "កាបូបស្អាត។ ", sku: "GF393" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true, text: "កាបូបស្អាត។\n\n(GF393)", errors: [] });
    const again = await (await post("/logic/append-sku", { text: "កាបូបស្អាត។\n\n(GF393)", sku: "GF393" })).json();
    expect(again).toEqual({ ok: true, text: "កាបូបស្អាត។\n\n(GF393)", errors: [] });
    const bad = (await (await post("/logic/append-sku", { text: "Túi.", sku: "gf393" })).json()) as { ok: boolean; errors: { code: string }[] };
    expect(bad.ok).toBe(false);
    expect(bad.errors.map((error) => error.code)).toEqual(["SKU_INVALID"]);
    const custom = await (await post("/logic/append-sku", { text: "Túi.", sku: "gf-393", sku_pattern: "^[a-z]{2}-\\d{3}$" })).json();
    expect(custom).toEqual({ ok: true, text: "Túi.\n\n(gf-393)", errors: [] });
    expect((await post("/logic/append-sku", { text: "Túi.", sku: "GF393", sku_pattern: "([" })).status).toBe(400);
    expect((await post("/logic/append-sku", { text: "Túi." })).status).toBe(400);
    expect((await post("/logic/append-sku", { text: "Túi.", sku: "GF393", extra: 1 })).status).toBe(400);
  });

  it("validate-ai checks quick_replies and translation with their context", async () => {
    const quick = { intro_vi: "Chào #{FULL_NAME}! Túi da mềm, được kiểm hàng trước khi thanh toán.", offer_vi: "{PROMO}\nGiá {PRICE}. Chị chọn màu nào?" };
    expect(await (await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, has_promo: true })).json()).toEqual({ ok: true, errors: [] });
    const noPromo = (await (await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, has_promo: false })).json()) as { ok: boolean };
    expect(noPromo.ok).toBe(false);
    expect((await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, has_policy: false, has_promo: true })).status).toBe(400);
    const source_vi = { post_vi: "Túi da mềm.", intro_vi: quick.intro_vi, offer_vi: quick.offer_vi, promo_vi: "Giảm 30%" };
    const translation = { post_km: "កាបូប។", intro_km: "សួស្តី #{FULL_NAME}!", offer_km: "{PROMO}\nតម្លៃ {PRICE}។", promo_km: "បញ្ចុះ 30%" };
    expect(await (await post("/logic/validate-ai", { schema: "translation", payload: translation, source_vi, has_promo: true })).json()).toEqual({ ok: true, errors: [] });
    const moved = (await (await post("/logic/validate-ai", { schema: "translation", payload: { ...translation, post_km: "កាបូប {SHOP}។" }, source_vi, has_promo: true })).json()) as { ok: boolean };
    expect(moved.ok).toBe(false);
    expect((await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, has_promo: "yes" })).status).toBe(400);
  });

  it("validate-ai takes the allowed_numbers of the quick replies (confirmed image facts, TXT-2 amend 2026-12-11)", async () => {
    const quick = { intro_vi: "Chào #{FULL_NAME}! Loa pin 18650 nghe cả ngày, được kiểm hàng trước khi thanh toán.", offer_vi: "Giá {PRICE}. Chị chốt nhé?" };
    const allowed = await (await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, allowed_numbers: ["Pin 18650"] })).json();
    expect(allowed).toEqual({ ok: true, errors: [] });
    const without = (await (await post("/logic/validate-ai", { schema: "quick_replies", payload: quick })).json()) as { ok: boolean; errors: { code: string }[] };
    expect(without.errors.map((error) => error.code)).toEqual(["DIGIT_IN_QUICK_REPLY"]);
    expect((await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, allowed_numbers: "18650" })).status).toBe(400);
    expect((await post("/logic/validate-ai", { schema: "quick_replies", payload: quick, allowed_numbers: [18650] })).status).toBe(400);
  });

  it("drafts-context lists the numbers of the confirmed image facts as allowed_numbers", async () => {
    const brief = { name: { value: "Loa", source: "ai" }, image_facts: { value: ["Pin 18650"], source: "user" }, image_fact_sources: { value: ["描述图_05.jpeg"], source: "user" } };
    const body = { sku: "H0422", types: ["aida_result"], brief, promo: null, fanpages: ["homehub"], history: [], days: 60, feedback: [] };
    const res = (await (await post("/logic/drafts-context", body)).json()) as { allowed_numbers: string[]; allowed_figures: string[]; variables: Record<string, string> };
    expect(res.allowed_figures).toEqual(["pin 18650"]);
    expect(res.allowed_numbers).toEqual([]);
    expect(res.variables.allowed_numbers).toBe("pin 18650");
    expect(JSON.parse(res.variables.brief_json ?? "null")).toEqual({ name: "Loa", image_facts: ["Pin 18650"] });
  });

  it("check-content-input answers the content config or a Vietnamese error, and 400 on a bad body", async () => {
    const body = {
      sku: "gf393",
      start_round: 2,
      settings: { telegram_chat_id: "7", gemini_model_text: "m" },
      sku_row: { sku: "GF393", status: "content", fanpages: '["golden_home"]' },
      brief: { colors: { value: ["đen"], source: "ai" }, sizes: { value: ["S", "M"], source: "ai" }, restock: { value: true, source: "user" } },
      fanpages_json_text: JSON.stringify({ golden_home: { display_name: "Golden Home" } }),
    };
    const ok = (await (await post("/logic/check-content-input", body)).json()) as { ok: boolean; config: Record<string, unknown> };
    expect(ok.ok).toBe(true);
    expect(ok.config).toMatchObject({ sku: "GF393", start_round: 2, max_content_rounds: 3, opening_history_days: 60, fanpages: ["golden_home"], promo: null, restock: true, has_promo: false });
    expect(ok.config).not.toHaveProperty("has_policy");
    // No analysis_images (SKU analysed before INT-2): no write photos, the workflow keeps pick_source (TXT-5).
    expect(ok.config).toMatchObject({ write_max_images: 6, write_images: [], write_max_total_bytes: 14_000_000 });
    const refs = { value: ["a.jpg", "b.jpg"], source: "ai" };
    const analysed = { value: ["a.jpg", "c.jpg", "b.jpg", "d.jpg", "e.jpg", "f.jpg", "g.jpg", "h.jpg"], source: "ai" };
    const photos = (await (await post("/logic/check-content-input", { ...body, brief: { ...body.brief, reference_images: refs, analysis_images: analysed } })).json()) as { config: Record<string, unknown> };
    expect(photos.config.write_images).toEqual(["a.jpg", "b.jpg", "c.jpg", "d.jpg", "e.jpg", "f.jpg"]);
    const three = { ...body, settings: { ...body.settings, write_max_images: "3" }, brief: { ...body.brief, reference_images: refs, analysis_images: analysed } };
    expect(((await (await post("/logic/check-content-input", three)).json()) as { config: Record<string, unknown> }).config.write_images).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
    const blocked = (await (await post("/logic/check-content-input", { ...body, sku_row: { ...body.sku_row, status: "images" } })).json()) as { ok: boolean; error: { code: string } };
    expect(blocked).toMatchObject({ ok: false, error: { code: "STATUS_NOT_CONTENT" } });
    expect((await post("/logic/check-content-input", { ...body, extra: 1 })).status).toBe(400);
    expect((await post("/logic/check-content-input", { sku: "GF393" })).status).toBe(400);
  });

  it("next-content-round says whether a round is left", async () => {
    expect(await (await post("/logic/next-content-round", { round: 2, max_content_rounds: 3 })).json()).toEqual({ has_more: true, next_round: 3 });
    expect(await (await post("/logic/next-content-round", { round: 3, max_content_rounds: 3 })).json()).toEqual({ has_more: false, next_round: 4 });
    expect((await post("/logic/next-content-round", { round: 0, max_content_rounds: 3 })).status).toBe(400);
  });

  it("drafts-context gives the write_drafts prompt variables and 400 on a bad body", async () => {
    const body = {
      sku: "GF393",
      types: ["aida_curiosity", "aida_pain", "aida_result"],
      brief: { name: { value: "Túi", source: "ai" }, sell_price_usd: { value: 29, source: "user" } },
      promo: null,
      fanpages: ["golden_home"],
      history: [{ fanpage: "golden_home", sku: "A1", opening_line: "Câu cũ?", post_id: "", posted_at: "2026-11-20T00:00:00Z" }, { fanpage: "golden_home", opening_line: "Chưa có ngày", posted_at: null }],
      days: 60,
      now: "2026-11-25T00:00:00Z",
      feedback: [{ sku: "GF393", stage: "content", round: 1, image_no: 0, text: "ngắn hơn", created_at: "2026-11-25T00:00:00Z" }],
    };
    const res = (await (await post("/logic/drafts-context", body)).json()) as { variables: Record<string, string>; recent_openings: string[] };
    expect(res.variables.brief_json).toBe('{"name":"Túi"}');
    // fragile_details reach the writer (TXT-5); shape, price, budget, promo and fanpages never do.
    const full = {
      ...body.brief,
      shape: { value: "hộp", source: "ai" },
      fragile_details: { value: ["logo kim loại", "2 khóa cài"], source: "ai" },
      budget_vnd: { value: 300000, source: "user" },
      promo: { value: "Giảm 10%", source: "user" },
      fanpages: { value: ["golden_home"], source: "user" },
    };
    const withDetails = (await (await post("/logic/drafts-context", { ...body, brief: full })).json()) as { variables: Record<string, string> };
    expect(JSON.parse(withDetails.variables.brief_json ?? "null")).toEqual({ name: "Túi", fragile_details: ["logo kim loại", "2 khóa cài"] });
    expect(res.variables.feedback).toBe("Vòng 1: ngắn hơn");
    expect(res.recent_openings).toEqual(["Câu cũ?", "Chưa có ngày"]);
    expect((await post("/logic/drafts-context", { ...body, types: ["customer_story"] })).status).toBe(400);
    expect((await post("/logic/drafts-context", { ...body, now: "hôm qua" })).status).toBe(400);
  });

  it("check-drafts answers per-draft checks and the rewrite request", async () => {
    const draftText = (opening: string, extra = "") => `🎒 ${opening}\n${SHORT_POST.split("\n").slice(1).join("\n")}${extra}`;
    const drafts = {
      drafts: [
        { type: "aida_curiosity", text_vi: draftText("Mở một."), opening_line: "Mở một." },
        { type: "aida_pain", text_vi: draftText("Mở hai.", " Giá $29."), opening_line: "Mở hai." },
        { type: "aida_result", text_vi: draftText("Mở ba."), opening_line: "Mở ba." },
      ],
    };
    const body = { drafts, allowed_types: ["aida_curiosity", "aida_pain", "aida_result"], promo: null, fanpages: ["golden_home"], history: [], days: 60 };
    const res = (await (await post("/logic/check-drafts", body)).json()) as { ok: boolean; rewrite: { types: string[] }; checks: { ok: boolean }[] };
    expect(res.ok).toBe(false);
    expect(res.checks.map((check) => check.ok)).toEqual([true, false, true]);
    expect(res.rewrite.types).toEqual(["aida_pain"]);
    const fixed = { drafts: [{ type: "aida_pain", text_vi: draftText("Mở hai."), opening_line: "Mở hai." }] };
    const merged = (await (await post("/logic/check-drafts", { ...body, rewritten: fixed })).json()) as { ok: boolean };
    expect(merged.ok).toBe(true);
    expect((await post("/logic/check-drafts", { ...body, fanpages: [] })).status).toBe(400);
  });

  it("accepts and uses every field the content standard added (inspect 2026-11-26)", async () => {
    // check-post: allowed_numbers and allowed_figures are still accepted (compatibility); a number that is not money passes either way (amend 2026-12-12).
    const withWeight = SHORT_POST.replace("nhé!", "nhé! Nhẹ chỉ 350g.");
    const clean = { ok: true, errors: [], warnings: [] };
    expect(await (await post("/logic/check-post", { text_vi: withWeight })).json()).toEqual(clean);
    expect(await (await post("/logic/check-post", { text_vi: withWeight, allowed_numbers: ["da 350g"] })).json()).toEqual(clean);
    expect(await (await post("/logic/check-post", { text_vi: withWeight, allowed_figures: ["350 g"] })).json()).toEqual(clean);
    const priced = (await (await post("/logic/check-post", { text_vi: SHORT_POST.replace("nhé!", "nhé! Chỉ 20k."), allowed_figures: ["350 g"] })).json()) as { errors: { code: string }[] };
    expect(priced.errors.map((error) => error.code)).toEqual(["MONEY_IN_POST"]);
    const five = `${SHORT_POST}\n🌿 Khóa kéo trơn tru, dùng lâu vẫn đẹp.`;
    // layout is still accepted but no longer checked (TXT-5): a 5-line first post passes.
    expect(await (await post("/logic/check-post", { text_vi: five, layout: "page_formula" })).json()).toEqual(clean);
    expect((await post("/logic/check-post", { text_vi: five, layout: "grid" })).status).toBe(400);

    // check-drafts: brief is accepted; a number that is not money passes with or without it (amend 2026-12-12)
    const rest = SHORT_POST.split("\n").slice(1).join("\n");
    const drafts = {
      drafts: [
        { type: "aida_curiosity", text_vi: `🎒 Mở một.\n${rest} Nhẹ chỉ 350g.`, opening_line: "Mở một." },
        { type: "aida_pain", text_vi: `🎒 Mở hai.\n${rest}`, opening_line: "Mở hai." },
        { type: "aida_result", text_vi: `🎒 Mở ba.\n${rest}`, opening_line: "Mở ba." },
      ],
    };
    const base = { drafts, allowed_types: ["aida_curiosity", "aida_pain", "aida_result"], promo: null, fanpages: ["golden_home"], history: [], days: 60 };
    expect(((await (await post("/logic/check-drafts", base)).json()) as { ok: boolean }).ok).toBe(true);
    const brief = { material: { value: "da 350g", source: "user" } };
    expect(((await (await post("/logic/check-drafts", { ...base, brief })).json()) as { ok: boolean }).ok).toBe(true);

    // check-khmer: post_vi keeps the lines
    const khmer = { texts: { post_km: "🎒 កាបូប\n✨ ស្អាត\n\n(GF393)", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "តម្លៃ $29" }, sku: "GF393", price: 29, allowed_numbers: [] };
    expect(((await (await post("/logic/check-khmer", { ...khmer, post_vi: "🎒 Túi\n✨ Đẹp" })).json()) as { ok: boolean }).ok).toBe(true);
    const merged = (await (await post("/logic/check-khmer", { ...khmer, post_vi: "🎒 Túi\n✨ Đẹp\n💬 Nhắn" })).json()) as { errors: { code: string }[] };
    expect(merged.errors.map((error) => error.code)).toEqual(["KHMER_LINES_MISMATCH"]);

    // khmer-fanpage-inputs: post_vi and user_numbers go to check_base, the CJK full stop becomes the Khmer one
    const translation = { post_km: "កាបូប。", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "តម្លៃ {PRICE}", promo_km: "" };
    const inputs = (await (
      await post("/logic/khmer-fanpage-inputs", { sku: "GF393", translation, fanpages: [{ fanpage: "golden_home" }], price: 29, promo_vi: "", post_vi: "🎒 Túi", user_numbers: ["da 350g"], has_promo: false })
    ).json()) as { items: { fill_body: { texts: { post_km: string } }; check_base: unknown }[] };
    expect(inputs.items[0]?.check_base).toEqual({ sku: "GF393", price: 29, allowed_numbers: ["da 350g"], allowed_figures: [], post_vi: "🎒 Túi" });
    expect(inputs.items[0]?.fill_body.texts.post_km).toBe("កាបូប។");
  });

  it("check-khmer-input, khmer-fanpage-inputs and khmer-results drive the Khmer translation (P4 Task 11)", async () => {
    const input = {
      sku: "gf393",
      settings: { telegram_chat_id: "7", gemini_model_text: "m" },
      sku_row: { sku: "GF393", status: "translating", fanpages: '["golden_home"]' },
      brief: { sell_price_usd: { value: 29, source: "user" }, promo: { value: "Giảm 30%", source: "user" } },
      fanpages_json_text: JSON.stringify({ golden_home: { display_name: "Golden Home" } }),
    };
    const cfg = (await (await post("/logic/check-khmer-input", input)).json()) as { ok: boolean; config: Record<string, unknown> };
    expect(cfg).toMatchObject({ ok: true, config: { sku: "GF393", price: 29, price_text: "$29", promo_vi: "Giảm 30%", has_promo: true } });
    expect(cfg.config.fanpages).toEqual([{ fanpage: "golden_home" }]);
    // Numbers of image facts count only after the operator confirmed them (INT-5): source "user" yes, source "ai" no.
    const facts = (source: string) => ({ ...input, brief: { ...input.brief, image_facts: { value: ["Nặng 560 g"], source }, image_fact_sources: { value: ["描述图_05.jpeg"], source } } });
    const confirmed = (await (await post("/logic/check-khmer-input", facts("user"))).json()) as { config: { user_numbers: string[]; user_figures: string[] } };
    const unconfirmed = (await (await post("/logic/check-khmer-input", facts("ai"))).json()) as { config: { user_numbers: string[]; user_figures: string[] } };
    expect(confirmed.config.user_figures).toEqual(["560 g"]);
    expect(confirmed.config.user_numbers).toEqual([]);
    expect(unconfirmed.config.user_figures).toEqual([]);
    const refused = (await (await post("/logic/check-khmer-input", { ...input, sku_row: { ...input.sku_row, status: "content" } })).json()) as { error: { code: string } };
    expect(refused.error.code).toBe("STATUS_NOT_TRANSLATING");
    expect((await post("/logic/check-khmer-input", { ...input, extra: 1 })).status).toBe(400);

    const translation = { post_km: "កាបូប", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "{PROMO} តម្លៃ {PRICE}", promo_km: "បញ្ចុះ 30%" };
    const inputs = (await (
      await post("/logic/khmer-fanpage-inputs", { sku: "GF393", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", translation, fanpages: [{ fanpage: "golden_home" }], price: 29, promo_vi: "Giảm 30%", has_promo: true })
    ).json()) as { items: { fill_body: unknown; check_base: unknown }[] };
    expect(inputs.items[0]?.check_base).toEqual({ sku: "GF393", price: 29, allowed_numbers: ["Giảm 30%"], allowed_figures: [], post_vi: "" });
    expect((await post("/logic/khmer-fanpage-inputs", { sku: "GF393", translation, fanpages: [{ fanpage: "golden_home", policy_km: "" }], price: 29, has_promo: true })).status).toBe(400);
    expect((await post("/logic/khmer-fanpage-inputs", { sku: "GF393", translation, fanpages: [], price: 29, has_promo: true })).status).toBe(400);

    const result = {
      fanpage: "golden_home",
      fill: { ok: true, filled: { post_km: "កាបូប", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "បញ្ចុះ 30% តម្លៃ $29" }, unfilled_placeholders: [], errors: [] },
      append: { ok: true, text: "កាបូប\n\n(GF393)", errors: [] },
      check: { ok: true, errors: [] },
    };
    const done = (await (await post("/logic/khmer-results", { sku: "GF393", now: "2026-11-25T12:00:00.000Z", price: 29, expected_fanpages: ["golden_home"], results: [result] })).json()) as {
      ok: boolean;
      files: { path: string }[];
    };
    expect(done.ok).toBe(true);
    expect(done.files.map((f) => f.path)).toEqual(["03_content/post_km.txt", "03_content/quick_reply_1_km.txt", "03_content/quick_reply_2_km.txt", "03_content/checks.json"]);
    const failed = { ...result, check: { ok: false, errors: [{ code: "KHMER_MONEY_NOT_PRICE", text: "post_km", message_vi: "số lạ 7", action_vi: "dịch lại" }] } };
    const blocked = (await (await post("/logic/khmer-results", { sku: "GF393", now: "2026-11-25T12:00:00.000Z", price: 29, expected_fanpages: ["golden_home"], results: [failed] })).json()) as {
      ok: boolean;
      files: unknown[];
      message_vi: string;
    };
    expect(blocked).toMatchObject({ ok: false, files: [] });
    expect(blocked.message_vi).toContain("KHMER_MONEY_NOT_PRICE");
    expect((await post("/logic/khmer-results", { sku: "GF393", now: "not a date", price: 29, expected_fanpages: [], results: [] })).status).toBe(400);
  });

  it("launch-target answers the slot to post now, or why not (SCH-1, P5 Task 8)", async () => {
    const body = {
      now: "2026-11-28T00:05:20+07:00",
      execution_id: "1201",
      settings: { telegram_chat_id: "77" },
      slots: [{ id: 11, slot_at: "2026-11-28T00:05:00+07:00", sku: "GF393", fanpage: "steelman", state: "reserved", used_at: null }],
      skus: [{ sku: "GF393", status: "scheduled", video_file: "video/clip.mp4" }],
    };
    const ok = await post("/logic/launch-target", body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, run: true, dry_run: true, target: { sku: "GF393", slot_id: 11 } });
    expect(await (await post("/logic/launch-target", { ...body, settings: { telegram_chat_id: "77", launch_paused: "true" } })).json()).toMatchObject({ run: false, reason: "paused" });
    expect((await post("/logic/launch-target", { ...body, execution_id: undefined })).status).toBe(400);
    expect((await post("/logic/launch-target", { ...body, extra: 1 })).status).toBe(400);
    const real = { ...body, now: "2026-11-28T09:00:10+07:00", settings: { telegram_chat_id: "77", meta_dry_run: "false" }, slots: [{ ...body.slots[0], state: "dry_run", used_at: "2026-11-28T00:05:00+07:00" }] };
    expect(await (await post("/logic/launch-target", real)).json()).toMatchObject({ ok: true, run: true, dry_run: false, target: { slot_id: 11, slot_state: "dry_run", late: false } });
  });

  it("pancake-plan answers 200 with the quick reply plan and refuses bad bodies (PCK-1, P7 Task 2)", async () => {
    const body = {
      sku: "H013",
      fanpage: "koko",
      run_no: 1,
      images: ["01.png", "02.png", "03.png", "04.png", "05.png", "06.png", "07.png"],
      quick_reply_images: "6",
      intro_km: "សួស្តី",
      offer_km: "តម្លៃ",
      rows: [],
      dry_run: "true",
    };
    const ok = await post("/logic/pancake-plan", body);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ok: true, run: true, shortcut: "H013", tag: "TEST", photos_decision: { decision: "create", external_id: "DRY_RUN" } });
    expect(await (await post("/logic/pancake-plan", { ...body, run_no: 2 })).json()).toMatchObject({ ok: true, run: false, reason: "not_first_run" });
    expect(await (await post("/logic/pancake-plan", { ...body, images: ["01.png"] })).json()).toMatchObject({ ok: false, error: { code: "PANCAKE_IMAGES_TOO_FEW" } });
    expect((await post("/logic/pancake-plan", { ...body, extra: 1 })).status).toBe(400);
    expect((await post("/logic/pancake-plan", { ...body, images: "01.png" })).status).toBe(400);
  });

  it("pancake-reply reads each Pancake answer and refuses bad bodies (PCK-1, P7 Task 3)", async () => {
    const found = { op: "find", shortcut: "H013", response: { statusCode: 200, body: { success: true, settings: { current_settings_key: "k1", quick_replies: [{ id: "q1", shortcut: "/h013", messages: [] }] } } } };
    expect(await (await post("/logic/pancake-reply", found)).json()).toMatchObject({ ok: true, decision: "stop", existing_id: "q1" });
    const none = { ...found, shortcut: "H014" };
    expect(await (await post("/logic/pancake-reply", none)).json()).toMatchObject({ ok: true, decision: "create", current_settings_key: "k1" });
    expect(await (await post("/logic/pancake-reply", { op: "save", response: { statusCode: 200, body: { success: false, message: "khoá cũ" } } })).json()).toMatchObject({ ok: false, error: { code: "PANCAKE_SAVE_REFUSED" } });
    expect(await (await post("/logic/pancake-reply", { op: "upload", file: "01.png", response: { statusCode: 200, body: { content_url: "" } } })).json()).toMatchObject({ ok: false, error: { code: "PANCAKE_UPLOAD_FAILED" } });
    const asset = { id: "a1", content_id: "c1", fb_id: null, url: "https://content.pancake.vn/1.png", preview_url: "https://content.pancake.vn/1_p.png", image_data: { width: 1, height: 2 }, mime_type: "image/png", name: "01.png" };
    const build = { op: "build", shortcut: "H013", intro_km: "a", offer_km: "b", assets: [asset], quick_replies: [], current_settings_key: "k1", new_id: "u1" };
    expect(await (await post("/logic/pancake-reply", { ...build, type_id: "t-9" })).json()).toMatchObject({ ok: true, op: "build", quick_replies: [{ shortcut: "H013", type_id: "t-9" }] });
    expect(await (await post("/logic/pancake-reply", { ...build, type_id: null })).json()).toMatchObject({ ok: true, quick_replies: [{ type_id: null }] });
    expect((await post("/logic/pancake-reply", { op: "unknown" })).status).toBe(400);
    expect((await post("/logic/pancake-reply", { ...found, extra: 1 })).status).toBe(400);
  });

  it("camp-after-post, camp-post-ref and camp-finish answer 200 and refuse bad bodies (ADS-1, P6 Task 12)", async () => {
    const after = {
      sku: "GF393",
      fanpage: "steelman",
      run_no: 1,
      dry_run: "false",
      now: "2026-12-04T10:07:20+07:00",
      schedule_mode: "now",
      post_id: "6159_122",
      video_file: "video/clip.mp4",
      settings: { telegram_chat_id: "77" },
      slots: [{ id: 3, slot_at: "2026-12-04T10:09:00+07:00", sku: "H013", fanpage: "koko", state: "reserved", used_at: null, kind: "ads" }],
      tasks: [],
    };
    expect(await (await post("/logic/camp-after-post", after)).json()).toMatchObject({ ok: true, action: "open", task_id: "GF393-ads-01", slot: { slot_at: "2026-12-04T10:12:00+07:00" } });
    expect((await post("/logic/camp-after-post", { ...after, extra: 1 })).status).toBe(400);
    expect((await post("/logic/camp-after-post", { ...after, dry_run: "maybe" })).status).toBe(400);
    const tasks = [{ task_id: "GF393-ads-01", sku: "GF393", type: "ads", run_no: 1, status: "running", input: '{"fanpage":"steelman","post_run":1,"post_id":"6159_122"}' }];
    const ref = { sku: "GF393", fanpage: "steelman", run_no: 1, dry_run: false, tasks, history: [{ sku: "GF393", fanpage: "steelman", post_id: "6159_122", opening_line: "x" }] };
    expect(await (await post("/logic/camp-post-ref", ref)).json()).toEqual({ ok: true, task_id: "GF393-ads-01", post_id: "6159_122", video_id: null });
    expect((await post("/logic/camp-post-ref", { ...ref, run_no: 0 })).status).toBe(400);
    const finish = { sku: "GF393", fanpage: "steelman", run_no: 1, dry_run: true, target: { slot_at: "2026-12-04T10:09:00+07:00", run_at: "2026-12-04T10:09:00+07:00", late: false, late_minutes: 0 } };
    expect(await (await post("/logic/camp-finish", finish)).json()).toEqual({ ok: true, slot: { state: "dry_run", used_at: "2026-12-04T10:09:00+07:00" }, notice_vi: null });
    expect((await post("/logic/camp-finish", { ...finish, target: {} })).status).toBe(400);
    const plan = { sku: "GF393", page: { page_code: "SM", facebook_page_id: "1001", ad_account_id: "2" }, post_id: "DRY_RUN", dry_run: true, video_file: "video/clip.mp4", now: "2026-12-04T10:09:00+07:00", settings: { budget_vnd_default: "1000", budget_vnd_cap: "2000", age_min_default: "18", age_max_default: "40" } };
    expect(await (await post("/logic/ad-plan", plan)).json()).toMatchObject({ ok: true, creative: { object_story_id: "1001_DRY_RUN" } });
  });

  it("intake-info-next, intake-info-answer and intake-info-file answer 200 and refuse bad bodies (INT-3)", async () => {
    const next = { sku: "H0414", info_text: null, fanpage_keys: ["homehub", "koko"], settings: { age_min_default: "18", age_max_default: "45" }, answers: {} };
    expect(await (await post("/logic/intake-info-next", next)).json()).toMatchObject({ ok: true, done: false, question: { field: "fanpages" } });
    expect(await (await post("/logic/intake-info-next", { ...next, answers: { fanpages: ["koko"], sell_price_usd: 11 } })).json()).toMatchObject({ ok: true, done: true });
    expect((await post("/logic/intake-info-next", { ...next, edit: "budget_vnd" })).status).toBe(400);
    expect((await post("/logic/intake-info-next", { ...next, answers: { price: 1 } })).status).toBe(400);
    const answer = { sku: "H0414", field: "sell_price_usd", text: "17", fanpage_keys: ["koko"], answers: { fanpages: ["koko"] } };
    expect(await (await post("/logic/intake-info-answer", answer)).json()).toEqual({ ok: true, answers: { fanpages: ["koko"], sell_price_usd: 17 }, awaiting_text: false });
    expect((await post("/logic/intake-info-answer", { ...answer, extra: 1 })).status).toBe(400);
    const file = await (await post("/logic/intake-info-file", { ...next, answers: { fanpages: ["koko"], sell_price_usd: 11 } })).json();
    expect(file).toMatchObject({ ok: true, values: { ad_age_min: 18, ad_age_max: 45, ad_gender: "all" } });
    expect(file.text).toContain("sell_price_usd: 11");
  });

  it("ads-choices and ads-start answer 200 and refuse bad bodies (ADS-2, P6 Task 13)", async () => {
    const choices = {
      sku: "GF393",
      history: [{ sku: "GF393", fanpage: "steelman", post_id: "1001_500", posted_at: "2026-12-01T00:06:00+07:00", opening_line: "a" }],
      slots: [{ slot_at: "2026-12-01T00:05:00+07:00", sku: "GF393", fanpage: "steelman", state: "used", used_at: "2026-12-01T00:05:00+07:00" }],
      sku_video_file: "video/GF393_01.mp4",
      dry_run: "false",
    };
    const listed = await (await post("/logic/ads-choices", choices)).json();
    expect(listed).toMatchObject({ ok: true, post_buttons: [{ choice: "a1" }] });
    expect((await post("/logic/ads-choices", { ...choices, dry_run: "maybe" })).status).toBe(400);
    const start = { sku: "GF393", posts: listed.posts, choice: "a1", camp_choice: "next", tasks: [], slots: choices.slots, settings: { interval_min: "3" }, now: "2026-12-03T15:00:00+07:00", dry_run: false };
    expect(await (await post("/logic/ads-start", start)).json()).toMatchObject({
      ok: true,
      plan_mode: "next_day",
      task: { task_id: "GF393-ads-01", step: "scheduled" },
      slot: { kind: "ads", slot_at: "2026-12-04T00:05:00+07:00", run_no: 1, post: 1 },
      release_slot_ids: [],
    });
    expect((await post("/logic/ads-start", { ...start, now: "later" })).status).toBe(400);
    // P6 Task 14: the camp slot needs the slots (the camp queue): a body without them is refused, never planned blind.
    const { slots: _slots, ...blind } = start;
    expect((await post("/logic/ads-start", blind)).status).toBe(400);
  });

  it("launch-inputs, launch-plan, meta-reply and launch-finish answer 200 and refuse bad bodies (LCH-1)", async () => {
    const fanpages = JSON.stringify({ steelman: { display_name: "SteelMan", facebook_page_id: "61594042516099", ad_account_id: "1" } });
    const checks = { ok: true, layout: "single", fanpages: [{ fanpage: "steelman", ok: true, files: ["03_content/post_km.txt"] }] };
    const videos = { sku: "GF393", video: [{ name: "clip.mp4", path: "video/clip.mp4", bytes: 5000 }], source: [] };
    const inputsBody = { sku: "GF393", fanpage: "steelman", dry_run: "true", fanpages_json_text: fanpages, checks, videos, video_file: "video/clip.mp4" };
    const inputs = (await (await post("/logic/launch-inputs", inputsBody)).json()) as Record<string, unknown>;
    expect(inputs).toMatchObject({ ok: true, page_id: "61594042516099", post_path: "03_content/post_km.txt", video: { file_type: "video/mp4" } });
    expect((await post("/logic/launch-inputs", { ...inputsBody, dry_run: "yes" })).status).toBe(400);

    const target = { slot_at: "2026-11-28T00:05:00+07:00", run_at: "2026-11-28T00:05:00+07:00", late: false, late_minutes: 0, warning_vi: null };
    const planBody = { sku: "GF393", fanpage: "steelman", dry_run: false, now: "2026-11-28T00:05:20+07:00", rows: [], post_km: "សួស្តី\n\n(GF393)", target, inputs };
    expect(await (await post("/logic/launch-plan", planBody)).json()).toMatchObject({ ok: true, next: "upload", keys: { post: "GF393:steelman:post:01" } });
    expect((await post("/logic/launch-plan", { ...planBody, rows: "x" })).status).toBe(400);
    // A done video_upload row of the old resumable upload holds Meta's long handle (one ~207-character line per 1 MB; 9,359 characters
    // for 45 MB): it is still read, and refused with a clear message instead of a 400.
    const longHandle = Array.from({ length: 45 }, (_, i) => `4:${"h".repeat(204 - String(i).length)}${i}`).join("\n");
    const doneRows = [{ idempotency_key: "GF393:steelman:video_upload", state: "done", external_id: longHandle }];
    const withHandle = await post("/logic/launch-plan", { ...planBody, rows: doneRows });
    expect(withHandle.status).toBe(200);
    expect(await withHandle.json()).toMatchObject({ ok: false, error: { code: "LAUNCH_UPLOAD_ID_INVALID" } });
    const resumed = await post("/logic/launch-plan", { ...planBody, rows: [{ idempotency_key: "GF393:steelman:video_upload", state: "done", external_id: "9001:4417" }] });
    expect(await resumed.json()).toMatchObject({ ok: true, next: "resume", upload_session: { video_id: "9001", upload_session_id: "4417" } });
    expect((await post("/logic/launch-plan", { ...planBody, app_id: "1" })).status).toBe(400);

    const reply = await post("/logic/meta-reply", { step: "upload_finish", relay: { statusCode: 200, body: { success: true } }, now: "2026-11-28T00:06:00+07:00", video_id: "9001" });
    expect(await reply.json()).toEqual({ ok: true, video_id: "9001" });
    const chunk = await post("/logic/meta-reply", {
      step: "upload_transfer",
      stage: "meta",
      relay: { statusCode: 200, body: { start_offset: "1048576", end_offset: "2097152" } },
      now: "2026-11-28T00:06:00+07:00",
      file_size: 5000000,
      range: { start_offset: 0, end_offset: 1048576 },
      attempt: 1,
      calls: 0,
      resume: false,
    });
    expect(await chunk.json()).toMatchObject({ ok: true, complete: false, next: { start_offset: 1048576, end_offset: 2097152 } });
    const node = await post("/logic/meta-reply", {
      step: "video_node",
      stage: "meta",
      relay: { statusCode: 200, body: { id: "2202886183639873", permalink_url: "/reel/2202886183639873/" } },
      now: "2026-11-28T00:06:00+07:00",
      page_id: "61594042516099",
      video_id: "2202886183639873",
      status_readable: true,
    });
    expect(await node.json()).toMatchObject({ ok: true, found: true, post_id: "2202886183639873", post_kind: "reel" });
    const lookup = await post("/logic/meta-reply", {
      step: "feed",
      purpose: "lookup",
      relay: { statusCode: 200, body: { data: [] } },
      reels_relay: { statusCode: 200, body: { data: [{ id: "2202886183639873" }] } },
      videos_relay: null,
      now: "2026-11-28T00:06:00+07:00",
      message: "x",
      video_id: "2202886183639873",
    });
    expect(await lookup.json()).toMatchObject({ ok: true, found: true, post_kind: "reel" });
    expect((await post("/logic/meta-reply", { step: "post", relay: {}, now: "2026-11-28T00:06:00+07:00" })).status).toBe(400);
    expect((await post("/logic/meta-reply", { step: "upload_transfer", stage: "elsewhere", relay: {}, now: "2026-11-28T00:06:00+07:00" })).status).toBe(400);

    const finishBody = { sku: "GF393", fanpage: "steelman", dry_run: false, now: "2026-11-28T00:07:00+07:00", target, post_id: "6159_1", post_vi: "Mở đầu", history: [] };
    expect(await (await post("/logic/launch-finish", finishBody)).json()).toMatchObject({ ok: true, history_row: { post_id: "6159_1", opening_line: "Mở đầu" }, sku_status: "launching" });
    expect((await post("/logic/launch-finish", { ...finishBody, now: "soon" })).status).toBe(400);
    const dryFinish = await post("/logic/launch-finish", { ...finishBody, dry_run: "true", post_id: null, target: { ...target, sku_status: "scheduled" }, dry_run_path: "04_launch/dry_run_x.json" });
    expect(await dryFinish.json()).toMatchObject({ ok: true, history_row: null, slot: { state: "dry_run" }, sku_status: "scheduled" });
    const reel = await post("/logic/launch-finish", { ...finishBody, post_id: "2202886183639873", video_id: "2202886183639873", post_kind: "reel" });
    expect(await reel.json()).toMatchObject({ ok: true, history_row: { post_id: "2202886183639873" } });
    expect((await post("/logic/launch-finish", { ...finishBody, post_kind: "story" })).status).toBe(400);
    const slotsTarget = (slots: unknown) => ({ ...finishBody, target: { ...finishBody.target, slots } });
    expect(await (await post("/logic/launch-finish", slotsTarget([{ sku: "GF393", fanpage: "koko", slot_at: "2026-11-29T09:00:00+07:00", state: "reserved", id: 3 }]))).json()).toMatchObject({ ok: true, post_done: false });
    expect((await post("/logic/launch-finish", slotsTarget("all"))).status).toBe(400);
    expect((await post("/logic/launch-finish", { ...finishBody, slots: [] })).status).toBe(400);
  });

  it("task-next-run, task-start, task-next-queued, task-summary and route-command answer with the task rules (TSK-1)", async () => {
    const now = "2026-12-02T10:00:00+07:00";
    const running = { task_id: "GF393-images-01", sku: "GF393", type: "images", run_no: 1, status: "running", id: 7, createdAt: "2026-12-01T00:00:00.000Z" };
    expect(await (await post("/logic/task-next-run", { sku: "gf393", type: "write", rows: [], has_legacy: true })).json()).toEqual({ ok: true, sku: "GF393", type: "write", run_no: 2, task_id: "GF393-write-02" });
    expect(await (await post("/logic/task-next-run", { sku: "GF393", type: "seo", rows: [] })).json()).toMatchObject({ ok: false, error: { code: "TASK_TYPE_INVALID" } });
    expect(await (await post("/logic/task-next-run", { sku: "GF393", type: "ads", rows: [] })).json()).toMatchObject({ ok: true, task_id: "GF393-ads-01" });
    expect((await post("/logic/task-next-run", { sku: "GF393", type: "images" })).status).toBe(400);

    const start = await post("/logic/task-start", { sku: "GF393", type: "images", rows: [running], input: { set: 2, idea: "bãi biển" }, now });
    expect(await start.json()).toMatchObject({ ok: true, queued: true, ahead: ["GF393-images-01"], task: { task_id: "GF393-images-02", status: "queued", input: '{"set":2,"idea":"bãi biển"}', created_at: now } });
    expect((await post("/logic/task-start", { sku: "GF393", type: "images", rows: [], now: "soon" })).status).toBe(400);
    expect((await post("/logic/task-start", { sku: "GF393", type: "images", rows: [], now, input: { nested: { a: 1 } } })).status).toBe(400);
    expect((await post("/logic/task-start", { sku: "GF393", type: "images", rows: [], now, extra: true })).status).toBe(400);

    const queued = { ...running, task_id: "GF393-images-02", run_no: 2, status: "queued" };
    expect(await (await post("/logic/task-next-queued", { sku: "GF393", type: "images", rows: [{ ...running, status: "done" }, queued], now })).json()).toMatchObject({
      ok: true,
      reason: "start",
      start: { task: { task_id: "GF393-images-02", id: 7 }, update: { status: "running", updated_at: now } },
    });

    const summary = await post("/logic/task-summary", { sku: "GF393", rows: [running], sku_row: { sku: "GF393", status: "launching" } });
    expect(await summary.json()).toMatchObject({ has_tasks: true, text_vi: "Kết quả: 🧪 Đang test\nGF393: 1 task (1 đang chạy)\n• Bộ ảnh 01: đang chạy" });
    expect((await post("/logic/task-summary", { rows: [] })).status).toBe(400);

    const retry = await post("/logic/route-command", { command: "retry", arg: "GF393 images", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", sku_row: null, task_rows: [{ ...running, status: "blocked" }] });
    expect(await retry.json()).toMatchObject({ item: { kind: "retry_task", task_id: "GF393-images-01", restore_status: "running", track: true, next: { kind: "retry_images", start_round: 1 } } });
    const status = await post("/logic/route-command", { command: "status", arg: "GF393", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", sku_row: { sku: "GF393", status: "launching" }, task_rows: [running] });
    expect(await status.json()).toMatchObject({ item: { kind: "reply", command: "status", text_vi: "Kết quả: 🧪 Đang test\nGF393: 1 task (1 đang chạy)\n• Bộ ảnh 01: đang chạy" } });

    // Task 5: the default flow's rows (run 01) from the skus row after a step, or from explicit changes.
    const skuRow = { sku: "GF393", status: "images_review", status_before_block: "", image_round: 2, content_round: 0, video_file: null, id: 4, createdAt: "2026-12-01T00:00:00.000Z" };
    const track = await post("/logic/task-track", { sku: "GF393", rows: [running], now, sku_row: skuRow });
    expect(await track.json()).toMatchObject({ ok: true, sku: "GF393", writes: [{ op: "update", task_id: "GF393-images-01", row: { status: "waiting", step: "images_review", round: 2, updated_at: now } }] });
    const changes = await post("/logic/task-track", { sku: "GF393", rows: [], now, changes: [{ type: "post", status: "done", step: "launching", input: { fanpage: "steelman" } }] });
    expect(await changes.json()).toMatchObject({ ok: true, writes: [{ op: "insert", task_id: "GF393-post-01", row: { status: "done", input: '{"fanpage":"steelman"}' } }] });
    expect(await (await post("/logic/task-track", { sku: "GF393", rows: [], now, changes: [{ type: "post", status: "later", step: "" }] })).json()).toMatchObject({ ok: false, error: { code: "TASK_STATUS_INVALID" } });
    expect((await post("/logic/task-track", { sku: "GF393", rows: [], now: "soon" })).status).toBe(400);
    expect((await post("/logic/task-track", { sku: "GF393", rows: [], now, changes: [{ type: "post", status: "done", step: "", extra: 1 }] })).status).toBe(400);
  });

  it("task-alive answers false only for a cancelled task; no row is alive; a bad body is 400 (KQT-11)", async () => {
    const task = (status: string) => ({ task_id: "H0316-images-02", sku: "H0316", type: "images", run_no: 2, status, id: 9, createdAt: "2026-12-16T00:00:00.000Z" });
    const alive = async (body: unknown) => {
      const res = await post("/logic/task-alive", body);
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await alive({ sku: "H0316", type: "images", run_no: 2, rows: [task("cancelled")] })).toEqual({ alive: false });
    expect(await alive({ sku: "H0316", type: "images", run_no: 2, rows: [task("running")] })).toEqual({ alive: true });
    expect(await alive({ sku: "H0316", type: "images", run_no: 2, rows: [task("waiting")] })).toEqual({ alive: true });
    expect(await alive({ sku: "H0316", type: "images", run_no: 1, rows: [{}] })).toEqual({ alive: true });
    expect(await alive({ sku: "H0807", type: "write", run_no: null, rows: [{ task_id: "H0807-write-01", sku: "H0807", type: "write", run_no: 1, status: "cancelled" }] })).toEqual({ alive: false });
    for (const bad of [
      { sku: "H0316", type: "seo", run_no: 2, rows: [] },
      { sku: "H0316", type: "images", run_no: 0, rows: [] },
      { sku: "H0316", type: "images", run_no: 100, rows: [] },
      { sku: "H0316", type: "images", run_no: 1.5, rows: [] },
      { sku: "", type: "images", run_no: 2, rows: [] },
      { sku: "H0316", type: "images", run_no: 2 },
      { sku: "H0316", type: "images", run_no: 2, rows: [], extra: true },
    ]) {
      expect((await post("/logic/task-alive", bad)).status, JSON.stringify(bad)).toBe(400);
    }
  });

  it("answers 401 without the secret", async () => {
    const res = await post("/logic/parse-edits", { text: "a: b" }, { "content-type": "application/json" });
    expect(res.status).toBe(401);
  });
});