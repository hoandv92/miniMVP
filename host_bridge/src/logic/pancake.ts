/**
 * Pancake `/SKU` quick reply (PCK-1; docs/contracts/launch_meta_pancake.md "Pancake /SKU"). Pure: decides whether the reply is
 * made, which photos and texts it holds and what the dedupe rules say; the sub-workflow only calls Pancake. The reply is made
 * once per SKU and fanpage, at the first post run; the system never edits it afterwards.
 */
import type { LogicIssue } from "./issue.js";
import { FIRST_RUN, OutboundAction, decideOutbound, outboundKey, type OutboundDecisionResult, type OutboundRow } from "./outbound.js";

/** Tag put on every template; flipping it to win / failed is Bắp Đại Ca's job on Pancake. */
export const PANCAKE_TAG = "TEST";
/** `quick_reply_images` must stay in this range (spec: the first 5-6 approved images). */
export const PANCAKE_PHOTOS_MIN = 5;
export const PANCAKE_PHOTOS_MAX = 6;
const IMAGE_EXTENSION = /\.(?:png|jpe?g|webp)$/i;

/** The three parts of the template, in order. */
export const PartKind = { Images: "images", Text: "text" } as const;
export type PartKind = (typeof PartKind)[keyof typeof PartKind];
export type PancakePart = { kind: typeof PartKind.Images; count: number } | { kind: typeof PartKind.Text; text: string };

export interface PancakePlanInput {
  sku: string;
  fanpage: string;
  /** Post run `NN` that just went out. */
  run_no: number;
  /** File names found in `02_images/approved/`. */
  images: readonly string[];
  quick_reply_images: number;
  intro_km: string;
  offer_km: string;
  rows: readonly OutboundRow[];
  dry_run: boolean;
  sku_pattern?: string | null;
}

export type PancakePlanResult =
  | { ok: true; run: false; reason: "not_first_run"; message_vi: string }
  | {
      ok: true;
      run: true;
      shortcut: string;
      tag: string;
      photos: string[];
      parts: PancakePart[];
      photos_decision: OutboundDecisionResult;
      quick_reply_decision: OutboundDecisionResult;
    }
  | { ok: false; error: LogicIssue };

const fail = (code: string, message_vi: string, action_vi: string): { ok: false; error: LogicIssue } => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const byName = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true, sensitivity: "base" });

export function pancakePlan(input: PancakePlanInput): PancakePlanResult {
  if (input.run_no !== FIRST_RUN) {
    return { ok: true, run: false, reason: "not_first_run", message_vi: `Lượt đăng ${input.run_no}: mẫu Pancake đã tạo ở lượt 01, không làm lại.` };
  }
  const keyed = outboundKey({ sku: input.sku, fanpage: input.fanpage, action: OutboundAction.PancakeQuickReply, sku_pattern: input.sku_pattern });
  if (!keyed.ok) {
    return keyed;
  }
  const count = input.quick_reply_images;
  if (!Number.isInteger(count) || count < PANCAKE_PHOTOS_MIN || count > PANCAKE_PHOTOS_MAX) {
    return fail("PANCAKE_IMAGE_COUNT_INVALID", `settings.quick_reply_images = ${String(count)} nằm ngoài ${PANCAKE_PHOTOS_MIN}–${PANCAKE_PHOTOS_MAX}.`, `Đặt quick_reply_images từ ${PANCAKE_PHOTOS_MIN} đến ${PANCAKE_PHOTOS_MAX} rồi chạy lại.`);
  }
  const available = input.images.map(text).filter((name) => IMAGE_EXTENSION.test(name)).sort(byName);
  if (available.length < PANCAKE_PHOTOS_MIN) {
    return fail(
      "PANCAKE_IMAGES_TOO_FEW",
      `Thư mục ảnh đã duyệt của ${keyed.sku} chỉ có ${available.length} ảnh, cần ít nhất ${PANCAKE_PHOTOS_MIN} cho mẫu Pancake.`,
      `Kiểm 02_images/approved của ${keyed.sku} rồi gõ /retry ${keyed.sku}.`,
    );
  }
  for (const key of ["intro_km", "offer_km"] as const) {
    if (text(input[key]) === "") {
      return fail("PANCAKE_TEXT_MISSING", `Thiếu văn bản ${key} của ${keyed.sku} (${keyed.fanpage}) cho mẫu Pancake.`, `Chạy lại bước viết và dịch Khmer cho ${keyed.sku} để có ${key}.`);
    }
  }
  const photos = available.slice(0, count);
  const decide = (action: typeof OutboundAction.PancakePhotos | typeof OutboundAction.PancakeQuickReply) =>
    decideOutbound({ sku: keyed.sku, fanpage: keyed.fanpage, action, rows: input.rows, dry_run: input.dry_run, sku_pattern: input.sku_pattern });
  const photosDecision = decide(OutboundAction.PancakePhotos);
  if (!photosDecision.ok) {
    return photosDecision;
  }
  const quickReplyDecision = decide(OutboundAction.PancakeQuickReply);
  if (!quickReplyDecision.ok) {
    return quickReplyDecision;
  }
  return {
    ok: true,
    run: true,
    shortcut: keyed.sku,
    tag: PANCAKE_TAG,
    photos,
    parts: [
      { kind: PartKind.Images, count: photos.length },
      { kind: PartKind.Text, text: text(input.intro_km) },
      { kind: PartKind.Text, text: text(input.offer_km) },
    ],
    photos_decision: photosDecision,
    quick_reply_decision: quickReplyDecision,
  };
}
