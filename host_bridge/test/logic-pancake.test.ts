import { describe, expect, it } from "vitest";
import { PANCAKE_PHOTOS_MAX, PANCAKE_PHOTOS_MIN, PANCAKE_TAG, PartKind, pancakePlan } from "../src/logic/pancake.js";
import { PancakeOp, pancakeReply } from "../src/logic/pancake-reply.js";

// P7 Task 2 (PCK-1): the /SKU quick reply of the first post of a SKU on a fanpage.
const IMAGES = ["03.png", "01.png", "02.jpg", "notes.txt", "05.webp", "04.jpeg", "06.PNG", "07.png"];
const INTRO = "សួស្តីបងៗ! ផលិតផលនេះល្អណាស់។";
const OFFER = "តម្លៃ 12$ សូមទាក់ទងមកយើងខ្ញុំ។";
const base = { sku: "h013", fanpage: "koko", run_no: 1, images: IMAGES, quick_reply_images: 6, intro_km: INTRO, offer_km: OFFER, rows: [], dry_run: true };

function ok(result: ReturnType<typeof pancakePlan>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result;
}
const row = (action: string, state: string, external_id: string, key = `H013:koko:${action}`) => ({ idempotency_key: key, sku: "H013", fanpage: "koko", action, state, external_id });

describe("pancakePlan: when it runs", () => {
  it("plans the first post run", () => {
    const plan = ok(pancakePlan(base));
    expect(plan.run).toBe(true);
  });

  it("does nothing for a /post run NN >= 02 (the quick reply exists since run 01)", () => {
    const plan = ok(pancakePlan({ ...base, run_no: 2 }));
    expect(plan).toMatchObject({ run: false, reason: "not_first_run" });
  });
});

describe("pancakePlan: the shortcut and the tag", () => {
  it("uses the SKU in capitals as the shortcut and tags the template TEST, never fbSKU", () => {
    const plan = ok(pancakePlan(base));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.shortcut).toBe("H013");
    expect(plan.tag).toBe(PANCAKE_TAG);
    expect(PANCAKE_TAG).toBe("TEST");
    expect(plan.shortcut.toLowerCase().startsWith("fb")).toBe(false);
  });

  it("refuses a SKU that cannot be a safe shortcut", () => {
    const result = pancakePlan({ ...base, sku: "A" });
    expect(result.ok).toBe(false);
  });
});

describe("pancakePlan: the photos", () => {
  it("takes the first N image files of the approved folder in name order, ignoring other files", () => {
    const plan = ok(pancakePlan(base));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.photos).toEqual(["01.png", "02.jpg", "03.png", "04.jpeg", "05.webp", "06.PNG"]);
  });

  it("honours quick_reply_images between 5 and 6", () => {
    const plan = ok(pancakePlan({ ...base, quick_reply_images: 5 }));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.photos).toHaveLength(PANCAKE_PHOTOS_MIN);
  });

  it("refuses a count outside 5-6", () => {
    for (const quick_reply_images of [PANCAKE_PHOTOS_MIN - 1, PANCAKE_PHOTOS_MAX + 1]) {
      const result = pancakePlan({ ...base, quick_reply_images });
      expect(result.ok ? "ok" : result.error.code).toBe("PANCAKE_IMAGE_COUNT_INVALID");
    }
  });

  it("explains when fewer than 5 approved images exist", () => {
    const result = pancakePlan({ ...base, images: ["01.png", "02.png", "x.txt"] });
    expect(result.ok ? "ok" : result.error).toMatchObject({ code: "PANCAKE_IMAGES_TOO_FEW" });
    if (!result.ok) expect(result.error.action_vi.length).toBeGreaterThan(0);
  });
});

describe("pancakePlan: the three parts", () => {
  it("orders images, then intro_km, then offer_km", () => {
    const plan = ok(pancakePlan(base));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.parts).toEqual([
      { kind: PartKind.Images, count: 6 },
      { kind: PartKind.Text, text: INTRO },
      { kind: PartKind.Text, text: OFFER },
    ]);
  });

  it("refuses a missing or blank text and names it", () => {
    for (const key of ["intro_km", "offer_km"] as const) {
      const result = pancakePlan({ ...base, [key]: "  " });
      expect(result.ok ? "ok" : result.error).toMatchObject({ code: "PANCAKE_TEXT_MISSING" });
      if (!result.ok) expect(result.error.message_vi).toContain(key);
    }
  });
});

