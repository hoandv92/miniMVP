/**
 * Khmer translation rules (KM-1, P4 Task 11; LOGIC-1, decision 0008): input of the khmer_translation workflow, the per-fanpage
 * bodies of fill-templates / append-sku / check-khmer, and the verdict that decides whether any file is written. Pure; n8n only
 * reshapes data and calls these through POST /logic/...
 */
import { type ContentError, skuFanpages, userBriefTexts } from "./content-flow.js";
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";
import type { LogicIssue } from "./issue.js";
import { itemValue } from "./round-context.js";
import { formatPrice } from "./templates.js";

/** khmer_translation only starts on a SKU in this status (content_writing and /retry put it there). */
export const TRANSLATING_STATUS = "translating";
/** Status after a passing translation; the video check of P5 (VID-1) moves it to `ready`. */
export const KHMER_DONE_STATUS = "waiting_video";

const CONTENT_DIR = "03_content";
/** The approved Vietnamese texts content_writing saved, still holding their placeholders. */
export const KHMER_SOURCE_FILES = {
  post_vi: `${CONTENT_DIR}/post_vi.txt`,
  intro_vi: `${CONTENT_DIR}/quick_reply_1_vi.txt`,
  offer_vi: `${CONTENT_DIR}/quick_reply_2_vi.txt`,
} as const;
/** Final Khmer texts and their file names (spec tree, docs/specs/mini-mvp-detail.md). */
const KHMER_FILE_NAMES: readonly (readonly [TextKey, string])[] = [
  ["post_km", "post_km.txt"],
  ["intro_km", "quick_reply_1_km.txt"],
  ["offer_km", "quick_reply_2_km.txt"],
];
export const CHECKS_FILE_PATH = `${CONTENT_DIR}/checks.json`;
/** Fanpage keys become folder names when a SKU has several fanpages (snake_case, docs/specs/mini-mvp-detail.md naming rule). */
const FANPAGE_KEY_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const JSON_INDENT = 2;

type Row = Record<string, unknown>;
type TextKey = "post_km" | "intro_km" | "offer_km";

const text = (value: unknown): string => String(value ?? "").trim();
const failure = (code: string, message_vi: string, action_vi = ""): { ok: false; error: ContentError } => ({ ok: false, error: { code, message_vi, action_vi } });

// --------------------------------------------------------------------------------------------------------------- input

export interface KhmerInput {
  sku: unknown;
  settings: Row;
  /** The SKU's row of `skus`, or null when there is none. */
  sku_row: Row | null;
  /** Parsed `01_analysis/brief.json` (intake copies sell_price_usd and promo of product_info.txt into it), or null. */
  brief: Row | null;
  /** Raw text of sop/fanpages.json. */
  fanpages_json_text: string;
}

/** A fanpage of the SKU; fields of sop/fanpages.json are not used (no policy, amend 2026-11-25). */
export interface KhmerFanpage {
  fanpage: string;
}

export interface KhmerConfig {
  sku: string;
  sku_pattern: string;
  chat_id: string;
  text_model: string;
  fanpages: KhmerFanpage[];
  /** `sell_price_usd` as stored in the brief. */
  price: unknown;
  /** The price as written in the texts, e.g. `$29`. */
  price_text: string;
  /** The promo paragraph of product_info.txt, or "" when there is none; the only source of allowed numbers. */
  promo_vi: string;
  /** Texts of the brief fields a person wrote: their numbers may stay in the translated post (TXT-1, amend 2026-11-25). */
  user_numbers: string[];
  has_promo: boolean;
  source_files: typeof KHMER_SOURCE_FILES;
}

export type KhmerInputResult = { ok: true; config: KhmerConfig } | { ok: false; error: ContentError };

