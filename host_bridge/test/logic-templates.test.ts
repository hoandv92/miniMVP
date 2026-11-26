import { describe, expect, it } from "vitest";
import { TEMPLATE_PLACEHOLDERS, appendSku, fillTemplates, formatPrice } from "../src/logic/templates.js";

const OFFER = "{PROMO}\nGiá chỉ {PRICE}. Chị muốn màu nào ạ?";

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
      texts: { intro_km: "សួស្តី #{FULL_NAME}! សូមស្វាគមន៍", offer_km: OFFER },
      values: { PRICE: 29, PROMO: "Giảm 30% cho 50 khách đầu" },
    });
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.unfilled_placeholders).toEqual([]);
    expect(result.filled).toEqual({
      intro_km: "សួស្តី #{FULL_NAME}! សូមស្វាគមន៍",
      offer_km: "Giảm 30% cho 50 khách đầu\nGiá chỉ $29. Chị muốn màu nào ạ?",
    });
  });

  it("fills only {PRICE} and {PROMO}: the shop name and the policy are gone (amend 2026-11-25)", () => {
    expect(TEMPLATE_PLACEHOLDERS).toEqual(["{PRICE}", "{PROMO}"]);
  });

  it("reports a leftover {POLICY} as an unfilled placeholder (policy removed, amend 2026-11-25)", () => {
    const result = fillTemplates({ texts: { offer: "{POLICY} Giá {PRICE}." }, values: { PRICE: 29 } });
    expect(result.ok).toBe(false);
    expect(result.unfilled_placeholders).toEqual([{ text: "offer", placeholder: "{POLICY}" }]);
    expect(result.errors.map((error) => error.code)).toEqual(["PLACEHOLDER_UNFILLED"]);
    expect(result.errors[0]?.action_vi).not.toContain("POLICY");
  });

  it("fills a placeholder each time it appears", () => {
    const result = fillTemplates({ texts: { offer: "Giá {PRICE}. Nhắc lại: {PRICE}." }, values: { PRICE: 29 } });
    expect(result.filled.offer).toBe("Giá $29. Nhắc lại: $29.");
  });

  it("does not read replacement patterns inside a value", () => {
    const result = fillTemplates({ texts: { offer: "{PROMO} {PRICE}" }, values: { PRICE: "29", PROMO: "Giữ $& và $1 nguyên văn" } });
    expect(result.filled.offer).toBe("Giữ $& và $1 nguyên văn $29");
  });

  it("needs no PROMO when the texts do not use it", () => {
    const result = fillTemplates({ texts: { offer: "Giá {PRICE}. Chị lấy màu nào?" }, values: { PRICE: 29 } });
    expect(result).toEqual({ ok: true, filled: { offer: "Giá $29. Chị lấy màu nào?" }, unfilled_placeholders: [], errors: [] });
  });

  it("reports PROMO left in a text when it has no value, even when empty", () => {
    const result = fillTemplates({ texts: { offer: OFFER }, values: { PRICE: 29, PROMO: "  " } });
    expect(result.ok).toBe(false);
    expect(result.unfilled_placeholders).toEqual([{ text: "offer", placeholder: "{PROMO}" }]);
    expect(result.filled.offer).toContain("{PROMO}");
    expect(result.errors.map((error) => error.code)).toEqual(["PLACEHOLDER_UNFILLED"]);
    expect(result.errors[0]?.message_vi).toContain("offer");
  });

  it("reports unknown and mangled placeholders, {SHOP} included, keeping only #{FULL_NAME}", () => {
    const result = fillTemplates({
      texts: { intro: "Chào #{FULL_NAME} #{PHONE} {SHOP}", offer: "{ PRICE } {GIÁ} ｛SHOP｝ {PRICE}" },
      values: { PRICE: 29 },
    });
    expect(result.ok).toBe(false);
    expect(result.unfilled_placeholders).toEqual([
      { text: "intro", placeholder: "#{PHONE}" },
      { text: "intro", placeholder: "{SHOP}" },
      { text: "offer", placeholder: "{ PRICE }" },
      { text: "offer", placeholder: "{GIÁ}" },
      { text: "offer", placeholder: "｛SHOP｝" },
    ]);
    expect(result.filled.offer).toBe("{ PRICE } {GIÁ} ｛SHOP｝ $29");
  });

  it("refuses a bad price and fills nothing", () => {
    for (const PRICE of [0, -1, "abc", "", "1e3"]) {
      const result = fillTemplates({ texts: { offer: "Giá {PRICE}" }, values: { PRICE } });
      expect(result.ok).toBe(false);
      expect(result.filled).toEqual({});
      expect(result.errors.map((error) => error.code)).toEqual(["PRICE_INVALID"]);
    }
  });
});

describe("appendSku", () => {
  it("ends the post with a blank line and (SKU)", () => {
    expect(appendSku("Túi da mềm, nhắn tin ngay nhé!", "GF393")).toEqual({ ok: true, text: "Túi da mềm, nhắn tin ngay nhé!\n\n(GF393)", errors: [] });
  });

  it("drops trailing spaces and blank lines before the suffix", () => {
    expect(appendSku("កាបូបស្អាត។ \n\n  ", "H018").text).toBe("កាបូបស្អាត។\n\n(H018)");
  });

  it("is idempotent when the text already ends with the same (SKU)", () => {
    const once = appendSku("Túi da mềm.", "GM300").text;
    expect(appendSku(once, "GM300")).toEqual({ ok: true, text: once, errors: [] });
    expect(appendSku(`${once}  \n`, "GM300").text).toBe(once);
  });

  it("still appends when the text ends with another SKU or the SKU without brackets", () => {
    expect(appendSku("Túi.\n\n(GM300)", "GF393").text).toBe("Túi.\n\n(GM300)\n\n(GF393)");
    expect(appendSku("Túi GF393", "GF393").text).toBe("Túi GF393\n\n(GF393)");
  });

  it("refuses an SKU that does not match the default pattern", () => {
    for (const sku of ["", "gf393", "G1", "1GF393", "GF 393", "GF-393", "GF393)", "A".repeat(17)]) {
      const result = appendSku("Túi da mềm.", sku);
      expect(result.ok).toBe(false);
      expect(result.text).toBe("");
      expect(result.errors.map((error) => error.code)).toEqual(["SKU_INVALID"]);
    }
  });

  it("checks the SKU against settings.sku_pattern when given", () => {
    expect(appendSku("Túi.", "gf-393", { skuPattern: "^[a-z]{2}-[0-9]{3}$" }).text).toBe("Túi.\n\n(gf-393)");
    expect(appendSku("Túi.", "GF393", { skuPattern: "^[a-z]{2}-[0-9]{3}$" }).ok).toBe(false);
  });

  it("refuses an empty text", () => {
    const result = appendSku(" \n ", "GF393");
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(["TEXT_EMPTY"]);
  });
});
