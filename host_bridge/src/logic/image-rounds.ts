/**
 * Image round rules (LOGIC-1, decision 0008): settings limits, the next round after feedback or a full redo, and the state
 * restored on /retry. Moved out of the image_generation Code nodes; pure.
 */

export const DEFAULT_IMAGES_PER_SET = 6;
/** Safety cap only (IMG-4, amend 2026-12-02): rounds end when Bắp Đại Ca approves; the cap guards against endless mis-clicks. */
export const DEFAULT_MAX_IMAGE_ROUNDS = 10;
/** From this round on, the review message reminds that the set has gone through many rounds. */
export const IMAGE_ROUND_REMINDER_FROM = 3;
export const DEFAULT_QUICK_REPLY_IMAGES = 6;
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
}

export interface SettingsInput {
  images_per_set?: unknown;
  max_image_rounds?: unknown;
  quick_reply_images?: unknown;
  start_round?: unknown;
}

export type SettingsResult = { ok: true; settings: ImageSettings } | { ok: false; error: { code: string; message_vi: string; action_vi: string } };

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

/** Reads `settings.images_per_set`, `max_image_rounds`, `quick_reply_images` (1–20 each) and the round to start at. */
export function resolveImageSettings(input: SettingsInput): SettingsResult {
  try {
    const images_per_set = boundedInteger(input.images_per_set, DEFAULT_IMAGES_PER_SET, "images_per_set");
    const max_image_rounds = boundedInteger(input.max_image_rounds, DEFAULT_MAX_IMAGE_ROUNDS, "max_image_rounds");
    const quick_reply_images = boundedInteger(input.quick_reply_images, DEFAULT_QUICK_REPLY_IMAGES, "quick_reply_images");
    const rawStart = Number(input.start_round ?? FIRST_ROUND);
    const start_round = Number.isFinite(rawStart) && rawStart >= FIRST_ROUND ? Math.min(Math.floor(rawStart), max_image_rounds) : FIRST_ROUND;
    return { ok: true, settings: { images_per_set, max_image_rounds, quick_reply_images, start_round } };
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

export interface RoundNoteInput {
  round: number;
  max_image_rounds: number;
}

/** Extra line of the review message (IMG-4): a reminder from round 3, and a warning on the last round under the safety cap. */
export function roundNote(input: RoundNoteInput): { note_vi: string | null } {
  if (input.round >= input.max_image_rounds) {
    return {
      note_vi: `⚠️ Đây là vòng cuối theo trần an toàn (settings.max_image_rounds = ${input.max_image_rounds}). Muốn thêm vòng thì tăng số này rồi /retry; hoặc bấm "Lấy prompt" để làm tay.`,
    };
  }
  if (input.round >= IMAGE_ROUND_REMINDER_FROM) {
    return {
      note_vi: `⏳ Đã ${input.round} vòng. Nếu lỗi cứ lặp lại, cân nhắc "Làm lại cả bộ" (bối cảnh mới) hoặc bấm "Lấy prompt" để làm tay.`,
    };
  }
  return { note_vi: null };
}