/** Checks a khmer_translation start: SKU, row and status, chat, model, fanpages, price and promo. */
export function checkKhmerInput(input: KhmerInput): KhmerInputResult {
  const { settings } = input;
  const sku = text(input.sku).toUpperCase();
  const sku_pattern = text(settings.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE;
  if (!new RegExp(sku_pattern).test(sku)) {
    return failure("SKU_PATTERN", `SKU "${sku}" không khớp mẫu ${sku_pattern}.`);
  }
  const tag = `[sku=${sku}] `;
  const row = input.sku_row;
  if (!row) {
    return failure("SKU_NOT_FOUND", `${tag}Không thấy SKU ${sku} trong bảng skus.`);
  }
  const status = text(row.status);
  if (status !== TRANSLATING_STATUS) {
    // No [sku=...] tag: a call on a SKU in another status must not block a healthy row.
    return failure("STATUS_NOT_TRANSLATING", `SKU ${sku} đang ở trạng thái ${status || "không rõ"}, chỉ dịch Khmer khi trạng thái là ${TRANSLATING_STATUS}.`);
  }
  const chat_id = text(settings.telegram_chat_id);
  if (chat_id === "") {
    return failure("CHAT_MISSING", `${tag}Thiếu settings.telegram_chat_id trong bảng settings của n8n.`);
  }
  const text_model = text(settings.gemini_model_text);
  if (text_model === "") {
    return failure("TEXT_MODEL_MISSING", `${tag}Thiếu settings.gemini_model_text trong bảng settings của n8n.`);
  }
  const resolved = skuFanpages(row, input.fanpages_json_text, sku);
  if (!resolved.ok) {
    return resolved;
  }
  const keys = [...new Set(resolved.fanpages)];
  const badKeys = keys.filter((key) => !FANPAGE_KEY_PATTERN.test(key));
  if (badKeys.length > 0) {
    return failure(
      "FANPAGE_KEY_INVALID",
      `${tag}Mã fanpage ${badKeys.join(", ")} không dùng làm tên thư mục được.`,
      "Đặt mã fanpage trong sop/fanpages.json và product_info.txt bằng chữ thường, số và gạch dưới, ví dụ golden_home.",
    );
  }

  const brief = input.brief;
  if (brief === null || typeof brief !== "object" || Array.isArray(brief)) {
    return failure("BRIEF_MISSING", `${tag}Không đọc được 01_analysis/brief.json.`, `Xác nhận lại thông tin SKU (/retry ${sku} ở bước intake) để có brief.json.`);
  }
  const price = itemValue(brief.sell_price_usd);
  const price_text = formatPrice(price);
  if (price_text === null) {
    return failure("PRICE_INVALID", `${tag}Giá sell_price_usd "${String(price ?? "")}" trong 01_analysis/brief.json không phải số dương.`, `Sửa sell_price_usd trong product_info.txt rồi xác nhận lại thông tin SKU ${sku}.`);
  }
  const promo_vi = text(itemValue(brief.promo));

  return {
    ok: true,
    config: {
      sku,
      sku_pattern,
      chat_id,
      text_model,
      fanpages: keys.map((fanpage) => ({ fanpage })),
      price,
      price_text,
      promo_vi,
      user_numbers: userBriefTexts(brief as Record<string, unknown>),
      has_promo: promo_vi !== "",
      source_files: KHMER_SOURCE_FILES,
    },
  };
}

// ---------------------------------------------------------------------------------------------------- per-fanpage bodies

export interface KhmerTranslation {
  post_km: string;
  intro_km: string;
  offer_km: string;
  promo_km: string;
}

/** Gemini sometimes ends Khmer lines with the CJK full stop; the Khmer one is "។" (amend 2026-11-25, câu hook). */
export const CJK_FULL_STOP = "。";
export const KHMER_FULL_STOP = "។";
const khmerStops = (value: string): string => value.split(CJK_FULL_STOP).join(KHMER_FULL_STOP);

export interface KhmerFanpageInputsInput {
  sku: string;
  sku_pattern?: string;
  /** The validated AI reply (schema `translation`), placeholders still in place. */
  translation: KhmerTranslation;
  fanpages: readonly KhmerFanpage[];
  /** `sell_price_usd`. */
  price: unknown;
  /** The Vietnamese promo paragraph of product_info.txt (brief.json), or "". */
  promo_vi?: string | null;
  /** The approved Vietnamese post: the Khmer post keeps its lines. */
  post_vi?: string | null;
  /** Texts of the brief fields a person wrote (`KhmerConfig.user_numbers`). */
  user_numbers?: readonly string[] | null;
  has_promo: boolean;
}

export interface KhmerFanpageItem {
  fanpage: string;
  /** Body of POST /logic/fill-templates. */
  fill_body: { texts: Record<TextKey, string>; values: { PRICE: unknown; PROMO?: string } };
  /** Fields of POST /logic/append-sku besides `text` (the filled post_km). */
  append_base: { sku: string; sku_pattern: string };
  /** Fields of POST /logic/check-khmer besides `texts`. */
  check_base: { sku: string; price: unknown; allowed_numbers: string[]; post_vi: string };
  /** The translated promo; checked with the other texts (its numbers must come from the Vietnamese promo). */
  promo_km: string;
}

/**
 * One translation, filled per fanpage (KM-1): {PRICE} is always the one price, {PROMO} the translated promo only when the product
 * has one. There is no policy (amend 2026-11-25): a {POLICY} left by the AI is never filled, so every fanpage fails.
 * Allowed numbers are the Vietnamese promo, never the AI's promo_km.
 */
export function khmerFanpageInputs(input: KhmerFanpageInputsInput): { items: KhmerFanpageItem[] } {
  const promo_vi = text(input.promo_vi);
  const promo_km = input.has_promo ? khmerStops(input.translation.promo_km.trim()) : "";
  const texts = { post_km: khmerStops(input.translation.post_km), intro_km: khmerStops(input.translation.intro_km), offer_km: khmerStops(input.translation.offer_km) };
  const allowed_numbers = [...(promo_vi === "" ? [] : [promo_vi]), ...(input.user_numbers ?? [])];
  const items = input.fanpages.map((page): KhmerFanpageItem => {
    const values: KhmerFanpageItem["fill_body"]["values"] = { PRICE: input.price };
    if (promo_km !== "") values.PROMO = promo_km;
    return {
      fanpage: page.fanpage,
      fill_body: { texts, values },
      append_base: { sku: input.sku, sku_pattern: text(input.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE },
      check_base: { sku: input.sku, price: input.price, allowed_numbers, post_vi: text(input.post_vi) },
      promo_km,
    };
  });
  return { items };
}

// ------------------------------------------------------------------------------------------------------------- verdict

interface StepIssue extends Partial<LogicIssue> {
  code: string;
  text?: string;
}

export interface KhmerFanpageResult {
  fanpage: string;
  /** Answer of /logic/fill-templates. */
  fill: { ok: boolean; filled?: Record<string, string>; errors?: StepIssue[] };
  /** Answer of /logic/append-sku for the filled post_km. */
  append: { ok: boolean; text?: string; errors?: StepIssue[] };
  /** Answer of /logic/check-khmer for the final texts. */
  check: { ok: boolean; errors?: StepIssue[] };
}

export interface KhmerCheckError {
  step: "fill_templates" | "append_sku" | "check_khmer" | "workflow";
  code: string;
  /** Key of the text concerned (post_km, intro_km, offer_km, promo_km), when known. */
  text?: string;
  message_vi: string;
  action_vi: string;
}

export interface KhmerFanpageCheck {
  fanpage: string;
  ok: boolean;
  errors: KhmerCheckError[];
  /** Files written for this fanpage (empty when anything failed). */
  files: string[];
}

export interface KhmerChecks {
  sku: string;
  price: string;
  checked_at: string;
  ok: boolean;
  layout: "single" | "per_fanpage";
  fanpages: KhmerFanpageCheck[];
}

export interface KhmerResultsInput {
  sku: string;
  /** ISO time of the check, written as `checked_at`. */
  now: string;
  price: unknown;
  /** Every fanpage of the SKU, in order: a fanpage without a result is never ok. */
  expected_fanpages: readonly string[];
  results: readonly KhmerFanpageResult[];
}

export interface KhmerResults {
  ok: boolean;
  layout: "single" | "per_fanpage";
  checks: KhmerChecks;
  /** Files to write, checks.json last; empty unless every fanpage passed. */
  files: { path: string; content: string }[];
  /** Tagged Vietnamese reason to block the SKU; "" when ok. */
  message_vi: string;
  action_vi: string;
}

const issueOf = (step: KhmerCheckError["step"], issue: StepIssue, fallbackText?: string): KhmerCheckError => {
  const out: KhmerCheckError = { step, code: issue.code, message_vi: issue.message_vi ?? "", action_vi: issue.action_vi ?? "" };
  const key = issue.text || fallbackText;
  if (key) out.text = key;
  return out;
};

function fanpageErrors(result: KhmerFanpageResult): KhmerCheckError[] {
  const errors: KhmerCheckError[] = [
    ...(result.fill.errors ?? []).map((issue) => issueOf("fill_templates", issue)),
    ...(result.append.errors ?? []).map((issue) => issueOf("append_sku", issue, "post_km")),
    ...(result.check.errors ?? []).map((issue) => issueOf("check_khmer", issue)),
  ];
  const stepFailedSilently = (!result.fill.ok || !result.append.ok || !result.check.ok) && errors.length === 0;
  if (stepFailedSilently) {
    errors.push({ step: "workflow", code: "KHMER_STEP_FAILED", message_vi: "Một bước điền hoặc kiểm bản Khmer báo không đạt mà không nêu lỗi.", action_vi: "Xem nhật ký host_bridge rồi chạy lại." });
  }
  return errors;
}

function fanpageFiles(fanpage: string, layout: KhmerResults["layout"]): string[] {
  const dir = layout === "single" ? CONTENT_DIR : `${CONTENT_DIR}/${fanpage}`;
  return KHMER_FILE_NAMES.map(([, name]) => `${dir}/${name}`);
}

function finalTexts(result: KhmerFanpageResult): Record<TextKey, string> {
  const filled = result.fill.filled ?? {};
  return { post_km: result.append.text ?? "", intro_km: filled.intro_km ?? "", offer_km: filled.offer_km ?? "" };
}

/**
 * The verdict of one translation over every fanpage (KM-1): ok only when every fanpage of the SKU was filled, got its (SKU) and
 * passed check-khmer. One fanpage failing blocks them all and nothing is written. One fanpage: files at 03_content as in the spec
 * tree; several: 03_content/<fanpage>/..., with one checks.json at 03_content either way.
 */
export function buildKhmerResults(input: KhmerResultsInput): KhmerResults {
  const layout: KhmerResults["layout"] = input.expected_fanpages.length > 1 ? "per_fanpage" : "single";
  const byFanpage = new Map(input.results.map((result) => [result.fanpage, result]));
  const pages = input.expected_fanpages.map((fanpage) => {
    const result = byFanpage.get(fanpage);
    if (!result) {
      const missing: KhmerCheckError = {
        step: "workflow",
        code: "KHMER_FANPAGE_NOT_CHECKED",
        message_vi: `Fanpage ${fanpage} chưa được điền và kiểm bản Khmer.`,
        action_vi: "Chạy lại bước dịch Khmer để kiểm đủ mọi fanpage của SKU.",
      };
      return { result: null, check: { fanpage, ok: false, errors: [missing], files: [] } as KhmerFanpageCheck };
    }
    const errors = fanpageErrors(result);
    return { result, check: { fanpage, ok: errors.length === 0, errors, files: [] } as KhmerFanpageCheck };
  });
  const ok = pages.length > 0 && pages.every((page) => page.check.ok);
  if (ok) {
    for (const page of pages) page.check.files = fanpageFiles(page.check.fanpage, layout);
  }
  const checks: KhmerChecks = { sku: input.sku, price: formatPrice(input.price) ?? String(input.price ?? ""), checked_at: input.now, ok, layout, fanpages: pages.map((page) => page.check) };

  if (!ok) {
    const tag = `[sku=${input.sku}] `;
    const failing = pages.filter((page) => !page.check.ok);
    const detail =
      failing.length === 0
        ? "SKU chưa có fanpage nào để kiểm."
        : failing
            .map((page) => `${page.check.fanpage}: ${page.check.errors.map((error) => `${error.code}${error.text ? ` (${error.text})` : ""} ${error.message_vi}`.trim()).join("; ")}`)
            .join(" | ");
    return {
      ok: false,
      layout,
      checks,
      files: [],
      message_vi: `${tag}Bản dịch Khmer không qua kiểm tra KM-2, chưa ghi file nào. ${detail}`,
      action_vi: `Sửa theo lỗi (giá hoặc khuyến mãi trong product_info.txt) rồi gõ /retry ${input.sku} để dịch lại; lỗi do AI dịch thì /retry ${input.sku} là đủ.`,
    };
  }

  const files: KhmerResults["files"] = [];
  for (const page of pages) {
    const texts = finalTexts(page.result as KhmerFanpageResult);
    page.check.files.forEach((path, index) => {
      const key = (KHMER_FILE_NAMES[index] as readonly [TextKey, string])[0];
      files.push({ path, content: texts[key] });
    });
  }
  files.push({ path: CHECKS_FILE_PATH, content: `${JSON.stringify(checks, null, JSON_INDENT)}\n` });
  return { ok: true, layout, checks, files, message_vi: "", action_vi: "" };
}
