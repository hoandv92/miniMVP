/**
 * JobRunner: runs one Flow job end to end (Flow spec 6, 7, 10, 11) in the job's mode (FLW-7, amend 2026-11-19):
 * `agent` (default) sends batches of ≤ `agentBatchSize` shots, one Send each (runner-agent.ts); `direct` sends one
 * shot per Send (runner-shot.ts). A job keeps its mode: `run` stores the resolved mode, a job stored without one
 * resumes in Direct Canvas (it started there), and no failure ever switches mode.
 *
 * Job lifecycle: validate (job-level issue ⇒ reject before touching anything; shot-level issue ⇒
 * that shot `error`) → refuse while the breaker is open (`FLOW_PAUSED`) → create / load the
 * manifest (shots left `running` by a crash ⇒ `interrupted`, never re-run) → every `pending` shot
 * in order through `ShotRunner` (runner-shot.ts), `jitter(sendIntervalMs)` between Sends, and a longer
 * `jitter(projectSwitchRestMs)` before the first Send on another Project key than the previous Send. At the start of
 * that rest the module's Chrome is fully closed and started again (`restartBrowser`, unless the job turns it off), so
 * the new key's Project opens in a fresh browser session.
 *
 * Every failure is decided by the one ErrorGuard (trap B3). A trip pauses the job and stops: no
 * retry, no next shot, no other mode (spec 10.2, trap B1). Recovery stays in the job's mode.
 */
import { type PlannedShot, planAgentBatches } from "./agent/batches.js";
import { agentBatchSizeOf, FlowMode, flowModeOf, type FlowJobInput, type JobIssue, promptStyleOf, validateJob } from "./job/validate.js";
import { AgentBatchRunner, type QuotaChooser } from "./runner-agent.js";
import { type PreparedJob, ShotRunner } from "./runner-shot.js";
import { FlowJobStore, isSafeJobId, ProjectMap, projectsFilePath } from "./runner-store.js";
import {
  type CleanupFs,
  projectSwitchRestOf,
  restartBrowserOnProjectSwitchOf,
  runnerJobIssues,
  runnerShotIssues,
  sendIntervalOf,
  shotErrorFromIssues,
} from "./runner-support.js";
import {
  type AgentCollectorFactory,
  type CollectorFactory,
  FlowRunnerError,
  FlowRunnerErrorCode,
  type JobOutcome,
  type JobStats,
  JobStatus,
  type JobStatusValue,
  type PauseReason,
  type RunnerBreaker,
  type RunnerClock,
  type RunnerDriver,
  type RunnerEventMap,
  type RunnerEventName,
  RunnerEvents,
  type RunnerGuard,
  type RunnerObserver,
  type RunnerTaint,
  SEND_WAIT_SLICE_MS,
} from "./runner-types.js";
import { type Manifest, type ManifestStore, newManifest, type ShotError, ShotStatus, type ShotStatusValue } from "./store/manifest.js";
import { jitter, sleep } from "./timing.js";

export interface JobRunnerOptions {
  dataRoot: string;
  /** For `validateJob`: absolute path → exists. */
  fileExists: (absolutePath: string) => boolean;
  skuPattern?: RegExp;
  driver: RunnerDriver;
  observer: RunnerObserver;
  createCollector: CollectorFactory;
  /** Agent mode: one collector per batch (production: AgentBatchCollector + AgentPageWatch, runtime.ts). */
  createAgentCollector: AgentCollectorFactory;
  guard: RunnerGuard;
  breaker: RunnerBreaker;
  taint: RunnerTaint;
  /**
   * Fully closes the module's Chrome and starts a clean one (same profile). Called before the first Send on another
   * Project key than the previous Send, before that shot's Project is opened. Absent: never restarts.
   */
  restartBrowser?: () => Promise<void>;
  /** URL of the Flow tab, for the login-page signal and the Project actually in use. */
  pageUrl?: () => Promise<string | null>;
  store?: FlowJobStore;
  /** Models out of quota (FMS-4): picks the model each Agent batch starts on. Absent: the job's own model. */
  quota?: QuotaChooser;
  projects?: ProjectMap;
  clock?: Partial<RunnerClock>;
  cleanupFs?: Partial<CleanupFs>;
  onListenerError?: (event: RunnerEventName, error: unknown) => void;
}

interface ActiveJob {
  jobId: string;
  cancelRequested: boolean;
}

