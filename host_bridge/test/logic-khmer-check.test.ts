import { describe, expect, it } from "vitest";
import { type KhmerCheckInput, checkKhmer, vietnameseWords } from "../src/logic/khmer-check.js";

const SHOP = "កូកូ";
const PROMO_KM = "បញ្ចុះតម្លៃ 30% សម្រាប់អតិថិជន 50 នាក់ដំបូង";
const PROMO_VI = "Giảm 30% cho 50 khách đầu tiên";
const POLICY_KM = "ប្តូរបានក្នុងរយៈពេល ៧ ថ្ងៃ";

function texts(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    post_km: `កាបូបស្អាតពី ${SHOP} ។ ផ្ញើសារមកយើងខ្ញុំ!`,
    intro_km: `សួស្តី #{FULL_NAME}! ${SHOP} សូមណែនាំកាបូបថ្មី។`,
    offer_km: `${PROMO_KM}\nតម្លៃ $29 ។ តើបងចង់បានពណ៌អ្វី?`,
    promo_km: PROMO_KM,
    ...overrides,
  };
}

function input(overrides: Partial<KhmerCheckInput> = {}): KhmerCheckInput {
  return { texts: texts(), shop_name_km: SHOP, price: 29, allowed_numbers: [PROMO_VI], ...overrides };
}

const codes = (value: KhmerCheckInput) => checkKhmer(value).errors.map((error) => error.code);
const textsOf = (value: KhmerCheckInput, code: string) => checkKhmer(value).errors.filter((error) => error.code === code).map((error) => error.text);

describe("vietnameseWords", () => {
  it("finds Vietnamese words with diacritics or đ, never Khmer or plain Latin", () => {
    expect(vietnameseWords("កាបូប sản phẩm ស្អាត đẹp Koko")).toEqual(["sản", "phẩm", "đẹp"]);
    expect(vietnameseWords("ĐẸP QUÁ")).toEqual(["ĐẸP", "QUÁ"]);
    expect(vietnameseWords("Koko Müller ស្អាត dep")).toEqual([]);
  });

  it("sees decomposed and bold Vietnamese letters", () => {
    expect(vietnameseWords("sản")).toEqual(["sản"]);
    expect(vietnameseWords("𝐝𝐞̣𝐩")).toHaveLength(1);
  });
});

