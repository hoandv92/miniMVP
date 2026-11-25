import type { LogicIssue } from "./issue.js";
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";

/** Placeholders the AI writes and code fills (TXT-2, docs/contracts/ai_calls.md sections 5 and 6). */
export const PLACEHOLDER_PRICE = "{PRICE}";
export const PLACEHOLDER_PROMO = "{PROMO}";
export const PLACEHOLDER_POLICY = "{POLICY}";
/** No shop name in posts or quick replies (amend 2026-11-25): there is no {SHOP} placeholder. */
export const TEMPLATE_PLACEHOLDERS: readonly string[] = [PLACEHOLDER_PRICE, PLACEHOLDER_PROMO, PLACEHOLDER_POLICY];
/** Pancake fills this variable with the customer's name when the staff sends the reply; code never touches it. */
export const PANCAKE_FULL_NAME = "#{FULL_NAME}";
export const PANCAKE_VARIABLES: readonly string[] = [PANCAKE_FULL_NAME];
/** The one price of a SKU is shown as `$29` (TXT-2, amend 2026-11-25). */
export const PRICE_CURRENCY_SYMBOL = "$";

const PRICE_PATTERN = /^\d+(\.\d+)?$/;
/** `{NAME}` or `#{NAME}`, also written with full-width braces or hash (NFKC folds them to ASCII). */
const PLACEHOLDER_PATTERN = /[#＃]?[{｛][^{}｛｝]*[}｝]/gu;

/** Every placeholder of the text in reading order, NFKC-normalised (`｛PRICE｝` gives `{PRICE}`). */
export function placeholdersIn(text: string): string[] {
  return (text.match(PLACEHOLDER_PATTERN) ?? []).map((match) => match.normalize("NFKC"));
}

/** The text with every placeholder replaced by a space. */
export function stripPlaceholders(text: string): string {
  return text.replace(PLACEHOLDER_PATTERN, " ");
}

/** `$29` for 29, "29" or "29.0"; `$29.5` for "29.50" (never rounded). Null unless a positive plain decimal number. */
export function formatPrice(value: unknown): string | null {
  const text = typeof value === "number" ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!PRICE_PATTERN.test(text)) return null;
  const amount = Number(text);
  const canonical = String(amount);
  if (!Number.isFinite(amount) || amount <= 0 || !PRICE_PATTERN.test(canonical)) return null;
  return `${PRICE_CURRENCY_SYMBOL}${canonical}`;
}

export interface TemplateValues {
  /** `sell_price_usd` of product_info.txt. */
  PRICE: unknown;
  /** The promo text; only sent when the product has one. */
  PROMO?: string | null;
  /** The fanpage policy (`policy_vi` / `policy_km` of fanpages.json); only sent when the fanpage has one. */
  POLICY?: string | null;
}

export interface FillTemplatesInput {
  texts: Record<string, string>;
  values: TemplateValues;
}

export interface UnfilledPlaceholder {
  /** Key of the text in `texts`. */
  text: string;
  placeholder: string;
}

export interface FillTemplatesResult {
  ok: boolean;
  filled: Record<string, string>;
  unfilled_placeholders: UnfilledPlaceholder[];
  errors: LogicIssue[];
}

function optionalValue(value: string | null | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Fills {PRICE}, {PROMO} and {POLICY}; keeps #{FULL_NAME}; reports every other placeholder left in a text ({SHOP} included). */
export function fillTemplates(input: FillTemplatesInput): FillTemplatesResult {
  const price = formatPrice(input.values.PRICE);
  if (price === null) {
    const error: LogicIssue = {
      code: "PRICE_INVALID",
      message_vi: `Giá "${String(input.values.PRICE)}" không phải số dương.`,
      action_vi: "Sửa sell_price_usd trong product_info.txt thành giá bán bằng USD, ví dụ sell_price_usd: 29.",
    };
    return { ok: false, filled: {}, unfilled_placeholders: [], errors: [error] };
  }
  const errors: LogicIssue[] = [];

  const values = new Map<string, string | undefined>([
    [PLACEHOLDER_PRICE, price],
    [PLACEHOLDER_PROMO, optionalValue(input.values.PROMO)],
    [PLACEHOLDER_POLICY, optionalValue(input.values.POLICY)],
  ]);
  const filled: Record<string, string> = {};
  const unfilled: UnfilledPlaceholder[] = [];
  const seen = new Set<string>();
  for (const [key, text] of Object.entries(input.texts)) {
    filled[key] = text.replace(PLACEHOLDER_PATTERN, (match) => {
      const name = match.normalize("NFKC");
      if (PANCAKE_VARIABLES.includes(name)) return name;
      const value = values.get(name);
      if (value !== undefined) return value;
      const seenKey = `${key}\u0000${match}`;
      if (!seen.has(seenKey)) {
        seen.add(seenKey);
        unfilled.push({ text: key, placeholder: match });
      }
      return match;
    });
  }

  if (unfilled.length > 0) {
    const list = unfilled.map((item) => `${item.text}: ${item.placeholder}`).join(", ");
    errors.push({
      code: "PLACEHOLDER_UNFILLED",
      message_vi: `Còn chỗ trống chưa điền được: ${list}.`,
      action_vi: "{PROMO} cần promo trong product_info.txt, {POLICY} cần cam kết của fanpage trong fanpages.json; chỗ trống lạ là AI viết sai, gọi lại AI để viết lại tin.",
    });
  }
  return { ok: errors.length === 0, filled, unfilled_placeholders: unfilled, errors };
}

export interface AppendSkuOptions {
  /** Regular expression source from `settings.sku_pattern`; defaults to `^[A-Z][A-Z0-9]{2,15}$`. */
  skuPattern?: string;
}

export interface AppendSkuResult {
  ok: boolean;
  /** The post ending with a blank line and `(SKU)`; empty on error. */
  text: string;
  errors: LogicIssue[];
}

/**
 * Ends a fanpage post (Vietnamese or Khmer) with `(SKU)` after the checks and after translation (TXT-1, KM-1, amend 2026-11-25).
 * Idempotent: a text already ending with the same `(SKU)` is only trimmed. Throws on an invalid `skuPattern` (the route answers 400 first).
 */
export function appendSku(text: string, sku: string, options: AppendSkuOptions = {}): AppendSkuResult {
  const pattern = options.skuPattern ?? DEFAULT_SKU_PATTERN_SOURCE;
  if (!new RegExp(pattern).test(sku)) {
    return {
      ok: false,
      text: "",
      errors: [{ code: "SKU_INVALID", message_vi: `SKU "${sku}" không khớp mẫu ${pattern}.`, action_vi: "Gửi đúng mã SKU của hàng skus (chữ in hoa và số, ví dụ GF393)." }],
    };
  }
  const body = text.trimEnd();
  if (body.trim() === "") {
    return { ok: false, text: "", errors: [{ code: "TEXT_EMPTY", message_vi: "Bài cần gắn mã SKU đang trống.", action_vi: "Gửi bài đã chọn (đã kiểm hoặc đã dịch) rồi gắn mã SKU." }] };
  }
  const suffix = `(${sku})`;
  return { ok: true, text: body.endsWith(suffix) ? body : `${body}\n\n${suffix}`, errors: [] };
}
