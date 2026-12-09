import { describe, expect, it } from "vitest";
import { PANCAKE_PHOTOS_MAX, PANCAKE_PHOTOS_MIN, PANCAKE_TAG, PartKind, pancakePlan } from "../src/logic/pancake.js";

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
