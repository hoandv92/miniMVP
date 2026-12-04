/**
 * ImageCollector: takes the images of ONE shot from network records (Flow spec 7.6, 9).
 *
 * For each record, in order:
 *   1. only after Send (`isSubmitted`), never before (spec 9.2);
 *   2. drop network records whose long side is <= 512 px (history thumbnails, spec 9.3);
 *   3. stop once claimed + saved images reach `imagesPerShot` (extras stay unclaimed);
 *   4. normalize the URL to `=s0`, compute the image key, `tryClaim` atomically in the shared
 *      ClaimRegistry, which already holds the exclusions (history, uploads, images visible
 *      before Send). A refused claim claims nothing; two collectors never take one image (FR-06);
 *   5. download with the injected downloader (production: the browser context's request API);
 *   6. reject < 10,000 bytes or real long side < 1,024 px, read from the bytes themselves;
 *   7. write `image_<shotId>.<real ext>` (or `image_<shotId>_<i>of<n>.<ext>`) atomically
 *      inside the validated round folder.
 * A rejected download keeps its claim (the image is bad for everyone) and frees the slot.
 *
 * `wait()` polls (~800 ms with jitter) until enough images are saved, the signal aborts, or
 * 90 s pass; nothing is written after it returns.
 */
import { isAbsolute, join, relative, sep } from "node:path";
import type { APIRequestContext } from "playwright-core";
import { MAX_IMAGES_PER_SHOT, MIN_IMAGES_PER_SHOT } from "../job/validate.js";
import type { ImageRecord } from "../network/records.js";
import { type AtomicFs, type ShotError, writeFileAtomic } from "../store/manifest.js";
import { jitter, sleep } from "../timing.js";
import type { ClaimRegistry, Exclusions, ImageIdentity } from "./claims.js";
import { extractImageKey, normalizeImageUrl } from "./url.js";
import { aspectMismatch, WRONG_ASPECT_REASON, wrongAspectNote } from "./aspect.js";

/** Appendix B. */
export const MIN_IMAGE_BYTES = 10_000;
export const MIN_LONG_SIDE_PX = 1_024;
export const THUMBNAIL_MAX_LONG_SIDE_PX = 512;
export const COLLECT_TIMEOUT_MS = 90_000;
export const COLLECT_POLL_MS = 800;
/** Not in the spec: one original image is a few MB; 30 s covers a slow link without hanging the shot. */
export const DOWNLOAD_TIMEOUT_MS = 30_000;

const FILE_PREFIX = "image_";
/** Only these characters may reach a file name (no `:` alternate streams, no separators). */
const SAFE_FILE_TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const MS_PER_SECOND = 1000;

export const ImageFormat = { JPEG: "jpeg", PNG: "png", WEBP: "webp" } as const;
export type ImageFormatValue = (typeof ImageFormat)[keyof typeof ImageFormat];

const EXTENSION: Record<ImageFormatValue, string> = {
  [ImageFormat.JPEG]: "jpg",
  [ImageFormat.PNG]: "png",
  [ImageFormat.WEBP]: "webp",
};

export const RejectReason = {
  BEFORE_SEND: "before_send",
  THUMBNAIL_RECORD: "thumbnail_record",
  ENOUGH_ALREADY: "enough_already",
  CLAIMED_OR_EXCLUDED: "claimed_or_excluded",
  DOWNLOAD_FAILED: "download_failed",
  TOO_FEW_BYTES: "too_few_bytes",
  UNKNOWN_FORMAT: "unknown_format",
  TOO_FEW_PIXELS: "too_few_pixels",
  /** Not the job's aspect ratio (FLW-9, amend 2026-12-04). */
  WRONG_ASPECT: WRONG_ASPECT_REASON,
  WRITE_FAILED: "write_failed",
} as const;
export type RejectReasonValue = (typeof RejectReason)[keyof typeof RejectReason];

