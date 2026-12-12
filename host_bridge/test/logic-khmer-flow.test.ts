import { describe, expect, it } from "vitest";
import { checkKhmer } from "../src/logic/khmer-check.js";
import {
  CHECKS_FILE_PATH,
  KHMER_DONE_STATUS,
  KHMER_SOURCE_FILES,
  TRANSLATING_STATUS,
  buildKhmerResults,
  checkKhmerInput,
  khmerFanpageInputs,
  type KhmerFanpageResult,
} from "../src/logic/khmer-flow.js";
import { appendSku, fillTemplates } from "../src/logic/templates.js";

const NOW = "2026-11-25T12:00:00.000Z";
const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const SETTINGS = { telegram_chat_id: "77", gemini_model_text: "gemini-text", sku_pattern: PATTERN };
/** golden_home keeps old policy fields (an owner's local fanpages.json may still have them): they are ignored (amend 2026-11-25). */
const FANPAGES_JSON = JSON.stringify({
  _note: "x",
  golden_home: { display_name: "Golden Home", policy_vi: "Đổi trả trong 7 ngày", policy_km: "ប្តូរ ៧ ថ្ងៃ" },
  homehub: { display_name: "HomeHub" },
  koko: { display_name: "Koko" },
});
const PROMO_VI = "Giảm 30% cho 50 khách đầu tiên";
const BRIEF = {
  name: { value: "Túi", source: "ai" },
  sell_price_usd: { value: 29, source: "user" },
  promo: { value: PROMO_VI, source: "user" },
  fanpages: { value: ["golden_home"], source: "user" },
};
const row = (overrides: Record<string, unknown> = {}) => ({ sku: "GF393", status: "translating", fanpages: '["golden_home"]', ...overrides });
const input = (overrides: Record<string, unknown> = {}) => ({ sku: "gf393", settings: SETTINGS, sku_row: row(), brief: BRIEF, fanpages_json_text: FANPAGES_JSON, ...overrides });

describe("checkKhmerInput", () => {
  it("answers the translation config of a SKU in translating", () => {
    const res = checkKhmerInput(input());
    expect(res).toEqual({
      ok: true,
      config: {
        sku: "GF393",
        sku_pattern: PATTERN,
        chat_id: "77",
        text_model: "gemini-text",
        fanpages: [{ fanpage: "golden_home" }],
        price: 29,
        price_text: "$29",
        promo_vi: PROMO_VI,
        user_numbers: [],
        user_figures: [],
        has_promo: true,
        source_files: KHMER_SOURCE_FILES,
      },
    });
    expect(KHMER_SOURCE_FILES).toEqual({ post_vi: "03_content/post_vi.txt", intro_vi: "03_content/quick_reply_1_vi.txt", offer_vi: "03_content/quick_reply_2_vi.txt" });
    expect(TRANSLATING_STATUS).toBe("translating");
    expect(KHMER_DONE_STATUS).toBe("waiting_video");
  });

  it("keeps every fanpage once, in order, without any policy field; no promo gives an empty promo_vi", () => {
    const res = checkKhmerInput(input({ sku_row: row({ fanpages: '["homehub","golden_home","homehub"]' }), brief: { ...BRIEF, promo: { value: "  ", source: "user" } } }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.config.fanpages).toEqual([{ fanpage: "homehub" }, { fanpage: "golden_home" }]);
    expect(res.config.promo_vi).toBe("");
    expect(res.config.has_promo).toBe(false);
  });

  it("refuses a SKU in another status WITHOUT the [sku=...] tag, so a healthy row is never blocked", () => {
    for (const status of ["content_review", "waiting_video", "blocked", ""]) {
      const res = checkKhmerInput(input({ sku_row: row({ status }) }));
      expect(res.ok).toBe(false);
      if (res.ok) return;
      expect(res.error.code).toBe("STATUS_NOT_TRANSLATING");
      expect(res.error.message_vi).not.toContain("[sku=");
      expect(res.error.message_vi).toContain("translating");
    }
    const bad = checkKhmerInput(input({ sku: "x!" }));
    expect(bad).toMatchObject({ ok: false, error: { code: "SKU_PATTERN" } });
    if (!bad.ok) expect(bad.error.message_vi).not.toContain("[sku=");
  });

  it("tags every other refusal with [sku=...]", () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ sku_row: null }, "SKU_NOT_FOUND"],
      [{ settings: { ...SETTINGS, telegram_chat_id: "" } }, "CHAT_MISSING"],
      [{ settings: { ...SETTINGS, gemini_model_text: " " } }, "TEXT_MODEL_MISSING"],
      [{ fanpages_json_text: "{oops" }, "FANPAGES_INVALID"],
      [{ sku_row: row({ fanpages: "" }) }, "FANPAGES_MISSING"],
      [{ sku_row: row({ fanpages: '["nope"]' }) }, "FANPAGE_UNKNOWN"],
      [{ sku_row: row({ fanpages: '["_note"]' }) }, "FANPAGE_UNKNOWN"],
      [{ brief: null }, "BRIEF_MISSING"],
      [{ brief: { ...BRIEF, sell_price_usd: { value: "abc", source: "user" } } }, "PRICE_INVALID"],
      [{ brief: { ...BRIEF, sell_price_usd: undefined } }, "PRICE_INVALID"],
    ];
    for (const [overrides, code] of cases) {
      const res = checkKhmerInput(input(overrides));
      expect(res, code).toMatchObject({ ok: false, error: { code } });
      if (!res.ok) expect(res.error.message_vi.startsWith("[sku=GF393] "), code).toBe(true);
    }
  });

  it("refuses a fanpage key that cannot be a folder name", () => {
    const json = JSON.stringify({ "Golden Home": { display_name: "Golden Home" } });
    const res = checkKhmerInput(input({ fanpages_json_text: json, sku_row: row({ fanpages: '["Golden Home"]' }) }));
    expect(res).toMatchObject({ ok: false, error: { code: "FANPAGE_KEY_INVALID" } });
  });
});

