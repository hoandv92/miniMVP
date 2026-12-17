/**
 * Per-job `manifest.json` (Flow spec 3.2, FR-11) and the atomic file write it relies on.
 *
 * Every write goes to a temp file in the same folder, is flushed, then renamed over the
 * target, so a crash leaves either the old manifest or the new one, never half of one.
 * Writes are serialized through one queue per store, and `updateShot` changes exactly one
 * shot (trap B2). Leftover temp files from a killed process are removed on `load()`.
 */
import { randomBytes } from "node:crypto";
import * as nodeFs from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { z } from "zod";
import { sleep as realSleep } from "../timing.js";

export const ShotStatus = {
  PENDING: "pending",
  RUNNING: "running",
  COMPLETED: "completed",
  ERROR: "error",
  SKIPPED: "skipped",
  /** The app stopped while the shot was running (spec 11); never re-run automatically. */
  INTERRUPTED: "interrupted",
} as const;

export type ShotStatusValue = (typeof ShotStatus)[keyof typeof ShotStatus];

export const MANIFEST_SCHEMA_VERSION = 1;

const TEMP_SUFFIX = ".tmp";
const TEMP_RANDOM_BYTES = 6;
const JSON_INDENT = 2;
/** Windows briefly refuses a rename while another process (antivirus, a reader) holds the target. */
const RETRYABLE_RENAME_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_ATTEMPTS = 5;
const RENAME_BACKOFF_MS = 25;

export interface ShotError {
  code: string;
  message_vi: string;
  action_vi: string;
}

export interface ShotEntry {
  shotId: string;
  status: ShotStatusValue;
  /** Paths relative to the SKU folder (docs/contracts/host_bridge_api.md), e.g. `02_images/round_1/image_S1.png`. */
  files: string[];
  flowMediaIds: string[];
  seeds: (number | null)[];
  durationMs: number | null;
  error?: ShotError;
  attempts: number;
  /** Flow model the shot was generated with and why (`preferred`, `fallback_quota`, `all_exhausted`), spec FMS-4; absent for older jobs. */
  model?: string;
  modelReason?: string;
}

export interface Manifest {
  schemaVersion: number;
  jobId: string;
  createdAt: string;
  updatedAt: string;
  shots: ShotEntry[];
}

export type ShotPatch = Partial<Omit<ShotEntry, "shotId">>;

const shotErrorSchema = z.object({ code: z.string(), message_vi: z.string(), action_vi: z.string() });

const shotSchema = z.object({
  shotId: z.string().min(1),
  status: z.enum([
    ShotStatus.PENDING,
    ShotStatus.RUNNING,
    ShotStatus.COMPLETED,
    ShotStatus.ERROR,
    ShotStatus.SKIPPED,
    ShotStatus.INTERRUPTED,
  ]),
  files: z.array(z.string()),
  flowMediaIds: z.array(z.string()),
  seeds: z.array(z.number().nullable()),
  durationMs: z.number().nonnegative().nullable(),
  error: shotErrorSchema.optional(),
  attempts: z.number().int().nonnegative(),
  model: z.string().optional(),
  modelReason: z.string().optional(),
});

const manifestSchema = z.object({
  schemaVersion: z.number().int(),
  jobId: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  shots: z.array(shotSchema),
});

export enum ManifestErrorCode {
  CORRUPT = "MANIFEST_CORRUPT",
  NOT_LOADED = "MANIFEST_NOT_LOADED",
  SHOT_UNKNOWN = "MANIFEST_SHOT_UNKNOWN",
  COMPLETED_SHOT_LOCKED = "MANIFEST_COMPLETED_SHOT_LOCKED",
  WRITE_FAILED = "MANIFEST_WRITE_FAILED",
}

export class ManifestError extends Error {
  constructor(
    readonly code: ManifestErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = "ManifestError";
  }
}

/** The file operations the atomic write needs; tests replace single members to simulate crashes. */
export interface AtomicFs {
  writeFile(path: string, data: string | Uint8Array, options: { flush: boolean }): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  rm(path: string, options: { force: boolean }): Promise<void>;
  mkdir(path: string, options: { recursive: boolean }): Promise<unknown>;
  readFile(path: string, encoding: "utf8"): Promise<string>;
  readdir(path: string): Promise<string[]>;
}

const defaultFs: AtomicFs = {
  writeFile: (path, data, options) => nodeFs.writeFile(path, data, options),
  rename: (from, to) => nodeFs.rename(from, to),
  rm: (path, options) => nodeFs.rm(path, options),
  mkdir: (path, options) => nodeFs.mkdir(path, options),
  readFile: (path, encoding) => nodeFs.readFile(path, encoding),
  readdir: (path) => nodeFs.readdir(path),
};