/** The last Send attempt of this process: when, and on which Project key. */
interface LastSend {
  at: number;
  projectKey: string;
  /** When that Send's shot or batch finished (images collected or failed); the Project-switch rest counts from here. */
  doneAt: number | null;
}

/** Why the shot or batch loop stopped early: the job pauses with this reason. */
interface LoopStop {
  shotId: string | null;
  reason: PauseReason;
}

const SendGate = { GO: "go", CANCEL: "cancel", BREAKER: "breaker" } as const;
type SendGateValue = (typeof SendGate)[keyof typeof SendGate];

/** A new job keeps the mode it starts with (FLW-7): the resolved mode is stored with it. */
function withMode(job: FlowJobInput, mode: FlowJobInput["defaults"]["flowMode"]): FlowJobInput {
  return job.defaults?.flowMode !== undefined ? job : { ...job, defaults: { ...job.defaults, flowMode: mode } };
}

const INTERRUPTED_ERROR: ShotError = {
  code: "FLOW_SHOT_INTERRUPTED",
  message_vi: "host_bridge đã dừng (tắt máy, lỗi hoặc khởi động lại) khi cảnh này đang chạy; có thể Flow đã tạo ảnh nhưng chưa lưu.",
  action_vi: "Mở thư mục ảnh của vòng và Project Flow để xem; cảnh này không tự chạy lại. Cần ảnh thì gửi job mới cho riêng cảnh này.",
};

const RESTART_REASON: PauseReason = {
  code: "FLOW_HOST_RESTARTED",
  reasonKind: "restart",
  message_vi: "host_bridge đã khởi động lại khi job đang chạy; cảnh dở dang được đánh dấu bị gián đoạn, không tự chạy lại.",
  action_vi: "Kiểm cửa sổ Chrome của module Flow, rồi chạy tiếp bằng /resume_flow (các cảnh còn chờ sẽ chạy, cảnh bị gián đoạn thì không).",
};

const BREAKER_UNKNOWN_REASON: PauseReason = {
  code: "FLOW_PAUSED",
  reasonKind: "breaker",
  message_vi: "Cầu dao module Flow đang mở.",
  action_vi: "Mở cửa sổ Chrome của module Flow kiểm tra trước.",
};

const runnerErrors = {
  jobInvalid: (issues: JobIssue[]) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_INVALID,
      `Job bị từ chối, chưa có gì gửi sang Flow: ${issues.map((entry) => entry.message_vi).join(" ")}`,
      [...new Set(issues.map((entry) => entry.action_vi))].join(" "),
      issues,
    ),
  paused: (reason: PauseReason) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.PAUSED,
      `Module Flow đang tạm dừng (cầu dao mở): ${reason.message_vi}`,
      `${reason.action_vi} Chỉ Bắp Đại Ca mở lại bằng /resume_flow.`,
    ),
  busy: (jobId: string) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.BUSY,
      `Module Flow đang bận với job ${jobId}; chỉ chạy một job mỗi lần (một tab).`,
      "Chờ job đang chạy xong hoặc tạm dừng, rồi gửi lại.",
    ),
  notFound: (jobId: string) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_NOT_FOUND,
      `Không tìm thấy job ${JSON.stringify(jobId)} (chưa từng chạy hoặc đã bị xóa).`,
      "Kiểm lại mã job; muốn chạy thì gửi job mới.",
    ),
  conflict: (jobId: string) =>
    new FlowRunnerError(
      FlowRunnerErrorCode.JOB_CONFLICT,
      `Job ${jobId} đã có manifest với danh sách cảnh khác job vừa gửi.`,
      "Gửi job với mã mới; không đổi danh sách cảnh của một job đã chạy.",
    ),
};

function internalReason(error: unknown): PauseReason {
  const guided = error as { code?: unknown; message_vi?: unknown; action_vi?: unknown } | null;
  if (typeof guided?.code === "string" && typeof guided.message_vi === "string" && typeof guided.action_vi === "string") {
    return { code: guided.code, reasonKind: "internal", message_vi: guided.message_vi, action_vi: guided.action_vi };
  }
  return {
    code: "FLOW_RUNNER_INTERNAL",
    reasonKind: "internal",
    message_vi: `Module Flow gặp lỗi nội bộ khi chạy job (${error instanceof Error ? error.name : typeof error}); đã tạm dừng job.`,
    action_vi: "Xem nhật ký host_bridge; ảnh và manifest đã lưu vẫn còn. Xử lý xong thì chạy tiếp job.",
  };
}

