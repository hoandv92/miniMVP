import { stripFigures } from "./image-figures.js";
import type { LogicIssue } from "./issue.js";

/** Post format of the content standard (sop/writing_rules.md, TXT-1, amend 2026-11-25): length is in characters, without the `(SKU)` line. */
export const POST_MIN_CHARS = 150;
export const POST_MAX_CHARS = 280;
export const POST_MIN_LINES = 4;
export const POST_MAX_LINES = 6;
export const POST_MIN_EMOJI = 3;
export const POST_MAX_EMOJI = 5;
export const POST_MAX_SENTENCE_WORDS = 18;
/** The first post of a round follows the page structure: exactly this many lines (hook, benefit, benefit, call to message). */
export const PAGE_FORMULA_LINES = 4;
/** A post holds no placeholder: no shop name (amend 2026-11-25) and no price; code appends `(SKU)` after the checks. */
export const SKU_PLACEHOLDER = "{SKU}";

export const PostLayout = { Free: "free", PageFormula: "page_formula" } as const;
export type PostLayout = (typeof PostLayout)[keyof typeof PostLayout];

/** Empty claims the content standard bans (matched on lower-case text, whole words). */
export const CLICHE_PHRASES: readonly string[] = [
  "chất lượng cao",
  "chất lượng số 1",
  "chất lượng số một",
  "hoàn hảo",
  "hoàn mỹ",
  "đẳng cấp",
  "thượng lưu",
  "đỉnh cao",
  "siêu phẩm",
  "tốt nhất thị trường",
  "rẻ nhất",
  "rẻ vô địch",
  "số 1",
];
/** The first line is a hook on one standout point of the product: no personal pronoun (amend 2026-11-25, câu hook). */
export const HOOK_PRONOUNS: readonly string[] = ["anh", "chị", "em", "bạn", "mình", "tôi", "nàng", "chàng", "quý khách"];
/** Phrases that hold a pronoun word but are not addressing anyone ("em bé", "thân mình", "chị em"). */
export const HOOK_PRONOUN_EXCEPTIONS: readonly string[] = ["em bé", "thân mình", "chị em", "bạn đồng hành", "một mình", "phong cách anh", "tiếng anh"];
/** The inspection promise belongs to the /SKU quick reply only, never to a post. */
export const INSPECTION_PHRASES: readonly string[] = ["kiểm hàng", "kiểm tra hàng", "đồng kiểm"];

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
const SENTENCE_END = /[.!?…。]+/u;
const LINK = /https?:|www\.|(?<![\p{L}\p{N}])[a-z0-9-]+\.(?:com|net|org|vn|me|io|link|ly|co|info)(?![\p{L}\p{N}])/iu;
const PHONE_WORD = "(?:sđt|sdt|số điện thoại|số đt)";
const COMMENT_WORD = "(?:bình luận|comment|cmt)";
/** "bình luận sđt", "để lại sđt bên dưới bình luận", "cmt số điện thoại": asking for a phone number in public comments. */
/** "Để lại SĐT dưới bài": in a public post, leaving a phone number is always a public comment (inspect 2026-11-26). */
const LEAVE_WORD = "(?:để lại|để lai|đê lại)";
const PHONE_COMMENT = new RegExp(
  `${COMMENT_WORD}[^.!?\\n]{0,40}${PHONE_WORD}|${PHONE_WORD}[^.!?\\n]{0,40}${COMMENT_WORD}|${LEAVE_WORD}[^.!?\\n]{0,20}${PHONE_WORD}`,
  "iu",
);
const PICTOGRAPHIC = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;

export interface PostCheckOptions {
  /** The promo paragraph of product_info.txt; its numbers may appear in the post. */
  promo?: string | null;
  /** Other texts whose numbers may appear: brief fields a person wrote (never price or budget). */
  allowed_numbers?: readonly string[];
  /** Whole figures of the confirmed image facts ("1 l", "5.4", "14.5x10.5x22 cm"): allowed only as a whole, never digit by digit (INT-5). */
  allowed_figures?: readonly string[];
  /** `page_formula` (the first post of a round) must have exactly PAGE_FORMULA_LINES lines. */
  layout?: PostLayout;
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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const isPictographic = (segment: string): boolean => PICTOGRAPHIC.test(segment);

/** Lines with a letter, a digit or an emoji, trimmed. */
function textLines(text: string): string[] {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => WORD.test(line) || [...graphemes.segment(line)].some(({ segment }) => isPictographic(segment)));
}