const TRANSLATION = {
  post_km: "កាបូបតូច ស្អាត",
  intro_km: "សួស្តី #{FULL_NAME}",
  offer_km: "{PROMO} តម្លៃ {PRICE} ទាក់ទងមក",
  promo_km: "បញ្ចុះ 30% សម្រាប់អតិថិជន 50 នាក់ដំបូង",
};
const baseInputs = (overrides: Record<string, unknown> = {}) => ({
  sku: "GF393",
  sku_pattern: PATTERN,
  translation: TRANSLATION,
  fanpages: [{ fanpage: "golden_home" }, { fanpage: "homehub" }],
  price: 29,
  promo_vi: PROMO_VI,
  has_promo: true,
  ...overrides,
});

describe("khmerFanpageInputs", () => {
  it("builds one fill, append and check body per fanpage: only PRICE and PROMO, no policy (amend 2026-11-25)", () => {
    const { items } = khmerFanpageInputs(baseInputs());
    const item = (fanpage: string) => ({
      fanpage,
      fill_body: { texts: { post_km: TRANSLATION.post_km, intro_km: TRANSLATION.intro_km, offer_km: TRANSLATION.offer_km }, values: { PRICE: 29, PROMO: TRANSLATION.promo_km } },
      append_base: { sku: "GF393", sku_pattern: PATTERN },
      check_base: { sku: "GF393", price: 29, allowed_numbers: [PROMO_VI], allowed_figures: [], post_vi: "" },
      promo_km: TRANSLATION.promo_km,
    });
    expect(items).toEqual([item("golden_home"), item("homehub")]);
  });

  it("no promo sends neither PROMO nor allowed numbers", () => {
    const { items } = khmerFanpageInputs(
      baseInputs({ translation: { ...TRANSLATION, offer_km: "តម្លៃ {PRICE}", promo_km: "" }, has_promo: false, promo_vi: "" }),
    );
    expect(items[0]?.fill_body.values).toEqual({ PRICE: 29 });
    expect(items[0]?.check_base).toEqual({ sku: "GF393", price: 29, allowed_numbers: [], allowed_figures: [], post_vi: "" });
    expect(items[0]?.promo_km).toBe("");
  });

  it("never fills a {POLICY} left in the offer: every fanpage fails the fill and the check", () => {
    const items = khmerFanpageInputs(baseInputs({ translation: { ...TRANSLATION, offer_km: `{POLICY} ${TRANSLATION.offer_km}` } })).items;
    expect(items.map((item) => item.fill_body.values)).toEqual([
      { PRICE: 29, PROMO: TRANSLATION.promo_km },
      { PRICE: 29, PROMO: TRANSLATION.promo_km },
    ]);
    const results = items.map(runFanpage);
    expect(results.map((result) => result.fill.ok)).toEqual([false, false]);
    expect(results.map((result) => (result.check.errors ?? []).map((error) => error.code))).toEqual([["KHMER_PLACEHOLDER_LEFT"], ["KHMER_PLACEHOLDER_LEFT"]]);
  });

  it("passes the Vietnamese post (to keep its lines) and the texts a person wrote (their numbers stay allowed)", () => {
    const { items } = khmerFanpageInputs(baseInputs({ post_vi: "🎒 Một\n✨ Hai\n💬 Ba", user_numbers: ["da bò 350g"] }));
    expect(items[0]?.check_base).toEqual({ sku: "GF393", price: 29, allowed_numbers: [PROMO_VI, "da bò 350g"], allowed_figures: [], post_vi: "🎒 Một\n✨ Hai\n💬 Ba" });
  });

  it("allowed numbers stay the promo and the person's texts only, even when the Vietnamese post has numbers (amend 2026-12-12)", () => {
    const post_vi = "🎒 Túi 2 ngăn chính\n✨ 4 đinh tán\n💬 Nhắn tin";
    const { items } = khmerFanpageInputs(baseInputs({ post_vi, user_numbers: ["da bò 350g"] }));
    expect(items[0]?.check_base.allowed_numbers).toEqual([PROMO_VI, "da bò 350g"]);
    expect(items[0]?.check_base.post_vi).toBe(post_vi);
  });

  it("a Khmer translation with numbers that are not money passes the whole chain; money that is not the price still fails (KM-1, amend 2026-12-12)", () => {
    const post_vi = "🎒 Túi 2 ngăn, giảm 30%\n✨ Còn 5 chiếc đến hết 30/11\n💬 Bluetooth 5.4";
    const numbers = { ...TRANSLATION, post_km: "🎒 កាបូប 2 ថត បញ្ចុះ 30%\n✨ នៅសល់ 5 គ្រឿង ដល់ 30/11\n💬 ភ្ជាប់ Bluetooth 5.4" };
    const passing = khmerFanpageInputs(baseInputs({ post_vi, fanpages: [{ fanpage: "golden_home" }], translation: numbers })).items.map(runFanpage);
    expect(passing[0]?.check).toEqual({ ok: true, errors: [] });
    for (const money of ["29 ដុល្លារ", "20k", "$5"]) {
      const priced = { ...numbers, post_km: `${numbers.post_km} ${money}` };
      const failing = khmerFanpageInputs(baseInputs({ post_vi, fanpages: [{ fanpage: "golden_home" }], translation: priced })).items.map(runFanpage);
      expect(failing[0]?.check.errors?.map((error) => error.code)).toEqual(["KHMER_MONEY_NOT_PRICE"]);
    }
  });

  it("turns the CJK full stop of a translation into the Khmer full stop in every text, as plain punctuation", () => {
    const translation = { post_km: "កាបូបស្អាត。\nម៉ូដទាន់សម័យ。", intro_km: "សួស្តី #{FULL_NAME}。", offer_km: "តម្លៃ {PRICE}。", promo_km: "" };
    const { items } = khmerFanpageInputs(baseInputs({ translation, has_promo: false, promo_vi: "" }));
    expect(items[0]?.fill_body.texts).toEqual({ post_km: "កាបូបស្អាត។\nម៉ូដទាន់សម័យ។", intro_km: "សួស្តី #{FULL_NAME}។", offer_km: "តម្លៃ {PRICE}។" });
    expect(JSON.stringify(items)).not.toContain("。");
  });

  it("the allowed numbers come from the Vietnamese promo of product_info, never from the AI's promo_km", () => {
    const { items } = khmerFanpageInputs(baseInputs({ translation: { ...TRANSLATION, promo_km: "បញ្ចុះ 70%" } }));
    expect(items[0]?.check_base.allowed_numbers).toEqual([PROMO_VI]);
  });
});