export const CollectStatus = {
  COMPLETE: "complete",
  /** Timed out with at least one image but fewer than requested. */
  PARTIAL: "partial",
  /** Timed out with no image. */
  NONE: "none",
  /** Stopped by the caller (e.g. a fatal RPC error from the observer). */
  ABORTED: "aborted",
} as const;
export type CollectStatusValue = (typeof CollectStatus)[keyof typeof CollectStatus];

export interface DownloadedImage {
  bytes: Uint8Array;
  contentType: string | null;
}

export type ImageDownloader = (url: string) => Promise<DownloadedImage>;

export interface CollectorClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  random(): number;
}

export interface ImageSize {
  format: ImageFormatValue;
  width: number;
  height: number;
}

export interface SavedImage {
  fileName: string;
  absolutePath: string;
  flowMediaId: string;
  imageKey: string | null;
  seed: number | null;
  prompt: string | null;
  width: number;
  height: number;
  bytes: number;
  format: ImageFormatValue;
}

/** Why a record was not taken. Never holds the signed URL. */
export interface Rejection {
  reason: RejectReasonValue;
  mediaId: string;
  imageKey?: string | null;
  width?: number | null;
  height?: number | null;
  bytes?: number;
  /** Error name/code only (download or write failures). */
  detail?: string;
}

export interface CollectResult {
  status: CollectStatusValue;
  images: SavedImage[];
  rejections: Rejection[];
  durationMs: number;
  /** Present for PARTIAL and NONE. */
  error?: ShotError;
}

export interface ImageCollectorOptions {
  shotId: string;
  imagesPerShot: number;
  /** Absolute round folder from `validateJob(...).outputDir`. */
  outputDir: string;
  /** Shared by every shot and job in the Project (spec 9.1). */
  claims: ClaimRegistry;
  /** True once Send was clicked for this shot (the observer / driver flag). */
  isSubmitted: () => boolean;
  download: ImageDownloader;
  /** Re-read before every batch: observer exclusions plus image keys visible before Send. */
  exclusions?: () => Exclusions;
  /** The job's aspect ratio, e.g. "1:1"; an image in another ratio is refused (FLW-9). Omitted: not checked. */
  aspectRatio?: string;
  clock?: Partial<CollectorClock>;
  fs?: Partial<AtomicFs>;
  timeoutMs?: number;
  pollMs?: number;
}

export interface WaitOptions {
  signal?: AbortSignal;
}

/* ---------- pure image header reader ---------- */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_IHDR_TYPE_OFFSET = 12;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
const PNG_MIN_LENGTH = 24;

const JPEG_MARKER = 0xff;
const JPEG_SOI = 0xd8;
const JPEG_EOI = 0xd9;
const JPEG_SOS = 0xda;
const JPEG_TEM = 0x01;
const JPEG_RST_FIRST = 0xd0;
const JPEG_RST_LAST = 0xd7;
const JPEG_SOF_FIRST = 0xc0;
const JPEG_SOF_LAST = 0xcf;
/** In the SOF range but not frame headers: DHT, JPG extension, DAC. */
const JPEG_NOT_SOF: ReadonlySet<number> = new Set([0xc4, 0xc8, 0xcc]);

const WEBP_FOURCC_OFFSET = 8;
const WEBP_CHUNK_OFFSET = 12;
const VP8_START_CODE = [0x9d, 0x01, 0x2a];
const VP8_START_OFFSET = 23;
const VP8_WIDTH_OFFSET = 26;
const VP8_HEIGHT_OFFSET = 28;
const VP8_DIMENSION_MASK = 0x3fff;
const VP8L_SIGNATURE = 0x2f;
const VP8L_SIGNATURE_OFFSET = 20;
const VP8L_BITS_OFFSET = 21;
const VP8L_DIMENSION_BITS = 14;
const VP8X_WIDTH_OFFSET = 24;
const VP8X_HEIGHT_OFFSET = 27;

