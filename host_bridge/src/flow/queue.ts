/**
 * FlowQueue: the single lane of Flow jobs (Flow spec 11; FR-09). One job at a time, FIFO,
 * persisted in `<dataRoot>\flow\queue.json` as `{jobId, enqueuedAt}` items only; the job input
 * lives in the runner's `flow\jobs\<jobId>\job.json` (status `queued` until the worker starts it).
 *
 * The head item is the job being worked on: it stays in the file while it runs or is paused and
 * leaves only when the job ends (completed, cancelled, failed). The lane is `paused` when the
 * breaker is open OR the head job is paused; then the worker pulls nothing, new jobs are refused
 * (`FLOW_PAUSED`) and only `resume()` (Bắp Đại Ca's /resume_flow) continues the paused job, once.
 * Nothing ever resumes by itself: not on a timer, not on restart.
 *
 * Restart: every job left `running` goes through `runner.recover` (running shots ⇒ `interrupted`,
 * job ⇒ `paused`); queued jobs stay queued; the worker starts only when the lane is not paused.
 */
import * as nodeFs from "node:fs/promises";
import { z } from "zod";
import type { BreakerTrip, CircuitBreaker } from "./guard/breaker.js";
import { flowStatePath, FlowGuardError, FlowGuardErrorCode, JsonStateFile, STATE_SCHEMA_VERSION, type StateFileOptions, type StateWarning } from "./guard/state-file.js";
import type { FlowJobInput } from "./job/validate.js";
import type { JobRunner } from "./runner.js";
import { FlowJobStore, isSafeJobId, type StoredJob } from "./runner-store.js";
import { FlowRunnerError, FlowRunnerErrorCode, type JobOutcome, JobStatus, type JobStatusValue, type PauseReason } from "./runner-types.js";
import { sleep as realSleep } from "./timing.js";

export const QUEUE_FILE_NAME = "queue.json";
/** Windows can refuse a read for a moment while the runner renames manifest.json into place. */
const MANIFEST_READ_ATTEMPTS = 4;
const MANIFEST_READ_BACKOFF_MS = 25;
const RETRYABLE_READ_CODES: ReadonlySet<string> = new Set(["EPERM", "EACCES", "EBUSY"]);
const REJECTED_REASON_KIND = "rejected";

export function queueFilePath(dataRoot: string): string {
  return flowStatePath(dataRoot, QUEUE_FILE_NAME);
}

/** What the queue needs from JobRunner; tests pass a fake. */
export type QueueRunner = Pick<JobRunner, "validate" | "run" | "resume" | "recover" | "cancel" | "activeJobId">;
export type QueueBreaker = Pick<CircuitBreaker, "isOpen" | "reason" | "resume">;

export interface QueueItem {
  jobId: string;
  enqueuedAt: string;
}

export interface FlowQueueOptions {
  dataRoot: string;
  runner: QueueRunner;
  breaker: QueueBreaker;
  /** Must be the store the runner uses. */
  store?: FlowJobStore;
  now?: () => Date;
  /** How the worker defers its start (default `setImmediate`), so a request answers before work begins. */
  schedule?: (task: () => void) => void;
  sleep?: (ms: number) => Promise<void>;
  stateFile?: StateFileOptions;
}

export interface EnqueueResult {
  jobId: string;
  /** 1-based place in the lane counting the job being run or paused; 1 = next to run (or running). */
  queuedPosition: number;
}

export interface ReasonView {
  code: string;
  kind: string;
  message_vi: string;
  action_vi: string;
}

export interface JobView {
  jobId: string;
  status: JobStatusValue;
  queued_position: number | null;
  reason: ReasonView | null;
  /** `manifest.json` as written by the runner; null before the job starts. */
  manifest: unknown;
}

export interface ResumeView {
  was_paused: boolean;
  /** The paused job that continues now, or null when only the breaker was closed (or nothing). */
  resumed_job_id: string | null;
}

