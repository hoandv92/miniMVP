/**
 * JobRunner in Agent mode (P1 Task 16; FLW-3, FLW-5, FLW-7 amended 2026-11-19): batches of ≤ agentBatchSize shots,
 * one Send per batch, per-shot manifest, breaker ⇒ pending, never an automatic switch to Direct Canvas.
 * The real AgentBatchCollector runs on a fake clock; the driver and observer are fakes.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentChatSignal, type AgentChatSignalValue } from "../../src/flow/agent/chat.js";
import { AgentBatchCollector } from "../../src/flow/agent/collector.js";
import { driverErrors } from "../../src/flow/driver/errors.js";
import { type BatchSubmission, type ShotSubmission, SettingsOutcome } from "../../src/flow/driver/page-driver.js";
import { breakerFilePath, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import { ErrorGuard, GuardErrorCode } from "../../src/flow/guard/error-guard.js";
import { TaintStore, taintFilePath } from "../../src/flow/guard/taint.js";
import { ClaimRegistry } from "../../src/flow/images/claims.js";
import { type DownloadedImage, ImageCollector } from "../../src/flow/images/collector.js";
import type { FlowJobInput } from "../../src/flow/job/validate.js";
import { RpcErrorKind, type RpcErrorResult } from "../../src/flow/network/errors.js";
import { type ImageRecord, RpcId } from "../../src/flow/network/records.js";
import { JobRunner, type JobRunnerOptions } from "../../src/flow/runner.js";
import { FlowJobStore, ProjectMap, projectsFilePath } from "../../src/flow/runner-store.js";
import {
  type AgentCollectorSpec,
  type CollectorSpec,
  DEFAULT_PROJECT_SWITCH_REST_MS,
  DEFAULT_SEND_INTERVAL_MS,
  type FlowRunnerError,
  FlowRunnerErrorCode,
  JobStatus,
  type RunnerDriver,
  type RunnerEventMap,
  type RunnerObserver,
} from "../../src/flow/runner-types.js";
import { type Manifest, newManifest, ShotStatus } from "../../src/flow/store/manifest.js";
import { QuotaStore } from "../../src/flow/guard/quota.js";

/* ---------- constants ---------- */

const SKU = "A0123";
const PROJECT_KEY = "A0123";
const OTHER_KEY = "B0456";
const JOB_ID = "A0123-r1-agent-20261119T080000";
const PROJECT_A = "https://flow.google.com/project/aaa-111";
const PROJECT_B = "https://flow.google.com/project/bbb-222";
const PROJECT_C = "https://flow.google.com/project/ccc-333";
const LOGIN_URL = "https://accounts.google.com/v3/signin/identifier";
const REF_OK = "01_analysis/reference/ref_1.png";
const MODEL = "Nano Banana 2.1";
const FALLBACK_MODEL = "Nano Banana 3";
const FIXED_NOW = new Date("2026-11-19T01:00:00.000Z");
const IMAGE_BYTES_PADDED = 12_000;
const RANDOM_MID = 0.5;
const SHORT_COLLECT_TIMEOUT_MS = 5_000;
const SCENES = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf", "hotel"];

/* ---------- synthetic PNG bytes (header only; a counter keeps every image's bytes distinct) ---------- */

let imageCounter = 0;
function png(width: number, height: number): Uint8Array {
  imageCounter += 1;
  const bytes = Buffer.alloc(IMAGE_BYTES_PADDED);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "ascii");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  bytes.writeUInt32BE(imageCounter, 100);
  return new Uint8Array(bytes);
}

const sceneOf = (shotId: string) => {
  const index = Number(shotId.replace(/\D/g, "")) - 1;
  return `A bright product scene called ${SCENES[index] ?? "zulu"}.`;
};

let uuidCounter = 0;
/** One Agent result record; `prompt: null` makes it untaggable. */
function record(prompt: string | null): ImageRecord {
  uuidCounter += 1;
  const uuid = `00000000-0000-4000-8000-${String(uuidCounter).padStart(12, "0")}`;
  return {
    mediaId: `media-${uuidCounter}`,
    workflowId: "wf-1",
    url: `https://flow-content.google/image/${uuid}=w512`,
    seed: 1000 + uuidCounter,
    prompt,
    width: 1024,
    height: 1024,
    sourceRpcId: RpcId.IMAGE_RESULT,
  };
}

const tagged = (shotId: string) => record(`[SHOT_ID: ${shotId}] ${sceneOf(shotId)}`);

function rpcError(kind: RpcErrorResult["kind"], code: number | null = null, reasons: string[] = []): RpcErrorResult {
  return { kind, fatal: true, rpcid: RpcId.IMAGE_RESULT, code, reasons, raw: [code, null, reasons], message_vi: `Lỗi giả ${kind}.`, action_vi: "Làm theo hướng dẫn giả." };
}

/* ---------- fakes ---------- */

type Log = string[];

class FakeObserver implements RunnerObserver {
  private readonly recordListeners = new Set<(records: ImageRecord[]) => void>();
  private readonly errorListeners = new Set<(error: RpcErrorResult) => void>();
  readonly scenes: string[] = [];

  constructor(
    private readonly flag: { generationSubmitted: boolean },
    private readonly log: Log,
  ) {}

