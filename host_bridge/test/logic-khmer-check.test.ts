import { describe, expect, it } from "vitest";
import { type KhmerCheckInput, checkKhmer, khmerScriptProblem, vietnameseWords } from "../src/logic/khmer-check.js";

const SKU = "GF393";
const SUFFIX = `\n\n(${SKU})`;
const PROMO_KM = "បញ្ចុះតម្លៃ 30% សម្រាប់អតិថិជន 50 នាក់ដំបូង";
const PROMO_VI = "Giảm 30% cho 50 khách đầu tiên";
/** A commitment-sounding sentence with no number: allowed wording (amend 2026-11-25). */
const COMMITMENT_KM = "ធានាគុណភាព";
/** A commitment with a specific term (7 days): the prompt keeps it out; the check blocks only money (amend 2026-12-12). */
const TERM_KM = "ប្តូរបានក្នុងរយៈពេល ៧ ថ្ងៃ";

function texts(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    post_km: `កាបូបស្អាត។ ផ្ញើសារមកយើងខ្ញុំ!${SUFFIX}`,
    intro_km: "សួស្តី #{FULL_NAME}! សូមណែនាំកាបូបថ្មី។",
    offer_km: `${PROMO_KM}\nតម្លៃ $29 ។ តើបងចង់បានពណ៌អ្វី?`,
    promo_km: PROMO_KM,
    ...overrides,
  };
}