describe("pancakePlan: no duplicates (data_tables.md, outbound rules)", () => {
  it("creates both actions when nothing was done, as a dry run when the dry run is on", () => {
    const plan = ok(pancakePlan(base));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.photos_decision).toMatchObject({ decision: "create", external_id: "DRY_RUN", key: "H013:koko:pancake_photos" });
    expect(plan.quick_reply_decision).toMatchObject({ decision: "create", external_id: "DRY_RUN", key: "H013:koko:pancake_quick_reply" });
  });

  it("a real run creates with a started record first", () => {
    const plan = ok(pancakePlan({ ...base, dry_run: false }));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.photos_decision.decision).toBe("create");
    expect(plan.photos_decision.record).toMatchObject({ state: "started", action: "pancake_photos" });
  });

  it("skips what is already done, and a real run ignores DRY_RUN rows", () => {
    const rows = [row("pancake_photos", "done", "img-1"), row("pancake_quick_reply", "done", "tpl-9")];
    const done = ok(pancakePlan({ ...base, dry_run: false, rows }));
    if (!done.run) throw new Error("expected a run");
    expect(done.photos_decision).toMatchObject({ decision: "skip", external_id: "img-1" });
    expect(done.quick_reply_decision).toMatchObject({ decision: "skip", external_id: "tpl-9" });

    const dry = ok(pancakePlan({ ...base, dry_run: false, rows: [row("pancake_photos", "done", "DRY_RUN"), row("pancake_quick_reply", "done", "DRY_RUN")] }));
    if (!dry.run) throw new Error("expected a run");
    expect(dry.photos_decision.decision).toBe("create");
  });

  it("looks the outside up first when a step stopped midway", () => {
    const plan = ok(pancakePlan({ ...base, dry_run: false, rows: [row("pancake_quick_reply", "started", "")] }));
    if (!plan.run) throw new Error("expected a run");
    expect(plan.quick_reply_decision.decision).toBe("lookup");
  });
});

// P7 Task 3 (PCK-1): Pancake answers read as decisions. Shapes come from the ecom-flow code (contract "Pancake quick reply", P3-P6).
const ok200 = (body: unknown) => ({ statusCode: 200, body });
const settings = (quick_replies: unknown[], key = "key-1") => ok200({ success: true, settings: { current_settings_key: key, quick_replies } });
const reply = (shortcut: string, id = "q1") => ({ id, shortcut, type: null, type_id: null, messages: [{ message: "x", photos: [], files: [] }] });

describe("pancakeReply: find (does /SKU exist?)", () => {
  it("stops when the shortcut exists, whoever made it, ignoring a leading slash and case", () => {
    for (const existing of ["H013", "/h013", " h013 "]) {
      const result = pancakeReply({ op: PancakeOp.Find, shortcut: "H013", response: settings([reply("OTHER", "q0"), reply(existing)]) });
      expect(result).toMatchObject({ ok: true, decision: "stop", existing_id: "q1" });
      if (result.ok && result.op === PancakeOp.Find && result.decision === "stop") expect(result.message_vi).toContain("không ghi đè");
    }
  });

  it("says create and hands over the settings key and the current list when it does not exist", () => {
    const list = [reply("OTHER", "q0")];
    const result = pancakeReply({ op: PancakeOp.Find, shortcut: "H013", response: settings(list, "key-7") });
    expect(result).toMatchObject({ ok: true, decision: "create", current_settings_key: "key-7", quick_replies: list });
  });

  it("hands over the id of the TEST topic of this page (quick_reply_types), or null when the page has none", () => {
    const withTypes = ok200({ success: true, settings: { current_settings_key: "k", quick_replies: [], quick_reply_types: [{ id: "x1", text: "OTHER" }, { id: "t-9", text: " test " }] } });
    expect(pancakeReply({ op: PancakeOp.Find, shortcut: "H013", response: withTypes })).toMatchObject({ decision: "create", type_id: "t-9" });
    expect(pancakeReply({ op: PancakeOp.Find, shortcut: "H013", response: settings([]) })).toMatchObject({ decision: "create", type_id: null });
  });

  it("refuses a settings answer whose quick_replies is missing, not a list or holds a non-object: build would overwrite the whole list", () => {
    const bad = [
      ok200({ success: true, settings: { current_settings_key: "k" } }),
      ok200({ success: true, settings: { current_settings_key: "k", quick_replies: "oops" } }),
      ok200({ success: true, settings: { current_settings_key: "k", quick_replies: null } }),
      ok200({ success: true, settings: { current_settings_key: "k", quick_replies: [reply("A1"), "junk"] } }),
      ok200({ settings: { current_settings_key: "k", quick_replies: [] } }),
    ];
    for (const response of bad) {
      const result = pancakeReply({ op: PancakeOp.Find, shortcut: "H013", response });
      expect(result.ok ? "ok" : result.error.code).toBe("PANCAKE_SETTINGS_INVALID");
    }
  });

  it("refuses an answer without success, settings or settings key, and never guesses", () => {
    const bad = [
      { statusCode: 200, body: "<html>login</html>" },
      ok200({ success: false, message: "token hết hạn" }),
      ok200({ success: true }),
      ok200({ success: true, settings: { quick_replies: [] } }),
      { statusCode: 500, body: null },
    ];
    for (const response of bad) {
      const result = pancakeReply({ op: PancakeOp.Find, shortcut: "H013", response });
      expect(result.ok ? "ok" : result.error.code).toBe("PANCAKE_SETTINGS_INVALID");
    }
  });
});