function isFinal(status: JobStatusValue): boolean {
  return status === JobStatus.COMPLETED || status === JobStatus.CANCELLED || status === JobStatus.FAILED;
}

function statusOf(manifest: ManifestStore, shotId: string): ShotStatusValue | null {
  return manifest.snapshot()?.shots.find((shot) => shot.shotId === shotId)?.status ?? null;
}

function sameShots(manifest: Manifest, job: FlowJobInput): boolean {
  const ids = new Set(job.shots.map((shot) => shot.shotId));
  return manifest.shots.length === ids.size && manifest.shots.every((shot) => ids.has(shot.shotId));
}

export class JobRunner {
  private readonly events: RunnerEvents;
  private readonly clock: RunnerClock;
  private readonly store: FlowJobStore;
  private readonly projects: ProjectMap;
  private readonly shots: ShotRunner;
  private readonly batches: AgentBatchRunner;
  private active: ActiveJob | null = null;
  private readonly cancelling = new Set<string>();
  /** The last Send (any job), so the gap and the Project-switch rest hold across shots, resumes and jobs. */
  private lastSend: LastSend | null = null;

  constructor(private readonly options: JobRunnerOptions) {
    this.events = new RunnerEvents(options.onListenerError);
    this.clock = { now: Date.now, sleep, random: Math.random, ...options.clock };
    this.store = options.store ?? new FlowJobStore(options.dataRoot);
    this.projects = options.projects ?? new ProjectMap(projectsFilePath(options.dataRoot));
    const step = {
      driver: options.driver,
      observer: options.observer,
      guard: options.guard,
      taint: options.taint,
      projects: this.projects,
      events: this.events,
      clock: this.clock,
      pageUrl: options.pageUrl,
      cleanupFs: options.cleanupFs,
      onSendAttempted: (projectKey: string) => {
        this.lastSend = { at: this.clock.now(), projectKey, doneAt: null };
      },
    };
    this.shots = new ShotRunner({ ...step, createCollector: options.createCollector });
    this.batches = new AgentBatchRunner({ ...step, createAgentCollector: options.createAgentCollector, store: this.store, ...(options.quota === undefined ? {} : { quota: options.quota }) });
  }

  on<E extends RunnerEventName>(event: E, listener: (payload: RunnerEventMap[E]) => void): () => void {
    return this.events.on(event, listener);
  }

  activeJobId(): string | null {
    return this.active?.jobId ?? null;
  }

  /** Job-level checks only (what `run` does first); throws `FLOW_JOB_INVALID` with `issues`. Touches nothing. */
  validate(job: FlowJobInput): void {
    this.prepare(job);
  }

  /** Validates, refuses while the breaker is open, then runs every `pending` shot of the job. */
  async run(input: FlowJobInput): Promise<JobOutcome> {
    // Stored with its resolved mode, so a resume after a settings change can never switch it (FLW-7).
    const job = withMode(input, flowModeOf(input));
    const prepared = this.prepare(job);
    this.assertBreakerClosed();
    const active = this.claim(job.jobId);
    try {
      const manifest = this.store.manifest(job.jobId);
      const existing = await manifest.load();
      if (existing === null) {
        await manifest.save(newManifest(job.jobId, job.shots.map((shot) => shot.shotId)));
      } else if (!sameShots(existing, job)) {
        throw runnerErrors.conflict(job.jobId);
      }
      await this.store.saveJob({ job, status: JobStatus.RUNNING, pauseReason: null });
      return await this.execute(prepared, manifest, active);
    } finally {
      this.release(active);
    }
  }

  /**
   * Continues the `pending` shots of a stored job. The caller must have closed the breaker
   * (`breaker.resume()`, Bắp Đại Ca's /resume_flow) first. Shots left `running` by a crash become
   * `interrupted` and are not re-run (spec 11).
   */
  async resume(jobId: string): Promise<JobOutcome> {
    if (!isSafeJobId(jobId)) {
      throw runnerErrors.notFound(jobId);
    }
    this.assertBreakerClosed();
    const active = this.claim(jobId);
    try {
      const stored = await this.store.loadJob(jobId);
      const manifest = this.store.manifest(jobId);
      const existing = stored === null ? null : await manifest.load();
      if (stored === null || existing === null) {
        throw runnerErrors.notFound(jobId);
      }
      if (isFinal(stored.status)) {
        return { jobId, status: stored.status, stats: this.stats(existing, this.clock.now()), pauseReason: stored.pauseReason };
      }
      // A job stored before flow_mode existed started in Direct Canvas and stays there (FLW-7).
      const job = withMode(stored.job, FlowMode.DIRECT);
      const prepared = this.prepare(job);
      if (!sameShots(existing, job)) {
        throw runnerErrors.conflict(jobId);
      }
      await this.store.saveJob({ job, status: JobStatus.RUNNING, pauseReason: null });
      return await this.execute(prepared, manifest, active);
    } finally {
      this.release(active);
    }
  }

