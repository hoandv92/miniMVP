/**
 * Content writing rules (TXT-1, TXT-2; LOGIC-1, decision 0008): settings and input of the content_writing workflow, the round
 * after "Viết lại", the prompt context of the 3 drafts and the gates every draft must pass. Pure; n8n only reshapes data.
 */
import { DEFAULT_MAX_SOURCE_INLINE_BYTES } from "../files/analysis.js";
import { FIRST_VERSION, isValidVersion, MAX_VERSION } from "../files/versions.js";
import { validateDrafts } from "./ai-schemas/drafts.js";
import type { AiIssue } from "./ai-schemas/common.js";
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";
import type { LogicIssue } from "./issue.js";
import { OPENING_HISTORY_DAYS, type OpeningHistoryItem, checkOpening, checkRoundOpenings, insideWindow, normaliseOpening, sameFanpage } from "./opening.js";
import { checkPost, numberTokens } from "./post-check.js";
import { type PostRun, checkPostTask, contentStage, postIdeaHint, postRun } from "./post-start.js";
import { POST_TYPE_LABELS_VI, type PostType, isRestock } from "./post-types.js";
import { figuresOfFacts } from "./image-figures.js";
import { ALLOWED_BRIEF_KEYS, briefForAi, isUserItem, itemValue } from "./round-context.js";
import type { TaskRow } from "./tasks.js";

export const DEFAULT_MAX_CONTENT_ROUNDS = 3;
const MIN_SETTING = 1;
const MAX_CONTENT_ROUNDS_CEILING = 20;
const MAX_OPENING_HISTORY_DAYS = 365;
/** Photos of the product sent with the drafts request (TXT-1, TXT-5 amend 2026-12-12): `settings.write_max_images` wins over this default. */
export const DEFAULT_WRITE_MAX_IMAGES = 6;
const MAX_WRITE_MAX_IMAGES = 6;
/**
 * Raw bytes of the photos sent with the drafts request: the INT-4 budget of the analysis call. Every photo of the list is one the
 * analysis already sent under this budget, so the list fits it; `/files/read-images` refuses the read if the files grew since.
 */
export const WRITE_MAX_TOTAL_BYTES = DEFAULT_MAX_SOURCE_INLINE_BYTES;
const FIRST_ROUND = 1;
/** content_writing only starts on a SKU in this status (image_generation and /retry put it there). */
export const CONTENT_STATUS = "content";

export const NO_PROMO_VI = "không có";
export const NO_RECENT_OPENINGS_VI = "không có";
export const NO_ALLOWED_NUMBERS_VI = "không có";
export const NO_FEEDBACK_VI = "Không có (vòng đầu).";
const YES_VI = "có";
const NO_VI = "không";

/** Closing questions of the offer message (sop/writing_rules.md, TXT-5); never a shipping fee. */
export const CLOSING_ASK_COLOR_VI = "hỏi khách chọn màu nào";
export const CLOSING_ASK_SIZE_VI = "hỏi chiều cao và cân nặng của khách để tư vấn size";
export const CLOSING_ASK_CONTACT_VI = "xin số điện thoại và địa chỉ của khách";

type Row = Record<string, unknown>;

export interface ContentError {
  code: string;
  message_vi: string;
  action_vi: string;
}

const failure = (code: string, message_vi: string, action_vi = ""): { ok: false; error: ContentError } => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => String(value ?? "").trim();

// ---------------------------------------------------------------------------------------------------------------- settings

export interface ContentSettings {
  max_content_rounds: number;
  opening_history_days: number;
  write_max_images: number;
  start_round: number;
}

export interface ContentSettingsInput {
  max_content_rounds?: unknown;
  opening_history_days?: unknown;
  write_max_images?: unknown;
  start_round?: unknown;
}

export type ContentSettingsResult = { ok: true; settings: ContentSettings } | { ok: false; error: ContentError };

class SettingError extends Error {
  constructor(
    readonly label: string,
    readonly raw: unknown,
    readonly max: number,
  ) {
    super(label);
  }
}

