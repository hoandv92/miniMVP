/**
 * FLW-9 (amend 2026-12-04): every image Flow returns must have the job's aspect ratio. Agent mode states the ratio in
 * the prompt only (Settings are never opened), so a wrong image is refused here and the shot is run again.
 */

/** Relative difference allowed between the image's width/height and the wanted ratio (Flow sizes round to pixels). */
export const ASPECT_TOLERANCE = 0.02;

/** The ratios Flow offers (menu of 2026-12-04), used to name what an image really is. */
const FLOW_RATIOS = ["1:1", "3:4", "4:3", "9:16", "16:9", "2:3", "3:2", "4:5", "5:4", "21:9", "1:4", "4:1", "1:8", "8:1"] as const;
const RATIO_PATTERN = /^(\d+):(\d+)$/;

/** `"3:4"` → `0.75`; anything else than two positive whole numbers → null. */
export function parseAspectRatio(raw: string): number | null {
  const match = RATIO_PATTERN.exec(raw.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? width / height : null;
}

const close = (actual: number, wanted: number): boolean => Math.abs(actual - wanted) / wanted <= ASPECT_TOLERANCE;

/** The Flow ratio an image matches, e.g. `"16:9"`, or its pixel size `"1000×1700"` when it matches none. */
export function describeAspect(width: number, height: number): string {
  const actual = width / height;
  return FLOW_RATIOS.find((ratio) => close(actual, parseAspectRatio(ratio) ?? 0)) ?? `${width}×${height}`;
}

/** Null when the image has the wanted ratio (an unreadable wanted ratio is checked before Flow, never here). */
export function aspectMismatch(width: number, height: number, wanted: string): { actual: string; expected: string } | null {
  const ratio = parseAspectRatio(wanted);
  if (ratio === null || close(width / height, ratio)) return null;
  return { actual: describeAspect(width, height), expected: wanted.trim() };
}

/** The reject reason both collectors use for an image in the wrong ratio. */
export const WRONG_ASPECT_REASON = "wrong_aspect";

/** `" Có 1 ảnh bị loại vì sai tỉ lệ khung (ra 16:9, cần 1:1)."`, or "" when no image was refused for its ratio. */
export function wrongAspectNote(
  rejections: readonly { reason: string; width?: number | null; height?: number | null }[],
  wanted: string | undefined,
): string {
  const wrong = rejections.filter((entry) => entry.reason === WRONG_ASPECT_REASON && typeof entry.width === "number" && typeof entry.height === "number");
  if (wrong.length === 0 || wanted === undefined) return "";
  const actual = [...new Set(wrong.map((entry) => describeAspect(entry.width as number, entry.height as number)))].join(", ");
  return ` Có ${wrong.length} ảnh bị loại vì sai tỉ lệ khung (ra ${actual}, cần ${wanted.trim()}).`;
}
