import { describe, expect, it } from "vitest";
import { KNOWN_SCHEMAS, validateAi } from "../src/logic/ai-schemas/index.js";
import { type TranslationContext, validateTranslation } from "../src/logic/ai-schemas/translation.js";

const SOURCE = {
  post_vi: "Túi đẹp và gọn. Nhắn tin nhé!",
  intro_vi: "Chào #{FULL_NAME}! Giới thiệu túi mới.",
  offer_vi: "{PROMO}\nGiá {PRICE}. Chị chọn màu nào?",
  promo_vi: "Giảm 30% cho 50 khách đầu tiên",
};
const CONTEXT: TranslationContext = { source_vi: SOURCE, has_promo: true };

const payload = (overrides: Record<string, unknown> = {}) => ({
  post_km: "កាបូបស្អាត។ ផ្ញើសារមកណា!",
  intro_km: "សួស្តី #{FULL_NAME}! សូមណែនាំកាបូបថ្មី។",
  offer_km: "{PROMO}\nតម្លៃ {PRICE}។ តើបងចង់បានពណ៌អ្វី?",
  promo_km: "បញ្ចុះតម្លៃ 30% សម្រាប់អតិថិជន 50 នាក់ដំបូង",
  ...overrides,
});
const issues = (value: unknown, context: TranslationContext = CONTEXT) => validateTranslation(value, context).map((error) => `${error.code}@${error.path}`);

describe("validateTranslation", () => {
  it("accepts a translation that keeps every placeholder in place", () => {
    expect(validateTranslation(payload(), CONTEXT)).toEqual([]);
  });

  it("is registered as the translation schema of validate-ai", () => {
    expect(KNOWN_SCHEMAS).toContain("translation");
    expect(validateAi("translation", payload(), CONTEXT)).toEqual({ ok: true, errors: [] });
  });

  it("rejects a payload that is not an object or has a field that is not text", () => {
    expect(issues("x")).toEqual(["PAYLOAD_NOT_OBJECT@"]);
    expect(issues(payload({ promo_km: 5 }))).toEqual(["FIELD_INVALID@promo_km"]);
    expect(issues(payload({ post_km: " " }))).toEqual(["FIELD_INVALID@post_km"]);
    expect(issues(payload({ intro_km: undefined }))).toEqual(["FIELD_INVALID@intro_km"]);
  });

  it("rejects a placeholder that was removed, moved, duplicated, translated or added", () => {
    expect(issues(payload({ offer_km: "{PROMO}\nតម្លៃ។" }))).toEqual(["PLACEHOLDER_MISMATCH@offer_km"]);
    expect(issues(payload({ intro_km: "សួស្តី!", offer_km: "{PROMO}\nតម្លៃ {PRICE} {PRICE}" }))).toEqual([
      "PLACEHOLDER_MISMATCH@intro_km",
      "PLACEHOLDER_MISMATCH@offer_km",
    ]);
    expect(issues(payload({ intro_km: "សួស្តី #{FULL_NAME} #{FULL_NAME}!" }))).toEqual(["PLACEHOLDER_MISMATCH@intro_km"]);
    expect(issues(payload({ offer_km: "{PROMO}\nតម្លៃ {តម្លៃ}" }))).toEqual(["PLACEHOLDER_MISMATCH@offer_km"]);
    expect(issues(payload({ promo_km: "បញ្ចុះតម្លៃ 30% {PRICE}" }))).toEqual(["PLACEHOLDER_MISMATCH@promo_km"]);
  });

  it("names the missing and the extra placeholders", () => {
    const [error] = validateTranslation(payload({ offer_km: "{PROMO}\nតម្លៃ {SIZE}" }), CONTEXT);
    expect(error?.message_vi).toContain("{PRICE}");
    expect(error?.message_vi).toContain("{SIZE}");
  });

  it("refuses {SHOP} even when the Vietnamese source holds it (amend 2026-11-25)", () => {
    const withShop: TranslationContext = { source_vi: { ...SOURCE, post_vi: "Túi đẹp từ {SHOP}." }, has_promo: true };
    expect(issues(payload({ post_km: "កាបូបស្អាតពី {SHOP}។" }), withShop)).toEqual(["PLACEHOLDER_NOT_ALLOWED@post_km"]);
    expect(issues(payload({ post_km: "កាបូបស្អាតពី {SHOP}។" }))).toEqual(["PLACEHOLDER_MISMATCH@post_km"]);
    expect(issues(payload({ post_km: "កាបូបស្អាតពី {SHOP}។" }), { has_promo: true })).toEqual(["PLACEHOLDER_NOT_ALLOWED@post_km"]);
  });

  it("refuses {POLICY} even when the Vietnamese source holds it: the policy is gone (amend 2026-11-25)", () => {
    const withPolicy: TranslationContext = { source_vi: { ...SOURCE, offer_vi: `{POLICY} ${SOURCE.offer_vi}` }, has_promo: true };
    const offer_km = `{POLICY} ${payload().offer_km}`;
    expect(issues(payload({ offer_km }), withPolicy)).toEqual(["PLACEHOLDER_NOT_ALLOWED@offer_km"]);
    expect(issues(payload({ offer_km }), { has_promo: true })).toEqual(["PLACEHOLDER_NOT_ALLOWED@offer_km"]);
  });

  it("without the Vietnamese source still refuses unknown placeholders", () => {
    expect(issues(payload(), { has_promo: true })).toEqual([]);
    expect(issues(payload({ offer_km: "{SIZE} {PRICE}" }), { has_promo: true })).toEqual(["PLACEHOLDER_NOT_ALLOWED@offer_km"]);
  });

  it("has a Khmer promo if and only if there is a promo", () => {
    expect(issues(payload({ promo_km: "" }))).toEqual(["PROMO_KM_MISSING@promo_km"]);
    const noPromo: TranslationContext = { source_vi: { ...SOURCE, offer_vi: "Giá {PRICE}.", promo_vi: "" }, has_promo: false };
    expect(issues(payload({ offer_km: "តម្លៃ {PRICE}។" }), noPromo)).toEqual(["PROMO_KM_NOT_ALLOWED@promo_km"]);
    expect(issues(payload({ offer_km: "តម្លៃ {PRICE}។", promo_km: "" }), noPromo)).toEqual([]);
  });

  it("rejects Vietnamese words left in any field", () => {
    expect(issues(payload({ post_km: "កាបូប sản phẩm ស្អាត។", promo_km: "đẹp 30% 50" }))).toEqual([
      "VIETNAMESE_LEFT@post_km",
      "VIETNAMESE_LEFT@promo_km",
    ]);
  });
});
