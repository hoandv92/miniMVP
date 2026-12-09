import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { driverErrors } from "../../src/flow/driver/errors.js";
import { type ShotSubmission, SettingsOutcome } from "../../src/flow/driver/page-driver.js";
import { breakerFilePath, BreakerTripKind, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import { ErrorGuard, GuardErrorCode } from "../../src/flow/guard/error-guard.js";
import { TaintStore, taintFilePath } from "../../src/flow/guard/taint.js";
import { ClaimRegistry } from "../../src/flow/images/claims.js";
import { type DownloadedImage, ImageCollector } from "../../src/flow/images/collector.js";
import type { FlowJobInput } from "../../src/flow/job/validate.js";
import { RpcErrorKind, type RpcErrorResult } from "../../src/flow/network/errors.js";
import { type ImageRecord, RpcId } from "../../src/flow/network/records.js";
import { JobRunner, type JobRunnerOptions } from "../../src/flow/runner.js";
import { FlowJobStore, ProjectMap, projectsFilePath } from "../../src/flow/runner-store.js";
import { removeStaleShotImages } from "../../src/flow/runner-support.js";
import {
  type CollectorSpec,
  DEFAULT_PROJECT_SWITCH_REST_MS,
  DEFAULT_SEND_INTERVAL_MS,
  FlowRunnerError,
  FlowRunnerErrorCode,
  JobStatus,
  type RunnerDriver,
  type RunnerEventMap,
  type RunnerObserver,
} from "../../src/flow/runner-types.js";
import { type Manifest, ManifestStore, newManifest, ShotStatus } from "../../src/flow/store/manifest.js";

/* ---------- constants ---------- */

const SKU = "A0123";
const PROJECT_KEY = "A0123";
const JOB_ID = "A0123-r1-20261119T080000";
const PROJECT_A = "https://flow.google.com/project/aaa-111";
const PROJECT_B = "https://flow.google.com/project/bbb-222";
const PROJECT_C = "https://flow.google.com/project/ccc-333";
const LOGIN_URL = "https://accounts.google.com/v3/signin/identifier";
const REF_OK = "01_analysis/reference/ref_1.png";
const REF_MISSING = "01_analysis/reference/missing.png";
const FIXED_NOW = new Date("2026-11-19T01:00:00.000Z");
const IMAGE_BYTES_PADDED = 12_000;
const RANDOM_MID = 0.5;

/* ---------- synthetic PNG bytes (header only, zero padded; no real image) ---------- */

function png(width: number, height: number): Uint8Array {
  const bytes = Buffer.alloc(IMAGE_BYTES_PADDED);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return new Uint8Array(bytes);
}

let uuidCounter = 0;
function record(): ImageRecord {
  uuidCounter += 1;
  const uuid = `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, "0")}`;
  return {
    mediaId: `media-${uuidCounter}`,
    workflowId: "wf-1",
    url: `https://flow-content.google/image/${uuid}=w512`,
    seed: 1000 + uuidCounter,
    prompt: null,
    width: 1024,
    height: 1024,
    sourceRpcId: RpcId.IMAGE_RESULT,
  };
}

function rpcError(kind: RpcErrorResult["kind"], code: number | null = null, reasons: string[] = []): RpcErrorResult {
  return {
    kind,
    fatal: true,
    rpcid: RpcId.IMAGE_RESULT,
    code,
    reasons,
    raw: [code, null, reasons],
    message_vi: `Lỗi giả loại ${kind}.`,
    action_vi: "Làm theo hướng dẫn giả.",
  };
}

/* ---------- fakes ---------- */

type Log = string[];

class FakeObserver implements RunnerObserver {
  private readonly recordListeners = new Set<(records: ImageRecord[]) => void>();
  private readonly errorListeners = new Set<(error: RpcErrorResult) => void>();

  constructor(
    private readonly flag: { generationSubmitted: boolean },
    private readonly log: Log,
  ) {}

  get generationSubmitted(): boolean {
    return this.flag.generationSubmitted;
  }

  beginScene(): void {
    this.flag.generationSubmitted = false;
    this.log.push("observer:beginScene");
  }

  /** Production wiring: driver hooks.onBeforeSend → observer.markSubmitted (trap B9). */
  markSubmitted(): void {
    this.flag.generationSubmitted = true;
  }

  onRecords(listener: (records: ImageRecord[]) => void): () => void {
    this.recordListeners.add(listener);
    return () => this.recordListeners.delete(listener);
  }

  onError(listener: (error: RpcErrorResult) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  exclusions(): { mediaIds: string[]; imageKeys: string[] } {
    return { mediaIds: [], imageKeys: [] };
  }

  emitRecords(records: ImageRecord[]): void {
    for (const listener of [...this.recordListeners]) listener(records);
  }

  emitError(error: RpcErrorResult): void {
    for (const listener of [...this.errorListeners]) listener(error);
  }

  listenerCount(): number {
    return this.recordListeners.size + this.errorListeners.size;
  }
}

interface ShotBehaviour {
  /** Thrown before Send (driver failure). */
  failBeforeSend?: unknown;
  /** Page URL after the failure (e.g. the Google login page). */
  pageUrlAfter?: string;
  /** What Flow answers after Send. Default: one image record per requested image. */
  afterSend?: (observer: FakeObserver, imagesPerShot: number) => void;
  banner?: boolean;
}

class FakeDriver implements RunnerDriver {
  generationSubmitted = false;
  observer!: FakeObserver;
  readonly submissions: ShotSubmission[] = [];
  readonly forgotten: string[] = [];
  readonly behaviours = new Map<string, ShotBehaviour>();
  readonly onSubmit: Array<(submission: ShotSubmission) => void> = [];
  private readonly freshProjects = [PROJECT_A, PROJECT_B, PROJECT_C];
  banner = false;
  pageUrl: string | null = null;

  constructor(private readonly log: Log) {}

  /** The real driver runs this whole method inside its UI mutex. */
  async submitShot(submission: ShotSubmission): Promise<{ projectUrl: string; settings: SettingsOutcome; chipsReused: boolean }> {
    const shotId = shotIdOfPrompt(submission.promptText);
    this.log.push(`driver:submit:${shotId}:${submission.projectUrl ?? "new"}`);
    this.submissions.push(submission);
    for (const hook of this.onSubmit) hook(submission);
    const behaviour = this.behaviours.get(shotId) ?? {};
    this.generationSubmitted = false;
    const projectUrl = submission.projectUrl ?? this.createProject();
    this.pageUrl = projectUrl;
    // The real driver reports the open Project before chips and Send (B1 Project leak).
    await submission.onProjectOpened?.(projectUrl);
    this.banner = behaviour.banner ?? false;
    if (behaviour.failBeforeSend !== undefined) {
      if (behaviour.pageUrlAfter !== undefined) this.pageUrl = behaviour.pageUrlAfter;
      this.log.push(`driver:fail:${shotId}`);
      throw behaviour.failBeforeSend;
    }
    // Spec 7.6 step 2: flag first, hook, THEN click.
    this.generationSubmitted = true;
    this.observer.markSubmitted();
    this.log.push(`driver:send:${shotId}:submitted=${this.observer.generationSubmitted}`);
    const perShot = submission.settings.imagesPerShot;
    if (behaviour.afterSend) {
      behaviour.afterSend(this.observer, perShot);
    } else {
      this.observer.emitRecords(Array.from({ length: perShot }, () => record()));
    }
    this.log.push(`driver:submit-end:${shotId}`);
    return { projectUrl, settings: SettingsOutcome.Applied, chipsReused: false };
  }

  /** Direct Canvas jobs never reach the Agent path. */
  async submitBatch(): Promise<{ projectUrl: string }> {
    this.log.push("driver:batch");
    throw new Error("test setup: a Direct Canvas job must not send an Agent batch");
  }

  async detectUnusualActivityBanner(): Promise<boolean> {
    return this.banner;
  }

  forgetProject(projectKey: string): void {
    this.forgotten.push(projectKey);
  }

  submittedShotIds(): string[] {
    return this.submissions.map((submission) => shotIdOfPrompt(submission.promptText));
  }

  private createProject(): string {
    const next = this.freshProjects.shift();
    if (next === undefined) throw new Error("test setup: no more fake projects");
    this.log.push(`driver:new-project:${next}`);
    return next;
  }
}

const PROMPT_PREFIX = "prompt for shot ";
const promptOf = (shotId: string) => `${PROMPT_PREFIX}${shotId}`;
const shotIdOfPrompt = (prompt: string) => prompt.slice(PROMPT_PREFIX.length);

/* ---------- harness ---------- */

let root: string;
let log: Log;
let driver: FakeDriver;
let observer: FakeObserver;
let breaker: CircuitBreaker;
let taint: TaintStore;
let guard: ErrorGuard;
let runnerNow: number;
let intervalSleeps: number[];
const collectorSpecs: CollectorSpec[] = [];
let collectorTimeoutMs: number | undefined;
let listenerErrors: unknown[];

const outputDir = () => join(root, "sku", SKU, "02_images", "round_1");
const jobStore = () => new FlowJobStore(root, { now: () => FIXED_NOW });

/** Direct Canvas jobs: this file covers the Direct Canvas path; Agent mode lives in runner-agent.test.ts. */
function job(shotIds: string[] = ["S1", "S2", "S3"], overrides: Partial<FlowJobInput> = {}): FlowJobInput {
  const { defaults = { aspectRatio: "1:1", imagesPerShot: 1, model: "model-x" }, ...rest } = overrides;
  return {
    jobId: JOB_ID,
    sku: SKU,
    round: 1,
    projectKey: PROJECT_KEY,
    defaults: { flowMode: "direct", ...defaults },
    shots: shotIds.map((shotId) => ({ shotId, promptText: promptOf(shotId), referenceImages: [REF_OK] })),
    ...rest,
  };
}

async function newGuardState(): Promise<void> {
  breaker = new CircuitBreaker(breakerFilePath(root), { now: () => FIXED_NOW, sleep: async () => undefined });
  taint = new TaintStore(taintFilePath(root), { now: () => FIXED_NOW, sleep: async () => undefined });
  await Promise.all([breaker.load(), taint.load()]);
  guard = new ErrorGuard({ breaker, taint, onTaint: (event) => driver.forgetProject(event.projectKey ?? "") });
}

function makeRunner(overrides: Partial<JobRunnerOptions> = {}): JobRunner {
  const claims = new ClaimRegistry();
  let collectorTime = 0;
  const download = async (): Promise<DownloadedImage> => ({ bytes: png(1024, 1024), contentType: "image/png" });
  return new JobRunner({
    dataRoot: root,
    fileExists: (path) => !path.includes("missing"),
    driver,
    observer,
    createCollector: (spec: CollectorSpec) => {
      log.push(`collector:create:${spec.shotId}`);
      collectorSpecs.push(spec);
      const collector = new ImageCollector({
        ...spec,
        claims,
        isSubmitted: () => driver.generationSubmitted,
        exclusions: () => observer.exclusions(),
        download,
        timeoutMs: collectorTimeoutMs,
        clock: {
          now: () => collectorTime,
          sleep: async (ms) => {
            collectorTime += ms;
            await new Promise((resolve) => setTimeout(resolve, 2));
          },
          random: () => RANDOM_MID,
        },
      });
      return {
        accept: (records) => collector.accept(records),
        wait: (options) => {
          log.push(`collector:wait:${spec.shotId}`);
          return collector.wait(options);
        },
      };
    },
    createAgentCollector: () => {
      throw new Error("test setup: a Direct Canvas job must not create an Agent collector");
    },
    guard,
    breaker,
    taint,
    pageUrl: async () => driver.pageUrl,
    store: jobStore(),
    projects: new ProjectMap(projectsFilePath(root), { now: () => FIXED_NOW }),
    clock: {
      now: () => runnerNow,
      sleep: async (ms) => {
        intervalSleeps.push(ms);
        runnerNow += ms;
      },
      random: () => RANDOM_MID,
    },
    onListenerError: (_event, error) => listenerErrors.push(error),
    ...overrides,
  });
}

function recordEvents(runner: JobRunner): Array<{ name: keyof RunnerEventMap; payload: unknown }> {
  const events: Array<{ name: keyof RunnerEventMap; payload: unknown }> = [];
  const names: Array<keyof RunnerEventMap> = ["shot_started", "shot_completed", "shot_failed", "job_paused", "job_completed"];
  for (const name of names) {
    runner.on(name, (payload: unknown) => {
      events.push({ name, payload });
      log.push(`event:${name}:${(payload as { shotId?: string }).shotId ?? ""}`);
    });
  }
  return events;
}

function readManifest(jobId = JOB_ID): Manifest {
  return JSON.parse(readFileSync(jobStore().manifestPath(jobId), "utf8")) as Manifest;
}

function shotOf(manifest: Manifest, shotId: string) {
  const shot = manifest.shots.find((entry) => entry.shotId === shotId);
  if (!shot) throw new Error(`test setup: no shot ${shotId}`);
  return shot;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "camflow-runner-"));
  log = [];
  driver = new FakeDriver(log);
  observer = new FakeObserver(driver, log);
  driver.observer = observer;
  runnerNow = 1_000_000;
  intervalSleeps = [];
  collectorTimeoutMs = undefined;
  listenerErrors = [];
  uuidCounter = 0;
  await newGuardState();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/* ---------- tests ---------- */

describe("JobRunner happy path", () => {
  it("runs 3 shots in order: beginScene → submit (Send inside) → wait, completed manifest and events", async () => {
    const statuses: string[] = [];
    const realUpdate = ManifestStore.prototype.updateShot;
    vi.spyOn(ManifestStore.prototype, "updateShot").mockImplementation(async function (this: ManifestStore, shotId, patch) {
      const entry = await realUpdate.call(this, shotId, patch);
      statuses.push(`${shotId}:${entry.status}`);
      return entry;
    });
    const runner = makeRunner();
    const events = recordEvents(runner);

    const outcome = await runner.run(job());

    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(outcome.stats).toMatchObject({ completed: 3, failed: 0, pending: 0, skipped: 0, interrupted: 0 });
    expect(statuses).toEqual(["S1:running", "S1:completed", "S2:running", "S2:completed", "S3:running", "S3:completed"]);

    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) {
      const shot = shotOf(manifest, shotId);
      expect(shot.status).toBe(ShotStatus.COMPLETED);
      expect(shot.attempts).toBe(1);
      expect(shot.files).toEqual([`02_images/round_1/image_${shotId}.png`]);
      expect(shot.flowMediaIds).toHaveLength(1);
      expect(shot.seeds).toHaveLength(1);
      expect(typeof shot.durationMs).toBe("number");
      expect(existsSync(join(outputDir(), `image_${shotId}.png`))).toBe(true);
    }

    expect(events.map((event) => `${event.name}:${(event.payload as { shotId?: string }).shotId ?? ""}`)).toEqual([
      "shot_started:S1",
      "shot_completed:S1",
      "shot_started:S2",
      "shot_completed:S2",
      "shot_started:S3",
      "shot_completed:S3",
      "job_completed:",
    ]);
    const completed = events.at(-1)?.payload as RunnerEventMap["job_completed"];
    expect(completed.stats).toMatchObject({ completed: 3, failed: 0, pending: 0 });
    expect(completed.cancelled).toBe(false);
    expect(typeof completed.stats.durationMs).toBe("number");
  });

  it("starts the scene before the UI phase, sets the Send flag before the click and waits outside the driver call", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"]));
    const s1 = log.filter((line) => !line.startsWith("event:"));
    expect(s1).toEqual([
      "observer:beginScene",
      "collector:create:S1",
      "driver:submit:S1:new",
      "driver:new-project:https://flow.google.com/project/aaa-111",
      "driver:send:S1:submitted=true",
      "driver:submit-end:S1",
      "collector:wait:S1",
    ]);
    expect(observer.listenerCount()).toBe(0);
  });

  it("waits the send interval with jitter between Sends only, never before the first", async () => {
    const runner = makeRunner();
    await runner.run(job());
    expect(intervalSleeps).toEqual([DEFAULT_SEND_INTERVAL_MS, DEFAULT_SEND_INTERVAL_MS]);
  });

  it("keeps the jitter inside [0.75, 1.25] × sendIntervalMs from the job", async () => {
    const low = makeRunner({ clock: { now: () => runnerNow, sleep: async (ms) => void intervalSleeps.push(ms), random: () => 0 } });
    await low.run(job(["S1", "S2"], { defaults: { aspectRatio: "1:1", imagesPerShot: 1, sendIntervalMs: 2000 } }));
    expect(intervalSleeps).toEqual([1500]);

    intervalSleeps = [];
    rmSync(jobStore().jobDir(JOB_ID), { recursive: true, force: true });
    const high = makeRunner({ clock: { now: () => runnerNow, sleep: async (ms) => void intervalSleeps.push(ms), random: () => 0.999 } });
    await high.run(job(["S1", "S2"], { defaults: { aspectRatio: "1:1", imagesPerShot: 1, sendIntervalMs: 2000 } }));
    expect(intervalSleeps).toHaveLength(1);
    expect(intervalSleeps[0]).toBeGreaterThanOrEqual(1500);
    expect(intervalSleeps[0]).toBeLessThanOrEqual(2500);
  });

  it("rests DEFAULT_PROJECT_SWITCH_REST_MS (1 min, amend 2026-11-19) when the previous Send used another Project key", async () => {
    expect(DEFAULT_PROJECT_SWITCH_REST_MS).toBe(60_000);
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-key-1" }));
    expect(intervalSleeps).toEqual([]);

    await runner.run(job(["S1", "S2"], { jobId: "job-key-2", projectKey: "B0456" }));

    // Before S1 of the other key: the rest (jittered, mid = base), in slices; before S2 (same key): only the interval.
    const restSleeps = intervalSleeps.slice(0, -1);
    expect(restSleeps.reduce((sum, ms) => sum + ms, 0)).toBe(DEFAULT_PROJECT_SWITCH_REST_MS);
    expect(intervalSleeps.at(-1)).toBe(DEFAULT_SEND_INTERVAL_MS);
    expect(driver.submittedShotIds()).toEqual(["S1", "S1", "S2"]);
  });

  it("same Project key across jobs: only the send interval, no rest", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-same-1" }));
    await runner.run(job(["S1"], { jobId: "job-same-2" }));
    expect(intervalSleeps).toEqual([DEFAULT_SEND_INTERVAL_MS]);
  });

  it("the first Send of the process never rests, whatever the key", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-first", projectKey: "B0456" }));
    expect(intervalSleeps).toEqual([]);
  });

  it("counts time already spent since the previous Send: rest already elapsed means no extra wait", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-elapsed-1" }));
    runnerNow += DEFAULT_PROJECT_SWITCH_REST_MS + 1;
    await runner.run(job(["S1"], { jobId: "job-elapsed-2", projectKey: "B0456" }));
    expect(intervalSleeps).toEqual([]);
  });

  it("waits only what is left of the rest when part of it has passed", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-partial-1" }));
    runnerNow += 20_000;
    await runner.run(job(["S1"], { jobId: "job-partial-2", projectKey: "B0456" }));
    expect(intervalSleeps.reduce((sum, ms) => sum + ms, 0)).toBe(DEFAULT_PROJECT_SWITCH_REST_MS - 20_000);
  });

  it("uses defaults.projectSwitchRestMs from the job, jittered ±25%", async () => {
    const low = makeRunner({ clock: { now: () => runnerNow, sleep: async (ms) => void intervalSleeps.push(ms), random: () => 0 } });
    await low.run(job(["S1"], { jobId: "job-jit-1" }));
    await low.run(
      job(["S1"], { jobId: "job-jit-2", projectKey: "B0456", defaults: { aspectRatio: "1:1", imagesPerShot: 1, projectSwitchRestMs: 40_000 } }),
    );
    expect(intervalSleeps.reduce((sum, ms) => sum + ms, 0)).toBe(30_000);
  });

  it("projectSwitchRestMs 0 disables the rest: only the send interval", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-zero-1" }));
    await runner.run(
      job(["S1"], { jobId: "job-zero-2", projectKey: "B0456", defaults: { aspectRatio: "1:1", imagesPerShot: 1, projectSwitchRestMs: 0 } }),
    );
    expect(intervalSleeps).toEqual([DEFAULT_SEND_INTERVAL_MS]);
  });

  it("a rest shorter than the send interval never shortens the interval", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { jobId: "job-short-1" }));
    await runner.run(
      job(["S1"], { jobId: "job-short-2", projectKey: "B0456", defaults: { aspectRatio: "1:1", imagesPerShot: 1, projectSwitchRestMs: 1_000 } }),
    );
    expect(intervalSleeps).toEqual([DEFAULT_SEND_INTERVAL_MS]);
  });

  it("a cancel during the rest stops waiting at the next slice and sends nothing", async () => {
    let runner: JobRunner | null = null;
    runner = makeRunner({
      clock: {
        now: () => runnerNow,
        sleep: async (ms) => {
          intervalSleeps.push(ms);
          runnerNow += ms;
          await runner?.cancel("job-cancel-2");
        },
        random: () => RANDOM_MID,
      },
    });
    await runner.run(job(["S1"], { jobId: "job-cancel-1" }));

    const outcome = await runner.run(job(["S1"], { jobId: "job-cancel-2", projectKey: "B0456" }));

    expect(outcome.status).toBe(JobStatus.CANCELLED);
    expect(intervalSleeps).toHaveLength(1);
    expect(intervalSleeps[0]).toBeLessThan(DEFAULT_PROJECT_SWITCH_REST_MS);
    expect(driver.submittedShotIds()).toEqual(["S1"]);
  });

  it("reuses the Project created for the key and persists the mapping beside the guard state", async () => {
    const runner = makeRunner();
    await runner.run(job());
    expect(driver.submissions.map((submission) => submission.projectUrl)).toEqual([null, PROJECT_A, PROJECT_A]);
    const onDisk = JSON.parse(readFileSync(projectsFilePath(root), "utf8")) as { projects: Record<string, string> };
    expect(onDisk.projects[PROJECT_KEY]).toBe(PROJECT_A);
  });

  it("passes the frame settings and validated absolute reference paths to the driver", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"]));
    const submission = driver.submissions[0];
    expect(submission?.settings).toEqual({ aspectRatio: "1:1", imagesPerShot: 1, model: "model-x" });
    expect(submission?.projectKey).toBe(PROJECT_KEY);
    expect(submission?.referencePaths).toEqual([join(root, "sku", SKU, "01_analysis", "reference", "ref_1.png")]);
  });
});

