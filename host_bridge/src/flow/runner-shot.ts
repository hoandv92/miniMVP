/**
 * One Direct Canvas shot for the JobRunner (Flow spec 7, 9, 10): manifest `running` →
 * `observer.beginScene()` → collector subscribed → `driver.submitShot()` (the whole open-Project
 * → Send UI phase runs inside the driver's mutex; the driver sets `generationSubmitted` BEFORE the
 * click, trap B9) → `collector.wait()` OUTSIDE the mutex → `completed` / `error`, or back to
 * `pending` on a breaker trip. Only this shot's manifest entry is ever written (trap B2).
 * The Project URL goes to `projects.json` as soon as the driver has opened it (before chips and Send),
 * unless it is tainted, so a pre-Send failure does not create another Project on every retry (B1).
 */
import type { FrameSettings } from "./driver/page-driver.js";
import { FlowSignalKind, type FlowSignal, type GuardContext, type GuardDecision, GuardAction, signalFromPageUrl } from "./guard/error-guard.js";
import { isFlowProjectUrl } from "./browser/tabs.js";
import { type CollectResult, CollectStatus, type SavedImage } from "./images/collector.js";
import { type FlowJobInput, type FlowShotInput, type JobIssue, MIN_IMAGES_PER_SHOT } from "./job/validate.js";
import type { ProjectMap } from "./runner-store.js";
import { type CleanupFs, removeStaleShotImages, skuRelativePath } from "./runner-support.js";
import {
  type CollectorFactory,
  FlowShotError,
  type PauseReason,
  type RunnerClock,
  type RunnerDriver,
  type RunnerEvents,
  type RunnerGuard,
  type RunnerObserver,
  type RunnerTaint,
} from "./runner-types.js";
import { type ManifestStore, type ShotError, ShotStatus } from "./store/manifest.js";

export interface PreparedJob {
  job: FlowJobInput;
  /** Absolute round folder from `validateJob`. */
  outputDir: string;
  /** Absolute SKU folder from `validateJob`; manifest paths are relative to it. */
  skuDir: string;
  /** shotId → validated absolute reference paths. */
  references: Map<string, string[]>;
  /** Shots that fail before Flow (validation), keyed by shotId. */
  shotIssues: Map<string, JobIssue[]>;
}

export type ShotOutcome = { kind: "done" } | { kind: "paused"; reason: PauseReason };

/** What one Send step (a Direct Canvas shot or an Agent batch) needs from the runner. */
export interface RunnerStepDeps {
  driver: RunnerDriver;
  observer: RunnerObserver;
  guard: RunnerGuard;
  taint: RunnerTaint;
  projects: ProjectMap;
  events: RunnerEvents;
  clock: RunnerClock;
  pageUrl?: () => Promise<string | null>;
  cleanupFs?: Partial<CleanupFs>;
  /** Called with the step's Project key whenever a Send was attempted (it may have reached Flow). */
  onSendAttempted: (projectKey: string) => void;
}

export interface ShotRunnerDeps extends RunnerStepDeps {
  createCollector: CollectorFactory;
}

export function reasonOf(decision: GuardDecision): PauseReason {
  return { code: decision.code, reasonKind: decision.reasonKind, message_vi: decision.message_vi, action_vi: decision.action_vi };
}

export function shotErrorOf(decision: GuardDecision): ShotError {
  return { code: decision.code, message_vi: decision.message_vi, action_vi: decision.action_vi };
}

/** Manifest fields of saved images; `files` are relative to the SKU folder (`validateJob(...).skuDir`). */
export function imageFields(skuDir: string, images: readonly SavedImage[]) {
  return {
    files: images.map((image) => skuRelativePath(skuDir, image.absolutePath)),
    flowMediaIds: images.map((image) => image.flowMediaId),
    seeds: images.map((image) => image.seed),
  };
}

/** The collector's own guided error (timeout / partial), as an Error the guard recognises. */
function collectFailure(result: CollectResult | null): FlowShotError {
  if (result?.error !== undefined) {
    return new FlowShotError(result.error.code, result.error.message_vi, result.error.action_vi);
  }
  return new FlowShotError(
    "FLOW_SHOT_ABORTED",
    "Cảnh bị dừng giữa chừng khi đang chờ ảnh mà không rõ nguyên nhân.",
    "Mở cửa sổ Chrome của module Flow xem trang đang hiện gì, rồi chạy lại cảnh.",
  );
}