/** Runs the same chain as the workflow for one fanpage, with the real pure functions. */
function runFanpage(item: ReturnType<typeof khmerFanpageInputs>["items"][number]): KhmerFanpageResult {
  const fill = fillTemplates(item.fill_body);
  const append = appendSku(fill.filled.post_km ?? "", item.append_base.sku, { skuPattern: item.append_base.sku_pattern });
  const check = checkKhmer({
    ...item.check_base,
    texts: { post_km: append.text, intro_km: fill.filled.intro_km ?? "", offer_km: fill.filled.offer_km ?? "", promo_km: item.promo_km },
  });
  return { fanpage: item.fanpage, fill, append, check };
}

describe("numbers of the confirmed image facts in the Khmer texts (KM-1, INT-5, amend 2026-12-11)", () => {
  const facts = (source: string) => ({
    ...BRIEF,
    image_facts: { value: ["Nặng 560 g", "Pin 18650"], source },
    image_fact_sources: { value: ["描述图_05.jpeg", "描述图_06.jpeg"], source },
  });
  const translation = {
    post_km: "កាបូបតូច ទម្ងន់ 560 g",
    intro_km: "សួស្តី #{FULL_NAME} ថ្ម 18650",
    offer_km: "{PROMO} តម្លៃ {PRICE} ទាក់ទងមក",
    promo_km: TRANSLATION.promo_km,
  };
  const run = (brief: Record<string, unknown>, overrides: Partial<typeof translation> = {}) => {
    const config = checkKhmerInput(input({ brief }));
    if (!config.ok) throw new Error(config.error.code);
    const items = khmerFanpageInputs(baseInputs({ fanpages: [{ fanpage: "golden_home" }], user_numbers: config.config.user_numbers, user_figures: config.config.user_figures, translation: { ...translation, ...overrides } })).items;
    return items.map(runFanpage)[0]?.check;
  };
  it("the config carries the confirmed facts as whole figures, never as user numbers or their source photo names", () => {
    const res = checkKhmerInput(input({ brief: facts("user") }));
    expect(res.ok && res.config.user_figures).toEqual(["560 g", "18650"]);
    expect(res.ok && res.config.user_numbers).toEqual([]);
    const ai = checkKhmerInput(input({ brief: facts("ai") }));
    expect(ai.ok && ai.config.user_figures).toEqual([]);
  });

  it("the check body of every fanpage carries the figures (INT-5)", () => {
    const config = checkKhmerInput(input({ brief: facts("user") }));
    if (!config.ok) throw new Error(config.error.code);
    const { items } = khmerFanpageInputs(baseInputs({ user_figures: config.config.user_figures }));
    expect(items[0]?.check_base.allowed_figures).toEqual(["560 g", "18650"]);
  });

  it("560 in the post and 18650 in the intro pass, confirmed facts or not, and so do other numbers that are not money (amend 2026-12-12)", () => {
    expect(run(facts("user"))).toEqual({ ok: true, errors: [] });
    expect(run(facts("ai"))).toEqual({ ok: true, errors: [] });
    expect(run(facts("user"), { post_km: "កាបូបតូច ទម្ងន់ 560 ដឹក 3 ថ្ងៃ", intro_km: "សួស្តី #{FULL_NAME} ថ្ម 18" })).toEqual({ ok: true, errors: [] });
  });

  it("money that is not the price still fails next to a confirmed figure", () => {
    expect(run(facts("user"), { post_km: "កាបូបតូច ទម្ងន់ 560 g $5" })?.errors?.map((error) => error.code)).toEqual(["KHMER_MONEY_NOT_PRICE"]);
  });
});