/** Characters of a post as `checkPost` counts them: the non-empty lines joined by one line break (an SKU written by the author is left out). */
export function countPostChars(text: string): number {
  return [...textLines(takeOutSku(normaliseDigits(text)).rest).join("\n")].length;
}

/** Number of lines with a letter, a digit or an emoji; used to keep a translation on the same lines as its source. */
export function countTextLines(text: string): number {
  return textLines(text).length;
}

function countWords(text: string): number {
  return text.split(/\s+/u).filter((token) => WORD.test(token)).length;
}

/** The same emoji with or without its variation selector or skin tone counts once ("✔" = "✔️", "👍" = "👍🏽"). */
const EMOJI_VARIANTS = /[\u{FE0E}\u{FE0F}\u{1F3FB}-\u{1F3FF}]/gu;
const emojiKey = (emoji: string): string => emoji.replace(EMOJI_VARIANTS, "");

/** Every emoji of a line; only the first grapheme of a line is "at the start". */
function lineEmoji(line: string): { emoji: string[]; misplaced: number } {
  const emoji: string[] = [];
  let misplaced = 0;
  [...graphemes.segment(line)].forEach(({ segment }, index) => {
    if (!isPictographic(segment)) return;
    emoji.push(segment);
    if (index !== 0) misplaced += 1;
  });
  return { emoji, misplaced };
}

/** Pronouns left in the hook line once the phrases of HOOK_PRONOUN_EXCEPTIONS are taken out. */
function hookPronouns(line: string): string[] {
  let text = line.toLowerCase();
  for (const phrase of HOOK_PRONOUN_EXCEPTIONS) text = text.split(phrase).join(" ");
  return HOOK_PRONOUNS.filter((pronoun) => inText(text, pronoun));
}

const inText = (haystack: string, phrase: string): boolean => new RegExp(`(?<![\\p{L}\\p{N}])${phrase.replace(/ /gu, "\\s+")}(?![\\p{L}\\p{N}])`, "iu").test(haystack);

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