describe("JobRunner browser restart on Project switch", () => {
  const OTHER_KEY = "B0456";
  let restarts: number;

  function restartingRunner(overrides: Partial<JobRunnerOptions> = {}): JobRunner {
    restarts = 0;
    return makeRunner({
      restartBrowser: async () => {
        restarts += 1;
        log.push("browser:restart");
      },
      clock: {
        now: () => runnerNow,
        sleep: async (ms) => {
          intervalSleeps.push(ms);
          log.push(`clock:sleep:${ms}`);
          runnerNow += ms;
        },
        random: () => RANDOM_MID,
      },
      ...overrides,
    });
  }

  it("restarts once when the Project key changes, before the rest and before the new key's Project is opened", async () => {
    const runner = restartingRunner();
    await runner.run(job(["S1"], { jobId: "job-rs-1" }));
    expect(restarts).toBe(0);
    log.length = 0;

    await runner.run(job(["S1", "S2"], { jobId: "job-rs-2", projectKey: OTHER_KEY }));

    expect(restarts).toBe(1);
    const restartAt = log.indexOf("browser:restart");
    const firstSleep = log.findIndex((line) => line.startsWith("clock:sleep:"));
    const submitAt = log.findIndex((line) => line.startsWith("driver:submit:S1"));
    expect(restartAt).toBeGreaterThanOrEqual(0);
    expect(restartAt).toBeLessThan(firstSleep);
    expect(restartAt).toBeLessThan(submitAt);
    // The rest itself is unchanged: still the full jittered rest before the first Send on the new key.
    expect(intervalSleeps.slice(0, -1).reduce((sum, ms) => sum + ms, 0)).toBe(DEFAULT_PROJECT_SWITCH_REST_MS);
  });

  it("never restarts before the first Send of the process", async () => {
    const runner = restartingRunner();
    await runner.run(job(["S1", "S2"], { jobId: "job-rs-first", projectKey: OTHER_KEY }));
    expect(restarts).toBe(0);
  });

  it("never restarts while the Project key stays the same, within or across jobs", async () => {
    const runner = restartingRunner();
    await runner.run(job(["S1", "S2"], { jobId: "job-rs-same-1" }));
    await runner.run(job(["S1", "S2"], { jobId: "job-rs-same-2" }));
    expect(restarts).toBe(0);
  });

  it("restarts on every switch back and forth", async () => {
    const runner = restartingRunner();
    await runner.run(job(["S1"], { jobId: "job-rs-ab-1" }));
    await runner.run(job(["S1"], { jobId: "job-rs-ab-2", projectKey: OTHER_KEY }));
    await runner.run(job(["S1"], { jobId: "job-rs-ab-3" }));
    await runner.run(job(["S1"], { jobId: "job-rs-ab-4", projectKey: OTHER_KEY }));
    expect(restarts).toBe(3);
  });

  it("does not restart when the job sets defaults.restartBrowserOnProjectSwitch false", async () => {
    const runner = restartingRunner();
    await runner.run(job(["S1"], { jobId: "job-rs-off-1" }));
    await runner.run(
      job(["S1"], {
        jobId: "job-rs-off-2",
        projectKey: OTHER_KEY,
        defaults: { aspectRatio: "1:1", imagesPerShot: 1, restartBrowserOnProjectSwitch: false },
      }),
    );
    expect(restarts).toBe(0);
    expect(driver.submittedShotIds()).toEqual(["S1", "S1"]);
  });

  it("restarts once only when the first shot on the new key fails before Send", async () => {
    const runner = restartingRunner();
    await runner.run(job(["S1"], { jobId: "job-rs-pre-1" }));
    driver.behaviours.set("S1", { failBeforeSend: driverErrors.chipsMissingBeforeSend(1, 0) });

    await runner.run(job(["S1", "S2"], { jobId: "job-rs-pre-2", projectKey: OTHER_KEY }));

    expect(restarts).toBe(1);
    expect(shotOf(readManifest("job-rs-pre-2"), "S1").status).toBe(ShotStatus.ERROR);
    expect(shotOf(readManifest("job-rs-pre-2"), "S2").status).toBe(ShotStatus.COMPLETED);
  });

  it("a failed restart pauses the job with the session's guided error and sends nothing on the new key", async () => {
    const runner = restartingRunner({
      restartBrowser: async () => {
        throw Object.assign(new Error("CHROME_CLOSE_TIMEOUT"), {
          code: "CHROME_CLOSE_TIMEOUT",
          message_vi: "Chrome không tắt kịp.",
          action_vi: "Đóng Chrome của module rồi chạy tiếp.",
        });
      },
    });
    await runner.run(job(["S1"], { jobId: "job-rs-fail-1" }));

    const outcome = await runner.run(job(["S1"], { jobId: "job-rs-fail-2", projectKey: OTHER_KEY }));

    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(outcome.pauseReason?.code).toBe("CHROME_CLOSE_TIMEOUT");
    expect(driver.submittedShotIds()).toEqual(["S1"]);
    expect(shotOf(readManifest("job-rs-fail-2"), "S1").status).toBe(ShotStatus.PENDING);
  });

  it.each([1, "true", null])("rejects defaults.restartBrowserOnProjectSwitch %j that is not a boolean", async (value) => {
    const error = await restartingRunner()
      .run(job(["S1"], { defaults: { aspectRatio: "1:1", imagesPerShot: 1, restartBrowserOnProjectSwitch: value as unknown as boolean } }))
      .catch((caught: unknown) => caught);
    expect((error as FlowRunnerError).issues.map((issue) => issue.code)).toContain("RESTART_BROWSER_FLAG_INVALID");
  });
});