function frameSettings(job: FlowJobInput, shot: FlowShotInput, imagesPerShot: number): FrameSettings {
  const model = job.defaults.model;
  // Shots without any aspect ratio were already failed by validation (runnerShotIssues).
  const aspectRatio = shot.aspectRatio ?? job.defaults.aspectRatio ?? "";
  return model ? { aspectRatio, imagesPerShot, model } : { aspectRatio, imagesPerShot };
}

/**
 * Page-side helpers shared by the Direct Canvas shot and the Agent batch: the Project of the key (never a tainted one),
 * page signals (login page, unusual-activity banner) and stale image cleanup.
 */
export abstract class RunnerStep<D extends RunnerStepDeps> {
  constructor(protected readonly deps: D) {}

  protected async probeSignals(): Promise<FlowSignal | null> {
    const url = await this.safePageUrl();
    const fromUrl = url === null ? null : signalFromPageUrl(url);
    if (fromUrl !== null) {
      return fromUrl;
    }
    try {
      if (await this.deps.driver.detectUnusualActivityBanner()) {
        return { signal: FlowSignalKind.UNUSUAL_ACTIVITY_BANNER };
      }
    } catch {
      // page gone or not readable: no banner evidence
    }
    return null;
  }

  protected async safePageUrl(): Promise<string | null> {
    try {
      return (await this.deps.pageUrl?.()) ?? null;
    } catch {
      return null;
    }
  }

  /** Where the step really ran: the tab's Project URL when it is on one, else what the runner knows. */
  protected async projectInUse(known: string | null): Promise<string | null> {
    const url = await this.safePageUrl();
    return url !== null && isFlowProjectUrl(url) ? url : known;
  }

  protected async cleanup(outputDir: string, shotId: string, images: readonly SavedImage[], manifest: ManifestStore): Promise<void> {
    const keep = images.map((image) => image.fileName);
    const others = (manifest.snapshot()?.shots ?? [])
      .filter((entry) => entry.shotId !== shotId)
      .flatMap((entry) => entry.files.map((file) => file.split("/").at(-1) ?? file));
    await removeStaleShotImages(outputDir, shotId, keep, others, this.deps.cleanupFs);
  }

  /** The stored Project of the key, never a tainted one (FR-10). */
  protected async projectUrlFor(projectKey: string): Promise<string | null> {
    const url = this.deps.projects.get(projectKey);
    if (url !== null && this.deps.taint.isTainted(url)) {
      await this.deps.projects.delete(projectKey).catch(() => undefined);
      return null;
    }
    return url;
  }

  protected async rememberProject(projectKey: string, projectUrl: string): Promise<void> {
    if (this.deps.taint.isTainted(projectUrl)) return;
    // A failed write only means a new Project next time (memory is already updated).
    await this.deps.projects.set(projectKey, projectUrl).catch(() => undefined);
  }

  protected async forgetTaintedProject(projectKey: string): Promise<void> {
    try {
      this.deps.driver.forgetProject(projectKey);
    } catch {
      // chip memory is also dropped by the guard's onTaint; the taint list still blocks the URL
    }
    const url = this.deps.projects.get(projectKey);
    if (url !== null && this.deps.taint.isTainted(url)) {
      await this.deps.projects.delete(projectKey).catch(() => undefined);
    }
  }
}