function input(overrides: Partial<KhmerCheckInput> = {}): KhmerCheckInput {
  return { texts: texts(), sku: SKU, price: 29, allowed_numbers: [PROMO_VI], ...overrides };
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
    const result = checkKhmer(input({ texts: texts({ post_km: `កាបូប sản phẩm ស្អាត${SUFFIX}`, intro_km: "សួស្តី #{FULL_NAME}! đẹp" }) }));
    expect(result.ok).toBe(false);
    expect(result.errors.filter((error) => error.code === "KHMER_VIETNAMESE_LEFT").map((error) => error.text)).toEqual(["post_km", "intro_km"]);
    expect(result.errors[0]?.message_vi).toContain("post_km");
    expect(result.errors[0]?.message_vi).toContain("sản phẩm");
  });

  it("blocks Latin letters glued to Khmer letters inside one word (GF393 post 02, 2026-12-03)", () => {
    const broken = `⚡ ាបeraសាច់ស្បែកពណ៌ខ្មៅជួយលើកកម្ពស់គ្រប់ឈុតសម្លៀកបំពាក់។${SUFFIX}`;
    expect(codes(input({ texts: texts({ post_km: broken }) }))).toEqual(["KHMER_LATIN_MIXED"]);
    expect(textsOf(input({ texts: texts({ post_km: broken }) }), "KHMER_LATIN_MIXED")).toEqual(["post_km"]);
    expect(codes(input({ texts: texts({ intro_km: "សួស្តីabc #{FULL_NAME}!" }) }))).toEqual(["KHMER_LATIN_MIXED"]);
  });

  it("still allows a brand word, the SKU and a placeholder next to Khmer with spaces", () => {
    expect(checkKhmer(input({ texts: texts({ post_km: `កាបូប Samsonite ស្អាត TUCANO។${SUFFIX}`, intro_km: "សួស្តី #{FULL_NAME}! សូមណែនាំ។" }) })).ok).toBe(true);
  });

  it("allows plain Latin brand words", () => {
    expect(checkKhmer(input({ texts: texts({ post_km: `កាបូប Samsonite ស្អាត${SUFFIX}` }) })).ok).toBe(true);
  });

  describe("numbers that are not money pass (KM-1, amend 2026-12-12)", () => {
    it.each([
      ["2 ngăn", "កាបូប 2 ថត"],
      ["giảm 30%", "បញ្ចុះតម្លៃ 30%"],
      ["còn 5 chiếc", "នៅសល់ 5 គ្រឿង"],
      ["đến hết 30/11", "ដល់ 30/11"],
      ["bluetooth 5.4", "ភ្ជាប់ Bluetooth 5.4"],
      ["a year", "កាបូប 2026 ស្អាត"],
    ])("accepts %s with no allowed numbers at all", (_label, line) => {
      const value = input({ allowed_numbers: [], texts: texts({ post_km: `${line}${SUFFIX}` }) });
      expect(checkKhmer(value)).toEqual({ ok: true, errors: [] });
    });

    it("accepts a number in any digit script, in every text", () => {
      for (const digits of ["2026", "𝟒𝟗", "៤៩", "４９"]) {
        const value = input({ allowed_numbers: [], texts: texts({ post_km: `កាបូប ${digits} ស្អាត${SUFFIX}`, intro_km: `សួស្តី #{FULL_NAME}! ${digits} ថត។` }) });
        expect(checkKhmer(value)).toEqual({ ok: true, errors: [] });
      }
    });

    it("accepts the promo numbers whether or not they are listed", () => {
      expect(checkKhmer(input({ allowed_numbers: ["30", "50"] })).ok).toBe(true);
      expect(checkKhmer(input({ allowed_numbers: [] })).ok).toBe(true);
    });

    it("still blocks money that is not the price next to those numbers", () => {
      for (const money of ["29 ដុល្លារ", "20k", "$5"]) {
        const value = input({ allowed_numbers: [], texts: texts({ post_km: `បញ្ចុះតម្លៃ 30% នៅសល់ 5 គ្រឿង ${money}${SUFFIX}` }) });
        expect(codes(value)).toEqual(["KHMER_MONEY_NOT_PRICE"]);
        expect(textsOf(value, "KHMER_MONEY_NOT_PRICE")).toEqual(["post_km"]);
      }
    });
  });

  it("no longer asks for a shop name anywhere (amend 2026-11-25)", () => {
    const value = input({ texts: texts({ post_km: `កាបូបស្អាត។${SUFFIX}`, intro_km: "សួស្តី #{FULL_NAME}!" }) });
    expect(checkKhmer(value)).toEqual({ ok: true, errors: [] });
  });

  it("expects the post to end with (SKU) when the SKU is given", () => {
    for (const post_km of ["កាបូបស្អាត។", `(${SKU}) កាបូបស្អាត។`, "កាបូបស្អាត។ GF393", "កាបូបស្អាត។ (GM300)", "កាបូបស្អាត។ (gf393)"]) {
      const value = input({ texts: texts({ post_km }) });
      expect(textsOf(value, "KHMER_SKU_SUFFIX_MISSING")).toEqual(["post_km"]);
      expect(checkKhmer(value).errors.find((error) => error.code === "KHMER_SKU_SUFFIX_MISSING")?.message_vi).toContain(`(${SKU})`);
    }
    expect(checkKhmer(input({ texts: texts({ post_km: `កាបូបស្អាត។ (${SKU})  \n` }) })).ok).toBe(true);
  });

  it("does not ask for the suffix without an SKU", () => {
    expect(checkKhmer(input({ sku: undefined, texts: texts({ post_km: "កាបូបស្អាត។" }) })).ok).toBe(true);
    expect(checkKhmer(input({ sku: "", texts: texts({ post_km: "កាបូបស្អាត។" }) })).ok).toBe(true);
  });

  it("never counts the SKU's own digits or letters as money or Vietnamese", () => {
    for (const sku of ["GF393", "H018", "AB20K", "A2026"]) {
      const value = input({ sku, texts: texts({ post_km: `កាបូប ${sku} ស្អាត។\n\n(${sku})` }) });
      expect(checkKhmer(value)).toEqual({ ok: true, errors: [] });
    }
  });

  it("keeps the SKU out of the quick replies (amend 2026-11-25)", () => {
    const value = input({ texts: texts({ intro_km: `សួស្តី #{FULL_NAME}! ${SKU}`, offer_km: `${PROMO_KM}\nតម្លៃ $29 (${SKU})` }) });
    expect(codes(value)).toEqual(["KHMER_SKU_NOT_ALLOWED", "KHMER_SKU_NOT_ALLOWED"]);
    expect(textsOf(value, "KHMER_SKU_NOT_ALLOWED")).toEqual(["intro_km", "offer_km"]);
  });

  it("blocks a placeholder left in a final text but keeps #{FULL_NAME}", () => {
    const value = input({ texts: texts({ offer_km: "{PROMO}\nតម្លៃ $29 ｛SHOP｝" }) });
    expect(codes(value)).toEqual(["KHMER_PLACEHOLDER_LEFT"]);
    expect(checkKhmer(value).errors[0]?.message_vi).toContain("{PROMO}");
    expect(checkKhmer(value).errors[0]?.message_vi).toContain("{SHOP}");
  });

  it("blocks money that is not the formatted price", () => {
    for (const money of ["$30", "29$", "៛", "USD", "២៩ ដុល្លារ", "$290", "$29.5", "20k", "5 រៀល"]) {
      const value = input({ texts: texts({ post_km: `កាបូប ${money}${SUFFIX}` }) });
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

  it("lets commitment wording without a number through (policy removed, amend 2026-11-25)", () => {
    const offer = `${COMMITMENT_KM}\n${PROMO_KM}\nតម្លៃ $29`;
    expect(checkKhmer(input({ texts: texts({ offer_km: offer }) }))).toEqual({ ok: true, errors: [] });
  });

  it("does not check a term written in a commitment: only money is blocked (amend 2026-12-12)", () => {
    const term = texts({ offer_km: `${TERM_KM}\nតម្លៃ $29`, post_km: `${TERM_KM}${SUFFIX}` });
    expect(checkKhmer(input({ texts: term }))).toEqual({ ok: true, errors: [] });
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

  describe("lines of the post (content standard, amend 2026-11-25)", () => {
    const POST_VI = "🎒 Túi gọn nhẹ.\n✨ Da mềm.\n🔥 Màu đen.\n💬 Nhắn tin ngay!";
    const KM_4 = "🎒 កាបូបស្រាល\n✨ ស្បែករលោង\n🔥 ពណ៌ខ្មៅ\n💬 ផ្ញើសារមកឥឡូវ!";
    const withPost = (post_km: string) => input({ post_vi: POST_VI, texts: texts({ post_km: `${post_km}${SUFFIX}` }) });

    it("accepts a Khmer post on the same lines, the (SKU) line not counted", () => {
      expect(checkKhmer(withPost(KM_4)).ok).toBe(true);
    });

    it("blocks a Khmer post whose lines were merged or split", () => {
      expect(textsOf(withPost(KM_4.replace(/\n/gu, " ")), "KHMER_LINES_MISMATCH")).toEqual(["post_km"]);
      expect(codes(withPost(`${KM_4}\n🌿 បន្ថែម`))).toEqual(["KHMER_LINES_MISMATCH"]);
    });

    it("does not count blank lines, and skips the rule without post_vi", () => {
      expect(checkKhmer(withPost(KM_4.replace(/\n/gu, "\n\n"))).ok).toBe(true);
      expect(checkKhmer(input({ texts: texts({ post_km: `${KM_4.replace(/\n/gu, " ")}${SUFFIX}` }) })).ok).toBe(true);
    });
  });

  describe("script of the translation (fix 2026-11-26: flash-lite answered in Thai)", () => {
    const THAI = "กระเป๋าสะพายข้างทรงกล่องสวยทันสมัย สั่งซื้อได้เลย";
    const KHMER = "កាបូបស្ពាយចៀងរាងប្រអប់ស្អាតទាន់សម័យ";

    it("tells Thai, Lao and Myanmar letters and a text without any Khmer from real Khmer", () => {
      expect(khmerScriptProblem(KHMER)).toBeNull();
      expect(khmerScriptProblem(`${KHMER} #{FULL_NAME} (GF393) $11 ១២`)).toBeNull();
      expect(khmerScriptProblem(THAI)).toMatchObject({ kind: "WRONG_SCRIPT" });
      expect(khmerScriptProblem("ກະເປົາສະຫວຍ")).toMatchObject({ kind: "WRONG_SCRIPT" });
      expect(khmerScriptProblem("ကျောပိုးအိတ်")).toMatchObject({ kind: "WRONG_SCRIPT" });
      expect(khmerScriptProblem("Beautiful bag, order now")).toMatchObject({ kind: "NO_KHMER" });
      expect(khmerScriptProblem(`${KHMER} ${THAI}`)).toMatchObject({ kind: "WRONG_SCRIPT" });
    });

    it("blocks a Thai post, intro or offer even when every other check passes", () => {
      const thai = checkKhmer(input({ texts: texts({ post_km: `${THAI}${SUFFIX}`, intro_km: "สวัสดี #{FULL_NAME}", offer_km: "ราคา $29" }) }));
      expect(thai.errors.filter((error) => error.code === "KHMER_WRONG_SCRIPT").map((error) => error.text)).toEqual(["post_km", "intro_km", "offer_km"]);
      expect(thai.errors[0]?.action_vi).toContain("tiếng Thái");
    });

    it("blocks a text with no Khmer letter at all, but allows an empty promo", () => {
      expect(textsOf(input({ texts: texts({ intro_km: "Hello #{FULL_NAME}" }) }), "KHMER_NO_KHMER")).toEqual(["intro_km"]);
      expect(checkKhmer(input({ texts: texts({ promo_km: "" }) })).ok).toBe(true);
    });
  });
});

