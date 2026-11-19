import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { breakerFilePath, BreakerTripKind, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import { FLOW_STATE_DIR } from "../../src/flow/guard/state-file.js";
import type { FlowJobInput } from "../../src/flow/job/validate.js";
import { FlowQueue, type FlowQueueOptions, queueFilePath, type QueueRunner } from "../../src/flow/queue.js";
import { JobRunner } from "../../src/flow/runner.js";
import { FlowJobStore } from "../../src/flow/runner-store.js";
import {
  FlowRunnerError,
  FlowRunnerErrorCode,
  type JobOutcome,
  JobStatus,
  type JobStatusValue,
  type PauseReason,
  type RunnerDriver,
  type RunnerGuard,
  type RunnerObserver,
} from "../../src/flow/runner-types.js";
import { type Manifest, newManifest, ShotStatus } from "../../src/flow/store/manifest.js";

/* ---------- fixtures ---------- */

const FIXED_NOW = new Date("2026-11-19T02:00:00.000Z");
const QUOTA_TRIP = {
  kind: BreakerTripKind.QUOTA,
  reason: "FLOW_QUOTA",
  message_vi: "Flow báo hết hạn mức tạo ảnh.",
  action_vi: "Chờ hạn mức hồi lại rồi chạy tiếp bằng /resume_flow.",
};
const INTERNAL_REASON: PauseReason = {
  code: "FLOW_RUNNER_INTERNAL",
  reasonKind: "internal",
  message_vi: "Module Flow gặp lỗi nội bộ khi chạy job; đã tạm dừng job.",
  action_vi: "Xem nhật ký host_bridge.",
};

function job(jobId: string, overrides: Partial<FlowJobInput> = {}): FlowJobInput {
  return {
    jobId,
    sku: "A0123",
    round: 1,
    projectKey: "A0123",
    defaults: { aspectRatio: "3:4", imagesPerShot: 1, sendIntervalMs: 6000 },
    shots: [
      { shotId: "1", promptText: "a bottle on a table", referenceImages: [] },
      { shotId: "2", promptText: "a bottle in a kitchen", referenceImages: [] },
    ],
    ...overrides,
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const stats = { completed: 0, failed: 0, pending: 0, skipped: 0, interrupted: 0, durationMs: 0 };

/**
 * Behaves like JobRunner towards the store (job.json statuses) but each run / resume waits until
 * the test settles it, so ordering and "one job at a time" can be observed.
 */
class FakeRunner implements QueueRunner {
  readonly calls: string[] = [];
  readonly invalid = new Set<string>();
  readonly failOnRun = new Map<string, FlowRunnerError>();
  private active: string | null = null;
  private readonly waiting = new Map<string, Deferred<JobOutcome>>();

  constructor(private readonly store: FlowJobStore) {}

  validate(input: FlowJobInput): void {
    if (this.invalid.has(input.jobId)) {
      throw new FlowRunnerError(FlowRunnerErrorCode.JOB_INVALID, "Job bị từ chối.", "Sửa job.", [
        { code: "REFERENCE_MISSING", message_vi: "Thiếu ảnh tham chiếu.", action_vi: "Chép ảnh vào." },
      ]);
    }
  }

  run(input: FlowJobInput): Promise<JobOutcome> {
    this.calls.push(`run:${input.jobId}`);
    const failure = this.failOnRun.get(input.jobId);
    if (failure) {
      return Promise.reject(failure);
    }
    return this.execute(input);
  }

  async resume(jobId: string): Promise<JobOutcome> {
    this.calls.push(`resume:${jobId}`);
    const stored = await this.store.loadJob(jobId);
    if (stored === null) {
      throw new FlowRunnerError(FlowRunnerErrorCode.JOB_NOT_FOUND, "Không thấy job.", "Kiểm mã job.");
    }
    return this.execute(stored.job);
  }

  async recover(jobId: string): Promise<boolean> {
    this.calls.push(`recover:${jobId}`);
    const stored = await this.store.loadJob(jobId);
    if (stored?.status !== JobStatus.RUNNING) {
      return false;
    }
    await this.store.saveJob({ job: stored.job, status: JobStatus.PAUSED, pauseReason: { ...INTERNAL_REASON, code: "FLOW_HOST_RESTARTED" } });
    return true;
  }

  async cancel(jobId: string): Promise<boolean> {
    this.calls.push(`cancel:${jobId}`);
    if (this.active === jobId) {
      return true;
    }
    const stored = await this.store.loadJob(jobId);
    if (stored === null) return false;
    await this.store.saveJob({ job: stored.job, status: JobStatus.CANCELLED, pauseReason: null });
    return true;
  }

  activeJobId(): string | null {
    return this.active;
  }

  isWaiting(jobId: string): boolean {
    return this.waiting.has(jobId);
  }

  /** Settles the current run/resume of `jobId` with the given final status. */
  finish(jobId: string, status: JobStatusValue, pauseReason: PauseReason | null = null): void {
    const pending = this.waiting.get(jobId);
    if (!pending) throw new Error(`no run waiting for ${jobId}`);
    pending.resolve({ jobId, status, stats, pauseReason });
  }

  private async execute(input: FlowJobInput): Promise<JobOutcome> {
    if (this.active !== null) {
      throw new FlowRunnerError(FlowRunnerErrorCode.BUSY, "Đang bận.", "Chờ.");
    }
    this.active = input.jobId;
    try {
      await this.store.saveJob({ job: input, status: JobStatus.RUNNING, pauseReason: null });
      const pending = deferred<JobOutcome>();
      this.waiting.set(input.jobId, pending);
      const outcome = await pending.promise;
      this.waiting.delete(input.jobId);
      await this.store.saveJob({ job: input, status: outcome.status, pauseReason: outcome.pauseReason });
      return outcome;
    } finally {
      this.active = null;
    }
  }
}

/* ---------- harness ---------- */

let dataRoot: string;

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-queue-"));
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

async function loadBreaker(): Promise<CircuitBreaker> {
  const breaker = new CircuitBreaker(breakerFilePath(dataRoot));
  await breaker.load();
  return breaker;
}

interface Harness {
  queue: FlowQueue;
  runner: FakeRunner;
  breaker: CircuitBreaker;
  store: FlowJobStore;
}

async function harness(overrides: Partial<FlowQueueOptions> = {}): Promise<Harness> {
  const store = new FlowJobStore(dataRoot);
  const runner = new FakeRunner(store);
  const breaker = await loadBreaker();
  const queue = new FlowQueue({ dataRoot, runner, breaker, store, now: () => FIXED_NOW, ...overrides });
  await queue.start();
  return { queue, runner, breaker, store };
}

function readQueueFile(): { items: { jobId: string; enqueuedAt: string }[] } {
  return JSON.parse(readFileSync(queueFilePath(dataRoot), "utf8"));
}

async function storedStatus(store: FlowJobStore, jobId: string): Promise<string | undefined> {
  return (await store.loadJob(jobId))?.status;
}

/* ---------- tests ---------- */

describe("FlowQueue enqueue and order", () => {
  it("returns 1-based positions in arrival order and persists only {jobId, enqueuedAt}", async () => {
    const { queue, runner } = await harness();
    expect(await queue.enqueue(job("job-a"))).toEqual({ jobId: "job-a", queuedPosition: 1 });
    expect(await queue.enqueue(job("job-b"))).toEqual({ jobId: "job-b", queuedPosition: 2 });
    expect(await queue.enqueue(job("job-c"))).toEqual({ jobId: "job-c", queuedPosition: 3 });
    expect(readQueueFile().items).toEqual([
      { jobId: "job-a", enqueuedAt: FIXED_NOW.toISOString() },
      { jobId: "job-b", enqueuedAt: FIXED_NOW.toISOString() },
      { jobId: "job-c", enqueuedAt: FIXED_NOW.toISOString() },
    ]);
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
  });

  it("runs exactly one job at a time, FIFO", async () => {
    const { queue, runner, store } = await harness();
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(runner.calls).toEqual(["run:job-a"]);
    expect(await storedStatus(store, "job-b")).toBe(JobStatus.QUEUED);
    expect(queue.health()).toEqual({ state: "running", reason_vi: null });

    runner.finish("job-a", JobStatus.COMPLETED);
    await vi.waitFor(() => expect(runner.isWaiting("job-b")).toBe(true));
    expect(runner.calls).toEqual(["run:job-a", "run:job-b"]);
    runner.finish("job-b", JobStatus.COMPLETED);
    await queue.whenIdle();
    expect(readQueueFile().items).toEqual([]);
    expect(queue.health()).toEqual({ state: "idle", reason_vi: null });
    expect(await storedStatus(store, "job-a")).toBe(JobStatus.COMPLETED);
  });

  it("keeps queued jobs across a new FlowQueue instance", async () => {
    const first = await harness({ schedule: () => undefined }); // worker never gets to run
    await first.queue.enqueue(job("job-a"));
    await first.queue.enqueue(job("job-b"));

    const store = new FlowJobStore(dataRoot);
    const runner = new FakeRunner(store);
    const second = new FlowQueue({ dataRoot, runner, breaker: await loadBreaker(), store });
    await second.start();
    expect(second.items().map((item) => item.jobId)).toEqual(["job-a", "job-b"]);
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect((await second.status("job-b")).queued_position).toBe(2);
  });

  it("refuses an invalid job with the runner's issues and stores nothing", async () => {
    const { queue, runner } = await harness();
    runner.invalid.add("job-bad");
    const error = await queue.enqueue(job("job-bad")).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FlowRunnerError);
    expect((error as FlowRunnerError).code).toBe(FlowRunnerErrorCode.JOB_INVALID);
    expect((error as FlowRunnerError).issues).toHaveLength(1);
    expect(existsSync(join(dataRoot, FLOW_STATE_DIR, "jobs", "job-bad"))).toBe(false);
    expect(queue.items()).toEqual([]);
  });

  it("refuses a duplicate jobId while queued and after it finished", async () => {
    const { queue, runner } = await harness();
    await queue.enqueue(job("job-a"));
    await expect(queue.enqueue(job("job-a"))).rejects.toMatchObject({ code: FlowRunnerErrorCode.JOB_CONFLICT });
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    runner.finish("job-a", JobStatus.COMPLETED);
    await queue.whenIdle();
    await expect(queue.enqueue(job("job-a"))).rejects.toMatchObject({ code: FlowRunnerErrorCode.JOB_CONFLICT });
  });

  it("accepts only one of two concurrent enqueues of the same jobId", async () => {
    const { queue } = await harness({ schedule: () => undefined });
    const results = await Promise.allSettled([queue.enqueue(job("job-a")), queue.enqueue(job("job-a"))]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(queue.items()).toHaveLength(1);
  });
});

describe("FlowQueue and the circuit breaker", () => {
  it("refuses new jobs with FLOW_PAUSED and the reason while the breaker is open; nothing is enqueued", async () => {
    const { queue, breaker } = await harness();
    await breaker.trip(QUOTA_TRIP);
    const error = await queue.enqueue(job("job-a")).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: FlowRunnerErrorCode.PAUSED });
    expect((error as { reason: PauseReason }).reason).toMatchObject({ code: "FLOW_QUOTA", message_vi: QUOTA_TRIP.message_vi });
    expect((error as FlowRunnerError).message_vi).toContain(QUOTA_TRIP.message_vi);
    expect((error as FlowRunnerError).action_vi).toContain("/resume_flow");
    expect(queue.items()).toEqual([]);
    expect(existsSync(join(dataRoot, FLOW_STATE_DIR, "jobs", "job-a"))).toBe(false);
    expect(queue.health()).toEqual({ state: "paused", reason_vi: QUOTA_TRIP.message_vi });
  });

  it("stops pulling queued jobs after a trip, then resume continues exactly the paused job once", async () => {
    const { queue, runner, breaker, store } = await harness();
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));

    await breaker.trip(QUOTA_TRIP);
    runner.finish("job-a", JobStatus.PAUSED, { code: "FLOW_QUOTA", reasonKind: "quota", message_vi: QUOTA_TRIP.message_vi, action_vi: QUOTA_TRIP.action_vi });
    await queue.whenIdle();
    expect(runner.calls).toEqual(["run:job-a"]);
    expect(queue.items().map((item) => item.jobId)).toEqual(["job-a", "job-b"]);
    expect(await storedStatus(store, "job-b")).toBe(JobStatus.QUEUED);
    expect(queue.health()).toEqual({ state: "paused", reason_vi: QUOTA_TRIP.message_vi });

    expect(await queue.resume()).toEqual({ was_paused: true, resumed_job_id: "job-a" });
    expect(breaker.isOpen()).toBe(false);
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(runner.calls).toEqual(["run:job-a", "resume:job-a"]);

    // A second resume while it runs changes nothing.
    expect(await queue.resume()).toEqual({ was_paused: false, resumed_job_id: null });

    runner.finish("job-a", JobStatus.COMPLETED);
    await vi.waitFor(() => expect(runner.isWaiting("job-b")).toBe(true));
    runner.finish("job-b", JobStatus.COMPLETED);
    await queue.whenIdle();
    expect(runner.calls).toEqual(["run:job-a", "resume:job-a", "run:job-b"]);
  });

  it("resume with a closed breaker and nothing paused answers was_paused=false and runs nothing", async () => {
    const { queue, runner } = await harness();
    expect(await queue.resume()).toEqual({ was_paused: false, resumed_job_id: null });
    expect(runner.calls).toEqual([]);
  });

  it("a job paused for an internal reason (breaker closed) blocks the lane until resume", async () => {
    const { queue, runner } = await harness();
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    runner.finish("job-a", JobStatus.PAUSED, INTERNAL_REASON);
    await queue.whenIdle();
    expect(runner.calls).toEqual(["run:job-a"]);
    expect(queue.health()).toEqual({ state: "paused", reason_vi: INTERNAL_REASON.message_vi });
    await expect(queue.enqueue(job("job-c"))).rejects.toMatchObject({ code: FlowRunnerErrorCode.PAUSED });

    expect(await queue.resume()).toEqual({ was_paused: true, resumed_job_id: "job-a" });
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(runner.calls).toEqual(["run:job-a", "resume:job-a"]);
  });

  it("does not start the worker on restart while the breaker is open; resume starts it", async () => {
    const first = await harness({ schedule: () => undefined });
    await first.queue.enqueue(job("job-a"));
    await first.breaker.trip(QUOTA_TRIP);

    const store = new FlowJobStore(dataRoot);
    const runner = new FakeRunner(store);
    const breaker = await loadBreaker();
    const queue = new FlowQueue({ dataRoot, runner, breaker, store });
    await queue.start();
    await queue.whenIdle();
    expect(runner.calls).toEqual([]);
    expect(queue.health()).toEqual({ state: "paused", reason_vi: QUOTA_TRIP.message_vi });

    expect(await queue.resume()).toEqual({ was_paused: true, resumed_job_id: null });
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(runner.calls).toEqual(["run:job-a"]);
  });
});

