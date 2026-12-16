import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_SOURCE_INLINE_BYTES } from "../src/files/analysis.js";
import {
  DEFAULT_MAX_CONTENT_ROUNDS,
  DEFAULT_WRITE_MAX_IMAGES,
  NO_ALLOWED_NUMBERS_VI,
  NO_FEEDBACK_VI,
  NO_RECENT_OPENINGS_VI,
  buildDraftsContext,
  checkContentInput,
  checkDrafts,
  closingRule,
  confirmedFigures,
  nextContentRound,
  recentOpenings,
  resolveContentSettings,
  userBriefTexts,
} from "../src/logic/content-flow.js";

const NOW = "2026-11-25T12:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.parse(NOW) - days * DAY_MS).toISOString();

/** Three body lines of the short format; a draft adds its opening as the first line (4 lines, 4 line-start emoji, 150-450 characters). */
const BODY = [
  "✨ Da mềm, đường may chắc, đeo cả ngày không mỏi vai.",
  "🔥 Màu đen dễ phối với áo sơ mi hay quần jean.",
  "💬 Nhắn tin ngay để chọn màu hợp với bạn nhé!",
].join("\n");

const draft = (type: string, opening: string, rest = BODY) => ({ type, text_vi: `🎒 ${opening}\n${rest}`, opening_line: opening });

const FANPAGES_JSON = JSON.stringify({
  _note: "x",
  golden_home: { display_name: "Golden Home", policy_vi: "Đổi trả trong bảy ngày", policy_km: "" },
  homehub: { display_name: "HomeHub", policy_vi: "", policy_km: "" },
});

const BRIEF = {
  name: { value: "Túi đeo chéo", source: "ai" },
  category: { value: "bag", source: "ai" },
  colors: { value: ["đen", "nâu"], source: "ai" },
  sizes: { value: [], source: "ai" },
  selling_points: { value: ["gọn nhẹ", "da mềm", "khóa chắc"], source: "ai" },
  sell_price_usd: { value: 29, source: "user" },
  promo: { value: "Giảm 30% cho 50 khách đầu tiên", source: "user" },
  restock: { value: false, source: "user" },
  budget_vnd: { value: 300000, source: "user" },
  fanpages: { value: ["golden_home"], source: "user" },
};

describe("resolveContentSettings", () => {
  it("fills the defaults when the settings are empty", () => {
    expect(resolveContentSettings({})).toEqual({ ok: true, settings: { max_content_rounds: DEFAULT_MAX_CONTENT_ROUNDS, opening_history_days: 60, write_max_images: 6, start_round: 1 } });
    expect(DEFAULT_MAX_CONTENT_ROUNDS).toBe(3);
    expect(DEFAULT_WRITE_MAX_IMAGES).toBe(6);
  });

  it("reads numbers and numeric strings", () => {
    expect(resolveContentSettings({ max_content_rounds: "5", opening_history_days: "90", start_round: 2 })).toEqual({
      ok: true,
      settings: { max_content_rounds: 5, opening_history_days: 90, write_max_images: 6, start_round: 2 },
    });
  });

  it("refuses max_content_rounds outside 1..20 and opening_history_days outside 1..365, naming the setting", () => {
    for (const bad of [0, 21, 2.5, "abc", -1]) {
      const result = resolveContentSettings({ max_content_rounds: bad });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SETTING_INVALID");
        expect(result.error.message_vi).toContain("max_content_rounds");
        expect(result.error.action_vi).toContain("20");
      }
    }
    for (const bad of [0, 366, "x"]) {
      const result = resolveContentSettings({ opening_history_days: bad });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.message_vi).toContain("opening_history_days");
        expect(result.error.action_vi).toContain("365");
      }
    }
    expect(resolveContentSettings({ opening_history_days: 365 })).toMatchObject({ ok: true });
  });

  it("reads write_max_images (1..6, default 6) and names it when invalid; a value in settings still wins", () => {
    expect(resolveContentSettings({ write_max_images: "5" })).toMatchObject({ ok: true, settings: { write_max_images: 5 } });
    expect(resolveContentSettings({ write_max_images: 3 })).toMatchObject({ ok: true, settings: { write_max_images: 3 } });
    for (const bad of [0, 7, "x", 1.5]) {
      const result = resolveContentSettings({ write_max_images: bad });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message_vi).toContain("write_max_images");
    }
  });

  it("start_round is at least 1 and never above max_content_rounds", () => {
    expect(resolveContentSettings({ max_content_rounds: 3, start_round: 9 })).toMatchObject({ settings: { start_round: 3 } });
    expect(resolveContentSettings({ start_round: 0 })).toMatchObject({ settings: { start_round: 1 } });
    expect(resolveContentSettings({ start_round: "x" })).toMatchObject({ settings: { start_round: 1 } });
    expect(resolveContentSettings({ start_round: 2.9 })).toMatchObject({ settings: { start_round: 2 } });
    expect(resolveContentSettings({ start_round: null })).toMatchObject({ settings: { start_round: 1 } });
  });
});

describe("nextContentRound", () => {
  it("has a next round while round < max_content_rounds", () => {
    expect(nextContentRound({ round: 1, max_content_rounds: 3 })).toEqual({ has_more: true, next_round: 2 });
    expect(nextContentRound({ round: 2, max_content_rounds: 3 })).toEqual({ has_more: true, next_round: 3 });
  });

  it("the last round (or a round past it, after /retry) has none", () => {
    expect(nextContentRound({ round: 3, max_content_rounds: 3 })).toEqual({ has_more: false, next_round: 4 });
    expect(nextContentRound({ round: 4, max_content_rounds: 3 }).has_more).toBe(false);
  });
});