describe("checkKhmer", () => {
  it("passes good final Khmer texts", () => {
    expect(checkKhmer(input())).toEqual({ ok: true, errors: [] });
  });

  it("blocks Vietnamese words left inside Khmer and names the text", () => {
    const result = checkKhmer(input({ texts: texts({ post_km: `${SHOP} កាបូប sản phẩm ស្អាត`, intro_km: `សួស្តី #{FULL_NAME}! ${SHOP} đẹp` }) }));
    expect(result.ok).toBe(false);
    expect(result.errors.filter((error) => error.code === "KHMER_VIETNAMESE_LEFT").map((error) => error.text)).toEqual(["post_km", "intro_km"]);
    expect(result.errors[0]?.message_vi).toContain("post_km");
    expect(result.errors[0]?.message_vi).toContain("sản phẩm");
  });

  it("allows plain Latin brand words", () => {
    expect(checkKhmer(input({ texts: texts({ post_km: `${SHOP} កាបូប Samsonite ស្អាត` }) })).ok).toBe(true);
  });

  it("blocks a number that is neither the price nor a promo number, in any digit script", () => {
    for (const stray of ["2026", "𝟒𝟗", "៤៩", "４９"]) {
      const value = input({ texts: texts({ post_km: `${SHOP} កាបូប ${stray} ស្អាត` }) });
      expect(codes(value)).toEqual(["KHMER_NUMBER_NOT_ALLOWED"]);
      expect(textsOf(value, "KHMER_NUMBER_NOT_ALLOWED")).toEqual(["post_km"]);
    }
  });

  it("treats Khmer and bold digits equal to an allowed number as allowed", () => {
    const value = input({ texts: texts({ promo_km: "បញ្ចុះតម្លៃ ៣០% សម្រាប់អតិថិជន 𝟓𝟎 នាក់", post_km: `${SHOP} ៥០ នាក់ដំបូង` }) });
    expect(checkKhmer(value)).toEqual({ ok: true, errors: [] });
  });

  it("reads allowed numbers from plain numbers or from the promo text itself", () => {
    expect(checkKhmer(input({ allowed_numbers: ["30", "50"] })).ok).toBe(true);
    expect(codes(input({ allowed_numbers: [] }))).toEqual(["KHMER_NUMBER_NOT_ALLOWED", "KHMER_NUMBER_NOT_ALLOWED"]);
  });

  it("blocks when the Khmer shop name is missing from the post or the intro", () => {
    const value = input({ texts: texts({ post_km: "កាបូបស្អាត។", intro_km: "សួស្តី #{FULL_NAME}!" }) });
    expect(textsOf(value, "KHMER_SHOP_NAME_MISSING")).toEqual(["post_km", "intro_km"]);
    expect(checkKhmer(value).errors[0]?.message_vi).toContain(SHOP);
  });

  it("lets the caller choose which texts must name the shop, and skips the check without a Khmer shop name", () => {
    const value = input({ texts: texts({ intro_km: "សួស្តី #{FULL_NAME}!" }), shop_name_texts: ["post_km"] });
    expect(checkKhmer(value).ok).toBe(true);
    expect(checkKhmer(input({ shop_name_km: "", texts: texts({ post_km: "កាបូបស្អាត។", intro_km: "សួស្តី #{FULL_NAME}!" }) })).ok).toBe(true);
  });

  it("ignores digits that belong to the shop name", () => {
    const shop = "កូកូ 168";
    const value = input({ shop_name_km: shop, texts: texts({ post_km: `${shop} កាបូប`, intro_km: `សួស្តី #{FULL_NAME}! ${shop}` }) });
    expect(checkKhmer(value)).toEqual({ ok: true, errors: [] });
  });

  it("blocks a placeholder left in a final text but keeps #{FULL_NAME}", () => {
    const value = input({ texts: texts({ offer_km: "{PROMO}\nតម្លៃ $29 ｛SHOP｝" }) });
    expect(codes(value)).toEqual(["KHMER_PLACEHOLDER_LEFT"]);
    expect(checkKhmer(value).errors[0]?.message_vi).toContain("{PROMO}");
    expect(checkKhmer(value).errors[0]?.message_vi).toContain("{SHOP}");
  });

  it("blocks money that is not the formatted price", () => {
    for (const money of ["$30", "29$", "៛", "USD", "២៩ ដុល្លារ", "$290", "$29.5", "20k", "5 រៀល"]) {
      const value = input({ texts: texts({ post_km: `${SHOP} កាបូប ${money}` }) });
      expect(codes(value)).toContain("KHMER_MONEY_NOT_PRICE");
    }
  });

  it("allows the formatted price wherever it appears, including at a sentence end", () => {
    expect(checkKhmer(input({ texts: texts({ offer_km: "តម្លៃ $29. តម្លៃ $29!", promo_km: "" }), allowed_numbers: [] })).ok).toBe(true);
    expect(checkKhmer(input({ price: "29.5", texts: texts({ offer_km: `${PROMO_KM} តម្លៃ $29.5` }) })).ok).toBe(true);
  });

  it("blocks an offer without the price", () => {
    expect(codes(input({ texts: texts({ offer_km: PROMO_KM }) }))).toEqual(["KHMER_PRICE_MISSING"]);
  });

  it("needs the fanpage policy verbatim in the offer only when one is expected", () => {
    const withPolicy = texts({ offer_km: `${POLICY_KM}\n${PROMO_KM}\nតម្លៃ $29` });
    expect(checkKhmer(input({ texts: withPolicy, expect_policy_km: POLICY_KM }))).toEqual({ ok: true, errors: [] });
    expect(codes(input({ expect_policy_km: POLICY_KM }))).toEqual(["KHMER_POLICY_MISSING"]);
    expect(checkKhmer(input({ expect_policy_km: "" })).ok).toBe(true);
    expect(codes(input({ expect_policy_km: POLICY_KM, texts: texts({ offer_km: `ប្តូរបានក្នុងរយៈពេល ៨ ថ្ងៃ\nតម្លៃ $29` }) }))).toEqual(
      expect.arrayContaining(["KHMER_POLICY_MISSING", "KHMER_NUMBER_NOT_ALLOWED"]),
    );
  });

  it("allows the policy's own numbers only inside the policy", () => {
    const stray = texts({ offer_km: `${POLICY_KM}\nតម្លៃ $29`, post_km: `${SHOP} ៧ ថ្ងៃ` });
    expect(textsOf(input({ texts: stray, expect_policy_km: POLICY_KM }), "KHMER_NUMBER_NOT_ALLOWED")).toEqual(["post_km"]);
  });

  it("blocks an empty post, intro or offer but accepts an empty promo", () => {
    expect(textsOf(input({ texts: texts({ offer_km: " " }) }), "KHMER_TEXT_EMPTY")).toEqual(["offer_km"]);
    const { post_km: _dropped, ...rest } = texts();
    expect(textsOf(input({ texts: rest }), "KHMER_TEXT_EMPTY")).toEqual(["post_km"]);
    expect(checkKhmer(input({ texts: texts({ promo_km: "", offer_km: "តម្លៃ $29" }), allowed_numbers: [] })).ok).toBe(true);
  });

  it("refuses an invalid price", () => {
    expect(codes(input({ price: 0 }))).toEqual(["PRICE_INVALID"]);
  });
});
