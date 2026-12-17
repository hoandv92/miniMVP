/**
 * Image round rules (LOGIC-1, decision 0008): settings limits, the next round after feedback or a full redo, and the state
 * restored on /retry. Moved out of the image_generation Code nodes; pure.
 */
import { ScaleAnchorMode, type ScaleAnchorModeValue } from "./scale-anchor.js";

export const DEFAULT_IMAGES_PER_SET = 6;
/** Safety cap only (IMG-4, amend 2026-12-02): rounds end when Bắp Đại Ca approves; the cap guards against endless mis-clicks. */
export const DEFAULT_MAX_IMAGE_ROUNDS = 10;
/** From this round on, the review message reminds that the set has gone through many rounds. */
export const IMAGE_ROUND_REMINDER_FROM = 3;
export const DEFAULT_QUICK_REPLY_IMAGES = 6;
/** Nano Banana 3 gives 2048 px images (NOUP-1/2); a shorter long side means the model fell back (e.g. to 2.1 at 1024). */
export const EXPECTED_IMAGE_LONG_SIDE_PX = 2048;
const MIN_SETTING = 1;
const MAX_SETTING = 20;
const FIRST_ROUND = 1;

/** Instruction sent to the script writer when the reviewer asks for the whole set again. */
export const FULL_REDO_FEEDBACK = "Reviewer requested a full redo of all shots with a fresh scene.";

export interface ImageSettings {
  images_per_set: number;
  max_image_rounds: number;
  quick_reply_images: number;
  start_round: number;
  /** `settings.scale_anchor` (ANC-8). */
  scale_anchor: ScaleAnchorModeValue;
}

export interface SettingsInput {
  images_per_set?: unknown;
  max_image_rounds?: unknown;
  quick_reply_images?: unknown;
  start_round?: unknown;
  scale_anchor?: unknown;
}

export type SettingsResult = { ok: true; settings: ImageSettings; warnings_vi?: string[] } | { ok: false; error: { code: string; message_vi: string; action_vi: string } };

class SettingError extends Error {
  constructor(readonly label: string, readonly raw: unknown) {
    super(label);
  }
}

function boundedInteger(raw: unknown, fallback: number, label: string): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < MIN_SETTING || value > MAX_SETTING) {
    throw new SettingError(label, raw);
  }
  return value;
}

/** `settings.scale_anchor`: on or off in any case; missing or empty is on; any other value is on with a warning (a typo never stops a job). */
export function resolveScaleAnchor(raw: unknown): { mode: ScaleAnchorModeValue; warning_vi?: string } {
  if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
    return { mode: ScaleAnchorMode.On };
  }
  const text = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (text === ScaleAnchorMode.On || text === ScaleAnchorMode.Off) {
    return { mode: text };
  }
  return { mode: ScaleAnchorMode.On, warning_vi: `settings.scale_anchor có giá trị lạ (${JSON.stringify(raw)}): dùng "on". Đặt "on" hoặc "off" trong bảng settings của n8n.` };
}

/** Reads `settings.images_per_set`, `max_image_rounds`, `quick_reply_images` (1–20 each) and the round to start at. */
export function resolveImageSettings(input: SettingsInput): SettingsResult {
  try {
    const images_per_set = boundedInteger(input.images_per_set, DEFAULT_IMAGES_PER_SET, "images_per_set");
    const max_image_rounds = boundedInteger(input.max_image_rounds, DEFAULT_MAX_IMAGE_ROUNDS, "max_image_rounds");
    const quick_reply_images = boundedInteger(input.quick_reply_images, DEFAULT_QUICK_REPLY_IMAGES, "quick_reply_images");
    const rawStart = Number(input.start_round ?? FIRST_ROUND);
    const start_round = Number.isFinite(rawStart) && rawStart >= FIRST_ROUND ? Math.min(Math.floor(rawStart), max_image_rounds) : FIRST_ROUND;
    const anchor = resolveScaleAnchor(input.scale_anchor);
    return { ok: true, settings: { images_per_set, max_image_rounds, quick_reply_images, start_round, scale_anchor: anchor.mode }, ...(anchor.warning_vi ? { warnings_vi: [anchor.warning_vi] } : {}) };
  } catch (error) {
    if (error instanceof SettingError) {
      return {
        ok: false,
        error: {
          code: "SETTING_INVALID",
          message_vi: `settings.${error.label} không hợp lệ: ${JSON.stringify(error.raw)}.`,
          action_vi: `Sửa settings.${error.label} thành số nguyên từ ${MIN_SETTING} đến ${MAX_SETTING} trong bảng settings của n8n.`,
        },
      };
    }
    throw error;
  }
}

