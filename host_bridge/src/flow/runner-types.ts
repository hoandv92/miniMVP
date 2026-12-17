/**
 * Ports, events and errors of the Flow JobRunner (Flow spec 3.2, 6, 11). The runner depends on
 * these narrow interfaces only, so tests fake the browser side and Task 10 wires the real
 * FlowPageDriver / NetworkObserver / ImageCollector / ErrorGuard / CircuitBreaker / TaintStore.
 */
import type { AgentCollectResult, AgentCollectStatusValue, AgentExtraImage, AgentRejection, AgentWaitOptions } from "./agent/collector.js";
import type { MappingMethodValue } from "./agent/mapping.js";
import type { AgentShot } from "./agent/prompt.js";
import type { BatchSubmission, BatchSubmitResult, ShotSubmission, ShotSubmitResult } from "./driver/page-driver.js";
import type { BreakerTrip } from "./guard/breaker.js";
import type { GuardContext, GuardDecision } from "./guard/error-guard.js";
import type { CollectResult, WaitOptions } from "./images/collector.js";
import type { JobIssue } from "./job/validate.js";
import type { RpcErrorResult } from "./network/errors.js";
import type { ImageRecord } from "./network/records.js";

/** Spec 10.1 / appendix B: default gap between two Sends; the job may override it. */
export const DEFAULT_SEND_INTERVAL_MS = 6_000;
/**
 * Rest before the first Send on another Project key than the previous Send (across jobs, in this process), jittered
 * ±25%. Main suspect of the flags: the first Send on another product right after a burst of Sends. The job may
 * override it (`defaults.projectSwitchRestMs`, from `settings.flow_project_switch_rest_ms`); 0 disables it.
 */
export const DEFAULT_PROJECT_SWITCH_REST_MS = 60_000;
/**
 * Whether the module's Chrome is fully closed and started again (same profile) at the start of that rest, so the
 * first Send on a new Project key happens in a fresh browser session. The job may override it
 * (`defaults.restartBrowserOnProjectSwitch`, from `settings.flow_restart_browser_on_project_switch`).
 */
export const DEFAULT_RESTART_BROWSER_ON_PROJECT_SWITCH = true;
/** Upper bound accepted for `defaults.projectSwitchRestMs` (1 hour). */
export const MAX_PROJECT_SWITCH_REST_MS = 3_600_000;
/** Long waits before a Send are slept in slices of at most this, so cancel and the breaker are seen in time. */
export const SEND_WAIT_SLICE_MS = 30_000;

export const JobStatus = {
  /** Accepted by the FlowQueue (POST /flow/jobs), not started yet; no manifest exists. */
  QUEUED: "queued",
  RUNNING: "running",
  /** Breaker trip or an internal failure: waits for Bắp Đại Ca, never resumes by itself. */
  PAUSED: "paused",
  /** Every shot reached a final state (some may be `error` / `interrupted`). */
  COMPLETED: "completed",
  /** `cancel(jobId)`: shots not started are `skipped`. */
  CANCELLED: "cancelled",
  /** The queue could not start the job (e.g. a reference image vanished); `pauseReason` holds why. */
  FAILED: "failed",
} as const;

export type JobStatusValue = (typeof JobStatus)[keyof typeof JobStatus];

export enum FlowRunnerErrorCode {
  JOB_INVALID = "FLOW_JOB_INVALID",
  PAUSED = "FLOW_PAUSED",
  BUSY = "FLOW_BUSY",
  JOB_NOT_FOUND = "FLOW_JOB_NOT_FOUND",
  JOB_CONFLICT = "FLOW_JOB_CONFLICT",
  JOB_STATE_CORRUPT = "FLOW_JOB_STATE_CORRUPT",
  JOB_STATE_WRITE_FAILED = "FLOW_JOB_STATE_WRITE_FAILED",
}

/** Typed refusal of `run` / `resume`; Task 10 maps `code` to an HTTP status. */
export class FlowRunnerError extends Error {
  constructor(
    readonly code: FlowRunnerErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
    readonly issues: JobIssue[] = [],
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = "FlowRunnerError";
  }
}

/** A shot failure the runner itself observed (e.g. the collector timed out), in the guard's guided-error shape. */
export class FlowShotError extends Error {
  constructor(
    readonly code: string,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "FlowShotError";
  }
}

/* ---------- ports ---------- */

/** What the runner needs from `FlowPageDriver`. `submitShot` runs the whole UI phase inside the driver's mutex. */
export interface RunnerDriver {
  readonly generationSubmitted: boolean;
  submitShot(shot: ShotSubmission): Promise<Pick<ShotSubmitResult, "projectUrl">>;
  /** Agent mode: the whole UI phase of one batch, ONE Send, inside the driver's mutex (FLW-3 amended). */
  submitBatch(batch: BatchSubmission): Promise<Pick<BatchSubmitResult, "projectUrl">>;
  detectUnusualActivityBanner(): Promise<boolean>;
  forgetProject(projectKey: string): void;
}

/** What the runner needs from `NetworkObserver`. */
export interface RunnerObserver {
  /** `{ agentMode: true }` for an Agent batch (takes the prompt / seed records); plain call for Direct Canvas. */
  beginScene(options?: { agentMode?: boolean }): void;
  onRecords(listener: (records: ImageRecord[]) => void): () => void;
  onError(listener: (error: RpcErrorResult) => void): () => void;
}

