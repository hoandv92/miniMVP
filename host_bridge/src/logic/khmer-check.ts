import { stripFigures } from "./image-figures.js";
import type { LogicIssue } from "./issue.js";
import { countTextLines, findMoney, normaliseDigits, numberTokens } from "./post-check.js";
import { PANCAKE_VARIABLES, formatPrice, placeholdersIn } from "./templates.js";

/** Final Khmer texts that may never be empty (promo_km is empty when there is no promo). */
export const KHMER_REQUIRED_TEXTS: readonly string[] = ["post_km", "intro_km", "offer_km"];
/** The fanpage post: ends with `(SKU)` appended by code (KM-1, amend 2026-11-25). */
export const KHMER_POST_TEXT = "post_km";
/** The price message: must hold the price. */
export const KHMER_OFFER_TEXT = "offer_km";

/** Combining marks Vietnamese puts on Latin letters: grave, acute, circumflex, tilde, breve, hook above, horn, dot below. */
const VIETNAMESE_MARK = /[̛̣̀́̂̃̆̉]/u;
const VIETNAMESE_D = /[đĐ]/u;
const LATIN_WORD = /\p{Script=Latin}(?:\p{Script=Latin}|[̀-ͯ])*/gu;
/** Khmer words for dollar and riel; Khmer has no spaces between words, so they are matched anywhere. */
const KHMER_MONEY_WORD = /ដុល្លារ|រៀល/u;
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

/** Latin words carrying a Vietnamese diacritic or đ (NFKC first, so bold or decomposed letters count too). */
export function vietnameseWords(text: string): string[] {
  const words = text.normalize("NFKC").match(LATIN_WORD) ?? [];
  return words.filter((word) => VIETNAMESE_D.test(word) || VIETNAMESE_MARK.test(word.normalize("NFD")));
}

const KHMER_LETTER = /\p{Script=Khmer}/u;
/**
 * A run of Khmer and Latin letters with no space: Latin glued before or after Khmer inside one word. Khmer letters and marks
 * only (U+1780-U+17D3, U+17DD): Khmer punctuation such as "។" and Khmer digits may follow a Latin brand word.
 */
const KHMER_LATIN_GLUED = /[ក-៓៝]+\p{Script=Latin}+[ក-៓៝\p{Script=Latin}]*|\p{Script=Latin}+[ក-៓៝]+[ក-៓៝\p{Script=Latin}]*/gu;
/** Letters that are neither Latin (brand names, "PU") nor Khmer: Thai, Lao, Myanmar, Chinese... */
const OTHER_SCRIPT_LETTER = /(?![\p{Script=Latin}\p{Script=Khmer}])\p{L}/gu;
const SCRIPT_NAMES: readonly (readonly [RegExp, string])[] = [
  [/\p{Script=Thai}/u, "tiếng Thái"],
  [/\p{Script=Lao}/u, "tiếng Lào"],
  [/\p{Script=Myanmar}/u, "tiếng Miến Điện"],
  [/\p{Script=Han}/u, "chữ Hán"],
];
const PLACEHOLDER_TOKEN = /#?\{[^{}]*\}/gu;

export interface KhmerScriptProblem {
  kind: "WRONG_SCRIPT" | "NO_KHMER";
  /** Vietnamese name of the wrong script, when known. */
  script_vi: string;
}

/**
 * A Khmer text must be written in Khmer letters (fix 2026-11-26: `flash-lite` answered in Thai, which no other check noticed).
 * Latin words are allowed (brand names, "PU"); any other script is wrong, and a text with no Khmer letter at all is not a translation.
 */
export function khmerScriptProblem(text: string): KhmerScriptProblem | null {
  const letters = text.normalize("NFKC").replace(PLACEHOLDER_TOKEN, " ");
  if (letters.trim() === "") return null;
  const others = letters.match(OTHER_SCRIPT_LETTER);
  if (others) {
    const name = SCRIPT_NAMES.find(([pattern]) => pattern.test(others.join("")))?.[1] ?? "chữ không phải Khmer";
    return { kind: "WRONG_SCRIPT", script_vi: name };
  }
  return KHMER_LETTER.test(letters) ? null : { kind: "NO_KHMER", script_vi: "" };
}

