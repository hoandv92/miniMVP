import { describe, expect, it } from "vitest";
import { buildDraftsContext } from "../src/logic/content-flow.js";
import { checkUserPost } from "../src/logic/user-post.js";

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

  it("only warns about the frame: lines, emoji, sentence length, cliche, pronoun in the hook, inspection, and a length up to 50% over", () => {
    const frame = Array.from({ length: 8 }, (_v, i) => `🔥${"abcdefgh"[i]} Em bán hàng chất lượng cao, kiểm hàng nhé.`).join("\n");
    const result = checkUserPost({ ...base, text: frame });
    expect(result.ok).toBe(true);
    if (result.ok) {
      const codes = result.warnings.map((warning) => warning.code);
      expect(codes).toEqual(expect.arrayContaining(["POST_TOO_LONG", "TOO_MANY_LINES", "CLICHE_IN_POST", "INSPECTION_IN_POST", "HOOK_PRONOUN"]));
      expect(result.warnings.every((warning) => warning.message_vi !== "")).toBe(true);
    }
  });

  it("allows a post up to 50% over 280 characters (420) with a warning and blocks a longer one (TXT-4)", () => {
    const line = "🎶 Núm vặn vàng xoay nhẹ, tiếng nhạc cất lên trong trẻo cả buổi tối.";
    const make = (chars: number): string => {
      const lines = [GOOD];
      while ([...lines.join("\n")].length < chars) lines.push(line);
      return [...lines.join("\n")].slice(0, chars).join("");
    };
    const within = checkUserPost({ ...base, text: make(420) });
    expect(within.ok).toBe(true);
    if (within.ok) expect(within.warnings.map((w) => w.code)).toContain("POST_TOO_LONG");
    const over = checkUserPost({ ...base, text: make(421) });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.errors.map((e) => e.code)).toContain("POST_TOO_LONG_FOR_EDIT");
      expect(over.errors[0]?.message_vi).toMatch(/421/);
      expect(over.errors[0]?.message_vi).toMatch(/420/);
      expect(over.errors[0]?.action_vi).not.toBe("");
    }
    // The pasted post of the real run: the same post three times (753 characters).
    const tripled = checkUserPost({ ...base, text: [GOOD, GOOD, GOOD].join("\n") });
    expect(tripled.ok).toBe(false);
  });

  it("blocks a number outside the promo and the brief, as the Khmer check (KM-2) would later", () => {
    const result = checkUserPost({ ...base, text: `${GOOD}\n🎁 Tặng kèm 3 món`, promo: null });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.map((e) => e.code)).toContain("NUMBER_NOT_IN_PROMO");
    const allowed = checkUserPost({ ...base, text: `${GOOD}\n🎁 Tặng kèm 3 món`, promo: "Tặng 3 món" });
    expect(allowed.ok).toBe(true);
    const fromBrief = checkUserPost({ ...base, text: `${GOOD}\n🎁 Tặng kèm 3 món`, promo: null, allowed_numbers: ["3"] });
    expect(fromBrief.ok).toBe(true);
  });

  it("takes the numbers of the confirmed image facts, as the drafts context lists them, and still blocks a stray one (INT-5)", () => {
    const brief = (source: string) => ({
      name: { value: "Loa kèn", source: "user" },
      image_facts: { value: ["Nặng 560 g", "Pin 18650"], source },
      image_fact_sources: { value: ["描述图_05.jpeg", "描述图_06.jpeg"], source },
    });
    const figuresOf = (source: string) => {
      const context = buildDraftsContext({ sku: "H0422", types: ["aida_result"], brief: brief(source), promo: null, fanpages: ["homehub"], history: [], days: 60, feedback: [] });
      return { allowed_numbers: context.allowed_numbers, allowed_figures: context.allowed_figures };
    };
    const pasted = `${GOOD}\n🔋 Pin 18650, nặng chỉ 560 g.`;
    expect(checkUserPost({ ...base, text: pasted, promo: null, ...figuresOf("user") }).ok).toBe(true);
    const unconfirmed = checkUserPost({ ...base, text: pasted, promo: null, ...figuresOf("ai") });
    expect(unconfirmed.ok === false && unconfirmed.errors.map((e) => e.code)).toEqual(["NUMBER_NOT_IN_PROMO"]);
    // A loose digit of a figure is still stray: "5" is not "5 ngày" of a warranty, and "560" without its "g" is not "560 g".
    const loose = checkUserPost({ ...base, text: `${GOOD}\n🔋 Pin 18650, bảo hành 5 ngày, nặng 560.`, promo: null, ...figuresOf("user") });
    expect(loose.ok === false && loose.errors.map((e) => e.code)).toEqual(["NUMBER_NOT_IN_PROMO"]);
    if (!loose.ok) expect(loose.errors[0]?.message_vi).toMatch(/5, 560/u);
    const stray = checkUserPost({ ...base, text: `${pasted}\n🚚 Giao trong 3 ngày, mẫu 05.`, promo: null, ...figuresOf("user") });
    expect(stray.ok === false && stray.errors.map((e) => e.code)).toEqual(["NUMBER_NOT_IN_PROMO"]);
    if (!stray.ok) expect(stray.errors[0]?.message_vi).toMatch(/3, 05/u);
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