describe("buildKhmerResults", () => {
  it("one fanpage: files at 03_content exactly as the spec tree, checks.json last", () => {
    const items = khmerFanpageInputs(baseInputs({ fanpages: [{ fanpage: "golden_home" }] })).items;
    const res = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: items.map(runFanpage) });
    expect(res.ok).toBe(true);
    expect(res.layout).toBe("single");
    expect(res.files.map((f) => f.path)).toEqual(["03_content/post_km.txt", "03_content/quick_reply_1_km.txt", "03_content/quick_reply_2_km.txt", CHECKS_FILE_PATH]);
    expect(CHECKS_FILE_PATH).toBe("03_content/checks.json");
    const post = res.files[0]?.content ?? "";
    expect(post.endsWith("\n\n(GF393)")).toBe(true);
    expect(res.files[1]?.content).toBe("សួស្តី #{FULL_NAME}");
    expect(res.files[2]?.content).toBe(`${TRANSLATION.promo_km} តម្លៃ $29 ទាក់ទងមក`);
    expect(JSON.parse(res.files[3]?.content ?? "{}")).toEqual(res.checks);
    expect(res.files[3]?.content.endsWith("}\n")).toBe(true);
    expect(res.checks).toEqual({
      sku: "GF393",
      price: "$29",
      checked_at: NOW,
      ok: true,
      post_source: "ai",
      layout: "single",
      fanpages: [{ fanpage: "golden_home", ok: true, errors: [], files: ["03_content/post_km.txt", "03_content/quick_reply_1_km.txt", "03_content/quick_reply_2_km.txt"] }],
    });
    expect(res.message_vi).toBe("");
  });

  it("records who wrote the post: the operator's post and its warnings go to checks.json, an AI post has no warnings (TXT-4)", () => {
    const items = khmerFanpageInputs(baseInputs({ fanpages: [{ fanpage: "golden_home" }] })).items;
    const base = { sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: items.map(runFanpage) };
    const user = buildKhmerResults({ ...base, post_source: "user", user_warnings: ["Bài có 301 ký tự, vượt tối đa 280 ký tự."] });
    expect(user.ok).toBe(true);
    expect(user.checks).toMatchObject({ post_source: "user", user_warnings: ["Bài có 301 ký tự, vượt tối đa 280 ký tự."] });
    expect(JSON.parse(user.files.at(-1)?.content ?? "{}")).toMatchObject({ post_source: "user", user_warnings: ["Bài có 301 ký tự, vượt tối đa 280 ký tự."] });
    const noWarnings = buildKhmerResults({ ...base, post_source: "user", user_warnings: [] });
    expect(noWarnings.checks.post_source).toBe("user");
    expect("user_warnings" in noWarnings.checks).toBe(false);
    const ai = buildKhmerResults(base);
    expect(ai.checks.post_source).toBe("ai");
    expect("user_warnings" in ai.checks).toBe(false);
    // The failing path keeps the source too.
    const failed = buildKhmerResults({ ...base, expected_fanpages: ["golden_home", "homehub"], post_source: "user" });
    expect(failed.ok).toBe(false);
    expect(failed.checks.post_source).toBe("user");
  });

  it("several fanpages: one folder per fanpage plus one checks.json at 03_content", () => {
    const items = khmerFanpageInputs(baseInputs()).items;
    const res = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home", "homehub"], results: items.map(runFanpage) });
    expect(res.ok).toBe(true);
    expect(res.layout).toBe("per_fanpage");
    expect(res.files.map((f) => f.path)).toEqual([
      "03_content/golden_home/post_km.txt",
      "03_content/golden_home/quick_reply_1_km.txt",
      "03_content/golden_home/quick_reply_2_km.txt",
      "03_content/homehub/post_km.txt",
      "03_content/homehub/quick_reply_1_km.txt",
      "03_content/homehub/quick_reply_2_km.txt",
      "03_content/checks.json",
    ]);
    expect(res.files[2]?.content).toBe(`${TRANSLATION.promo_km} តម្លៃ $29 ទាក់ទងមក`);
    expect(res.files[5]?.content).toBe(`${TRANSLATION.promo_km} តម្លៃ $29 ទាក់ទងមក`);
    expect(res.checks.fanpages.map((f) => f.ok)).toEqual([true, true]);
  });

  it("deliberately wrong money in the translation blocks the SKU: no file, a Vietnamese message naming the fanpage and the check", () => {
    const items = khmerFanpageInputs(baseInputs({ translation: { ...TRANSLATION, post_km: "កាបូបតូច ថ្មី 27 USD" } })).items;
    const res = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home", "homehub"], results: items.map(runFanpage) });
    expect(res.ok).toBe(false);
    expect(res.files).toEqual([]);
    expect(res.checks.ok).toBe(false);
    expect(res.checks.fanpages[0]?.errors).toContainEqual(expect.objectContaining({ step: "check_khmer", code: "KHMER_MONEY_NOT_PRICE", text: "post_km" }));
    expect(res.message_vi.startsWith("[sku=GF393] ")).toBe(true);
    expect(res.message_vi).toContain("golden_home");
    expect(res.message_vi).toContain("homehub");
    expect(res.message_vi).toContain("KHMER_MONEY_NOT_PRICE");
    expect(res.message_vi).toContain("USD");
    expect(res.action_vi).toContain("/retry GF393");
  });

  it("one fanpage failing blocks every fanpage: a placeholder left unfilled on that page only", () => {
    const [homehub, golden] = khmerFanpageInputs(baseInputs({ fanpages: [{ fanpage: "homehub" }, { fanpage: "golden_home" }] })).items as [
      ReturnType<typeof khmerFanpageInputs>["items"][number],
      ReturnType<typeof khmerFanpageInputs>["items"][number],
    ];
    const broken = { ...homehub, fill_body: { ...homehub.fill_body, texts: { ...homehub.fill_body.texts, offer_km: `{POLICY} ${TRANSLATION.offer_km}` } } };
    const res = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["homehub", "golden_home"], results: [broken, golden].map(runFanpage) });
    expect(res.ok).toBe(false);
    expect(res.files).toEqual([]);
    expect(res.checks.fanpages.map((f) => [f.fanpage, f.ok])).toEqual([
      ["homehub", false],
      ["golden_home", true],
    ]);
    expect(res.checks.fanpages[0]?.errors.map((e) => `${e.step}:${e.code}`)).toEqual(expect.arrayContaining(["fill_templates:PLACEHOLDER_UNFILLED", "check_khmer:KHMER_PLACEHOLDER_LEFT"]));
    expect(res.message_vi).toContain("homehub");
    expect(res.message_vi).not.toContain("golden_home:");
  });

  it("a fanpage of the SKU without a result, or an empty result list, is never ok", () => {
    const items = khmerFanpageInputs(baseInputs()).items;
    const missing = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home", "homehub"], results: [runFanpage(items[0] as (typeof items)[number])] });
    expect(missing.ok).toBe(false);
    expect(missing.files).toEqual([]);
    expect(missing.checks.fanpages.find((f) => f.fanpage === "homehub")?.errors[0]?.code).toBe("KHMER_FANPAGE_NOT_CHECKED");
    const none = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: [], results: [] });
    expect(none.ok).toBe(false);
    expect(none.message_vi).toContain("[sku=GF393]");
  });

  it("an append or fill error counts even when check-khmer said ok", () => {
    const res = buildKhmerResults({
      sku: "GF393",
      now: NOW,
      price: 29,
      expected_fanpages: ["golden_home"],
      results: [
        {
          fanpage: "golden_home",
          fill: { ok: true, filled: { post_km: "a", intro_km: "b", offer_km: "c" }, errors: [] },
          append: { ok: false, text: "", errors: [{ code: "SKU_INVALID", message_vi: "x", action_vi: "y" }] },
          check: { ok: true, errors: [] },
        },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.checks.fanpages[0]?.errors).toEqual([{ step: "append_sku", code: "SKU_INVALID", text: "post_km", message_vi: "x", action_vi: "y" }]);
  });
});