export interface KhmerCheckInput {
  /** Final (already filled) Khmer texts, e.g. post_km, intro_km, offer_km, promo_km. */
  texts: Record<string, string>;
  /** SKU of the product: post_km must end with `(SKU)` and no other text may hold it. Empty or missing skips both rules. */
  sku?: string | null;
  /** `sell_price_usd` of product_info.txt; the only money allowed is this price formatted as `$29`. */
  price: unknown;
  /** Allowed numbers; each entry is read for its digit runs, so the promo text itself may be passed. */
  allowed_numbers: readonly string[];
  /** Whole figures of the confirmed image facts (INT-5): allowed only as a whole, with their unit. */
  allowed_figures?: readonly string[];
  /** The approved Vietnamese post: `post_km` must keep its number of lines (content standard, amend 2026-11-25). Empty or missing skips the rule. */
  post_vi?: string | null;
}

export interface KhmerIssue extends LogicIssue {
  /** Key of the text in `texts`; empty for a problem of the input itself. */
  text: string;
}

export interface KhmerCheckResult {
  ok: boolean;
  errors: KhmerIssue[];
}

function escapeRegExp(text: string): string {
  return text.replace(REGEX_SPECIAL, "\\$&");
}

const unique = (items: string[]): string[] => [...new Set(items)];

