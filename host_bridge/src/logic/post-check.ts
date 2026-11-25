import type { LogicIssue } from "./issue.js";

/** Post length in words (sop/writing_rules.md, TXT-1). */
export const POST_MIN_WORDS = 60;
export const POST_MAX_WORDS = 150;
export const POST_MAX_EMOJI = 3;
/** A post holds no placeholder: no shop name (amend 2026-11-25) and no price; code appends `(SKU)` after the checks. */
export const SKU_PLACEHOLDER = "{SKU}";

const KHMER_DIGIT_ZERO = 0x17e0;
const KHMER_DIGITS = /[០-៩]/gu;
/** Any numeric character left after NFKC: other scripts' digits, Khmer divination numerals, fractions... */
const NUMBER_RUN = /\p{N}+/gu;
/** Currency symbols are money on their own. */
const CURRENCY_SYMBOL = /[$¢£¥€₫៛₭฿]/u;
/** Words that only ever mean money. */
const CURRENCY_WORD = /(?<![\p{L}\p{N}])(usd|vnd|khr|riel|dollars?|đô[\s-]?la)(?![\p{L}\p{N}])/iu;
/** Words that mean money only next to a number ("29 đô", "20k", "5 triệu"); "đồng hồ" or "thủ đô" stay allowed. */
const AMOUNT_UNIT = /\p{N}[\s.,]*(đô|đồng|đ|k|nghìn|ngàn|triệu|tr|cents?)(?![\p{L}\p{N}])/iu;
const PLACEHOLDER = /\{[^{}]*\}/gu;
/** An SKU-looking `(GF393)` closing the text: capitals and digits with at least one digit, so "(HOT)" stays allowed. */
const TRAILING_SKU = /\(\s*([A-Z][A-Z0-9]{2,15})\s*\)\s*$/u;
const DIGIT = /\d/u;
const WORD = /[\p{L}\p{N}]/u;
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

export interface PostCheckOptions {
  /** The promo paragraph of product_info.txt; its numbers may appear in the post. */
  promo?: string | null;
}

export interface PostCheckResult {
  ok: boolean;
  errors: LogicIssue[];
}

/** NFKC folds bold, double-struck, sans-serif, full-width and superscript digits to ASCII; Khmer digits are mapped by hand. */
export function normaliseDigits(text: string): string {
  return text.normalize("NFKC").replace(KHMER_DIGITS, (digit) => String((digit.codePointAt(0) ?? KHMER_DIGIT_ZERO) - KHMER_DIGIT_ZERO));
}

/** The first money expression of an already normalised text (symbol, currency word or amount unit), or null. */
export function findMoney(normalised: string): string | null {
  const money = normalised.match(CURRENCY_SYMBOL) ?? normalised.match(CURRENCY_WORD) ?? normalised.match(AMOUNT_UNIT);
  return money ? money[0].trim() : null;
}

/** Every run of numeric characters, after normalisation ("30/11" gives "30" and "11"). */
export function numberTokens(text: string): string[] {
  return normaliseDigits(text).match(NUMBER_RUN) ?? [];
}

function countWords(text: string): number {
  return text.split(/\s+/u).filter((token) => WORD.test(token)).length;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function countEmoji(text: string): number {
  let count = 0;
  for (const { segment } of graphemes.segment(text)) {
    if (PICTOGRAPHIC.test(segment)) count += 1;
  }
  return count;
}

function issue(code: string, message_vi: string, action_vi: string): LogicIssue {
  return { code, message_vi, action_vi };
}

/** The SKUs the AI wrote (`(GF393)` closing the draft, `{SKU}` anywhere) and the text without them. */
function takeOutSku(normalised: string): { found: string[]; rest: string } {
  const found: string[] = [];
  let rest = normalised;
  const trailing = rest.match(TRAILING_SKU);
  if (trailing?.[1] && DIGIT.test(trailing[1])) {
    found.push(trailing[0].trim());
    rest = rest.slice(0, trailing.index);
  }
  if (rest.includes(SKU_PLACEHOLDER)) {
    found.push(SKU_PLACEHOLDER);
    rest = rest.split(SKU_PLACEHOLDER).join(" ");
  }
  return { found, rest };
}

/** Checks a Vietnamese post draft (TXT-1): no money, no number outside the promo, 60-150 words, at most 3 emoji, no placeholder, no SKU. */
export function checkPost(text: string, options: PostCheckOptions = {}): PostCheckResult {
  const original = normaliseDigits(text);
  if (original.trim() === "") {
    return { ok: false, errors: [issue("POST_EMPTY", "Bài viết đang trống.", "Viết lại bài theo sop/writing_rules.md.")] };
  }
  const errors: LogicIssue[] = [];

  // Code appends `(SKU)` after the checks (TXT-1, amend 2026-11-25): an SKU written by the AI is reported once, not as stray numbers.
  const { found: skus, rest: normalised } = takeOutSku(original);
  if (skus.length > 0) {
    errors.push(issue("SKU_IN_DRAFT", `Bài tự ghi mã SKU: ${skus.join(", ")}.`, "Bỏ mã SKU khỏi bài; code tự thêm (SKU) vào cuối bài sau khi kiểm."));
  }

  const money = findMoney(normalised);
  if (money) {
    errors.push(issue("MONEY_IN_POST", `Bài có số tiền hoặc ký hiệu tiền tệ ("${money}").`, "Bỏ mọi giá và số tiền khỏi bài; giá chỉ nằm trong mẫu trả lời nhanh."));
  }

  const allowed = new Set(numberTokens(options.promo ?? ""));
  const stray = [...new Set(numberTokens(normalised).filter((token) => !allowed.has(token)))];
  if (stray.length > 0) {
    errors.push(issue("NUMBER_NOT_IN_PROMO", `Bài có con số không nằm trong đoạn khuyến mãi: ${stray.join(", ")}.`, "Bỏ các con số này (viết bằng chữ nếu cần); chỉ giữ nguyên các số của đoạn khuyến mãi."));
  }

  const words = countWords(normalised);
  if (words < POST_MIN_WORDS) {
    errors.push(issue("POST_TOO_SHORT", `Bài chỉ có ${words} chữ, cần ít nhất ${POST_MIN_WORDS} chữ.`, `Viết thêm cho đủ ${POST_MIN_WORDS}-${POST_MAX_WORDS} chữ.`));
  } else if (words > POST_MAX_WORDS) {
    errors.push(issue("POST_TOO_LONG", `Bài có ${words} chữ, vượt tối đa ${POST_MAX_WORDS} chữ.`, `Rút gọn bài còn ${POST_MIN_WORDS}-${POST_MAX_WORDS} chữ.`));
  }

  const emoji = countEmoji(normalised);
  if (emoji > POST_MAX_EMOJI) {
    errors.push(issue("TOO_MANY_EMOJI", `Bài có ${emoji} emoji, tối đa ${POST_MAX_EMOJI}.`, `Bớt emoji còn tối đa ${POST_MAX_EMOJI}.`));
  }

  const placeholders = [...new Set(normalised.match(PLACEHOLDER) ?? [])];
  if (placeholders.length > 0) {
    errors.push(issue("PLACEHOLDER_NOT_ALLOWED", `Bài có chỗ trống không được dùng: ${placeholders.join(", ")}.`, "Bỏ mọi chỗ trống {...}: bài không có tên shop, không có giá."));
  }

  return { ok: errors.length === 0, errors };
}
