/**
 * AgentBatchCollector: the images of ONE Agent batch (FLW-1, FLW-3, FLW-4 amended 2026-11-19; Flow spec 8.4 steps
 * 6 and 9, 9.1–9.3). One image per shot, ≤ 5 shots, one Send.
 *
 * Intake (`accept`, observer `onRecords` of an Agent scene), per record, in order:
 *   1. only after Send (`isSubmitted`), never before (spec 9.2);
 *   2. the same image again (same mediaId or image key, e.g. `as29s` and `bOKtO` both deliver it) is skipped quietly;
 *   3. network records whose long side is ≤ 512 px are dropped (thumbnails, spec 9.3);
 *   4. `tryClaim` in the Project's shared ClaimRegistry, which already holds the exclusions (history, uploads, the DOM
 *      baseline taken before Send). A refused claim claims nothing; two collectors never take one image (FR-06);
 *   5. download in the background with the injected downloader (URL rules of images/url.ts: `=s0` for asset URLs,
 *      `flow-content.google` signed URLs exactly as delivered), then check: ≥ 10,000 bytes, real long side ≥ 1,024 px
 *      read from the bytes, and not byte-identical to an image already taken. A rejected image keeps its claim.
 * Nothing is mapped or written during intake.
 *
 * `wait()` polls (~1 s with jitter) until the verified images map to EVERY shot, the signal aborts (fatal RPC error),
 * the Agent chat shows a new failure, or 150 s pass; on each poll it may ask the driver for one "See all" (the driver
 * caps the clicks per batch). Then, once: map the verified images to the shots (agent/mapping.ts: `[SHOT_ID]`, then
 * similarity ≥ 0.35, NO FIFO) and write `image_<shotId>.<real ext>` atomically for each mapped shot. Nothing is
 * written after `wait()` returns. Shots left without image get a Vietnamese error, except after an abort or unusual
 * activity, where the guard decides (breaker ⇒ shots back to `pending`).
 */
import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import {
  type CollectorClock,
  type DownloadedImage,
  type ImageDownloader,
  type ImageFormatValue,
  MIN_IMAGE_BYTES,
  MIN_LONG_SIDE_PX,
  readImageSize,
  type SavedImage,
  THUMBNAIL_MAX_LONG_SIDE_PX,
} from "../images/collector.js";
import type { ClaimRegistry, Exclusions, ImageIdentity } from "../images/claims.js";
import { extractImageKey, normalizeImageUrl } from "../images/url.js";
import type { ImageRecord } from "../network/records.js";
import { type AtomicFs, type ShotError, writeFileAtomic } from "../store/manifest.js";
import { jitter, sleep } from "../timing.js";
import { AgentChatSignal, type AgentChatSignalValue, agentChatShotError } from "./chat.js";
import { type MappingMethodValue, mapImagesToShots, SIMILARITY_THRESHOLD } from "./mapping.js";
import { type AgentShot, MAX_AGENT_BATCH_SHOTS, SHOT_ID_PATTERN } from "./prompt.js";
import { aspectMismatch, WRONG_ASPECT_REASON, wrongAspectNote } from "../images/aspect.js";

/** Spec 8.4 step 6, appendix B: the Agent wait after Send. */
export const AGENT_COLLECT_TIMEOUT_MS = 150_000;
/** Spec 8.4 step 6: polling beat. */
export const AGENT_COLLECT_POLL_MS = 1_000;

const FILE_PREFIX = "image_";
const MS_PER_SECOND = 1000;
const EXTENSION: Record<ImageFormatValue, string> = { jpeg: "jpg", png: "png", webp: "webp" };

export const AgentRejectReason = {
  BEFORE_SEND: "before_send",
  THUMBNAIL_RECORD: "thumbnail_record",
  CLAIMED_OR_EXCLUDED: "claimed_or_excluded",
  DOWNLOAD_FAILED: "download_failed",
  TOO_FEW_BYTES: "too_few_bytes",
  UNKNOWN_FORMAT: "unknown_format",
  TOO_FEW_PIXELS: "too_few_pixels",
  /** Not the job's aspect ratio (FLW-9, amend 2026-12-04). */
  WRONG_ASPECT: WRONG_ASPECT_REASON,
  /** Same bytes as an image already taken in this batch. */
  DUPLICATE_CONTENT: "duplicate_content",
  /** Still downloading when the wait ended; never saved. */
  DOWNLOAD_PENDING: "download_pending",
} as const;
export type AgentRejectReasonValue = (typeof AgentRejectReason)[keyof typeof AgentRejectReason];

