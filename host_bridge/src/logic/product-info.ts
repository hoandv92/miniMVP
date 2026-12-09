import type { LogicIssue } from "./issue.js";

/** Keys the pipeline needs; everything else in the file is kept as text. */
const KEY_FANPAGES = "fanpages";
const KEY_PRICE = "sell_price_usd";
const KEY_PROMO = "promo";
const KEY_RESTOCK = "restock";
const KEY_BUDGET = "budget_vnd";
/** Ad targeting (the buyer, INT-3 / ADS-1 amend 2026-12-04), apart from the product user's age and gender of the brief. */
const KEY_AD_AGE_MIN = "ad_age_min";
const KEY_AD_AGE_MAX = "ad_age_max";
const KEY_AD_GENDER = "ad_gender";
/** Meta's age limits for an ad set. */
export const AD_AGE_FLOOR = 18;
export const AD_AGE_CEILING = 65;
/** Words people type for the ad gender, to the values adPlan targets. */
export const AD_GENDER_WORDS: Readonly<Record<string, "all" | "male" | "female">> = {
  all: "all",
  "tất cả": "all",
  nam: "male",
  male: "male",
  nữ: "female",
  nu: "female",
  female: "female",
};

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const FANPAGE_KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const PRICE_PATTERN = /^\d+(\.\d+)?$/;
const INTEGER_PATTERN = /^\d+$/;
const LINE_SEPARATOR = /\r?\n/;
const COMMENT_PREFIX = "#";
const FANPAGE_SEPARATOR = /[\s,;]+/;
export const RESTOCK_TRUE: readonly string[] = ["yes", "true", "1"];
const RESTOCK_FALSE = ["no", "false", "0"];
/**
 * Money in a text: currency symbols, unambiguous currency words ("usd", "riel", "đô la"…), and amounts. "đồng", "đô" and "đ"
 * are also ordinary Vietnamese words ("đồng hành", "thủ đô"), so they count only right after a number ("100 đồng", "5 đô",
 * "250.000đ"); H0372 round 8, 2026-12-03.
 */
const MONEY_PATTERN =
  /[$€£¥៛₫]|(?<![\p{L}\p{N}])(usd|vnd|khr|riel|dollars?|đô\s*la|đô-la)(?![\p{L}\p{N}])|\d[\d.,]*\s*(k|đ|đô|đồng)(?![\p{L}\p{N}])/iu;
const FILE_HINT = "Mở product_info.txt của SKU (mỗi dòng một mục dạng key: value), sửa rồi gửi lại.";

/** True when `text` holds a currency symbol, a currency word/abbreviation, or an amount such as "20k" / "20đ". */
export function containsMoney(text: string): boolean {
  return MONEY_PATTERN.test(text);
}

export interface ProductInfoOptions {
  /** Keys of sop/fanpages.json; when given, every fanpages entry must be one of them. */
  fanpageKeys?: readonly string[];
}

export type ProductInfoValue = string | number | boolean | string[];

export interface ProductInfoResult {
  fields: Record<string, ProductInfoValue>;
  errors: LogicIssue[];
}

function issue(code: string, message_vi: string, action_vi: string = FILE_HINT): LogicIssue {
  return { code, message_vi, action_vi };
}

function parseFanpages(value: string, options: ProductInfoOptions, errors: LogicIssue[]): string[] {
  const keys = value.split(FANPAGE_SEPARATOR).filter((key) => key !== "");
  if (keys.length === 0) {
    errors.push(issue("FANPAGES_MISSING", "Dòng fanpages chưa có fanpage nào.", "Ghi ít nhất một khóa fanpage, ví dụ fanpages: golden_home."));
    return [];
  }
  for (const key of keys) {
    if (!FANPAGE_KEY_PATTERN.test(key)) {
      errors.push(issue("FANPAGE_INVALID", `Fanpage "${key}" sai dạng: chỉ dùng chữ thường không dấu, số và gạch dưới.`, "Dùng đúng khóa trong sop/fanpages.json, ví dụ golden_home."));
    } else if (options.fanpageKeys && !options.fanpageKeys.includes(key)) {
      errors.push(issue("FANPAGE_UNKNOWN", `Fanpage "${key}" không có trong sop/fanpages.json.`, `Dùng một trong: ${options.fanpageKeys.join(", ")}.`));
    }
  }
  return keys;
}

