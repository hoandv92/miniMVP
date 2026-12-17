import { type AiIssue, AGE_CEILING, AGE_FLOOR, GENDERS, SCALE_ANCHOR_FIELD, validateBrief } from "./ai-schemas/brief.js";

export type BriefSource = "user" | "ai";
export interface BriefItem {
  value: string | number | boolean | string[];
  source: BriefSource;
}

export interface MergeBriefInput {
  /** Fields parsed from product_info.txt (the most authoritative source). */
  product_info?: Record<string, unknown>;
  /** The AI's brief, already checked with validate-ai. */
  ai_suggestion: unknown;
  /** Fields typed on Telegram (`key: value`), all text. */
  user_edits?: Record<string, string>;
  source_files?: readonly string[];
  categories?: readonly string[];
  /** The operator pressed Xác nhận on the table that listed `image_facts`: the facts count as written by the operator (INT-5). */
  confirm_image_facts?: boolean;
}

export interface MergeBriefResult {
  brief: Record<string, BriefItem>;
  errors: AiIssue[];
}

type FieldKind = "text" | "list" | "points" | "facts" | "gender" | "age" | "flag";

/** Brief fields a person may set, and how their text is read. `reference_images` is the AI's choice from real files only. */
const EDITABLE_FIELDS: Record<string, FieldKind> = {
  name: "text",
  category: "text",
  colors: "list",
  sizes: "list",
  gender: "gender",
  age_min: "age",
  age_max: "age",
  selling_points: "points",
  material: "text",
  shape: "text",
  fragile_details: "points",
  image_facts: "facts",
  size_sensitive: "flag",
};
const AI_ONLY_FIELDS = ["reference_images", "analysis_images", "image_fact_sources", SCALE_ANCHOR_FIELD] as const;
const IMAGE_FACTS_KEY = "image_facts";
const IMAGE_FACT_SOURCES_KEY = "image_fact_sources";
const BRIEF_FIELDS = [...Object.keys(EDITABLE_FIELDS), ...AI_ONLY_FIELDS];
/** Facts that only come from product_info.txt; they are copied into the brief with source `user`. */
const PRODUCT_FACTS = ["fanpages", "sell_price_usd", "promo", "restock", "budget_vnd", "ad_age_min", "ad_age_max", "ad_gender"] as const;

const LIST_SEPARATOR = /[,;\n]+/;
/** Selling points and fragile details are sentences with commas inside, so a pipe separates them; without a pipe the old separators apply (INT-2, amend 2026-12-12). */
const POINT_SEPARATOR = /\s*\|\s*/;
/** Facts keep their commas ("14,5 x 10,5 cm"), so only `;` and a new line separate them. */
const FACT_SEPARATOR = /[;\n]+/;
const INTEGER_PATTERN = /^\d+$/;
/** Vietnamese words people type for the gender enum. */
const GENDER_WORDS: Record<string, (typeof GENDERS)[number]> = {
  all: "all",
  "tất cả": "all",
  nam: "male",
  male: "male",
  nữ: "female",
  nu: "female",
  female: "female",
};

function issue(code: string, path: string, message_vi: string, action_vi: string): AiIssue {
  return { code, path, message_vi, action_vi };
}

/** Words people type for a yes/no field (spec FMS-1), compared in lower case. */
const YES_WORDS = new Set(["yes", "y", "có", "co", "true", "1"]);
const NO_WORDS = new Set(["no", "n", "không", "khong", "false", "0"]);

type Coerced = { ok: true; value: string | number | boolean | string[] } | { ok: false; error: AiIssue };

