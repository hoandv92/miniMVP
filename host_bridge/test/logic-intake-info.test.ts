import { describe, expect, it } from "vitest";
import { intakeInfoAnswer, intakeInfoFile, intakeInfoNext } from "../src/logic/intake-info.js";
import { parseProductInfo } from "../src/logic/product-info.js";

/** INT-3 (amend 2026-12-04): /intake asks the product facts while the SKU is still in inbox, then writes product_info.txt. */
const FANPAGES = ["golden_home", "homehub", "steelman", "koko"];
const SETTINGS = { age_min_default: "18", age_max_default: "45" };
const base = { sku: "h0414", fanpage_keys: FANPAGES, settings: SETTINGS, answers: {} };
const TEMPLATE = [
  "# product_info.txt — mẫu",
  "fanpages: homehub",
  "sell_price_usd: 17",
  "# Khuyến mãi",
  "promo: ",
  "restock: no",
  "# age_min: 18",
  "# budget_vnd: 222222",
  "name: Đồng hồ xoay",
].join("\n");

describe("intakeInfoNext (INT-3)", () => {
  it("with no file asks the fanpage first: one button per fanpage plus Nhiều trang", () => {
    const out = intakeInfoNext({ ...base, info_text: null });
    expect(out).toMatchObject({ ok: true, sku: "H0414", done: false, question: { field: "fanpages", text_reply: false } });
    if (!out.ok || out.done) throw new Error("expected a question");
    expect(out.question.buttons.map((button) => button.choice)).toEqual(["f:golden_home", "f:homehub", "f:steelman", "f:koko", "f:*", "cancel"]);
    expect(out.question.buttons.at(-2)?.label).toBe("Nhiều trang");
    expect(out.question.text_vi).toMatch(/H0414/);
  });

  it("asks the price next, as a typed number", () => {
    const out = intakeInfoNext({ ...base, info_text: null, answers: { fanpages: ["koko"] } });
    expect(out).toMatchObject({ ok: true, done: false, question: { field: "sell_price_usd", text_reply: true } });
  });

  it("takes the file's values as defaults and always ends on the summary with Xác nhận, Sửa each item and Huỷ", () => {
    const out = intakeInfoNext({ ...base, info_text: TEMPLATE });
    expect(out).toMatchObject({ ok: true, done: true, values: { fanpages: ["homehub"], sell_price_usd: 17, promo: "", ad_age_min: 18, ad_age_max: 45, ad_gender: "all" } });
    if (!out.ok || !out.done) throw new Error("expected the summary");
    expect(out.buttons.map((button) => button.choice)).toEqual(["confirm", "edit:fanpages", "edit:sell_price_usd", "edit:promo", "edit:ad_age", "edit:ad_gender", "cancel"]);
    for (const part of ["homehub", "17 USD", "Không có", "18–45", "Tất cả"]) expect(out.summary_vi).toContain(part);
  });

  it("answers win over the file; a broken file line is just asked again", () => {
    const out = intakeInfoNext({ ...base, info_text: "fanpages: nope\nsell_price_usd: abc\nad_age_min: 25\nad_gender: nữ", answers: { fanpages: ["steelman"] } });
    expect(out).toMatchObject({ ok: true, done: false, question: { field: "sell_price_usd" } });
    const done = intakeInfoNext({ ...base, info_text: "ad_age_min: 25\nad_gender: nữ", answers: { fanpages: ["steelman"], sell_price_usd: 9.5 } });
    expect(done).toMatchObject({ ok: true, done: true, values: { fanpages: ["steelman"], sell_price_usd: 9.5, ad_age_min: 25, ad_age_max: 45, ad_gender: "female" } });
  });

  it("an edit asks exactly that item again, with the current value said", () => {
    const answers = { fanpages: ["koko"], sell_price_usd: 11 };
    const age = intakeInfoNext({ ...base, info_text: null, answers, edit: "ad_age" });
    expect(age).toMatchObject({ ok: true, done: false, question: { field: "ad_age" } });
    if (!age.ok || age.done) throw new Error("expected a question");
    expect(age.question.buttons.map((button) => button.choice)).toEqual(["age:default", "age:edit", "cancel"]);
    expect(age.question.text_vi).toContain("18–45");
    const gender = intakeInfoNext({ ...base, info_text: null, answers, edit: "ad_gender" });
    if (!gender.ok || gender.done) throw new Error("expected a question");
    expect(gender.question.buttons.map((button) => button.choice)).toEqual(["g:all", "g:male", "g:female", "cancel"]);
    const promo = intakeInfoNext({ ...base, info_text: null, answers, edit: "promo" });
    if (!promo.ok || promo.done) throw new Error("expected a question");
    expect(promo.question).toMatchObject({ field: "promo", text_reply: true });
    expect(promo.question.buttons.map((button) => button.choice)).toEqual(["promo:none", "cancel"]);
  });

  it("refuses a bad SKU and bad settings ages", () => {
    expect(intakeInfoNext({ ...base, sku: "x", info_text: null })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(intakeInfoNext({ ...base, settings: { age_min_default: "10", age_max_default: "45" }, info_text: null })).toMatchObject({ ok: false, error: { code: "INTAKE_SETTINGS_AGE_INVALID" } });
  });
});

describe("intakeInfoAnswer (INT-3)", () => {
  const answer = (field: string, reply: { choice?: string; text?: string }, answers = {}) => intakeInfoAnswer({ sku: "H0414", field, ...reply, fanpage_keys: FANPAGES, answers });

  it("fanpage: a button picks one page; Nhiều trang waits for typed keys, checked against fanpages.json", () => {
    expect(answer("fanpages", { choice: "f:koko" })).toEqual({ ok: true, answers: { fanpages: ["koko"] }, awaiting_text: false });
    expect(answer("fanpages", { choice: "f:*" })).toEqual({ ok: true, answers: {}, awaiting_text: true });
    expect(answer("fanpages", { text: "homehub, Koko" })).toEqual({ ok: true, answers: { fanpages: ["homehub", "koko"] }, awaiting_text: false });
    expect(answer("fanpages", { text: "homehub, nope" })).toMatchObject({ ok: false, error: { code: "FANPAGE_UNKNOWN" } });
    expect(answer("fanpages", { choice: "f:nope" })).toMatchObject({ ok: false, error: { code: "INTAKE_CHOICE_INVALID" } });
  });

  it("price: a positive number typed by Bắp Đại Ca (the AI never proposes one)", () => {
    expect(answer("sell_price_usd", { text: " 17 " })).toMatchObject({ ok: true, answers: { sell_price_usd: 17 } });
    expect(answer("sell_price_usd", { text: "19,5" })).toMatchObject({ ok: true, answers: { sell_price_usd: 19.5 } });
    for (const text of ["0", "-3", "abc", "17$", ""]) expect(answer("sell_price_usd", { text })).toMatchObject({ ok: false, error: { code: "PRICE_INVALID" } });
  });

  it("promo: Không có, or a text without money", () => {
    expect(answer("promo", { choice: "promo:none" })).toMatchObject({ ok: true, answers: { promo: "" } });
    expect(answer("promo", { text: "Giảm 30% cho 50 khách đầu" })).toMatchObject({ ok: true, answers: { promo: "Giảm 30% cho 50 khách đầu" } });
    expect(answer("promo", { text: "Giảm 20k" })).toMatchObject({ ok: false, error: { code: "PROMO_HAS_MONEY" } });
  });

  it("ad age: the default button, or Sửa then a typed range 18-65 low <= high", () => {
    expect(answer("ad_age", { choice: "age:default" })).toEqual({ ok: true, answers: { ad_age_min: null, ad_age_max: null }, awaiting_text: false });
    expect(answer("ad_age", { choice: "age:edit" })).toEqual({ ok: true, answers: {}, awaiting_text: true });
    expect(answer("ad_age", { text: "25-40" })).toMatchObject({ ok: true, answers: { ad_age_min: 25, ad_age_max: 40 } });
    expect(answer("ad_age", { text: "25 – 40" })).toMatchObject({ ok: true, answers: { ad_age_min: 25, ad_age_max: 40 } });
    for (const text of ["17-30", "30-66", "40-30", "25", "abc"]) expect(answer("ad_age", { text })).toMatchObject({ ok: false, error: { code: "AD_AGE_INVALID" } });
  });

  it("ad gender: three buttons; keeps the other answers; refuses an unknown field", () => {
    expect(answer("ad_gender", { choice: "g:female" }, { sell_price_usd: 9 })).toEqual({ ok: true, answers: { sell_price_usd: 9, ad_gender: "female" }, awaiting_text: false });
    expect(answer("ad_gender", { choice: "g:robot" })).toMatchObject({ ok: false, error: { code: "INTAKE_CHOICE_INVALID" } });
    expect(answer("budget_vnd", { text: "1" })).toMatchObject({ ok: false, error: { code: "INTAKE_FIELD_INVALID" } });
  });
});

describe("intakeInfoFile (INT-3)", () => {
  const values = { fanpages: ["homehub", "koko"], sell_price_usd: 19.5, promo: "Giảm 30%", ad_age_min: 25, ad_age_max: 40, ad_gender: "female" as const };

  it("replaces only the asked lines, keeps every other line and comment, and appends the missing keys", () => {
    const out = intakeInfoFile({ sku: "H0414", info_text: TEMPLATE, answers: values, fanpage_keys: FANPAGES, settings: SETTINGS });
    if (!out.ok) throw new Error(out.error.code);
    const lines = out.text.split("\n");
    expect(lines).toContain("fanpages: homehub, koko");
    expect(lines).toContain("sell_price_usd: 19.5");
    expect(lines).toContain("promo: Giảm 30%");
    expect(lines).toContain("ad_age_min: 25");
    expect(lines).toContain("ad_age_max: 40");
    expect(lines).toContain("ad_gender: nữ");
    for (const kept of ["# product_info.txt — mẫu", "# Khuyến mãi", "restock: no", "# age_min: 18", "# budget_vnd: 222222", "name: Đồng hồ xoay"]) expect(lines).toContain(kept);
    expect(lines.filter((line) => line.startsWith("fanpages:"))).toHaveLength(1);
    expect(parseProductInfo(out.text, { fanpageKeys: FANPAGES })).toMatchObject({ errors: [], fields: { ad_age_min: 25, ad_gender: "female", restock: false } });
  });

  it("writes a whole file when there was none; default age and gender are written out", () => {
    const out = intakeInfoFile({ sku: "H0414", info_text: null, answers: { fanpages: ["koko"], sell_price_usd: 11 }, fanpage_keys: FANPAGES, settings: SETTINGS });
    if (!out.ok) throw new Error(out.error.code);
    expect(parseProductInfo(out.text, { fanpageKeys: FANPAGES })).toEqual({ errors: [], fields: { fanpages: ["koko"], sell_price_usd: 11, promo: "", ad_age_min: 18, ad_age_max: 45, ad_gender: "all" } });
  });

  it("refuses while a required item is still missing", () => {
    expect(intakeInfoFile({ sku: "H0414", info_text: null, answers: { fanpages: ["koko"] }, fanpage_keys: FANPAGES, settings: SETTINGS })).toMatchObject({ ok: false, error: { code: "INTAKE_INFO_INCOMPLETE" } });
  });
});
