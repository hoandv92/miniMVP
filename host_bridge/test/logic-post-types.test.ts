import { describe, expect, it } from "vitest";
import { ALWAYS_POST_TYPES, POST_TYPES, POST_TYPES_PER_ROUND, POST_TYPE_LABELS_VI, PostType, pickPostTypes } from "../src/logic/post-types.js";

describe("post types (TXT-1, AIDA)", () => {
  it("has exactly the three AIDA hook angles", () => {
    expect([...POST_TYPES].sort()).toEqual(["aida_curiosity", "aida_pain", "aida_result"]);
    expect(PostType.Curiosity).toBe("aida_curiosity");
    expect(PostType.Pain).toBe("aida_pain");
    expect(PostType.Result).toBe("aida_result");
    expect(POST_TYPES_PER_ROUND).toBe(3);
    expect([...ALWAYS_POST_TYPES].sort()).toEqual([...POST_TYPES].sort());
  });

  it("names every type in Vietnamese and never has a customer story or a scarcity type", () => {
    for (const type of POST_TYPES) {
      expect(POST_TYPE_LABELS_VI[type]).toMatch(/AIDA/);
    }
    expect(POST_TYPES.join(",")).not.toMatch(/story|customer|scarcity|restock|feature|offer/);
  });
});

describe("pickPostTypes", () => {
  it("returns the three AIDA types, whatever the promo and restock", () => {
    const inputs = [{}, { promo: "còn 20 suất" }, { restock: true }, { promo: "đến hết 30/11", restock: "yes" }];
    for (const input of inputs) {
      for (let seed = 0; seed < 30; seed += 1) {
        const result = pickPostTypes({ ...input, seed });
        expect([...result.types].sort()).toEqual([...POST_TYPES].sort());
        expect(result.available).toEqual([...POST_TYPES]);
      }
    }
  });

  it("is deterministic for a seed and varies the order across seeds", () => {
    expect(pickPostTypes({ seed: "GM300:2" })).toEqual(pickPostTypes({ seed: "GM300:2" }));
    const orders = new Set<string>();
    for (let seed = 0; seed < 40; seed += 1) {
      orders.add(pickPostTypes({ seed }).types.join(","));
    }
    expect(orders.size).toBeGreaterThan(1);
  });
});