describe("closingRule", () => {
  it("follows sop/writing_rules.md: colours win over sizes, nothing means phone and address", () => {
    expect(closingRule(["đen", "nâu"], [])).toContain("màu");
    expect(closingRule(["đen", "nâu"], ["S", "M"])).toContain("màu");
    expect(closingRule(["đen", "nâu"], ["S", "M"])).not.toContain("cân nặng");
    expect(closingRule(["đen"], ["S", "M"])).toContain("chiều cao và cân nặng");
    expect(closingRule(["đen"], [])).toContain("số điện thoại và địa chỉ");
    expect(closingRule(undefined, undefined)).toContain("số điện thoại và địa chỉ");
    expect(closingRule("đen, nâu", "")).toContain("màu");
  });

  it("never mentions a shipping fee", () => {
    for (const rule of [closingRule(["a", "b"], []), closingRule([], ["S", "M"]), closingRule([], [])]) {
      expect(rule).not.toMatch(/phí|miễn phí|ship/iu);
    }
  });
});

describe("checkContentInput", () => {
  const settings = { telegram_chat_id: "77", gemini_model_text: "gemini-x", max_content_rounds: "3", opening_history_days: "60" };
  const row = { sku: "GF393", status: "content", fanpages: '["golden_home"]', content_round: 0 };
  const input = (over: Record<string, unknown> = {}) => ({ sku: "gf393", settings, sku_row: row, brief: BRIEF, fanpages_json_text: FANPAGES_JSON, ...over });

  it("returns the config of a SKU ready for content", () => {
    const result = checkContentInput(input());
    expect(result).toEqual({
      ok: true,
      config: {
        sku: "GF393",
        sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
        chat_id: "77",
        text_model: "gemini-x",
        max_content_rounds: 3,
        opening_history_days: 60,
        write_max_images: 6,
        start_round: 1,
        fanpages: ["golden_home"],
        promo: "Giảm 30% cho 50 khách đầu tiên",
        restock: false,
        has_promo: true,
        reference_images: [],
        write_images: [],
        write_max_total_bytes: 14_000_000,
        quick_reply_variables: { has_promo: "có", closing_rule: closingRule(["đen", "nâu"], []) },
      },
    });
  });

  it("returns the reference photos the analysis chose, so the writer sends those and not a guess by weight (INT-2, TXT-1)", () => {
    const refs = { value: ["主图/主图_03.jpg", "主图/主图_04.jpg"], source: "ai" };
    const analysed = { value: ["主图/主图_03.jpg", "主图/主图_04.jpg", "描述图/描述图_05.jpeg"], source: "ai" };
    const ok = checkContentInput(input({ brief: { ...BRIEF, reference_images: refs, analysis_images: analysed } }));
    expect(ok).toMatchObject({ ok: true, config: { reference_images: ["主图/主图_03.jpg", "主图/主图_04.jpg"] } });
    for (const bad of [undefined, { value: [], source: "ai" }, { value: "x.jpg", source: "ai" }, { value: [1, "", "  "], source: "ai" }]) {
      expect(checkContentInput(input({ brief: { ...BRIEF, reference_images: bad, analysis_images: analysed } }))).toMatchObject({ ok: true, config: { reference_images: [] } });
    }
  });

  it("a SKU analysed before the amend has reference_images chosen by the old rule (it may be a Flow png): the writer falls back to pick_source (INT-2, review 2026-12-11)", () => {
    const refs = { value: ["描述图/描述图_05.jpeg_8f1717af_2K.png", "1.png"], source: "ai" };
    expect(checkContentInput(input({ brief: { ...BRIEF, reference_images: refs } }))).toMatchObject({ ok: true, config: { reference_images: [] } });
    expect(checkContentInput(input({ brief: { ...BRIEF, reference_images: refs, analysis_images: { value: [], source: "ai" } } }))).toMatchObject({ ok: true, config: { reference_images: [] } });
  });

  describe("write_images: the photos the writer sends (TXT-5, amend 2026-12-12)", () => {
    const refs = { value: ["主图/a.jpg", "主图/b.jpg"], source: "ai" };
    const analysis = ["主图/a.jpg", "描述图/1.jpg", "描述图/2.jpg", "主图/b.jpg", "描述图/3.jpg", "描述图/4.jpg", "描述图/5.jpg", "描述图/6.jpg"];
    const analysed = { value: analysis, source: "ai" };
    const withMax = (max: number | undefined, brief: Record<string, unknown>) => checkContentInput(input({ settings: { ...settings, write_max_images: max }, brief }));

    it("puts the reference photos first, then the other description photos in their order, up to write_max_images (default 6)", () => {
      expect(withMax(undefined, { ...BRIEF, reference_images: refs, analysis_images: analysed })).toMatchObject({
        ok: true,
        config: { write_max_images: 6, reference_images: ["主图/a.jpg", "主图/b.jpg"], write_images: ["主图/a.jpg", "主图/b.jpg", "描述图/1.jpg", "描述图/2.jpg", "描述图/3.jpg", "描述图/4.jpg"] },
      });
      expect(withMax(3, { ...BRIEF, reference_images: refs, analysis_images: analysed })).toMatchObject({ ok: true, config: { write_images: ["主图/a.jpg", "主图/b.jpg", "描述图/1.jpg"] } });
      expect(withMax(1, { ...BRIEF, reference_images: refs, analysis_images: analysed })).toMatchObject({ ok: true, config: { write_images: ["主图/a.jpg"] } });
    });

    it("never sends a photo twice, trims names and skips empty or non-text entries", () => {
      const messy = { value: [" 描述图/1.jpg ", "主图/a.jpg", "描述图/1.jpg", "", 7, "描述图/2.jpg"], source: "ai" };
      const result = withMax(6, { ...BRIEF, reference_images: { value: ["主图/a.jpg", " 主图/a.jpg"], source: "ai" }, analysis_images: messy });
      expect(result).toMatchObject({ ok: true, config: { write_images: ["主图/a.jpg", "描述图/1.jpg", "描述图/2.jpg"] } });
    });

    it("keeps the description photos when the reference list is unusable", () => {
      expect(withMax(2, { ...BRIEF, reference_images: { value: "x.jpg", source: "ai" }, analysis_images: analysed })).toMatchObject({ ok: true, config: { reference_images: [], write_images: ["主图/a.jpg", "描述图/1.jpg"] } });
    });

    it("an older SKU without analysis_images sends nothing, so the workflow falls back to pick_source", () => {
      expect(withMax(6, { ...BRIEF, reference_images: refs })).toMatchObject({ ok: true, config: { reference_images: [], write_images: [] } });
      expect(withMax(6, { ...BRIEF, reference_images: refs, analysis_images: { value: [], source: "ai" } })).toMatchObject({ ok: true, config: { write_images: [] } });
    });

    it("sends the INT-4 byte budget of the analysis (14 MB raw) with the list", () => {
      expect(withMax(6, { ...BRIEF, reference_images: refs, analysis_images: analysed })).toMatchObject({ ok: true, config: { write_max_total_bytes: DEFAULT_MAX_SOURCE_INLINE_BYTES } });
      expect(DEFAULT_MAX_SOURCE_INLINE_BYTES).toBe(14_000_000);
    });
  });

  it("ignores old policy fields of fanpages.json: no has_policy at all (amend 2026-11-25)", () => {
    const both = checkContentInput(input({ sku_row: { ...row, fanpages: '["golden_home","homehub"]' } }));
    expect(both.ok).toBe(true);
    if (!both.ok) return;
    expect(both.config).not.toHaveProperty("has_policy");
    expect(both.config.quick_reply_variables).toEqual({ has_promo: "có", closing_rule: closingRule(["đen", "nâu"], []) });
  });

  it("no promo and restock yes: has_promo false and restock true", () => {
    const brief = { ...BRIEF, promo: undefined, restock: { value: true, source: "user" } };
    const result = checkContentInput(input({ brief }));
    expect(result).toMatchObject({ ok: true, config: { promo: null, has_promo: false, restock: true, quick_reply_variables: { has_promo: "không" } } });
    const blank = checkContentInput(input({ brief: { ...BRIEF, promo: { value: "   ", source: "user" }, restock: { value: "yes", source: "user" } } }));
    expect(blank).toMatchObject({ ok: true, config: { promo: null, has_promo: false, restock: true } });
  });

  it("start_round comes from the call and is capped by max_content_rounds", () => {
    expect(checkContentInput(input({ start_round: 2 }))).toMatchObject({ config: { start_round: 2 } });
    expect(checkContentInput(input({ start_round: 7 }))).toMatchObject({ config: { start_round: 3 } });
  });

  const errorOf = (over: Record<string, unknown>) => {
    const result = checkContentInput(input(over));
    if (result.ok) throw new Error("expected a refusal");
    return result.error;
  };

  it("a SKU that does not match the pattern is refused without a tag", () => {
    const error = errorOf({ sku: "??" });
    expect(error.code).toBe("SKU_PATTERN");
    expect(error.message_vi).not.toContain("[sku=");
  });

  it("a missing row, chat id, text model, brief or fanpage is refused with the SKU tag", () => {
    expect(errorOf({ sku_row: null })).toMatchObject({ code: "SKU_NOT_FOUND" });
    expect(errorOf({ settings: { ...settings, telegram_chat_id: "" } })).toMatchObject({ code: "CHAT_MISSING" });
    expect(errorOf({ settings: { ...settings, gemini_model_text: " " } })).toMatchObject({ code: "TEXT_MODEL_MISSING" });
    expect(errorOf({ brief: null })).toMatchObject({ code: "BRIEF_MISSING" });
    expect(errorOf({ sku_row: { ...row, fanpages: "" } })).toMatchObject({ code: "FANPAGES_MISSING" });
    expect(errorOf({ sku_row: { ...row, fanpages: '["nope"]' } })).toMatchObject({ code: "FANPAGE_UNKNOWN" });
    expect(errorOf({ fanpages_json_text: "{not json" })).toMatchObject({ code: "FANPAGES_INVALID" });
    for (const over of [{ sku_row: null }, { brief: null }, { sku_row: { ...row, fanpages: '["nope"]' } }]) {
      expect(errorOf(over).message_vi.startsWith("[sku=GF393] ")).toBe(true);
    }
  });

  it("an invalid setting is refused with the setting name and the SKU tag", () => {
    const error = errorOf({ settings: { ...settings, max_content_rounds: "0" } });
    expect(error.code).toBe("SETTING_INVALID");
    expect(error.message_vi).toMatch(/^\[sku=GF393\] .*max_content_rounds/);
  });

  it("a SKU that is not in status content is refused without a tag, so a healthy row is never blocked", () => {
    const error = errorOf({ sku_row: { ...row, status: "translating" } });
    expect(error.code).toBe("STATUS_NOT_CONTENT");
    expect(error.message_vi).toContain("translating");
    expect(error.message_vi).not.toContain("[sku=");
  });
});

