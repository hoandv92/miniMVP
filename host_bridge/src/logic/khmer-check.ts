import type { LogicIssue } from "./issue.js";
import { findMoney, normaliseDigits, numberTokens } from "./post-check.js";
import { PANCAKE_VARIABLES, formatPrice, placeholdersIn } from "./templates.js";

/** Final Khmer texts that may never be empty (promo_km is empty when there is no promo). */
export const KHMER_REQUIRED_TEXTS: readonly string[] = ["post_km", "intro_km", "offer_km"];
/** The fanpage post: ends with `(SKU)` appended by code (KM-1, amend 2026-11-25). */
export const KHMER_POST_TEXT = "post_km";
/** The price message: holds the price and, when the fanpage has one, its policy. */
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

export interface KhmerCheckInput {
  /** Final (already filled) Khmer texts, e.g. post_km, intro_km, offer_km, promo_km. */
  texts: Record<string, string>;
  /** SKU of the product: post_km must end with `(SKU)` and no other text may hold it. Empty or missing skips both rules. */
  sku?: string | null;
  /** `sell_price_usd` of product_info.txt; the only money allowed is this price formatted as `$29`. */
  price: unknown;
  /** Allowed numbers; each entry is read for its digit runs, so the promo text itself may be passed. */
  allowed_numbers: readonly string[];
  /** `policy_km` of the fanpage; when given it must appear verbatim in offer_km. */
  expect_policy_km?: string | null;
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

function removeAll(text: string, part: string): string {
  return part === "" ? text : text.split(part).join(" ");
}

const unique = (items: string[]): string[] => [...new Set(items)];

/** The SKU as a whole token, so its letters and digits can be taken out before the number, money and Vietnamese checks. */
function skuToken(sku: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(sku)}(?![\\p{L}\\p{N}])`, "gu");
}

/** KM-2 check of final Khmer texts: no Vietnamese, no placeholder, no stray number or money, (SKU) at the end of the post only, price and policy. */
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
  const policy = (input.expect_policy_km ?? "").trim();
  const policyNormalised = normaliseDigits(policy);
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

    const vietnamese = vietnameseWords(withoutSku);
    if (vietnamese.length > 0) {
      push("KHMER_VIETNAMESE_LEFT", `Bản Khmer ${key} còn chữ tiếng Việt: ${vietnamese.join(" ")}.`, "Gọi lại bước dịch Khmer kèm lỗi này để dịch nốt các chữ còn sót.");
    }

    const left = unique(placeholdersIn(normalised).filter((item) => !PANCAKE_VARIABLES.includes(item)));
    if (left.length > 0) {
      push("KHMER_PLACEHOLDER_LEFT", `Bản Khmer ${key} còn chỗ trống chưa điền: ${left.join(", ")}.`, "Kiểm bước /logic/fill-templates: thiếu giá trị cho chỗ trống, hoặc AI dịch sai chỗ trống thì gọi lại bước dịch.");
    }

    // The fanpage policy comes from fanpages.json: its own numbers are trusted.
    const trusted = removeAll(normalised, policyNormalised);
    const withoutPrice = trusted.replace(pricePattern, " ");
    const hasPrice = withoutPrice !== trusted;

    const money = findMoney(withoutPrice) ?? withoutPrice.match(KHMER_MONEY_WORD)?.[0] ?? null;
    if (money) {
      push("KHMER_MONEY_NOT_PRICE", `Bản Khmer ${key} có số tiền hoặc ký hiệu tiền tệ không phải giá ${price}: "${money}".`, `Bỏ số tiền này; tin chỉ có một giá ${price} do code điền từ sell_price_usd.`);
    }

    const stray = unique(numberTokens(withoutPrice).filter((token) => !allowed.has(token)));
    if (stray.length > 0) {
      push("KHMER_NUMBER_NOT_ALLOWED", `Bản Khmer ${key} có con số không phải giá hay số của đoạn khuyến mãi: ${stray.join(", ")}.`, "Gọi lại bước dịch Khmer kèm lỗi này; không thêm con số nào, giữ nguyên các số của đoạn khuyến mãi.");
    }

    if (sku !== "" && key === KHMER_POST_TEXT && !raw.trimEnd().endsWith(skuSuffix)) {
      push("KHMER_SKU_SUFFIX_MISSING", `Bản Khmer ${key} không kết thúc bằng mã ${skuSuffix}.`, "Gắn mã SKU vào cuối bài bằng /logic/append-sku sau khi dịch rồi kiểm lại.");
    } else if (key !== KHMER_POST_TEXT && hasSku) {
      push("KHMER_SKU_NOT_ALLOWED", `Bản Khmer ${key} có mã SKU ${sku}; mẫu trả lời nhanh không có mã SKU.`, "Bỏ mã SKU khỏi tin này; chỉ bài đăng fanpage kết thúc bằng (SKU).");
    }

    if (key === KHMER_OFFER_TEXT) {
      if (!hasPrice) {
        push("KHMER_PRICE_MISSING", `Bản Khmer ${key} không có giá ${price}.`, "Giữ chỗ trống {PRICE} khi dịch để code điền giá.");
      }
      if (policy !== "" && !raw.normalize("NFC").includes(policy.normalize("NFC"))) {
        push("KHMER_POLICY_MISSING", `Bản Khmer ${key} không có nguyên văn cam kết của fanpage.`, "Giữ chỗ trống {POLICY} khi dịch; cam kết lấy nguyên văn từ policy_km trong sop/fanpages.json.");
      }
    }
  }
  return { ok: errors.length === 0, errors };
}