function boundedInteger(raw: unknown, fallback: number, label: string, max: number): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_SETTING || value > max) {
    throw new SettingError(label, raw, max);
  }
  return value;
}

/** Reads `settings.max_content_rounds` (1–20, default 3), `opening_history_days` (1–365, default 60), `write_max_images` (1–6, default 6) and the round to start at. */
export function resolveContentSettings(input: ContentSettingsInput): ContentSettingsResult {
  try {
    const max_content_rounds = boundedInteger(input.max_content_rounds, DEFAULT_MAX_CONTENT_ROUNDS, "max_content_rounds", MAX_CONTENT_ROUNDS_CEILING);
    const opening_history_days = boundedInteger(input.opening_history_days, OPENING_HISTORY_DAYS, "opening_history_days", MAX_OPENING_HISTORY_DAYS);
    const write_max_images = boundedInteger(input.write_max_images, DEFAULT_WRITE_MAX_IMAGES, "write_max_images", MAX_WRITE_MAX_IMAGES);
    const rawStart = Number(input.start_round ?? FIRST_ROUND);
    const start_round = Number.isFinite(rawStart) && rawStart >= FIRST_ROUND ? Math.min(Math.floor(rawStart), max_content_rounds) : FIRST_ROUND;
    return { ok: true, settings: { max_content_rounds, opening_history_days, write_max_images, start_round } };
  } catch (error) {
    if (error instanceof SettingError) {
      return failure(
        "SETTING_INVALID",
        `settings.${error.label} không hợp lệ: ${JSON.stringify(error.raw)}.`,
        `Sửa settings.${error.label} thành số nguyên từ ${MIN_SETTING} đến ${error.max} trong bảng settings của n8n.`,
      );
    }
    throw error;
  }
}

// ------------------------------------------------------------------------------------------------------------ next round

export interface NextContentRoundInput {
  round: number;
  max_content_rounds: number;
}

/** After "Viết lại": whether another round is allowed, and its number. */
export function nextContentRound(input: NextContentRoundInput): { has_more: boolean; next_round: number } {
  return { has_more: input.round < input.max_content_rounds, next_round: input.round + 1 };
}

// ---------------------------------------------------------------------------------------------------------- closing rule

function listCount(raw: unknown): number {
  if (Array.isArray(raw)) {
    return raw.map(text).filter((item) => item !== "").length;
  }
  return text(raw)
    .split(/[,;\n]+/u)
    .map((item) => item.trim())
    .filter((item) => item !== "").length;
}

/** The closing question of the offer message: colours first, then sizes, otherwise phone and address (sop/writing_rules.md). */
export function closingRule(colors: unknown, sizes: unknown): string {
  if (listCount(colors) > 1) return CLOSING_ASK_COLOR_VI;
  if (listCount(sizes) > 1) return CLOSING_ASK_SIZE_VI;
  return CLOSING_ASK_CONTACT_VI;
}

// --------------------------------------------------------------------------------------------------------------- input

export interface ContentInput {
  sku: unknown;
  start_round?: unknown;
  settings: Row;
  /** The SKU's row of `skus`, or null when there is none. */
  sku_row: Row | null;
  /** Parsed `01_analysis/brief.json` (intake copies promo and restock of product_info.txt into it), or null when unreadable. */
  brief: Row | null;
  /** Raw text of sop/fanpages.json. */
  fanpages_json_text: string;
  /** Post to write (TXT-3, Task 8): absent or 1 = post 01 of the default flow (`skus.status` content); NN >= 2 = `/write`. */
  post?: unknown;
  /** Post NN: the reviewer's idea stored in the task input. */
  idea?: string | null;
  /** Post NN: the SKU's `tasks` rows (task `write` NN must be running). */
  task_rows?: readonly TaskRow[] | null;
}