describe("recentOpenings", () => {
  const history = [
    { fanpage: "golden_home", sku: "A1", opening_line: "Bạn đã từng mệt mỏi?", posted_at: daysAgo(10) },
    { fanpage: "Golden_Home", sku: "A2", opening_line: "BẠN ĐÃ TỪNG mệt mỏi!!", posted_at: daysAgo(5) },
    { fanpage: "golden_home", sku: "A3", opening_line: "Câu cũ quá rồi", posted_at: daysAgo(61) },
    { fanpage: "other", sku: "A4", opening_line: "Trang khác", posted_at: daysAgo(1) },
    { fanpage: "homehub", sku: "A5", opening_line: "Mùa đông này mặc gì?", posted_at: daysAgo(60) },
    { fanpage: "homehub", sku: "A6", opening_line: "Chưa đăng nhưng đã hẹn", posted_at: null },
    { fanpage: "golden_home", sku: "A7", opening_line: "", posted_at: daysAgo(1) },
  ];

  it("lists the openings of the SKU's fanpages inside the window, newest first, without normalised duplicates", () => {
    expect(recentOpenings({ history, fanpages: ["golden_home", "homehub"], days: 60, now: NOW })).toEqual([
      "BẠN ĐÃ TỪNG mệt mỏi!!",
      "Mùa đông này mặc gì?",
      "Chưa đăng nhưng đã hẹn",
    ]);
  });

  it("only counts the fanpages asked for, and a wider window brings older posts back", () => {
    expect(recentOpenings({ history, fanpages: ["other"], days: 60, now: NOW })).toEqual(["Trang khác"]);
    expect(recentOpenings({ history, fanpages: ["golden_home"], days: 90, now: NOW })).toContain("Câu cũ quá rồi");
    expect(recentOpenings({ history: [], fanpages: ["golden_home"], days: 60, now: NOW })).toEqual([]);
  });
});

