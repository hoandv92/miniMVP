import { describe, expect, it } from "vitest";
import { fillTemplates, formatPrice } from "../src/logic/templates.js";

const OFFER = "{POLICY}\n{PROMO}\nGiá chỉ {PRICE}. Chị muốn màu nào ạ?";

describe("formatPrice", () => {
  it("renders a whole price as $N from a number or a numeric string", () => {
    expect(formatPrice(29)).toBe("$29");
    expect(formatPrice("29")).toBe("$29");
    expect(formatPrice(" 29 ")).toBe("$29");
    expect(formatPrice("29.0")).toBe("$29");
  });

  it("keeps a decimal price without rounding it", () => {
    expect(formatPrice(29.5)).toBe("$29.5");
    expect(formatPrice("29.50")).toBe("$29.5");
  });

  it("refuses a price that is not a positive plain number", () => {
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1e21, "0", "-5", "", "abc", "29$", "$29", "1e3", "29,5"]) {
      expect(formatPrice(bad)).toBeNull();
    }
  });
});

describe("fillTemplates", () => {
  it("fills every placeholder and leaves the Pancake variable alone", () => {
    const result = fillTemplates({
      texts: { intro_km: "សួស្តី #{FULL_NAME}! {SHOP} សូមស្វាគមន៍", offer_km: OFFER },
      values: { PRICE: 29, PROMO: "Giảm 30% cho 50 khách đầu", POLICY: "Đổi trả trong 7 ngày", SHOP: "Koko" },
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.unfilled_placeholders).toEqual([]);
    expect(result.filled).toEqual({
      intro_km: "សួស្តី #{FULL_NAME}! Koko សូមស្វាគមន៍",
      offer_km: "Đổi trả trong 7 ngày\nGiảm 30% cho 50 khách đầu\nGiá chỉ $29. Chị muốn màu nào ạ?",
    });
  });

  it("fills a placeholder each time it appears", () => {
    const result = fillTemplates({ texts: { post: "{SHOP} xin chào. Nhắn {SHOP} nhé." }, values: { PRICE: 29, SHOP: "Koko" } });
    expect(result.filled.post).toBe("Koko xin chào. Nhắn Koko nhé.");
  });

  it("does not read replacement patterns inside a value", () => {
    const result = fillTemplates({ texts: { offer: "{POLICY} {PRICE}" }, values: { PRICE: "29", POLICY: "Giữ $& và $1 nguyên văn", SHOP: "Koko" } });
    expect(result.filled.offer).toBe("Giữ $& và $1 nguyên văn $29");
  });

  it("needs no PROMO or POLICY when the texts do not use them", () => {
    const result = fillTemplates({ texts: { offer: "Giá {PRICE}. Chị lấy màu nào?" }, values: { PRICE: 29, SHOP: "Koko" } });
    expect(result).toEqual({ ok: true, filled: { offer: "Giá $29. Chị lấy màu nào?" }, unfilled_placeholders: [], errors: [] });
  });

  it("reports PROMO and POLICY left in a text when they have no value, even when empty", () => {
    const result = fillTemplates({ texts: { offer: OFFER }, values: { PRICE: 29, PROMO: "  ", SHOP: "Koko" } });
    expect(result.ok).toBe(false);
    expect(result.unfilled_placeholders).toEqual([
      { text: "offer", placeholder: "{POLICY}" },
      { text: "offer", placeholder: "{PROMO}" },
    ]);
    expect(result.filled.offer).toContain("{POLICY}");
    expect(result.errors.map((error) => error.code)).toEqual(["PLACEHOLDER_UNFILLED"]);
    expect(result.errors[0]?.message_vi).toContain("offer");
  });

  it("reports unknown and mangled placeholders, keeping only #{FULL_NAME}", () => {
    const result = fillTemplates({
      texts: { intro: "Chào #{FULL_NAME} #{PHONE}", offer: "{ PRICE } {GIÁ} ｛SHOP｝" },
      values: { PRICE: 29, SHOP: "Koko" },
    });
    expect(result.unfilled_placeholders).toEqual([
      { text: "intro", placeholder: "#{PHONE}" },
      { text: "offer", placeholder: "{ PRICE }" },
      { text: "offer", placeholder: "{GIÁ}" },
    ]);
    expect(result.filled.offer).toBe("{ PRICE } {GIÁ} Koko");
  });

  it("refuses a bad price and fills nothing", () => {
    for (const PRICE of [0, -1, "abc", "", "1e3"]) {
      const result = fillTemplates({ texts: { offer: "Giá {PRICE}" }, values: { PRICE, SHOP: "Koko" } });
      expect(result.ok).toBe(false);
      expect(result.filled).toEqual({});
      expect(result.errors.map((error) => error.code)).toEqual(["PRICE_INVALID"]);
    }
  });

  it("refuses an empty shop name", () => {
    const result = fillTemplates({ texts: { post: "{SHOP}" }, values: { PRICE: 29, SHOP: " " } });
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(["SHOP_EMPTY"]);
  });
});