  beginScene(options?: { agentMode?: boolean }): void {
    this.flag.generationSubmitted = false;
    const mode = options?.agentMode === true ? "agent" : "direct";
    this.scenes.push(mode);
    this.log.push(`observer:beginScene:${mode}`);
  }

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

interface BatchBehaviour {
  failBeforeSend?: unknown;
  pageUrlAfter?: string;
  /** What the Agent answers after Send. Default: one tagged record per shot. */
  afterSend?: (observer: FakeObserver, shotIds: string[]) => void;
  /** What the Agent chat shows after Send. */
  chat?: AgentChatSignalValue;
  banner?: boolean;
}

const batchKey = (shotIds: readonly string[]) => shotIds.join("+");

class FakeDriver implements RunnerDriver {
  generationSubmitted = false;
  observer!: FakeObserver;
  readonly batches: BatchSubmission[] = [];
  readonly shotSubmissions: ShotSubmission[] = [];
  readonly forgotten: string[] = [];
  /** Keyed by the first shot id of a batch. */
  readonly behaviours = new Map<string, BatchBehaviour>();
  readonly onSubmit: Array<(batch: BatchSubmission) => void | Promise<void>> = [];
  private readonly freshProjects = [PROJECT_A, PROJECT_B, PROJECT_C];
  chat: AgentChatSignalValue | null = null;
  banner = false;
  pageUrl: string | null = null;
  /** FMS-5: while a batch runs on `model`, Flow says that model is out of quota (answer null: it has quota). */
  quotaFor: ((model: string) => { resets_in_hours: number | null } | null) | null = null;
  /** Shots whose image still arrives before the quota notice does. */
  partialBeforeQuota: string[] = [];
  quotaNotice: { exhausted: true; resets_in_hours: number | null } | null = null;

  constructor(private readonly log: Log) {}

  async submitBatch(batch: BatchSubmission): Promise<{ projectUrl: string }> {
    const shotIds = batch.shots.map((shot) => shot.shotId);
    const key = batchKey(shotIds);
    this.log.push(`driver:batch:${key}:${batch.projectUrl ?? "new"}`);
    this.batches.push(batch);
    for (const hook of this.onSubmit) await hook(batch);
    const behaviour = this.behaviours.get(shotIds[0] ?? "") ?? {};
    this.generationSubmitted = false;
    this.chat = null;
    this.quotaNotice = null;
    const projectUrl = batch.projectUrl ?? this.createProject();
    this.pageUrl = projectUrl;
    await batch.onProjectOpened?.(projectUrl);
    this.banner = behaviour.banner ?? false;
    if (behaviour.failBeforeSend !== undefined) {
      if (behaviour.pageUrlAfter !== undefined) this.pageUrl = behaviour.pageUrlAfter;
      this.log.push(`driver:fail:${key}`);
      throw behaviour.failBeforeSend;
    }
    await batch.onReadyToSend?.();
    this.generationSubmitted = true;
    this.observer.markSubmitted();
    this.log.push(`driver:send:${key}`);
    this.chat = behaviour.chat ?? null;
    const quota = this.quotaFor?.(batch.settings.model) ?? null;
    if (quota !== null) {
      this.quotaNotice = { exhausted: true, resets_in_hours: quota.resets_in_hours };
      this.observer.emitRecords(shotIds.filter((shotId) => this.partialBeforeQuota.includes(shotId)).map((shotId) => tagged(shotId)));
    } else if (behaviour.afterSend) {
      behaviour.afterSend(this.observer, shotIds);
    } else {
      this.observer.emitRecords(shotIds.map((shotId) => tagged(shotId)));
    }
    return { projectUrl };
  }

  /** Direct Canvas (only for direct jobs): one tagged record, so a wrong path is visible in the log. */
  async submitShot(submission: ShotSubmission): Promise<{ projectUrl: string; settings: SettingsOutcome; chipsReused: boolean }> {
    this.log.push(`driver:shot:${submission.promptText}`);
    this.shotSubmissions.push(submission);
    this.generationSubmitted = false;
    const projectUrl = submission.projectUrl ?? this.createProject();
    this.pageUrl = projectUrl;
    this.generationSubmitted = true;
    this.observer.markSubmitted();
    this.observer.emitRecords([record(null)]);
    return { projectUrl, settings: SettingsOutcome.Applied, chipsReused: false };
  }

  async detectUnusualActivityBanner(): Promise<boolean> {
    return this.banner;
  }

  forgetProject(projectKey: string): void {
    this.forgotten.push(projectKey);
  }

  batchIds(): string[][] {
    return this.batches.map((batch) => batch.shots.map((shot) => shot.shotId));
  }

