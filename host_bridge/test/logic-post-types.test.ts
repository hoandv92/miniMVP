import { describe, expect, it } from "vitest";
import { ALWAYS_POST_TYPES, POST_TYPES, POST_TYPES_PER_ROUND, pickPostTypes, promoHasScarcity } from "../src/logic/post-types.js";

describe("promoHasScarcity", () => {
  it.each([
    "Giảm 30% cho 50 khách đầu tiên",
    "Tặng túi vải đến hết 30/11",
    "Chỉ còn 20 suất ưu đãi",
    "còn 20 suất",
    "Giới hạn 100 sản phẩm",
    "Ưu đãi trong 3 ngày",
    "Áp dụng đến hết ngày 5",
    "Giảm 20% hết tháng 12",
    "Giảm 10% đến 30/11/2026",
    "Giảm 30% cho 𝟓𝟎 khách đầu tiên",
  ])("finds a quantity or a deadline in %j", (promo) => {
    expect(promoHasScarcity(promo)).toBe(true);
  });

  it.each(["Giảm 30%", "Giảm 12.5% toàn bộ", "Mua 2 tặng 1", "Freeship nội thành", "", "Số lượng có hạn"])("finds none in %j", (promo) => {
    expect(promoHasScarcity(promo)).toBe(false);
  });
});

describe("pickPostTypes", () => {
  it("uses the three always-available types when nothing else applies", () => {
    const result = pickPostTypes({ seed: "A0123:1" });
    expect([...result.types].sort()).toEqual([...ALWAYS_POST_TYPES].sort());
    expect(result.available).toEqual([...ALWAYS_POST_TYPES]);
  });

  it("adds scarcity only when the promo has a quantity or a deadline", () => {
    expect(pickPostTypes({ promo: "Giảm 30%", seed: 1 }).types).not.toContain("scarcity");
    const result = pickPostTypes({ promo: "Giảm 30% cho 50 khách đầu tiên", seed: 1 });
    expect(result.types).toContain("scarcity");
    expect(result.available).toContain("scarcity");
  });

  it.each([true, "yes", "YES", " true "])("adds restock when restock is %j", (restock) => {
    expect(pickPostTypes({ restock, seed: 1 }).types).toContain("restock");
  });

  it.each([false, "no", "", undefined, "maybe"])("leaves restock out when restock is %j", (restock) => {
    expect(pickPostTypes({ restock, seed: 1 }).types).not.toContain("restock");
  });

  it("includes both conditional types and one always-available type", () => {
    const result = pickPostTypes({ promo: "còn 20 suất", restock: "yes", seed: "x" });
    expect(result.types).toHaveLength(POST_TYPES_PER_ROUND);
    expect(result.types).toEqual(expect.arrayContaining(["scarcity", "restock"]));
    const rest = result.types.filter((type) => type !== "scarcity" && type !== "restock");
    expect(rest).toHaveLength(1);
    expect(ALWAYS_POST_TYPES).toContain(rest[0]);
  });

  it("always returns exactly 3 distinct known types, never a customer story", () => {
    const inputs = [{}, { promo: "còn 20 suất" }, { restock: true }, { promo: "đến hết 30/11", restock: "yes" }];
    for (const input of inputs) {
      for (let seed = 0; seed < 30; seed += 1) {
        const { types } = pickPostTypes({ ...input, seed });
        expect(types).toHaveLength(POST_TYPES_PER_ROUND);
        expect(new Set(types).size).toBe(POST_TYPES_PER_ROUND);
        for (const type of types) {
          expect(POST_TYPES).toContain(type);
        }
        expect(types.join(",")).not.toMatch(/story|customer/);
      }
    }
  });

  it("is deterministic for a seed and varies the filler across seeds", () => {
    const input = { promo: "còn 20 suất" };
    expect(pickPostTypes({ ...input, seed: "GM300:2" })).toEqual(pickPostTypes({ ...input, seed: "GM300:2" }));
    const fillers = new Set<string>();
    for (let seed = 0; seed < 40; seed += 1) {
      fillers.add([...pickPostTypes({ ...input, seed }).types].sort().join(","));
    }
    expect(fillers.size).toBeGreaterThan(1);
  });
});