export interface RunnerCollector {
  accept(records: readonly ImageRecord[]): void;
  wait(options?: WaitOptions): Promise<CollectResult>;
}

export interface CollectorSpec {
  shotId: string;
  imagesPerShot: number;
  /** Absolute round folder from `validateJob(...).outputDir`. */
  outputDir: string;
  /** The shot's aspect ratio; images in another ratio are refused (FLW-9). */
  aspectRatio?: string;
}

/** Production: `new ImageCollector({ ...spec, claims, isSubmitted, download, exclusions })`. */
export type CollectorFactory = (spec: CollectorSpec) => RunnerCollector;

export interface AgentCollectorSpec {
  /** The batch's shots, same ids and scene sentences as the pasted batch prompt. */
  shots: AgentShot[];
  /** Absolute round folder from `validateJob(...).outputDir`. */
  outputDir: string;
  /** The batch's aspect ratio (batches never mix ratios); images in another ratio are refused (FLW-9). */
  aspectRatio?: string;
  /** Model the batch runs on; given only when the runner has a quota store, so the wait looks for Flow's quota notice of that model (FMS-5). */
  model?: string;
}

/** One Agent batch's collector; production wraps AgentBatchCollector and AgentPageWatch (runtime.ts). */
export interface RunnerAgentCollector {
  accept(records: readonly ImageRecord[]): void;
  wait(options?: AgentWaitOptions): Promise<AgentCollectResult>;
  /** Runs right before Send (driver `onReadyToSend`): the pre-Send DOM baseline. Throwing stops the batch before Send. */
  onReadyToSend?(): Promise<void>;
}

export type AgentCollectorFactory = (spec: AgentCollectorSpec) => RunnerAgentCollector;

export interface RunnerGuard {
  handle(input: unknown, ctx: GuardContext): Promise<GuardDecision>;
}

export interface RunnerBreaker {
  isOpen(): boolean;
  reason(): BreakerTrip | null;
}

export interface RunnerTaint {
  isTainted(url: string): boolean;
}

export interface RunnerClock {
  now(): number;
  sleep(ms: number): Promise<void>;
  random(): number;
}

/* ---------- events ---------- */

export interface PauseReason {
  code: string;
  /** Guard reason kind (`unusual_activity`, `quota`, …) or `internal`. */
  reasonKind: string;
  message_vi: string;
  action_vi: string;
}

export interface JobStats {
  completed: number;
  failed: number;
  pending: number;
  skipped: number;
  interrupted: number;
  /** Duration of this run / resume call. */
  durationMs: number;
}

/** Where an Agent batch ended up: the collector status, or `not_collected` when it failed before / at Send. */
export type AgentBatchStatusValue = AgentCollectStatusValue | "not_collected";

/** One line of `jobs/<jobId>/agent_batches.jsonl` and the `batch_finished` event. Never holds an image URL. */
export interface AgentBatchLogEntry {
  at: string;
  jobId: string;
  /** Position of the batch in this run / resume call. */
  batchIndex: number;
  shotIds: string[];
  status: AgentBatchStatusValue;
  /** Guard decision code for the whole batch (trip, driver failure…), or null. */
  decisionCode: string | null;
  mapping: Array<{ shotId: string; method: MappingMethodValue | null; score: number; mediaId: string | null }>;
  extras: AgentExtraImage[];
  rejections: AgentRejection[];
  seeAllClicks: number;
  durationMs: number;
}

export interface RunnerEventMap {
  shot_started: { jobId: string; shotId: string; attempt: number; index: number; total: number };
  shot_completed: { jobId: string; shotId: string; files: string[]; flowMediaIds: string[]; seeds: (number | null)[]; durationMs: number };
  shot_failed: { jobId: string; shotId: string; code: string; message_vi: string; action_vi: string };
  job_paused: { jobId: string; shotId: string | null; reason: PauseReason };
  job_completed: { jobId: string; cancelled: boolean; stats: JobStats };
  batch_finished: AgentBatchLogEntry;
}

export type RunnerEventName = keyof RunnerEventMap;

export interface JobOutcome {
  jobId: string;
  status: JobStatusValue;
  stats: JobStats;
  pauseReason: PauseReason | null;
}

/** Typed emitter whose listeners can never break the run: exceptions go to `onListenerError`. */
export class RunnerEvents {
  private readonly listeners = new Map<RunnerEventName, Set<(payload: never) => void>>();

  constructor(private readonly onListenerError: (event: RunnerEventName, error: unknown) => void = () => undefined) {}

  on<E extends RunnerEventName>(event: E, listener: (payload: RunnerEventMap[E]) => void): () => void {
    let set = this.listeners.get(event);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as (payload: never) => void);
    return () => {
      set.delete(listener as (payload: never) => void);
    };
  }

  emit<E extends RunnerEventName>(event: E, payload: RunnerEventMap[E]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      try {
        (listener as (value: RunnerEventMap[E]) => void)(payload);
      } catch (error) {
        try {
          this.onListenerError(event, error);
        } catch {
          // the reporter failed too; nothing left to tell
        }
      }
    }
  }
}