export interface CancelView {
  jobId: string;
  cancelled: boolean;
  /** `running` means the runner stops after the current shot. */
  status: JobStatusValue;
}

export const FlowLaneState = {
  IDLE: "idle",
  RUNNING: "running",
  PAUSED: "paused",
} as const;

export type FlowLaneStateValue = (typeof FlowLaneState)[keyof typeof FlowLaneState];

export interface FlowHealth {
  state: FlowLaneStateValue;
  reason_vi: string | null;
}

/** `FLOW_PAUSED` with the reason, for `409` bodies. */
export class FlowPausedError extends FlowRunnerError {
  constructor(readonly reason: PauseReason) {
    super(
      FlowRunnerErrorCode.PAUSED,
      `Module Flow đang tạm dừng nên không nhận job mới: ${reason.message_vi}`,
      `${reason.action_vi} Chỉ Bắp Đại Ca mở lại bằng /resume_flow; job gửi lúc này không được xếp hàng, gửi lại sau khi chạy tiếp.`,
    );
    this.name = "FlowPausedError";
  }
}

export function toReasonView(reason: PauseReason): ReasonView {
  return { code: reason.code, kind: reason.reasonKind, message_vi: reason.message_vi, action_vi: reason.action_vi };
}

const queueFileSchema = z.object({
  schemaVersion: z.number().int(),
  items: z.array(z.object({ jobId: z.string().refine(isSafeJobId), enqueuedAt: z.string() })),
});

type QueueFile = z.infer<typeof queueFileSchema>;

const BREAKER_UNKNOWN_REASON: PauseReason = {
  code: "FLOW_PAUSED",
  reasonKind: "breaker",
  message_vi: "Cầu dao module Flow đang mở.",
  action_vi: "Mở cửa sổ Chrome của module Flow kiểm tra trước.",
};

const RESTART_REASON: PauseReason = {
  code: "FLOW_HOST_RESTARTED",
  reasonKind: "restart",
  message_vi: "host_bridge đã khởi động lại khi job đang chạy; cảnh dở dang được đánh dấu bị gián đoạn, không tự chạy lại.",
  action_vi: "Kiểm cửa sổ Chrome của module Flow, rồi chạy tiếp bằng /resume_flow (cảnh còn chờ sẽ chạy, cảnh bị gián đoạn thì không).",
};

const QUEUE_LOST_REASON: PauseReason = {
  code: "FLOW_QUEUE_LOST",
  reasonKind: REJECTED_REASON_KIND,
  message_vi: "Job chưa chạy nhưng không còn trong hàng đợi (queue.json bị hỏng hoặc ghi dở); module không tự chạy nó.",
  action_vi: "Gửi lại job với mã mới nếu vẫn cần ảnh.",
};

function breakerPauseReason(trip: BreakerTrip | null): PauseReason {
  return trip === null ? BREAKER_UNKNOWN_REASON : { code: trip.reason, reasonKind: trip.kind, message_vi: trip.message_vi, action_vi: trip.action_vi };
}

function unexpectedReason(error: unknown): PauseReason {
  const guided = error as { code?: unknown; message_vi?: unknown; action_vi?: unknown } | null;
  if (typeof guided?.code === "string" && typeof guided.message_vi === "string" && typeof guided.action_vi === "string") {
    return { code: guided.code, reasonKind: "internal", message_vi: guided.message_vi, action_vi: guided.action_vi };
  }
  return {
    code: "FLOW_QUEUE_INTERNAL",
    reasonKind: "internal",
    message_vi: `Hàng đợi Flow gặp lỗi không lường trước khi chạy job (${error instanceof Error ? error.name : typeof error}); đã dừng hàng đợi.`,
    action_vi: "Xem nhật ký host_bridge; xử lý xong thì chạy tiếp bằng /resume_flow.",
  };
}

/** The worker awaits the promise a moment later; a rejection before that must not count as unhandled. */
function observed<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

function isFinal(status: JobStatusValue): boolean {
  return status === JobStatus.COMPLETED || status === JobStatus.CANCELLED || status === JobStatus.FAILED;
}

