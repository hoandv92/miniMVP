/**
 * Persistent state of the Flow JobRunner, under `<dataRoot>\flow\` next to the guard state:
 *
 *   flow\jobs\<jobId>\job.json       job input + job status + pause reason (for resume after restart)
 *   flow\jobs\<jobId>\manifest.json  per-shot manifest (spec 3.2, FR-11; ManifestStore)
 *   flow\jobs\<jobId>\agent_batches.jsonl  one line per Agent batch (mapping, extras, rejections; no URL)
 *   flow\projects.json               projectKey → Flow Project URL (spec 7.1)
 *
 * Every write is atomic (temp file + rename). A corrupt `projects.json` only costs a new Project
 * (the safe direction), so it becomes empty with a warning; a corrupt `job.json` is refused.
 */
import { appendFile, mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { FLOW_STATE_DIR, FlowGuardError, FlowGuardErrorCode, flowStatePath, JsonStateFile, STATE_SCHEMA_VERSION, type StateFileOptions, type StateWarning } from "./guard/state-file.js";
import type { FlowJobInput } from "./job/validate.js";
import { type AgentBatchLogEntry, FlowRunnerError, FlowRunnerErrorCode, JobStatus, type JobStatusValue, type PauseReason } from "./runner-types.js";
import { ManifestStore } from "./store/manifest.js";

export const FLOW_JOBS_DIR = "jobs";
export const JOB_FILE_NAME = "job.json";
export const MANIFEST_FILE_NAME = "manifest.json";
export const PROJECTS_FILE_NAME = "projects.json";
export const AGENT_BATCH_LOG_FILE_NAME = "agent_batches.jsonl";
const LOG_LINE_END = "\n";

/** A jobId becomes a folder name: safe characters only, no Windows device names. */
const SAFE_JOB_ID = /^[A-Za-z0-9_-]{1,80}$/;
const WINDOWS_DEVICE_NAME = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

export function isSafeJobId(jobId: unknown): jobId is string {
  return typeof jobId === "string" && SAFE_JOB_ID.test(jobId) && !WINDOWS_DEVICE_NAME.test(jobId);
}

export function projectsFilePath(dataRoot: string): string {
  return flowStatePath(dataRoot, PROJECTS_FILE_NAME);
}

/* ---------- job.json ---------- */

export interface StoredJob {
  job: FlowJobInput;
  status: JobStatusValue;
  /** Why the job is `paused` or `failed`; null otherwise. */
  pauseReason: PauseReason | null;
}

const pauseReasonSchema = z.object({
  code: z.string(),
  reasonKind: z.string(),
  message_vi: z.string(),
  action_vi: z.string(),
});

/** Structural check only; `validateJob` re-checks the content on every resume. */
const jobInputSchema = z.looseObject({
  jobId: z.string(),
  sku: z.string(),
  round: z.number(),
  projectKey: z.string(),
  defaults: z.looseObject({}),
  shots: z.array(z.looseObject({ shotId: z.string() })),
});

const jobFileSchema = z.object({
  schemaVersion: z.number().int(),
  job: jobInputSchema,
  status: z.enum([JobStatus.QUEUED, JobStatus.RUNNING, JobStatus.PAUSED, JobStatus.COMPLETED, JobStatus.CANCELLED, JobStatus.FAILED]),
  pauseReason: pauseReasonSchema.nullable(),
  updatedAt: z.string(),
});

type JobFile = z.infer<typeof jobFileSchema>;

const storeErrors = {
  unsafeJobId: (jobId: unknown) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_NOT_FOUND,
      `Mã job ${JSON.stringify(jobId)} không hợp lệ nên không có job nào như vậy.`,
      "Kiểm lại mã job (chỉ chữ, số, gạch dưới, gạch nối, tối đa 80 ký tự).",
    ),
  unreadable: (path: string, cause: unknown) =>
    new FlowGuardError(
      FlowGuardErrorCode.STATE_UNREADABLE,
      `Không đọc được file trạng thái ${path}.`,
      "Kiểm ổ đĩa và quyền truy cập thư mục dữ liệu, đóng chương trình đang mở file này, rồi thử lại.",
      { cause },
    ),
  writeFailed: (path: string, cause: unknown) =>
    new FlowGuardError(
      FlowGuardErrorCode.WRITE_FAILED,
      `Không ghi được file trạng thái ${path}.`,
      "Kiểm ổ đĩa còn chỗ và thư mục dữ liệu không bị khóa, rồi thử lại.",
      { cause },
    ),
  jobCorrupt: (path: string, copyPath: string | null) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_STATE_CORRUPT,
      `File trạng thái job ${path} bị hỏng nên không chạy tiếp được.`,
      `Không sửa tay file này. Bản lỗi được giữ ở ${copyPath ?? "(không chép được)"}; gửi lại job mới với mã khác nếu cần ảnh.`,
    ),
};

export class FlowJobStore {
  constructor(
    readonly dataRoot: string,
    private readonly options: StateFileOptions = {},
  ) {}

  /** `<dataRoot>\flow\jobs\<jobId>`. Throws for an unsafe jobId, so no path is ever built from one. */
  jobDir(jobId: string): string {
    if (!isSafeJobId(jobId)) {
      throw storeErrors.unsafeJobId(jobId);
    }
    return join(this.dataRoot, FLOW_STATE_DIR, FLOW_JOBS_DIR, jobId);
  }

  manifestPath(jobId: string): string {
    return join(this.jobDir(jobId), MANIFEST_FILE_NAME);
  }

  jobFilePath(jobId: string): string {
    return join(this.jobDir(jobId), JOB_FILE_NAME);
  }

  agentBatchLogPath(jobId: string): string {
    return join(this.jobDir(jobId), AGENT_BATCH_LOG_FILE_NAME);
  }