describe("JobRunner shot failures (fail_shot)", () => {
  it("a safety error fails only that shot; the others complete", async () => {
    driver.behaviours.set("S2", { afterSend: (obs) => obs.emitError(rpcError(RpcErrorKind.SAFETY, 3, ["SAFETY_FILTER"])) });
    const runner = makeRunner();
    const events = recordEvents(runner);

    const outcome = await runner.run(job());

    const manifest = readManifest();
    expect(shotOf(manifest, "S1").status).toBe(ShotStatus.COMPLETED);
    expect(shotOf(manifest, "S3").status).toBe(ShotStatus.COMPLETED);
    const s2 = shotOf(manifest, "S2");
    expect(s2.status).toBe(ShotStatus.ERROR);
    expect(s2.error?.code).toBe(GuardErrorCode.SAFETY);
    expect(s2.error?.message_vi).not.toBe("");
    expect(s2.error?.action_vi).not.toBe("");
    expect(events.filter((event) => event.name === "shot_failed")).toHaveLength(1);
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(outcome.stats).toMatchObject({ completed: 2, failed: 1, pending: 0 });
    expect(breaker.isOpen()).toBe(false);
  });

  it("a driver error fails the shot with the driver's Vietnamese guidance and the job goes on", async () => {
    driver.behaviours.set("S1", { failBeforeSend: driverErrors.chipsMissingBeforeSend(1, 0) });
    const runner = makeRunner();
    await runner.run(job(["S1", "S2"]));
    const manifest = readManifest();
    expect(shotOf(manifest, "S1").status).toBe(ShotStatus.ERROR);
    expect(shotOf(manifest, "S1").error?.code).toBe("CHIPS_MISSING_BEFORE_SEND");
    expect(shotOf(manifest, "S2").status).toBe(ShotStatus.COMPLETED);
  });

  it("collector timeout with no image ⇒ shot error with a Vietnamese cause and next step, never a bare Timeout", async () => {
    collectorTimeoutMs = 4000;
    driver.behaviours.set("S1", { afterSend: () => undefined });
    const runner = makeRunner();
    await runner.run(job(["S1", "S2"]));
    const s1 = shotOf(readManifest(), "S1");
    expect(s1.status).toBe(ShotStatus.ERROR);
    expect(s1.error?.code).toBe("FLOW_IMAGES_TIMEOUT");
    expect(s1.error?.message_vi).toContain("giây");
    expect(s1.error?.message_vi).not.toMatch(/^timeout$/i);
    expect(s1.error?.action_vi.length).toBeGreaterThan(0);
    expect(shotOf(readManifest(), "S2").status).toBe(ShotStatus.COMPLETED);
  });

  it("partial result keeps the saved image in the manifest and marks the shot error", async () => {
    collectorTimeoutMs = 4000;
    driver.behaviours.set("S1", { afterSend: (obs) => obs.emitRecords([record()]) });
    const runner = makeRunner();
    await runner.run(job(["S1"], { defaults: { aspectRatio: "1:1", imagesPerShot: 2 } }));
    const s1 = shotOf(readManifest(), "S1");
    expect(s1.status).toBe(ShotStatus.ERROR);
    expect(s1.error?.code).toBe("FLOW_IMAGES_INCOMPLETE");
    expect(s1.files).toEqual(["02_images/round_1/image_S1_1of2.png"]);
    expect(s1.flowMediaIds).toHaveLength(1);
  });

  it("collector timeout while Flow shows the unusual-activity banner ⇒ trip, not a shot error", async () => {
    collectorTimeoutMs = 4000;
    driver.behaviours.set("S1", { afterSend: () => undefined, banner: true });
    const runner = makeRunner();
    const outcome = await runner.run(job(["S1", "S2"]));
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(shotOf(readManifest(), "S1").status).toBe(ShotStatus.PENDING);
    expect(taint.isTainted(PROJECT_A)).toBe(true);
    expect(driver.submittedShotIds()).toEqual(["S1"]);
  });
});