export const AgentCollectStatus = {
  /** Every shot has its image. */
  COMPLETE: "complete",
  /** Timed out with at least one shot saved. */
  PARTIAL: "partial",
  /** Timed out with no shot saved. */
  NONE: "none",
  /** Stopped by the caller (fatal RPC error); the guard decides. */
  ABORTED: "aborted",
  /** The Agent chat showed a generic failure: batch error, not a breaker trip. */
  CHAT_FAILED: "chat_failed",
  /** The Agent chat showed the unusual-activity sentence: the guard trips the breaker. */
  UNUSUAL_ACTIVITY: "unusual_activity",
  /** The model is out of quota (Flow's notice appeared after Send): the runner switches model, not a breaker trip. */
  QUOTA_EXHAUSTED: "quota_exhausted",
} as const;
export type AgentCollectStatusValue = (typeof AgentCollectStatus)[keyof typeof AgentCollectStatus];

export const AgentCollectErrorCode = {
  /** Images came, none of them maps to this shot (no tag, similarity < 0.35). */
  SHOT_UNMAPPED: "FLOW_AGENT_SHOT_UNMAPPED",
  /** No usable image at all for this shot within 150 s. */
  IMAGES_TIMEOUT: "FLOW_AGENT_IMAGES_TIMEOUT",
  CHAT_FAILURE: "FLOW_AGENT_CHAT_ERROR",
  /** Flow says the model has no images left for this 24-hour window (spec FMS-5). */
  QUOTA_EXHAUSTED: "FLOW_MODEL_QUOTA_EXHAUSTED",
  WRITE_FAILED: "FLOW_IMAGE_WRITE_FAILED",
} as const;

/** Why a record was not taken. Never holds the signed URL. */
export interface AgentRejection {
  reason: AgentRejectReasonValue;
  mediaId: string;
  imageKey?: string | null;
  width?: number | null;
  height?: number | null;
  bytes?: number;
  /** Error name/code only. */
  detail?: string;
}

/** A verified image that no shot took (extra, unmatched, or without prompt). Never holds the URL. */
export interface AgentExtraImage {
  mediaId: string;
  imageKey: string | null;
  sourceRpcId: string;
  prompt: string | null;
}

export interface AgentShotResult {
  shotId: string;
  image: SavedImage | null;
  method: MappingMethodValue | null;
  score: number;
  /** Set for a shot without image after a timeout, a chat failure or a write failure; null otherwise. */
  error: ShotError | null;
}

export interface AgentCollectResult {
  status: AgentCollectStatusValue;
  /** One per shot, in batch order. */
  shots: AgentShotResult[];
  extras: AgentExtraImage[];
  rejections: AgentRejection[];
  durationMs: number;
  /** "See all" clicks that the driver reported as done during this wait. */
  seeAllClicks: number;
  chatSignal: AgentChatSignalValue | null;
  /** Set when the wait stopped because Flow reported the model out of quota (hours to reset, null when Flow gave none). */
  quota: { resets_in_hours: number | null } | null;
}

export interface AgentBatchCollectorOptions {
  /** The batch's shots (1–5), same ids and scene sentences as the pasted batch prompt. */
  shots: readonly AgentShot[];
  /** Absolute round folder from `validateJob(...).outputDir`. */
  outputDir: string;
  /** Shared by every shot, batch and job in the Project (spec 9.1). */
  claims: ClaimRegistry;
  /** True once Send was clicked for this batch (the observer / driver flag). */
  isSubmitted: () => boolean;
  download: ImageDownloader;
  /** Re-read before every intake: observer exclusions plus the DOM baseline keys (AgentPageWatch). */
  exclusions?: () => Exclusions;
  /** Driver "See all" (`FlowPageDriver.clickSeeAll`, capped per batch); true when a click happened. */
  seeAll?: () => Promise<boolean>;
  /** New Agent chat failure since the pre-Send baseline (`AgentPageWatch.checkChat`). */
  checkChat?: () => Promise<AgentChatSignalValue | null>;
  /** New "out of quota" notice since the pre-Send baseline (`AgentPageWatch.checkQuota`); null or absent: none. */
  checkQuota?: () => Promise<{ exhausted: true; resets_in_hours: number | null } | null>;
  /** The job's aspect ratio, e.g. "1:1"; an image in another ratio is refused (FLW-9). Omitted: not checked. */
  aspectRatio?: string;
  clock?: Partial<CollectorClock>;
  fs?: Partial<AtomicFs>;
  timeoutMs?: number;
  pollMs?: number;
}

