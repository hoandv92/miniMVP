import { stripFigures } from "../image-figures.js";
import { findMoney, normaliseDigits, numberTokens } from "../post-check.js";
import { PANCAKE_FULL_NAME, PLACEHOLDER_PRICE, PLACEHOLDER_PROMO, placeholdersIn, stripPlaceholders } from "../templates.js";
import { type AiIssue, isPlainObject, isText, issue } from "./common.js";

export interface QuickRepliesContext {
  /** The product has a promo: offer_vi must hold {PROMO}. Missing means false. */
  has_promo?: boolean;
  /** Numbers of the operator-confirmed image facts: the intro may name them (TXT-2, INT-5, amend 2026-12-11). */
  allowed_numbers?: readonly string[];
  /** Whole figures of the confirmed image facts the intro may name (INT-5, amend 2026-12-11): "1 l", "5.4"; never digit by digit. */
  allowed_figures?: readonly string[];
}

/**
 * No shop name, no SKU and no policy placeholder in the quick replies (TXT-2, amend 2026-11-25).
 * Promotion or commitment wording is free; only digits, money and shipping fees are refused.
 */
export const INTRO_PLACEHOLDERS: readonly string[] = [PANCAKE_FULL_NAME];
export const OFFER_PLACEHOLDERS: readonly string[] = [PLACEHOLDER_PROMO, PLACEHOLDER_PRICE];
/** Shipping fees are worked out by the staff, never written in /SKU (TXT-2, amend 2026-11-25). */
export const SHIPPING_FEE_PATTERN =
  /ph[íi]\s*(giao|v[ậa]n\s*chuy[ểe]n|ship)|free\s*-?\s*ship|mi[ễe]n\s*(ph[íi]\s*)?(giao|v[ậa]n\s*chuy[ểe]n|ship)|(giao\s*h[àa]ng|v[ậa]n\s*chuy[ểe]n|ship)\s*(mi[ễe]n\s*ph[íi]|free)|bao\s*ship/iu;
/** The intro tells the customer they may check the goods before paying (true for every fanpage; amend 2026-11-25, content standard). */
export const INSPECTION_PATTERN = /ki[ểe]m\s*(tra\s*)?h[àa]ng/iu;
/** "Only {PRICE} left" and "save" wording suggests an original price; there is one price only (amend 2026-11-25). */
export const DISCOUNT_WORDING_PATTERN = /ch[ỉi]\s*c[òo]n|ti[ếe]t\s*ki[ệe]m/iu;
const NUMBER = /\p{N}/u;

const count = (items: readonly string[], name: string): number => items.filter((item) => item === name).length;

function checkPlaceholders(path: string, found: readonly string[], allowed: readonly string[], issues: AiIssue[]): void {
  const unknown = [...new Set(found.filter((item) => !allowed.includes(item)))];
  if (unknown.length > 0) {
    issues.push(issue("PLACEHOLDER_NOT_ALLOWED", path, `${path} có chỗ trống không được dùng: ${unknown.join(", ")}. Chỉ dùng ${allowed.join(", ")}.`));
  }
}

function checkOptional(name: string, expected: boolean, found: readonly string[], codePrefix: string, issues: AiIssue[]): void {
  const times = count(found, name);
  if (expected && times !== 1) {
    issues.push(issue(`${codePrefix}_MISSING`, "offer_vi", `offer_vi phải có ${name} đúng một lần.`));
  } else if (!expected && times > 0) {
    issues.push(issue(`${codePrefix}_NOT_ALLOWED`, "offer_vi", `offer_vi không được có ${name} vì sản phẩm không có nội dung này.`));
  }
}

/**
 * Digits, shipping fees and money are banned in both messages. The offer carries only placeholders; the intro may also name a number
 * the operator confirmed (`allowed`), never a percentage, never money (amend 2026-12-11).
 */
