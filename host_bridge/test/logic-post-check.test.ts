import { describe, expect, it } from "vitest";
import { POST_MAX_CHARS, POST_MAX_EMOJI, POST_MAX_LINES, POST_MIN_CHARS, POST_MIN_EMOJI, POST_MIN_LINES, PostLayout, checkPost, countPostChars } from "../src/logic/post-check.js";

/** A clean 5-line post: 150-450 characters, 5 line-start emoji, no digit, no money. */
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
    expect(checkPost(BODY)).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it("accepts the layout option but ignores it: a 4-line or a 5-line first post passes (TXT-5)", () => {
    expect([...PAGE].length).toBeGreaterThanOrEqual(POST_MIN_CHARS);
    expect(checkPost(PAGE, { layout: PostLayout.PageFormula })).toEqual({ ok: true, errors: [], warnings: [] });
    expect(checkPost(BODY, { layout: PostLayout.PageFormula })).toEqual({ ok: true, errors: [], warnings: [] });
    expect(checkPost(BODY, { layout: PostLayout.Free })).toEqual({ ok: true, errors: [], warnings: [] });
  });

  describe("looser frame of formula v3 (TXT-5, amend 2026-12-12)", () => {
    /** 380 characters, 6 lines, ✔️ four times, a pronoun in the hook, a 25-word sentence and the cliche "đẳng cấp". */
    const LOOSE = [
      "🔥 Bạn cần một chiếc túi đeo chéo gọn mà vẫn đẳng cấp?",
      "👜 Túi da mềm đứng form đựng vừa điện thoại ví chìa khóa sổ tay và cả chai nước khi bạn ra ngoài cả ngày dài.",
      "✔️ Hai ngăn chính rộng rãi, chia đồ gọn gàng, tìm gì cũng thấy.",
      "✔️ Bốn đinh tán ở đáy giữ túi đứng rất vững.",
      "✔️ Dây đeo chỉnh được độ dài, đeo chéo hay đeo vai đều đẹp.",
      "✔️ Nhắn tin cho page để nhận báo giá ưu đãi nhé!",
    ].join("\n");

    it("passes the post Bắp Đại Ca approved in shape; the cliche is only a warning", () => {
      expect(countPostChars(LOOSE)).toBe(380);
      expect(LOOSE.split("\n")[1]?.replace(/^\S+ /u, "").replace(/\.$/u, "").split(/\s+/u)).toHaveLength(25);
      const result = checkPost(LOOSE);
      expect(result.ok).toBe(true);
      expect(result.errors).toEqual([]);
      expect(result.warnings.map((warning) => warning.code)).toEqual(["CLICHE_IN_POST"]);
      expect(result.warnings[0]?.message_vi).toContain("đẳng cấp");
    });

    it("sets the new bounds: 150-450 characters, 4-8 lines, 2-8 emoji", () => {
      expect([POST_MIN_CHARS, POST_MAX_CHARS, POST_MIN_LINES, POST_MAX_LINES, POST_MIN_EMOJI, POST_MAX_EMOJI]).toEqual([150, 450, 4, 8, 2, 8]);
    });

    it("still blocks every hard rule in the loose post", () => {
      const withLine = (line: string) => LOOSE.replace("nhé!", `nhé! ${line}`);
      expect(codes(withLine("Chỉ 29 đô."))).toEqual(["MONEY_IN_POST"]);
      expect(codes(withLine("Xem tại shop.com."))).toEqual(["LINK_IN_POST"]);
      expect(codes(withLine("Bình luận sđt nhé."))).toEqual(["PHONE_COMMENT_IN_POST"]);
      expect(codes(withLine("Giá {PRICE}."))).toEqual(["PLACEHOLDER_NOT_ALLOWED"]);
      expect(codes(`${LOOSE}\n(GF393)`)).toEqual(["SKU_IN_DRAFT"]);
      expect(codes(withLine("Được kiểm hàng."))).toEqual(["INSPECTION_IN_POST"]);
    });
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

  describe("numbers that are not money pass (TXT-1, amend 2026-12-12)", () => {
    it.each([
      ["2 ngăn", "Có 2 ngăn."],
      ["giảm 30%", "Giảm 30% hôm nay."],
      ["còn 5 chiếc", "Chỉ còn 5 chiếc."],
      ["đến hết 30/11", "Áp dụng đến hết 30/11."],
      ["bluetooth 5.4", "Kết nối bluetooth 5.4."],
      ["a weight", "Nhẹ chỉ 350g."],
      ["a time span", "Giao trong 3 ngày."],
    ])("accepts %s without a promo or allowed numbers", (_label, sentence) => {
      expect(checkPost(withExtra(sentence))).toEqual({ ok: true, errors: [], warnings: [] });
    });

    it("accepts every one of them in a single post", () => {
      const text = [
        "🎒 Túi đeo chéo 2 ngăn gọn nhẹ cho buổi sáng.",
        "✨ Kết nối bluetooth 5.4, đeo cả ngày không mỏi vai.",
        "🔥 Giảm 30% đến hết 30/11, chỉ còn 5 chiếc.",
        "🌿 Khóa kéo trơn tru, dùng lâu vẫn đẹp như mới.",
        "💬 Nhắn tin ngay để chọn màu hợp với bạn nhé!",
      ].join("\n");
      expect(checkPost(text)).toEqual({ ok: true, errors: [], warnings: [] });
    });

    it.each([
      ["mathematical bold", "𝟓𝟎"],
      ["double-struck", "𝟝𝟘"],
      ["full-width", "５０"],
      ["khmer", "៥០"],
      ["superscript", "⁵⁰"],
    ])("accepts %s digits that are not money", (_label, digits) => {
      expect(codes(withExtra(`Còn ${digits} suất.`))).toEqual([]);
    });

    it("accepts the promo/allowed options for compatibility without changing the verdict", () => {
      const options = { promo: "Giảm 30%", allowed_numbers: ["3 ngăn"], allowed_figures: ["1 l"] };
      expect(checkPost(withExtra("Còn 7 suất."), options)).toEqual({ ok: true, errors: [], warnings: [] });
      expect(codes(withExtra("Chỉ 29 đô."), options)).toEqual(["MONEY_IN_POST"]);
    });
  });

  it.each([
    ["29 đô", "Chỉ 29 đô."],
    ["20k", "Chỉ 20k."],
    ["$5", "Chỉ $5."],
  ])("still blocks money with only MONEY_IN_POST: %s", (_label, sentence) => {
    expect(codes(withExtra(sentence))).toEqual(["MONEY_IN_POST"]);
  });

  it("blocks money even when the number is in the promo or allowed texts", () => {
    expect(codes(withExtra("Giảm 30 đô."), { promo: "Giảm 30%" })).toEqual(["MONEY_IN_POST"]);
    expect(codes(withExtra("Chỉ $350."), { allowed_numbers: ["350g"] })).toEqual(["MONEY_IN_POST"]);
  });

  it("blocks a bold-digit price with a dollar sign", () => {
    expect(codes(withExtra("Giá $𝟐𝟗."))).toEqual(["MONEY_IN_POST"]);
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

  it("checks the line bounds: 4 to 8 lines", () => {
    const rows = BODY.split("\n");
    expect(codes(rows.slice(0, 3).join("\n").padEnd(160, "x"))).toContain("TOO_FEW_LINES");
    expect(codes(BODY.replace(/\n/gu, " "))).toContain("TOO_FEW_LINES");
    const extra = ["🍀 Dây đeo chỉnh được.", "🎯 Hàng về đủ màu.", "💎 Da mềm.", "🌙 Đẹp."];
    expect(codes([...rows, ...extra.slice(0, 3)].join("\n"))).toEqual([]);
    expect(codes([...rows, ...extra].join("\n"))).toEqual(["TOO_MANY_LINES", "TOO_MANY_EMOJI"]);
    expect(codes([...rows, ...extra.map((row) => row.replace(/^\S+ /u, ""))].join("\n"))).toEqual(["TOO_MANY_LINES"]);
  });

  it("does not count blank lines", () => {
    expect(checkPost(BODY.replace(/\n/gu, "\n\n")).ok).toBe(true);
  });

  it("no longer limits the words of a sentence (TXT-5)", () => {
    const long = "Túi này nhỏ gọn vừa đủ cho điện thoại ví chìa khóa và cả bình nước nhỏ khi bạn đi làm mỗi sáng sớm cùng sổ tay";
    expect(long.split(" ").length).toBeGreaterThanOrEqual(25);
    expect(codes(BODY.replace("Da mềm, đường may chắc, đeo cả ngày không mỏi vai.", long))).toEqual([]);
  });

  it("counts 2 to 8 emoji, a ZWJ sequence or a flag as one", () => {
    const rows = BODY.split("\n").map((row) => row.replace(/^\S+ /u, ""));
    const withEmoji = (emojis: string[]) => rows.map((row, index) => (emojis[index] ? `${emojis[index]} ${row}` : row)).join("\n");
    expect(codes(withEmoji(["🎒"]))).toEqual(["TOO_FEW_EMOJI"]);
    expect(checkPost(withEmoji(["🎒", "✨"])).ok).toBe(true);
    expect(checkPost(withEmoji(["👨‍👩‍👧", "🇻🇳"])).ok).toBe(true);
    const eight = [...rows, "Dây đeo chỉnh được.", "Hàng về đủ màu.", "Da mềm."];
    const emojiOf = ["🎒", "✨", "🔥", "🌿", "💬", "🍀", "🎯", "💎"];
    expect(codes(eight.map((row, index) => `${emojiOf[index]} ${row}`).join("\n"))).toEqual([]);
    expect(codes(eight.map((row, index) => `${emojiOf[index]} ${index === 7 ? "🌙 " : ""}${row}`).join("\n"))).toEqual(["TOO_MANY_EMOJI", "EMOJI_NOT_AT_LINE_START"]);
  });

  it("wants emoji at the start of a line only, and allows a repeated emoji (✔️ list, TXT-5)", () => {
    expect(codes(BODY.replace("🌿 ", "").replace("nhé!", "nhé! 🙌"))).toEqual(["EMOJI_NOT_AT_LINE_START"]);
    expect(codes(BODY.replace("✨", "🎒"))).toEqual([]);
    expect(codes(BODY.replace("✨", "✔").replace("🔥", "✔️").replace("🌿", "✔️"))).toEqual([]);
  });

  it.each([
    ["chất lượng cao", "Da chất lượng cao."],
    ["siêu phẩm", "Một siêu phẩm."],
    ["đẳng cấp", "Phong cách đẳng cấp."],
    ["hoàn hảo", "Thiết kế hoàn hảo."],
    ["chất lượng số 1", "Chất lượng số 1."],
    ["rẻ vô địch", "Giá rẻ vô địch."],
  ])("only warns about the cliche, the post still passes: %s (TXT-5)", (_label, sentence) => {
    const result = checkPost(withExtra(sentence));
    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((warning) => warning.code)).toEqual(["CLICHE_IN_POST"]);
    expect(result.warnings[0]?.action_vi).not.toBe("");
  });

  it("does not mistake a longer word for a cliche", () => {
    expect(checkPost(withExtra("Gọn như đỉnh núi nhỏ."))).toEqual({ ok: true, errors: [], warnings: [] });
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
    const result = checkPost("Giá $29 {PRICE} 🔥🔥🔥🔥🔥🔥🔥🔥🔥");
    expect(result.errors.map((error) => error.code).sort()).toEqual(
      ["EMOJI_NOT_AT_LINE_START", "MONEY_IN_POST", "PLACEHOLDER_NOT_ALLOWED", "POST_TOO_SHORT", "TOO_FEW_LINES", "TOO_MANY_EMOJI"].sort(),
    );
    for (const error of result.errors) {
      expect(error.message_vi).not.toBe("");
      expect(error.action_vi).not.toBe("");
    }
  });

  it.each([
    "🎒 Bạn cần một chiếc túi dáng hộp cá tính?",
    "🎒 Chị sẽ mê chiếc túi dáng hộp cá tính này.",
    "🎒 Em tặng bạn chiếc túi dáng hộp cứng cáp.",
    "🎒 Chúng tôi giới thiệu túi dáng hộp cá tính.",
    "🎒 Quý khách sẽ thích túi dáng hộp cá tính.",
  ])("allows a pronoun in the hook line: %s (TXT-5)", (line) => {
    expect(codes(BODY.replace("🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm.", line))).toEqual([]);
  });

  describe("inspect follow-ups (2026-11-26)", () => {
    it("blocks asking to leave a phone number under the post", () => {
      expect(codes(withExtra("Để lại SĐT dưới bài nhé."))).toContain("PHONE_COMMENT_IN_POST");
      expect(codes(withExtra("Để lại số điện thoại để được gọi."))).toContain("PHONE_COMMENT_IN_POST");
    });
  });
});