export interface FeedbackLine {
  image_no: number;
  note: string;
}

const feedbackText = (items: readonly FeedbackLine[]): string => items.map((item) => `Ảnh ${item.image_no}: ${item.note}`).join("; ");
const allImages = (count: number): number[] => Array.from({ length: count }, (_, index) => FIRST_ROUND + index);

export interface NextRoundInput {
  round: number;
  max_image_rounds: number;
  images_per_set: number;
  /** True for "Làm lại cả bộ": every image again with a fresh scene. */
  full_redo?: boolean;
  redo?: readonly number[];
  items?: readonly FeedbackLine[];
}

export interface NextRoundResult {
  has_more: boolean;
  next: { round: number; redo_images: number[]; feedback_text: string };
}

/** What follows a rejected round: whether a round is left, and what the next one must redo. */
export function nextRound(input: NextRoundInput): NextRoundResult {
  const has_more = input.round < input.max_image_rounds;
  if (input.full_redo === true) {
    return { has_more, next: { round: input.round + 1, redo_images: allImages(input.images_per_set), feedback_text: FULL_REDO_FEEDBACK } };
  }
  return { has_more, next: { round: input.round + 1, redo_images: [...(input.redo ?? [])], feedback_text: feedbackText(input.items ?? []) } };
}

export interface RestoreInput {
  start_round: number;
  images_per_set: number;
  /** Parsed `round_<start_round - 1>/feedback.json`, or null when it could not be read. */
  feedback: Record<string, unknown> | null;
}

export interface RestoreResult {
  redo_images: number[] | null;
  feedback_text: string;
}

/** On /retry from round N ≥ 2: the redo list and notes saved by the previous round's feedback file. */
export function restoreRound(input: RestoreInput): RestoreResult {
  const nothing: RestoreResult = { redo_images: null, feedback_text: "" };
  const fb = input.feedback;
  if (input.start_round < 2 || fb === null || typeof fb !== "object") {
    return nothing;
  }
  let redo_images: number[] | null = null;
  if (Array.isArray(fb.redo_images) && fb.redo_images.length > 0) {
    const cleaned = fb.redo_images.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value >= FIRST_ROUND && value <= input.images_per_set);
    if (cleaned.length > 0) {
      redo_images = cleaned;
    }
  }
  let text = "";
  if (Array.isArray(fb.items) && fb.items.length > 0) {
    text = feedbackText(fb.items as FeedbackLine[]);
  } else if (fb.choice === "redo") {
    text = FULL_REDO_FEEDBACK;
  } else if (typeof fb.raw_text === "string" && fb.raw_text.trim() !== "") {
    text = fb.raw_text.trim();
  }
  return { redo_images, feedback_text: text };
}

export interface RoundImageSize {
  /** Position in the set (1-based), as the reviewer sees it. */
  index: number;
  width: number;
  height: number;
  /** Flow model the image was made with and why (`preferred`, `fallback_quota`, `all_exhausted`), from the job manifest (FMS-4); absent for older jobs. */
  model?: string;
  model_reason?: string;
}

/** Result of the watermark step for one image (WMK-7); the outcome names are those of `WatermarkOutcome`. */
export interface RoundImageWatermark {
  index: number;
  outcome: string;
  /** `disabled` when the removal switch is off (WMK-12). */
  reason?: string;
}

export interface RoundNoteInput {
  round: number;
  max_image_rounds: number;
  /** Sizes of the round's images (NOUP-3); omitted when the caller does not know them. */
  images?: RoundImageSize[];
  /** What the watermark step did to each image (WMK-7); omitted when the step did not run. */
  watermarks?: RoundImageWatermark[];
  /** `settings.flow_model`: the model that gives 2048 px images; an image from another model is not expected to be 2048 (FMS-7). */
  main_model?: string;
  /** The model the job started on for this SKU (FMS-2), named when images fell back to another one. */
  preferred_model?: string;
  /** The SKU's `size_sensitive` flag (FMS-1). */
  size_sensitive?: boolean;
}

const sameModel = (a: string, b: string): boolean => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();
const MODEL_REASON_FALLBACK = "fallback_quota";
const MODEL_REASON_PREFERRED = "preferred";

/** Why an image still needs a look, per watermark outcome; images that were cleaned or are clean are not listed. */
const WATERMARK_FLAG_TEXT: Record<string, string> = {
  uncertain: "chưa xoá được dấu",
  ai_pill_detected: "có viên AI",
  unsupported_size: "kích thước chưa hỗ trợ",
  unsupported_format: "định dạng chưa hỗ trợ",
};
const WATERMARK_SWITCH_OFF_TEXT = "chưa xoá (công tắc xoá dấu đang tắt)";
const WATERMARK_DISABLED = "disabled";

