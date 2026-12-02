import { describe, expect, it } from "vitest";
import { IDEA_MAX_LENGTH, ideaHint, planImageSet } from "../src/logic/image-set.js";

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
    expect(planImageSet({ ...base, used_scene_ids: scenes.map((s) => s.scene_id) })).toMatchObject({ ok: false, error: { code: "NO_FRESH_SCENE" } });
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
