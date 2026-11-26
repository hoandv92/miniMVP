import { describe, expect, it } from "vitest";
import { PAGE_FORMULA_LINES, POST_MAX_CHARS, POST_MAX_EMOJI, POST_MAX_LINES, POST_MIN_CHARS, POST_MIN_EMOJI, POST_MIN_LINES, PostLayout, checkPost } from "../src/logic/post-check.js";

/** A clean 5-line post in the short format: 150-280 characters, 5 distinct line-start emoji, no digit, no money. */
const BODY = [
  "🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm.",
  "✨ Da mềm, đường may chắc, đeo cả ngày không mỏi vai.",
  "🔥 Màu đen dễ phối với áo sơ mi hay quần jean.",
  "🌿 Khóa kéo trơn tru, dùng lâu vẫn đẹp như mới.",
  "💬 Nhắn tin ngay để chọn màu hợp với bạn nhé!",
].join("\n");

/** The same idea in 4 lines: the page structure. */
const PAGE = [
  "🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm vội.",
  "✨ Da mềm, đường may chắc, đeo cả ngày không mỏi vai.",
  "🔥 Màu đen dễ phối với áo sơ mi hay quần jean cuối tuần.",
  "💬 Nhắn tin ngay để chọn màu hợp với bạn nhé!",
].join("\n");

const codes = (text: string, options: Parameters<typeof checkPost>[1] = {}) => checkPost(text, options).errors.map((error) => error.code);
/** BODY with one more sentence on its last line (keeps 5 lines and the length inside the bounds when the sentence is short). */
const withExtra = (extra: string) => BODY.replace("nhé!", `nhé! ${extra}`);

