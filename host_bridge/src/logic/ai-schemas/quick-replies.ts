import { findMoney, normaliseDigits } from "../post-check.js";
import { PANCAKE_FULL_NAME, PLACEHOLDER_POLICY, PLACEHOLDER_PRICE, PLACEHOLDER_PROMO, placeholdersIn, stripPlaceholders } from "../templates.js";
import { type AiIssue, isPlainObject, isText, issue } from "./common.js";

export interface QuickRepliesContext {
  /** The fanpage has a policy (`policy_vi` not empty): offer_vi must hold {POLICY}. Missing means false. */
  has_policy?: boolean;
  /** The product has a promo: offer_vi must hold {PROMO}. Missing means false. */
  has_promo?: boolean;
}

/** No shop name and no SKU in the quick replies (TXT-2, amend 2026-11-25). */
export const INTRO_PLACEHOLDERS: readonly string[] = [PANCAKE_FULL_NAME];
export const OFFER_PLACEHOLDERS: readonly string[] = [PLACEHOLDER_POLICY, PLACEHOLDER_PROMO, PLACEHOLDER_PRICE];
/** Shipping fees are worked out by the staff, never written in /SKU (TXT-2, amend 2026-11-25). */
export const SHIPPING_FEE_PATTERN =
  /ph[íi]\s*(giao|v[ậa]n\s*chuy[ểe]n|ship)|free\s*-?\s*ship|mi[ễe]n\s*(ph[íi]\s*)?(giao|v[ậa]n\s*chuy[ểe]n|ship)|(giao\s*h[àa]ng|v[ậa]n\s*chuy[ểe]n|ship)\s*(mi[ễe]n\s*ph[íi]|free)|bao\s*ship/iu;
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
    issues.push(issue(`${codePrefix}_NOT_ALLOWED`, "offer_vi", `offer_vi không được có ${name} vì sản phẩm hoặc fanpage không có nội dung này.`));
  }
}

/** Digits, shipping fees and money are banned in both messages; only placeholders carry numbers. */
function checkWording(path: string, text: string, issues: AiIssue[]): void {
  const normalised = normaliseDigits(text);
  if (NUMBER.test(stripPlaceholders(normalised))) {
    issues.push(issue("DIGIT_IN_QUICK_REPLY", path, `${path} có chữ số (kể cả chữ số in đậm, toàn độ rộng hay chữ số Khmer); giá và số chỉ nằm trong chỗ trống.`));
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
    checkWording("intro_vi", payload.intro_vi, issues);
  }
  if (!isText(payload.offer_vi)) {
    issues.push(issue("OFFER_INVALID", "offer_vi", "offer_vi phải là chữ không rỗng."));
  } else {
    const found = placeholdersIn(payload.offer_vi);
    if (count(found, PLACEHOLDER_PRICE) !== 1) {
      issues.push(issue("PRICE_PLACEHOLDER_COUNT", "offer_vi", `offer_vi phải có ${PLACEHOLDER_PRICE} đúng một lần (một giá duy nhất).`));
    }
    checkOptional(PLACEHOLDER_POLICY, context.has_policy === true, found, "POLICY_PLACEHOLDER", issues);
    checkOptional(PLACEHOLDER_PROMO, context.has_promo === true, found, "PROMO_PLACEHOLDER", issues);
    checkPlaceholders("offer_vi", found, OFFER_PLACEHOLDERS, issues);
    checkWording("offer_vi", payload.offer_vi, issues);
  }
  return issues;
}