/** Runner refusals that mean "this job can never start as sent": fail it and move on. */
const REJECTING_CODES: ReadonlySet<FlowRunnerErrorCode> = new Set([
  FlowRunnerErrorCode.JOB_INVALID,
  FlowRunnerErrorCode.JOB_CONFLICT,
  FlowRunnerErrorCode.JOB_NOT_FOUND,
  FlowRunnerErrorCode.JOB_STATE_CORRUPT,
]);

const queueErrors = {
  notFound: (jobId: string) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_NOT_FOUND,
      `Không tìm thấy job ${JSON.stringify(jobId)} (chưa từng gửi hoặc đã bị xóa).`,
      "Kiểm lại mã job; muốn chạy thì gửi job mới.",
    ),
  busy: (detail_vi: string) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.BUSY,
      `Module Flow đang bận (${detail_vi}), nên chưa dùng tab Flow cho việc khác.`,
      "Gửi lại sau khi GET /health báo flow.state là idle.",
    ),
  conflict: (jobId: string, status: JobStatusValue) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_CONFLICT,
      `Job ${jobId} đã có trong module Flow (trạng thái ${status}); không nhận lại cùng mã.`,
      "Hỏi trạng thái bằng GET /flow/jobs/{jobId}; muốn chạy lại thì gửi job với mã mới.",
    ),
  notStarted: () =>
    new FlowGuardError(
      FlowGuardErrorCode.NOT_LOADED,
      "Hàng đợi Flow chưa được nạp nên chưa nhận job.",
      "Đây là lỗi lập trình trong host_bridge: gọi FlowQueue.start() trước khi mở cổng HTTP.",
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
      `Không ghi được hàng đợi Flow vào ${path}; job vừa gửi chưa được nhận.`,
      "Kiểm ổ đĩa còn chỗ và thư mục flow không bị khóa, rồi gửi lại job.",
      { cause },
    ),
  manifestCorrupt: (path: string) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_STATE_CORRUPT,
      `File manifest ${path} bị hỏng nên không đọc được trạng thái các cảnh.`,
      "Không sửa tay file này; báo MeoHuHong kèm đường dẫn file.",
    ),
};

interface HeadPause {
  jobId: string;
  reason: PauseReason;
}

type Step = { kind: "stop" } | { kind: "next" } | { kind: "work"; stored: StoredJob; outcome: Promise<JobOutcome> };

export class FlowQueue {
  private readonly runner: QueueRunner;
  private readonly breaker: QueueBreaker;
  private readonly store: FlowJobStore;
  private readonly file: JsonStateFile<QueueFile>;
  private readonly now: () => Date;
  private readonly schedule: (task: () => void) => void;
  private readonly sleep: (ms: number) => Promise<void>;
  private list: QueueItem[] = [];
  private started = false;
  private headPause: HeadPause | null = null;
  /** The paused head job `resume()` approved; consumed by the one `runner.resume` call it allows. */
  private approved: string | null = null;
  private worker: Promise<void> | null = null;
  private kickAgain = false;
  private lock: Promise<unknown> = Promise.resolve();
  /** True while a `runExclusive` task (2K upscale) owns the Flow tab; the worker starts nothing meanwhile. */
  private exclusive = false;
  private readonly warningList: StateWarning[] = [];

  constructor(options: FlowQueueOptions) {
    this.runner = options.runner;
    this.breaker = options.breaker;
    this.store = options.store ?? new FlowJobStore(options.dataRoot);
    this.now = options.now ?? (() => new Date());
    this.schedule = options.schedule ?? ((task) => void setImmediate(task));
    this.sleep = options.sleep ?? realSleep;
    this.file = new JsonStateFile(queueFilePath(options.dataRoot), queueFileSchema, { now: this.now, ...options.stateFile });
  }