describe("pancakeReply: upload (one image or video)", () => {
  const body = { success: true, id: "a1", content_id: "c1", content_url: "//content.pancake.vn/x/01.png", content_preview_url: "//content.pancake.vn/x/01_p.png", mime_type: "image/png", name: "01.png", fb_id: null, image_data: { width: 1024, height: 1536 } };

  it("returns the asset with an https url", () => {
    const result = pancakeReply({ op: PancakeOp.Upload, file: "01.png", response: ok200(body) });
    expect(result).toMatchObject({ ok: true, asset: { id: "a1", content_id: "c1", url: "https://content.pancake.vn/x/01.png", preview_url: "https://content.pancake.vn/x/01_p.png", mime_type: "image/png", name: "01.png" } });
  });

  it("names the file and stops when there is no real url or success is false", () => {
    for (const response of [ok200({ ...body, content_url: "" }), ok200({ ...body, content_url: "not-a-url" }), ok200({ success: false, message: "từ chối" }), { statusCode: 500, body: null }]) {
      const result = pancakeReply({ op: PancakeOp.Upload, file: "01.png", response });
      expect(result.ok ? "ok" : result.error).toMatchObject({ code: "PANCAKE_UPLOAD_FAILED" });
      if (!result.ok) expect(result.error.message_vi).toContain("01.png");
    }
  });
});

describe("pancakeReply: build (the whole quick_replies array to save)", () => {
  const asset = (n: number) => ({ id: `a${n}`, content_id: `c${n}`, fb_id: null, url: `https://content.pancake.vn/${n}.png`, preview_url: `https://content.pancake.vn/${n}_p.png`, image_data: { width: 1, height: 2 }, mime_type: "image/png", name: `0${n}.png` });
  const input = { op: PancakeOp.Build, shortcut: "H013", intro_km: INTRO, offer_km: OFFER, assets: [asset(1), asset(2)], quick_replies: [reply("OTHER", "q0")], current_settings_key: "key-7", new_id: "uuid-1" };

  it("keeps every other template, appends the new one as three messages (photos alone, intro, offer), and sends the settings key", () => {
    const result = pancakeReply(input);
    if (!result.ok || result.op !== PancakeOp.Build) throw new Error("expected build");
    expect(result.quick_replies).toHaveLength(2);
    expect(result.quick_replies[0]).toEqual(input.quick_replies[0]);
    expect(result.quick_replies[1]).toMatchObject({ id: "uuid-1", shortcut: "H013", type: null, type_id: null });
    const messages = (result.quick_replies[1] as { messages: Array<{ message: string; photos: unknown[]; files: unknown[]; folders: unknown[]; products: unknown[]; message_type: string }> }).messages;
    expect(messages.map((m) => m.message)).toEqual(["", INTRO, OFFER]);
    expect(messages[0]?.photos).toHaveLength(2);
    expect(messages[0]?.photos[0]).toMatchObject({ id: "a1", content_id: "c1", url: "https://content.pancake.vn/1.png", selected: true });
    expect(messages[1]?.photos).toEqual([]);
    expect(messages[2]?.photos).toEqual([]);
    expect(JSON.parse(result.changes)).toEqual({ quick_replies: result.quick_replies });
    expect(result.current_settings_key).toBe("key-7");
  });

  it("puts the TEST topic id on the new template only, and leaves it null when the page has no TEST topic", () => {
    const tagged = pancakeReply({ ...input, type_id: "t-9" });
    if (!tagged.ok || tagged.op !== PancakeOp.Build) throw new Error("expected build");
    expect(tagged.quick_replies[0]).toEqual(input.quick_replies[0]);
    expect(tagged.quick_replies[1]).toMatchObject({ type: null, type_id: "t-9" });
    for (const none of [undefined, null, ""]) {
      const r = pancakeReply({ ...input, type_id: none as never });
      if (!r.ok || r.op !== PancakeOp.Build) throw new Error("expected build");
      expect(r.quick_replies[1]).toMatchObject({ type_id: null });
    }
  });

  it("refuses to overwrite when the shortcut appeared meanwhile", () => {
    const result = pancakeReply({ ...input, quick_replies: [reply("h013", "q9")] });
    expect(result.ok ? "ok" : result.error.code).toBe("PANCAKE_SHORTCUT_EXISTS");
  });

  it("refuses with no photos or a blank text", () => {
    expect(pancakeReply({ ...input, assets: [] }).ok).toBe(false);
    expect(pancakeReply({ ...input, offer_km: " " }).ok).toBe(false);
  });
});

describe("pancakeReply: save (Pancake's answer to the settings write)", () => {
  it("is done only when success is exactly true", () => {
    expect(pancakeReply({ op: PancakeOp.Save, response: ok200({ success: true }) })).toMatchObject({ ok: true, op: "save", saved: true });
    for (const response of [ok200({ success: "true" }), ok200({ success: false, message: "khoá cũ" }), ok200(null), { statusCode: 409, body: { success: false, message: "khoá cũ" } }]) {
      const result = pancakeReply({ op: PancakeOp.Save, response });
      expect(result.ok ? "ok" : result.error.code).toBe("PANCAKE_SAVE_REFUSED");
    }
  });
});
