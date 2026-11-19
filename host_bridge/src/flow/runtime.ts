/**
 * Production wiring of the Flow module (P1 Task 10). Building the runtime reads the state files
 * (breaker, taint, queue, jobs) and recovers jobs cut off by a restart, but never starts Chrome:
 * Chrome starts on the first `session.getPage()`, i.e. when a job runs or /flow/open-login is called.
 *
 * The NetworkObserver is bound to one tab. `PageBoundObserver` re-creates it whenever
 * `session.getPage()` hands out a different tab (Chrome restarted, tab closed and reopened), and
 * keeps the runner's subscriptions across the switch. `restartBrowser` (Project-key switch) closes and restarts
 * Chrome through `session.restart()`; the next page hand-out re-binds the observer and the driver drops its
 * chip and settings memory because the tab is a different object.
 *
 * Agent jobs (FLW-3, FLW-7) use the same driver, observer, guard and claims; `agentCollectorFactory` adds, per batch,
 * the AgentPageWatch (pre-Send baseline, chat check) and the "See all" clicks.
 */
import { existsSync } from "node:fs";
import type { Page } from "playwright-core";
import { createFlowSession, type FlowSession } from "./browser/session.js";
import { createFlowPageDriver } from "./driver/page-driver.js";
import { FlowUpscaleDriver } from "./driver/upscale.js";
import { flowUploadsDir } from "./driver/staging.js";
import { breakerFilePath, CircuitBreaker } from "./guard/breaker.js";
import { ErrorGuard } from "./guard/error-guard.js";
import type { StateWarning } from "./guard/state-file.js";
import { TaintStore, taintFilePath } from "./guard/taint.js";
import { AgentBatchCollector } from "./agent/collector.js";
import { AgentPageWatch, type WatchPage } from "./driver/agent-watch.js";
import { ClaimRegistry, type Exclusions } from "./images/claims.js";
import { contextDownloader, ImageCollector, type ImageDownloader } from "./images/collector.js";
import type { RpcErrorResult } from "./network/errors.js";
import { createNetworkObserver, type NetworkObserver, type NetworkObserverOptions, type ObservablePage, type SubmissionFlag } from "./network/observer.js";
import type { ImageRecord } from "./network/records.js";
import { FlowQueue } from "./queue.js";
import { JobRunner } from "./runner.js";
import type { AgentCollectorFactory, RunnerObserver } from "./runner-types.js";
import { FlowUpscaler } from "./upscale/service.js";

/** The observer surface the runner, driver hooks and collectors use. */
export interface BoundObserver extends RunnerObserver {
  markSubmitted(): void;
  pendingUploads(): number;
  uploadMark(): number;
  uploadsCompletedSince(mark: number): number;
  exclusions(): Exclusions;
}

type ObserverFactory<P extends ObservablePage> = (page: P, options: NetworkObserverOptions) => NetworkObserver;

/**
 * One logical observer over whichever tab is current. Listeners registered on it survive a tab
 * switch; the old tab's observer is disposed so a dead tab can never feed records into a shot.
 */
export class PageBoundObserver<P extends ObservablePage = ObservablePage> implements BoundObserver {
  private current: { page: P; observer: NetworkObserver; unsubscribe: () => void } | null = null;
  /** Mode of the current scene, handed to every observer created by a later bind. */
  private agentScene = false;
  private readonly recordListeners = new Set<(records: ImageRecord[]) => void>();
  private readonly errorListeners = new Set<(error: RpcErrorResult) => void>();
  /** Uploads counted by observers of earlier tabs, so the upload mark stays monotonic across a tab switch. */
  private uploadMarkBase = 0;

  constructor(
    private readonly flag: SubmissionFlag,
    private readonly create: ObserverFactory<P>,
    private readonly onInternalError: (error: unknown) => void = () => undefined,
  ) {}

