/**
 * NetworkObserver: passive reader of Flow's `batchexecute` traffic (Flow spec 2.2, 5, 7.6, 9.2).
 *
 * It only listens to `request` / `response` / `requestfailed` events of the one Flow tab and
 * never sends anything. Decoding is delegated to the pure modules (`envelope`, `records`, `errors`).
 *
 * What it provides to the driver, collector and guard:
 * - `pendingUploads()`: in-flight `maseQ` uploads, for `FlowPageDriver` hooks.pendingUploads.
 * - `uploadMark()` / `uploadsCompletedSince(mark)`: did a `maseQ` that started after the mark return (B2)?
 * - `uploadedMediaIds`, `preExistingMediaIds`, `preExistingImageKeys`, `exclusions()`: what
 *   existed before Send (uploads, Project history), for the collector's ClaimRegistry.
 * - `onRecords`: image records from `ogiZ0b` frames after Send only (never `as29s` or `Zzl0ze`, trap B11). In an
 *   Agent scene (`beginScene({ agentMode: true })`) also the `as29s` / `bOKtO` records that carry a prompt or a seed
 *   and did not exist before Send (FLW-1 amended 2026-11-19).
 * - `onError` / `fatalError`: classified RPC errors after Send; errors before Send are ignored.
 *
 * Send moment: a response is judged by the state at the moment its REQUEST left (scene and
 * `generationSubmitted`), falling back to the moment the response arrived when the request
 * was never seen. A response whose request belongs to an earlier scene is dropped, so a late
 * result of a timed-out shot can never be taken by the next shot.
 *
 * The response handler never throws: unreadable bodies, garbage and broken event objects are ignored.
 */
import type { Page } from "playwright-core";
import type { Exclusions } from "../images/claims.js";
import { extractImageKey, normalizeImageUrl } from "../images/url.js";
import { parseEnvelope } from "./envelope.js";
import { classifyEnvelopeErrors, type RpcErrorResult } from "./errors.js";
import {
  extractAgentImageRecords,
  extractImageRecords,
  extractMediaIds,
  extractProjectHistory,
  type ImageRecord,
  RpcId,
} from "./records.js";

/** Path fragment of every batchexecute endpoint (spec 5.1). */
export const BATCH_EXECUTE_PATH = "/data/batchexecute";
/** Hosts Flow serves batchexecute from; subdomains are accepted. */
export const FLOW_RPC_HOSTS: readonly string[] = ["flow.google.com", "labs.google"];
const RPC_IDS_PARAM = "rpcids";
const RPC_IDS_SEPARATOR = ",";

/** Shared Send flag. `FlowPageDriver` satisfies it, so pass the driver itself to share one flag (trap B9). */
export interface SubmissionFlag {
  generationSubmitted: boolean;
}

export interface ObservableRequest {
  url(): string;
}

export interface ObservableResponse {
  url(): string;
  request(): ObservableRequest;
  text(): Promise<string>;
}

/** The subset of Playwright's `Page` this module uses; a fake implements it in tests. */
export interface ObservablePage {
  on(event: "request", listener: (request: ObservableRequest) => void): unknown;
  on(event: "requestfailed", listener: (request: ObservableRequest) => void): unknown;
  on(event: "response", listener: (response: ObservableResponse) => void): unknown;
  off(event: "request", listener: (request: ObservableRequest) => void): unknown;
  off(event: "requestfailed", listener: (request: ObservableRequest) => void): unknown;
  off(event: "response", listener: (response: ObservableResponse) => void): unknown;
}

export interface NetworkObserverOptions {
  /** Shared Send flag; defaults to a private one. Pass the `FlowPageDriver` to share its flag. */
  flag?: SubmissionFlag;
  /** Before Send, read Project history (`Zzl0ze`, plus `as29s` media-by-id records if seen) into the exclusion set. Default `true`. */
  includeHistory?: boolean;
  /** Called when a subscriber throws or an unexpected internal failure is swallowed. */
  onInternalError?: (error: unknown) => void;
  /**
   * Scene mode at creation (default Direct Canvas). `PageBoundObserver` passes the current scene's mode when it binds a
   * new tab, so an Agent batch begun before the bind keeps reading Agent results (gate Task 18 run 1).
   */
  agentMode?: boolean;
}

export interface SceneOptions {
  /**
   * Agent batch (FLW-1/3 amended 2026-11-19): after Send, results come from `as29s` / `bOKtO` (prompt or seed
   * required, nothing that existed before Send); before Send, Agent records also join the exclusion set.
   */
  agentMode?: boolean;
}

interface RequestStamp {
  scene: number;
  submitted: boolean;
}