describe("buildDraftsContext", () => {
  const base = {
    sku: "GF393",
    types: ["aida_result", "aida_curiosity", "aida_pain"],
    brief: BRIEF,
    promo: "Giảm 30% cho 50 khách đầu tiên",
    fanpages: ["golden_home"],
    history: [{ fanpage: "golden_home", opening_line: "Bạn đã từng mệt mỏi?", posted_at: daysAgo(3) }],
    days: 60,
    now: NOW,
    feedback: [
      { sku: "GF393", stage: "content", round: 2, text: "ngắn hơn", created_at: "2026-11-25T10:00:00Z" },
      { sku: "GF393", stage: "images", round: 1, text: "tay méo", created_at: "2026-11-24T10:00:00Z" },
      { sku: "GF393", stage: "content", round: 1, text: "mở đầu bằng câu hỏi", created_at: "2026-11-25T09:00:00Z" },
      { sku: "OTHER", stage: "content", round: 1, text: "không phải SKU này", created_at: "2026-11-25T09:00:00Z" },
      { sku: "GF393", stage: "content", round: 1, text: "  ", created_at: "2026-11-25T09:00:00Z" },
    ],
  };

  it("keeps fragile_details and material in the writing brief, leaves out the image-only shape and every money, promo or fanpage field (TXT-5)", () => {
    const brief = {
      ...BRIEF,
      material: { value: "da PU", source: "ai" },
      shape: { value: "Hình hộp chữ nhật đứng", source: "ai" },
      fragile_details: { value: ["2 khóa cài kim loại mặt trước"], source: "ai" },
    };
    const sent = JSON.parse(buildDraftsContext({ ...base, brief }).variables.brief_json) as Record<string, unknown>;
    expect(sent.material).toBe("da PU");
    expect(sent.fragile_details).toEqual(["2 khóa cài kim loại mặt trước"]);
    expect(sent).not.toHaveProperty("shape");
    for (const key of ["sell_price_usd", "promo", "restock", "budget_vnd", "fanpages", "reference_images", "analysis_images"]) {
      expect(sent).not.toHaveProperty(key);
    }
  });

  it("lists the numbers a person wrote in the brief as the only digits the AI may use", () => {
    const brief = { ...BRIEF, material: { value: "da bò 350g", source: "user" }, shape: { value: "3 ngăn", source: "ai" }, sizes: { value: ["M"], source: "user" } };
    expect(buildDraftsContext({ ...base, brief }).variables.allowed_numbers).toBe("350");
    const many = { ...BRIEF, material: { value: "da 350g, 2 lớp", source: "user" }, shape: { value: "dài 120cm", source: "user" } };
    expect(buildDraftsContext({ ...base, brief: many }).variables.allowed_numbers).toBe("350; 2; 120");
    expect(buildDraftsContext({ ...base, brief: many }).variables.allowed_numbers).not.toMatch(/da|dài/u);
  });

  it("gives the prompt variables of sop/prompts/write_drafts.md, never money nor fanpages in the brief", () => {
    const result = buildDraftsContext(base);
    const brief = JSON.parse(result.variables.brief_json) as Record<string, unknown>;
    expect(brief).toEqual({ name: "Túi đeo chéo", category: "bag", colors: ["đen", "nâu"], sizes: [], selling_points: ["gọn nhẹ", "da mềm", "khóa chắc"] });
    expect(result.variables.brief_json).not.toMatch(/sell_price|budget|promo|fanpages|29/u);
    expect(result.variables.post_types).toBe("1. aida_result (AIDA, hook từ kết quả hoặc được khen); 2. aida_curiosity (AIDA, hook gợi tò mò); 3. aida_pain (AIDA, hook từ nỗi đau được giải)");
    expect(result.variables.promo).toBe("Giảm 30% cho 50 khách đầu tiên");
    expect(result.variables.allowed_numbers).toBe("không có");
    expect(result.variables.recent_openings).toBe("- Bạn đã từng mệt mỏi?");
    expect(result.recent_openings).toEqual(["Bạn đã từng mệt mỏi?"]);
  });

  it("joins every content feedback of this SKU in round order", () => {
    const result = buildDraftsContext(base);
    expect(result.feedback_text).toBe("Vòng 1: mở đầu bằng câu hỏi\nVòng 2: ngắn hơn");
    expect(result.variables.feedback).toBe(result.feedback_text);
  });

  it("says so when there is no promo, no recent opening and no feedback", () => {
    const result = buildDraftsContext({ ...base, promo: null, history: [], feedback: [] });
    expect(result.variables.promo).toBe("không có");
    expect(result.variables.recent_openings).toBe(NO_RECENT_OPENINGS_VI);
    expect(result.variables.feedback).toBe(NO_FEEDBACK_VI);
  });

  it("returns a Vietnamese label for every picked type", () => {
    expect(buildDraftsContext(base).type_labels_vi).toEqual({
      aida_result: "AIDA, hook từ kết quả hoặc được khen",
      aida_curiosity: "AIDA, hook gợi tò mò",
      aida_pain: "AIDA, hook từ nỗi đau được giải",
    });
  });
});