  /** Appends one Agent batch line (append-only log for the operator; the manifest stays the source of truth). */
  async appendAgentBatchLog(entry: AgentBatchLogEntry): Promise<void> {
    await mkdir(this.jobDir(entry.jobId), { recursive: true });
    await appendFile(this.agentBatchLogPath(entry.jobId), `${JSON.stringify(entry)}${LOG_LINE_END}`, "utf8");
  }

  /** Safe jobIds that have a folder under `flow\jobs\` (for the startup scan). Missing folder ⇒ empty. */
  async listJobIds(): Promise<string[]> {
    const root = join(this.dataRoot, FLOW_STATE_DIR, FLOW_JOBS_DIR);
    try {
      const entries = await readdir(root, { withFileTypes: true });
      return entries.filter((entry) => entry.isDirectory() && isSafeJobId(entry.name)).map((entry) => entry.name).sort();
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code === "ENOENT") {
        return [];
      }
      throw storeErrors.unreadable(root, error);
    }
  }

  manifest(jobId: string): ManifestStore {
    return new ManifestStore(this.manifestPath(jobId), this.options);
  }

  /** Null when the job was never stored. A corrupt file throws `FLOW_JOB_STATE_CORRUPT`. */
  async loadJob(jobId: string): Promise<StoredJob | null> {
    const path = this.jobFilePath(jobId);
    const read = await this.file(path).read((cause) => storeErrors.unreadable(path, cause));
    if (read.status === "missing") {
      return null;
    }
    if (read.status === "corrupt") {
      throw storeErrors.jobCorrupt(path, read.copyPath);
    }
    return { job: read.data.job as unknown as FlowJobInput, status: read.data.status, pauseReason: read.data.pauseReason };
  }

  async saveJob(stored: StoredJob): Promise<void> {
    const path = this.jobFilePath(stored.job.jobId);
    const now = (this.options.now ?? (() => new Date()))().toISOString();
    await this.file(path).update(
      () => ({
        schemaVersion: STATE_SCHEMA_VERSION,
        job: stored.job as unknown as JobFile["job"],
        status: stored.status,
        pauseReason: stored.pauseReason,
        updatedAt: now,
      }),
      (cause) => storeErrors.writeFailed(path, cause),
    );
  }

  private file(path: string): JsonStateFile<JobFile> {
    return new JsonStateFile(path, jobFileSchema, this.options);
  }
}

/* ---------- projects.json ---------- */

const projectsFileSchema = z.object({
  schemaVersion: z.number().int(),
  projects: z.record(z.string(), z.string()),
});

type ProjectsFile = z.infer<typeof projectsFileSchema>;

/** projectKey → Flow Project URL (spec 7.1), shared by every job of the key. */
export class ProjectMap {
  private readonly file: JsonStateFile<ProjectsFile>;
  private map: Map<string, string> | null = null;
  private readonly warningList: StateWarning[] = [];

  constructor(
    readonly filePath: string,
    options: StateFileOptions = {},
  ) {
    this.file = new JsonStateFile(filePath, projectsFileSchema, options);
  }

  isLoaded(): boolean {
    return this.map !== null;
  }

  /** Missing, corrupt or unreadable ⇒ empty map (the next shot creates a new Project), with a warning. */
  async load(): Promise<void> {
    try {
      const read = await this.file.read((cause) => storeErrors.unreadable(this.filePath, cause));
      if (read.status === "ok") {
        this.map = new Map(Object.entries(read.data.projects));
        return;
      }
      this.map = new Map();
      if (read.status === "corrupt") {
        this.warn(
          "FLOW_PROJECTS_FILE_CORRUPT",
          `File ${this.filePath} bị hỏng; bản lỗi giữ ở ${read.copyPath ?? "(không chép được)"}. Module sẽ tạo Project Flow mới cho các khóa.`,
        );
      }
    } catch (error) {
      this.map = new Map();
      this.warn("FLOW_PROJECTS_FILE_UNREADABLE", error instanceof FlowGuardError ? error.message_vi : `Không đọc được ${this.filePath}.`);
    }
  }

  get(projectKey: string): string | null {
    return this.loaded().get(projectKey) ?? null;
  }

  /** Memory changes first, so a failed write still steers this run; the failure is then thrown. */
  async set(projectKey: string, projectUrl: string): Promise<void> {
    const map = this.loaded();
    if (map.get(projectKey) === projectUrl) {
      return;
    }
    map.set(projectKey, projectUrl);
    await this.persist();
  }

  async delete(projectKey: string): Promise<void> {
    const map = this.loaded();
    if (!map.delete(projectKey)) {
      return;
    }
    await this.persist();
  }

  warnings(): StateWarning[] {
    return this.warningList.map((warning) => ({ ...warning }));
  }

  private async persist(): Promise<void> {
    const projects = Object.fromEntries(this.loaded());
    await this.file.update(
      () => ({ schemaVersion: STATE_SCHEMA_VERSION, projects }),
      (cause) => storeErrors.writeFailed(this.filePath, cause),
    );
  }

  private warn(code: string, message_vi: string): void {
    this.warningList.push({
      code,
      message_vi,
      action_vi: "Không cần làm gì ngay; Project cũ vẫn còn trên Flow nếu cần xem lại.",
      at: this.file.now().toISOString(),
    });
  }

  private loaded(): Map<string, string> {
    if (this.map === null) {
      throw new FlowGuardError(
        FlowGuardErrorCode.NOT_LOADED,
        "Chưa nạp bảng Project Flow (projects.json).",
        "Đây là lỗi lập trình trong host_bridge: gọi load() trước khi dùng ProjectMap.",
      );
    }
    return this.map;
  }
}