  /** Attaches to `page` unless already attached to it. */
  bind(page: P): void {
    if (this.current?.page === page) {
      return;
    }
    this.current?.unsubscribe();
    this.uploadMarkBase += this.current?.observer.uploadMark() ?? 0;
    this.current?.observer.dispose();
    // The scene mode carries over: a batch may begin before its tab is bound (first job, Chrome restart).
    const observer = this.create(page, { flag: this.flag, onInternalError: this.onInternalError, agentMode: this.agentScene });
    const offRecords = observer.onRecords((records) => this.fan(this.recordListeners, records));
    const offErrors = observer.onError((error) => this.fan(this.errorListeners, error));
    this.current = {
      page,
      observer,
      unsubscribe: () => {
        offRecords();
        offErrors();
      },
    };
  }

  /** The tab the observer listens to, or null before the first bind. */
  page(): P | null {
    return this.current?.page ?? null;
  }

  beginScene(options?: { agentMode?: boolean }): void {
    this.agentScene = options?.agentMode === true;
    if (this.current) {
      this.current.observer.beginScene(options);
    } else {
      this.flag.generationSubmitted = false;
    }
  }

  markSubmitted(): void {
    if (this.current) {
      this.current.observer.markSubmitted();
    } else {
      this.flag.generationSubmitted = true;
    }
  }

  pendingUploads(): number {
    return this.current?.observer.pendingUploads() ?? 0;
  }

  uploadMark(): number {
    return this.uploadMarkBase + (this.current?.observer.uploadMark() ?? 0);
  }

  /** A mark taken on an earlier tab counts every upload of the current tab (they all started after it). */
  uploadsCompletedSince(mark: number): number {
    return this.current?.observer.uploadsCompletedSince(mark - this.uploadMarkBase) ?? 0;
  }

  exclusions(): Exclusions {
    return this.current?.observer.exclusions() ?? { mediaIds: [], imageKeys: [] };
  }

  onRecords(listener: (records: ImageRecord[]) => void): () => void {
    this.recordListeners.add(listener);
    return () => this.recordListeners.delete(listener);
  }

  onError(listener: (error: RpcErrorResult) => void): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  dispose(): void {
    this.current?.unsubscribe();
    this.current?.observer.dispose();
    this.current = null;
  }

  private fan<T>(listeners: Set<(value: T) => void>, value: T): void {
    for (const listener of [...listeners]) {
      try {
        listener(value);
      } catch (error) {
        this.onInternalError(error);
      }
    }
  }
}

/** Every tab hand-out goes through here, so the observer always listens to the tab in use. */
export function boundPageSource<P extends ObservablePage>(session: { getPage(): Promise<P> }, bound: PageBoundObserver<P>): () => Promise<P> {
  return async () => {
    const page = await session.getPage();
    bound.bind(page);
    return page;
  };
}

export interface AgentCollectorWiring {
  /** One per process, shared with the Direct Canvas collectors: no two shots ever take the same image. */
  claims: ClaimRegistry;
  driver: { readonly generationSubmitted: boolean; clickSeeAll(): Promise<boolean> };
  observer: { exclusions(): Exclusions };
  /** The tab in use (re-binds the observer when it changed). */
  getPage: () => Promise<WatchPage>;
  download: ImageDownloader;
}

/**
 * The runner's `createAgentCollector` (Task 15 recipe): per batch, an AgentPageWatch takes the pre-Send DOM baseline in
 * `onReadyToSend` and reads the Agent chat on every poll; its baseline image keys join the observer's exclusions; "See
 * all" goes through the driver (capped per batch).
 */
export function agentCollectorFactory(wiring: AgentCollectorWiring): AgentCollectorFactory {
  return (spec) => {
    const watch = new AgentPageWatch(wiring.getPage);
    const collector = new AgentBatchCollector({
      ...spec,
      claims: wiring.claims,
      isSubmitted: () => wiring.driver.generationSubmitted,
      download: wiring.download,
      exclusions: () => {
        const observed = wiring.observer.exclusions();
        return { mediaIds: observed.mediaIds, imageKeys: [...(observed.imageKeys ?? []), ...watch.baselineImageKeys()] };
      },
      seeAll: () => wiring.driver.clickSeeAll(),
      checkChat: () => watch.checkChat(),
    });
    return {
      accept: (records) => collector.accept(records),
      wait: (options) => collector.wait(options),
      onReadyToSend: () => watch.captureBaseline(),
    };
  };
}