export interface ContentConfig extends ContentSettings {
  sku: string;
  sku_pattern: string;
  chat_id: string;
  text_model: string;
  fanpages: string[];
  /** The promo paragraph of product_info.txt, or null. */
  promo: string | null;
  restock: boolean;
  has_promo: boolean;
  /** Photos of `00_source` the analysis chose as reference (INT-2); empty for a SKU analysed before that. */
  reference_images: string[];
  /**
   * Photos of `00_source` sent with the drafts request (TXT-5): `reference_images`, then the other `analysis_images` in their order, no
   * duplicates, at most `write_max_images`. Empty for a SKU analysed before INT-2: the workflow then reads `pick_source` as before.
   */
  write_images: string[];
  /** Byte budget of `write_images` for `/files/read-images` (INT-4). */
  write_max_total_bytes: number;
  /** Ready-made values of sop/prompts/write_quick_reply.md (no policy, amend 2026-11-25). */
  quick_reply_variables: { has_promo: string; closing_rule: string };
  /** Post NN >= 02 only (TXT-3): folder, label, approvals stage, task and idea; absent for post 01, whose config is unchanged. */
  post_run?: PostRun;
}

export type ContentInputResult = { ok: true; config: ContentConfig } | { ok: false; error: ContentError };

/** Fanpage keys stored in `skus.fanpages` as a JSON array (a comma list is accepted too). */
function fanpageList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map(text).filter((key) => key !== "");
  }
  const value = text(raw);
  if (value === "") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(text).filter((key) => key !== "");
  } catch {
    // Not JSON: fall through to the comma list.
  }
  return value
    .split(/[\s,;]+/u)
    .map((key) => key.trim())
    .filter((key) => key !== "");
}

export type SkuFanpagesResult = { ok: true; pages: Row; fanpages: string[] } | { ok: false; error: ContentError };

/**
 * The SKU's fanpages (`skus.fanpages`) checked against sop/fanpages.json; every refusal carries `[sku=...]`.
 * Shared by content_writing and khmer_translation (P4 Task 11).
 */
export function skuFanpages(row: Row, fanpagesJsonText: string, sku: string): SkuFanpagesResult {
  const tag = `[sku=${sku}] `;
  let pages: Row;
  try {
    const parsed: unknown = JSON.parse(fanpagesJsonText);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    pages = parsed as Row;
  } catch {
    return failure("FANPAGES_INVALID", `${tag}File sop/fanpages.json không phải JSON hợp lệ.`, "Sửa sop/fanpages.json theo sop/fanpages.example.json.");
  }
  const fanpages = fanpageList(row.fanpages);
  if (fanpages.length === 0) {
    return failure("FANPAGES_MISSING", `${tag}Hàng skus của ${sku} chưa có fanpage nào.`, `Kiểm dòng fanpages trong product_info.txt rồi gõ /retry ${sku}.`);
  }
  const unknown = fanpages.filter((key) => key.startsWith("_") || pages[key] === null || typeof pages[key] !== "object");
  if (unknown.length > 0) {
    return failure("FANPAGE_UNKNOWN", `${tag}Fanpage ${unknown.join(", ")} không có trong sop/fanpages.json.`, "Thêm fanpage vào sop/fanpages.json hoặc sửa dòng fanpages của SKU.");
  }
  return { ok: true, pages, fanpages };
}

/**
 * The photos of `00_source` the analysis chose as reference (INT-2): the writer sends these. Only a brief written by the new analysis
 * counts, and it always has `analysis_images`; an older brief has `reference_images` picked by the old rule (a Flow png, a photo full of
 * text), so it gives nothing and the writer falls back to `pick_source` (review 2026-12-11).
 */
function referenceImages(brief: Row): string[] {
  return analysisImages(brief).length === 0 ? [] : fileList(brief.reference_images);
}

/** Trimmed, non-empty file names of a brief list field; anything that is not a list gives none. */
function fileList(raw: unknown): string[] {
  const value = itemValue(raw);
  return Array.isArray(value) ? value.filter((file): file is string => typeof file === "string" && file.trim() !== "").map((file) => file.trim()) : [];
}

function analysisImages(brief: Row): string[] {
  return fileList(brief.analysis_images);
}

/**
 * The photos the writer sends (TXT-5, amend 2026-12-12): the reference photos, then the description photos the analysis read
 * (`analysis_images`: compartments, studs, carry modes), in order, without duplicates, at most `max`. A brief without
 * `analysis_images` gives none, so the workflow keeps its `pick_source` fallback.
 */