function checkWording(path: string, text: string, issues: AiIssue[], allowed: readonly string[] = [], figures: readonly string[] = []): void {
  const normalised = normaliseDigits(text);
  const bare = path === "intro_vi" ? stripFigures(stripPlaceholders(normalised), figures) : stripPlaceholders(normalised);
  const allowedTokens = new Set(allowed.flatMap((source) => numberTokens(source)));
  const stray = path === "intro_vi" ? numberTokens(bare).filter((token) => !allowedTokens.has(token)) : NUMBER.test(bare) ? ["·"] : [];
  const percent = /%|phần\s*trăm/iu.test(bare) && NUMBER.test(bare);
  if (stray.length > 0 || percent) {
    const shown = stray.filter((token) => token !== "·");
    const message = percent && shown.length === 0 ? "có phần trăm" : shown.length > 0 ? `có số ${shown.join(", ")} không được phép` : "có chữ số";
    issues.push(issue("DIGIT_IN_QUICK_REPLY", path, `${path} ${message} (kể cả chữ số in đậm, toàn độ rộng hay chữ số Khmer); giá và số chỉ nằm trong chỗ trống hoặc số đã xác nhận.`));
  }
  if (SHIPPING_FEE_PATTERN.test(normalised)) {
    issues.push(issue("SHIPPING_MENTIONED", path, `${path} nhắc phí giao hàng hoặc miễn phí giao hàng; nhân viên tự tính phí giao hàng.`));
  }
  const money = findMoney(normalised);
  if (money) {
    issues.push(issue("MONEY_IN_TEXT", path, `${path} có số tiền hoặc ký hiệu tiền tệ ("${money}"); giá chỉ nằm trong ${PLACEHOLDER_PRICE}.`));
  }
}

/** Checks an AI "quick_replies" output (docs/contracts/ai_calls.md, section 5). */
export function validateQuickReplies(payload: unknown, context: QuickRepliesContext = {}): AiIssue[] {
  if (!isPlainObject(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  const issues: AiIssue[] = [];
  if (!isText(payload.intro_vi)) {
    issues.push(issue("INTRO_INVALID", "intro_vi", "intro_vi phải là chữ không rỗng."));
  } else {
    const found = placeholdersIn(payload.intro_vi);
    if (count(found, PANCAKE_FULL_NAME) !== 1) {
      issues.push(issue("FULL_NAME_COUNT", "intro_vi", `intro_vi phải có ${PANCAKE_FULL_NAME} đúng một lần.`));
    }
    checkPlaceholders("intro_vi", found, INTRO_PLACEHOLDERS, issues);
    checkWording("intro_vi", payload.intro_vi, issues, context.allowed_numbers, context.allowed_figures);
    if (!INSPECTION_PATTERN.test(normaliseDigits(payload.intro_vi))) {
      issues.push(issue("INSPECTION_MISSING", "intro_vi", "intro_vi phải nói khách được kiểm hàng trước khi thanh toán (có cụm \"kiểm hàng\" hoặc \"kiểm tra hàng\")."));
    }
  }
  if (!isText(payload.offer_vi)) {
    issues.push(issue("OFFER_INVALID", "offer_vi", "offer_vi phải là chữ không rỗng."));
  } else {
    const found = placeholdersIn(payload.offer_vi);
    if (count(found, PLACEHOLDER_PRICE) !== 1) {
      issues.push(issue("PRICE_PLACEHOLDER_COUNT", "offer_vi", `offer_vi phải có ${PLACEHOLDER_PRICE} đúng một lần (một giá duy nhất).`));
    }
    checkOptional(PLACEHOLDER_PROMO, context.has_promo === true, found, "PROMO_PLACEHOLDER", issues);
    checkPlaceholders("offer_vi", found, OFFER_PLACEHOLDERS, issues);
    checkWording("offer_vi", payload.offer_vi, issues);
    if (DISCOUNT_WORDING_PATTERN.test(normaliseDigits(payload.offer_vi))) {
      issues.push(issue("DISCOUNT_WORDING", "offer_vi", "offer_vi không được dùng \"chỉ còn\" hay \"tiết kiệm\": chỉ có một giá, hãy viết \"giá chỉ {PRICE}\"."));
    }
  }
  return issues;
}