  /**
   * For host_bridge startup (spec 11): a job stored as `running` was cut off by a crash or restart.
   * Its `running` shots become `interrupted` and the job `paused`; nothing is sent to Flow and
   * nothing runs until someone calls `resume`. True when the job was recovered.
   */
  async recover(jobId: string): Promise<boolean> {
    if (!isSafeJobId(jobId) || this.active?.jobId === jobId) {
      return false;
    }
    const stored = await this.store.loadJob(jobId);
    if (stored === null || stored.status !== JobStatus.RUNNING) {
      return false;
    }
    const manifest = this.store.manifest(jobId);
    if ((await manifest.load()) !== null) {
      await this.markInterrupted(manifest);
    }
    await this.store.saveJob({ job: stored.job, status: JobStatus.PAUSED, pauseReason: RESTART_REASON });
    return true;
  }

  /**
   * Running job: stops after the current shot, the rest become `skipped`. Stored job not running
   * (e.g. paused): its pending shots become `skipped` at once. False when unknown or already final.
   */
  async cancel(jobId: string): Promise<boolean> {
    if (this.active?.jobId === jobId) {
      this.active.cancelRequested = true;
      return true;
    }
    if (!isSafeJobId(jobId) || this.cancelling.has(jobId)) {
      return false;
    }
    this.cancelling.add(jobId);
    try {
      const stored = await this.store.loadJob(jobId);
      if (stored === null || isFinal(stored.status)) {
        return false;
      }
      const manifest = this.store.manifest(jobId);
      if ((await manifest.load()) === null) {
        return false;
      }
      await this.markInterrupted(manifest);
      await this.finish(stored.job, manifest, true, this.clock.now());
      return true;
    } finally {
      this.cancelling.delete(jobId);
    }
  }

  private prepare(job: FlowJobInput): PreparedJob {
    const validation = validateJob(job, { dataRoot: this.options.dataRoot, fileExists: this.options.fileExists, skuPattern: this.options.skuPattern });
    const jobIssues = [...runnerJobIssues(job), ...validation.jobIssues];
    if (jobIssues.length > 0 || validation.outputDir === null || validation.skuDir === null) {
      throw runnerErrors.jobInvalid(jobIssues);
    }
    const shotIssues = new Map<string, JobIssue[]>();
    for (const shot of job.shots) {
      const issues = [...(validation.shotIssues[shot.shotId] ?? []), ...runnerShotIssues(job, shot)];
      if (issues.length > 0) {
        shotIssues.set(shot.shotId, issues);
      }
    }
    const references = new Map(validation.shots.map((shot) => [shot.shotId, shot.referencePaths]));
    return { job, outputDir: validation.outputDir, skuDir: validation.skuDir, references, shotIssues };
  }

  private async execute(prepared: PreparedJob, manifest: ManifestStore, active: ActiveJob): Promise<JobOutcome> {
    const { job } = prepared;
    const startedAt = this.clock.now();
    try {
      if (!this.projects.isLoaded()) {
        await this.projects.load();
      }
      await this.markInterrupted(manifest);
      await this.markInvalidShots(prepared, manifest);
      // The job's own mode only: an Agent failure never falls back to Direct Canvas (FLW-3, FLW-7).
      const stop =
        flowModeOf(job) === FlowMode.AGENT ? await this.runAgentBatches(prepared, manifest, active) : await this.runDirectShots(prepared, manifest, active);
      if (stop !== null) return await this.pause(job, manifest, stop.shotId, stop.reason, startedAt);
      return await this.finish(job, manifest, active.cancelRequested, startedAt);
    } catch (error) {
      // Disk or programming failure: pause (never continue blind). A shot still `running` on disk
      // becomes `interrupted` on the next resume, so it is never sent twice.
      return this.pause(job, manifest, null, internalReason(error), startedAt);
    }
  }