describe("JobRunner circuit breaker trips", () => {
  async function runWithTripOnS2(kindError: RpcErrorResult) {
    driver.behaviours.set("S2", { afterSend: (obs) => obs.emitError(kindError) });
    const runner = makeRunner();
    const events = recordEvents(runner);
    const outcome = await runner.run(job());
    return { runner, events, outcome };
  }

  it("unusual activity mid-job: current shot back to pending, rest pending, completed untouched, paused once, no more Flow calls", async () => {
    const { events, outcome } = await runWithTripOnS2(rpcError(RpcErrorKind.UNUSUAL_ACTIVITY, 3, ["UNUSUAL_ACTIVITY"]));

    const manifest = readManifest();
    const s1 = shotOf(manifest, "S1");
    expect(s1.status).toBe(ShotStatus.COMPLETED);
    expect(s1.files).toEqual(["02_images/round_1/image_S1.png"]);
    const s2 = shotOf(manifest, "S2");
    expect(s2.status).toBe(ShotStatus.PENDING);
    expect(s2.attempts).toBe(1);
    expect(s2.error).toBeUndefined();
    expect(shotOf(manifest, "S3")).toMatchObject({ status: ShotStatus.PENDING, attempts: 0 });

    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.UNUSUAL_ACTIVITY);
    const paused = events.filter((event) => event.name === "job_paused");
    expect(paused).toHaveLength(1);
    const reason = (paused[0]?.payload as RunnerEventMap["job_paused"] | undefined)?.reason;
    expect(reason?.code).toBe(GuardErrorCode.UNUSUAL_ACTIVITY);
    expect(reason?.message_vi).not.toBe("");
    expect(reason?.action_vi).not.toBe("");
    expect(events.some((event) => event.name === "job_completed")).toBe(false);
    expect(events.some((event) => event.name === "shot_failed")).toBe(false);

    expect(driver.submittedShotIds()).toEqual(["S1", "S2"]);
    expect(breaker.isOpen()).toBe(true);
    expect(taint.isTainted(PROJECT_A)).toBe(true);
    expect(driver.forgotten).toContain(PROJECT_KEY);
    const stored = await jobStore().loadJob(JOB_ID);
    expect(stored?.status).toBe(JobStatus.PAUSED);
    expect(stored?.pauseReason?.code).toBe(GuardErrorCode.UNUSUAL_ACTIVITY);
  });

  it("quota error trips the same way and taints nothing", async () => {
    const { outcome } = await runWithTripOnS2(rpcError(RpcErrorKind.QUOTA, 8, ["RESOURCE_EXHAUSTED"]));
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.QUOTA);
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.QUOTA);
    expect(shotOf(readManifest(), "S2").status).toBe(ShotStatus.PENDING);
    expect(driver.submittedShotIds()).toEqual(["S1", "S2"]);
    expect(taint.list()).toEqual([]);
  });

  it("authentication RPC error (status 16) trips", async () => {
    const { outcome } = await runWithTripOnS2(rpcError(RpcErrorKind.GENERIC, 16, []));
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.AUTHENTICATION);
    expect(shotOf(readManifest(), "S2").status).toBe(ShotStatus.PENDING);
  });

  it("a driver failure that landed on the Google login page trips as authentication, not a shot error", async () => {
    driver.behaviours.set("S2", { failBeforeSend: driverErrors.editorNotFound(30_000), pageUrlAfter: LOGIN_URL });
    const runner = makeRunner();
    const outcome = await runner.run(job());
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.AUTHENTICATION);
    expect(shotOf(readManifest(), "S2").status).toBe(ShotStatus.PENDING);
    expect(shotOf(readManifest(), "S3").status).toBe(ShotStatus.PENDING);
    expect(driver.submittedShotIds()).toEqual(["S1", "S2"]);
  });

  it("refuses with FLOW_PAUSED when the breaker is already open: zero driver calls, nothing written", async () => {
    await breaker.trip({ kind: BreakerTripKind.QUOTA, reason: "FLOW_QUOTA", message_vi: "Hết hạn mức.", action_vi: "Chờ." });
    const runner = makeRunner();
    const error = await runner.run(job()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FlowRunnerError);
    expect((error as FlowRunnerError).code).toBe(FlowRunnerErrorCode.PAUSED);
    expect((error as FlowRunnerError).message_vi).not.toBe("");
    expect(driver.submissions).toHaveLength(0);
    expect(log).toEqual([]);
    expect(existsSync(jobStore().jobDir(JOB_ID))).toBe(false);
  });

  it("stops before the next Send when the breaker opened from elsewhere between shots", async () => {
    let tripping: Promise<unknown> | undefined;
    driver.onSubmit.push((submission) => {
      if (shotIdOfPrompt(submission.promptText) === "S1") {
        tripping = breaker.trip({ kind: BreakerTripKind.QUOTA, reason: "FLOW_QUOTA", message_vi: "Hết hạn mức.", action_vi: "Chờ." });
      }
    });
    const runner = makeRunner();
    const events = recordEvents(runner);
    const outcome = await runner.run(job());
    await tripping;
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(driver.submittedShotIds()).toEqual(["S1"]);
    expect(shotOf(readManifest(), "S1").status).toBe(ShotStatus.COMPLETED);
    expect(shotOf(readManifest(), "S2")).toMatchObject({ status: ShotStatus.PENDING, attempts: 0 });
    expect(events.filter((event) => event.name === "job_paused")).toHaveLength(1);
  });
});