describe("Khmer translation of a post NN >= 02 (/write, TXT-3, Task 8)", () => {
  const running = { task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, status: "running", step: "translating", round: 1 };

  it("post 02 runs on its running task whatever skus.status, and carries its post run in the config", () => {
    const res = checkKhmerInput(input({ post: 2, sku_row: row({ status: "launching" }), task_rows: [running] }));
    expect(res).toMatchObject({
      ok: true,
      config: {
        source_files: { post_vi: "03_content/post_02/post_vi.txt" },
        post_run: { post: 2, post_dir: "03_content/post_02", post_label: " · bài 02", approval_stage: "content_post_02", task_id: "GF393-write-02" },
      },
    });
  });

  it("refuses post 02 when its task is not running, untagged; post 01 ignores the tasks and keeps its config", () => {
    for (const task_rows of [[], [{ ...running, status: "waiting" }], [{ ...running, status: "done" }]]) {
      const res = checkKhmerInput(input({ post: 2, task_rows }));
      expect(res).toMatchObject({ ok: false, error: { code: "POST_TASK_NOT_RUNNING" } });
      expect(!res.ok && res.error.message_vi).not.toContain("[sku=");
    }
    expect(checkKhmerInput(input({ post: 1, task_rows: [] }))).toEqual(checkKhmerInput(input()));
    expect(checkKhmerInput(input({ sku_row: row({ status: "launching" }), task_rows: [running] }))).toMatchObject({ ok: false, error: { code: "STATUS_NOT_TRANSLATING" } });
  });

  it("a failed check of post 02 tells to retry that post", () => {
    const res = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: [], post: 2 });
    expect(res.ok).toBe(false);
    expect(res.action_vi).toContain("/retry GF393 write 02");
    const first = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: [] });
    expect(first.action_vi).not.toContain("write");
  });
});