  /** Direct Canvas: every pending shot in order, one Send each. */
  private async runDirectShots(prepared: PreparedJob, manifest: ManifestStore, active: ActiveJob): Promise<LoopStop | null> {
    const { job } = prepared;
    for (const [index, shot] of job.shots.entries()) {
      if (statusOf(manifest, shot.shotId) !== ShotStatus.PENDING) continue;
      const gate = await this.gateSend(job, active);
      if (gate === SendGate.CANCEL) break;
      if (gate === SendGate.BREAKER) return { shotId: shot.shotId, reason: this.breakerReason() };
      const outcome = await this.shots.run(prepared, manifest, shot, index);
      this.markSendDone();
      if (outcome.kind === "paused") return { shotId: shot.shotId, reason: outcome.reason };
    }
    return null;
  }

  /**
   * Agent mode: the pending shots (re-read now, so a resume regroups what is left) split into batches of
   * `agentBatchSize` (agent/batches.ts), one Send per batch, the same gap / restart / rest rules before each Send.
   */
  private async runAgentBatches(prepared: PreparedJob, manifest: ManifestStore, active: ActiveJob): Promise<LoopStop | null> {
    const { job } = prepared;
    const pending: PlannedShot[] = job.shots
      .filter((shot) => statusOf(manifest, shot.shotId) === ShotStatus.PENDING)
      .map((shot) => ({
        shotId: shot.shotId,
        promptText: shot.promptText,
        aspectRatio: shot.aspectRatio ?? job.defaults.aspectRatio ?? "",
        references: prepared.references.get(shot.shotId) ?? [],
      }));
    const plan = planAgentBatches(pending, { batchSize: agentBatchSizeOf(job), model: job.defaults.model ?? "", style: promptStyleOf(job) });
    for (const rejected of plan.rejected) {
      await manifest.updateShot(rejected.shotId, { status: ShotStatus.ERROR, error: rejected.error });
      this.events.emit("shot_failed", { jobId: job.jobId, shotId: rejected.shotId, ...rejected.error });
    }
    for (const [batchIndex, batch] of plan.batches.entries()) {
      const head = batch[0]?.shotId ?? null;
      const gate = await this.gateSend(job, active);
      if (gate === SendGate.CANCEL) break;
      if (gate === SendGate.BREAKER) return { shotId: head, reason: this.breakerReason() };
      const outcome = await this.batches.run(prepared, manifest, batch, batchIndex);
      this.markSendDone();
      if (outcome.kind === "paused") return { shotId: head, reason: outcome.reason };
    }
    return null;
  }

  /** Before every Send (shot or batch): cancel and breaker, Chrome restart on a Project switch, the gap / rest. */
  private async gateSend(job: FlowJobInput, active: ActiveJob): Promise<SendGateValue> {
    if (active.cancelRequested) return SendGate.CANCEL;
    if (this.options.breaker.isOpen()) return SendGate.BREAKER;
    await this.restartOnProjectSwitch(job);
    await this.waitBeforeSend(job, active);
    if (active.cancelRequested) return SendGate.CANCEL;
    if (this.options.breaker.isOpen()) return SendGate.BREAKER;
    return SendGate.GO;
  }

  private async markInterrupted(manifest: ManifestStore): Promise<void> {
    for (const shot of manifest.snapshot()?.shots ?? []) {
      if (shot.status === ShotStatus.RUNNING) {
        await manifest.updateShot(shot.shotId, { status: ShotStatus.INTERRUPTED, error: INTERRUPTED_ERROR });
      }
    }
  }

  /** Shots that failed validation become `error` before anything reaches Flow (spec 3.1, 6.1). */
  private async markInvalidShots(prepared: PreparedJob, manifest: ManifestStore): Promise<void> {
    for (const [shotId, issues] of prepared.shotIssues) {
      if (statusOf(manifest, shotId) !== ShotStatus.PENDING) continue;
      const error = shotErrorFromIssues(issues);
      await manifest.updateShot(shotId, { status: ShotStatus.ERROR, error });
      this.events.emit("shot_failed", { jobId: prepared.job.jobId, shotId, ...error });
    }
  }

  private async pause(job: FlowJobInput, manifest: ManifestStore, shotId: string | null, reason: PauseReason, startedAt: number): Promise<JobOutcome> {
    await this.store.saveJob({ job, status: JobStatus.PAUSED, pauseReason: reason }).catch(() => undefined);
    this.events.emit("job_paused", { jobId: job.jobId, shotId, reason });
    return { jobId: job.jobId, status: JobStatus.PAUSED, stats: this.stats(manifest.snapshot(), startedAt), pauseReason: reason };
  }