/** The SKU as a whole token, so its letters and digits can be taken out before the number, money and Vietnamese checks. */
function skuToken(sku: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(sku)}(?![\\p{L}\\p{N}])`, "gu");
}

/**
 * KM-2 check of final Khmer texts: no Vietnamese, no placeholder, no stray number or money, (SKU) at the end of the post only,
 * the price in the offer. Commitment wording is free text: it is not checked, but its numbers are stray like any other (amend 2026-11-25).
 */
export function checkKhmer(input: KhmerCheckInput): KhmerCheckResult {
  const price = formatPrice(input.price);
  if (price === null) {
    return {
      ok: false,
      errors: [{ code: "PRICE_INVALID", text: "", message_vi: `Giá "${String(input.price)}" không phải số dương.`, action_vi: "Sửa sell_price_usd trong product_info.txt rồi chạy lại bước dịch Khmer." }],
    };
  }
  const allowed = new Set([...numberTokens(price), ...input.allowed_numbers.flatMap(numberTokens)]);
  const sku = (input.sku ?? "").trim();
  const skuPattern = sku === "" ? null : skuToken(sku);
  const skuSuffix = `(${sku})`;
  const pricePattern = new RegExp(`(?<!\\p{N})${escapeRegExp(price)}(?!\\p{N}|[.,]\\p{N})`, "gu");
  const keys = unique([...KHMER_REQUIRED_TEXTS, ...Object.keys(input.texts)]);
  const errors: KhmerIssue[] = [];

  for (const key of keys) {
    const push = (code: string, message_vi: string, action_vi: string) => errors.push({ code, text: key, message_vi, action_vi });
    const raw = input.texts[key] ?? "";
    if (raw.trim() === "") {
      if (KHMER_REQUIRED_TEXTS.includes(key)) {
        push("KHMER_TEXT_EMPTY", `Bản Khmer ${key} đang trống.`, "Gọi lại bước dịch Khmer (translate_khmer) rồi kiểm lại.");
      }
      continue;
    }
    // The SKU is Latin letters and digits added by code: it is never a stray number, money or a Vietnamese leftover.
    const withoutSku = skuPattern ? raw.replace(skuPattern, " ") : raw;
    const hasSku = withoutSku !== raw;
    const normalised = normaliseDigits(withoutSku);

    const script = khmerScriptProblem(withoutSku);
    if (script?.kind === "WRONG_SCRIPT") {
      push("KHMER_WRONG_SCRIPT", `Bản Khmer ${key} viết bằng ${script.script_vi}, không phải chữ Khmer.`, "Gọi lại bước dịch Khmer: yêu cầu viết bằng chữ Khmer (ភាសាខ្មែរ), không phải tiếng Thái hay chữ khác.");
    } else if (script?.kind === "NO_KHMER") {
      push("KHMER_NO_KHMER", `Bản Khmer ${key} không có chữ Khmer nào.`, "Gọi lại bước dịch Khmer: kết quả phải là tiếng Khmer.");
    }

    // A Latin letter glued to a Khmer letter (no space between) is a broken word, e.g. "ាបeraសាច់" (GF393 post 02); a brand
    // word, the SKU or a placeholder stands apart with spaces or punctuation and is fine.
    const mixed = unique(withoutSku.replace(PLACEHOLDER_TOKEN, " ").match(KHMER_LATIN_GLUED) ?? []);
    if (mixed.length > 0) {
      push("KHMER_LATIN_MIXED", `Bản Khmer ${key} có chữ Latin dính vào chữ Khmer (từ hỏng): ${mixed.join(" ")}.`, "Gọi lại bước dịch Khmer: viết lại từ hỏng hoàn toàn bằng chữ Khmer.");
    }

    const vietnamese = vietnameseWords(withoutSku);
    if (vietnamese.length > 0) {
      push("KHMER_VIETNAMESE_LEFT", `Bản Khmer ${key} còn chữ tiếng Việt: ${vietnamese.join(" ")}.`, "Gọi lại bước dịch Khmer kèm lỗi này để dịch nốt các chữ còn sót.");
    }

    const left = unique(placeholdersIn(normalised).filter((item) => !PANCAKE_VARIABLES.includes(item)));
    if (left.length > 0) {
      push("KHMER_PLACEHOLDER_LEFT", `Bản Khmer ${key} còn chỗ trống chưa điền: ${left.join(", ")}.`, "Kiểm bước /logic/fill-templates: thiếu giá trị cho chỗ trống, hoặc AI dịch sai chỗ trống thì gọi lại bước dịch.");
    }

    const withoutPrice = normalised.replace(pricePattern, " ");
    const hasPrice = withoutPrice !== normalised;

    const money = findMoney(withoutPrice) ?? withoutPrice.match(KHMER_MONEY_WORD)?.[0] ?? null;
    if (money) {
      push("KHMER_MONEY_NOT_PRICE", `Bản Khmer ${key} có số tiền hoặc ký hiệu tiền tệ không phải giá ${price}: "${money}".`, `Bỏ số tiền này; tin chỉ có một giá ${price} do code điền từ sell_price_usd.`);
    }

    const stray = unique(numberTokens(stripFigures(withoutPrice, input.allowed_figures ?? [], false)).filter((token) => !allowed.has(token)));
    if (stray.length > 0) {
      push("KHMER_NUMBER_NOT_ALLOWED", `Bản Khmer ${key} có con số không phải giá hay số của đoạn khuyến mãi: ${stray.join(", ")}.`, "Gọi lại bước dịch Khmer kèm lỗi này; không thêm con số nào, giữ nguyên các số của đoạn khuyến mãi.");
    }

    if (sku !== "" && key === KHMER_POST_TEXT && !raw.trimEnd().endsWith(skuSuffix)) {
      push("KHMER_SKU_SUFFIX_MISSING", `Bản Khmer ${key} không kết thúc bằng mã ${skuSuffix}.`, "Gắn mã SKU vào cuối bài bằng /logic/append-sku sau khi dịch rồi kiểm lại.");
    } else if (key !== KHMER_POST_TEXT && hasSku) {
      push("KHMER_SKU_NOT_ALLOWED", `Bản Khmer ${key} có mã SKU ${sku}; mẫu trả lời nhanh không có mã SKU.`, "Bỏ mã SKU khỏi tin này; chỉ bài đăng fanpage kết thúc bằng (SKU).");
    }

    const sourceLines = key === KHMER_POST_TEXT ? countTextLines(input.post_vi ?? "") : 0;
    if (sourceLines > 0) {
      const lines = countTextLines(withoutSku);
      if (lines !== sourceLines) {
        push("KHMER_LINES_MISMATCH", `Bản Khmer ${key} có ${lines} dòng, bài tiếng Việt có ${sourceLines} dòng.`, "Gọi lại bước dịch Khmer kèm lỗi này: mỗi dòng tiếng Việt dịch thành đúng một dòng Khmer, giữ nguyên chỗ xuống dòng.");
      }
    }

    if (key === KHMER_OFFER_TEXT && !hasPrice) {
      push("KHMER_PRICE_MISSING", `Bản Khmer ${key} không có giá ${price}.`, "Giữ chỗ trống {PRICE} khi dịch để code điền giá.");
    }
  }
  return { ok: errors.length === 0, errors };
}