  private createProject(): string {
    const next = this.freshProjects.shift();
    if (next === undefined) throw new Error("test setup: no more fake projects");
    return next;
  }
}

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
let collectorTimeoutMs: number | undefined;
/** Runner-clock time that passes while a batch waits for its images (the real wait is ~50-70 s). */
let collectWaitMs: number;

const outputDir = () => join(root, "sku", SKU, "02_images", "round_1");
const jobStore = () => new FlowJobStore(root, { now: () => FIXED_NOW });
const ids = (count: number) => Array.from({ length: count }, (_, index) => `S${index + 1}`);

function job(shotIds: string[] = ids(6), overrides: Partial<FlowJobInput> = {}, defaults: Partial<FlowJobInput["defaults"]> = {}): FlowJobInput {
  return {
    jobId: JOB_ID,
    sku: SKU,
    round: 1,
    projectKey: PROJECT_KEY,
    defaults: { aspectRatio: "1:1", imagesPerShot: 1, model: MODEL, ...defaults },
    shots: shotIds.map((shotId) => ({ shotId, promptText: sceneOf(shotId), referenceImages: [REF_OK] })),
    ...overrides,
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
  const clock = {
    now: () => collectorTime,
    sleep: async (ms: number) => {
      collectorTime += ms;
      await new Promise((resolve) => setTimeout(resolve, 2));
    },
    random: () => RANDOM_MID,
  };
  const download = async (): Promise<DownloadedImage> => ({ bytes: png(1024, 1024), contentType: "image/png" });
  return new JobRunner({
    dataRoot: root,
    fileExists: (path) => !path.includes("missing"),
    driver,
    observer,
    createCollector: (spec: CollectorSpec) =>
      new ImageCollector({ ...spec, claims, isSubmitted: () => driver.generationSubmitted, download, timeoutMs: collectorTimeoutMs, clock }),
    createAgentCollector: (spec: AgentCollectorSpec) => {
      const key = batchKey(spec.shots.map((shot) => shot.shotId));
      log.push(`agent-collector:create:${key}`);
      const collector = new AgentBatchCollector({
        ...spec,
        claims,
        isSubmitted: () => driver.generationSubmitted,
        exclusions: () => observer.exclusions(),
        download,
        checkChat: async () => driver.chat,
        // Production passes the model only when the runner has a quota store (runtime.ts).
        ...(spec.model === undefined ? {} : { checkQuota: async () => driver.quotaNotice }),
        timeoutMs: collectorTimeoutMs,
        clock,
      });
      return {
        accept: (records) => collector.accept(records),
        wait: (options) => {
          log.push(`agent-collector:wait:${key}`);
          runnerNow += collectWaitMs;
          return collector.wait(options);
        },
        onReadyToSend: async () => {
          log.push(`watch:baseline:${key}`);
        },
      };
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
        log.push(`clock:sleep:${ms}`);
        runnerNow += ms;
      },
      random: () => RANDOM_MID,
    },
    ...overrides,
  });
}

function recordEvents(runner: JobRunner): Array<{ name: keyof RunnerEventMap; payload: unknown }> {
  const events: Array<{ name: keyof RunnerEventMap; payload: unknown }> = [];
  const names: Array<keyof RunnerEventMap> = ["shot_started", "shot_completed", "shot_failed", "job_paused", "job_completed", "batch_finished"];
  for (const name of names) {
    runner.on(name, (payload: unknown) => events.push({ name, payload }));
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

const statusesOf = (manifest: Manifest) => Object.fromEntries(manifest.shots.map((shot) => [shot.shotId, shot.status]));

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "camflow-runner-agent-"));
  log = [];
  driver = new FakeDriver(log);
  observer = new FakeObserver(driver, log);
  driver.observer = observer;
  runnerNow = 1_000_000;
  intervalSleeps = [];
  collectorTimeoutMs = undefined;
  collectWaitMs = 0;
  uuidCounter = 0;
  imageCounter = 0;
  await newGuardState();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

/* ---------- tests ---------- */

describe("Agent mode happy path", () => {
  it("a set of 6 runs as 3 + 3: one Send per batch, per-shot manifest, never Direct Canvas", async () => {
    const seenAtSend: Array<Record<string, string>> = [];
    driver.onSubmit.push(() => {
      seenAtSend.push(statusesOf(readManifest()));
    });
    const runner = makeRunner();
    const events = recordEvents(runner);

    const outcome = await runner.run(job());

    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(outcome.stats).toMatchObject({ completed: 6, failed: 0, pending: 0 });
    expect(driver.batchIds()).toEqual([
      ["S1", "S2", "S3"],
      ["S4", "S5", "S6"],
    ]);
    expect(driver.shotSubmissions).toEqual([]);
    expect(observer.scenes).toEqual(["agent", "agent"]);
    // Only the active batch's shots are running.
    expect(seenAtSend[0]).toEqual({ S1: "running", S2: "running", S3: "running", S4: "pending", S5: "pending", S6: "pending" });
    expect(seenAtSend[1]).toEqual({ S1: "completed", S2: "completed", S3: "completed", S4: "running", S5: "running", S6: "running" });

    const manifest = readManifest();
    for (const shotId of ids(6)) {
      const shot = shotOf(manifest, shotId);
      expect(shot).toMatchObject({ status: ShotStatus.COMPLETED, attempts: 1, files: [`02_images/round_1/image_${shotId}.png`] });
      expect(shot.flowMediaIds).toHaveLength(1);
      expect(shot.seeds).toHaveLength(1);
      expect(typeof shot.durationMs).toBe("number");
      expect(existsSync(join(outputDir(), `image_${shotId}.png`))).toBe(true);
    }
    const started = events.filter((event) => event.name === "shot_started").map((event) => event.payload as RunnerEventMap["shot_started"]);
    expect(started.map((entry) => `${entry.shotId}@${entry.index}/${entry.total}`)).toEqual(["S1@0/6", "S2@1/6", "S3@2/6", "S4@3/6", "S5@4/6", "S6@5/6"]);
    expect(events.filter((event) => event.name === "shot_completed")).toHaveLength(6);
    expect(events.filter((event) => event.name === "batch_finished")).toHaveLength(2);
    expect(events.at(-1)?.name).toBe("job_completed");
    expect(observer.listenerCount()).toBe(0);
  });

  it("scene first, collector subscribed, baseline before Send, wait after the driver call", async () => {
    await makeRunner().run(job(ids(2)));
    expect(log.filter((line) => !line.startsWith("clock:"))).toEqual([
      "observer:beginScene:agent",
      "agent-collector:create:S1+S2",
      "driver:batch:S1+S2:new",
      "watch:baseline:S1+S2",
      "driver:send:S1+S2",
      "agent-collector:wait:S1+S2",
    ]);
  });

  async function quotaStore(): Promise<QuotaStore> {
    const store = new QuotaStore(join(root, "flow", "quota.json"), { now: () => FIXED_NOW });
    await store.load();
    return store;
  }

  it("Flow says the model is out mid-batch: records it, resends the batch on the fallback model and completes, no breaker (FMS-5)", async () => {
    const quota = await quotaStore();
    driver.quotaFor = (model) => (model === MODEL ? { resets_in_hours: 19 } : null);
    const outcome = await makeRunner({ quota }).run(job(ids(3), {}, { fallbackModel: FALLBACK_MODEL }));
    expect(driver.batches.map((batch) => [batch.settings.model, batch.shots.map((shot) => shot.shotId).join("+")])).toEqual([
      [MODEL, "S1+S2+S3"],
      [FALLBACK_MODEL, "S1+S2+S3"],
    ]);
    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) {
      expect(shotOf(manifest, shotId)).toMatchObject({ status: ShotStatus.COMPLETED, model: FALLBACK_MODEL, modelReason: "fallback_quota" });
    }
    expect(quota.isExhausted(MODEL)).toBe(true);
    expect(JSON.parse(readFileSync(join(root, "flow", "quota.json"), "utf8")).models[MODEL.toLowerCase()]).toBeDefined();
    expect(breaker.isOpen()).toBe(false);
    expect(outcome.status).toBe(JobStatus.COMPLETED);
  });

  it("only the shots without an image are sent again; the ones that got their image keep it (FMS-5)", async () => {
    const quota = await quotaStore();
    driver.quotaFor = (model) => (model === MODEL ? { resets_in_hours: 19 } : null);
    driver.partialBeforeQuota = ["S1"];
    await makeRunner({ quota }).run(job(ids(3), {}, { fallbackModel: FALLBACK_MODEL }));
    expect(driver.batches.map((batch) => [batch.settings.model, batch.shots.map((shot) => shot.shotId).join("+")])).toEqual([
      [MODEL, "S1+S2+S3"],
      [FALLBACK_MODEL, "S2+S3"],
    ]);
    const manifest = readManifest();
    expect(shotOf(manifest, "S1")).toMatchObject({ status: ShotStatus.COMPLETED, model: MODEL, modelReason: "preferred" });
    expect(shotOf(manifest, "S2")).toMatchObject({ status: ShotStatus.COMPLETED, model: FALLBACK_MODEL });
    expect(shotOf(manifest, "S3")).toMatchObject({ status: ShotStatus.COMPLETED, model: FALLBACK_MODEL });
  });

  it("both models out: stops with FLOW_MODEL_QUOTA_EXHAUSTED naming the earliest reset, resends only once, no breaker (FMS-6)", async () => {
    const quota = await quotaStore();
    driver.quotaFor = (model) => ({ resets_in_hours: model === MODEL ? 19 : 3 });
    const outcome = await makeRunner({ quota }).run(job(ids(3), {}, { fallbackModel: FALLBACK_MODEL }));
    expect(driver.batches).toHaveLength(2);
    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) {
      const shot = shotOf(manifest, shotId);
      expect(shot.status).toBe(ShotStatus.ERROR);
      expect(shot.error?.code).toBe("FLOW_MODEL_QUOTA_EXHAUSTED");
      expect(shot.error?.message_vi).toMatch(/hết hạn mức/);
      expect(shot.error?.message_vi).toMatch(/đặt lại/);
      expect(shot.error?.action_vi).toMatch(/\/retry/);
    }
    expect(breaker.isOpen()).toBe(false);
    expect(outcome.status).toBe(JobStatus.COMPLETED);
  });

