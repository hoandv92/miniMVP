/**
 * The /intake dialog (INT-3, amend 2026-12-04): while the SKU is still in inbox, Bắp Đại Ca picks the fanpages, types the price,
 * the promo, the ad age and the ad gender; a summary is always shown to confirm; then product_info.txt is written with only the
 * asked lines replaced. Pure: the workflow reads and writes the file, keeps `answers` and asks through request_approval.
 * The AI never proposes any of these values.
 */
import type { LogicIssue } from "./issue.js";
import { AD_AGE_CEILING, AD_AGE_FLOOR, AD_GENDER_WORDS, containsMoney } from "./product-info.js";
import { checkSku } from "./tasks.js";
import type { ChoiceButton } from "./video-watch.js";

export const IntakeField = {
  Fanpages: "fanpages",
  Price: "sell_price_usd",
  Promo: "promo",
  AdAge: "ad_age",
  AdGender: "ad_gender",
} as const;
export type IntakeField = (typeof IntakeField)[keyof typeof IntakeField];
const FIELD_ORDER: readonly IntakeField[] = [IntakeField.Fanpages, IntakeField.Price, IntakeField.Promo, IntakeField.AdAge, IntakeField.AdGender];

export const IntakeChoice = {
  FanpagePrefix: "f:",
  ManyFanpages: "f:*",
  PromoNone: "promo:none",
  AgeDefault: "age:default",
  AgeEdit: "age:edit",
  GenderPrefix: "g:",
  Confirm: "confirm",
  EditPrefix: "edit:",
  Cancel: "cancel",
} as const;

const GENDER_ALL = "all";
type AdGender = "all" | "male" | "female";
const GENDER_BUTTONS: readonly { gender: AdGender; label: string }[] = [
  { gender: "all", label: "Tất cả" },
  { gender: "male", label: "Nam" },
  { gender: "female", label: "Nữ" },
];
const GENDER_LABEL_VI: Readonly<Record<AdGender, string>> = { all: "Tất cả", male: "Nam", female: "Nữ" };
/** What product_info.txt holds for each ad gender (the words parseProductInfo reads back). */
const GENDER_FILE_WORD: Readonly<Record<AdGender, string>> = { all: "tất cả", male: "nam", female: "nữ" };
const CANCEL_BUTTON: ChoiceButton = { label: "Huỷ", choice: IntakeChoice.Cancel };
const MANY_FANPAGES_LABEL = "Nhiều trang";

const KEY_PATTERN = /^([a-z][a-z0-9_]*)\s*:(.*)$/;
const PRICE_PATTERN = /^\d+([.,]\d+)?$/;
const INTEGER_PATTERN = /^\d+$/;
const AGE_RANGE_PATTERN = /^(\d+)\s*[-–—]\s*(\d+)$/;
const FANPAGE_SEPARATOR = /[\s,;]+/;
const LINE_SEPARATOR = /\r?\n/;
const FILE_HEADER = "# --- Hộp thoại /intake (INT-3): các mục dưới đây do Bắp Đại Ca chọn trên Telegram ---";

type Failure = { ok: false; error: LogicIssue };
const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());

/** Answers so far; `ad_age_min`/`ad_age_max` null = the settings default. */
export interface IntakeAnswers {
  fanpages?: string[];
  sell_price_usd?: number;
  promo?: string;
  ad_age_min?: number | null;
  ad_age_max?: number | null;
  ad_gender?: AdGender;
}

export interface IntakeValues {
  fanpages: string[];
  sell_price_usd: number;
  promo: string;
  ad_age_min: number;
  ad_age_max: number;
  ad_gender: AdGender;
}

interface Defaults {
  ageMin: number;
  ageMax: number;
}

/** The lines of the file as `key: value`, comments and broken lines left out. */
function fileEntries(infoText: string | null | undefined): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of (infoText ?? "").split(LINE_SEPARATOR)) {
    const match = KEY_PATTERN.exec(line.trim());
    const [, key, value] = match ?? [];
    if (key !== undefined && value !== undefined && !entries.has(key)) entries.set(key, value.trim());
  }
  return entries;
}