/** Warning line for images that still carry the Flow mark or were not checked (WMK-7); `null` when there is none. */
function watermarkWarning(watermarks: readonly RoundImageWatermark[] | undefined): string | null {
  const groups = new Map<string, number[]>();
  for (const item of watermarks ?? []) {
    const text = item.reason === WATERMARK_DISABLED ? WATERMARK_SWITCH_OFF_TEXT : WATERMARK_FLAG_TEXT[item.outcome];
    if (text === undefined) continue;
    groups.set(text, [...(groups.get(text) ?? []), item.index]);
  }
  if (groups.size === 0) {
    return null;
  }
  const parts = [...groups.entries()].map(([text, indexes]) => `ảnh ${indexes.join(", ")} ${text}`);
  return `⚠️ Dấu Flow: ${parts.join("; ")}. Xem kỹ góc dưới phải khi duyệt.`;
}

/** An image from a model other than the main one is not expected to be 2048 px (Nano Banana 2.1 gives 1024); the rest are (FMS-7). */
function expects2048(image: RoundImageSize, mainModel: string | undefined): boolean {
  return image.model === undefined || mainModel === undefined || sameModel(image.model, mainModel);
}

/** Lines about the Flow model: images that fell back because their model ran out of quota, and the info line of a size-sensitive SKU (FMS-7). */
function modelLines(input: RoundNoteInput): string[] {
  const images = input.images ?? [];
  const lines: string[] = [];
  const fellBack = images.filter((image) => image.model !== undefined && image.model_reason === MODEL_REASON_FALLBACK);
  for (const model of [...new Set(fellBack.map((image) => image.model as string))]) {
    const indexes = fellBack.filter((image) => image.model === model).map((image) => image.index);
    const ranOut = input.preferred_model === undefined || input.preferred_model === "" ? "model chính" : input.preferred_model;
    lines.push(`🔁 Ảnh ${indexes.join(", ")} tạo bằng ${model} vì ${ranOut} hết hạn mức.`);
  }
  if (input.size_sensitive === true) {
    const own = images.filter((image) => image.model !== undefined && image.model_reason === MODEL_REASON_PREFERRED);
    for (const model of [...new Set(own.map((image) => image.model as string))]) {
      const indexes = own.filter((image) => image.model === model).map((image) => image.index);
      lines.push(`ℹ️ Hàng nhạy cảm cỡ nên ảnh ${indexes.join(", ")} tạo bằng ${model}.`);
    }
  }
  return lines;
}

/** Warning line for images whose long side is under `EXPECTED_IMAGE_LONG_SIDE_PX`; `null` when none is. */
function sizeWarning(images: readonly RoundImageSize[] | undefined, mainModel?: string): string | null {
  const small = (images ?? []).filter((image) => expects2048(image, mainModel) && Math.max(image.width, image.height) < EXPECTED_IMAGE_LONG_SIDE_PX);
  if (small.length === 0) {
    return null;
  }
  const sizes = [...new Set(small.map((image) => `${image.width}×${image.height}`))].join(", ");
  return `⚠️ Ảnh ${small.map((image) => image.index).join(", ")} chỉ ${sizes} (cần ${EXPECTED_IMAGE_LONG_SIDE_PX}). Kiểm model trong settings.flow_model.`;
}

function roundLine(input: RoundNoteInput): string | null {
  if (input.round >= input.max_image_rounds) {
    return `⚠️ Đây là vòng cuối theo trần an toàn (settings.max_image_rounds = ${input.max_image_rounds}). Muốn thêm vòng thì tăng số này rồi /retry; hoặc bấm "Lấy prompt" để làm tay.`;
  }
  if (input.round >= IMAGE_ROUND_REMINDER_FROM) {
    return `⏳ Đã ${input.round} vòng. Nếu lỗi cứ lặp lại, cân nhắc "Làm lại cả bộ" (bối cảnh mới) hoặc bấm "Lấy prompt" để làm tay.`;
  }
  return null;
}

/**
 * Extra lines of the review message: a size warning (NOUP-3), a watermark flag (WMK-7), then a reminder from round 3 (IMG-4) or a warning on the last
 * round under the safety cap.
 */
export function roundNote(input: RoundNoteInput): { note_vi: string | null } {
  const lines = [...modelLines(input), sizeWarning(input.images, input.main_model), watermarkWarning(input.watermarks), roundLine(input)].filter((line): line is string => line !== null);
  return { note_vi: lines.length === 0 ? null : lines.join("\n") };
}