export class ShotRunner extends RunnerStep<ShotRunnerDeps> {
  async run(prepared: PreparedJob, manifest: ManifestStore, shot: FlowShotInput, index: number): Promise<ShotOutcome> {
    const { job, outputDir } = prepared;
    const { driver, observer, guard, events, clock } = this.deps;
    const shotId = shot.shotId;
    const startedAt = clock.now();
    const running = await manifest.updateShot(shotId, (entry) => ({ status: ShotStatus.RUNNING, attempts: entry.attempts + 1 }));
    events.emit("shot_started", { jobId: job.jobId, shotId, attempt: running.attempts, index, total: job.shots.length });

    const imagesPerShot = shot.imagesPerShot ?? job.defaults.imagesPerShot ?? MIN_IMAGES_PER_SHOT;
    const projectUrl = await this.projectUrlFor(job.projectKey);
    let usedProjectUrl = projectUrl;
    const contextNow = async (): Promise<GuardContext> => ({
      shotId,
      projectUrl: await this.projectInUse(usedProjectUrl),
      projectKey: job.projectKey,
      generationSubmitted: driver.generationSubmitted,
    });

    observer.beginScene();
    const collector = this.deps.createCollector({ shotId, imagesPerShot, outputDir, aspectRatio: frameSettings(job, shot, imagesPerShot).aspectRatio });
    const abort = new AbortController();
    let observed: GuardDecision | null = null;
    let judging: Promise<void> = Promise.resolve();
    const offRecords = observer.onRecords((records) => collector.accept(records));
    const offErrors = observer.onError((rpcError) => {
      judging = judging
        .then(async () => {
          if (observed !== null) return;
          // The observer only reports errors of requests sent after this shot's Send.
          const decision = await guard.handle(rpcError, { ...(await contextNow()), generationSubmitted: true });
          if (decision.action !== GuardAction.IGNORE) {
            observed = decision;
            abort.abort();
          }
        })
        .catch(() => undefined);
    });

    let failure: { error: unknown } | null = null;
    let result: CollectResult | null = null;
    try {
      const submitted = await driver.submitShot({
        projectKey: job.projectKey,
        projectUrl,
        settings: frameSettings(job, shot, imagesPerShot),
        referencePaths: prepared.references.get(shotId) ?? [],
        promptText: shot.promptText,
        // Recorded before chips and Send, so a pre-Send failure never leaks a new Project per retry (B1).
        onProjectOpened: async (opened) => {
          usedProjectUrl = opened;
          await this.rememberProject(job.projectKey, opened);
        },
      });
      this.deps.onSendAttempted(job.projectKey);
      usedProjectUrl = submitted.projectUrl;
      await this.rememberProject(job.projectKey, submitted.projectUrl);
      result = await collector.wait({ signal: abort.signal });
    } catch (error) {
      this.deps.onSendAttempted(job.projectKey);
      failure = { error };
    } finally {
      offRecords();
      offErrors();
    }
    await judging;

    const decision = await this.decide(observed, failure, result, contextNow);
    if (decision?.action === GuardAction.TRIP) {
      if (decision.taintedProjectUrl !== null) {
        await this.forgetTaintedProject(job.projectKey);
      }
      await manifest.updateShot(shotId, { status: ShotStatus.PENDING });
      return { kind: "paused", reason: reasonOf(decision) };
    }
    const images = result?.images ?? [];
    if (images.length > 0) {
      await this.cleanup(outputDir, shotId, images, manifest);
    }
    const durationMs = clock.now() - startedAt;
    const fields = imageFields(prepared.skuDir, images);
    if (decision === null) {
      await manifest.updateShot(shotId, { status: ShotStatus.COMPLETED, ...fields, durationMs });
      events.emit("shot_completed", { jobId: job.jobId, shotId, ...fields, durationMs });
      return { kind: "done" };
    }
    const error: ShotError = { code: decision.code, message_vi: decision.message_vi, action_vi: decision.action_vi };
    await manifest.updateShot(shotId, { status: ShotStatus.ERROR, error, ...fields, durationMs });
    events.emit("shot_failed", { jobId: job.jobId, shotId, ...error });
    return { kind: "done" };
  }

  /**
   * Null = success. A trip found by the observer stands. Every other failure first checks the page
   * for stronger signals (login page, unusual-activity banner), then lets the guard judge the cause.
   */
  private async decide(
    observed: GuardDecision | null,
    failure: { error: unknown } | null,
    result: CollectResult | null,
    contextNow: () => Promise<GuardContext>,
  ): Promise<GuardDecision | null> {
    if (observed?.action === GuardAction.TRIP) {
      return observed;
    }
    if (observed === null && failure === null && result?.status === CollectStatus.COMPLETE) {
      return null;
    }
    const signal = await this.probeSignals();
    if (signal !== null) {
      return this.deps.guard.handle(signal, await contextNow());
    }
    if (observed !== null) {
      return observed;
    }
    const cause = failure !== null ? failure.error : collectFailure(result);
    return this.deps.guard.handle(cause, await contextNow());
  }
}