  private async finish(job: FlowJobInput, manifest: ManifestStore, cancelled: boolean, startedAt: number): Promise<JobOutcome> {
    if (cancelled) {
      for (const shot of manifest.snapshot()?.shots ?? []) {
        if (shot.status === ShotStatus.PENDING) {
          await manifest.updateShot(shot.shotId, { status: ShotStatus.SKIPPED });
        }
      }
    }
    const status: JobStatusValue = cancelled ? JobStatus.CANCELLED : JobStatus.COMPLETED;
    await this.store.saveJob({ job, status, pauseReason: null });
    const stats = this.stats(manifest.snapshot(), startedAt);
    this.events.emit("job_completed", { jobId: job.jobId, cancelled, stats });
    return { jobId: job.jobId, status, stats, pauseReason: null };
  }

  /**
   * Spec 10.1: `jitter(sendIntervalMs)` between two Sends, counting time already spent since the last one. When the
   * previous Send used another Project key, the rest `jitter(projectSwitchRestMs)` (0 disables it) counts from the end
   * of that Send's shot or batch, so the image wait never eats the rest; the send interval still counts from the Send.
   * The first Send of the process never waits. Slept in slices, stopping early on cancel or an open breaker (the caller
   * checks both right after).
   */
  private async waitBeforeSend(job: FlowJobInput, active: ActiveJob): Promise<void> {
    const last = this.lastSend;
    if (last === null) return;
    const now = this.clock.now();
    let remaining = jitter(sendIntervalOf(job), this.clock.random) - (now - last.at);
    const rest = projectSwitchRestOf(job);
    if (last.projectKey !== job.projectKey && rest > 0) {
      remaining = Math.max(remaining, jitter(rest, this.clock.random) - (now - (last.doneAt ?? last.at)));
    }
    while (remaining > 0) {
      if (active.cancelRequested || this.options.breaker.isOpen()) return;
      const slice = Math.min(remaining, SEND_WAIT_SLICE_MS);
      await this.clock.sleep(slice);
      remaining -= slice;
    }
  }

  /**
   * The previous Send (any job, this process) used another Project key: restart Chrome before the rest, so the rest
   * runs on the fresh browser. Never before the first Send of the process. A failure throws (the job pauses with the
   * session's guided error); every Send attempt updates `lastSend`, so one switch restarts at most once.
   */
  private async restartOnProjectSwitch(job: FlowJobInput): Promise<void> {
    const last = this.lastSend;
    const restart = this.options.restartBrowser;
    if (last === null || restart === undefined || last.projectKey === job.projectKey || !restartBrowserOnProjectSwitchOf(job)) {
      return;
    }
    await restart();
  }

  /** The shot or batch of the last Send has finished: the Project-switch rest starts now. */
  private markSendDone(): void {
    if (this.lastSend !== null) {
      this.lastSend.doneAt = this.clock.now();
    }
  }

  private breakerReason(): PauseReason {
    const trip = this.options.breaker.reason();
    return trip === null ? BREAKER_UNKNOWN_REASON : { code: trip.reason, reasonKind: trip.kind, message_vi: trip.message_vi, action_vi: trip.action_vi };
  }

  private assertBreakerClosed(): void {
    if (this.options.breaker.isOpen()) {
      throw runnerErrors.paused(this.breakerReason());
    }
  }

  private claim(jobId: string): ActiveJob {
    if (this.active !== null) {
      throw runnerErrors.busy(this.active.jobId);
    }
    if (this.cancelling.has(jobId)) {
      throw runnerErrors.busy(jobId);
    }
    this.active = { jobId, cancelRequested: false };
    return this.active;
  }

  private release(active: ActiveJob): void {
    if (this.active === active) {
      this.active = null;
    }
  }

  private stats(manifest: Manifest | null, startedAt: number): JobStats {
    const count = (status: ShotStatusValue) => manifest?.shots.filter((shot) => shot.status === status).length ?? 0;
    return {
      completed: count(ShotStatus.COMPLETED),
      failed: count(ShotStatus.ERROR),
      pending: count(ShotStatus.PENDING) + count(ShotStatus.RUNNING),
      skipped: count(ShotStatus.SKIPPED),
      interrupted: count(ShotStatus.INTERRUPTED),
      durationMs: Math.max(0, this.clock.now() - startedAt),
    };
  }
}