function matches(bytes: Uint8Array, offset: number, expected: readonly number[]): boolean {
  if (offset + expected.length > bytes.length) return false;
  return expected.every((value, index) => bytes[offset + index] === value);
}

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  return matches(
    bytes,
    offset,
    [...text].map((char) => char.charCodeAt(0)),
  );
}

const u16be = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number): number => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number): number => u16le(b, at) | ((b[at + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, at: number): number => ((u16be(b, at) << 16) >>> 0) + u16be(b, at + 2);
const u32le = (b: Uint8Array, at: number): number => (u16le(b, at) + u16le(b, at + 2) * 0x10000) >>> 0;

function positive(format: ImageFormatValue, width: number, height: number): ImageSize | null {
  return width > 0 && height > 0 ? { format, width, height } : null;
}

function readPng(bytes: Uint8Array): ImageSize | null {
  if (bytes.length < PNG_MIN_LENGTH || !ascii(bytes, PNG_IHDR_TYPE_OFFSET, "IHDR")) return null;
  return positive(ImageFormat.PNG, u32be(bytes, PNG_WIDTH_OFFSET), u32be(bytes, PNG_HEIGHT_OFFSET));
}

function readJpeg(bytes: Uint8Array): ImageSize | null {
  let at = 2;
  while (at < bytes.length) {
    if (bytes[at] !== JPEG_MARKER) return null;
    while (bytes[at] === JPEG_MARKER) at += 1; // fill bytes
    const marker = bytes[at];
    at += 1;
    if (marker === undefined || marker === JPEG_EOI || marker === JPEG_SOS) return null;
    if (marker === JPEG_SOI || marker === JPEG_TEM || (marker >= JPEG_RST_FIRST && marker <= JPEG_RST_LAST)) continue;
    if (at + 2 > bytes.length) return null;
    const length = u16be(bytes, at);
    if (length < 2 || at + length > bytes.length) return null;
    if (marker >= JPEG_SOF_FIRST && marker <= JPEG_SOF_LAST && !JPEG_NOT_SOF.has(marker)) {
      // length(2) precision(1) height(2) width(2)
      if (length < 7) return null;
      return positive(ImageFormat.JPEG, u16be(bytes, at + 5), u16be(bytes, at + 3));
    }
    at += length;
  }
  return null;
}

function readWebp(bytes: Uint8Array): ImageSize | null {
  if (ascii(bytes, WEBP_CHUNK_OFFSET, "VP8 ")) {
    if (!matches(bytes, VP8_START_OFFSET, VP8_START_CODE) || bytes.length < VP8_HEIGHT_OFFSET + 2) return null;
    return positive(
      ImageFormat.WEBP,
      u16le(bytes, VP8_WIDTH_OFFSET) & VP8_DIMENSION_MASK,
      u16le(bytes, VP8_HEIGHT_OFFSET) & VP8_DIMENSION_MASK,
    );
  }
  if (ascii(bytes, WEBP_CHUNK_OFFSET, "VP8L")) {
    if (bytes[VP8L_SIGNATURE_OFFSET] !== VP8L_SIGNATURE || bytes.length < VP8L_BITS_OFFSET + 4) return null;
    const bits = u32le(bytes, VP8L_BITS_OFFSET);
    const width = (bits & VP8_DIMENSION_MASK) + 1;
    const height = ((bits >>> VP8L_DIMENSION_BITS) & VP8_DIMENSION_MASK) + 1;
    return positive(ImageFormat.WEBP, width, height);
  }
  if (ascii(bytes, WEBP_CHUNK_OFFSET, "VP8X")) {
    if (bytes.length < VP8X_HEIGHT_OFFSET + 3) return null;
    return positive(ImageFormat.WEBP, u24le(bytes, VP8X_WIDTH_OFFSET) + 1, u24le(bytes, VP8X_HEIGHT_OFFSET) + 1);
  }
  return null;
}

/** Format and pixel size from the file header (JPEG, PNG, WEBP); `null` when unknown or truncated. Pure. */
export function readImageSize(bytes: Uint8Array): ImageSize | null {
  if (!(bytes instanceof Uint8Array)) return null;
  if (matches(bytes, 0, PNG_SIGNATURE)) return readPng(bytes);
  if (matches(bytes, 0, [JPEG_MARKER, JPEG_SOI])) return readJpeg(bytes);
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, WEBP_FOURCC_OFFSET, "WEBP")) return readWebp(bytes);
  return null;
}