export interface AgentWaitOptions {
  signal?: AbortSignal;
}

const CandidateState = { DOWNLOADING: "downloading", VERIFIED: "verified", REJECTED: "rejected" } as const;
type CandidateStateValue = (typeof CandidateState)[keyof typeof CandidateState];

interface Candidate {
  /** Mapping identity: the mediaId. */
  key: string;
  prompt: string | null;
  record: ImageRecord;
  imageKey: string | null;
  state: CandidateStateValue;
  bytes?: Uint8Array;
  format?: ImageFormatValue;
  width?: number;
  height?: number;
}

const StopReason = {
  COMPLETE: "complete",
  TIMEOUT: "timeout",
  ABORTED: "aborted",
  CHAT: "chat",
  QUOTA: "quota",
} as const;
type StopReasonValue = (typeof StopReason)[keyof typeof StopReason];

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

/** `0.35` → `0,35`. */
function viDecimal(value: number): string {
  return String(value).replace(".", ",");
}

function validateShots(shots: readonly AgentShot[]): void {
  if (!Array.isArray(shots) || shots.length < 1 || shots.length > MAX_AGENT_BATCH_SHOTS) {
    throw new RangeError(`an Agent batch has 1-${MAX_AGENT_BATCH_SHOTS} shots, got ${Array.isArray(shots) ? shots.length : "none"}`);
  }
  const seen = new Set<string>();
  for (const shot of shots) {
    if (typeof shot?.shotId !== "string" || !SHOT_ID_PATTERN.test(shot.shotId)) {
      throw new RangeError(`unsafe shotId for a file name: ${JSON.stringify(shot?.shotId)}`);
    }
    if (seen.has(shot.shotId)) {
      throw new RangeError(`duplicate shotId in an Agent batch: ${shot.shotId}`);
    }
    seen.add(shot.shotId);
  }
}

export class AgentBatchCollector {
  private readonly shots: readonly AgentShot[];
  private readonly outputDir: string;
  private readonly clock: CollectorClock;
  private readonly timeoutMs: number;
  private readonly pollMs: number;
  private readonly candidates: Candidate[] = [];
  private readonly seenMedia = new Set<string>();
  private readonly seenKeys = new Set<string>();
  private readonly hashes = new Set<string>();
  private readonly rejected: AgentRejection[] = [];
  private seeAllClicks = 0;
  private closed = false;
  private result: Promise<AgentCollectResult> | null = null;

  constructor(private readonly options: AgentBatchCollectorOptions) {
    validateShots(options.shots);
    if (typeof options.outputDir !== "string" || !isAbsolute(options.outputDir)) {
      throw new RangeError("outputDir must be the absolute round folder from validateJob");
    }
    this.shots = options.shots.map((shot) => ({ shotId: shot.shotId, promptText: shot.promptText }));
    this.outputDir = options.outputDir;
    this.clock = { now: Date.now, sleep, random: Math.random, ...options.clock };
    this.timeoutMs = options.timeoutMs ?? AGENT_COLLECT_TIMEOUT_MS;
    this.pollMs = options.pollMs ?? AGENT_COLLECT_POLL_MS;
    this.applyExclusions();
  }

  /** Copies of the rejections so far (for logs and tests). */
  get rejections(): AgentRejection[] {
    return this.rejected.map((entry) => ({ ...entry }));
  }