describe("JobRunner validation before Flow", () => {
  it("a shot with a missing reference errors before any Flow call while the others run", async () => {
    const input = job();
    input.shots[1] = { shotId: "S2", promptText: promptOf("S2"), referenceImages: [REF_MISSING] };
    const runner = makeRunner();
    recordEvents(runner);
    const outcome = await runner.run(input);

    const s2 = shotOf(readManifest(), "S2");
    expect(s2.status).toBe(ShotStatus.ERROR);
    expect(s2.error?.code).toBe("REFERENCE_MISSING");
    expect(s2.attempts).toBe(0);
    expect(driver.submittedShotIds()).toEqual(["S1", "S3"]);
    expect(log.indexOf("event:shot_failed:S2")).toBeLessThan(log.indexOf("driver:submit:S1:new"));
    expect(outcome.stats).toMatchObject({ completed: 2, failed: 1 });
  });

  it("rejects the whole job on a job-level issue: nothing written, no Flow call", async () => {
    const input = job(["S1", "S1"]);
    const runner = makeRunner();
    const error = await runner.run(input).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(FlowRunnerError);
    expect((error as FlowRunnerError).code).toBe(FlowRunnerErrorCode.JOB_INVALID);
    expect((error as FlowRunnerError).issues.map((issue) => issue.code)).toContain("SHOT_ID_DUPLICATE");
    expect(driver.submissions).toHaveLength(0);
    expect(existsSync(join(root, "flow", "jobs"))).toBe(false);
  });

  it("rejects an unsafe jobId before it reaches any path", async () => {
    const runner = makeRunner();
    for (const jobId of ["../escape", "CON", "", "a/b"]) {
      const error = await runner.run(job(["S1"], { jobId })).catch((caught: unknown) => caught);
      expect((error as FlowRunnerError).code).toBe(FlowRunnerErrorCode.JOB_INVALID);
      expect((error as FlowRunnerError).issues.map((issue) => issue.code)).toContain("JOB_ID_INVALID");
    }
    expect(existsSync(join(root, "flow", "jobs"))).toBe(false);
  });

  it("rejects shot ids whose file names would collide with another shot's numbered images", async () => {
    const error = await makeRunner()
      .run(job(["S1", "S1_1of2"]))
      .catch((caught: unknown) => caught);
    expect((error as FlowRunnerError).issues.map((issue) => issue.code)).toContain("SHOT_ID_AMBIGUOUS");
  });

  it("rejects a negative or non-numeric send interval", async () => {
    const error = await makeRunner()
      .run(job(["S1"], { defaults: { aspectRatio: "1:1", imagesPerShot: 1, sendIntervalMs: -1 } }))
      .catch((caught: unknown) => caught);
    expect((error as FlowRunnerError).issues.map((issue) => issue.code)).toContain("SEND_INTERVAL_INVALID");
  });

  it.each([-1, 3_600_001, Number.NaN, "600000"])("rejects projectSwitchRestMs %j outside 0…3 600 000", async (value) => {
    const error = await makeRunner()
      .run(job(["S1"], { defaults: { aspectRatio: "1:1", imagesPerShot: 1, projectSwitchRestMs: value as number } }))
      .catch((caught: unknown) => caught);
    expect((error as FlowRunnerError).issues.map((issue) => issue.code)).toContain("PROJECT_SWITCH_REST_INVALID");
  });

  it.each([0, 3_600_000])("accepts projectSwitchRestMs %j at the bounds", async (value) => {
    const outcome = await makeRunner().run(job(["S1"], { defaults: { aspectRatio: "1:1", imagesPerShot: 1, projectSwitchRestMs: value } }));
    expect(outcome.status).toBe(JobStatus.COMPLETED);
  });

  it("a shot without any aspect ratio errors before Flow", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1", "S2"], { defaults: { imagesPerShot: 1 } }));
    expect(shotOf(readManifest(), "S1").error?.code).toBe("ASPECT_RATIO_MISSING");
    expect(driver.submissions).toHaveLength(0);
  });

  it("a shot whose aspect ratio is not W:H errors before Flow (FLW-9)", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"], { defaults: { aspectRatio: "square", imagesPerShot: 1 } }));
    expect(shotOf(readManifest(), "S1").error).toMatchObject({ code: "ASPECT_RATIO_INVALID", message_vi: expect.stringContaining("square") });
    expect(driver.submissions).toHaveLength(0);
  });

  it("hands the shot's aspect ratio to the image collector (FLW-9)", async () => {
    const runner = makeRunner();
    await runner.run(job(["S1"]));
    expect(collectorSpecs.at(-1)).toMatchObject({ shotId: "S1", aspectRatio: "1:1" });
  });
});