const parsePrice = (raw: string): number | null => (PRICE_PATTERN.test(raw) && Number(raw.replace(",", ".")) > 0 ? Number(raw.replace(",", ".")) : null);
const parseAge = (raw: string): number | null => (INTEGER_PATTERN.test(raw) && Number(raw) >= AD_AGE_FLOOR && Number(raw) <= AD_AGE_CEILING ? Number(raw) : null);

function parseFanpageList(raw: string, keys: readonly string[]): string[] | null {
  const list = raw.split(FANPAGE_SEPARATOR).map((key) => key.toLowerCase()).filter((key) => key !== "");
  return list.length > 0 && list.every((key) => keys.includes(key)) ? [...new Set(list)] : null;
}

/** File values that read cleanly; a broken line is simply asked again. */
function fromFile(infoText: string | null | undefined, keys: readonly string[]): IntakeAnswers {
  const entries = fileEntries(infoText);
  const out: IntakeAnswers = {};
  const fanpagesText = entries.get("fanpages");
  const fanpages = fanpagesText !== undefined ? parseFanpageList(fanpagesText, keys) : null;
  if (fanpages) out.fanpages = fanpages;
  const priceText = entries.get("sell_price_usd");
  const price = priceText !== undefined ? parsePrice(priceText) : null;
  if (price !== null) out.sell_price_usd = price;
  const promo = entries.get("promo");
  if (promo !== undefined && !containsMoney(promo)) out.promo = promo;
  const min = parseAge(text(entries.get("ad_age_min")));
  if (min !== null) out.ad_age_min = min;
  const max = parseAge(text(entries.get("ad_age_max")));
  if (max !== null) out.ad_age_max = max;
  const gender = AD_GENDER_WORDS[text(entries.get("ad_gender")).toLowerCase()];
  if (gender) out.ad_gender = gender;
  return out;
}

function defaultsOf(settings: Readonly<Record<string, unknown>>): Defaults | Failure {
  const ageMin = parseAge(text(settings.age_min_default));
  const ageMax = parseAge(text(settings.age_max_default));
  if (ageMin === null || ageMax === null || ageMin > ageMax) {
    return fail(
      "INTAKE_SETTINGS_AGE_INVALID",
      `Tuổi quảng cáo mặc định ${text(settings.age_min_default)}–${text(settings.age_max_default)} trong settings không hợp lệ.`,
      `Sửa age_min_default / age_max_default trong bảng settings (${AD_AGE_FLOOR}–${AD_AGE_CEILING}) rồi gõ lại /intake.`,
    );
  }
  return { ageMin, ageMax };
}

/** File values under the answers (an answer always wins); null ages = the settings defaults. */
function merged(infoText: string | null | undefined, keys: readonly string[], answers: IntakeAnswers, defaults: Defaults): IntakeAnswers & { ad_age_min: number; ad_age_max: number; ad_gender: AdGender; promo: string } {
  const all = { ...fromFile(infoText, keys), ...answers };
  return {
    ...all,
    promo: all.promo ?? "",
    ad_age_min: all.ad_age_min ?? defaults.ageMin,
    ad_age_max: all.ad_age_max ?? defaults.ageMax,
    ad_gender: all.ad_gender ?? GENDER_ALL,
  };
}

export interface IntakeQuestion {
  field: IntakeField;
  text_vi: string;
  buttons: ChoiceButton[];
  /** True when a typed reply is the answer (price, promo, the list of several fanpages, an age range). */
  text_reply: boolean;
}