  it("a job without a fallback model that runs out of quota fails its shots with the same code and sends nothing again (FMS-6)", async () => {
    const quota = await quotaStore();
    driver.quotaFor = () => ({ resets_in_hours: 5 });
    await makeRunner({ quota }).run(job(ids(3)));
    expect(driver.batches).toHaveLength(1);
    expect(shotOf(readManifest(), "S1").error?.code).toBe("FLOW_MODEL_QUOTA_EXHAUSTED");
  });

  it("without a quota store a quota notice is not looked for: the old timeout behaviour stays", async () => {
    driver.quotaFor = () => ({ resets_in_hours: 5 });
    collectorTimeoutMs = SHORT_COLLECT_TIMEOUT_MS;
    await makeRunner().run(job(ids(3)));
    expect(driver.batches).toHaveLength(1);
    expect(shotOf(readManifest(), "S1").error?.code).not.toBe("FLOW_MODEL_QUOTA_EXHAUSTED");
  });

  it("starts on the fallback model while the job's model is out of quota, and records the model of every shot (FMS-4)", async () => {
    const quota = new QuotaStore(join(root, "flow", "quota.json"), { now: () => FIXED_NOW });
    await quota.load();
    await quota.markExhausted(MODEL, 19);
    await makeRunner({ quota }).run(job(ids(2), {}, { fallbackModel: FALLBACK_MODEL }));
    expect(driver.batches[0]?.settings).toEqual({ aspectRatio: "1:1", model: FALLBACK_MODEL });
    const manifest = readManifest();
    expect(manifest.shots.map((shot) => [shot.model, shot.modelReason])).toEqual([
      [FALLBACK_MODEL, "fallback_quota"],
      [FALLBACK_MODEL, "fallback_quota"],
    ]);
  });