describe("checkDrafts", () => {
  const types = ["aida_curiosity", "aida_pain", "aida_result"];
  const history = [{ fanpage: "golden_home", opening_line: "Túi nặng làm mỏi vai mỗi ngày?", posted_at: daysAgo(3) }];
  const good = [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới."), draft("aida_pain", "Vai mỏi vì túi to?"), draft("aida_result", "Nhắn tin để nhận ưu đãi hôm nay.")];
  const base = { allowed_types: types, promo: "Giảm 30% cho 50 khách đầu tiên", fanpages: ["golden_home", "homehub"], history, days: 60, now: NOW };

  it("passes three clean drafts", () => {
    const result = checkDrafts({ ...base, drafts: { drafts: good } });
    expect(result.ok).toBe(true);
    expect(result.drafts).toEqual(good);
    expect(result.checks.map((check) => check.ok)).toEqual([true, true, true]);
    expect(result.schema_errors).toEqual([]);
    expect(result.rewrite).toEqual({ types: [], intro: "", errors: [] });
  });

  it("reports per draft: money in one fails; an opening used by one of the fanpages is only a warning (TXT-5)", () => {
    const bad = [
      draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Chỉ $29.`),
      good[1],
      draft("aida_result", "Túi nặng làm mỏi vai mỗi ngày?"),
    ];
    const result = checkDrafts({ ...base, drafts: { drafts: bad } });
    expect(result.ok).toBe(false);
    expect(result.checks[0]).toMatchObject({ index: 0, type: "aida_curiosity", ok: false });
    expect(result.checks[0]?.errors.map((error) => error.code)).toContain("MONEY_IN_POST");
    expect(result.checks[1]).toMatchObject({ ok: true, errors: [], warnings: [] });
    expect(result.checks[2]).toMatchObject({ ok: true, errors: [] });
    expect(result.checks[2]?.warnings.map((warning) => warning.code)).toEqual(["OPENING_DUPLICATE"]);
    expect(result.checks[2]?.warnings[0]?.message_vi).toContain("golden_home");
    expect(result.rewrite.types).toEqual(["aida_curiosity"]);
    expect(result.rewrite.intro).toContain("aida_curiosity");
    expect(result.rewrite.errors.every((error) => error.path === "drafts[0] (aida_curiosity)")).toBe(true);
    expect(result.rewrite.errors.map((error) => error.code)).not.toContain("OPENING_DUPLICATE");
  });

  it("passes an AI draft of formula v3: 380 characters, 6 lines, ✔️ four times, a pronoun in the hook, a 25-word sentence, a cliche and an opening used before (TXT-5)", () => {
    const opening = "Bạn cần một chiếc túi đeo chéo gọn mà vẫn đẳng cấp?";
    const loose = [
      `🔥 ${opening}`,
      "👜 Túi da mềm đứng form đựng vừa điện thoại ví chìa khóa sổ tay và cả chai nước khi bạn ra ngoài cả ngày dài.",
      "✔️ Hai ngăn chính rộng rãi, chia đồ gọn gàng, tìm gì cũng thấy.",
      "✔️ Bốn đinh tán ở đáy giữ túi đứng rất vững.",
      "✔️ Dây đeo chỉnh được độ dài, đeo chéo hay đeo vai đều đẹp.",
      "✔️ Nhắn tin cho page để nhận báo giá ưu đãi nhé!",
    ].join("\n");
    expect([...loose].length).toBe(380);
    const used = [{ fanpage: "golden_home", opening_line: opening, posted_at: daysAgo(5) }];
    const result = checkDrafts({ ...base, history: used, drafts: { drafts: [{ type: "aida_curiosity", text_vi: loose, opening_line: opening }, good[1], good[2]] } });
    expect(result.ok).toBe(true);
    expect(result.checks[0]).toMatchObject({ ok: true, errors: [] });
    expect(result.checks[0]?.warnings.map((warning) => warning.code)).toEqual(["CLICHE_IN_POST", "OPENING_DUPLICATE"]);
    expect(result.rewrite).toEqual({ types: [], intro: "", errors: [] });
    expect(result.can_rewrite).toBe(false);
  });

  it.each([
    ["451 characters", `${BODY}\n🌿 ${"a".repeat(451 - [...`🎒 Túi nhỏ.\n${BODY}\n🌿 `].length)}`, "POST_TOO_LONG"],
    ["9 lines", `${BODY}\n🌿 Da mềm.\n🍀 Khóa chắc.\n🎯 Đủ màu.\nĐẹp.\nGọn.`, "TOO_MANY_LINES"],
  ])("still fails an AI draft of %s", (_label, rest, code) => {
    const result = checkDrafts({ ...base, drafts: { drafts: [draft("aida_curiosity", "Túi nhỏ.", rest), good[1], good[2]] } });
    expect(result.checks[0]?.ok).toBe(false);
    expect(result.checks[0]?.errors.map((error) => error.code)).toContain(code);
  });

  it("still fails an AI draft with a single emoji", () => {
    const plain = BODY.replace(/^\S+ /gmu, "");
    const result = checkDrafts({ ...base, drafts: { drafts: [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới, gọn gàng mỗi ngày.", plain), good[1], good[2]] } });
    expect(result.checks[0]?.errors.map((error) => error.code)).toEqual(["TOO_FEW_EMOJI"]);
  });

  it("promo numbers pass in a post, with or without a promo (only money is blocked, amend 2026-12-12)", () => {
    const withPromo = [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Giảm 30% cho 50 khách đầu tiên.`), good[1], good[2]];
    expect(checkDrafts({ ...base, drafts: { drafts: withPromo } }).ok).toBe(true);
    expect(checkDrafts({ ...base, promo: null, drafts: { drafts: withPromo } }).ok).toBe(true);
  });

  it("an opening used by two fanpages of the SKU is a warning for each fanpage; an empty opening is a schema error", () => {
    const both = [...history, { fanpage: "homehub", opening_line: "Vai mỏi vì túi to?", posted_at: daysAgo(2) }, { fanpage: "golden_home", opening_line: "vai mỏi vì túi to", posted_at: daysAgo(1) }];
    const result = checkDrafts({ ...base, history: both, drafts: { drafts: good } });
    expect(result.ok).toBe(true);
    expect(result.checks[1]?.errors).toEqual([]);
    const messages = result.checks[1]?.warnings.map((warning) => warning.message_vi) ?? [];
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("golden_home");
    expect(messages[1]).toContain("homehub");
    const empty = checkDrafts({ ...base, drafts: { drafts: [{ type: "aida_curiosity", text_vi: BODY, opening_line: "🔥🔥" }, good[1], good[2]] } });
    expect(empty.schema_errors.map((error) => error.code)).toContain("OPENING_LINE_INVALID");
  });

  it("merges a rewrite into the failing draft only, then passes", () => {
    const bad = [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Chỉ $29.`), good[1], good[2]];
    const rewritten = { drafts: [good[0], draft("aida_pain", "Câu này không được thay vì bài này đã đạt.")] };
    const result = checkDrafts({ ...base, drafts: { drafts: bad }, rewritten });
    expect(result.ok).toBe(true);
    expect(result.drafts).toEqual(good);
  });

  it("a rewrite that still fails, or misses the failing type, keeps failing", () => {
    const bad = [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Chỉ $29.`), good[1], good[2]];
    const stillBad = checkDrafts({ ...base, drafts: { drafts: bad }, rewritten: { drafts: [draft("aida_curiosity", "Mới.", `${BODY} Giá 29 đô.`)] } });
    expect(stillBad.ok).toBe(false);
    expect(stillBad.checks[0]?.errors.map((error) => error.code)).toContain("MONEY_IN_POST");
    const missing = checkDrafts({ ...base, drafts: { drafts: bad }, rewritten: { drafts: [] } });
    expect(missing.ok).toBe(false);
    expect(missing.rewrite.types).toEqual(["aida_curiosity"]);
  });

  it("a rewrite that is not a drafts object is a schema error", () => {
    const bad = [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Chỉ $29.`), good[1], good[2]];
    const result = checkDrafts({ ...base, drafts: { drafts: bad }, rewritten: "oops" });
    expect(result.ok).toBe(false);
    expect(result.schema_errors.map((error) => error.code)).toContain("REWRITE_INVALID");
  });

  it("drafts that break the schema are reported as schema errors and not checked further", () => {
    const result = checkDrafts({ ...base, drafts: { drafts: [good[0], good[0], good[2]] } });
    expect(result.ok).toBe(false);
    expect(result.schema_errors.map((error) => error.code)).toContain("DRAFT_TYPE_DUPLICATE");
    expect(result.checks).toEqual([]);
    const wrongType = checkDrafts({ ...base, allowed_types: ["aida_curiosity", "aida_pain", "restock"], drafts: { drafts: good } });
    expect(wrongType.schema_errors.map((error) => error.code)).toContain("DRAFT_TYPE_NOT_ALLOWED");
  });
  it("says whether another rewrite can help: failing valid drafts yes; a pass, or a schema error, no", () => {
    const failing = checkDrafts({ ...base, drafts: { drafts: [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Chỉ $29.`), good[1], good[2]] } });
    expect(failing.can_rewrite).toBe(true);
    expect(checkDrafts({ ...base, drafts: { drafts: good } }).can_rewrite).toBe(false);
    expect(checkDrafts({ ...base, drafts: { drafts: [good[0], good[0], good[2]] } }).can_rewrite).toBe(false);
    expect(checkDrafts({ ...base, drafts: { drafts: good }, rewritten: "oops" }).can_rewrite).toBe(false);
  });

  it("the rewrite request quotes each failing draft and asks to fix only the faulty lines (fix 2026-11-26)", () => {
    const tooLong = draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} Chỉ $29.`);
    const result = checkDrafts({ ...base, drafts: { drafts: [tooLong, good[1], good[2]] } });
    expect(result.rewrite.intro).toContain(tooLong.text_vi);
    expect(result.rewrite.intro).not.toContain(good[1]?.text_vi ?? "missing");
    expect(result.rewrite.intro).toMatch(/chỉ sửa đúng chỗ bị lỗi/iu);
    expect(result.rewrite.intro).toMatch(/giữ nguyên/u);
    // A pronoun in the hook is allowed again (TXT-5): the request no longer forbids one.
    expect(result.rewrite.intro).not.toMatch(/đại từ/u);
    expect(result.rewrite.intro.length).toBeLessThan(4000);
  });

  it("a second opening too close to the first is only a warning, nothing is rewritten (TXT-5)", () => {
    const close = [
      draft("aida_curiosity", "Chiếc túi khiến bộ đồ ngày thường trông có gu hẳn."),
      draft("aida_pain", "Chiếc túi khiến bộ đồ ngày thường bỗng gọn gàng và có gu hơn hẳn."),
      good[2],
    ];
    const result = checkDrafts({ ...base, drafts: { drafts: close } });
    expect(result.ok).toBe(true);
    expect(result.checks[0]).toMatchObject({ ok: true, warnings: [] });
    expect(result.checks[1]).toMatchObject({ ok: true, errors: [] });
    expect(result.checks[1]?.warnings.map((warning) => warning.code)).toEqual(["OPENING_SIMILAR_IN_ROUND"]);
    expect(result.rewrite.types).toEqual([]);
  });

  it("the first draft may use 5 lines like the others (no page structure, TXT-5)", () => {
    const five = `${BODY}
🌿 Khóa kéo trơn tru, dùng lâu vẫn đẹp.`;
    const first = checkDrafts({ ...base, drafts: { drafts: [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", five), good[1], good[2]] } });
    expect(first.ok).toBe(true);
    expect(first.checks[0]).toMatchObject({ ok: true, errors: [] });
  });

  it("a number that is not money passes whoever wrote the brief field (amend 2026-12-12)", () => {
    const extra = `${BODY} Nhẹ chỉ 350g.`;
    const withNumber = [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", extra), good[1], good[2]];
    const user = { material: { value: "da bò 350g", source: "user" } };
    const ai = { material: { value: "da bò 350g", source: "ai" } };
    expect(checkDrafts({ ...base, brief: user, drafts: { drafts: withNumber } }).ok).toBe(true);
    expect(checkDrafts({ ...base, brief: ai, drafts: { drafts: withNumber } }).ok).toBe(true);
    expect(checkDrafts({ ...base, drafts: { drafts: withNumber } }).ok).toBe(true);
  });
});

describe("userBriefTexts", () => {
  it("returns only user-written fields that may carry product facts", () => {
    const brief = {
      name: { value: "Túi 3 ngăn", source: "user" },
      colors: { value: ["đen", "nâu 2"], source: "user" },
      material: { value: "da", source: "ai" },
      age_min: { value: 18, source: "user" },
      sell_price_usd: { value: 29, source: "user" },
      promo: { value: "Giảm 30%", source: "user" },
    };
    expect(userBriefTexts(brief)).toEqual(["Túi 3 ngăn", "đen", "nâu 2"]);
    expect(userBriefTexts(null)).toEqual([]);
  });

  it("never lists the image facts: their numbers are whole figures, not loose digits (INT-5, amend 2026-12-11)", () => {
    const confirmed = {
      image_facts: { value: ["Nặng 560 g", "Pin 18650"], source: "user" },
      image_fact_sources: { value: ["描述图_05.jpeg", "描述图_07.jpeg"], source: "user" },
      analysis_images: { value: ["描述图_05.jpeg", "主图_01.jpg"], source: "user" },
    };
    expect(userBriefTexts(confirmed)).toEqual([]);
    expect(confirmedFigures(confirmed)).toEqual(["560 g", "pin 18650"]);
  });

  it("image facts the AI read but nobody confirmed (source ai, or a bare list) give no number", () => {
    expect(confirmedFigures({ image_facts: { value: ["Nặng 560 g"], source: "ai" } })).toEqual([]);
    expect(confirmedFigures({ image_facts: ["Nặng 560 g"] })).toEqual([]);
    expect(confirmedFigures(null)).toEqual([]);
  });
});

describe("confirmed image facts in the writing step (INT-5, TXT-1)", () => {
  const FACTS = ["Nặng 560 g", "Pin 18650", "FM 87–108 MHz"];
  const withFacts = (source: string) => ({
    ...BRIEF,
    image_facts: { value: FACTS, source },
    image_fact_sources: { value: ["描述图_05.jpeg", "描述图_06.jpeg", "描述图_07.jpeg"], source },
  });
  const contextBase = { sku: "GF393", types: ["aida_result", "aida_curiosity", "aida_pain"], promo: null, fanpages: ["golden_home"], history: [], days: 60, now: NOW, feedback: [] };

  it("the drafts prompt sees the confirmed facts and their numbers, never the source photo names", () => {
    const result = buildDraftsContext({ ...contextBase, brief: withFacts("user") });
    const sent = JSON.parse(result.variables.brief_json) as Record<string, unknown>;
    expect(sent.image_facts).toEqual(FACTS);
    expect(sent).not.toHaveProperty("image_fact_sources");
    expect(result.variables.brief_json).not.toMatch(/描述图/u);
    expect(result.variables.allowed_numbers).toBe("560 g; pin 18650; 87~108 mhz");
    expect(result.allowed_figures).toEqual(["560 g", "pin 18650", "87~108 mhz"]);
    expect(result.allowed_numbers).toEqual([]);
  });

  it("unconfirmed facts are neither shown to the writer nor allowed as numbers", () => {
    const result = buildDraftsContext({ ...contextBase, brief: withFacts("ai") });
    expect(JSON.parse(result.variables.brief_json)).not.toHaveProperty("image_facts");
    expect(result.variables.allowed_numbers).toBe(NO_ALLOWED_NUMBERS_VI);
    expect(result.allowed_numbers).toEqual([]);
    expect(result.allowed_figures).toEqual([]);
  });

  const types = ["aida_curiosity", "aida_pain", "aida_result"];
  const checkBase = { allowed_types: types, promo: null, fanpages: ["golden_home"], history: [], days: 60, now: NOW };
  const others = [draft("aida_pain", "Vai mỏi vì túi to?"), draft("aida_result", "Nhắn tin để nhận ưu đãi hôm nay.")];
  const withLine = (line: string) => [draft("aida_curiosity", "Túi nhỏ mà chứa được cả thế giới.", `${BODY} ${line}`), ...others];
  const codesOf = (result: ReturnType<typeof checkDrafts>) => result.checks[0]?.errors.map((error) => error.code) ?? [];

  it.each([
    ["2 ngăn", "Có 2 ngăn."],
    ["giảm 30%", "Giảm 30% hôm nay."],
    ["còn 5 chiếc", "Chỉ còn 5 chiếc."],
    ["đến hết 30/11", "Đến hết 30/11."],
    ["bluetooth 5.4", "Kết nối bluetooth 5.4."],
    ["an unconfirmed fact", "Chỉ nặng 560 g."],
    ["a converted number", "Nặng tương đương 0,56 kg."],
  ])("an AI draft with a number that is not money passes, confirmed facts or not: %s (TXT-1, amend 2026-12-12)", (_label, line) => {
    for (const source of ["user", "ai"]) {
      expect(codesOf(checkDrafts({ ...checkBase, brief: withFacts(source), drafts: { drafts: withLine(line) } }))).toEqual([]);
    }
  });

  it.each([
    ["29 đô", "Chỉ 29 đô."],
    ["20k", "Chỉ 20k."],
    ["$5", "Chỉ $5."],
  ])("an AI draft with money is still refused: %s", (_label, line) => {
    expect(codesOf(checkDrafts({ ...checkBase, brief: withFacts("user"), drafts: { drafts: withLine(line) } }))).toEqual(["MONEY_IN_POST"]);
  });
});

describe("a new post NN >= 02 (/write, TXT-3, Task 8)", () => {
  const settings = { telegram_chat_id: "77", gemini_model_text: "gemini-x", max_content_rounds: "3", opening_history_days: "60" };
  const row = { sku: "GF393", status: "launching", fanpages: '["golden_home"]', content_round: 1 };
  const running = { task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, status: "running", step: "content", round: 0 };
  const input = (over: Record<string, unknown> = {}) => ({ sku: "gf393", settings, sku_row: row, brief: BRIEF, fanpages_json_text: FANPAGES_JSON, post: 2, idea: " quà tặng ", task_rows: [running], ...over });

  it("checkContentInput runs post 02 on its running task whatever skus.status, and adds the post run to the config", () => {
    const result = checkContentInput(input({ start_round: 2 }));
    expect(result).toMatchObject({
      ok: true,
      config: {
        sku: "GF393",
        start_round: 2,
        fanpages: ["golden_home"],
        post_run: { post: 2, post_no: "02", post_dir: "03_content/post_02", post_label: " · bài 02", approval_stage: "content_post_02", task_id: "GF393-write-02", idea: "quà tặng" },
      },
    });
  });

  it("post 01 (absent or 1) is the default flow: unchanged config, still needs skus.status content", () => {
    const legacy = { sku: "gf393", settings, sku_row: { ...row, status: "content" }, brief: BRIEF, fanpages_json_text: FANPAGES_JSON };
    expect(checkContentInput({ ...legacy, post: 1, task_rows: [] })).toEqual(checkContentInput(legacy));
    const result = checkContentInput(legacy);
    expect(result.ok && "post_run" in result.config).toBe(false);
    expect(checkContentInput({ ...legacy, sku_row: row })).toMatchObject({ ok: false, error: { code: "STATUS_NOT_CONTENT" } });
  });

  it("refuses post NN whose task is not running, untagged; a bad post number is refused", () => {
    const res = checkContentInput(input({ task_rows: [{ ...running, status: "blocked" }] }));
    expect(res).toMatchObject({ ok: false, error: { code: "POST_TASK_NOT_RUNNING" } });
    expect(!res.ok && res.error.message_vi).not.toContain("[sku=");
    expect(checkContentInput(input({ task_rows: [] }))).toMatchObject({ ok: false, error: { code: "POST_TASK_NOT_RUNNING" } });
    for (const post of [0, 100, 1.5, "2"]) {
      expect(checkContentInput(input({ post }))).toMatchObject({ ok: false, error: { code: "POST_INVALID" } });
    }
  });

  it("buildDraftsContext: once there is feedback on post NN, the first idea is dropped", () => {
    const base = { sku: "GF393", brief: BRIEF, fanpages: ["homehub"], history: [], promo: "", types: ["a", "b", "c"], days: 60, now: "2026-12-16T09:00:00Z" };
    const feedback = [{ sku: "GF393", stage: "content_post_02", round: 1, text: "bối cảnh quán cà phê trường học" }];
    expect(buildDraftsContext({ ...base, post: 2, idea: "khách đi biển", feedback: [] }).variables.feedback).toMatch(/khách đi biển$/);
    expect(buildDraftsContext({ ...base, post: 2, idea: "khách đi biển", feedback }).variables.feedback).toBe("Vòng 1: bối cảnh quán cà phê trường học");
  });
  it("write_drafts.md puts the reviewer's words last, as binding for all three drafts", () => {
    const template = readFileSync(new URL("../../sop/prompts/write_drafts.md", import.meta.url), "utf8");
    expect(template.indexOf("{{feedback}}")).toBeGreaterThan(template.indexOf("{{post_types}}"));
    expect(template).toMatch(/BẮT BUỘC cho cả 3 bài[^\n]*dòng 1 hoặc dòng 2[^\n]*\{\{feedback\}\}/);
  });
  it("buildDraftsContext reads only the feedback of post NN and uses the idea only before the first feedback", () => {
    const base = {
      sku: "GF393",
      types: ["aida_curiosity", "aida_pain", "aida_result"],
      brief: BRIEF,
      promo: null,
      fanpages: ["golden_home"],
      history: [],
      days: 60,
      now: NOW,
      feedback: [
        { sku: "GF393", stage: "content", round: 1, text: "bài 01: ngắn hơn", created_at: "2026-11-25T10:00:00Z" },
        { sku: "GF393", stage: "content_post_02", round: 1, text: "vui hơn", created_at: "2026-12-02T10:00:00Z" },
        { sku: "GF393", stage: "content_post_03", round: 1, text: "bài 03", created_at: "2026-12-02T10:00:00Z" },
      ],
    };
    const post2 = buildDraftsContext({ ...base, post: 2, idea: "quà tặng mẹ" });
    expect(post2.feedback_text).toBe("Vòng 1: vui hơn");
    expect(post2.variables.feedback).toBe("Vòng 1: vui hơn");
    const first = buildDraftsContext({ ...base, post: 2, idea: "quà tặng mẹ", feedback: [] });
    expect(first.variables.feedback).toMatch(/quà tặng mẹ$/u);
    expect(first.variables.feedback).not.toContain(NO_FEEDBACK_VI);
    expect(buildDraftsContext({ ...base, post: 2 }).variables.feedback).toBe("Vòng 1: vui hơn");
    expect(buildDraftsContext(base).feedback_text).toBe("Vòng 1: bài 01: ngắn hơn");
    expect(buildDraftsContext({ ...base, post: 1, idea: "" })).toEqual(buildDraftsContext(base));
  });
});