function writeImages(brief: Row, max: number): string[] {
  const analysed = analysisImages(brief);
  if (analysed.length === 0) {
    return [];
  }
  return [...new Set([...referenceImages(brief), ...analysed])].slice(0, max);
}

/** Checks a content_writing start: SKU, row and status, chat, model, settings, fanpages and the brief facts. */
export function checkContentInput(input: ContentInput): ContentInputResult {
  const { settings } = input;
  const sku = text(input.sku).toUpperCase();
  const sku_pattern = text(settings.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE;
  if (!new RegExp(sku_pattern).test(sku)) {
    return failure("SKU_PATTERN", `SKU "${sku}" không khớp mẫu ${sku_pattern}.`);
  }
  const post = input.post ?? FIRST_VERSION;
  if (!isValidVersion(post)) {
    return failure("POST_INVALID", `[sku=${sku}] Số bài ${JSON.stringify(post)} không hợp lệ.`, `Gửi post là số nguyên ${FIRST_VERSION}..${MAX_VERSION} (bỏ trống là bài 01 trong 03_content).`);
  }
  const tag = `[sku=${sku}] `;
  const row = input.sku_row;
  if (!row) {
    return failure("SKU_NOT_FOUND", `${tag}Không thấy SKU ${sku} trong bảng skus.`);
  }
  if (post === FIRST_VERSION) {
    const status = text(row.status);
    if (status !== CONTENT_STATUS) {
      // No [sku=...] tag: a call on a SKU in another status must not block a healthy row.
      return failure("STATUS_NOT_CONTENT", `SKU ${sku} đang ở trạng thái ${status || "không rõ"}, chỉ viết bài khi trạng thái là ${CONTENT_STATUS}.`);
    }
  } else {
    // Post NN >= 02 (/write) runs on its task state; skus.status is the default flow's and may be anything.
    const task = checkPostTask({ sku, post, rows: input.task_rows ?? [] });
    if (!task.ok) {
      return task;
    }
  }
  const chat_id = text(settings.telegram_chat_id);
  if (chat_id === "") {
    return failure("CHAT_MISSING", `${tag}Thiếu settings.telegram_chat_id trong bảng settings của n8n.`);
  }
  const text_model = text(settings.gemini_model_text);
  if (text_model === "") {
    return failure("TEXT_MODEL_MISSING", `${tag}Thiếu settings.gemini_model_text trong bảng settings của n8n.`);
  }
  const resolved = resolveContentSettings({ max_content_rounds: settings.max_content_rounds, opening_history_days: settings.opening_history_days, write_max_images: settings.write_max_images, start_round: input.start_round });
  if (!resolved.ok) {
    return failure(resolved.error.code, tag + resolved.error.message_vi, resolved.error.action_vi);
  }

  const resolvedPages = skuFanpages(row, input.fanpages_json_text, sku);
  if (!resolvedPages.ok) {
    return resolvedPages;
  }
  const { fanpages } = resolvedPages;

  const brief = input.brief;
  if (brief === null || typeof brief !== "object" || Array.isArray(brief)) {
    return failure("BRIEF_MISSING", `${tag}Không đọc được 01_analysis/brief.json.`, `Xác nhận lại thông tin SKU (/retry ${sku} ở bước intake) để có brief.json.`);
  }
  const promoText = text(itemValue(brief.promo));
  const promo = promoText === "" ? null : promoText;
  const restockRaw = itemValue(brief.restock);
  const restock = isRestock(typeof restockRaw === "boolean" || typeof restockRaw === "string" ? restockRaw : null);
  const has_promo = promo !== null;

  return {
    ok: true,
    config: {
      sku,
      sku_pattern,
      chat_id,
      text_model,
      ...resolved.settings,
      fanpages,
      promo,
      restock,
      has_promo,
      reference_images: referenceImages(brief),
      write_images: writeImages(brief, resolved.settings.write_max_images),
      write_max_total_bytes: WRITE_MAX_TOTAL_BYTES,
      quick_reply_variables: {
        has_promo: has_promo ? YES_VI : NO_VI,
        closing_rule: closingRule(itemValue(brief.colors), itemValue(brief.sizes)),
      },
      ...(post === FIRST_VERSION ? {} : { post_run: postRun(sku, post, input.idea) }),
    },
  };
}

// ------------------------------------------------------------------------------------------------------------- openings

export interface HistoryRow {
  fanpage?: unknown;
  opening_line?: unknown;
  posted_at?: unknown;
  [key: string]: unknown;
}

/** `post_history` rows as opening history items; a missing date stays empty so the window counts it (safer to rewrite). */
function toHistory(rows: readonly HistoryRow[]): OpeningHistoryItem[] {
  return rows
    .map((row) => ({ fanpage: text(row.fanpage), opening_line: text(row.opening_line), posted_at: text(row.posted_at) }))
    .filter((item) => item.fanpage !== "" && item.opening_line !== "");
}

export interface RecentOpeningsInput {
  history: readonly HistoryRow[];
  fanpages: readonly string[];
  days: number;
  now?: Date | string;
}

/** The opening lines the SKU's fanpages used inside the window, newest first, one per normalised text (TXT-1). */
export function recentOpenings(input: RecentOpeningsInput): string[] {
  const nowMs = new Date(input.now ?? Date.now()).getTime();
  const sortKey = (postedAt: string) => {
    const ms = Date.parse(postedAt);
    // Unknown dates still count (insideWindow) but sort last.
    return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
  };
  const items = toHistory(input.history)
    .filter((item) => input.fanpages.some((page) => sameFanpage(page, item.fanpage)) && insideWindow(item.posted_at, nowMs, input.days))
    .sort((a, b) => sortKey(b.posted_at) - sortKey(a.posted_at));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = normaliseOpening(item.opening_line);
    if (key !== "" && !seen.has(key)) {
      seen.add(key);
      out.push(item.opening_line);
    }
  }
  return out;
}