function withDefaults(fs: Partial<AtomicFs> | undefined): AtomicFs {
  return { ...defaultFs, ...fs };
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/** `<name>.<pid>.<random>.tmp` next to the target, so the rename never crosses a volume. */
function tempPathFor(target: string): string {
  return `${target}.${process.pid}.${randomBytes(TEMP_RANDOM_BYTES).toString("hex")}${TEMP_SUFFIX}`;
}

/** True for temp files `writeFileAtomic` creates for `targetName`. */
function isTempOf(targetName: string, candidate: string): boolean {
  return candidate.startsWith(`${targetName}.`) && candidate.endsWith(TEMP_SUFFIX);
}

export interface AtomicWriteOptions {
  fs?: Partial<AtomicFs>;
  sleep?: (ms: number) => Promise<void>;
}

async function renameWithRetry(fs: AtomicFs, from: string, to: string, sleep: (ms: number) => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      const code = errorCode(error);
      if (attempt >= RENAME_ATTEMPTS || code === undefined || !RETRYABLE_RENAME_CODES.has(code)) {
        throw error;
      }
      await sleep(RENAME_BACKOFF_MS * attempt);
    }
  }
}

/**
 * Writes `data` to `target` atomically: temp file in the same folder, flushed to disk,
 * then renamed over the target. On failure the temp file is removed (best effort) and
 * the target keeps its previous content. Creates the folder when missing.
 */
