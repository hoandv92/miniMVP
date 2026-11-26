import { khmerScriptProblem, vietnameseWords } from "../khmer-check.js";
import { PANCAKE_VARIABLES, TEMPLATE_PLACEHOLDERS, placeholdersIn } from "../templates.js";
import { type AiIssue, isPlainObject, issue } from "./common.js";

export type SourceField = "post_vi" | "intro_vi" | "offer_vi" | "promo_vi";

export interface TranslationContext {
  /** The Vietnamese texts sent to translate_khmer (same values as the prompt variables); placeholders are compared per field. */
  source_vi?: Partial<Record<SourceField, string>>;
  /** The product has a promo: promo_km must be a non-empty text, otherwise an empty string. Missing means false. */
  has_promo?: boolean;
}

/** Each Khmer field and the Vietnamese field it translates. */
export const TRANSLATION_FIELDS: readonly (readonly [string, SourceField])[] = [
  ["post_km", "post_vi"],
  ["intro_km", "intro_vi"],
  ["offer_km", "offer_vi"],
  ["promo_km", "promo_vi"],
];
const PROMO_FIELD = "promo_km";
const KNOWN_PLACEHOLDERS: readonly string[] = [...PANCAKE_VARIABLES, ...TEMPLATE_PLACEHOLDERS];

/** Items of `from` not matched one-for-one in `against` (multiset difference). */
function difference(from: readonly string[], against: readonly string[]): string[] {
  const rest = [...against];
  return from.filter((item) => {
    const index = rest.indexOf(item);
    if (index === -1) return true;
    rest.splice(index, 1);
    return false;
  });
}

function checkPlaceholders(path: string, text: string, source: string | undefined, issues: AiIssue[]): void {
  const found = placeholdersIn(text);
  if (source === undefined) {
    const unknown = [...new Set(found.filter((item) => !KNOWN_PLACEHOLDERS.includes(item)))];
    if (unknown.length > 0) {
      issues.push(issue("PLACEHOLDER_NOT_ALLOWED", path, `${path} có chỗ trống lạ: ${unknown.join(", ")}.`));
    }
    return;
  }
  const expected = placeholdersIn(source);
  const missing = difference(expected, found);
  const extra = difference(found, expected);
  if (missing.length > 0 || extra.length > 0) {
    const parts = [missing.length > 0 ? `thiếu ${missing.join(", ")}` : "", extra.length > 0 ? `thừa ${extra.join(", ")}` : ""].filter((part) => part !== "");
    issues.push(issue("PLACEHOLDER_MISMATCH", path, `${path} phải giữ nguyên đúng các chỗ trống của bản tiếng Việt (${parts.join("; ")}).`));
  }
  // A forbidden placeholder copied from the source (e.g. {SHOP} or {POLICY}, amend 2026-11-25) is still refused, once.
  const copied = [...new Set(found.filter((item) => !KNOWN_PLACEHOLDERS.includes(item) && !extra.includes(item)))];
  if (copied.length > 0) {
    issues.push(issue("PLACEHOLDER_NOT_ALLOWED", path, `${path} có chỗ trống không được dùng: ${copied.join(", ")}.`));
  }
}

/** Checks an AI "translation" output (docs/contracts/ai_calls.md, section 6). Numbers and the SKU suffix are checked after filling by `/logic/check-khmer`. */
export function validateTranslation(payload: unknown, context: TranslationContext = {}): AiIssue[] {
  if (!isPlainObject(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  const issues: AiIssue[] = [];
  const hasPromo = context.has_promo === true;
  for (const [field, sourceField] of TRANSLATION_FIELDS) {
    const value = payload[field];
    const optional = field === PROMO_FIELD;
    if (typeof value !== "string" || (!optional && value.trim() === "")) {
      issues.push(issue("FIELD_INVALID", field, optional ? `${field} phải là chữ (rỗng khi không có khuyến mãi).` : `${field} phải là chữ không rỗng.`));
      continue;
    }
    const script = khmerScriptProblem(value);
    if (script?.kind === "WRONG_SCRIPT") {
      issues.push(issue("WRONG_SCRIPT", field, `${field} viết bằng ${script.script_vi}, không phải chữ Khmer. Viết lại bằng tiếng Khmer (ភាសាខ្មែរ).`));
    } else if (script?.kind === "NO_KHMER") {
      issues.push(issue("NO_KHMER", field, `${field} không có chữ Khmer nào. Viết lại bằng tiếng Khmer (ភាសាខ្មែរ).`));
    }
    const vietnamese = vietnameseWords(value);
    if (vietnamese.length > 0) {
      issues.push(issue("VIETNAMESE_LEFT", field, `${field} còn chữ tiếng Việt: ${vietnamese.join(" ")}.`));
    }
    const source = context.source_vi ? (context.source_vi[sourceField] ?? "") : undefined;
    checkPlaceholders(field, value, source, issues);
    if (optional && hasPromo && value.trim() === "") {
      issues.push(issue("PROMO_KM_MISSING", field, `${field} phải là bản dịch đoạn khuyến mãi, không được rỗng.`));
    } else if (optional && !hasPromo && value.trim() !== "") {
      issues.push(issue("PROMO_KM_NOT_ALLOWED", field, `${field} phải là chuỗi rỗng vì sản phẩm không có khuyến mãi.`));
    }
  }
  return issues;
}
