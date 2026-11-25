import { describe, expect, it } from "vitest";
import { POST_MAX_EMOJI, POST_MAX_WORDS, POST_MIN_WORDS, checkPost } from "../src/logic/post-check.js";

/** About 70 plain Vietnamese words: inside the 60-150 word range, no digits, no emoji. */
const BODY =
  "Chiếc túi đeo chéo này gọn nhẹ, vừa đủ cho điện thoại, ví và chìa khóa khi đi làm mỗi sáng. " +
  "Chất da mềm, đường may chắc chắn, khóa kéo trơn tru nên dùng lâu vẫn đẹp như mới. " +
  "Màu đen dễ phối với áo sơ mi, váy công sở hay quần jean cuối tuần. " +
  "Dây đeo chỉnh được độ dài, đeo cả ngày không mỏi vai. " +
  "Nhắn tin ngay hôm nay để được tư vấn màu hợp với bạn nhé.";

const codes = (text: string, promo?: string) => checkPost(text, { promo }).errors.map((error) => error.code);

describe("checkPost", () => {
  it("accepts a clean post without any placeholder", () => {
    const result = checkPost(BODY);
    expect(result).toEqual({ ok: true, errors: [] });
  });

  it.each([
    ["$29", "Chỉ $29 thôi."],
    ["29$", "Chỉ 29$ thôi."],
    ["29 đô", "Chỉ 29 đô thôi."],
    ["29 đô la", "Chỉ hai chín đô la thôi."],
    ["29 USD", "Chỉ 29 USD thôi."],
    ["29 dollars", "Only 29 dollars."],
    ["riel sign", "Chỉ ៛ thôi."],
    ["khmer riel amount", "Chỉ 120000៛ thôi."],
    ["29đ", "Chỉ 29đ thôi."],
    ["29.000 VND", "Chỉ 29.000 VND thôi."],
    ["full-width dollar", "Chỉ ＄ thôi."],
  ])("blocks money: %s", (_label, sentence) => {
    expect(codes(`${BODY} ${sentence}`)).toContain("MONEY_IN_POST");
  });

  it("does not flag the ordinary words 'đồng hồ' or 'thủ đô' as money", () => {
    const text = BODY.replace("Chiếc túi", "Chiếc đồng hồ ở thủ đô");
    expect(checkPost(text).ok).toBe(true);
  });

  it("blocks a stray number and names it", () => {
    const result = checkPost(`${BODY} Túi có 3 ngăn.`);
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(["NUMBER_NOT_IN_PROMO"]);
    expect(result.errors[0]?.message_vi).toContain("3");
    expect(result.errors[0]?.action_vi).not.toBe("");
  });

  it("allows numbers that are written in the promo paragraph", () => {
    const promo = "Giảm 30% cho 50 khách đầu tiên đến hết 30/11";
    const text = `${BODY} Giảm 30% cho 50 khách đầu tiên đến hết 30/11.`;
    expect(checkPost(text, { promo })).toEqual({ ok: true, errors: [] });
  });

  it("allows promo numbers woven into a reworded sentence", () => {
    const promo = "Giảm 30% cho 50 khách đầu tiên";
    expect(checkPost(`${BODY} 50 khách đầu tiên được giảm 30%.`, { promo }).ok).toBe(true);
  });

  it("still blocks a number that the promo does not contain", () => {
    const promo = "Giảm 30% cho 50 khách đầu tiên";
    expect(codes(`${BODY} Giảm 30% cho 50 khách, còn 7 suất.`, promo)).toEqual(["NUMBER_NOT_IN_PROMO"]);
  });

  it("blocks money even when the number itself is in the promo", () => {
    expect(codes(`${BODY} Giảm 30 đô.`, "Giảm 30%")).toContain("MONEY_IN_POST");
  });

  it.each([
    ["mathematical bold", "𝟓𝟎"],
    ["double-struck", "𝟝𝟘"],
    ["sans-serif", "𝟧𝟢"],
    ["full-width", "５０"],
    ["khmer", "៥០"],
    ["superscript", "⁵⁰"],
  ])("blocks %s digits", (_label, digits) => {
    expect(codes(`${BODY} Còn ${digits} suất.`)).toContain("NUMBER_NOT_IN_PROMO");
  });

  it("allows bold digits only when the same number is in the promo", () => {
    expect(codes(`${BODY} Còn 𝟓𝟎 suất.`, "Giảm 30%")).toEqual(["NUMBER_NOT_IN_PROMO"]);
    expect(checkPost(`${BODY} Còn 𝟓𝟎 suất.`, { promo: "Chỉ còn 50 suất" }).ok).toBe(true);
  });

  it("blocks a bold-digit price with a dollar sign", () => {
    expect(codes(`${BODY} Giá $𝟐𝟗.`)).toEqual(expect.arrayContaining(["MONEY_IN_POST", "NUMBER_NOT_IN_PROMO"]));
  });

  it("checks the word count bounds", () => {
    const words = (count: number) => Array.from({ length: count }, () => "chữ").join(" ");
    expect(checkPost(words(POST_MIN_WORDS)).ok).toBe(true);
    expect(checkPost(words(POST_MAX_WORDS)).ok).toBe(true);
    expect(codes(words(POST_MIN_WORDS - 1))).toEqual(["POST_TOO_SHORT"]);
    expect(codes(words(POST_MAX_WORDS + 1))).toEqual(["POST_TOO_LONG"]);
  });

  it("does not count emoji or punctuation as words", () => {
    const words = Array.from({ length: POST_MIN_WORDS - 1 }, () => "chữ").join(" ");
    expect(codes(`${words} 🔥 - !`)).toEqual(["POST_TOO_SHORT"]);
  });

  it("allows up to 3 emoji, counting a ZWJ sequence or a flag as one", () => {
    expect(POST_MAX_EMOJI).toBe(3);
    expect(checkPost(`${BODY} 👨‍👩‍👧 🇻🇳 🔥`).ok).toBe(true);
    expect(codes(`${BODY} 🔥 ✨ 💖 👜`)).toEqual(["TOO_MANY_EMOJI"]);
  });

  it("rejects every placeholder, {SHOP} included (no shop name in posts, amend 2026-11-25)", () => {
    expect(codes(`${BODY} Giá {PRICE}.`)).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(`${BODY} Chào #{FULL_NAME}.`)).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(`${BODY} Gọi {shop}.`)).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(`${BODY} Ghé {SHOP} nhé.`)).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(`${BODY} Ghé ｛SHOP｝ nhé.`)).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
  });

  it("rejects an SKU the AI wrote itself, since code appends (SKU) after the checks", () => {
    const result = checkPost(`${BODY}\n\n(GF393)`);
    expect(result.errors.map((error) => error.code)).toEqual(["SKU_IN_DRAFT"]);
    expect(result.errors[0]?.message_vi).toContain("GF393");
    expect(codes(`${BODY} (GM300) `)).toEqual(["SKU_IN_DRAFT"]);
    expect(codes(`${BODY} （H018）`)).toEqual(["SKU_IN_DRAFT"]);
    expect(codes(`${BODY}\n{SKU}`)).toEqual(["SKU_IN_DRAFT"]);
  });

  it("does not mistake a closing word in brackets without digits for an SKU", () => {
    expect(checkPost(`${BODY} (HOT)`).ok).toBe(true);
    const words = Array.from({ length: POST_MIN_WORDS - 1 }, () => "chữ").join(" ");
    expect(codes(`${words} {SKU} (HOT)`)).toEqual(["SKU_IN_DRAFT"]);
  });

  it("reports an empty post once", () => {
    expect(codes("   ")).toEqual(["POST_EMPTY"]);
  });

  it("returns every problem at once", () => {
    const result = checkPost("Giá $29 {PRICE} 🔥🔥🔥🔥");
    expect(result.errors.map((error) => error.code).sort()).toEqual(["MONEY_IN_POST", "NUMBER_NOT_IN_PROMO", "PLACEHOLDER_NOT_ALLOWED", "POST_TOO_SHORT", "TOO_MANY_EMOJI"]);
    for (const error of result.errors) {
      expect(error.message_vi).not.toBe("");
      expect(error.action_vi).not.toBe("");
    }
  });
});
