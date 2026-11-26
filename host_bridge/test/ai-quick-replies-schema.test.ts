import { describe, expect, it } from "vitest";
import { KNOWN_SCHEMAS, validateAi } from "../src/logic/ai-schemas/index.js";
import { type QuickRepliesContext, validateQuickReplies } from "../src/logic/ai-schemas/quick-replies.js";

const INTRO = "Chào #{FULL_NAME}! Túi xách da mềm, nhẹ, nhiều ngăn tiện lợi, đi làm hay đi chơi đều hợp. Chị được kiểm hàng trước khi thanh toán.";
const OFFER_FULL = "{PROMO}\nGiá chỉ {PRICE}. Chị thích màu nào ạ?";
const OFFER_BARE = "Giá chỉ {PRICE}. Chị thích màu nào ạ?";
const WITH_PROMO: QuickRepliesContext = { has_promo: true };

const payload = (overrides: Record<string, unknown> = {}) => ({ intro_vi: INTRO, offer_vi: OFFER_FULL, ...overrides });
const codes = (value: unknown, context: QuickRepliesContext = WITH_PROMO) => validateQuickReplies(value, context).map((error) => error.code);

describe("validateQuickReplies", () => {

  it("the intro must say the customer may check the goods before paying", () => {
    expect(codes(payload({ intro_vi: "Chào #{FULL_NAME}! Túi xách da mềm, nhẹ, nhiều ngăn." }))).toEqual(["INSPECTION_MISSING"]);
    expect(codes(payload({ intro_vi: "Chào #{FULL_NAME}! Túi da mềm. Chị được kiểm tra hàng thoải mái trước khi thanh toán." }))).toEqual([]);
  });

  it("the offer must not say 'chỉ còn' or 'tiết kiệm' (one price only)", () => {
    expect(codes(payload({ offer_vi: "{PROMO}\nGiá chỉ còn {PRICE}. Chị thích màu nào ạ?" }))).toEqual(["DISCOUNT_WORDING"]);
    expect(codes(payload({ offer_vi: "{PROMO}\nGiá {PRICE}, tiết kiệm nhiều. Chị thích màu nào ạ?" }))).toEqual(["DISCOUNT_WORDING"]);
    expect(codes(payload({ offer_vi: "{PROMO}\nGiá chỉ {PRICE}. Chị thích màu nào ạ?" }))).toEqual([]);
  });
  it("accepts an intro and an offer with every placeholder the fanpage needs", () => {
    expect(validateQuickReplies(payload(), WITH_PROMO)).toEqual([]);
  });

  it("is registered as the quick_replies schema of validate-ai", () => {
    expect(KNOWN_SCHEMAS).toContain("quick_replies");
    expect(validateAi("quick_replies", payload({ offer_vi: OFFER_BARE }))).toEqual({ ok: true, errors: [] });
    expect(validateAi("quick_replies", payload(), WITH_PROMO).ok).toBe(true);
  });

  it("rejects a payload that is not an object or misses a text", () => {
    expect(codes("x")).toEqual(["PAYLOAD_NOT_OBJECT"]);
    expect(codes({ intro_vi: INTRO })).toEqual(["OFFER_INVALID"]);
    expect(codes({ intro_vi: " ", offer_vi: OFFER_FULL })).toEqual(["INTRO_INVALID"]);
  });

  it("needs exactly one #{FULL_NAME} in the intro", () => {
    expect(codes(payload({ intro_vi: "Chào chị! Túi xách da mềm, được kiểm hàng." }))).toEqual(["FULL_NAME_COUNT"]);
    expect(codes(payload({ intro_vi: "Chào #{FULL_NAME}! #{FULL_NAME} ơi, túi xách da mềm, được kiểm hàng." }))).toEqual(["FULL_NAME_COUNT"]);
  });

  it("needs exactly one {PRICE} in the offer and none in the intro", () => {
    expect(codes(payload({ offer_vi: "{PROMO} Chị thích màu nào ạ?" }))).toEqual(["PRICE_PLACEHOLDER_COUNT"]);
    expect(codes(payload({ offer_vi: "{PROMO} {PRICE} rồi {PRICE}" }))).toEqual(["PRICE_PLACEHOLDER_COUNT"]);
    expect(codes(payload({ intro_vi: `${INTRO} Giá {PRICE}.` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
  });

  it("has {PROMO} if and only if the product has a promo", () => {
    expect(codes(payload({ offer_vi: "Giá {PRICE}." }))).toEqual(["PROMO_PLACEHOLDER_MISSING"]);
    expect(codes(payload(), { has_promo: false })).toEqual(["PROMO_PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(payload({ offer_vi: "Giá {PRICE}." }), { has_promo: false })).toEqual([]);
  });

  it("treats a missing context as no promo", () => {
    expect(codes(payload(), {})).toEqual(["PROMO_PLACEHOLDER_NOT_ALLOWED"]);
  });

  it("refuses {POLICY}: the policy placeholder is gone (amend 2026-11-25)", () => {
    expect(codes(payload({ offer_vi: `{POLICY}\n${OFFER_FULL}` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(payload({ offer_vi: `{POLICY}\n${OFFER_FULL}` }), { has_promo: true, has_policy: true } as QuickRepliesContext)).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
  });

  it("lets promotion and commitment wording through when there is no promo and no number (amend 2026-11-25)", () => {
    const offer = "Ưu đãi hấp dẫn, khuyến mãi có hạn, shop cam kết chất lượng, đổi trả tận tâm. Giá chỉ {PRICE}. Chị chốt màu nào ạ?";
    expect(codes(payload({ offer_vi: offer }), {})).toEqual([]);
    expect(codes(payload({ intro_vi: `${INTRO} Cam kết hàng chuẩn, bảo hành chu đáo.`, offer_vi: offer }), {})).toEqual([]);
  });

  it("allows only #{FULL_NAME} in the intro and {PROMO} {PRICE} in the offer: no {SHOP} (amend 2026-11-25)", () => {
    expect(codes(payload({ intro_vi: `${INTRO} {SHOP} xin cảm ơn.` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(payload({ offer_vi: `${OFFER_FULL} {SHOP} xin cảm ơn.` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(payload({ offer_vi: `${OFFER_FULL} Chị #{FULL_NAME} ơi.` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(payload({ offer_vi: `${OFFER_FULL} Size {SIZE}?` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(payload({ intro_vi: `${INTRO} Mã {SKU}.` }))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
  });

  it("rejects any digit outside the placeholders, in any digit script", () => {
    for (const digits of ["5", "𝟓", "៥", "５"]) {
      expect(codes(payload({ offer_vi: `${OFFER_FULL} Còn ${digits} chiếc.` }))).toEqual(["DIGIT_IN_QUICK_REPLY"]);
      expect(codes(payload({ intro_vi: `${INTRO} Bảo hành ${digits} tháng.` }))).toEqual(["DIGIT_IN_QUICK_REPLY"]);
    }
  });

  it("rejects any shipping fee mention", () => {
    for (const shipping of ["Miễn phí giao hàng toàn quốc.", "Freeship nha chị.", "Phí vận chuyển tính sau.", "FREE SHIP!", "Phí ship rẻ.", "Giao hàng miễn phí.", "Bao ship."]) {
      expect(codes(payload({ offer_vi: `${OFFER_FULL} ${shipping}` }))).toEqual(["SHIPPING_MENTIONED"]);
    }
    expect(codes(payload({ offer_vi: `${OFFER_FULL} Tư vấn miễn phí, giao hàng toàn quốc.` }))).toEqual([]);
  });

  it("rejects money words and symbols but not ordinary words", () => {
    for (const money of ["Chỉ vài đô la.", "Giá tốt $.", "Thanh toán USD."]) {
      expect(codes(payload({ offer_vi: `${OFFER_FULL} ${money}` }))).toEqual(["MONEY_IN_TEXT"]);
    }
    expect(codes(payload({ intro_vi: `${INTRO} Hợp đi với đồng hồ.` }))).toEqual([]);
  });
});
