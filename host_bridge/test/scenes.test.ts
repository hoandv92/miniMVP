import { describe, expect, it } from "vitest";
import { pickScenes, type SceneRecord } from "../src/logic/scenes.js";

function makeScenes(): SceneRecord[] {
  return [
    { scene_id: "w1", categories: ["kitchen"], uses: 10, wins: 8, active: true }, // 0.80
    { scene_id: "w2", categories: ["kitchen"], uses: 10, wins: 6, active: true }, // 0.60
    { scene_id: "w3", categories: ["kitchen"], uses: 10, wins: 5, active: true }, // 0.50
    { scene_id: "w4", categories: ["kitchen"], uses: 10, wins: 4, active: true }, // 0.40
    { scene_id: "w5", categories: ["kitchen"], uses: 10, wins: 3, active: true }, // 0.30
    { scene_id: "w6", categories: ["kitchen"], uses: 10, wins: 2, active: true }, // 0.20
    { scene_id: "w7", categories: ["kitchen"], uses: 10, wins: 1, active: true }, // 0.10
    { scene_id: "e1", categories: ["kitchen"], uses: 0, wins: 0, active: true },
    { scene_id: "e2", categories: ["kitchen"], uses: 0, wins: 0, active: true },
    { scene_id: "e3", categories: ["kitchen"], uses: 1, wins: 0, active: true },
    { scene_id: "e4", categories: ["kitchen"], uses: 3, wins: 0, active: true },
    { scene_id: "off", categories: ["kitchen"], uses: 5, wins: 5, active: false },
    { scene_id: "other_cat", categories: ["car"], uses: 2, wins: 2, active: true },
    { scene_id: "all_1", categories: '["all"]', uses: 0, wins: 0, active: true },
    { scene_id: "all_2", categories: ["home_living", "all"], uses: 4, wins: 2, active: true },
    { scene_id: "all_3", categories: ["all"], uses: 0, wins: 0, active: true },
  ];
}

describe("pickScenes", () => {
  it("picks ~70% winners ranked by wins/uses and ~30% explore (untested/low-use), ignoring inactive and other categories", () => {
    const res = pickScenes({
      category: "kitchen",
      scenes: makeScenes(),
      recent_scene_ids: [],
      n: 10,
      explore_ratio: 0.3,
      seed: "sku-1",
    });
    expect(res.scene_ids).toHaveLength(10);
    // 7 winners (w1..w7) + 3 explore (e1, e2, e3 — least used first)
    expect(res.scene_ids.slice(0, 7)).toEqual(["w1", "w2", "w3", "w4", "w5", "w6", "w7"]);
    expect(new Set(res.scene_ids.slice(7))).toEqual(new Set(["e1", "e2", "e3"]));
    expect(res.scene_ids).not.toContain("off");
    expect(res.scene_ids).not.toContain("other_cat");
  });

  it("excludes recent_scene_ids and produces identical output for the same seed, different for another seed on ties", () => {
    const tiePool: SceneRecord[] = Array.from({ length: 12 }, (_, idx) => ({
      scene_id: `s${idx + 1}`,
      categories: ["beauty"],
      uses: 0,
      wins: 0,
      active: true,
    }));
    const a1 = pickScenes({ category: "beauty", scenes: tiePool, recent_scene_ids: ["s1", "s2"], n: 5, explore_ratio: 0.3, seed: 42 });
    const a2 = pickScenes({ category: "beauty", scenes: tiePool, recent_scene_ids: ["s1", "s2"], n: 5, explore_ratio: 0.3, seed: 42 });
    const b = pickScenes({ category: "beauty", scenes: tiePool, recent_scene_ids: ["s1", "s2"], n: 5, explore_ratio: 0.3, seed: 999 });
    expect(a1.scene_ids).toEqual(a2.scene_ids);
    expect(a1.scene_ids).not.toEqual(b.scene_ids);
    expect(a1.scene_ids).not.toContain("s1");
    expect(a1.scene_ids).not.toContain("s2");
  });

  it("supplements with 'all' category scenes when the target category has fewer than n candidates", () => {
    const sparse: SceneRecord[] = [
      { scene_id: "pet_1", categories: '["pet"]', uses: 2, wins: 1, active: true },
      { scene_id: "pet_2", categories: ["pet"], uses: 0, wins: 0, active: true },
      { scene_id: "gen_w", categories: ["all"], uses: 4, wins: 3, active: true },
      { scene_id: "gen_e1", categories: '["all"]', uses: 0, wins: 0, active: true },
      { scene_id: "gen_e2", categories: "all;outdoor", uses: 0, wins: 0, active: true },
      { scene_id: "gen_e3", categories: ["all"], uses: 1, wins: 0, active: true },
    ];
    const res = pickScenes({ category: "pet", scenes: sparse, recent_scene_ids: [], n: 5, explore_ratio: 0.3, seed: "pet-seed" });
    expect(res.scene_ids).toHaveLength(5);
    expect(res.scene_ids).toContain("pet_1");
    expect(res.scene_ids).toContain("pet_2");
    expect(res.scene_ids).toContain("gen_w");
  });

  it("backfills when Day 1 has zero winners anywhere", () => {
    const cold: SceneRecord[] = Array.from({ length: 8 }, (_, i) => ({
      scene_id: `cold_${i + 1}`,
      categories: ["tools"],
      uses: 0,
      wins: 0,
      active: true,
    }));
    const res = pickScenes({ category: "tools", scenes: cold, n: 5, explore_ratio: 0.3, seed: "day1" });
    expect(res.scene_ids).toHaveLength(5);
    expect(new Set(res.scene_ids).size).toBe(5);
  });
});