  /** Loads queue.json, recovers jobs cut off by a restart, then starts the worker unless the lane is paused. */
  start(): Promise<void> {
    return this.serial(async () => {
      this.list = await this.readItems();
      await this.recoverInterrupted();
      await this.reconcileItems();
      await this.persist();
      this.started = true;
      this.kick();
    });
  }

  items(): QueueItem[] {
    return this.list.map((item) => ({ ...item }));
  }

  warnings(): StateWarning[] {
    return this.warningList.map((warning) => ({ ...warning }));
  }

  /** For `GET /health`. */
  health(): FlowHealth {
    if (this.breaker.isOpen()) {
      return { state: FlowLaneState.PAUSED, reason_vi: breakerPauseReason(this.breaker.reason()).message_vi };
    }
    if (this.headPause !== null) {
      return { state: FlowLaneState.PAUSED, reason_vi: this.headPause.reason.message_vi };
    }
    return this.list.length > 0 || this.exclusive
      ? { state: FlowLaneState.RUNNING, reason_vi: null }
      : { state: FlowLaneState.IDLE, reason_vi: null };
  }

  /** Validates (runner rules), refuses while paused or for a known jobId, stores the job as `queued`. */
  enqueue(job: FlowJobInput): Promise<EnqueueResult> {
    return this.serial(async () => {
      this.assertStarted();
      this.runner.validate(job);
      this.assertNotPaused();
      if (this.list.some((item) => item.jobId === job.jobId)) {
        throw queueErrors.conflict(job.jobId, JobStatus.QUEUED);
      }
      const existing = await this.store.loadJob(job.jobId);
      // A `queued` job.json outside the lane is a leftover of a failed enqueue: it may be replaced.
      if (existing !== null && existing.status !== JobStatus.QUEUED) {
        throw queueErrors.conflict(job.jobId, existing.status);
      }
      await this.store.saveJob({ job, status: JobStatus.QUEUED, pauseReason: null });
      const item: QueueItem = { jobId: job.jobId, enqueuedAt: this.now().toISOString() };
      this.list.push(item);
      try {
        await this.persist();
      } catch (error) {
        this.list = this.list.filter((entry) => entry !== item);
        await nodeFs.rm(this.store.jobFilePath(job.jobId), { force: true }).catch(() => undefined);
        throw error;
      }
      this.kick();
      return { jobId: job.jobId, queuedPosition: this.list.indexOf(item) + 1 };
    });
  }

  /** For `GET /flow/jobs/{jobId}`. Reads files only; never changes anything. */
  async status(jobId: string): Promise<JobView> {
    if (!isSafeJobId(jobId)) {
      throw queueErrors.notFound(jobId);
    }
    const stored = await this.store.loadJob(jobId);
    if (stored === null) {
      throw queueErrors.notFound(jobId);
    }
    const index = this.list.findIndex((item) => item.jobId === jobId);
    return {
      jobId,
      status: stored.status,
      queued_position: index < 0 ? null : index + 1,
      reason: stored.pauseReason === null ? null : toReasonView(stored.pauseReason),
      manifest: await this.readManifest(jobId),
    };
  }

  /**
   * Bắp Đại Ca's /resume_flow: closes the breaker, approves exactly one `runner.resume` of the
   * paused head job, restarts the worker. Nothing else in host_bridge resumes anything.
   */
  resume(): Promise<ResumeView> {
    return this.serial(async () => {
      this.assertStarted();
      const closed = await this.breaker.resume();
      const head = this.list[0];
      let resumed: string | null = null;
      if (this.headPause !== null && head?.jobId === this.headPause.jobId) {
        this.approved = head.jobId;
        resumed = head.jobId;
      }
      this.headPause = null;
      this.kick();
      return { was_paused: closed !== null || resumed !== null, resumed_job_id: resumed };
    });
  }