/** The runner's `restartBrowser` hook: a full close and a clean start of the module's Chrome. */
export function browserRestarter(session: { restart(): Promise<unknown> }): () => Promise<void> {
  return async () => {
    await session.restart();
  };
}

export interface FlowRuntimeOptions {
  dataRoot: string;
  chromeProfileDir: string;
  chromeCdpPort: number;
  skuPattern?: RegExp;
}

export interface FlowRuntime {
  session: FlowSession<Page>;
  queue: FlowQueue;
  /** 2K upscale of approved images (FLW-8), on the queue's single lane and the driver's UI lock. */
  upscaler: FlowUpscaler;
  /** Everything the state files reported while loading (corrupt copies kept aside, …). */
  warnings(): StateWarning[];
}

/** Builds and starts the real Flow module. Reads state files only; Chrome is not touched. */
export async function createFlowRuntime(options: FlowRuntimeOptions): Promise<FlowRuntime> {
  const { dataRoot } = options;
  const breaker = new CircuitBreaker(breakerFilePath(dataRoot));
  await breaker.load();
  const taint = new TaintStore(taintFilePath(dataRoot));
  await taint.load();

  const session = createFlowSession({ profileDir: options.chromeProfileDir, cdpPort: options.chromeCdpPort, isTainted: taint.isTainted });
  // The closures run only during a job, after `bound` exists.
  const currentPage = (): Promise<Page> => boundPageSource(session, bound)();
  const driver = createFlowPageDriver(currentPage, flowUploadsDir(dataRoot), {
    isTainted: taint.isTainted,
    hooks: {
      onBeforeSend: () => bound.markSubmitted(),
      pendingUploads: () => bound.pendingUploads(),
      uploadMark: () => bound.uploadMark(),
      uploadsCompletedSince: (mark) => bound.uploadsCompletedSince(mark),
    },
  });
  // The driver and the observer share one Send flag (trap B9): the driver object is the flag.
  const bound = new PageBoundObserver<Page>(driver, (page, observerOptions) => createNetworkObserver(page, observerOptions));

  const guard = new ErrorGuard({
    breaker,
    taint,
    onTaint: (event) => {
      if (event.projectKey) driver.forgetProject(event.projectKey);
    },
  });
  const claims = new ClaimRegistry(); // one per process: no two shots ever take the same image
  // Resolved per download, so a reopened tab's request context is used.
  const download: ImageDownloader = async (url) => contextDownloader((await currentPage()).context().request)(url);
  const runner = new JobRunner({
    dataRoot,
    fileExists: existsSync,
    skuPattern: options.skuPattern,
    driver,
    observer: bound,
    guard,
    breaker,
    taint,
    restartBrowser: browserRestarter(session),
    createCollector: (spec) =>
      new ImageCollector({
        ...spec,
        claims,
        isSubmitted: () => driver.generationSubmitted,
        exclusions: () => bound.exclusions(),
        download,
      }),
    createAgentCollector: agentCollectorFactory({ claims, driver, observer: bound, getPage: currentPage, download }),
    // Only the tab already in use: reading a URL must never launch Chrome.
    pageUrl: async () => {
      const page = bound.page();
      return page === null || page.isClosed() ? null : page.url();
    },
  });
  const queue = new FlowQueue({ dataRoot, runner, breaker });
  await queue.start();
  // Same tab and UI lock as the shots; the queue's exclusive lane keeps jobs out while an upscale runs.
  const upscaleDriver = new FlowUpscaleDriver({
    getPage: currentPage,
    withUiLock: (work) => driver.withUiLock(work),
    isTainted: taint.isTainted,
    onNavigated: () => driver.invalidateUiMemory(),
  });
  const upscaler = new FlowUpscaler({ dataRoot, skuPattern: options.skuPattern, lane: queue, driver: upscaleDriver, isTainted: taint.isTainted, guard });

  return {
    session,
    queue,
    upscaler,
    warnings: () => [...breaker.warnings(), ...taint.warnings(), ...queue.warnings()],
  };
}