describe("checkPost", () => {
  it("accepts a clean post without any placeholder", () => {
    const length = [...BODY].length;
    expect(length).toBeGreaterThanOrEqual(POST_MIN_CHARS);
    expect(length).toBeLessThanOrEqual(POST_MAX_CHARS);
    expect(checkPost(BODY)).toEqual({ ok: true, errors: [] });
  });

  it("accepts the page structure of exactly 4 lines", () => {
    expect([...PAGE].length).toBeGreaterThanOrEqual(POST_MIN_CHARS);
    expect(checkPost(PAGE, { layout: PostLayout.PageFormula })).toEqual({ ok: true, errors: [] });
    expect(PAGE_FORMULA_LINES).toBe(4);
  });

  it("rejects a page-structure post of 5 lines but accepts it as a free post", () => {
    expect(codes(BODY, { layout: PostLayout.PageFormula })).toEqual(["PAGE_FORMULA_LINES"]);
    expect(codes(BODY, { layout: PostLayout.Free })).toEqual([]);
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
    expect(codes(withExtra(sentence))).toContain("MONEY_IN_POST");
  });

  it("does not flag the ordinary words 'đồng hồ' or 'thủ đô' as money", () => {
    const text = BODY.replace("Túi đeo chéo", "Đồng hồ ở thủ đô");
    expect(checkPost(text).ok).toBe(true);
  });

  it("blocks a stray number and names it", () => {
    const result = checkPost(withExtra("Túi có 3 ngăn."));
    expect(result.ok).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(["NUMBER_NOT_IN_PROMO"]);
    expect(result.errors[0]?.message_vi).toContain("3");
    expect(result.errors[0]?.action_vi).not.toBe("");
  });

  it("allows numbers that are written in the promo paragraph", () => {
    const promo = "Giảm 30% cho 50 khách đầu tiên đến hết 30/11";
    expect(checkPost(withExtra("Giảm 30% cho 50 khách."), { promo })).toEqual({ ok: true, errors: [] });
  });

  it("allows promo numbers woven into a reworded sentence", () => {
    const promo = "Giảm 30% cho 50 khách đầu tiên";
    expect(checkPost(withExtra("50 khách đầu tiên giảm 30%."), { promo }).ok).toBe(true);
  });

  it("still blocks a number that the promo does not contain", () => {
    const promo = "Giảm 30% cho 50 khách đầu tiên";
    expect(codes(withExtra("Giảm 30%, còn 7 suất."), { promo })).toEqual(["NUMBER_NOT_IN_PROMO"]);
  });

  it("allows numbers of texts a person wrote (allowed_numbers) but not others", () => {
    expect(checkPost(withExtra("Nhẹ chỉ 350g."), { allowed_numbers: ["da bò 350g", "3 ngăn"] }).ok).toBe(true);
    expect(codes(withExtra("Nhẹ chỉ 350g."), { allowed_numbers: ["3 ngăn"] })).toEqual(["NUMBER_NOT_IN_PROMO"]);
    expect(codes(withExtra("Nhẹ chỉ 350g."))).toEqual(["NUMBER_NOT_IN_PROMO"]);
  });

  it("blocks money even when the number itself is allowed", () => {
    expect(codes(withExtra("Giảm 30 đô."), { promo: "Giảm 30%" })).toContain("MONEY_IN_POST");
    expect(codes(withExtra("Chỉ $350."), { allowed_numbers: ["350g"] })).toContain("MONEY_IN_POST");
  });

  it.each([
    ["mathematical bold", "𝟓𝟎"],
    ["double-struck", "𝟝𝟘"],
    ["sans-serif", "𝟧𝟢"],
    ["full-width", "５０"],
    ["khmer", "៥០"],
    ["superscript", "⁵⁰"],
  ])("blocks %s digits", (_label, digits) => {
    expect(codes(withExtra(`Còn ${digits} suất.`))).toContain("NUMBER_NOT_IN_PROMO");
  });

  it("allows bold digits only when the same number is allowed", () => {
    expect(codes(withExtra("Còn 𝟓𝟎 suất."), { promo: "Giảm 30%" })).toEqual(["NUMBER_NOT_IN_PROMO"]);
    expect(checkPost(withExtra("Còn 𝟓𝟎 suất."), { promo: "Chỉ còn 50 suất" }).ok).toBe(true);
  });

  it("blocks a bold-digit price with a dollar sign", () => {
    expect(codes(withExtra("Giá $𝟐𝟗."))).toEqual(expect.arrayContaining(["MONEY_IN_POST", "NUMBER_NOT_IN_PROMO"]));
  });

  it("checks the character bounds", () => {
    const lines = (length: number) => {
      const filler = (n: number) => "a".repeat(n);
      // 4 lines, 3 emoji at the start of lines 1-3, one emoji-free line; total characters (with line breaks) = length.
      const base = ["🎒 ", "✨ ", "🔥 ", ""].map((prefix) => prefix);
      const text = base.join("\n");
      const room = length - [...text].length;
      return [`🎒 ${filler(Math.floor(room / 4))}`, `✨ ${filler(Math.floor(room / 4))}`, `🔥 ${filler(Math.floor(room / 4))}`, filler(room - 3 * Math.floor(room / 4))].join("\n");
    };
    expect(codes(lines(POST_MIN_CHARS - 1))).toEqual(["POST_TOO_SHORT"]);
    expect(codes(lines(POST_MIN_CHARS))).toEqual([]);
    expect(codes(lines(POST_MAX_CHARS))).toEqual([]);
    expect(codes(lines(POST_MAX_CHARS + 1))).toEqual(["POST_TOO_LONG"]);
  });

  it("checks the line bounds", () => {
    expect(POST_MIN_LINES).toBe(4);
    expect(POST_MAX_LINES).toBe(6);
    const rows = BODY.split("\n");
    expect(codes(rows.slice(0, 3).join("\n").padEnd(160, "x"))).toContain("TOO_FEW_LINES");
    expect(codes(BODY.replace(/\n/gu, " "))).toContain("TOO_FEW_LINES");
    const seven = [...rows, "🍀 Dây đeo chỉnh được độ dài.", "🎯 Hàng về đủ màu."].join("\n");
    expect(codes(seven)).toContain("TOO_MANY_LINES");
    expect(codes([...rows, "🍀 Dây đeo chỉnh được độ dài."].join("\n").replace("🌿 Khóa kéo trơn tru, dùng lâu vẫn đẹp như mới.\n", ""))).not.toContain("TOO_MANY_LINES");
  });

  it("does not count blank lines", () => {
    expect(checkPost(BODY.replace(/\n/gu, "\n\n")).ok).toBe(true);
  });

  it("blocks a sentence longer than 18 words", () => {
    const long = "Túi này nhỏ gọn vừa đủ cho điện thoại ví chìa khóa và cả bình nước nhỏ khi bạn đi làm mỗi sáng";
    expect(long.split(" ").length).toBeGreaterThan(18);
    const text = BODY.replace("Da mềm, đường may chắc, đeo cả ngày không mỏi vai.", long);
    expect(codes(text)).toContain("SENTENCE_TOO_LONG");
    expect(codes(BODY.replace("Da mềm, đường may chắc, đeo cả ngày không mỏi vai.", "Da mềm. Đường may chắc. Đeo cả ngày không mỏi vai."))).toEqual([]);
  });

  it("counts 3 to 5 emoji, a ZWJ sequence or a flag as one", () => {
    expect(POST_MIN_EMOJI).toBe(3);
    expect(POST_MAX_EMOJI).toBe(5);
    const rows = BODY.split("\n").map((row) => row.replace(/^\S+ /u, ""));
    const withEmoji = (emojis: string[]) => rows.map((row, index) => (emojis[index] ? `${emojis[index]} ${row}` : row)).join("\n");
    expect(codes(withEmoji(["🎒", "✨"]))).toEqual(["TOO_FEW_EMOJI"]);
    expect(checkPost(withEmoji(["🎒", "✨", "🔥"])).ok).toBe(true);
    expect(checkPost(withEmoji(["👨‍👩‍👧", "🇻🇳", "🔥"])).ok).toBe(true);
    expect(codes(withEmoji(["🎒", "✨", "🔥", "🌿", "💬", "👜"].slice(0, 5)))).toEqual([]);
    const six = [...rows, "🍀 Hàng về đủ màu."];
    expect(codes(six.map((row, index) => (index < 5 ? `${["🎒", "✨", "🔥", "🌿", "💬"][index]} ${row}` : row)).join("\n"))).toEqual(["TOO_MANY_EMOJI"]);
  });

  it("wants emoji at the start of a line only, never repeated", () => {
    expect(codes(BODY.replace("🌿 ", "").replace("nhé!", "nhé! 🙌"))).toEqual(["EMOJI_NOT_AT_LINE_START"]);
    expect(codes(BODY.replace("✨", "🎒"))).toEqual(["EMOJI_REPEATED"]);
  });

  it.each([
    ["chất lượng cao", "Da chất lượng cao."],
    ["siêu phẩm", "Một siêu phẩm."],
    ["đẳng cấp", "Phong cách đẳng cấp."],
    ["hoàn hảo", "Thiết kế hoàn hảo."],
    ["chất lượng số 1", "Chất lượng số 1."],
    ["rẻ vô địch", "Giá rẻ vô địch."],
  ])("blocks the cliche: %s", (_label, sentence) => {
    expect(codes(withExtra(sentence))).toContain("CLICHE_IN_POST");
  });

  it("does not mistake a longer word for a cliche", () => {
    expect(codes(withExtra("Gọn như đỉnh núi nhỏ."))).toEqual([]);
  });

  it("keeps the inspection promise out of the post", () => {
    expect(codes(withExtra("Được kiểm tra hàng trước khi nhận."))).toContain("INSPECTION_IN_POST");
    expect(codes(withExtra("Có đồng kiểm."))).toContain("INSPECTION_IN_POST");
  });

  it("blocks a link and a call to put a phone number in the comments", () => {
    expect(codes(withExtra("Xem tại shop.com nhé."))).toContain("LINK_IN_POST");
    expect(codes(withExtra("Xem https://fb.me/abc"))).toContain("LINK_IN_POST");
    expect(codes(withExtra("Bình luận sđt để được gọi."))).toContain("PHONE_COMMENT_IN_POST");
    expect(codes(withExtra("Để lại số điện thoại ở comment."))).toContain("PHONE_COMMENT_IN_POST");
    expect(codes(withExtra("Nhắn tin để được tư vấn."))).toEqual([]);
  });

  it("rejects every placeholder, {SHOP} included (no shop name in posts, amend 2026-11-25)", () => {
    expect(codes(withExtra("Giá {PRICE}."))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(withExtra("Chào #{FULL_NAME}."))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(withExtra("Gọi {shop}."))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(withExtra("Ghé {SHOP} nhé."))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
    expect(codes(withExtra("Ghé ｛SHOP｝ nhé."))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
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
    expect(checkPost(BODY.replace("nhé!", "nhé! (HOT)")).ok).toBe(true);
    expect(codes(`${BODY} {SKU} (HOT)`)).toEqual(["SKU_IN_DRAFT"]);
  });

  it("reports an empty post once", () => {
    expect(codes("   ")).toEqual(["POST_EMPTY"]);
  });

  it("returns every problem at once", () => {
    const result = checkPost("Giá $29 {PRICE} 🔥🔥🔥🔥🔥🔥");
    expect(result.errors.map((error) => error.code).sort()).toEqual(
      ["EMOJI_NOT_AT_LINE_START", "EMOJI_REPEATED", "MONEY_IN_POST", "NUMBER_NOT_IN_PROMO", "PLACEHOLDER_NOT_ALLOWED", "POST_TOO_SHORT", "TOO_FEW_LINES", "TOO_MANY_EMOJI"].sort(),
    );
    for (const error of result.errors) {
      expect(error.message_vi).not.toBe("");
      expect(error.action_vi).not.toBe("");
    }
  });

  describe("hook line: no personal pronoun (amend 2026-11-25, câu hook)", () => {
    const hook = (line: string) => BODY.replace("🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm.", line);

    it.each([
      "🎒 Túi dáng hộp cùng anh dạo phố cuối tuần.",
      "🎒 Chị sẽ mê chiếc túi dáng hộp cá tính này.",
      "🎒 Em tặng bạn chiếc túi dáng hộp cứng cáp.",
      "🎒 Chúng tôi giới thiệu túi dáng hộp cá tính.",
      "🎒 Túi dáng hộp dành cho các bạn trẻ năng động.",
      "🎒 Quý khách sẽ thích túi dáng hộp cá tính.",
      "🎒 Nàng sẽ mê túi dáng hộp cá tính này.",
      "🎒 Tôi mê túi dáng hộp cá tính này.",
    ])("blocks a pronoun in the hook: %s", (line) => {
      expect(codes(hook(line))).toEqual(["HOOK_PRONOUN"]);
    });

    it("accepts a hook on one standout point, and ignores 'em bé', 'thân mình' and 'chị em'", () => {
      expect(codes(hook("🎒 Túi đeo chéo dáng hộp vuông vức, cá tính nổi bật."))).toEqual([]);
      expect(codes(hook("🎒 Bình sữa cho em bé giữ nhiệt tốt cả ngày."))).toEqual([]);
      expect(codes(hook("🎒 Túi đeo chéo ôm sát thân mình, gọn nhẹ."))).toEqual([]);
      expect(codes(hook("🎒 Túi hợp gu chị em văn phòng, gọn nhẹ."))).toEqual([]);
    });

    it("does not match a pronoun hidden inside a longer word", () => {
      expect(codes(hook("🎒 Túi tranh họa tiết nổi bật, mặt da mịn, nhẹ."))).toEqual([]);
    });

    it("allows pronouns after the first line (the call to message)", () => {
      expect(codes(BODY.replace("nhé!", "nhé! Em tư vấn anh/chị ngay."))).toEqual([]);
      expect(codes(BODY.replace("hợp với bạn nhé!", "hợp với anh/chị nhé!"))).toEqual([]);
    });
  });

  describe("inspect follow-ups (2026-11-26)", () => {
    const hook = (line: string) => BODY.replace("🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm.", line);

    it("does not read 'bạn đồng hành', 'một mình', 'phong cách Anh', 'tiếng Anh' as pronouns in the hook", () => {
      expect(codes(hook("🎒 Chiếc túi là người bạn đồng hành gọn nhẹ mỗi ngày."))).toEqual([]);
      expect(codes(hook("🎒 Chiếc đèn cho góc học một mình thêm ấm áp."))).toEqual([]);
      expect(codes(hook("🎒 Chiếc túi mang phong cách Anh cổ điển, gọn nhẹ."))).toEqual([]);
      expect(codes(hook("🎒 Cuốn sổ học tiếng Anh nhỏ gọn, bìa mềm mịn."))).toEqual([]);
      expect(codes(hook("🎒 Chiếc túi cùng anh dạo phố cuối tuần."))).toEqual(["HOOK_PRONOUN"]);
    });

    it("treats an emoji with or without its variation selector or skin tone as the same emoji", () => {
      expect(codes(BODY.replace("✨", "✔").replace("🔥", "✔️"))).toEqual(["EMOJI_REPEATED"]);
      expect(codes(BODY.replace("✨", "👍").replace("🔥", "👍🏽"))).toEqual(["EMOJI_REPEATED"]);
    });

    it("blocks asking to leave a phone number under the post", () => {
      expect(codes(withExtra("Để lại SĐT dưới bài nhé."))).toContain("PHONE_COMMENT_IN_POST");
      expect(codes(withExtra("Để lại số điện thoại để được gọi."))).toContain("PHONE_COMMENT_IN_POST");
    });
  });
});