function coerce(key: string, kind: FieldKind, raw: unknown): Coerced {
  const text = Array.isArray(raw) ? raw.join(", ") : String(raw).trim();
  if (kind === "list" || kind === "points") {
    const separator = kind === "points" && text.includes("|") ? POINT_SEPARATOR : LIST_SEPARATOR;
    return { ok: true, value: Array.isArray(raw) ? raw.map(String) : text.split(separator).map((part) => part.trim()).filter((part) => part !== "") };
  }
  if (kind === "facts") {
    return { ok: true, value: Array.isArray(raw) ? raw.map(String) : text.split(FACT_SEPARATOR).map((part) => part.trim()).filter((part) => part !== "") };
  }
  if (kind === "gender") {
    const gender = GENDER_WORDS[text.toLowerCase()];
    return gender ? { ok: true, value: gender } : { ok: false, error: issue("GENDER_INVALID", key, `gender "${text}" không hiểu được.`, "Ghi gender: all, nam hoặc nữ.") };
  }
  if (kind === "flag") {
    const word = text.toLowerCase();
    if (YES_WORDS.has(word)) return { ok: true, value: true };
    if (NO_WORDS.has(word)) return { ok: true, value: false };
    return { ok: false, error: issue("SIZE_SENSITIVE_INVALID", key, `${key} "${text}" không hiểu được (cần có hoặc không).`, `Ghi ${key}: yes hoặc ${key}: no.`) };
  }
  if (kind === "age") {
    if (!INTEGER_PATTERN.test(text) || Number(text) < AGE_FLOOR || Number(text) > AGE_CEILING) {
      return { ok: false, error: issue("AGE_INVALID", key, `${key} "${text}" không phải số nguyên trong khoảng ${AGE_FLOOR}–${AGE_CEILING}.`, `Ghi ${key}: <số tuổi>, ví dụ ${key}: 25.`) };
    }
    return { ok: true, value: Number(text) };
  }
  return { ok: true, value: text };
}

/**
 * Merges the three sources of the brief: product_info > user_edits > AI. Every item records `source` (`user` or `ai`).
 * Any error means no brief at all: the caller asks again. The merged values are validated like an AI brief.
 */
export function mergeBrief(input: MergeBriefInput): MergeBriefResult {
  const errors: AiIssue[] = [];
  const ai = typeof input.ai_suggestion === "object" && input.ai_suggestion !== null && !Array.isArray(input.ai_suggestion) ? (input.ai_suggestion as Record<string, unknown>) : {};
  const edits = input.user_edits ?? {};
  const info = input.product_info ?? {};

  for (const key of Object.keys(edits)) {
    if (!(key in EDITABLE_FIELDS)) {
      errors.push(
        issue("EDIT_FIELD_UNKNOWN", key, `Mục "${key}" không sửa được trong thông tin sản phẩm.`, `Chỉ sửa các mục: ${Object.keys(EDITABLE_FIELDS).join(", ")} (giá, khuyến mãi, ngân sách, fanpage chỉ sửa trong product_info.txt).`),
      );
    }
  }

  const brief: Record<string, BriefItem> = {};
  const plain: Record<string, unknown> = {};
  for (const key of BRIEF_FIELDS) {
    const kind = EDITABLE_FIELDS[key];
    const fromInfo = kind && info[key] !== undefined ? info[key] : undefined;
    const fromEdit = kind && key in edits ? edits[key] : undefined;
    if (key === IMAGE_FACT_SOURCES_KEY && (IMAGE_FACTS_KEY in edits || info[IMAGE_FACTS_KEY] !== undefined)) {
      continue; // the photo names belong to the AI's sentences; once the operator retyped them they no longer match
    }
    const confirmed = key === IMAGE_FACTS_KEY && input.confirm_image_facts === true;
    const chosen: { raw: unknown; source: BriefSource } =
      fromInfo !== undefined ? { raw: fromInfo, source: "user" } : fromEdit !== undefined ? { raw: fromEdit, source: "user" } : { raw: ai[key], source: confirmed && ai[key] !== undefined ? "user" : "ai" };
    if (chosen.raw === undefined) {
      continue;
    }
    if (kind && chosen.source === "user") {
      const coerced = coerce(key, kind, chosen.raw);
      if (!coerced.ok) {
        errors.push(coerced.error);
        continue;
      }
      brief[key] = { value: coerced.value, source: "user" };
      plain[key] = coerced.value;
    } else {
      brief[key] = { value: chosen.raw as BriefItem["value"], source: chosen.source };
      plain[key] = chosen.raw;
    }
  }

  if (errors.length === 0) {
    errors.push(...validateBrief(plain, { source_files: input.source_files, categories: input.categories }));
  }
  if (errors.length > 0) {
    return { brief: {}, errors };
  }
  for (const key of PRODUCT_FACTS) {
    if (info[key] !== undefined) {
      brief[key] = { value: info[key] as BriefItem["value"], source: "user" };
    }
  }
  return { brief, errors };
}