// ------------------------------------------------------------------------------------------------------- drafts context

export interface DraftsContextInput {
  sku: string;
  /** The 3 types of `/logic/pick-post-types` for this round, in order. */
  types: readonly string[];
  /** Parsed `01_analysis/brief.json`. */
  brief: Row;
  promo?: string | null;
  fanpages: readonly string[];
  history: readonly HistoryRow[];
  days: number;
  now?: Date | string;
  /** `feedback` table rows; only the rows of this SKU and post (`stage = content` for post 01, `content_post_NN`) are used. */
  feedback: readonly Row[];
  /** Post being written (TXT-3): absent or 1 = post 01. */
  post?: number;
  /** Post NN: the reviewer's idea, put first in the feedback variable as the direction of the new post. */
  idea?: string | null;
}

export interface DraftsContext {
  /** Values of the `{{...}}` variables of sop/prompts/write_drafts.md (writing_rules is read from its file). */
  variables: { brief_json: string; post_types: string; promo: string; allowed_numbers: string; recent_openings: string; feedback: string };
  /** The same numbers as an array, so n8n never recomputes them (TXT-1, TXT-2, amend 2026-12-11). */
  allowed_numbers: string[];
  /** Whole figures of the confirmed image facts, as an array (INT-5); `variables.allowed_numbers` shows them with the numbers. */
  allowed_figures: string[];
  recent_openings: string[];
  feedback_text: string;
  type_labels_vi: Record<string, string>;
}

const labelOf = (type: string): string => POST_TYPE_LABELS_VI[type as PostType] ?? type;

/** Every reviewer note on this post of the SKU, in round order: "Vòng 1: ...". */
function contentFeedback(sku: string, stage: string, rows: readonly Row[]): string {
  return rows
    .filter((row) => text(row.sku).toUpperCase() === sku.toUpperCase() && text(row.stage) === stage && text(row.text) !== "")
    .sort((a, b) => Number(a.round ?? 0) - Number(b.round ?? 0) || text(a.created_at).localeCompare(text(b.created_at)))
    .map((row) => `Vòng ${Number(row.round ?? 0)}: ${text(row.text)}`)
    .join("\n");
}