/** True for `…/data/batchexecute` URLs on Flow's hosts (spec 5.1). Never throws. */
export function isBatchExecuteUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "https:" || !parsed.pathname.includes(BATCH_EXECUTE_PATH)) {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  return FLOW_RPC_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

/** The `rpcids` query parameter as a list; empty when absent or unparsable. */
export function rpcIdsOf(url: string): string[] {
  try {
    const value = new URL(url).searchParams.get(RPC_IDS_PARAM);
    return value === null ? [] : value.split(RPC_IDS_SEPARATOR).map((id) => id.trim()).filter((id) => id !== "");
  } catch {
    return [];
  }
}

function safeUrl(target: { url(): string } | null | undefined): string | null {
  try {
    const url = target?.url();
    return typeof url === "string" ? url : null;
  } catch {
    return null;
  }
}

/** Claim-registry key of a record's image (`=s0` normalized URL), or null. */
function imageKeyOf(record: ImageRecord): string | null {
  return extractImageKey(normalizeImageUrl(record.url));
}

function safeRequestOf(response: ObservableResponse): ObservableRequest | null {
  try {
    return response.request() ?? null;
  } catch {
    return null;
  }
}

export class NetworkObserver {
  private readonly flag: SubmissionFlag;
  private readonly includeHistory: boolean;
  private readonly onInternalError: (error: unknown) => void;

  /** In-flight `maseQ` requests with their start number (1, 2, …). */
  private readonly pendingUploadRequests = new Map<ObservableRequest, number>();
  private readonly completedUploadSequences: number[] = [];
  private uploadsStarted = 0;
  private readonly requestStamps = new WeakMap<ObservableRequest, RequestStamp>();
  private readonly inFlight = new Set<Promise<void>>();
  private readonly recordListeners = new Set<(records: ImageRecord[]) => void>();
  private readonly errorListeners = new Set<(error: RpcErrorResult) => void>();

  private readonly uploaded = new Set<string>();
  private readonly preExistingIds = new Set<string>();
  private readonly preExistingKeys = new Set<string>();

  private scene = 0;
  private agentScene = false;
  private fatal: RpcErrorResult | null = null;
  private disposed = false;

  constructor(
    private readonly page: ObservablePage,
    options: NetworkObserverOptions = {},
  ) {
    this.flag = options.flag ?? { generationSubmitted: false };
    this.includeHistory = options.includeHistory ?? true;
    this.onInternalError = options.onInternalError ?? (() => undefined);
    this.agentScene = options.agentMode === true;
    page.on("request", this.handleRequest);
    page.on("requestfailed", this.handleRequestFailed);
    page.on("response", this.handleResponse);
  }

  get generationSubmitted(): boolean {
    return this.flag.generationSubmitted === true;
  }

  /** First fatal RPC error since the current scene's Send, or `null`. */
  get fatalError(): RpcErrorResult | null {
    return this.fatal;
  }

  get uploadedMediaIds(): ReadonlySet<string> {
    return this.uploaded;
  }

  /** Uploaded references plus everything seen in Project history before Send. */
  get preExistingMediaIds(): ReadonlySet<string> {
    return this.preExistingIds;
  }

  /** Image keys (`extractImageKey` of the `=s0` URL) of history seen before Send. */
  get preExistingImageKeys(): ReadonlySet<string> {
    return this.preExistingKeys;
  }

  /** Snapshot for `ClaimRegistry.exclude` (collector option `exclusions`). */
  exclusions(): { mediaIds: string[]; imageKeys: string[] } {
    return { mediaIds: [...this.preExistingIds], imageKeys: [...this.preExistingKeys] } satisfies Exclusions;
  }

  /** In-flight `maseQ` upload requests whose response body is not processed yet. */
  pendingUploads(): number {
    return this.pendingUploadRequests.size;
  }

  /**
   * Number of `maseQ` requests seen so far (monotonic). Take it right before setting a file: every upload that
   * starts afterwards gets a higher number (B2).
   */
  uploadMark(): number {
    return this.uploadsStarted;
  }

  /** `maseQ` uploads numbered above `mark` whose response body has been processed. Failed requests never count. */
  uploadsCompletedSince(mark: number): number {
    let completed = 0;
    for (const sequence of this.completedUploadSequences) {
      if (sequence > mark) {
        completed += 1;
      }
    }
    return completed;
  }

  /** True while the current scene is an Agent batch (set by `beginScene({ agentMode: true })`). */
  get agentMode(): boolean {
    return this.agentScene;
  }

  /**
   * Starts a new shot (Direct Canvas) or Agent batch: clears the Send flag and the fatal error; older responses become
   * stale. The mode holds for this scene only; a plain `beginScene()` is Direct Canvas.
   */
  beginScene(options: SceneOptions = {}): void {
    this.scene += 1;
    this.agentScene = options?.agentMode === true;
    this.flag.generationSubmitted = false;
    this.fatal = null;
  }

  /** Call right BEFORE the Send click (driver hooks.onBeforeSend, trap B9). Idempotent. */
  markSubmitted(): void {
    if (!this.flag.generationSubmitted) {
      this.fatal = null;
    }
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

  /** Resolves when every response body seen so far has been processed. */
  async whenIdle(): Promise<void> {
    while (this.inFlight.size > 0) {
      await Promise.all([...this.inFlight]);
    }
  }

  /** Detaches from the page and drops listeners. Safe to call twice. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.safely(() => this.page.off("request", this.handleRequest));
    this.safely(() => this.page.off("requestfailed", this.handleRequestFailed));
    this.safely(() => this.page.off("response", this.handleResponse));
    this.pendingUploadRequests.clear();
    this.recordListeners.clear();
    this.errorListeners.clear();
  }

  private readonly handleRequest = (request: ObservableRequest): void => {
    this.safely(() => {
      const url = safeUrl(request);
      if (this.disposed || request == null || url === null || !isBatchExecuteUrl(url)) {
        return;
      }
      this.requestStamps.set(request, { scene: this.scene, submitted: this.generationSubmitted });
      if (rpcIdsOf(url).includes(RpcId.UPLOAD)) {
        this.uploadsStarted += 1;
        this.pendingUploadRequests.set(request, this.uploadsStarted);
      }
    });
  };

  private readonly handleRequestFailed = (request: ObservableRequest): void => {
    this.safely(() => {
      if (request != null) {
        this.pendingUploadRequests.delete(request);
      }
    });
  };

  private readonly handleResponse = (response: ObservableResponse): void => {
    this.safely(() => {
      const url = safeUrl(response);
      if (this.disposed || response == null || url === null || !isBatchExecuteUrl(url)) {
        return;
      }
      const request = safeRequestOf(response);
      const stamp = (request !== null ? this.requestStamps.get(request) : undefined) ?? {
        scene: this.scene,
        submitted: this.generationSubmitted,
      };
      const task = this.process(response, stamp)
        .catch((error: unknown) => this.report(error))
        .finally(() => {
          const sequence = request !== null ? this.pendingUploadRequests.get(request) : undefined;
          if (request !== null && sequence !== undefined) {
            this.pendingUploadRequests.delete(request);
            this.completedUploadSequences.push(sequence);
          }
          this.inFlight.delete(task);
        });
      this.inFlight.add(task);
    });
  };

  private async process(response: ObservableResponse, stamp: RequestStamp): Promise<void> {
    let text: string;
    try {
      text = await response.text();
    } catch {
      return; // body gone (navigation, redirect, evicted): nothing to read
    }
    if (this.disposed || typeof text !== "string") {
      return;
    }
    const frames = parseEnvelope(text);
    if (frames.length === 0) {
      return;
    }
    // Uploads count as pre-existing whatever the moment: a reference is never a result.
    for (const id of extractMediaIds(frames)) {
      this.uploaded.add(id);
      this.preExistingIds.add(id);
    }
    if (!stamp.submitted) {
      this.collectHistory(frames);
      return; // errors before Send are history noise (spec 5.5)
    }
    if (stamp.scene !== this.scene) {
      return; // belongs to an earlier shot
    }
    const records = this.agentScene ? this.agentResults(frames) : extractImageRecords(frames);
    if (records.length > 0) {
      this.emit(this.recordListeners, records);
    }
    const summary = classifyEnvelopeErrors(frames, { generationSubmitted: true });
    const errors = summary.fatal === null ? summary.nonFatal : [summary.fatal, ...summary.nonFatal];
    if (summary.fatal !== null && this.fatal === null) {
      this.fatal = summary.fatal;
    }
    for (const error of errors) {
      this.emit(this.errorListeners, error);
    }
  }

  /** Before Send: every image the page shows us (history or not) is pre-existing. */
  private collectHistory(frames: ReturnType<typeof parseEnvelope>): void {
    if (this.includeHistory) {
      // The real Flow lists Project history in `Zzl0ze` (assumption 30, spec 5.3).
      const history = extractProjectHistory(frames);
      for (const id of history.mediaIds) {
        this.preExistingIds.add(id);
      }
      for (const url of history.urls) {
        const key = extractImageKey(normalizeImageUrl(url));
        if (key !== null) {
          this.preExistingKeys.add(key);
        }
      }
    }
    const seen = extractImageRecords(frames, { includeHistory: this.includeHistory });
    if (this.agentScene) {
      // A previous batch's images may still be listed by the Agent before this batch's Send.
      seen.push(...extractAgentImageRecords(frames));
    }
    for (const record of seen) {
      this.preExistingIds.add(record.mediaId);
      const key = imageKeyOf(record);
      if (key !== null) {
        this.preExistingKeys.add(key);
      }
    }
  }

  /** Agent results after Send: Agent records minus anything that existed before Send. */
  private agentResults(frames: ReturnType<typeof parseEnvelope>): ImageRecord[] {
    return extractAgentImageRecords(frames).filter((record) => {
      const key = imageKeyOf(record);
      return !this.preExistingIds.has(record.mediaId) && (key === null || !this.preExistingKeys.has(key));
    });
  }

  private emit<T>(listeners: ReadonlySet<(value: T) => void>, value: T): void {
    for (const listener of [...listeners]) {
      this.safely(() => listener(value));
    }
  }

  private safely(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.report(error);
    }
  }

  private report(error: unknown): void {
    try {
      this.onInternalError(error);
    } catch {
      // the error reporter itself failed; nothing left to tell
    }
  }
}

/** Production wiring over the real Flow tab. Typechecks that Playwright's `Page` fits `ObservablePage`. */
export function createNetworkObserver(page: Page, options: NetworkObserverOptions = {}): NetworkObserver {
  return new NetworkObserver(page, options);
}