  /** Queued ⇒ removed, never run. Running ⇒ the runner stops after the current shot. Paused ⇒ cancelled now. */
  cancel(jobId: string): Promise<CancelView> {
    return this.serial(async () => {
      this.assertStarted();
      if (!isSafeJobId(jobId)) {
        throw queueErrors.notFound(jobId);
      }
      if (this.runner.activeJobId() === jobId) {
        return { jobId, cancelled: await this.runner.cancel(jobId), status: JobStatus.RUNNING };
      }
      const stored = await this.store.loadJob(jobId);
      if (stored === null) {
        throw queueErrors.notFound(jobId);
      }
      const inLane = this.list.some((item) => item.jobId === jobId);
      let cancelled = false;
      if (stored.status === JobStatus.QUEUED) {
        await this.store.saveJob({ job: stored.job, status: JobStatus.CANCELLED, pauseReason: null });
        cancelled = true;
      } else if (!isFinal(stored.status)) {
        cancelled = await this.runner.cancel(jobId);
      }
      if (inLane && (cancelled || isFinal(stored.status))) {
        this.list = this.list.filter((item) => item.jobId !== jobId);
        if (this.headPause?.jobId === jobId) {
          this.headPause = null;
        }
        await this.persist();
        this.kick();
      }
      const after = await this.store.loadJob(jobId);
      return { jobId, cancelled, status: after?.status ?? stored.status };
    });
  }

  /**
   * Runs `task` as the only user of the Flow tab (2K upscale, FLW-8), on the same single lane as jobs. Refused with
   * FLOW_PAUSED while the lane is paused and with FLOW_BUSY while any job is in the lane (running, paused or waiting)
   * or another exclusive task runs; it never waits. Jobs sent meanwhile are queued as usual and start after the task.
   */
  async runExclusive<T>(task: () => Promise<T>): Promise<T> {
    await this.serial(async () => {
      this.assertStarted();
      this.assertNotPaused();
      if (this.exclusive) {
        throw queueErrors.busy("đang nâng 2K ảnh khác");
      }
      if (this.list.length > 0) {
        throw queueErrors.busy(`còn ${this.list.length} job sinh ảnh trong hàng đợi`);
      }
      this.exclusive = true;
    });
    try {
      return await task();
    } finally {
      await this.serial(async () => {
        this.exclusive = false;
        this.kick();
      });
    }
  }

  /** Resolves once the worker has nothing more to do right now (tests, shutdown). */
  async whenIdle(): Promise<void> {
    while (this.worker !== null) {
      await this.worker;
    }
  }

  /* ---------- worker ---------- */

  private kick(): void {
    if (!this.started) {
      return;
    }
    if (this.worker !== null) {
      this.kickAgain = true;
      return;
    }
    this.worker = (async () => {
      await new Promise<void>((resolve) => this.schedule(resolve));
      await this.drain();
    })()
      .catch((error: unknown) => {
        // Never continue blind: the lane stays paused until /resume_flow.
        this.headPause = { jobId: this.list[0]?.jobId ?? "", reason: unexpectedReason(error) };
        this.warn("FLOW_QUEUE_WORKER_FAILED", this.headPause.reason.message_vi, this.headPause.reason.action_vi);
      })
      .finally(() => {
        this.worker = null;
        if (this.kickAgain) {
          this.kickAgain = false;
          this.kick();
        }
      });
  }

  private async drain(): Promise<void> {
    for (;;) {
      const step = await this.serial(() => this.nextStep());
      if (step.kind === "stop") return;
      if (step.kind === "next") continue;
      let outcome: JobOutcome;
      try {
        outcome = await step.outcome;
      } catch (error) {
        if ((await this.serial(() => this.afterRefusal(step.stored, error))) === "stop") return;
        continue;
      }
      await this.serial(() => this.afterOutcome(step.stored, outcome));
    }
  }