function question(sku: string, field: IntakeField, keys: readonly string[], current: ReturnType<typeof merged>): IntakeQuestion {
  const head = `🗂️ Nhập SKU ${sku}`;
  switch (field) {
    case IntakeField.Fanpages:
      return {
        field,
        text_vi: `${head}\nChọn fanpage đăng bài. Đăng nhiều trang thì bấm "${MANY_FANPAGES_LABEL}" rồi gõ các khóa, ví dụ: ${keys.slice(0, 2).join(", ")}.`,
        buttons: [...keys.map((key) => ({ label: key, choice: `${IntakeChoice.FanpagePrefix}${key}` })), { label: MANY_FANPAGES_LABEL, choice: IntakeChoice.ManyFanpages }, CANCEL_BUTTON],
        text_reply: false,
      };
    case IntakeField.Price:
      return { field, text_vi: `${head}\nGõ giá bán bằng USD (số dương, ví dụ 17 hoặc 19.5).`, buttons: [CANCEL_BUTTON], text_reply: true };
    case IntakeField.Promo:
      return {
        field,
        text_vi: `${head}\nKhuyến mãi: bấm "Không có", hoặc gõ nội dung chỉ gồm % và số lượng (không ghi số tiền), ví dụ "Giảm 30% cho 50 khách đầu tiên".`,
        buttons: [{ label: "Không có", choice: IntakeChoice.PromoNone }, CANCEL_BUTTON],
        text_reply: true,
      };
    case IntakeField.AdAge:
      return {
        field,
        text_vi: `${head}\nTuổi quảng cáo (người mua), hiện ${current.ad_age_min}–${current.ad_age_max}. Bấm "Sửa" rồi gõ dạng 25-40 (từ ${AD_AGE_FLOOR} đến ${AD_AGE_CEILING}).`,
        buttons: [{ label: `${current.ad_age_min}–${current.ad_age_max}`, choice: IntakeChoice.AgeDefault }, { label: "Sửa", choice: IntakeChoice.AgeEdit }, CANCEL_BUTTON],
        text_reply: false,
      };
    case IntakeField.AdGender:
      return {
        field,
        text_vi: `${head}\nGiới tính quảng cáo (người mua), hiện ${GENDER_LABEL_VI[current.ad_gender]}.`,
        buttons: [...GENDER_BUTTONS.map((entry) => ({ label: entry.label, choice: `${IntakeChoice.GenderPrefix}${entry.gender}` })), CANCEL_BUTTON],
        text_reply: false,
      };
  }
}

export interface IntakeInfoNextInput {
  sku: string;
  /** inbox\<sku>\product_info.txt, null when there is none. */
  info_text: string | null;
  fanpage_keys: readonly string[];
  settings: Readonly<Record<string, unknown>>;
  answers: IntakeAnswers;
  /** A Sửa button of the summary: ask that item again. */
  edit?: IntakeField | null;
  sku_pattern?: string | null;
}

export type IntakeInfoNextResult =
  | { ok: true; sku: string; done: false; question: IntakeQuestion }
  | { ok: true; sku: string; done: true; values: IntakeValues; summary_vi: string; buttons: ChoiceButton[] }
  | Failure;