describe("JobRunner resume and restart", () => {
  it("resume continues only pending shots after breaker.resume(); refuses while still open", async () => {
    driver.behaviours.set("S2", { afterSend: (obs) => obs.emitError(rpcError(RpcErrorKind.QUOTA, 8, [])) });
    const runner = makeRunner();
    await runner.run(job());
    driver.behaviours.clear();

    const refused = await runner.resume(JOB_ID).catch((caught: unknown) => caught);
    expect((refused as FlowRunnerError).code).toBe(FlowRunnerErrorCode.PAUSED);
    expect(driver.submittedShotIds()).toEqual(["S1", "S2"]);

    await breaker.resume();
    const events = recordEvents(runner);
    const outcome = await runner.resume(JOB_ID);

    expect(driver.submittedShotIds()).toEqual(["S1", "S2", "S2", "S3"]);
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    const manifest = readManifest();
    expect(shotOf(manifest, "S2")).toMatchObject({ status: ShotStatus.COMPLETED, attempts: 2 });
    expect(shotOf(manifest, "S1").attempts).toBe(1);
    expect(events.filter((event) => event.name === "job_completed")).toHaveLength(1);
    expect((await jobStore().loadJob(JOB_ID))?.status).toBe(JobStatus.COMPLETED);
  });

  it("after a restart a shot left running becomes interrupted and is never re-run; pending ones run", async () => {
    const store = jobStore();
    const input = job();
    const fresh = newManifest(JOB_ID, ["S1", "S2", "S3"], FIXED_NOW);
    const manifest: Manifest = {
      ...fresh,
      shots: fresh.shots.map((shot) => {
        if (shot.shotId === "S1") return { ...shot, status: ShotStatus.COMPLETED, files: ["02_images/round_1/image_S1.png"], attempts: 1 };
        if (shot.shotId === "S2") return { ...shot, status: ShotStatus.RUNNING, attempts: 1 };
        return shot;
      }),
    };
    await store.manifest(JOB_ID).save(manifest);
    await store.saveJob({ job: input, status: JobStatus.RUNNING, pauseReason: null });

    const runner = makeRunner();
    const outcome = await runner.resume(JOB_ID);

    expect(driver.submittedShotIds()).toEqual(["S3"]);
    const after = readManifest();
    expect(shotOf(after, "S1")).toEqual(manifest.shots[0]);
    const s2 = shotOf(after, "S2");
    expect(s2.status).toBe(ShotStatus.INTERRUPTED);
    expect(s2.error?.code).toBe("FLOW_SHOT_INTERRUPTED");
    expect(s2.error?.message_vi).not.toBe("");
    expect(shotOf(after, "S3").status).toBe(ShotStatus.COMPLETED);
    expect(outcome.stats).toMatchObject({ completed: 2, interrupted: 1, pending: 0 });
  });

  it("recover() at startup marks running shots interrupted and pauses the job without sending anything", async () => {
    const store = jobStore();
    const fresh = newManifest(JOB_ID, ["S1", "S2"], FIXED_NOW);
    await store.manifest(JOB_ID).save({ ...fresh, shots: fresh.shots.map((shot) => (shot.shotId === "S1" ? { ...shot, status: ShotStatus.RUNNING, attempts: 1 } : shot)) });
    await store.saveJob({ job: job(["S1", "S2"]), status: JobStatus.RUNNING, pauseReason: null });

    const runner = makeRunner();
    expect(await runner.recover(JOB_ID)).toBe(true);

    expect(driver.submissions).toHaveLength(0);
    expect(shotOf(readManifest(), "S1").status).toBe(ShotStatus.INTERRUPTED);
    expect(shotOf(readManifest(), "S2").status).toBe(ShotStatus.PENDING);
    const stored = await store.loadJob(JOB_ID);
    expect(stored?.status).toBe(JobStatus.PAUSED);
    expect(stored?.pauseReason?.code).toBe("FLOW_HOST_RESTARTED");
    expect(await runner.recover(JOB_ID)).toBe(false);
    expect(await runner.recover("unknown-job")).toBe(false);
  });

  it("resume of an unknown job ⇒ FLOW_JOB_NOT_FOUND", async () => {
    const error = await makeRunner()
      .resume("nope-1")
      .catch((caught: unknown) => caught);
    expect((error as FlowRunnerError).code).toBe(FlowRunnerErrorCode.JOB_NOT_FOUND);
  });

  it("refuses a second job while one is running (one tab, one thread)", async () => {
    const runner = makeRunner();
    let second: unknown;
    driver.onSubmit.push(() => {
      if (second === undefined) {
        second = runner.run(job(["S9"], { jobId: "other-job-1" })).catch((caught: unknown) => caught);
      }
    });
    await runner.run(job(["S1"]));
    expect(((await second) as FlowRunnerError).code).toBe(FlowRunnerErrorCode.BUSY);
  });
});