/** What sop/prompts/write_drafts.md needs: the brief without money, the picked types, the promo, recent openings and feedback. */
export function buildDraftsContext(input: DraftsContextInput): DraftsContext {
  const openings = recentOpenings({ history: input.history, fanpages: input.fanpages, days: input.days, now: input.now });
  const feedback_text = contentFeedback(input.sku, contentStage(input.post ?? FIRST_VERSION), input.feedback);
  // A new post (TXT-3): the reviewer's idea directs the first round only. Once there are notes on this post they replace it:
  // with both in the request the model kept writing to the idea and ignored the notes.
  const feedback = feedback_text !== "" ? feedback_text : postIdeaHint(text(input.idea));
  const promo = text(input.promo);
  // Only the numbers go to the prompt: the whole field texts would bring the technical wording back (inspect 2026-11-26).
  const allowedNumbers = [...new Set(userBriefTexts(input.brief).flatMap((item) => numberTokens(item)))];
  const allowedFigures = confirmedFigures(input.brief);
  const shown = [...allowedFigures, ...allowedNumbers];
  return {
    allowed_numbers: allowedNumbers,
    allowed_figures: allowedFigures,
    variables: {
      brief_json: JSON.stringify(writingBrief(input.brief)),
      post_types: input.types.map((type, index) => `${index + 1}. ${type} (${labelOf(type)})`).join("; "),
      promo: promo === "" ? NO_PROMO_VI : promo,
      allowed_numbers: shown.length > 0 ? shown.join("; ") : NO_ALLOWED_NUMBERS_VI,
      recent_openings: openings.length > 0 ? openings.map((line) => `- ${line}`).join("\n") : NO_RECENT_OPENINGS_VI,
      feedback: feedback === "" ? NO_FEEDBACK_VI : feedback,
    },
    recent_openings: openings,
    feedback_text,
    type_labels_vi: Object.fromEntries(input.types.map((type) => [type, labelOf(type)])),
  };
}

// --------------------------------------------------------------------------------------------------------- draft checks

export interface Draft {
  type: string;
  text_vi: string;
  opening_line: string;
}

export interface DraftCheck {
  index: number;
  type: string;
  /** True when `errors` is empty. */
  ok: boolean;
  errors: LogicIssue[];
  /** Advice that never fails a draft nor asks for a rewrite (TXT-5): cliche, opening used before, opening close to another of the round. */
  warnings: LogicIssue[];
}

export interface RewriteRequest {
  /** Types of the drafts to rewrite, in draft order; empty when every draft passed. */
  types: string[];
  /** Intro line for `/logic/build-retry-prompt`. */
  intro: string;
  /** Error lines for `/logic/build-retry-prompt`. */
  errors: { path: string; code: string; message_vi: string }[];
}

/**
 * Brief fields made for the image steps only (amend 2026-11-25). `fragile_details` (logo, locks, hooks) goes to the writer again since
 * TXT-5 (amend 2026-12-12): visible details make the feature lines. The image steps read the brief through `briefForAi`, not this list.
 */
export const IMAGE_ONLY_BRIEF_KEYS: readonly string[] = ["shape"];

/** The brief the drafts prompt sees: the AI brief without money and without the image-only fields. */
export function writingBrief(brief: Row): Row {
  const out = briefForAi(brief);
  for (const key of IMAGE_ONLY_BRIEF_KEYS) delete out[key];
  return out;
}

const IMAGE_FACTS_KEY = "image_facts";

/**
 * The whole figures ("1 l", "5.4", "14.5x10.5x22 cm") of the image facts the operator confirmed (INT-5, amend 2026-12-11). They are
 * allowed only as a whole: a loose digit of one is a stray number. A bare number goes with the word beside it in the fact ("3 món",
 * "bluetooth 5.4"); `pair` false (the Khmer texts) keeps it bare. Unconfirmed facts give nothing.
 */
export function confirmedFigures(brief: Row | null | undefined, pair = true): string[] {
  if (brief === null || brief === undefined || !isUserItem(brief[IMAGE_FACTS_KEY])) return [];
  const value = itemValue(brief[IMAGE_FACTS_KEY]);
  return Array.isArray(value) ? figuresOfFacts(value.filter((fact): fact is string => typeof fact === "string"), pair) : [];
}