describe("FlowQueue restart recovery", () => {
  it("recovers a job left running (never resumes it) and keeps the lane paused", async () => {
    const store = new FlowJobStore(dataRoot);
    await store.saveJob({ job: job("job-a"), status: JobStatus.RUNNING, pauseReason: null });
    await store.saveJob({ job: job("job-b"), status: JobStatus.QUEUED, pauseReason: null });
    mkdirSync(join(dataRoot, FLOW_STATE_DIR), { recursive: true });
    writeFileSync(
      queueFilePath(dataRoot),
      JSON.stringify({ schemaVersion: 1, items: [{ jobId: "job-a", enqueuedAt: FIXED_NOW.toISOString() }, { jobId: "job-b", enqueuedAt: FIXED_NOW.toISOString() }] }),
    );
    const runner = new FakeRunner(store);
    const queue = new FlowQueue({ dataRoot, runner, breaker: await loadBreaker(), store });
    await queue.start();
    await queue.whenIdle();
    expect(runner.calls).toEqual(["recover:job-a"]);
    expect(await storedStatus(store, "job-a")).toBe(JobStatus.PAUSED);
    expect(await storedStatus(store, "job-b")).toBe(JobStatus.QUEUED);
    expect(queue.health().state).toBe("paused");
  });

  it("with the real JobRunner: running shots become interrupted, nothing is sent to Flow", async () => {
    const store = new FlowJobStore(dataRoot);
    const input = job("job-a");
    const manifest = store.manifest("job-a");
    await manifest.save(newManifest("job-a", ["1", "2"], FIXED_NOW));
    await manifest.updateShot("1", { status: ShotStatus.COMPLETED });
    await manifest.updateShot("2", { status: ShotStatus.RUNNING });
    await store.saveJob({ job: input, status: JobStatus.RUNNING, pauseReason: null });

    const forbidden = () => {
      throw new Error("Flow must not be touched on restart");
    };
    const breaker = await loadBreaker();
    const runner = new JobRunner({
      dataRoot,
      fileExists: () => true,
      driver: { generationSubmitted: false, submitShot: forbidden, detectUnusualActivityBanner: forbidden, forgetProject: forbidden } as unknown as RunnerDriver,
      observer: { beginScene: forbidden, onRecords: forbidden, onError: forbidden } as unknown as RunnerObserver,
      createCollector: forbidden,
      createAgentCollector: forbidden,
      guard: { handle: forbidden } as unknown as RunnerGuard,
      breaker,
      taint: { isTainted: () => false },
      store,
    });
    const queue = new FlowQueue({ dataRoot, runner, breaker, store });
    await queue.start();
    await queue.whenIdle();

    const saved = JSON.parse(readFileSync(store.manifestPath("job-a"), "utf8")) as Manifest;
    expect(saved.shots.map((shot) => shot.status)).toEqual([ShotStatus.COMPLETED, ShotStatus.INTERRUPTED]);
    const view = await queue.status("job-a");
    expect(view.status).toBe(JobStatus.PAUSED);
    expect(view.reason?.code).toBe("FLOW_HOST_RESTARTED");
    expect(view.queued_position).toBe(1);
    expect(queue.health().state).toBe("paused");
  });

  it("keeps a corrupt queue.json aside, starts empty with a warning and fails orphaned queued jobs", async () => {
    const store = new FlowJobStore(dataRoot);
    await store.saveJob({ job: job("job-a"), status: JobStatus.QUEUED, pauseReason: null });
    mkdirSync(join(dataRoot, FLOW_STATE_DIR), { recursive: true });
    writeFileSync(queueFilePath(dataRoot), "{ not json");
    const runner = new FakeRunner(store);
    const queue = new FlowQueue({ dataRoot, runner, breaker: await loadBreaker(), store, now: () => FIXED_NOW });
    await queue.start();
    await queue.whenIdle();

    const flowDir = join(dataRoot, FLOW_STATE_DIR);
    expect(readdirSync(flowDir).some((name) => name.startsWith("queue.json.corrupt-"))).toBe(true);
    expect(queue.items()).toEqual([]);
    expect(queue.warnings().map((warning) => warning.code)).toContain("FLOW_QUEUE_FILE_CORRUPT");
    expect(runner.calls).toEqual([]);
    const view = await queue.status("job-a");
    expect(view.status).toBe(JobStatus.FAILED);
    expect(view.reason?.message_vi).toBeTruthy();
    expect(readQueueFile().items).toEqual([]);
  });

  it("drops queue items whose job already finished or vanished", async () => {
    const store = new FlowJobStore(dataRoot);
    await store.saveJob({ job: job("job-done"), status: JobStatus.COMPLETED, pauseReason: null });
    mkdirSync(join(dataRoot, FLOW_STATE_DIR), { recursive: true });
    writeFileSync(
      queueFilePath(dataRoot),
      JSON.stringify({ schemaVersion: 1, items: [{ jobId: "job-done", enqueuedAt: FIXED_NOW.toISOString() }, { jobId: "job-gone", enqueuedAt: FIXED_NOW.toISOString() }] }),
    );
    const runner = new FakeRunner(store);
    const queue = new FlowQueue({ dataRoot, runner, breaker: await loadBreaker(), store });
    await queue.start();
    await queue.whenIdle();
    expect(queue.items()).toEqual([]);
    expect(runner.calls).toEqual([]);
  });
});