  /**
   * Picks the head and starts its run inside the lock: `runner.run` / `runner.resume` claim the
   * job synchronously, so a concurrent `cancel` always sees it as the runner's active job.
   */
  private async nextStep(): Promise<Step> {
    const head = this.list[0];
    if (head === undefined || this.exclusive || this.breaker.isOpen() || this.headPause !== null) {
      return { kind: "stop" };
    }
    let stored: StoredJob | null;
    try {
      stored = await this.store.loadJob(head.jobId);
    } catch (error) {
      if (error instanceof FlowRunnerError && error.code === FlowRunnerErrorCode.JOB_STATE_CORRUPT) {
        this.warn(error.code, error.message_vi, error.action_vi);
        await this.dropItem(head.jobId);
        return { kind: "next" };
      }
      this.headPause = { jobId: head.jobId, reason: unexpectedReason(error) };
      return { kind: "stop" };
    }
    if (stored === null || isFinal(stored.status)) {
      await this.dropItem(head.jobId);
      return { kind: "next" };
    }
    if (stored.status === JobStatus.QUEUED) {
      return { kind: "work", stored, outcome: observed(this.runner.run(stored.job)) };
    }
    // paused (or running left over): only an approved resume may continue it.
    if (this.approved !== head.jobId) {
      if (stored.status === JobStatus.RUNNING) {
        await this.runner.recover(head.jobId);
      }
      this.headPause = { jobId: head.jobId, reason: stored.pauseReason ?? RESTART_REASON };
      return { kind: "stop" };
    }
    this.approved = null;
    return { kind: "work", stored, outcome: observed(this.runner.resume(head.jobId)) };
  }

  private async afterOutcome(stored: StoredJob, outcome: JobOutcome): Promise<void> {
    if (outcome.status === JobStatus.PAUSED) {
      this.headPause = { jobId: stored.job.jobId, reason: outcome.pauseReason ?? breakerPauseReason(this.breaker.reason()) };
      return;
    }
    await this.dropItem(stored.job.jobId);
  }

  private async afterRefusal(stored: StoredJob, error: unknown): Promise<"stop" | "next"> {
    if (error instanceof FlowRunnerError && error.code === FlowRunnerErrorCode.PAUSED) {
      return "stop"; // the breaker opened in between; it carries the reason and the job is untouched
    }
    if (error instanceof FlowRunnerError && REJECTING_CODES.has(error.code)) {
      const reason: PauseReason = { code: error.code, reasonKind: REJECTED_REASON_KIND, message_vi: error.message_vi, action_vi: error.action_vi };
      await this.store.saveJob({ job: stored.job, status: JobStatus.FAILED, pauseReason: reason }).catch((cause: unknown) => this.warnFrom(cause));
      await this.dropItem(stored.job.jobId);
      return "next";
    }
    this.headPause = { jobId: stored.job.jobId, reason: unexpectedReason(error) };
    return "stop";
  }

  /* ---------- startup ---------- */

  private async readItems(): Promise<QueueItem[]> {
    const read = await this.file.read((cause) => queueErrors.unreadable(this.file.filePath, cause));
    if (read.status === "missing") {
      return [];
    }
    if (read.status === "corrupt") {
      this.warn(
        "FLOW_QUEUE_FILE_CORRUPT",
        `Hàng đợi Flow (${this.file.filePath}) bị hỏng; bản lỗi giữ ở ${read.copyPath ?? "(không chép được)"}. Hàng đợi bắt đầu rỗng.`,
        "Job chưa chạy trong hàng đợi cũ được đánh dấu failed; gửi lại các job đó với mã mới nếu vẫn cần ảnh.",
      );
      return [];
    }
    const unique = new Map<string, QueueItem>();
    for (const item of read.data.items) {
      if (!unique.has(item.jobId)) unique.set(item.jobId, item);
    }
    return [...unique.values()];
  }