/** Parses product_info.txt ("key: value" per line). Any error means no fields at all: the caller stops and reports. */
export function parseProductInfo(text: string, options: ProductInfoOptions = {}): ProductInfoResult {
  const errors: LogicIssue[] = [];
  const raw = new Map<string, string>();
  for (const original of text.split(LINE_SEPARATOR)) {
    const line = original.trim();
    if (line === "" || line.startsWith(COMMENT_PREFIX)) {
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 0) {
      errors.push(issue("LINE_FORMAT", `Dòng "${line}" thiếu dấu hai chấm giữa tên mục và giá trị.`));
      continue;
    }
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!KEY_PATTERN.test(key)) {
      errors.push(issue("KEY_INVALID", `Tên mục "${key}" không hợp lệ: chỉ dùng chữ thường không dấu, số và gạch dưới.`));
    } else if (raw.has(key)) {
      errors.push(issue("KEY_DUPLICATE", `Mục ${key} xuất hiện hai lần.`, "Giữ một dòng cho mỗi mục."));
    } else {
      raw.set(key, value);
    }
  }

  const fields: Record<string, ProductInfoValue> = {};
  const fanpagesText = raw.get(KEY_FANPAGES);
  if (fanpagesText === undefined) {
    errors.push(issue("FANPAGES_MISSING", "Thiếu dòng fanpages trong product_info.txt.", "Thêm dòng fanpages: <khóa fanpage>, ví dụ fanpages: golden_home."));
  } else {
    fields[KEY_FANPAGES] = parseFanpages(fanpagesText, options, errors);
  }

  const priceText = raw.get(KEY_PRICE);
  if (priceText === undefined) {
    errors.push(issue("PRICE_MISSING", "Thiếu dòng sell_price_usd trong product_info.txt.", "Thêm dòng sell_price_usd: <giá bán bằng USD>, ví dụ sell_price_usd: 29."));
  } else if (!PRICE_PATTERN.test(priceText) || Number(priceText) <= 0) {
    errors.push(issue("PRICE_INVALID", `Giá "${priceText}" không phải số dương.`, "Ghi giá bán bằng USD là số dương, dùng dấu chấm cho phần thập phân, ví dụ sell_price_usd: 29.5."));
  } else {
    fields[KEY_PRICE] = Number(priceText);
  }

  const promo = raw.get(KEY_PROMO);
  if (promo !== undefined) {
    if (containsMoney(promo)) {
      errors.push(issue("PROMO_HAS_MONEY", "Khuyến mãi đang chứa số tiền hoặc ký hiệu tiền tệ.", "Chỉ ghi phần trăm và số lượng, ví dụ promo: Giảm 30% cho 50 khách đầu tiên."));
    } else {
      fields[KEY_PROMO] = promo;
    }
  }

  const restock = raw.get(KEY_RESTOCK);
  if (restock !== undefined) {
    const lowered = restock.toLowerCase();
    if (RESTOCK_TRUE.includes(lowered)) {
      fields[KEY_RESTOCK] = true;
    } else if (RESTOCK_FALSE.includes(lowered)) {
      fields[KEY_RESTOCK] = false;
    } else {
      errors.push(issue("RESTOCK_INVALID", `restock "${restock}" không hiểu được.`, "Ghi restock: yes hoặc restock: no."));
    }
  }

  const budget = raw.get(KEY_BUDGET);
  if (budget !== undefined) {
    if (INTEGER_PATTERN.test(budget) && Number(budget) > 0) {
      fields[KEY_BUDGET] = Number(budget);
    } else {
      errors.push(issue("BUDGET_INVALID", `budget_vnd "${budget}" không phải số nguyên dương.`, "Ghi ngân sách VND là số nguyên dương, ví dụ budget_vnd: 300000."));
    }
  }

  for (const key of [KEY_AD_AGE_MIN, KEY_AD_AGE_MAX]) {
    const value = raw.get(key);
    if (value === undefined) continue;
    if (INTEGER_PATTERN.test(value) && Number(value) >= AD_AGE_FLOOR && Number(value) <= AD_AGE_CEILING) {
      fields[key] = Number(value);
    } else {
      errors.push(issue("AD_AGE_INVALID", `${key} "${value}" không phải tuổi quảng cáo hợp lệ.`, `Ghi số nguyên từ ${AD_AGE_FLOOR} đến ${AD_AGE_CEILING}, ví dụ ${key}: 25.`));
    }
  }
  const adMin = fields[KEY_AD_AGE_MIN];
  const adMax = fields[KEY_AD_AGE_MAX];
  if (typeof adMin === "number" && typeof adMax === "number" && adMin > adMax) {
    errors.push(issue("AD_AGE_ORDER", `Tuổi quảng cáo ${adMin}–${adMax}: tuổi nhỏ lớn hơn tuổi lớn.`, "Sửa để ad_age_min không lớn hơn ad_age_max."));
  }
  const adGender = raw.get(KEY_AD_GENDER);
  if (adGender !== undefined) {
    const gender = AD_GENDER_WORDS[adGender.toLowerCase()];
    if (gender) {
      fields[KEY_AD_GENDER] = gender;
    } else {
      errors.push(issue("AD_GENDER_INVALID", `ad_gender "${adGender}" không hiểu được.`, "Ghi ad_gender: tất cả, nam hoặc nữ."));
    }
  }

  const known = new Set([KEY_FANPAGES, KEY_PRICE, KEY_PROMO, KEY_RESTOCK, KEY_BUDGET, KEY_AD_AGE_MIN, KEY_AD_AGE_MAX, KEY_AD_GENDER]);
  for (const [key, value] of raw) {
    if (!known.has(key)) {
      fields[key] = value;
    }
  }
  return errors.length > 0 ? { fields: {}, errors } : { fields, errors };
}