describe("FlowQueue failures, cancel and status", () => {
  it("marks a job failed when the runner rejects it at start, then moves on", async () => {
    const { queue, runner } = await harness();
    runner.failOnRun.set(
      "job-a",
      new FlowRunnerError(FlowRunnerErrorCode.JOB_INVALID, "Ảnh tham chiếu đã bị xóa.", "Gửi lại job.", [
        { code: "REFERENCE_MISSING", message_vi: "Thiếu ảnh.", action_vi: "Chép ảnh." },
      ]),
    );
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-b")).toBe(true));
    const view = await queue.status("job-a");
    expect(view.status).toBe(JobStatus.FAILED);
    expect(view.reason).toMatchObject({ code: FlowRunnerErrorCode.JOB_INVALID, message_vi: "Ảnh tham chiếu đã bị xóa." });
    expect(view.queued_position).toBeNull();
  });

  it("pauses the lane on an unexpected runner error instead of continuing blind", async () => {
    const { queue, runner } = await harness();
    runner.failOnRun.set("job-a", new Error("disk exploded") as FlowRunnerError);
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await queue.whenIdle();
    expect(runner.calls).toEqual(["run:job-a"]);
    expect(queue.health().state).toBe("paused");
  });

  it("cancels a queued job without ever running it", async () => {
    const { queue, runner, store } = await harness();
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(await queue.cancel("job-b")).toEqual({ jobId: "job-b", cancelled: true, status: JobStatus.CANCELLED });
    expect(await storedStatus(store, "job-b")).toBe(JobStatus.CANCELLED);
    runner.finish("job-a", JobStatus.COMPLETED);
    await queue.whenIdle();
    expect(runner.calls).toEqual(["run:job-a"]);
    expect(queue.items()).toEqual([]);
  });

  it("asks the runner to stop a running job after the current shot", async () => {
    const { queue, runner } = await harness();
    await queue.enqueue(job("job-a"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(await queue.cancel("job-a")).toEqual({ jobId: "job-a", cancelled: true, status: JobStatus.RUNNING });
    expect(runner.calls).toContain("cancel:job-a");
    runner.finish("job-a", JobStatus.CANCELLED);
    await queue.whenIdle();
    expect(queue.items()).toEqual([]);
  });

  it("cancelling the paused head unblocks the lane while the breaker is closed", async () => {
    const { queue, runner } = await harness();
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    runner.finish("job-a", JobStatus.PAUSED, INTERNAL_REASON);
    await queue.whenIdle();
    expect(await queue.cancel("job-a")).toEqual({ jobId: "job-a", cancelled: true, status: JobStatus.CANCELLED });
    await vi.waitFor(() => expect(runner.isWaiting("job-b")).toBe(true));
    expect(runner.calls).toEqual(["run:job-a", "cancel:job-a", "run:job-b"]);
  });

  it("reports queued jobs without a manifest and finished jobs with their manifest", async () => {
    const { queue, runner, store } = await harness();
    await queue.enqueue(job("job-a"));
    await queue.enqueue(job("job-b"));
    await vi.waitFor(() => expect(runner.isWaiting("job-a")).toBe(true));
    expect(await queue.status("job-b")).toEqual({ jobId: "job-b", status: JobStatus.QUEUED, queued_position: 2, reason: null, manifest: null });

    await store.manifest("job-a").save(newManifest("job-a", ["1", "2"], FIXED_NOW));
    runner.finish("job-a", JobStatus.COMPLETED);
    await vi.waitFor(() => expect(runner.isWaiting("job-b")).toBe(true));
    const view = await queue.status("job-a");
    expect(view.status).toBe(JobStatus.COMPLETED);
    expect(view.queued_position).toBeNull();
    expect((view.manifest as Manifest).shots.map((shot) => shot.shotId)).toEqual(["1", "2"]);
  });

  it("answers FLOW_JOB_NOT_FOUND for unknown and unsafe jobIds", async () => {
    const { queue } = await harness();
    await expect(queue.status("nope")).rejects.toMatchObject({ code: FlowRunnerErrorCode.JOB_NOT_FOUND });
    await expect(queue.status("..\\..\\x")).rejects.toMatchObject({ code: FlowRunnerErrorCode.JOB_NOT_FOUND });
    await expect(queue.cancel("nope")).rejects.toMatchObject({ code: FlowRunnerErrorCode.JOB_NOT_FOUND });
  });
});

describe("FlowQueue exclusive use of the Flow tab (2K upscale, FLW-8)", () => {
  it("runs the task when the lane is idle, reports running meanwhile and idle after", async () => {
    const { queue } = await harness();
    const gate = deferred<string>();
    const result = queue.runExclusive(() => gate.promise);
    await vi.waitFor(() => expect(queue.health().state).toBe("running"));
    gate.resolve("done");
    await expect(result).resolves.toBe("done");
    expect(queue.health()).toEqual({ state: "idle", reason_vi: null });
  });

  it("refuses with FLOW_PAUSED while the breaker is open; the task never runs", async () => {
    const { queue, breaker } = await harness();
    await breaker.trip(QUOTA_TRIP);
    const task = vi.fn(async () => "never");
    await expect(queue.runExclusive(task)).rejects.toMatchObject({ code: FlowRunnerErrorCode.PAUSED });
    expect(task).not.toHaveBeenCalled();
  });

  it("refuses with FLOW_BUSY while a job is in the lane; the task never runs", async () => {
    const { queue, runner } = await harness();
    await queue.enqueue(job("A0123-r1-a"));
    await vi.waitFor(() => expect(runner.isWaiting("A0123-r1-a")).toBe(true));
    const task = vi.fn(async () => "never");
    await expect(queue.runExclusive(task)).rejects.toMatchObject({ code: FlowRunnerErrorCode.BUSY });
    expect(task).not.toHaveBeenCalled();
  });

  it("refuses a second exclusive task while one runs (FLOW_BUSY)", async () => {
    const { queue } = await harness();
    const gate = deferred<void>();
    const first = queue.runExclusive(() => gate.promise);
    await vi.waitFor(() => expect(queue.health().state).toBe("running"));
    await expect(queue.runExclusive(async () => undefined)).rejects.toMatchObject({ code: FlowRunnerErrorCode.BUSY });
    gate.resolve();
    await first;
  });

  it("accepts a job sent during the task but starts it only after the task ends", async () => {
    const { queue, runner } = await harness();
    const gate = deferred<void>();
    const exclusive = queue.runExclusive(() => gate.promise);
    await vi.waitFor(() => expect(queue.health().state).toBe("running"));
    await expect(queue.enqueue(job("A0123-r1-b"))).resolves.toMatchObject({ queuedPosition: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(runner.calls).toEqual([]);
    gate.resolve();
    await exclusive;
    await vi.waitFor(() => expect(runner.isWaiting("A0123-r1-b")).toBe(true));
    expect(runner.calls).toEqual(["run:A0123-r1-b"]);
  });

  it("a failing task releases the lane: the error passes through and the next task runs", async () => {
    const { queue } = await harness();
    await expect(queue.runExclusive(async () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    await expect(queue.runExclusive(async () => 42)).resolves.toBe(42);
  });
});
