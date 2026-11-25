import type { LogicIssue } from "./issue.js";
import { findMoney, normaliseDigits, numberTokens } from "./post-check.js";
import { PANCAKE_VARIABLES, formatPrice, placeholdersIn } from "./templates.js";

/** Final Khmer texts that may never be empty (promo_km is empty when there is no promo). */
export const KHMER_REQUIRED_TEXTS: readonly string[] = ["post_km", "intro_km", "offer_km"];
/** Texts that must name the fanpage's Khmer shop (KM-2), unless the caller passes `shop_name_texts`. */
export const DEFAULT_SHOP_NAME_TEXTS: readonly string[] = ["post_km", "intro_km"];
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
  /** `shop_name_km` of the fanpage in fanpages.json; empty means the check of the shop name is skipped. */
  shop_name_km: string;
  /** `sell_price_usd` of product_info.txt; the only money allowed is this price formatted as `$29`. */
  price: unknown;
  /** Allowed numbers; each entry is read for its digit runs, so the promo text itself may be passed. */
  allowed_numbers: readonly string[];
  /** `policy_km` of the fanpage; when given it must appear verbatim in offer_km. */
  expect_policy_km?: string | null;
  /** Texts that must hold the shop name; defaults to post_km and intro_km. */
  shop_name_texts?: readonly string[];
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

/** KM-2 check of final Khmer texts: no Vietnamese, no placeholder, no stray number or money, right shop name, price and policy. */
export function checkKhmer(input: KhmerCheckInput): KhmerCheckResult {
  const price = formatPrice(input.price);
  if (price === null) {
    return {
      ok: false,
      errors: [{ code: "PRICE_INVALID", text: "", message_vi: `Giá "${String(input.price)}" không phải số dương.`, action_vi: "Sửa sell_price_usd trong product_info.txt rồi chạy lại bước dịch Khmer." }],
    };
  }
  const allowed = new Set([...numberTokens(price), ...input.allowed_numbers.flatMap(numberTokens)]);
  const shop = input.shop_name_km.trim();
  const shopNormalised = normaliseDigits(shop);
  const policy = (input.expect_policy_km ?? "").trim();
  const policyNormalised = normaliseDigits(policy);
  const shopTexts = input.shop_name_texts ?? DEFAULT_SHOP_NAME_TEXTS;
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
    const normalised = normaliseDigits(raw);

    const vietnamese = vietnameseWords(raw);
    if (vietnamese.length > 0) {
      push("KHMER_VIETNAMESE_LEFT", `Bản Khmer ${key} còn chữ tiếng Việt: ${vietnamese.join(" ")}.`, "Gọi lại bước dịch Khmer kèm lỗi này để dịch nốt các chữ còn sót.");
    }

    const left = unique(placeholdersIn(normalised).filter((item) => !PANCAKE_VARIABLES.includes(item)));
    if (left.length > 0) {
      push("KHMER_PLACEHOLDER_LEFT", `Bản Khmer ${key} còn chỗ trống chưa điền: ${left.join(", ")}.`, "Kiểm bước /logic/fill-templates: thiếu giá trị cho chỗ trống, hoặc AI dịch sai chỗ trống thì gọi lại bước dịch.");
    }

    // The shop name and the fanpage policy come from fanpages.json: their own numbers are trusted.
    const trusted = removeAll(removeAll(normalised, policyNormalised), shopNormalised);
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

    if (shop !== "" && shopTexts.includes(key) && !normalised.includes(shopNormalised)) {
      push("KHMER_SHOP_NAME_MISSING", `Bản Khmer ${key} thiếu tên shop "${shop}" của fanpage.`, "Giữ chỗ trống {SHOP} khi viết và dịch; tên shop Khmer lấy từ shop_name_km trong sop/fanpages.json.");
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