  it("keeps the job's model while it has quota, and says so in the manifest", async () => {
    const quota = new QuotaStore(join(root, "flow", "quota.json"), { now: () => FIXED_NOW });
    await quota.load();
    await makeRunner({ quota }).run(job(ids(2), {}, { fallbackModel: FALLBACK_MODEL }));
    expect(driver.batches[0]?.settings).toEqual({ aspectRatio: "1:1", model: MODEL });
    expect(readManifest().shots.map((shot) => [shot.model, shot.modelReason])).toEqual([
      [MODEL, "preferred"],
      [MODEL, "preferred"],
    ]);
  });

  it("a job without a fallback still runs on its own model when it is out of quota (the wait then explains)", async () => {
    const quota = new QuotaStore(join(root, "flow", "quota.json"), { now: () => FIXED_NOW });
    await quota.load();
    await quota.markExhausted(MODEL, 19);
    await makeRunner({ quota }).run(job(ids(1)));
    expect(driver.batches[0]?.settings.model).toBe(MODEL);
  });

  it("without a quota store nothing changes: the job's model, and no model fields in the manifest", async () => {
    await makeRunner().run(job(ids(1), {}, { fallbackModel: FALLBACK_MODEL }));
    expect(driver.batches[0]?.settings.model).toBe(MODEL);
    expect(readManifest().shots[0]?.model).toBeUndefined();
  });

  it("hands the driver the batch: shots, union references, aspect ratio, model and the JSON style", async () => {
    await makeRunner().run(job(ids(2)));
    const batch = driver.batches[0];
    expect(batch?.projectKey).toBe(PROJECT_KEY);
    expect(batch?.projectUrl).toBeNull();
    expect(batch?.settings).toEqual({ aspectRatio: "1:1", model: MODEL });
    expect(batch?.promptStyle).toBe("json");
    expect(batch?.references).toEqual([join(root, "sku", SKU, "01_analysis", "reference", "ref_1.png")]);
    expect(batch?.shots).toEqual([
      { shotId: "S1", promptText: sceneOf("S1") },
      { shotId: "S2", promptText: sceneOf("S2") },
    ]);
  });

  it("uses defaults.agentBatchSize: 5 shots at size 2 ⇒ 2 + 2 + 1", async () => {
    await makeRunner().run(job(ids(5), {}, { agentBatchSize: 2 }));
    expect(driver.batchIds()).toEqual([["S1", "S2"], ["S3", "S4"], ["S5"]]);
  });

  it("paces Sends: the send interval between batches, never before the first", async () => {
    await makeRunner().run(job());
    expect(intervalSleeps).toEqual([DEFAULT_SEND_INTERVAL_MS]);
  });

  it("reuses the Project of the key for the next batch", async () => {
    await makeRunner().run(job());
    expect(driver.batches.map((batch) => batch.projectUrl)).toEqual([null, PROJECT_A]);
  });

  it("writes one line per batch to agent_batches.jsonl: mapping, extras and rejections, never a URL", async () => {
    driver.behaviours.set("S1", {
      afterSend: (obs) => obs.emitRecords([tagged("S1"), tagged("S2"), tagged("S3"), record("An unrelated picture of a cat.")]),
    });
    await makeRunner().run(job(ids(3)));
    const path = join(jobStore().jobDir(JOB_ID), "agent_batches.jsonl");
    const lines = readFileSync(path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("http");
    const entry = JSON.parse(lines[0] ?? "{}");
    expect(entry).toMatchObject({ jobId: JOB_ID, batchIndex: 0, shotIds: ["S1", "S2", "S3"], status: "complete" });
    expect(entry.mapping).toEqual([
      { shotId: "S1", method: "shot_id", score: 1000, mediaId: expect.any(String) },
      { shotId: "S2", method: "shot_id", score: 1000, mediaId: expect.any(String) },
      { shotId: "S3", method: "shot_id", score: 1000, mediaId: expect.any(String) },
    ]);
    expect(entry.extras).toHaveLength(1);
    expect(Array.isArray(entry.rejections)).toBe(true);
    expect(typeof entry.durationMs).toBe("number");
  });
});