/**
 * Checks a Vietnamese post draft (TXT-1): no money, no number outside the promo and the allowed texts, 150-280 characters in 4-6 lines,
 * 3-5 distinct emoji at line starts, sentences up to 18 words, no cliche, no inspection promise, no link, no phone-in-comment call,
 * no placeholder, no SKU. The page-formula layout needs exactly 4 lines.
 */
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

  const allowed = new Set([options.promo ?? "", ...(options.allowed_numbers ?? [])].flatMap((source) => numberTokens(source)));
  const stray = [...new Set(numberTokens(stripFigures(normalised, options.allowed_figures ?? [])).filter((token) => !allowed.has(token)))];
  if (stray.length > 0) {
    errors.push(issue("NUMBER_NOT_IN_PROMO", `Bài có con số không nằm trong đoạn khuyến mãi hay thông tin sản phẩm do người bán ghi: ${stray.join(", ")}.`, "Bỏ các con số này (viết bằng chữ nếu cần); chỉ giữ số của đoạn khuyến mãi và của thông tin sản phẩm do người bán ghi."));
  }

  const lines = textLines(normalised);
  const chars = [...lines.join("\n")].length;
  if (chars < POST_MIN_CHARS) {
    errors.push(issue("POST_TOO_SHORT", `Bài chỉ có ${chars} ký tự, cần ít nhất ${POST_MIN_CHARS} ký tự.`, `Viết thêm cho đủ ${POST_MIN_CHARS}-${POST_MAX_CHARS} ký tự.`));
  } else if (chars > POST_MAX_CHARS) {
    errors.push(issue("POST_TOO_LONG", `Bài có ${chars} ký tự, vượt tối đa ${POST_MAX_CHARS} ký tự.`, `Rút gọn bài còn ${POST_MIN_CHARS}-${POST_MAX_CHARS} ký tự.`));
  }
  if (lines.length < POST_MIN_LINES) {
    errors.push(issue("TOO_FEW_LINES", `Bài chỉ có ${lines.length} dòng, cần ${POST_MIN_LINES}-${POST_MAX_LINES} dòng.`, "Ngắt bài thành các dòng ngắn, mỗi ý một dòng."));
  } else if (lines.length > POST_MAX_LINES) {
    errors.push(issue("TOO_MANY_LINES", `Bài có ${lines.length} dòng, tối đa ${POST_MAX_LINES} dòng.`, `Gộp ý cho còn ${POST_MIN_LINES}-${POST_MAX_LINES} dòng.`));
  }
  if (options.layout === PostLayout.PageFormula && lines.length !== PAGE_FORMULA_LINES) {
    errors.push(
      issue(
        "PAGE_FORMULA_LINES",
        `Bài theo cấu trúc page có ${lines.length} dòng, cần đúng ${PAGE_FORMULA_LINES} dòng.`,
        "Viết đúng 4 dòng: mở đầu có tên sản phẩm và tình huống dùng, lợi ích 1, lợi ích 2, lời mời nhắn tin.",
      ),
    );
  }

  const pronouns = lines[0] === undefined ? [] : hookPronouns(lines[0]);
  if (pronouns.length > 0) {
    errors.push(
      issue(
        "HOOK_PRONOUN",
        `Dòng đầu (câu hook) có đại từ nhân xưng: ${pronouns.join(", ")}.`,
        "Viết lại dòng đầu thành câu khái quát về một điểm nổi bật của sản phẩm (thiết kế, chất liệu, chi tiết, công năng), không dùng đại từ.",
      ),
    );
  }

  const longSentences = lines.flatMap((line) => line.split(SENTENCE_END)).filter((sentence) => countWords(sentence) > POST_MAX_SENTENCE_WORDS);
  if (longSentences.length > 0) {
    errors.push(
      issue("SENTENCE_TOO_LONG", `Có ${longSentences.length} câu dài hơn ${POST_MAX_SENTENCE_WORDS} chữ ("${longSentences[0]?.trim().slice(0, 40)}...").`, `Tách hoặc rút mỗi câu còn tối đa ${POST_MAX_SENTENCE_WORDS} chữ.`),
    );
  }

  const found = lines.map(lineEmoji);
  const emoji = found.flatMap((entry) => entry.emoji);
  if (emoji.length < POST_MIN_EMOJI) {
    errors.push(issue("TOO_FEW_EMOJI", `Bài có ${emoji.length} emoji, cần ${POST_MIN_EMOJI}-${POST_MAX_EMOJI}.`, `Thêm emoji ở đầu dòng cho đủ ${POST_MIN_EMOJI}-${POST_MAX_EMOJI}.`));
  } else if (emoji.length > POST_MAX_EMOJI) {
    errors.push(issue("TOO_MANY_EMOJI", `Bài có ${emoji.length} emoji, tối đa ${POST_MAX_EMOJI}.`, `Bớt emoji còn ${POST_MIN_EMOJI}-${POST_MAX_EMOJI}.`));
  }
  if (found.some((entry) => entry.misplaced > 0)) {
    errors.push(issue("EMOJI_NOT_AT_LINE_START", "Có emoji nằm giữa hoặc cuối dòng.", "Chỉ đặt emoji ở đầu dòng, tối đa một emoji mỗi dòng."));
  }
  if (new Set(emoji.map(emojiKey)).size < emoji.length) {
    errors.push(issue("EMOJI_REPEATED", "Bài dùng lặp một emoji.", "Mỗi emoji chỉ dùng một lần trong bài."));
  }

  const lower = normalised.toLowerCase();
  const cliches = CLICHE_PHRASES.filter((phrase) => inText(lower, phrase));
  if (cliches.length > 0) {
    errors.push(issue("CLICHE_IN_POST", `Bài dùng từ sáo rỗng: ${cliches.join(", ")}.`, "Thay bằng mô tả cụ thể về đường nét, chất liệu hay cách dùng thực tế."));
  }
  const inspection = INSPECTION_PHRASES.filter((phrase) => inText(lower, phrase));
  if (inspection.length > 0) {
    errors.push(issue("INSPECTION_IN_POST", `Bài nhắc kiểm hàng: ${inspection.join(", ")}.`, "Bỏ câu kiểm hàng khỏi bài đăng; câu này chỉ nằm ở mẫu trả lời nhanh /SKU."));
  }
  if (LINK.test(lower)) {
    errors.push(issue("LINK_IN_POST", "Bài có link hoặc tên miền.", "Bỏ link; chỉ mời khách nhắn tin cho page."));
  }
  if (PHONE_COMMENT.test(lower)) {
    errors.push(issue("PHONE_COMMENT_IN_POST", "Bài bảo khách bình luận số điện thoại.", "Chỉ mời khách nhắn tin cho page, không xin số điện thoại ở bình luận."));
  }

  const placeholders = [...new Set(normalised.match(PLACEHOLDER) ?? [])];
  if (placeholders.length > 0) {
    errors.push(issue("PLACEHOLDER_NOT_ALLOWED", `Bài có chỗ trống không được dùng: ${placeholders.join(", ")}.`, "Bỏ mọi chỗ trống {...}: bài không có tên shop, không có giá."));
  }

  return { ok: errors.length === 0, errors };
}