/** The next question: an edit asked for, else the first required item still missing (fanpages, price), else the summary. */
export function intakeInfoNext(input: IntakeInfoNextInput): IntakeInfoNextResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return sku;
  const defaults = defaultsOf(input.settings);
  if ("ok" in defaults) return defaults;
  const current = merged(input.info_text, input.fanpage_keys, input.answers, defaults);
  if (input.edit && FIELD_ORDER.includes(input.edit)) {
    return { ok: true, sku, done: false, question: question(sku, input.edit, input.fanpage_keys, current) };
  }
  const { fanpages, sell_price_usd } = current;
  if (fanpages === undefined) return { ok: true, sku, done: false, question: question(sku, IntakeField.Fanpages, input.fanpage_keys, current) };
  if (sell_price_usd === undefined) return { ok: true, sku, done: false, question: question(sku, IntakeField.Price, input.fanpage_keys, current) };
  const values: IntakeValues = {
    fanpages,
    sell_price_usd,
    promo: current.promo,
    ad_age_min: current.ad_age_min,
    ad_age_max: current.ad_age_max,
    ad_gender: current.ad_gender,
  };
  const summary_vi = [
    `📋 Thông tin nhập SKU ${sku}`,
    `• Fanpage: ${values.fanpages.join(", ")}`,
    `• Giá bán: ${values.sell_price_usd} USD`,
    `• Khuyến mãi: ${values.promo === "" ? "Không có" : values.promo}`,
    `• Tuổi quảng cáo: ${values.ad_age_min}–${values.ad_age_max}`,
    `• Giới tính quảng cáo: ${GENDER_LABEL_VI[values.ad_gender]}`,
    "Bấm Xác nhận để ghi product_info.txt và nhập SKU, hoặc Sửa từng mục.",
  ].join("\n");
  const buttons: ChoiceButton[] = [
    { label: "Xác nhận", choice: IntakeChoice.Confirm },
    { label: "Sửa fanpage", choice: `${IntakeChoice.EditPrefix}${IntakeField.Fanpages}` },
    { label: "Sửa giá", choice: `${IntakeChoice.EditPrefix}${IntakeField.Price}` },
    { label: "Sửa KM", choice: `${IntakeChoice.EditPrefix}${IntakeField.Promo}` },
    { label: "Sửa tuổi", choice: `${IntakeChoice.EditPrefix}${IntakeField.AdAge}` },
    { label: "Sửa giới tính", choice: `${IntakeChoice.EditPrefix}${IntakeField.AdGender}` },
    CANCEL_BUTTON,
  ];
  return { ok: true, sku, done: true, values, summary_vi, buttons };
}

export interface IntakeInfoAnswerInput {
  sku: string;
  field: string;
  /** Button pressed, or nothing for a typed reply. */
  choice?: string | null;
  text?: string | null;
  fanpage_keys: readonly string[];
  answers: IntakeAnswers;
}

export type IntakeInfoAnswerResult = { ok: true; answers: IntakeAnswers; awaiting_text: boolean } | Failure;

const choiceInvalid = (choice: string) => fail("INTAKE_CHOICE_INVALID", `Lựa chọn "${choice}" không có trong câu hỏi này.`, "Bấm một nút của câu hỏi, hoặc gõ lại /intake.");

/** Reads one reply; a wrong one fails with the reason, and the workflow asks the same question again. */
export function intakeInfoAnswer(input: IntakeInfoAnswerInput): IntakeInfoAnswerResult {
  const choice = text(input.choice);
  const reply = text(input.text);
  const done = (answers: IntakeAnswers): IntakeInfoAnswerResult => ({ ok: true, answers: { ...input.answers, ...answers }, awaiting_text: false });
  const wait: IntakeInfoAnswerResult = { ok: true, answers: { ...input.answers }, awaiting_text: true };
  switch (input.field) {
    case IntakeField.Fanpages: {
      if (choice === IntakeChoice.ManyFanpages) return wait;
      if (choice !== "") {
        const key = choice.slice(IntakeChoice.FanpagePrefix.length);
        return choice.startsWith(IntakeChoice.FanpagePrefix) && input.fanpage_keys.includes(key) ? done({ fanpages: [key] }) : choiceInvalid(choice);
      }
      const list = parseFanpageList(reply, input.fanpage_keys);
      return list ? done({ fanpages: list }) : fail("FANPAGE_UNKNOWN", `"${reply}" có fanpage không có trong sop/fanpages.json.`, `Gõ các khóa cách nhau bằng dấu phẩy, chọn trong: ${input.fanpage_keys.join(", ")}.`);
    }
    case IntakeField.Price: {
      const price = parsePrice(reply);
      return price !== null ? done({ sell_price_usd: price }) : fail("PRICE_INVALID", `Giá "${reply}" không phải số dương.`, "Gõ giá bán bằng USD, chỉ số, ví dụ 17 hoặc 19.5.");
    }
    case IntakeField.Promo: {
      if (choice === IntakeChoice.PromoNone) return done({ promo: "" });
      if (choice !== "") return choiceInvalid(choice);
      return containsMoney(reply) ? fail("PROMO_HAS_MONEY", "Khuyến mãi đang chứa số tiền hoặc ký hiệu tiền tệ.", "Chỉ ghi % và số lượng, ví dụ: Giảm 30% cho 50 khách đầu tiên.") : done({ promo: reply });
    }
    case IntakeField.AdAge: {
      if (choice === IntakeChoice.AgeDefault) return done({ ad_age_min: input.answers.ad_age_min ?? null, ad_age_max: input.answers.ad_age_max ?? null });
      if (choice === IntakeChoice.AgeEdit) return wait;
      if (choice !== "") return choiceInvalid(choice);
      const match = AGE_RANGE_PATTERN.exec(reply);
      const [, low, high] = match ?? [];
      const min = low !== undefined ? parseAge(low) : null;
      const max = high !== undefined ? parseAge(high) : null;
      return min !== null && max !== null && min <= max
        ? done({ ad_age_min: min, ad_age_max: max })
        : fail("AD_AGE_INVALID", `"${reply}" không phải khoảng tuổi quảng cáo hợp lệ.`, `Gõ dạng 25-40, từ ${AD_AGE_FLOOR} đến ${AD_AGE_CEILING}, tuổi nhỏ trước.`);
    }
    case IntakeField.AdGender: {
      const gender = choice.startsWith(IntakeChoice.GenderPrefix) ? GENDER_BUTTONS.find((entry) => `${IntakeChoice.GenderPrefix}${entry.gender}` === choice) : undefined;
      return gender ? done({ ad_gender: gender.gender }) : choiceInvalid(choice);
    }
    default:
      return fail("INTAKE_FIELD_INVALID", `Mục "${input.field}" không thuộc hộp thoại /intake.`, "Báo người phụ trách kỹ thuật: sku_intake gửi sai field.");
  }
}