/** Brief fields whose numbers are not product facts (an age range): never allowed in a post even when a person wrote them. */
const NUMBER_FREE_BRIEF_KEYS: readonly string[] = ["age_min", "age_max"];

/**
 * Texts of the brief fields a person wrote (source `user`, TXT-1 amend 2026-11-25): their numbers may appear in a post. Fields the AI
 * suggested never count, and price, budget and promo are not part of the AI brief fields.
 */
export function userBriefTexts(brief: Row | null | undefined): string[] {
  if (brief === null || brief === undefined) return [];
  const out: string[] = [];
  for (const key of ALLOWED_BRIEF_KEYS) {
    if (NUMBER_FREE_BRIEF_KEYS.includes(key) || key === IMAGE_FACTS_KEY) continue;
    const entry = brief[key];
    if (!isUserItem(entry)) continue;
    const value = itemValue(entry);
    if (Array.isArray(value)) out.push(...value.map(String));
    else if (typeof value === "string" || typeof value === "number") out.push(String(value));
  }
  return out;
}

export interface CheckDraftsInput {
  /** The AI reply `{"drafts": [...]}` of this round. */
  drafts: unknown;
  /** The one-off rewrite reply `{"drafts": [...]}` holding only the failing types; merged before checking. */
  rewritten?: unknown;
  allowed_types: readonly string[];
  promo?: string | null;
  /** Parsed `01_analysis/brief.json`; the numbers of the fields a person wrote may appear in a post. */
  brief?: Row | null;
  fanpages: readonly string[];
  history: readonly HistoryRow[];
  days?: number;
  now?: Date | string;
}

export interface CheckDraftsResult {
  ok: boolean;
  /** The drafts after the merge (the input drafts when there is no rewrite). */
  drafts: Draft[];
  checks: DraftCheck[];
  schema_errors: AiIssue[];
  rewrite: RewriteRequest;
  /**
   * True when another rewrite can help: some drafts still fail and the merged drafts are valid. The workflow only reads this
   * flag (decision 0008: the rule lives here, not in an n8n Code node).
   */
  can_rewrite: boolean;
}

const NO_REWRITE: RewriteRequest = { types: [], intro: "", errors: [] };

function draftsOf(payload: unknown): unknown[] | null {
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const list = (payload as Row).drafts;
  return Array.isArray(list) ? list : null;
}

function checkOne(draft: Draft, index: number, input: CheckDraftsInput, history: OpeningHistoryItem[]): DraftCheck {
  const checked = checkPost(draft.text_vi, { promo: input.promo, allowed_numbers: userBriefTexts(input.brief), allowed_figures: confirmedFigures(input.brief) });
  const warnings: LogicIssue[] = [...checked.warnings];
  // A repeated opening no longer fails a draft (TXT-5): the schema already refused an empty one, so each fanpage only adds its OPENING_DUPLICATE warning.
  for (const fanpage of input.fanpages) {
    warnings.push(...checkOpening(draft.opening_line, history, { fanpage, now: input.now, days: input.days ?? OPENING_HISTORY_DAYS }).errors);
  }
  return { index, type: draft.type, ok: checked.errors.length === 0, errors: checked.errors, warnings };
}

/** Adds the OPENING_SIMILAR_IN_ROUND warning to every draft whose opening is too close to an earlier draft of the round (never a failure, TXT-5). */
function withRoundOpenings(drafts: readonly Draft[], checks: DraftCheck[]): DraftCheck[] {
  const similar = checkRoundOpenings(drafts.map((draft) => draft.opening_line));
  return checks.map((check) => {
    const extra = similar.get(check.index);
    return extra ? { ...check, warnings: [...check.warnings, ...extra] } : check;
  });
}

/**
 * The rewrite request of the failing drafts. It quotes each failing draft so the model edits it instead of writing a new one
 * (fix 2026-11-26: a fresh rewrite fixed the length but put a pronoun in a hook that was right).
 */
