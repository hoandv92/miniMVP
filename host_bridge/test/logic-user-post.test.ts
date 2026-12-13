import { describe, expect, it } from "vitest";
import { countPostChars } from "../src/logic/post-check.js";
import { USER_POST_MAX_CHARS, checkUserPost } from "../src/logic/user-post.js";

const GOOD = [
  "📻 Góc phòng bỗng trầm ấm hẳn lên với chiếc loa kèn cổ điển.",
  "🎶 Núm vặn vàng xoay nhẹ, tiếng nhạc cất lên trong trẻo cả buổi tối.",
  "🪵 Thân gỗ giả vân đẹp, đặt kệ nào cũng thành điểm nhấn.",
  "📩 Nhắn em để xem loa kèn phát nhạc thật nhé!",
].join("\n");

const base = { sku: "H0422", fanpages: ["homehub"], history: [] as { fanpage: string; opening_line: string; posted_at: string }[], shop_names: ["Nhà Xinh"] };

describe("checkUserPost (TXT-4)", () => {
  it("accepts a clean post, returns the cleaned text and its opening line, no warnings", () => {
    const result = checkUserPost({ ...base, text: `  ${GOOD}\r\n` });
    expect(result).toEqual({
      ok: true,
      text_vi: GOOD,
      opening_line: "Góc phòng bỗng trầm ấm hẳn lên với chiếc loa kèn cổ điển.",
      warnings: [],
    });
  });

  it.each([
    ["a price", `${GOOD}\nGiá chỉ $29 thôi.`, "MONEY_IN_POST"],
    ["an amount with a unit", `${GOOD}\nChỉ 250k thôi.`, "MONEY_IN_POST"],
    ["a currency word", `${GOOD}\nChỉ 20 USD.`, "MONEY_IN_POST"],
    ["a link", `${GOOD}\nXem tại https://shop.example.com`, "LINK_IN_POST"],
    ["a domain", `${GOOD}\nXem tại shop.com nhé`, "LINK_IN_POST"],
    ["the shop name", `${GOOD}\nShop NHÀ XINH có sẵn.`, "SHOP_NAME_IN_POST"],
    ["a price placeholder", `${GOOD}\nGiá chỉ {PRICE} thôi.`, "PLACEHOLDER_NOT_ALLOWED"],
    ["a promo placeholder", `${GOOD}\nƯu đãi {PROMO} hôm nay.`, "PLACEHOLDER_NOT_ALLOWED"],
    ["a customer name placeholder", `${GOOD}\nChào #{FULL_NAME} nhé.`, "PLACEHOLDER_NOT_ALLOWED"],
  ])("blocks %s", (_label, text, code) => {
    const result = checkUserPost({ ...base, text });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.map((error) => error.code)).toContain(code);
      expect(result.errors.every((error) => error.message_vi !== "" && error.action_vi !== "")).toBe(true);
    }
  });

  it("blocks an empty post", () => {
    const result = checkUserPost({ ...base, text: "  \n " });
    expect(result).toMatchObject({ ok: false, errors: [{ code: "POST_EMPTY" }] });
  });

  it("only warns about the frame: length, lines, emoji, cliche and inspection", () => {
    const frame = Array.from({ length: 10 }, (_v, i) => `🔥${"abcdefghij"[i]} Em bán hàng chất lượng cao, kiểm hàng nhé, giao tận nơi.`).join("\n");
    const result = checkUserPost({ ...base, text: frame });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const codes = result.warnings.map((warning) => warning.code);
      expect(codes).toEqual(expect.arrayContaining(["POST_TOO_LONG", "TOO_MANY_LINES", "TOO_MANY_EMOJI", "CLICHE_IN_POST", "INSPECTION_IN_POST"]));
      expect(result.warnings.every((warning) => warning.message_vi !== "")).toBe(true);
    }
  });

  it("allows a post up to 50% over 450 characters (675) with a warning and blocks a longer one (TXT-4, TXT-5)", () => {
    const line = "🎶 Núm vặn vàng xoay nhẹ, tiếng nhạc cất lên trong trẻo cả buổi tối.";
    const make = (chars: number): string => {
      const lines = [GOOD];
      while ([...lines.join("\n")].length < chars) lines.push(line);
      return [...lines.join("\n")].slice(0, chars).join("");
    };
    expect(USER_POST_MAX_CHARS).toBe(675);
    for (const chars of [500, 675]) {
      expect(countPostChars(make(chars))).toBe(chars);
      const within = checkUserPost({ ...base, text: make(chars) });
      expect(within.ok).toBe(true);
      if (within.ok) expect(within.warnings.map((w) => w.code)).toContain("POST_TOO_LONG");
    }
    expect(countPostChars(make(676))).toBe(676);
    const over = checkUserPost({ ...base, text: make(676) });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.errors.map((e) => e.code)).toEqual(["POST_TOO_LONG_FOR_EDIT"]);
      expect(over.errors[0]?.message_vi).toMatch(/676/);
      expect(over.errors[0]?.message_vi).toMatch(/675/);
      expect(over.errors[0]?.message_vi).toMatch(/450/);
      expect(over.errors[0]?.action_vi).not.toBe("");
    }
    // The pasted post of the real run: the same post three times (686 characters).
    const tripled = checkUserPost({ ...base, text: [GOOD, GOOD, GOOD].join("\n") });
    expect(tripled.ok).toBe(false);
  });

  it.each([
    ["2 ngăn", "🎁 Có 2 ngăn chính."],
    ["giảm 30%", "🎁 Giảm 30% hôm nay."],
    ["còn 5 chiếc", "🎁 Chỉ còn 5 chiếc."],
    ["đến hết 30/11", "🎁 Áp dụng đến hết 30/11."],
    ["bluetooth 5.4", "🎁 Kết nối bluetooth 5.4."],
  ])("accepts a number that is not money with no warning: %s (TXT-4, amend 2026-12-12)", (_label, line) => {
    expect(checkUserPost({ ...base, text: `${GOOD}\n${line}`, promo: null })).toMatchObject({ ok: true, warnings: [] });
  });

  it("accepts a number outside the promo and the image facts with no warning; money stays blocked (TXT-4, INT-5, amend 2026-12-12)", () => {
    const plain = checkUserPost({ ...base, text: `${GOOD}\n🔋 Pin 18650, bảo hành 5 ngày, nặng 560 g.`, promo: null, allowed_figures: ["18650"] });
    expect(plain).toMatchObject({ ok: true, warnings: [] });
    for (const money of ["Chỉ 29 đô.", "Chỉ 20k.", "Chỉ $5."]) {
      const priced = checkUserPost({ ...base, text: `${GOOD}\n🎁 ${money}`, promo: "Giảm 30%" });
      expect(priced.ok === false && priced.errors.map((e) => e.code)).toEqual(["MONEY_IN_POST"]);
    }
  });

  it("drops the operator's own (SKU) at the end so code can add it once", () => {
    const result = checkUserPost({ ...base, text: `${GOOD}\n\n(H0422)` });
    expect(result).toMatchObject({ ok: true, text_vi: GOOD });
    if (result.ok) expect(result.warnings.map((w) => w.code)).not.toContain("SKU_IN_DRAFT");
  });

  it("warns when the opening was used by one of the fanpages inside 60 days, without blocking", () => {
    const history = [{ fanpage: "homehub", opening_line: "Góc phòng bỗng trầm ấm hẳn lên với chiếc loa kèn cổ điển.", posted_at: "2026-12-10T15:06:00.000Z" }];
    const result = checkUserPost({ ...base, text: GOOD, history, now: "2026-12-11T00:00:00.000Z" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.warnings.map((w) => w.code)).toContain("OPENING_REPEATED");
    const other = checkUserPost({ ...base, text: GOOD, fanpages: ["koko"], history, now: "2026-12-11T00:00:00.000Z" });
    if (other.ok) expect(other.warnings.map((w) => w.code)).not.toContain("OPENING_REPEATED");
  });
});