  /**
   * Lets downloads that already resolved finish their checks. Downloads still running are not awaited (a stuck one
   * is bounded by the downloader's own timeout: `contextDownloader`, 30 s).
   */
  async whenIdle(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  /** Feeds network records (observer `onRecords` of an Agent scene). Claims happen here; downloads run after. */
  accept(records: readonly ImageRecord[]): void {
    if (this.closed || !Array.isArray(records)) return;
    this.applyExclusions();
    for (const record of records) {
      if (this.closed) return;
      this.consider(record);
    }
  }

  /** Waits for every shot, an abort, a chat failure or the timeout. Repeated calls share one result. */
  wait(options: AgentWaitOptions = {}): Promise<AgentCollectResult> {
    this.result ??= this.run(options.signal);
    return this.result;
  }

  private consider(record: ImageRecord): void {
    if (typeof record?.mediaId !== "string" || typeof record.url !== "string") return;
    const { mediaId } = record;
    if (!this.options.isSubmitted()) {
      this.reject({ reason: AgentRejectReason.BEFORE_SEND, mediaId });
      return;
    }
    const url = normalizeImageUrl(record.url);
    const imageKey = extractImageKey(url);
    if (this.seenMedia.has(mediaId) || (imageKey !== null && this.seenKeys.has(imageKey))) {
      return; // the same image from another frame (as29s and bOKtO)
    }
    this.seenMedia.add(mediaId);
    if (imageKey !== null) this.seenKeys.add(imageKey);
    const recordLong = longSide(record.width, record.height);
    if (recordLong !== null && recordLong <= THUMBNAIL_MAX_LONG_SIDE_PX) {
      this.reject({ reason: AgentRejectReason.THUMBNAIL_RECORD, mediaId, width: record.width, height: record.height });
      return;
    }
    const identity: ImageIdentity = imageKey === null ? { mediaId } : { mediaId, imageKey };
    if (!this.options.claims.tryClaim(identity)) {
      this.reject({ reason: AgentRejectReason.CLAIMED_OR_EXCLUDED, mediaId, imageKey });
      return;
    }
    const candidate: Candidate = { key: mediaId, prompt: record.prompt, record, imageKey, state: CandidateState.DOWNLOADING };
    this.candidates.push(candidate);
    void this.fetch(candidate, url);
  }

  private async fetch(candidate: Candidate, url: string): Promise<void> {
    const base = { mediaId: candidate.record.mediaId, imageKey: candidate.imageKey };
    let downloaded: DownloadedImage;
    try {
      downloaded = await this.options.download(url);
    } catch (error) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.DOWNLOAD_FAILED, detail: failureName(error) });
      return;
    }
    const bytes = downloaded?.bytes;
    if (!(bytes instanceof Uint8Array)) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.UNKNOWN_FORMAT });
      return;
    }
    if (bytes.byteLength < MIN_IMAGE_BYTES) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.TOO_FEW_BYTES, bytes: bytes.byteLength });
      return;
    }
    const size = readImageSize(bytes);
    if (size === null) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.UNKNOWN_FORMAT, bytes: bytes.byteLength });
      return;
    }
    if (Math.max(size.width, size.height) < MIN_LONG_SIDE_PX) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.TOO_FEW_PIXELS, width: size.width, height: size.height });
      return;
    }
    if (this.options.aspectRatio !== undefined && aspectMismatch(size.width, size.height, this.options.aspectRatio) !== null) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.WRONG_ASPECT, width: size.width, height: size.height });
      return;
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (this.hashes.has(hash)) {
      this.settle(candidate, { ...base, reason: AgentRejectReason.DUPLICATE_CONTENT });
      return;
    }
    if (this.closed) return; // the wait is over: nothing new is taken
    this.hashes.add(hash);
    Object.assign(candidate, { state: CandidateState.VERIFIED, bytes, format: size.format, width: size.width, height: size.height });
  }

  /** Marks a failed candidate rejected (it keeps its claim: the image is bad for everyone). */
  private settle(candidate: Candidate, rejection: AgentRejection): void {
    if (this.closed) return;
    candidate.state = CandidateState.REJECTED;
    this.reject(rejection);
  }

  private verified(): Candidate[] {
    return this.candidates.filter((candidate) => candidate.state === CandidateState.VERIFIED);
  }

  private allShotsMapped(): boolean {
    const mapping = mapImagesToShots(this.verified(), this.shots);
    return mapping.shots.every((shot) => shot.image !== null);
  }

  private async run(signal: AbortSignal | undefined): Promise<AgentCollectResult> {
    const startedAt = this.clock.now();
    const deadline = startedAt + this.timeoutMs;
    let reason: StopReasonValue = StopReason.TIMEOUT;
    let chatSignal: AgentChatSignalValue | null = null;
    let quota: { resets_in_hours: number | null } | null = null;
    for (;;) {
      if (signal?.aborted === true) {
        reason = StopReason.ABORTED;
        break;
      }
      if (this.allShotsMapped()) {
        reason = StopReason.COMPLETE;
        break;
      }
      chatSignal = await this.readChat();
      if (chatSignal !== null) {
        reason = StopReason.CHAT;
        break;
      }
      quota = await this.readQuota();
      if (quota !== null) {
        reason = StopReason.QUOTA;
        break;
      }
      const remaining = deadline - this.clock.now();
      if (remaining <= 0) break;
      await this.clickSeeAll();
      await this.clock.sleep(Math.min(jitter(this.pollMs, this.clock.random), Math.max(remaining, 0)));
    }
    this.closed = true;
    for (const candidate of this.candidates) {
      if (candidate.state === CandidateState.DOWNLOADING) {
        this.rejected.push({ reason: AgentRejectReason.DOWNLOAD_PENDING, mediaId: candidate.record.mediaId, imageKey: candidate.imageKey });
      }
    }
    const verified = this.verified();
    const mapping = mapImagesToShots(verified, this.shots);
    const shots: AgentShotResult[] = [];
    for (const entry of mapping.shots) {
      shots.push(await this.save(entry.shotId, entry.image, entry.method, entry.score));
    }
    const extras = mapping.unassigned.map((candidate) => ({
      mediaId: candidate.record.mediaId,
      imageKey: candidate.imageKey,
      sourceRpcId: candidate.record.sourceRpcId,
      prompt: candidate.record.prompt,
    }));
    for (const shot of shots) {
      if (shot.image === null && shot.error === null) {
        shot.error = this.missingError(shot.shotId, reason, chatSignal, extras.length);
      }
    }
    return {
      status: this.statusOf(shots, reason, chatSignal),
      shots,
      extras,
      rejections: this.rejections,
      durationMs: this.clock.now() - startedAt,
      seeAllClicks: this.seeAllClicks,
      chatSignal,
      quota,
    };
  }

  private async save(shotId: string, candidate: Candidate | null, method: MappingMethodValue | null, score: number): Promise<AgentShotResult> {
    if (candidate === null || candidate.bytes === undefined || candidate.format === undefined) {
      return { shotId, image: null, method: null, score: 0, error: null };
    }
    const fileName = `${FILE_PREFIX}${shotId}.${EXTENSION[candidate.format]}`;
    const absolutePath = join(this.outputDir, fileName);
    try {
      await writeFileAtomic(absolutePath, candidate.bytes, { fs: this.options.fs });
    } catch (error) {
      return {
        shotId,
        image: null,
        method: null,
        score: 0,
        error: {
          code: AgentCollectErrorCode.WRITE_FAILED,
          message_vi: `Không ghi được ảnh của cảnh ${shotId} vào thư mục vòng (${failureName(error)}).`,
          action_vi: "Kiểm tra ổ đĩa còn chỗ và quyền ghi thư mục dữ liệu, rồi chạy lại cảnh này.",
        },
      };
    }
    return {
      shotId,
      method,
      score,
      error: null,
      image: {
        fileName,
        absolutePath,
        flowMediaId: candidate.record.mediaId,
        imageKey: candidate.imageKey,
        seed: candidate.record.seed,
        prompt: candidate.record.prompt,
        width: candidate.width ?? 0,
        height: candidate.height ?? 0,
        bytes: candidate.bytes.byteLength,
        format: candidate.format,
      },
    };
  }

  private missingError(shotId: string, reason: StopReasonValue, chatSignal: AgentChatSignalValue | null, extras: number): ShotError | null {
    if (reason === StopReason.ABORTED || chatSignal === AgentChatSignal.UNUSUAL_ACTIVITY) {
      return null; // the guard decides (breaker ⇒ pending)
    }
    if (reason === StopReason.QUOTA) {
      return {
        code: AgentCollectErrorCode.QUOTA_EXHAUSTED,
        message_vi: `Flow báo model đang dùng hết hạn mức 24 giờ nên cảnh ${shotId} chưa có ảnh.`,
        action_vi: "Runner tự chuyển sang model dự phòng nếu job có; nếu không, gõ /retry sau giờ Flow đặt lại hạn mức.",
      };
    }
    if (reason === StopReason.CHAT) {
      return agentChatShotError(shotId);
    }
    const seconds = Math.round(this.timeoutMs / MS_PER_SECOND);
    const tooSmall = this.rejected.filter(
      (entry) => entry.reason === AgentRejectReason.TOO_FEW_BYTES || entry.reason === AgentRejectReason.TOO_FEW_PIXELS,
    ).length;
    const smallNote =
      (tooSmall > 0
        ? ` Có ${tooSmall} ảnh bị loại vì cạnh dài dưới ${viNumber(MIN_LONG_SIDE_PX)} px hoặc nhỏ hơn ${viNumber(MIN_IMAGE_BYTES)} byte.`
        : "") + wrongAspectNote(this.rejected, this.options.aspectRatio);
    if (extras > 0) {
      return {
        code: AgentCollectErrorCode.SHOT_UNMAPPED,
        message_vi: `Không ghép được ảnh nào về cảnh ${shotId}: Agent trả ${extras} ảnh không mang thẻ [SHOT_ID: ${shotId}] và không đủ giống câu cảnh (ngưỡng ${viDecimal(SIMILARITY_THRESHOLD)}). Không ghép theo thứ tự để tránh lưu nhầm cảnh.${smallNote}`,
        action_vi: "Không tự gửi lại. Xem các ảnh thừa trong Project Flow nếu cần, rồi chạy lại cảnh này ở lô sau.",
      };
    }
    return {
      code: AgentCollectErrorCode.IMAGES_TIMEOUT,
      message_vi: `Chưa nhận được ảnh của cảnh ${shotId} sau ${seconds} giây kể từ lần Send của lô Agent.${smallNote}`,
      action_vi: "Không tự gửi lại. Mở cửa sổ Chrome của module Flow xem khung chat Agent (có thông báo lỗi không), rồi chạy lại cảnh.",
    };
  }

  private statusOf(shots: readonly AgentShotResult[], reason: StopReasonValue, chatSignal: AgentChatSignalValue | null): AgentCollectStatusValue {
    if (shots.every((shot) => shot.image !== null)) return AgentCollectStatus.COMPLETE;
    if (reason === StopReason.ABORTED) return AgentCollectStatus.ABORTED;
    if (chatSignal === AgentChatSignal.UNUSUAL_ACTIVITY) return AgentCollectStatus.UNUSUAL_ACTIVITY;
    if (chatSignal === AgentChatSignal.GENERIC_FAILURE) return AgentCollectStatus.CHAT_FAILED;
    if (reason === StopReason.QUOTA) return AgentCollectStatus.QUOTA_EXHAUSTED;
    return shots.some((shot) => shot.image !== null) ? AgentCollectStatus.PARTIAL : AgentCollectStatus.NONE;
  }

  private async readQuota(): Promise<{ resets_in_hours: number | null } | null> {
    if (this.options.checkQuota === undefined) return null;
    try {
      const notice = await this.options.checkQuota();
      return notice === null || notice === undefined ? null : { resets_in_hours: notice.resets_in_hours };
    } catch {
      return null;
    }
  }

  private async readChat(): Promise<AgentChatSignalValue | null> {
    if (this.options.checkChat === undefined) return null;
    try {
      return (await this.options.checkChat()) ?? null;
    } catch {
      return null;
    }
  }

  private async clickSeeAll(): Promise<void> {
    if (this.options.seeAll === undefined) return;
    try {
      if (await this.options.seeAll()) this.seeAllClicks += 1;
    } catch {
      // best effort: the driver already caps and reports clicks; a failed one changes nothing here
    }
  }

  private applyExclusions(): void {
    const exclusions = this.options.exclusions?.();
    if (exclusions !== undefined) {
      this.options.claims.exclude(exclusions);
    }
  }

  private reject(entry: AgentRejection): void {
    if (!this.closed) {
      this.rejected.push(entry);
    }
  }
}