export interface IntakeInfoFileInput {
  sku: string;
  info_text: string | null;
  answers: IntakeAnswers;
  fanpage_keys: readonly string[];
  settings: Readonly<Record<string, unknown>>;
  sku_pattern?: string | null;
}

export type IntakeInfoFileResult = { ok: true; sku: string; text: string; values: IntakeValues } | Failure;

/** The confirmed product_info.txt: the asked lines replaced in place, the missing ones appended, every other line kept. */
export function intakeInfoFile(input: IntakeInfoFileInput): IntakeInfoFileResult {
  const next = intakeInfoNext({ sku: input.sku, info_text: input.info_text, fanpage_keys: input.fanpage_keys, settings: input.settings, answers: input.answers, sku_pattern: input.sku_pattern });
  if (!next.ok) return next;
  if (!next.done) {
    return fail("INTAKE_INFO_INCOMPLETE", `Thông tin nhập ${next.sku} còn thiếu mục ${next.question.field}.`, `Trả lời câu hỏi còn lại rồi bấm Xác nhận, hoặc gõ lại /intake ${next.sku}.`);
  }
  const { values } = next;
  const wanted = new Map<string, string>([
    ["fanpages", values.fanpages.join(", ")],
    ["sell_price_usd", String(values.sell_price_usd)],
    ["promo", values.promo],
    ["ad_age_min", String(values.ad_age_min)],
    ["ad_age_max", String(values.ad_age_max)],
    ["ad_gender", GENDER_FILE_WORD[values.ad_gender]],
  ]);
  const written = new Set<string>();
  const lines: string[] = [];
  for (const line of (input.info_text ?? "").split(LINE_SEPARATOR)) {
    const match = KEY_PATTERN.exec(line.trim());
    const key = match?.[1];
    if (key !== undefined && wanted.has(key)) {
      if (!written.has(key)) lines.push(`${key}: ${wanted.get(key)}`.trimEnd());
      written.add(key);
      continue;
    }
    lines.push(line);
  }
  while (lines.length > 0 && (lines.at(-1) ?? "").trim() === "") lines.pop();
  const missing = [...wanted].filter(([key]) => !written.has(key));
  if (missing.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(FILE_HEADER, ...missing.map(([key, value]) => `${key}: ${value}`.trimEnd()));
  }
  return { ok: true, sku: next.sku, text: `${lines.join("\n")}\n`, values };
}
