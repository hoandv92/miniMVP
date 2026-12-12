import { appendFile, mkdir, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ImageFormat, readImageSize } from "../flow/images/collector.js";
import { writeFileAtomic } from "../flow/store/manifest.js";
import { LOG_DIR_NAME, LOG_TIMEZONE } from "../http/log.js";
import { analyseWatermark, WatermarkOutcome, type WatermarkOutcomeValue } from "../logic/watermark-detect.js";
import { loadSparkleMask, WatermarkKind, type WatermarkKindValue } from "../logic/watermark-mask.js";
import { decodePng, encodePng } from "./png.js";
import { DataArea, resolveSkuPath } from "./paths.js";

/** WMK-9: the file Flow downloaded is kept here, next to the cleaned image, before the image is changed. */
export const ORIGINAL_DIR_NAME = "original";
/** WMK-10: one line per image goes to `<dataRoot>/logs/watermark-<date>.jsonl`. */
export const WATERMARK_LOG_PREFIX = "watermark-";
export const WATERMARK_LOG_EXTENSION = ".jsonl";
/** Why an image the detector would clean was left alone (WMK-12). */
export const WatermarkReason = { Disabled: "disabled", Unreadable: "unreadable" } as const;

export interface WatermarkImageResult {
  /** Relative to the SKU folder, as given. */
  file: string;
  width: number | null;
  height: number | null;
  kind: WatermarkKindValue;
  outcome: WatermarkOutcomeValue;
  /** Time spent on this image, in milliseconds. */
  ms: number;
  reason?: string;
}

export interface CleanWatermarksResult {
  sku: string;
  images: WatermarkImageResult[];
}

export interface CleanWatermarksOptions {
  /** False = the WMK-12 switch is off: nothing is changed, but the mark that was seen is still reported. */
  enabled: boolean;
  skuPattern?: RegExp;
  now?: () => Date;
}

function logDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: LOG_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/**
 * WMK-5/9/10/12: runs the watermark decision on each image of a round (paths relative to the SKU folder). Only an image the
 * detector is sure about is changed, and only after the Flow original (the bytes just read) is written to `original/`, replacing the
 * original of an earlier generation of the same file name (a second run on an image it already cleaned finds `clean` and keeps it). Every other image stays byte for byte, and each image gets one log line without pixels.
 * A path outside the SKU folder is refused (PathGuardError).
 */
export async function cleanRoundWatermarks(dataRoot: string, sku: string, files: readonly string[], options: CleanWatermarksOptions): Promise<CleanWatermarksResult> {
  const now = options.now ?? (() => new Date());
  const fullPaths = files.map((file) => resolveSkuPath(dataRoot, sku, file, { area: DataArea.Sku, skuPattern: options.skuPattern }));
  const images: WatermarkImageResult[] = [];
  for (const [index, file] of files.entries()) {
    const full = fullPaths[index] as string;
    const started = performance.now();
    const result = await cleanOne(full, file, options.enabled);
    result.ms = Math.round(performance.now() - started);
    images.push(result);
    await writeLogLine(dataRoot, sku, result, now());
  }
  return { sku, images };
}

async function cleanOne(full: string, file: string, enabled: boolean): Promise<WatermarkImageResult> {
  const base: WatermarkImageResult = { file, width: null, height: null, kind: WatermarkKind.None, outcome: WatermarkOutcome.UnsupportedFormat, ms: 0 };
  let bytes: Buffer;
  try {
    bytes = await readFile(full);
  } catch {
    return { ...base, reason: WatermarkReason.Unreadable };
  }
  // The header alone tells a size that has no mask (896x1200, 1792x2400...): do not inflate millions of pixels to say so.
  const header = readImageSize(bytes);
  if (header !== null && header.format === ImageFormat.PNG && (header.width !== header.height || loadSparkleMask(header.width) === null)) {
    return { ...base, width: header.width, height: header.height, outcome: WatermarkOutcome.UnsupportedSize };
  }
  let image: ReturnType<typeof decodePng>;
  try {
    image = decodePng(bytes);
  } catch {
    return { ...base, reason: WatermarkReason.Unreadable };
  }
  const analysis = analyseWatermark(image);
  const result: WatermarkImageResult = { ...base, width: image.width, height: image.height, kind: analysis.kind, outcome: analysis.outcome };
  if (analysis.outcome !== WatermarkOutcome.Removed || analysis.cleaned === null) return result;
  if (!enabled) return { ...result, outcome: WatermarkOutcome.Uncertain, reason: WatermarkReason.Disabled };

  // The original is the very bytes just analysed. An image that was cleaned before analyses as `clean`, so this point is reached only
  // for a file Flow just wrote: a round run again (/retry) must replace the original of the previous generation, not keep it.
  await writeFileAtomic(join(dirname(full), ORIGINAL_DIR_NAME, basename(full)), bytes);
  // `cleaned` comes from `decodePng`, so it has 3 or 4 channels.
  const { width, height, data } = analysis.cleaned;
  await writeFileAtomic(full, encodePng({ width, height, channels: image.channels, data }));
  return result;
}

async function writeLogLine(dataRoot: string, sku: string, result: WatermarkImageResult, at: Date): Promise<void> {
  const dir = join(dataRoot, LOG_DIR_NAME);
  try {
    await mkdir(dir, { recursive: true });
    const line = { ts: at.toISOString(), sku, file: result.file, width: result.width, height: result.height, kind: result.kind, outcome: result.outcome, ms: result.ms, ...(result.reason ? { reason: result.reason } : {}) };
    await appendFile(join(dir, `${WATERMARK_LOG_PREFIX}${logDate(at)}${WATERMARK_LOG_EXTENSION}`), `${JSON.stringify(line)}\n`);
  } catch {
    // A log failure must never undo or hide the image work.
  }
}
