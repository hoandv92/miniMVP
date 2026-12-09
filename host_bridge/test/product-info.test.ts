import { describe, expect, it } from "vitest";
import { parseProductInfo } from "../src/logic/product-info.js";

const FANPAGES = ["golden_home", "homehub", "steelman", "koko"];
const ok = (text: string) => parseProductInfo(text, { fanpageKeys: FANPAGES });

describe("parseProductInfo", () => {
  it("parses the full example", () => {
    const result = ok("fanpages: golden_home\nsell_price_usd: 29\npromo: Giảm 30% cho 50 khách đầu tiên\nrestock: no");
    expect(result.errors).toEqual([]);
    expect(result.fields).toEqual({ fanpages: ["golden_home"], sell_price_usd: 29, promo: "Giảm 30% cho 50 khách đầu tiên", restock: false });
  });

  it("accepts several fanpages, a decimal price and optional budget_vnd", () => {
    const result = ok("fanpages: golden_home, homehub\nsell_price_usd: 29.5\nbudget_vnd: 300000");
    expect(result.errors).toEqual([]);
    expect(result.fields.fanpages).toEqual(["golden_home", "homehub"]);
    expect(result.fields.sell_price_usd).toBe(29.5);
    expect(result.fields.budget_vnd).toBe(300000);
  });

  it("allows an empty promo and ignores blank and # comment lines; keeps unknown keys as text", () => {
    const result = ok("# ghi chú\n\nfanpages: koko\nsell_price_usd: 10\npromo:\nsupplier: ABC");
    expect(result.errors).toEqual([]);
    expect(result.fields.promo).toBe("");
    expect(result.fields.supplier).toBe("ABC");
  });

  it("reads the ad targeting keys: ages 18-65, low <= high, gender all/nam/nữ (INT-3, ADS-1 amend 2026-12-04)", () => {
    const result = ok("fanpages: koko\nsell_price_usd: 10\nad_age_min: 25\nad_age_max: 40\nad_gender: nữ");
    expect(result.errors).toEqual([]);
    expect(result.fields).toMatchObject({ ad_age_min: 25, ad_age_max: 40, ad_gender: "female" });
    expect(ok("fanpages: koko\nsell_price_usd: 10\nad_gender: Tất cả").fields.ad_gender).toBe("all");
    expect(ok("fanpages: koko\nsell_price_usd: 10\nad_gender: nam").fields.ad_gender).toBe("male");
    const codes = (text: string) => ok(`fanpages: koko\nsell_price_usd: 10\n${text}`).errors.map((error) => error.code);
    expect(codes("ad_age_min: 17")).toEqual(["AD_AGE_INVALID"]);
    expect(codes("ad_age_max: 66")).toEqual(["AD_AGE_INVALID"]);
    expect(codes("ad_age_min: x")).toEqual(["AD_AGE_INVALID"]);
    expect(codes("ad_age_min: 40\nad_age_max: 30")).toEqual(["AD_AGE_ORDER"]);
    expect(codes("ad_gender: robot")).toEqual(["AD_GENDER_INVALID"]);
  });

  it("requires fanpages and sell_price_usd", () => {
    const result = ok("promo: x");
    expect(result.errors.map((e) => e.code).sort()).toEqual(["FANPAGES_MISSING", "PRICE_MISSING"]);
    expect(result.errors[0]?.message_vi).not.toBe("");
    expect(result.errors[0]?.action_vi).not.toBe("");
    expect(result.fields).toEqual({});
  });

  it("rejects a price that is not a positive number", () => {
    for (const value of ["0", "-5", "abc", "29$", "29,5", "1e3"]) {
      expect(ok(`fanpages: koko\nsell_price_usd: ${value}`).errors.map((e) => e.code)).toContain("PRICE_INVALID");
    }
  });

  it("rejects unknown fanpage keys when the known list is given, and bad key syntax", () => {
    expect(ok("fanpages: nowhere\nsell_price_usd: 5").errors[0]?.code).toBe("FANPAGE_UNKNOWN");
    expect(ok("fanpages: Golden Home\nsell_price_usd: 5").errors[0]?.code).toBe("FANPAGE_INVALID");
    expect(parseProductInfo("fanpages: nowhere\nsell_price_usd: 5").errors).toEqual([]);
  });

  it.each(["Giảm 30 đô", "Còn 20$", "chỉ 5 USD", "giảm 50000 VND", "giảm 20k", "giá 2000 ៛", "20 đ", "20đ", "0.5 dollar", "giảm 100 đồng"])("rejects promo with money: %s", (promo) => {
    expect(ok(`fanpages: koko\nsell_price_usd: 5\npromo: ${promo}`).errors.map((e) => e.code)).toContain("PROMO_HAS_MONEY");
  });

  it.each(["Giảm 30% cho 50 khách đầu tiên", "Tặng quà, số lượng 100", "Mua 2 tặng 1"])("accepts promo without money: %s", (promo) => {
    expect(ok(`fanpages: koko\nsell_price_usd: 5\npromo: ${promo}`).errors).toEqual([]);
  });

  it("validates restock and budget_vnd", () => {
    expect(ok("fanpages: koko\nsell_price_usd: 5\nrestock: yes").fields.restock).toBe(true);
    expect(ok("fanpages: koko\nsell_price_usd: 5\nrestock: maybe").errors[0]?.code).toBe("RESTOCK_INVALID");
    expect(ok("fanpages: koko\nsell_price_usd: 5\nbudget_vnd: -1").errors[0]?.code).toBe("BUDGET_INVALID");
    expect(ok("fanpages: koko\nsell_price_usd: 5\nbudget_vnd: 1.5").errors[0]?.code).toBe("BUDGET_INVALID");
  });

  it("rejects duplicate keys and lines without a colon", () => {
    expect(ok("fanpages: koko\nfanpages: homehub\nsell_price_usd: 5").errors[0]?.code).toBe("KEY_DUPLICATE");
    expect(ok("fanpages koko\nsell_price_usd: 5").errors.map((e) => e.code)).toContain("LINE_FORMAT");
  });

  it("returns no fields when anything is wrong", () => {
    const result = ok("fanpages: koko\nsell_price_usd: abc");
    expect(result.fields).toEqual({});
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("handles an empty file", () => {
    expect(ok("   \n").errors.map((e) => e.code).sort()).toEqual(["FANPAGES_MISSING", "PRICE_MISSING"]);
  });
});