describe("Agent mode per-shot results", () => {
  it("an unmapped shot errors alone (no FIFO); the mapped ones complete and the job goes on", async () => {
    collectorTimeoutMs = SHORT_COLLECT_TIMEOUT_MS;
    driver.behaviours.set("S1", { afterSend: (obs) => obs.emitRecords([tagged("S1"), tagged("S3"), record("An unrelated picture of a cat.")]) });
    const runner = makeRunner();
    const events = recordEvents(runner);

    const outcome = await runner.run(job());

    const manifest = readManifest();
    expect(statusesOf(manifest)).toEqual({ S1: "completed", S2: "error", S3: "completed", S4: "completed", S5: "completed", S6: "completed" });
    expect(shotOf(manifest, "S2").error?.code).toBe("FLOW_AGENT_SHOT_UNMAPPED");
    expect(shotOf(manifest, "S2").files).toEqual([]);
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(breaker.isOpen()).toBe(false);
    expect(events.filter((event) => event.name === "shot_failed").map((event) => (event.payload as { shotId: string }).shotId)).toEqual(["S2"]);
  });

  it("no image at all ⇒ every shot of the batch errors with FLOW_AGENT_IMAGES_TIMEOUT; the next batch still runs", async () => {
    collectorTimeoutMs = SHORT_COLLECT_TIMEOUT_MS;
    driver.behaviours.set("S1", { afterSend: () => undefined });
    await makeRunner().run(job());
    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) expect(shotOf(manifest, shotId).error?.code).toBe("FLOW_AGENT_IMAGES_TIMEOUT");
    for (const shotId of ["S4", "S5", "S6"]) expect(shotOf(manifest, shotId).status).toBe(ShotStatus.COMPLETED);
    expect(driver.batches).toHaveLength(2);
  });

  it("Agent chat 'Something went wrong' ⇒ batch error FLOW_AGENT_CHAT_ERROR, NOT the breaker, no Direct Canvas fallback", async () => {
    driver.behaviours.set("S1", { afterSend: () => undefined, chat: AgentChatSignal.GENERIC_FAILURE });
    const outcome = await makeRunner().run(job());
    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) {
      expect(shotOf(manifest, shotId).status).toBe(ShotStatus.ERROR);
      expect(shotOf(manifest, shotId).error?.code).toBe("FLOW_AGENT_CHAT_ERROR");
    }
    expect(breaker.isOpen()).toBe(false);
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(driver.shotSubmissions).toEqual([]);
    expect(driver.batches).toHaveLength(2);
  });

  it("a driver failure before Send fails the whole batch with the driver's guidance; the job goes on", async () => {
    driver.behaviours.set("S1", { failBeforeSend: driverErrors.agentPasteMismatch("kịch bản bị dán hai lần", 2, 10, 20) });
    const outcome = await makeRunner().run(job());
    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) {
      expect(shotOf(manifest, shotId)).toMatchObject({ status: ShotStatus.ERROR, attempts: 1 });
      expect(shotOf(manifest, shotId).error?.code).toBe("AGENT_PASTE_MISMATCH");
      expect(shotOf(manifest, shotId).error?.message_vi).not.toBe("");
    }
    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(driver.batches).toHaveLength(2);
    expect(breaker.isOpen()).toBe(false);
  });

  it("removes a stale image of an earlier attempt with another extension when the shot completes", async () => {
    mkdirSync(outputDir(), { recursive: true });
    writeFileSync(join(outputDir(), "image_S1.jpg"), "old");
    writeFileSync(join(outputDir(), "notes.txt"), "keep");
    await makeRunner().run(job(ids(1)));
    expect(existsSync(join(outputDir(), "image_S1.jpg"))).toBe(false);
    expect(existsSync(join(outputDir(), "image_S1.png"))).toBe(true);
    expect(existsSync(join(outputDir(), "notes.txt"))).toBe(true);
  });
});

describe("Agent mode breaker trips (FLW-5)", () => {
  it("unusual activity in the Agent chat on batch 2: its shots back to pending, batch 1 untouched, paused once, nothing more sent", async () => {
    driver.behaviours.set("S4", { afterSend: () => undefined, chat: AgentChatSignal.UNUSUAL_ACTIVITY });
    const runner = makeRunner();
    const events = recordEvents(runner);

    const outcome = await runner.run(job());

    const manifest = readManifest();
    expect(statusesOf(manifest)).toEqual({ S1: "completed", S2: "completed", S3: "completed", S4: "pending", S5: "pending", S6: "pending" });
    for (const shotId of ["S4", "S5", "S6"]) {
      expect(shotOf(manifest, shotId).attempts).toBe(1);
      expect(shotOf(manifest, shotId).error).toBeUndefined();
    }
    expect(shotOf(manifest, "S1").files).toEqual(["02_images/round_1/image_S1.png"]);
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.UNUSUAL_ACTIVITY);
    expect(events.filter((event) => event.name === "job_paused")).toHaveLength(1);
    expect(events.some((event) => event.name === "shot_failed")).toBe(false);
    expect(breaker.isOpen()).toBe(true);
    expect(taint.isTainted(PROJECT_A)).toBe(true);
    expect(driver.forgotten).toContain(PROJECT_KEY);
    expect(driver.batches).toHaveLength(2);
    expect(driver.shotSubmissions).toEqual([]);
  });

  it("a shot whose image arrived before the trip keeps it (completed); only the others go back to pending (trap B2)", async () => {
    driver.behaviours.set("S1", {
      afterSend: (obs) => obs.emitRecords([tagged("S1")]),
      chat: AgentChatSignal.UNUSUAL_ACTIVITY,
    });
    const outcome = await makeRunner().run(job(ids(3)));
    const manifest = readManifest();
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(shotOf(manifest, "S1")).toMatchObject({ status: ShotStatus.COMPLETED, files: ["02_images/round_1/image_S1.png"] });
    expect(shotOf(manifest, "S2").status).toBe(ShotStatus.PENDING);
    expect(shotOf(manifest, "S3").status).toBe(ShotStatus.PENDING);
  });

  it("a quota RPC error during the wait aborts the batch and trips; shots without image back to pending", async () => {
    driver.behaviours.set("S1", { afterSend: (obs) => obs.emitError(rpcError(RpcErrorKind.QUOTA, 8, ["RESOURCE_EXHAUSTED"])) });
    const outcome = await makeRunner().run(job());
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.QUOTA);
    expect(statusesOf(readManifest())).toEqual({ S1: "pending", S2: "pending", S3: "pending", S4: "pending", S5: "pending", S6: "pending" });
    expect(driver.batches).toHaveLength(1);
    expect(taint.isTainted(PROJECT_A)).toBe(false);
  });

  it("a driver failure that landed on the Google login page trips as authentication, shots pending", async () => {
    driver.behaviours.set("S1", { failBeforeSend: new Error("boom"), pageUrlAfter: LOGIN_URL });
    const outcome = await makeRunner().run(job(ids(3)));
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.AUTHENTICATION);
    expect(statusesOf(readManifest())).toEqual({ S1: "pending", S2: "pending", S3: "pending" });
  });

  it("an unusual-activity banner after a partial result trips instead of failing shots", async () => {
    collectorTimeoutMs = SHORT_COLLECT_TIMEOUT_MS;
    driver.behaviours.set("S1", { afterSend: (obs) => obs.emitRecords([tagged("S1")]), banner: true });
    const outcome = await makeRunner().run(job(ids(3)));
    expect(outcome.pauseReason?.code).toBe(GuardErrorCode.UNUSUAL_ACTIVITY);
    expect(statusesOf(readManifest())).toEqual({ S1: "completed", S2: "pending", S3: "pending" });
  });

  it("stops before the next batch when the breaker opened from elsewhere", async () => {
    driver.onSubmit.push(async (batch) => {
      if (batch.shots[0]?.shotId === "S1") {
        await breaker.trip({ kind: "quota", reason: "FLOW_QUOTA", message_vi: "Hết hạn mức (giả).", action_vi: "Chờ (giả).", raw: null });
      }
    });
    const outcome = await makeRunner().run(job());
    expect(outcome.status).toBe(JobStatus.PAUSED);
    expect(driver.batches).toHaveLength(1);
    expect(statusesOf(readManifest())).toMatchObject({ S4: "pending", S5: "pending", S6: "pending" });
  });

  it("refuses with FLOW_PAUSED while the breaker is open: no batch sent", async () => {
    await breaker.trip({ kind: "quota", reason: "FLOW_QUOTA", message_vi: "Hết hạn mức (giả).", action_vi: "Chờ (giả).", raw: null });
    const refused = await makeRunner()
      .run(job())
      .catch((caught: unknown) => caught);
    expect((refused as FlowRunnerError).code).toBe(FlowRunnerErrorCode.PAUSED);
    expect(driver.batches).toEqual([]);
  });
});