/* ---------- collector ---------- */

function longSide(width: number | null | undefined, height: number | null | undefined): number | null {
  return typeof width === "number" && typeof height === "number" ? Math.max(width, height) : null;
}

function failureName(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") return code;
  return error instanceof Error ? error.name : "unknown";
}

/** `1024` → `1.024` (Vietnamese thousands separator). */
function viNumber(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function isDirectChild(dir: string, target: string): boolean {
  const rel = relative(dir, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel) && !rel.includes(sep) && !rel.includes("/");
}

export class ImageCollector {
  readonly shotId: string;
  readonly imagesPerShot: number;
  private readonly outputDir: string;
  private readonly clock: CollectorClock;
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly saved: SavedImage[] = [];
  private readonly rejected: Rejection[] = [];
  private inFlight = 0;
  private closed = false;
  private writes: Promise<void> = Promise.resolve();
  private result: Promise<CollectResult> | null = null;

  constructor(private readonly options: ImageCollectorOptions) {
    const { shotId, imagesPerShot, outputDir } = options;
    if (typeof shotId !== "string" || !SAFE_FILE_TOKEN.test(shotId)) {
      throw new RangeError(`unsafe shotId for a file name: ${JSON.stringify(shotId)}`);
    }
    if (!Number.isInteger(imagesPerShot) || imagesPerShot < MIN_IMAGES_PER_SHOT || imagesPerShot > MAX_IMAGES_PER_SHOT) {
      throw new RangeError(`imagesPerShot must be ${MIN_IMAGES_PER_SHOT}-${MAX_IMAGES_PER_SHOT}, got ${imagesPerShot}`);
    }
    if (typeof outputDir !== "string" || !isAbsolute(outputDir)) {
      throw new RangeError("outputDir must be the absolute round folder from validateJob");
    }
    this.shotId = shotId;
    this.imagesPerShot = imagesPerShot;
    this.outputDir = outputDir;
    this.clock = { now: Date.now, sleep, random: Math.random, ...options.clock };
    this.timeoutMs = options.timeoutMs ?? COLLECT_TIMEOUT_MS;
    this.pollMs = options.pollMs ?? COLLECT_POLL_MS;
    this.applyExclusions();
  }

  /** Copies of the rejections so far (for logs and tests). */
  get rejections(): Rejection[] {
    return this.rejected.map((entry) => ({ ...entry }));
  }

  /** Resolves when every downloaded image queued so far has been checked and written (downloads still running are not awaited). */
  async whenIdle(): Promise<void> {
    let current: Promise<void>;
    do {
      current = this.writes;
      await current;
    } while (current !== this.writes);
  }

  /** Feeds network records (observer `onRecords`). Synchronous intake: claims happen here, downloads run after. */
  accept(records: readonly ImageRecord[]): void {
    if (this.closed || !Array.isArray(records)) return;
    this.applyExclusions();
    for (const record of records) {
      if (this.closed) return;
      this.consider(record);
    }
  }

  /** Waits for `imagesPerShot` images, an abort, or the timeout. Repeated calls share one result. */
  wait(options: WaitOptions = {}): Promise<CollectResult> {
    this.result ??= this.run(options.signal);
    return this.result;
  }

  private consider(record: ImageRecord): void {
    if (typeof record?.mediaId !== "string" || typeof record.url !== "string") return;
    const { mediaId } = record;
    if (!this.options.isSubmitted()) {
      this.reject({ reason: RejectReason.BEFORE_SEND, mediaId });
      return;
    }
    const recordLong = longSide(record.width, record.height);
    if (recordLong !== null && recordLong <= THUMBNAIL_MAX_LONG_SIDE_PX) {
      this.reject({ reason: RejectReason.THUMBNAIL_RECORD, mediaId, width: record.width, height: record.height });
      return;
    }
    if (this.saved.length + this.inFlight >= this.imagesPerShot) {
      this.reject({ reason: RejectReason.ENOUGH_ALREADY, mediaId });
      return;
    }
    const url = normalizeImageUrl(record.url);
    const imageKey = extractImageKey(url);
    const identity: ImageIdentity = imageKey === null ? { mediaId } : { mediaId, imageKey };
    if (!this.options.claims.tryClaim(identity)) {
      this.reject({ reason: RejectReason.CLAIMED_OR_EXCLUDED, mediaId, imageKey });
      return;
    }
    this.inFlight += 1;
    void this.fetch(record, url, imageKey);
  }

  private async fetch(record: ImageRecord, url: string, imageKey: string | null): Promise<void> {
    let downloaded: DownloadedImage;
    try {
      downloaded = await this.options.download(url);
    } catch (error) {
      this.inFlight -= 1;
      this.reject({ reason: RejectReason.DOWNLOAD_FAILED, mediaId: record.mediaId, imageKey, detail: failureName(error) });
      return;
    }
    this.writes = this.writes.then(() => this.store(record, imageKey, downloaded));
  }

  /** Runs serialized, so file indexes follow the save order without gaps. Never throws. */
  private async store(record: ImageRecord, imageKey: string | null, downloaded: DownloadedImage): Promise<void> {
    try {
      if (this.closed) return;
      const base = { mediaId: record.mediaId, imageKey };
      const bytes = downloaded?.bytes;
      if (!(bytes instanceof Uint8Array)) {
        this.reject({ ...base, reason: RejectReason.UNKNOWN_FORMAT });
        return;
      }
      if (bytes.byteLength < MIN_IMAGE_BYTES) {
        this.reject({ ...base, reason: RejectReason.TOO_FEW_BYTES, bytes: bytes.byteLength });
        return;
      }
      const size = readImageSize(bytes);
      if (size === null) {
        this.reject({ ...base, reason: RejectReason.UNKNOWN_FORMAT, bytes: bytes.byteLength });
        return;
      }
      if (Math.max(size.width, size.height) < MIN_LONG_SIDE_PX) {
        this.reject({ ...base, reason: RejectReason.TOO_FEW_PIXELS, width: size.width, height: size.height });
        return;
      }
      if (this.options.aspectRatio !== undefined && aspectMismatch(size.width, size.height, this.options.aspectRatio) !== null) {
        this.reject({ ...base, reason: RejectReason.WRONG_ASPECT, width: size.width, height: size.height });
        return;
      }
      const fileName = this.fileName(this.saved.length + 1, EXTENSION[size.format]);
      const absolutePath = join(this.outputDir, fileName);
      if (!isDirectChild(this.outputDir, absolutePath)) {
        this.reject({ ...base, reason: RejectReason.WRITE_FAILED, detail: "outside_output_dir" });
        return;
      }
      try {
        await writeFileAtomic(absolutePath, bytes, { fs: this.options.fs });
      } catch (error) {
        this.reject({ ...base, reason: RejectReason.WRITE_FAILED, detail: failureName(error) });
        return;
      }
      this.saved.push({
        fileName,
        absolutePath,
        flowMediaId: record.mediaId,
        imageKey,
        seed: record.seed,
        prompt: record.prompt,
        width: size.width,
        height: size.height,
        bytes: bytes.byteLength,
        format: size.format,
      });
    } finally {
      this.inFlight -= 1;
    }
  }

  private fileName(index: number, extension: string): string {
    const n = this.imagesPerShot;
    return n === 1 ? `${FILE_PREFIX}${this.shotId}.${extension}` : `${FILE_PREFIX}${this.shotId}_${index}of${n}.${extension}`;
  }

  private async run(signal: AbortSignal | undefined): Promise<CollectResult> {
    const startedAt = this.clock.now();
    const deadline = startedAt + this.timeoutMs;
    let aborted = false;
    while (this.saved.length < this.imagesPerShot) {
      if (signal?.aborted === true) {
        aborted = true;
        break;
      }
      const remaining = deadline - this.clock.now();
      if (remaining <= 0) break;
      await this.clock.sleep(Math.min(jitter(this.pollMs, this.clock.random), remaining));
    }
    this.closed = true;
    await this.writes; // a write already started finishes and is reported; queued ones are skipped
    const durationMs = this.clock.now() - startedAt;
    const images = this.saved.map((image) => ({ ...image }));
    const rejections = this.rejections;
    if (images.length >= this.imagesPerShot) {
      return { status: CollectStatus.COMPLETE, images, rejections, durationMs };
    }
    if (aborted) {
      return { status: CollectStatus.ABORTED, images, rejections, durationMs };
    }
    const status = images.length > 0 ? CollectStatus.PARTIAL : CollectStatus.NONE;
    return { status, images, rejections, durationMs, error: this.timeoutError(images.length) };
  }

  private timeoutError(savedCount: number): ShotError {
    const seconds = Math.round(this.timeoutMs / MS_PER_SECOND);
    const tooSmall = this.rejected.filter(
      (entry) => entry.reason === RejectReason.TOO_FEW_BYTES || entry.reason === RejectReason.TOO_FEW_PIXELS,
    ).length;
    const smallNote =
      (tooSmall > 0
        ? ` Có ${tooSmall} ảnh bị loại vì cạnh dài dưới ${viNumber(MIN_LONG_SIDE_PX)} px hoặc nhỏ hơn ${viNumber(MIN_IMAGE_BYTES)} byte.`
        : "") + wrongAspectNote(this.rejected, this.options.aspectRatio);
    if (savedCount === 0) {
      return {
        code: "FLOW_IMAGES_TIMEOUT",
        message_vi: `Chưa nhận được ảnh của cảnh ${this.shotId} sau ${seconds} giây.${smallNote}`,
        action_vi: "Kiểm tra cửa sổ Chrome của module Flow (ảnh có hiện ra không, có thông báo lỗi không), rồi chạy lại cảnh.",
      };
    }
    return {
      code: "FLOW_IMAGES_INCOMPLETE",
      message_vi: `Cảnh ${this.shotId} chỉ nhận được ${savedCount}/${this.imagesPerShot} ảnh hợp lệ sau ${seconds} giây.${smallNote}`,
      action_vi: "Ảnh đã lưu được giữ lại. Kiểm tra cửa sổ Chrome của module Flow, rồi chạy lại cảnh nếu cần đủ ảnh.",
    };
  }

  private applyExclusions(): void {
    const exclusions = this.options.exclusions?.();
    if (exclusions !== undefined) {
      this.options.claims.exclude(exclusions);
    }
  }

  private reject(entry: Rejection): void {
    if (!this.closed) {
      this.rejected.push(entry);
    }
  }
}

/** Production downloader: the Flow browser context's request API, so Google's cookies come along (spec 9.3). */
export function contextDownloader(request: Pick<APIRequestContext, "get">, timeoutMs = DOWNLOAD_TIMEOUT_MS): ImageDownloader {
  return async (url) => {
    const response = await request.get(url, { timeout: timeoutMs, failOnStatusCode: false });
    if (!response.ok()) {
      throw Object.assign(new Error(`image download failed with HTTP ${response.status()}`), {
        code: `HTTP_${response.status()}`,
      });
    }
    return { bytes: await response.body(), contentType: response.headers()["content-type"] ?? null };
  };
}