function rewriteRequest(checks: readonly DraftCheck[], drafts: readonly Draft[]): RewriteRequest {
  const failing = checks.filter((check) => !check.ok);
  if (failing.length === 0) return NO_REWRITE;
  const types = failing.map((check) => check.type);
  const quoted = failing.map((check) => `--- drafts[${check.index}] (${check.type}), bài hiện tại:\n${drafts[check.index]?.text_vi ?? ""}`).join("\n");
  return {
    types,
    intro:
      `Các bài kiểu ${types.join(", ")} không qua kiểm tra. CHỈ viết lại đúng ${failing.length} bài này, giữ nguyên kiểu bài. ` +
      "Sửa từ bài hiện tại bên dưới, chỉ sửa đúng chỗ bị lỗi và giữ nguyên các dòng không lỗi " +
      "(bài quá dài thì rút gọn các dòng sau, giữ nguyên câu hook nếu câu hook không bị lỗi).\n" +
      `${quoted}\n` +
      `Sửa hết các lỗi dưới đây rồi trả JSON {"drafts":[...]} chỉ gồm các bài đã sửa (không gửi lại các bài đã đạt):`,
    errors: failing.flatMap((check) =>
      check.errors.map((error) => ({ path: `drafts[${check.index}] (${check.type})`, code: error.code, message_vi: `${error.message_vi} ${error.action_vi}`.trim() })),
    ),
  };
}

/**
 * TXT-1 gates of a round: schema (`drafts`, picked types), then `checkPost` on every text; `checkOpening` on every opening for
 * every fanpage of the SKU and the round-opening comparison only add warnings (TXT-5). With `rewritten`, the drafts that failed are replaced by the rewrite of the same type first; drafts
 * that passed are never replaced. The workflow rewrites only `rewrite.types`, at most twice (the second time with the merged drafts as `drafts`).
 */
export function checkDrafts(input: CheckDraftsInput): CheckDraftsResult {
  const result = checkDraftsOnce(input);
  return { ...result, can_rewrite: !result.ok && result.schema_errors.length === 0 && result.rewrite.types.length > 0 };
}

function checkDraftsOnce(input: CheckDraftsInput): Omit<CheckDraftsResult, "can_rewrite"> {
  const schemaErrors = validateDrafts(input.drafts, { allowed_types: input.allowed_types });
  const original = draftsOf(input.drafts);
  if (schemaErrors.length > 0 || original === null) {
    return { ok: false, drafts: [], checks: [], schema_errors: schemaErrors, rewrite: NO_REWRITE };
  }
  const history = toHistory(input.history);
  let drafts = original as Draft[];
  let checks = withRoundOpenings(drafts, drafts.map((draft, index) => checkOne(draft, index, input, history)));

  if (input.rewritten !== undefined) {
    const replacements = draftsOf(input.rewritten);
    if (replacements === null) {
      return {
        ok: false,
        drafts,
        checks,
        schema_errors: [{ code: "REWRITE_INVALID", path: "rewritten", message_vi: "Bài viết lại của AI không phải {\"drafts\": [...]}.", action_vi: "Kiểm lời nhắc viết lại rồi /retry." }],
        rewrite: rewriteRequest(checks, drafts),
      };
    }
    const failingTypes = new Set(checks.filter((check) => !check.ok).map((check) => check.type));
    drafts = drafts.map((draft) => {
      if (!failingTypes.has(draft.type)) return draft;
      const replacement = replacements.find((item) => item !== null && typeof item === "object" && (item as Row).type === draft.type);
      return (replacement as Draft | undefined) ?? draft;
    });
    const mergedErrors = validateDrafts({ drafts }, { allowed_types: input.allowed_types });
    if (mergedErrors.length > 0) {
      return { ok: false, drafts, checks: [], schema_errors: mergedErrors, rewrite: NO_REWRITE };
    }
    checks = withRoundOpenings(drafts, drafts.map((draft, index) => checkOne(draft, index, input, history)));
  }

  const ok = checks.every((check) => check.ok);
  return { ok, drafts, checks, schema_errors: [], rewrite: rewriteRequest(checks, drafts) };
}