export async function writeFileAtomic(target: string, data: string | Uint8Array, options: AtomicWriteOptions = {}): Promise<void> {
  const fs = withDefaults(options.fs);
  const sleep = options.sleep ?? realSleep;
  await fs.mkdir(dirname(target), { recursive: true });
  const temp = tempPathFor(target);
  try {
    await fs.writeFile(temp, data, { flush: true });
    await renameWithRetry(fs, temp, target, sleep);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** A fresh manifest: every shot pending, nothing collected yet. */
export function newManifest(jobId: string, shotIds: readonly string[], now: Date = new Date()): Manifest {
  const stamp = now.toISOString();
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    jobId,
    createdAt: stamp,
    updatedAt: stamp,
    shots: shotIds.map((shotId) => ({
      shotId,
      status: ShotStatus.PENDING,
      files: [],
      flowMediaIds: [],
      seeds: [],
      durationMs: null,
      attempts: 0,
    })),
  };
}

const clone = <T>(value: T): T => structuredClone(value);

const manifestErrors = {
  corrupt: (path: string, cause: unknown) =>
    new ManifestError(
      ManifestErrorCode.CORRUPT,
      `File manifest của job (${basename(dirname(path))}/${basename(path)}) không đọc được hoặc sai cấu trúc.`,
      "Không sửa tay manifest.json. Báo MeoHuHong kiểm file này; ảnh đã lưu trong thư mục vòng vẫn còn nguyên.",
      { cause },
    ),
  notLoaded: () =>
    new ManifestError(
      ManifestErrorCode.NOT_LOADED,
      "Chưa nạp hay tạo manifest của job nên chưa cập nhật được cảnh.",
      "Đây là lỗi lập trình trong host_bridge: gọi load() hoặc save() trước updateShot().",
    ),
  shotUnknown: (shotId: string) =>
    new ManifestError(
      ManifestErrorCode.SHOT_UNKNOWN,
      `Cảnh ${JSON.stringify(shotId)} không có trong manifest của job.`,
      "Kiểm tra mã cảnh của job; không tạo cảnh mới khi job đang chạy.",
    ),
  completedLocked: (shotId: string) =>
    new ManifestError(
      ManifestErrorCode.COMPLETED_SHOT_LOCKED,
      `Cảnh ${JSON.stringify(shotId)} đã xong và đã lưu ảnh, không được chuyển sang lỗi.`,
      "Lỗi của cảnh khác không được ghi đè cảnh đã hoàn tất. Muốn chạy lại cảnh này thì chuyển nó về running trước.",
    ),
  writeFailed: (path: string, cause: unknown) =>
    new ManifestError(
      ManifestErrorCode.WRITE_FAILED,
      `Không ghi được manifest.json của job vào ${dirname(path)} (${errorCode(cause) ?? "không rõ mã"}).`,
      "Kiểm tra ổ đĩa còn chỗ và thư mục không bị khóa; manifest cũ vẫn nguyên vẹn.",
      { cause },
    ),
};

export interface ManifestStoreOptions {
  fs?: Partial<AtomicFs>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/** One store per job manifest file. Not safe across processes; host_bridge runs one. */
export class ManifestStore {
  private readonly fs: AtomicFs;
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;
  private current: Manifest | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly filePath: string,
    options: ManifestStoreOptions = {},
  ) {
    this.fs = withDefaults(options.fs);
    this.now = options.now ?? (() => new Date());
    this.sleep = options.sleep ?? realSleep;
  }

  /** A deep copy of the manifest held in memory, or `null` before load/save. */
  snapshot(): Manifest | null {
    return this.current === null ? null : clone(this.current);
  }

  /**
   * Reads the manifest, removing temp files a killed process left behind (they are never
   * read). Returns `null` when no manifest exists yet; throws `MANIFEST_CORRUPT` otherwise.
   */
  load(): Promise<Manifest | null> {
    return this.enqueue(async () => {
      await this.removeLeftoverTemps();
      let text: string;
      try {
        text = await this.fs.readFile(this.filePath, "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          this.current = null;
          return null;
        }
        throw manifestErrors.corrupt(this.filePath, error);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        throw manifestErrors.corrupt(this.filePath, error);
      }
      const result = manifestSchema.safeParse(parsed);
      if (!result.success) {
        throw manifestErrors.corrupt(this.filePath, result.error);
      }
      this.current = result.data;
      return clone(result.data);
    });
  }

  /** Replaces the whole manifest (e.g. a new job). Memory changes only after the disk write succeeded. */
  save(manifest: Manifest): Promise<void> {
    const next = clone(manifest);
    return this.enqueue(async () => {
      await this.persist(next);
    });
  }

  /**
   * Updates one shot and writes the manifest atomically. Other shots are copied untouched
   * (trap B2). A function patch sees the shot as it is after every earlier queued update.
   * A completed shot cannot be moved straight to `error`.
   */
  updateShot(shotId: string, patch: ShotPatch | ((shot: Readonly<ShotEntry>) => ShotPatch)): Promise<ShotEntry> {
    return this.enqueue(async () => {
      const base = this.current;
      if (base === null) {
        throw manifestErrors.notLoaded();
      }
      const index = base.shots.findIndex((shot) => shot.shotId === shotId);
      const shot = base.shots[index];
      if (shot === undefined) {
        throw manifestErrors.shotUnknown(shotId);
      }
      const changes = clone(typeof patch === "function" ? patch(clone(shot)) : patch);
      const updated = applyPatch(shot, changes);
      const next: Manifest = { ...base, shots: base.shots.map((entry, at) => (at === index ? updated : entry)) };
      await this.persist(next);
      return clone(updated);
    });
  }

  private async persist(next: Manifest): Promise<void> {
    const stamped: Manifest = { ...next, updatedAt: this.now().toISOString() };
    try {
      await writeFileAtomic(this.filePath, `${JSON.stringify(stamped, null, JSON_INDENT)}\n`, { fs: this.fs, sleep: this.sleep });
    } catch (error) {
      throw manifestErrors.writeFailed(this.filePath, error);
    }
    this.current = stamped;
  }

  private async removeLeftoverTemps(): Promise<void> {
    const folder = dirname(this.filePath);
    const name = basename(this.filePath);
    let entries: string[];
    try {
      entries = await this.fs.readdir(folder);
    } catch {
      return; // no folder yet means no manifest and no leftovers
    }
    for (const entry of entries.filter((candidate) => isTempOf(name, candidate))) {
      await this.fs.rm(join(folder, entry), { force: true }).catch(() => undefined);
    }
  }

  /** Runs `task` after every earlier task settled; one failure never blocks later writes. */
  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.catch(() => undefined);
    return run;
  }
}

function applyPatch(shot: ShotEntry, patch: ShotPatch): ShotEntry {
  const { shotId: _ignored, ...allowed } = patch as ShotPatch & { shotId?: unknown };
  if (shot.status === ShotStatus.COMPLETED && allowed.status === ShotStatus.ERROR) {
    throw manifestErrors.completedLocked(shot.shotId);
  }
  const updated: ShotEntry = { ...shot, ...allowed, shotId: shot.shotId };
  if (updated.status !== ShotStatus.ERROR && allowed.error === undefined) {
    // A shot that left `error` must not keep the old error.
    const { error: _stale, ...withoutError } = updated;
    return withoutError;
  }
  return updated;
}
