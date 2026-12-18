import { describe, expect, it } from "vitest";
import { IDEA_MAX_LENGTH, ideaHint, planImageSet, startImageSet } from "../src/logic/image-set.js";

const scenes = ["cafe", "street", "beach", "office", "park", "mall"].map((scene_id) => ({ scene_id, categories: ["fashion_women"], uses: 1, wins: 0 }));
const base = { sku: "GF393", category: "fashion_women", scenes, used_scene_ids: ["cafe", "street"], seed: "s1" };

describe("planImageSet (IMG-3)", () => {
  it("never picks a scene already used for the SKU in any earlier set, even when the pool is small", () => {
    const result = planImageSet({ ...base, n: 5 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.scene_ids).toHaveLength(4);
    expect(result.scene_ids).not.toContain("cafe");
    expect(result.scene_ids).not.toContain("street");
  });

  it("IMG-6 (a): a later round of set N may keep the scenes of set N itself, but not a scene another set also used", () => {
    const usedBySet = [
      { set: 2, scene_ids: ["street"] },
      { set: 3, scene_ids: ["cafe", "street"] },
    ];
    const result = planImageSet({ ...base, n: 6, used_by_set: usedBySet, current_set: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.reused).toBe(false);
    expect(result.scene_ids).toContain("cafe"); // only set 3 used it
    expect(result.scene_ids).not.toContain("street"); // set 2 used it too
    // Without a current set every used scene is out, as before.
    const all = planImageSet({ ...base, n: 6, used_by_set: usedBySet });
    expect(all.ok && all.scene_ids).not.toContain("cafe");
  });

  it("IMG-6 (b): with no fresh scene it reuses the scenes the SKU used longest ago instead of failing", () => {
    const order = scenes.map((s) => s.scene_id); // oldest first
    const result = planImageSet({ ...base, used_scene_ids: order, n: 3 });
    expect(result).toMatchObject({ ok: true, reused: true, scene_ids: ["cafe", "street", "beach"] });
    expect(planImageSet({ ...base, used_scene_ids: order, n: 2 })).toMatchObject({ ok: true, reused: true, scene_ids: ["cafe", "street"] });
  });

  it("IMG-6 (b): reuse only takes scenes of the category; a category with no scene at all is still NO_FRESH_SCENE", () => {
    const mixed = [...scenes, { scene_id: "kitchen_a", categories: ["kitchen"], uses: 0, wins: 0 }];
    const used = ["kitchen_a", ...scenes.map((s) => s.scene_id)];
    const result = planImageSet({ ...base, scenes: mixed, used_scene_ids: used, n: 2 });
    expect(result).toMatchObject({ ok: true, reused: true, scene_ids: ["cafe", "street"] });
    expect(planImageSet({ ...base, category: "pet", used_scene_ids: [] })).toMatchObject({ ok: false, error: { code: "NO_FRESH_SCENE" } });
  });

  it("carries a clean idea into the hint, trimmed; no idea means the AI chooses (empty hint)", () => {
    const result = planImageSet({ ...base, idea: "  bãi biển, ánh hoàng hôn  " });
    expect(result.ok && result.idea).toBe("bãi biển, ánh hoàng hôn");
    expect(ideaHint("bãi biển, ánh hoàng hôn")).toMatch(/bãi biển, ánh hoàng hôn/);
    expect(ideaHint("bãi biển")).toMatch(/new set|không dùng lại/i);
    expect(ideaHint("")).toBe("");
    const none = planImageSet({ ...base });
    expect(none.ok && none.idea).toBe("");
  });

  it("refuses an idea that is too long or names money or a discount number", () => {
    expect(planImageSet({ ...base, idea: "x".repeat(IDEA_MAX_LENGTH + 1) })).toMatchObject({ ok: false, error: { code: "IDEA_TOO_LONG" } });
    for (const idea of ["túi giá $11 nổi bật", "giảm 30% ngày hè", "chỉ 250.000đ", "price 5 usd", "100 riel"]) {
      expect(planImageSet({ ...base, idea })).toMatchObject({ ok: false, error: { code: "IDEA_HAS_NUMBER" } });
    }
    expect(planImageSet({ ...base, idea: "ba người bạn đi dạo, 2 túi cùng màu" }).ok).toBe(true);
  });
});

describe("startImageSet (IMG-3, TSK-1: /images SKU [idea])", () => {
  const NOW = "2026-12-02T10:00:00+07:00";
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
  // Scene rows as the n8n Data Table returns them: JSON text categories, empty counters, extra columns.
  const rawScenes = ["cafe", "street", "beach", "office", "park", "mall"].map((scene_id, id) => ({ id, scene_id, categories: '["fashion_women"]', uses: null, wins: null, active: true, last_used_at: null }));
  const skuRow = { sku: "GF393", status: "launching", category: "fashion_women", scene_ids: '["cafe"]', image_round: 2 };
  const task = (overrides: Record<string, unknown>) => ({ task_id: "GF393-images-01", sku: "GF393", type: "images", run_no: 1, status: "done", step: "images_review", round: 2, input: "{}", ...overrides });
  const start = (overrides: Record<string, unknown> = {}) =>
    startImageSet({ sku: "gf393", idea: "", sku_row: skuRow, source_images: 3, used_scene_ids: ["street"], scenes: rawScenes, task_rows: [], now: NOW, sku_pattern: PATTERN, seed: "s1", ...overrides });

  it("starts set 02 of a SKU whose set 01 exists, whatever its main status, avoiding every scene used in any set", () => {
    const result = start({ idea: "  bãi biển  " });
    expect(result).toMatchObject({
      ok: true,
      sku: "GF393",
      set: 2,
      task_id: "GF393-images-02",
      queued: false,
      message_vi: "Bắt đầu bộ ảnh 02 của GF393.",
      // Always written queued: task_track starts it at once when the lane is free (one start path with the queue).
      change: { type: "images", run_no: 2, status: "queued", step: "images", round: 0, input: { set: 2, idea: "bãi biển" } },
    });
    expect(result).not.toHaveProperty("start");
    if (!result.ok) return;
    expect(result.scene_ids.length).toBeGreaterThan(0);
    expect(result.scene_ids).not.toContain("cafe");
    expect(result.scene_ids).not.toContain("street");
  });

  it("never takes set 01 (the default flow's), even for a SKU without set 01 or task rows; the next set follows the task rows", () => {
    expect(start({ sku_row: { ...skuRow, scene_ids: "" }, used_scene_ids: [] })).toMatchObject({ ok: true, set: 2 });
    expect(start({ task_rows: [task({}), task({ task_id: "GF393-images-02", run_no: 2, status: "done" })] })).toMatchObject({ ok: true, set: 3, queued: false });
  });

  it("queues behind an image task of the SKU that is queued or running and says so (KQT-7)", () => {
    const stateVi: Record<string, string> = { queued: "đang xếp hàng", running: "đang chạy" };
    for (const status of ["queued", "running"]) {
      const result = start({ task_rows: [task({ status })] });
      expect(result).toMatchObject({ ok: true, set: 2, queued: true, change: { status: "queued", run_no: 2 }, message_vi: `Bộ ảnh 02 của GF393 xếp hàng sau: bộ ảnh 01 (${stateVi[status]}). Mỗi SKU chạy một bộ ảnh một lúc; bộ ảnh 02 tự chạy khi bộ ảnh trước xong.` });
    }
    expect(start({ task_rows: [task({ status: "blocked" })] })).toMatchObject({ ok: true, queued: false }); // a blocked task does not hold the lane
    expect(start({ task_rows: [task({ status: "waiting" })] })).toMatchObject({ ok: true, queued: false, change: { status: "queued" } }); // KQT-6: a set waiting for review does not hold the lane
    expect(start({ task_rows: [task({ type: "post", task_id: "GF393-post-01", status: "running" })] })).toMatchObject({ ok: true, queued: false }); // other types run side by side
  });

  it("refuses with a Vietnamese reason: no SKU row, no source photo, no category, a bad idea, no fresh scene, a bad SKU", () => {
    expect(start({ sku_row: null })).toMatchObject({ ok: false, error: { code: "SKU_NOT_FOUND" } });
    expect(start({ source_images: 0 })).toMatchObject({ ok: false, error: { code: "NO_SOURCE_PHOTOS" } });
    expect(start({ sku_row: { ...skuRow, category: " " } })).toMatchObject({ ok: false, error: { code: "CATEGORY_MISSING" } });
    expect(start({ idea: "giảm 30%" })).toMatchObject({ ok: false, error: { code: "IDEA_HAS_NUMBER" } });
    // IMG-6 (b): no fresh scene reuses the oldest ones (the stored `scene_ids` come first) instead of refusing.
    expect(start({ used_scene_ids: rawScenes.map((s) => s.scene_id) })).toMatchObject({ ok: true, reused: true, scene_ids: ["cafe", "street", "beach", "office", "park"] });
    expect(start({ sku_row: { ...skuRow, category: "pet" } })).toMatchObject({ ok: false, error: { code: "NO_FRESH_SCENE" } });
    expect(start({ sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    const refused = start({ source_images: 0 });
    expect(!refused.ok && refused.error.message_vi).toContain("GF393");
  });
});