  /** Spec 11: a job still `running` was cut off; the runner marks it, it never re-runs by itself. */
  private async recoverInterrupted(): Promise<void> {
    for (const jobId of await this.store.listJobIds()) {
      let stored: StoredJob | null;
      try {
        stored = await this.store.loadJob(jobId);
      } catch (error) {
        this.warnFrom(error);
        continue;
      }
      if (stored === null) continue;
      const inLane = this.list.some((item) => item.jobId === jobId);
      if (stored.status === JobStatus.RUNNING) {
        await this.runner.recover(jobId);
        // It was the head when it ran; keep it first so /resume_flow can continue it.
        const item = this.list.find((entry) => entry.jobId === jobId) ?? { jobId, enqueuedAt: this.now().toISOString() };
        this.list = [item, ...this.list.filter((entry) => entry.jobId !== jobId)];
      } else if (stored.status === JobStatus.QUEUED && !inLane) {
        await this.store.saveJob({ job: stored.job, status: JobStatus.FAILED, pauseReason: QUEUE_LOST_REASON }).catch((error: unknown) => this.warnFrom(error));
      }
    }
  }

  /** Drops items whose job finished or vanished; a paused head pauses the lane. */
  private async reconcileItems(): Promise<void> {
    const kept: QueueItem[] = [];
    for (const item of this.list) {
      let stored: StoredJob | null = null;
      try {
        stored = await this.store.loadJob(item.jobId);
      } catch (error) {
        this.warnFrom(error);
      }
      if (stored === null || isFinal(stored.status)) {
        continue;
      }
      if (kept.length === 0 && stored.status !== JobStatus.QUEUED) {
        this.headPause = { jobId: item.jobId, reason: stored.pauseReason ?? RESTART_REASON };
      }
      kept.push(item);
    }
    this.list = kept;
  }

  /* ---------- helpers ---------- */

  private assertStarted(): void {
    if (!this.started) {
      throw queueErrors.notStarted();
    }
  }

  private assertNotPaused(): void {
    if (this.breaker.isOpen()) {
      throw new FlowPausedError(breakerPauseReason(this.breaker.reason()));
    }
    if (this.headPause !== null) {
      throw new FlowPausedError(this.headPause.reason);
    }
  }

  private async dropItem(jobId: string): Promise<void> {
    this.list = this.list.filter((item) => item.jobId !== jobId);
    // Memory is the truth for this run; a failed write only means the item is dropped again on restart.
    await this.persist().catch((error: unknown) => this.warnFrom(error));
  }

  private persist(): Promise<QueueFile> {
    return this.file.update(
      () => ({ schemaVersion: STATE_SCHEMA_VERSION, items: this.items() }),
      (cause) => queueErrors.writeFailed(this.file.filePath, cause),
    );
  }

  /**
   * Raw read of manifest.json. ManifestStore.load() is not used: it removes temp files, which
   * could be the runner's in-flight atomic write of the same manifest.
   */
  private async readManifest(jobId: string): Promise<unknown> {
    const path = this.store.manifestPath(jobId);
    for (let attempt = 1; ; attempt += 1) {
      let text: string;
      try {
        text = await nodeFs.readFile(path, "utf8");
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        if (code === "ENOENT") return null;
        if (typeof code === "string" && RETRYABLE_READ_CODES.has(code) && attempt < MANIFEST_READ_ATTEMPTS) {
          await this.sleep(MANIFEST_READ_BACKOFF_MS * attempt);
          continue;
        }
        throw queueErrors.unreadable(path, error);
      }
      try {
        return JSON.parse(text) as unknown;
      } catch {
        throw queueErrors.manifestCorrupt(path);
      }
    }
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lock.then(task, task);
    this.lock = run.catch(() => undefined);
    return run;
  }

  private warn(code: string, message_vi: string, action_vi: string): void {
    this.warningList.push({ code, message_vi, action_vi, at: this.now().toISOString() });
  }

  private warnFrom(error: unknown): void {
    const guided = error as { code?: unknown; message_vi?: unknown; action_vi?: unknown } | null;
    if (typeof guided?.code === "string" && typeof guided.message_vi === "string" && typeof guided.action_vi === "string") {
      this.warn(guided.code, guided.message_vi, guided.action_vi);
    } else {
      const reason = unexpectedReason(error);
      this.warn(reason.code, reason.message_vi, reason.action_vi);
    }
  }
}
