/**
 * Scoring batches (NOUP-10, NOUP-11): the 2048 px images of a round (about 5.5 MB each) no longer fit one Gemini call, so the
 * scorer looks at up to 3 images per call, always together with the reference photos, and a batch gets fewer images when it
 * would go over the byte budget. Pure: image_round only gathers the sizes (`/files/image-sizes`) and loops over the answer.
 */
import type { LogicIssue } from "./issue.js";
import { SCORING_MAX_IMAGE_BYTES } from "./round-context.js";

export const SCORING_BATCH_SIZE = 3;

export interface ScoringImage {
  /** Position in the round's set (1-based): the `image_no` the scorer must answer with. */
  index: number;
  /** File size in bytes; null when it could not be read. */
  bytes: number | null;
}

export interface ScoringBatchInput {
  /** Total bytes of the reference photos sent with every batch. */
  reference_bytes: number;
  images: readonly ScoringImage[];
}

export type ScoringBatchPlan = { ok: true; batches: number[][] } | { ok: false; error: LogicIssue };

function fail(code: string, message_vi: string, action_vi: string): ScoringBatchPlan {
  return { ok: false, error: { code, message_vi, action_vi } };
}

const megabytes = (bytes: number): string => `${(bytes / 1_000_000).toFixed(1)} MB`;

/** Groups the images in order: up to SCORING_BATCH_SIZE per batch, never over SCORING_MAX_IMAGE_BYTES with the references. */
export function planScoringBatches(input: ScoringBatchInput): ScoringBatchPlan {
  if (input.images.length === 0) {
    return fail("SCORING_NO_IMAGES", "Vòng ảnh không có ảnh nào để chấm điểm.", "Kiểm thư mục vòng ảnh rồi gõ /retry.");
  }
  if (new Set(input.images.map((image) => image.index)).size !== input.images.length) {
    return fail("SCORING_DUPLICATE_INDEX", "Hai ảnh của vòng có cùng số thứ tự, không chia lượt chấm điểm được.", "Báo MeoHuHong kiểm lại danh sách ảnh của vòng rồi gõ /retry.");
  }
  const batches: number[][] = [];
  let current: number[] = [];
  let used = input.reference_bytes;
  for (const image of input.images) {
    if (image.bytes === null) {
      return fail("SCORING_IMAGE_UNREADABLE", `Không đọc được dung lượng ảnh ${image.index} của vòng để chia lượt chấm điểm.`, "Kiểm file ảnh trong thư mục vòng rồi gõ /retry.");
    }
    if (input.reference_bytes + image.bytes > SCORING_MAX_IMAGE_BYTES) {
      return fail(
        "SCORING_IMAGE_TOO_BIG",
        `Ảnh ${image.index} (${megabytes(image.bytes)}) cộng ảnh tham chiếu (${megabytes(input.reference_bytes)}) vượt giới hạn ${megabytes(SCORING_MAX_IMAGE_BYTES)} của một lần chấm điểm, dù chỉ gửi một ảnh.`,
        "Giảm số hoặc dung lượng ảnh tham chiếu của SKU (01_analysis/reference) rồi gõ /retry.",
      );
    }
    if (current.length >= SCORING_BATCH_SIZE || used + image.bytes > SCORING_MAX_IMAGE_BYTES) {
      batches.push(current);
      current = [];
      used = input.reference_bytes;
    }
    current.push(image.index);
    used += image.bytes;
  }
  batches.push(current);
  return { ok: true, batches };
}
