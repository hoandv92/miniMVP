/**
 * One Agent batch for the JobRunner (FLW-3, FLW-5 amended 2026-11-19; Flow spec 8.4): the batch's shots `running` →
 * `observer.beginScene({ agentMode: true })` → collector subscribed → `driver.submitBatch()` (the whole UI phase and
 * ONE Send inside the driver's mutex; the pre-Send baseline runs in `onReadyToSend`) → `collector.wait()` OUTSIDE the
 * mutex → per shot: image ⇒ `completed`; no image ⇒ `error`, or back to `pending` when the batch tripped the breaker.
 *
 * Never re-sends a batch, never switches to Direct Canvas (trap B1). A shot that got its image keeps it whatever
 * happens to the rest of the batch (trap B2). Every failure is decided by the one ErrorGuard (trap B3):
 * - a fatal RPC error during the wait aborts the collector; the guard's decision stands;
 * - the Agent chat's unusual-activity sentence is judged as the banner (trip, Project tainted);
 * - a generic chat failure, a timeout or an unmapped shot only fail the shots without image (no trip);
 * - a driver failure (before or at Send) fails the batch, unless the page shows a stronger signal (login, banner).
 * One line per batch goes to `agent_batches.jsonl` (mapping, extras, rejections; never an image URL).
 */
import { AgentCollectStatus, type AgentCollectResult, type AgentShotResult } from "./agent/collector.js";
import type { PlannedShot } from "./agent/batches.js";
import type { AgentShot } from "./agent/prompt.js";
import { FlowSignalKind, type GuardContext, type GuardDecision, GuardAction } from "./guard/error-guard.js";
import { promptStyleOf } from "./job/validate.js";
import { imageFields, type PreparedJob, reasonOf, RunnerStep, type RunnerStepDeps, type ShotOutcome, shotErrorOf } from "./runner-shot.js";
import type { FlowJobStore } from "./runner-store.js";
import { type AgentBatchLogEntry, type AgentCollectorFactory, FlowShotError } from "./runner-types.js";
import { type ManifestStore, type ShotError, ShotStatus } from "./store/manifest.js";

/** What the runner needs of the quota store (FMS): which model to start a batch on, and to record one that ran out. */
export interface QuotaChooser {
  chooseModel(preferred: string, fallback: string | undefined): { model: string; reason: string; earliest_until?: string };
  markExhausted(model: string, resetsInHours: number | null): Promise<Date>;
}

/** Vietnam and Cambodia share UTC+7: the reset time in the message is the operator's local time. */
const OPERATOR_TIME_ZONE = "Asia/Ho_Chi_Minh";
const QUOTA_REASON_ALL_EXHAUSTED = "all_exhausted";

function quotaExhaustedError(models: readonly string[], earliestUntil: string | undefined): ShotError {
  const names = models.filter((name) => name !== "").join(" và ");
  const when =
    earliestUntil === undefined
      ? ""
      : ` Sớm nhất đặt lại lúc ${new Date(earliestUntil).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit", timeZone: OPERATOR_TIME_ZONE })}.`;
  return {
    code: "FLOW_MODEL_QUOTA_EXHAUSTED",
    message_vi: `Flow báo ${names} đã hết hạn mức 24 giờ.${when}`,
    action_vi: "Gõ /retry sau giờ đó, hoặc đổi settings.flow_model / settings.flow_model_small sang model còn hạn mức. Việc này không tính vào cầu dao Flow.",
  };
}

export interface AgentBatchRunnerDeps extends RunnerStepDeps {
  createAgentCollector: AgentCollectorFactory;
  store: FlowJobStore;
  /** Absent: every batch uses `job.defaults.model`, as before FMS. */
  quota?: QuotaChooser;
}

const NOT_COLLECTED = "not_collected";
const BATCH_LABEL_SEPARATOR = "+";

const missingImageError = (shotId: string): FlowShotError =>
  new FlowShotError(
    "FLOW_SHOT_ABORTED",
    `Cảnh ${shotId} của lô Agent bị dừng khi đang chờ ảnh mà không rõ nguyên nhân.`,
    "Không tự gửi lại. Mở cửa sổ Chrome của module Flow xem khung chat Agent, rồi chạy lại cảnh này ở job sau.",
  );