describe("Agent mode resume, restart, cancel", () => {
  it("resume regroups only the pending shots into batches and sends them once", async () => {
    driver.behaviours.set("S4", { afterSend: () => undefined, chat: AgentChatSignal.UNUSUAL_ACTIVITY });
    const runner = makeRunner();
    await runner.run(job());
    driver.behaviours.clear();
    await breaker.resume();

    const outcome = await runner.resume(JOB_ID);

    expect(outcome.status).toBe(JobStatus.COMPLETED);
    expect(driver.batchIds()).toEqual([
      ["S1", "S2", "S3"],
      ["S4", "S5", "S6"],
      ["S4", "S5", "S6"],
    ]);
    // The tainted Project is never passed again: the resumed batch opens a new one.
    expect(driver.batches[2]?.projectUrl).toBeNull();
    const manifest = readManifest();
    expect(shotOf(manifest, "S4")).toMatchObject({ status: ShotStatus.COMPLETED, attempts: 2 });
    expect(shotOf(manifest, "S1").attempts).toBe(1);
  });

  it("a partly completed batch resumes with the leftover shots only", async () => {
    const store = jobStore();
    const input = job(ids(4), {}, { flowMode: "agent" });
    const fresh = newManifest(JOB_ID, ids(4), FIXED_NOW);
    await store.manifest(JOB_ID).save({
      ...fresh,
      shots: fresh.shots.map((shot) => (shot.shotId === "S2" ? { ...shot, status: ShotStatus.COMPLETED, files: ["02_images/round_1/image_S2.png"], attempts: 1 } : shot)),
    });
    await store.saveJob({ job: input, status: JobStatus.PAUSED, pauseReason: null });
    await makeRunner().resume(JOB_ID);
    expect(driver.batchIds()).toEqual([["S1", "S3", "S4"]]);
  });

  it("after a restart the shots of the batch left running become interrupted and are never re-run", async () => {
    const store = jobStore();
    const input = job(ids(6), {}, { flowMode: "agent" });
    const fresh = newManifest(JOB_ID, ids(6), FIXED_NOW);
    await store.manifest(JOB_ID).save({
      ...fresh,
      shots: fresh.shots.map((shot) => (["S1", "S2", "S3"].includes(shot.shotId) ? { ...shot, status: ShotStatus.RUNNING, attempts: 1 } : shot)),
    });
    await store.saveJob({ job: input, status: JobStatus.RUNNING, pauseReason: null });
    const runner = makeRunner();

    expect(await runner.recover(JOB_ID)).toBe(true);
    expect(driver.batches).toEqual([]);
    const outcome = await runner.resume(JOB_ID);

    expect(driver.batchIds()).toEqual([["S4", "S5", "S6"]]);
    const manifest = readManifest();
    for (const shotId of ["S1", "S2", "S3"]) {
      expect(shotOf(manifest, shotId).status).toBe(ShotStatus.INTERRUPTED);
      expect(shotOf(manifest, shotId).error?.code).toBe("FLOW_SHOT_INTERRUPTED");
    }
    expect(outcome.stats).toMatchObject({ completed: 3, interrupted: 3, pending: 0 });
  });

  it("cancel during a batch: that batch finishes, the next batches are skipped", async () => {
    let runner: JobRunner | null = null;
    driver.onSubmit.push(async (batch) => {
      if (batch.shots[0]?.shotId === "S1") await runner?.cancel(JOB_ID);
    });
    runner = makeRunner();
    const outcome = await runner.run(job(ids(9).slice(0, 8)));
    expect(outcome.status).toBe(JobStatus.CANCELLED);
    expect(driver.batches).toHaveLength(1);
    const manifest = readManifest();
    expect(statusesOf(manifest)).toEqual({
      S1: "completed",
      S2: "completed",
      S3: "completed",
      S4: "skipped",
      S5: "skipped",
      S6: "skipped",
      S7: "skipped",
      S8: "skipped",
    });
  });
});