describe("JobRunner tainted Project (FR-10)", () => {
  it("after an unusual-activity trip the next shot on resume opens a new Project; the tainted URL is never passed again", async () => {
    driver.behaviours.set("S2", { afterSend: (obs) => obs.emitError(rpcError(RpcErrorKind.UNUSUAL_ACTIVITY, 3, ["UNUSUAL_ACTIVITY"])) });
    const runner = makeRunner();
    await runner.run(job());
    driver.behaviours.clear();
    await breaker.resume();

    await runner.resume(JOB_ID);

    expect(driver.submissions.map((submission) => submission.projectUrl)).toEqual([null, PROJECT_A, null, PROJECT_B]);
    const afterTaint = driver.submissions.slice(2).map((submission) => submission.projectUrl);
    expect(afterTaint).not.toContain(PROJECT_A);
    const onDisk = JSON.parse(readFileSync(projectsFilePath(root), "utf8")) as { projects: Record<string, string> };
    expect(onDisk.projects[PROJECT_KEY]).toBe(PROJECT_B);
  });

  it("a stored mapping that still points at a tainted Project is ignored (new runner after restart)", async () => {
    await taint.add(PROJECT_A, "unusual_activity");
    const projects = new ProjectMap(projectsFilePath(root), { now: () => FIXED_NOW });
    await projects.load();
    await projects.set(PROJECT_KEY, PROJECT_A);

    await makeRunner().run(job(["S1"]));

    expect(driver.submissions[0]?.projectUrl).toBeNull();
  });
});