export class AgentBatchRunner extends RunnerStep<AgentBatchRunnerDeps> {
  async run(
    prepared: PreparedJob,
    manifest: ManifestStore,
    batch: readonly PlannedShot[],
    batchIndex: number,
    options: { quotaRetried?: boolean } = {},
  ): Promise<ShotOutcome> {
    const { job, outputDir } = prepared;
    const { driver, observer, guard, events, clock } = this.deps;
    const first = batch[0];
    if (first === undefined) {
      return { kind: "done" };
    }
    const startedAt = clock.now();
    const shotIds = batch.map((shot) => shot.shotId);
    const preferredModel = job.defaults.model ?? "";
    const choice = this.deps.quota === undefined ? null : this.deps.quota.chooseModel(preferredModel, job.defaults.fallbackModel);
    const model = choice === null ? preferredModel : choice.model;
    const positions = new Map(job.shots.map((shot, index) => [shot.shotId, index]));
    for (const shotId of shotIds) {
      const running = await manifest.updateShot(shotId, (entry) => ({
        status: ShotStatus.RUNNING,
        attempts: entry.attempts + 1,
        ...(choice === null ? {} : { model: choice.model, modelReason: choice.reason }),
      }));
      events.emit("shot_started", { jobId: job.jobId, shotId, attempt: running.attempts, index: positions.get(shotId) ?? 0, total: job.shots.length });
    }

    const projectUrl = await this.projectUrlFor(job.projectKey);
    let usedProjectUrl = projectUrl;
    const label = shotIds.join(BATCH_LABEL_SEPARATOR);
    const contextNow = async (shotId: string = label): Promise<GuardContext> => ({
      shotId,
      projectUrl: await this.projectInUse(usedProjectUrl),
      projectKey: job.projectKey,
      generationSubmitted: driver.generationSubmitted,
    });

    const shots: AgentShot[] = batch.map((shot) => ({ shotId: shot.shotId, promptText: shot.promptText }));
    observer.beginScene({ agentMode: true });
    const collector = this.deps.createAgentCollector({
      shots,
      outputDir,
      aspectRatio: first.aspectRatio,
      ...(this.deps.quota === undefined ? {} : { model }),
    });
    const abort = new AbortController();
    let observed: GuardDecision | null = null;
    let judging: Promise<void> = Promise.resolve();
    const offRecords = observer.onRecords((records) => collector.accept(records));
    const offErrors = observer.onError((rpcError) => {
      judging = judging
        .then(async () => {
          if (observed !== null) return;
          // The observer only reports errors of requests sent after this batch's Send.
          const decision = await guard.handle(rpcError, { ...(await contextNow()), generationSubmitted: true });
          if (decision.action !== GuardAction.IGNORE) {
            observed = decision;
            abort.abort();
          }
        })
        .catch(() => undefined);
    });

    let failure: { error: unknown } | null = null;
    let result: AgentCollectResult | null = null;
    try {
      const submitted = await driver.submitBatch({
        projectKey: job.projectKey,
        projectUrl,
        // Batches never mix reference sets (agent/batches.ts), so the first shot's list is the batch's union.
        references: first.references,
        settings: { aspectRatio: first.aspectRatio, model },
        shots,
        promptStyle: promptStyleOf(job),
        // Recorded before chips and Send, so a pre-Send failure never leaks a new Project per retry (B1).
        onProjectOpened: async (opened) => {
          usedProjectUrl = opened;
          await this.rememberProject(job.projectKey, opened);
        },
        ...(collector.onReadyToSend === undefined ? {} : { onReadyToSend: () => collector.onReadyToSend?.() }),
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

    const decision = await this.decide(observed, failure, result, () => contextNow());
    const tripped = decision?.action === GuardAction.TRIP;
    if (tripped && decision.taintedProjectUrl !== null) {
      await this.forgetTaintedProject(job.projectKey);
    }
    const durationMs = clock.now() - startedAt;
    await this.log({ jobId: job.jobId, batchIndex, shotIds, result, decision, durationMs });

    // FMS-5/6: Flow said the model is out of quota. Record it; resend what is missing ONCE on the other model when one has quota.
    let quotaError: ShotError | null = null;
    let resend = false;
    if (result?.status === AgentCollectStatus.QUOTA_EXHAUSTED && decision === null && this.deps.quota !== undefined) {
      await this.deps.quota.markExhausted(model, result.quota?.resets_in_hours ?? null);
      const next = this.deps.quota.chooseModel(preferredModel, job.defaults.fallbackModel);
      resend = options.quotaRetried !== true && next.reason !== QUOTA_REASON_ALL_EXHAUSTED && next.model !== model;
      if (!resend) {
        quotaError = quotaExhaustedError([preferredModel, job.defaults.fallbackModel ?? ""], next.earliest_until);
      }
    }

    const toResend: PlannedShot[] = [];
    const byShot = new Map((result?.shots ?? []).map((entry) => [entry.shotId, entry]));
    for (const shotId of shotIds) {
      const entry = byShot.get(shotId);
      const image = entry?.image ?? null;
      if (image !== null) {
        await this.cleanup(outputDir, shotId, [image], manifest);
        const fields = imageFields(prepared.skuDir, [image]);
        await manifest.updateShot(shotId, { status: ShotStatus.COMPLETED, ...fields, durationMs });
        events.emit("shot_completed", { jobId: job.jobId, shotId, ...fields, durationMs });
        continue;
      }
      if (tripped) {
        await manifest.updateShot(shotId, { status: ShotStatus.PENDING });
        continue;
      }
      if (resend) {
        const planned = batch.find((shot) => shot.shotId === shotId);
        if (planned !== undefined) {
          await manifest.updateShot(shotId, { status: ShotStatus.PENDING });
          toResend.push(planned);
          continue;
        }
      }
      const error = quotaError ?? (decision !== null ? shotErrorOf(decision) : await this.shotError(shotId, entry, contextNow));
      await manifest.updateShot(shotId, { status: ShotStatus.ERROR, error, durationMs });
      events.emit("shot_failed", { jobId: job.jobId, shotId, ...error });
    }
    if (!tripped && toResend.length > 0) {
      return this.run(prepared, manifest, toResend, batchIndex, { quotaRetried: true });
    }
    return tripped ? { kind: "paused", reason: reasonOf(decision) } : { kind: "done" };
  }

  /**
   * The decision for the whole batch, or null when each shot stands on its own (complete, partial, timeout, generic
   * chat failure). A trip found by the observer stands; the unusual-activity chat sentence counts as the banner; any
   * other failure first checks the page for stronger signals (login page, banner).
   */
  private async decide(
    observed: GuardDecision | null,
    failure: { error: unknown } | null,
    result: AgentCollectResult | null,
    contextNow: () => Promise<GuardContext>,
  ): Promise<GuardDecision | null> {
    const { guard } = this.deps;
    if (observed?.action === GuardAction.TRIP) {
      return observed;
    }
    if (observed === null && failure === null && result?.status === AgentCollectStatus.COMPLETE) {
      return null;
    }
    if (result?.status === AgentCollectStatus.UNUSUAL_ACTIVITY) {
      return guard.handle({ signal: FlowSignalKind.UNUSUAL_ACTIVITY_BANNER }, await contextNow());
    }
    const signal = await this.probeSignals();
    if (signal !== null) {
      return guard.handle(signal, await contextNow());
    }
    if (observed !== null) {
      return observed;
    }
    if (failure !== null) {
      return guard.handle(failure.error, await contextNow());
    }
    return null;
  }

  /** The collector's own error for a shot without image, judged by the guard like every failure (B3). */
  private async shotError(shotId: string, entry: AgentShotResult | undefined, contextNow: (shotId: string) => Promise<GuardContext>): Promise<ShotError> {
    const cause = entry?.error ? new FlowShotError(entry.error.code, entry.error.message_vi, entry.error.action_vi) : missingImageError(shotId);
    return shotErrorOf(await this.deps.guard.handle(cause, await contextNow(shotId)));
  }

  /** `batch_finished` event and one line in `agent_batches.jsonl`. A failed write never fails the batch. */
  private async log(input: {
    jobId: string;
    batchIndex: number;
    shotIds: string[];
    result: AgentCollectResult | null;
    decision: GuardDecision | null;
    durationMs: number;
  }): Promise<void> {
    const { result } = input;
    const entry: AgentBatchLogEntry = {
      at: new Date(this.deps.clock.now()).toISOString(),
      jobId: input.jobId,
      batchIndex: input.batchIndex,
      shotIds: input.shotIds,
      status: result?.status ?? NOT_COLLECTED,
      decisionCode: input.decision?.code ?? null,
      mapping: (result?.shots ?? []).map((shot) => ({
        shotId: shot.shotId,
        method: shot.method,
        score: shot.score,
        mediaId: shot.image?.flowMediaId ?? null,
      })),
      extras: result?.extras ?? [],
      rejections: result?.rejections ?? [],
      seeAllClicks: result?.seeAllClicks ?? 0,
      durationMs: input.durationMs,
    };
    this.deps.events.emit("batch_finished", entry);
    await this.deps.store.appendAgentBatchLog(entry).catch(() => undefined);
  }
}