describe("Agent mode Project switch (restart Chrome + rest per batch Send)", () => {
  it("restarts Chrome once and rests before the first batch on another key; never between batches of one key", async () => {
    let restarts = 0;
    const runner = makeRunner({
      restartBrowser: async () => {
        restarts += 1;
        log.push("browser:restart");
      },
    });
    await runner.run(job());
    expect(restarts).toBe(0);
    await runner.run(job(ids(3), { jobId: "B0456-r1-agent", sku: "B0456", projectKey: OTHER_KEY }));

    expect(restarts).toBe(1);
    // One send interval inside job A; the 1-minute rest (slept in slices) before job B's first batch.
    expect(intervalSleeps[0]).toBe(DEFAULT_SEND_INTERVAL_MS);
    expect(intervalSleeps.slice(1).reduce((total, ms) => total + ms, 0)).toBe(DEFAULT_PROJECT_SWITCH_REST_MS);
    const restartAt = log.indexOf("browser:restart");
    const firstRestSleep = log.findIndex((line, index) => index > restartAt && line.startsWith("clock:sleep:"));
    expect(restartAt).toBeGreaterThan(log.indexOf("driver:send:S4+S5+S6"));
    expect(firstRestSleep).toBeGreaterThan(restartAt);
    expect(firstRestSleep).toBeLessThan(log.indexOf("driver:batch:S1+S2+S3:new", restartAt));
  });
});

// Inspect of gate Task 18: counted from the Send, the image wait (~50-70 s) used up the 1-minute rest.
describe("Agent mode Project-switch rest counts from the end of the previous batch", () => {
  it("rests the full minute after the previous batch's image wait, not after its Send", async () => {
    collectWaitMs = 50_000;
    const runner = makeRunner();
    await runner.run(job(ids(3)));
    intervalSleeps = [];
    await runner.run(job(ids(3), { jobId: "B0456-r1-agent", sku: "B0456", projectKey: OTHER_KEY }));
    expect(intervalSleeps.reduce((total, ms) => total + ms, 0)).toBe(DEFAULT_PROJECT_SWITCH_REST_MS);
  });

  it("keeps the send interval between batches of one key counted from the Send", async () => {
    collectWaitMs = 50_000;
    const runner = makeRunner();
    await runner.run(job(ids(6)));
    expect(intervalSleeps).toEqual([]);
  });
});

describe("flow_mode: one mode per job (FLW-7)", () => {
  it("a direct job never uses Agent batches", async () => {
    await makeRunner().run(job(ids(2), {}, { flowMode: "direct" }));
    expect(driver.batches).toEqual([]);
    expect(driver.shotSubmissions).toHaveLength(2);
    expect(observer.scenes).toEqual(["direct", "direct"]);
  });

  it("run() stores the resolved mode with the job, so a resume can never switch it", async () => {
    await makeRunner().run(job(ids(1)));
    const stored = await jobStore().loadJob(JOB_ID);
    expect(stored?.job.defaults.flowMode).toBe("agent");
  });

  it("a job stored before flow_mode existed (no mode) resumes in Direct Canvas, as it started", async () => {
    const store = jobStore();
    const legacy = job(ids(2));
    await store.manifest(JOB_ID).save(newManifest(JOB_ID, ids(2), FIXED_NOW));
    await store.saveJob({ job: legacy, status: JobStatus.PAUSED, pauseReason: null });
    await makeRunner().resume(JOB_ID);
    expect(driver.batches).toEqual([]);
    expect(driver.shotSubmissions).toHaveLength(2);
  });

  it("rejects an agent job asking more than one image per shot before anything is written or sent", async () => {
    const refused = await makeRunner()
      .run(job(ids(2), {}, { imagesPerShot: 2 }))
      .catch((caught: unknown) => caught);
    expect((refused as FlowRunnerError).code).toBe(FlowRunnerErrorCode.JOB_INVALID);
    expect((refused as FlowRunnerError).issues.map((issue) => issue.code)).toContain("AGENT_IMAGES_PER_SHOT_INVALID");
    expect(driver.batches).toEqual([]);
    expect(existsSync(jobStore().manifestPath(JOB_ID))).toBe(false);
  });

  it("a shot whose scene has digits errors before Flow; the others still go in one batch", async () => {
    const input = job(ids(3));
    const s2 = input.shots[1];
    if (s2) s2.promptText = "Sale price 199k on a table.";
    await makeRunner().run(input);
    expect(driver.batchIds()).toEqual([["S1", "S3"]]);
    expect(shotOf(readManifest(), "S2").error?.code).toBe("AGENT_SCENE_FORBIDDEN_CHARS");
  });

  it("a shot whose batch prompt cannot fit even alone errors before Flow", async () => {
    const hugeModel = `Model ${"y".repeat(2_400)}`;
    const input = job(ids(2), {}, { model: hugeModel });
    const s2 = input.shots[1];
    if (s2) s2.promptText = "w".repeat(400);
    await makeRunner().run(input);
    expect(driver.batchIds()).toEqual([["S1"]]);
    expect(shotOf(readManifest(), "S2").error?.code).toBe("AGENT_BATCH_TOO_LONG");
  });
});