describe("JobRunner Project recorded before Send (B1 Project leak)", () => {
  const RETRY_JOB_ID = "retry-job-1";

  it("a shot that fails at the chip step on a new Project still records its URL; the next job reuses it", async () => {
    driver.behaviours.set("S1", { failBeforeSend: driverErrors.chipNotAdded("ref_ok.jpg", 1, 0) });
    await makeRunner().run(job(["S1"]));
    expect(shotOf(readManifest(), "S1").error?.code).toBe("CHIP_NOT_ADDED");
    const onDisk = JSON.parse(readFileSync(projectsFilePath(root), "utf8")) as { projects: Record<string, string> };
    expect(onDisk.projects[PROJECT_KEY]).toBe(PROJECT_A);
    driver.behaviours.clear();

    // A fresh runner (as after a restart) reads projects.json from disk.
    await makeRunner().run(job(["S1"], { jobId: RETRY_JOB_ID }));

    expect(driver.submissions.map((submission) => submission.projectUrl)).toEqual([null, PROJECT_A]);
    expect(log.filter((line) => line.startsWith("driver:new-project:"))).toEqual([`driver:new-project:${PROJECT_A}`]);
  });

  it("a Project tainted by a pre-Send trip is recorded then dropped, never reused", async () => {
    driver.behaviours.set("S1", { failBeforeSend: driverErrors.chipNotAdded("ref_ok.jpg", 1, 0), banner: true });
    const runner = makeRunner();
    const outcome = await runner.run(job(["S1"]));
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(taint.isTainted(PROJECT_A)).toBe(true);
    const onDisk = JSON.parse(readFileSync(projectsFilePath(root), "utf8")) as { projects: Record<string, string> };
    expect(onDisk.projects[PROJECT_KEY]).toBeUndefined();
    driver.behaviours.clear();
    await breaker.resume();

    await runner.resume(JOB_ID);

    expect(driver.submissions.map((submission) => submission.projectUrl)).toEqual([null, null]);
  });
});

describe("JobRunner stale image cleanup (flow-trial #33)", () => {
  it("removes image_<shotId> files with another extension, keeps other shots and unrelated files", async () => {
    mkdirSync(outputDir(), { recursive: true });
    for (const name of ["image_S1.jpg", "image_S1_1of2.webp", "image_S10.jpg", "image_S2.jpg", "notes.txt"]) {
      writeFileSync(join(outputDir(), name), "old");
    }
    writeFileSync(join(root, "sku", SKU, "image_S1.jpg"), "outside");

    await makeRunner().run(job(["S1"]));

    expect(readdirSync(outputDir()).sort()).toEqual(["image_S1.png", "image_S10.jpg", "image_S2.jpg", "notes.txt"]);
    expect(existsSync(join(root, "sku", SKU, "image_S1.jpg"))).toBe(true);
  });

  it("never removes files another shot of the manifest references", async () => {
    mkdirSync(outputDir(), { recursive: true });
    writeFileSync(join(outputDir(), "image_S1.jpg"), "old");
    const removed = await removeStaleShotImages(outputDir(), "S1", ["image_S1.png"], ["image_S1.jpg"]);
    expect(removed).toEqual([]);
    expect(existsSync(join(outputDir(), "image_S1.jpg"))).toBe(true);
  });
});

describe("JobRunner events and cancel", () => {
  it("a throwing listener does not break the run and is reported", async () => {
    const runner = makeRunner();
    runner.on("shot_started", () => {
      throw new Error("listener boom");
    });
    const outcome = await runner.run(job(["S1", "S2"]));
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(listenerErrors).toHaveLength(2);
  });

  it("cancel stops after the current shot and leaves the rest skipped", async () => {
    const runner = makeRunner();
    const events = recordEvents(runner);
    driver.onSubmit.push((submission) => {
      if (shotIdOfPrompt(submission.promptText) === "S1") void runner.cancel(JOB_ID);
    });

    const outcome = await runner.run(job());

    expect(driver.submittedShotIds()).toEqual(["S1"]);
    const manifest = readManifest();
    expect(shotOf(manifest, "S1").status).toBe(ShotStatus.COMPLETED);
    expect(shotOf(manifest, "S2").status).toBe(ShotStatus.SKIPPED);
    expect(shotOf(manifest, "S3").status).toBe(ShotStatus.SKIPPED);
    expect(outcome.status).toBe(JobStatus.CANCELLED);
    const completed = events.find((event) => event.name === "job_completed")?.payload as RunnerEventMap["job_completed"];
    expect(completed.cancelled).toBe(true);
    expect(completed.stats).toMatchObject({ completed: 1, skipped: 2 });
  });

  it("cancel of a paused job marks its pending shots skipped without touching Flow", async () => {
    driver.behaviours.set("S2", { afterSend: (obs) => obs.emitError(rpcError(RpcErrorKind.QUOTA, 8, [])) });
    const runner = makeRunner();
    await runner.run(job());
    expect(await runner.cancel(JOB_ID)).toBe(true);
    const manifest = readManifest();
    expect(shotOf(manifest, "S1").status).toBe(ShotStatus.COMPLETED);
    expect(shotOf(manifest, "S2").status).toBe(ShotStatus.SKIPPED);
    expect(shotOf(manifest, "S3").status).toBe(ShotStatus.SKIPPED);
    expect((await jobStore().loadJob(JOB_ID))?.status).toBe(JobStatus.CANCELLED);
    expect(await runner.cancel("unknown-job")).toBe(false);
  });
});

describe("ProjectMap", () => {
  it("treats a corrupt projects.json as empty (a new Project is the safe direction) and records a warning", async () => {
    mkdirSync(join(root, "flow"), { recursive: true });
    writeFileSync(projectsFilePath(root), "{not json");
    const projects = new ProjectMap(projectsFilePath(root), { now: () => FIXED_NOW });
    await projects.load();
    expect(projects.get(PROJECT_KEY)).toBeNull();
    expect(projects.warnings()).toHaveLength(1);
  });
});

describe("JobRunner on a versioned image set (IMG-3, amend 2026-12-02)", () => {
  it("writes set 02 images under 02_images/set_02/round_<n> and lists them relative to the SKU folder", async () => {
    const outcome = await makeRunner().run(job(["S1"], { set: 2 }));
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(shotOf(readManifest(), "S1").files).toEqual(["02_images/set_02/round_1/image_S1.png"]);
    expect(existsSync(join(root, "sku", SKU, "02_images", "set_02", "round_1", "image_S1.png"))).toBe(true);
    expect(existsSync(join(outputDir(), "image_S1.png"))).toBe(false);
  });
});
