/**
 * Agent Batch EXPERIMENT on the real Flow (spec 8): several shots in ONE Send per batch. Not production: host_bridge
 * never calls this. It reuses the module's session, driver (Project, Settings, chips, paste, Send), network decoding,
 * claims and image checks, and adds only the Agent steps (Agent Mode chip, batch prompt, ≤150 s wait, mapping).
 *
 * Run from the repo root:
 *   npx --prefix host_bridge tsx host_bridge/scripts/flow-agent-trial.ts <spec.json> [--ack-paused]
 *
 * Safety:
 * - At most one Send per batch and MAX_SENDS_PER_RUN per run; no watchdog re-send (spec 8.4 step 7 is NOT done).
 * - A batch on another Project key than the previous batch first restarts the module's Chrome (FlowSession.restart(),
 *   like the runner on a Project switch); the observer and tap are rebuilt on the new tab. A failed restart stops the run.
 * - The run stops after the first batch that did not save every image; the next batch never starts.
 * - "Unusual activity" in any frame (batchexecute or StreamChat), a fatal unusual RPC error or a new DOM banner stops
 *   the run at once; the next batch never starts.
 * - Refuses to run while host_bridge `/health` says `paused`, unless `--ack-paused` records that Bắp Đại Ca decided
 *   to run this test anyway. It never calls /flow/resume: resuming would also continue the paused job in host_bridge
 *   (extra Sends) and let host_bridge drive the same tab during the test.
 * - Reads the repo `.env` inside this process (config only); never prints it. Does not write projects.json.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Request, Response } from "playwright-core";
import { ConfigError, type Config, loadConfig } from "../src/config.js";
import { resolveSkuPath } from "../src/files/paths.js";
import { findProfileBrowserPids, listChromeProcesses } from "../src/flow/browser/processes.js";
import { createFlowSession } from "../src/flow/browser/session.js";
import { createFlowPageDriver, type FlowPageDriver } from "../src/flow/driver/page-driver.js";
import { FLOW_PATTERNS, FLOW_SELECTORS, FLOW_TEXT } from "../src/flow/driver/selectors.js";
import { flowUploadsDir } from "../src/flow/driver/staging.js";
import { BACKSPACE_KEY, PASTE_SETTLE_MS, SELECT_ALL_KEY, UI_CONTROL_TIMEOUT_MS, UiActions } from "../src/flow/driver/ui.js";
import { TaintStore, taintFilePath } from "../src/flow/guard/taint.js";
import { ClaimRegistry } from "../src/flow/images/claims.js";
import { contextDownloader, MIN_IMAGE_BYTES, MIN_LONG_SIDE_PX, readImageSize, THUMBNAIL_MAX_LONG_SIDE_PX } from "../src/flow/images/collector.js";
import { extractImageKey, normalizeImageUrl } from "../src/flow/images/url.js";
import { parseEnvelope } from "../src/flow/network/envelope.js";
import { RpcErrorKind } from "../src/flow/network/errors.js";
import { createNetworkObserver, isBatchExecuteUrl, type NetworkObserver, rpcIdsOf } from "../src/flow/network/observer.js";
import { extractImageRecords } from "../src/flow/network/records.js";
import { writeFileAtomic } from "../src/flow/store/manifest.js";
import { jitter, sleep } from "../src/flow/timing.js";
import {
  AGENT_POLL_MS,
  AGENT_WAIT_TIMEOUT_MS,
  type AgentBatchSpec,
  AgentTrialError,
  type AgentTrialSpec,
  batchReferences,
  buildAgentBatchPrompt,
  type CandidateImage,
  containsUnusualActivity,
  extensionFor,
  isStreamChatUrl,
  isTurnComplete,
  LOADING_GRACE_MS,
  MAX_CONFIRM_CLICKS,
  MAX_SENDS_PER_RUN,
  mapImagesToShots,
  needsBrowserRestart,
  PASTE_PROBE_CHARS,
  parseAgentTrialSpec,
  pastedMatches,
} from "./flow-agent-core.js";
import {
  countPatternInBody,
  describeComposer,
  listImageSources,
  pasteBatchText,
  type ResultImage,
  readEditorInnerText,
  scanResultImages,
} from "./flow-agent-page.js";
import { resolveReferenceForm } from "./flow-trial-core.js";

const ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));
const S = FLOW_SELECTORS;
const FLOW_STATE_PAUSED = "paused";
const HEALTH_TIMEOUT_MS = 10_000;
const AGENT_TOGGLE_TIMEOUT_MS = 5_000;
const AGENT_SETTLE_MS = 1_500;
const AGENT_OFF_ATTEMPTS = 3;
const LINE_BREAK = "\n";
const IMAGES_ROUND_DIR = "02_images";
const REPORT_FILE = "agent_trial.json";
/** DOM result tiles: flow-content images must be larger than a thumbnail; `/asb/` tiles are judged after download. */
const FLOW_CONTENT_IMAGE_MARK = "flow-content.google/image/";
const ASB_IMAGE_MARK = "flow.google.com/asb/";
const MAX_EXPAND_CLICKS_PER_POLL = 3;

const ExitCode = { OK: 0, NOT_ALL_SAVED: 1, USAGE: 2, PAUSED: 3, UNUSUAL: 5, FAILED: 6 } as const;

const log = (line: string) => console.log(`[${new Date().toISOString().slice(11, 23)}Z] ${line}`);
const now = () => new Date().toISOString();

/* ---------- network tap (Agent media + StreamChat + unusual activity in ANY frame) ---------- */

interface FrameLog {
  t: string;
  batch: number;
  phase: "pre_send" | "post_send";
  kind: "batchexecute" | "stream_chat";
  rpcids: string[];
  status: number;
  bytes: number;
  /** rpcid of every decoded frame (may differ from the URL list). */
  frameRpcids: string[];
  /** Error frames: rpcid, code and reasons only. */
  errors: { rpcid: string; code: number | null; reasons: string[] }[];
  unusual: boolean;
}

interface NetCandidate {
  mediaId: string;
  url: string;
  prompt: string | null;
  seed: number | null;
  width: number | null;
  height: number | null;
  sourceRpcId: string;
  at: string;
}

class AgentNetTap {
  batch = 0;
  submitted = false;
  submittedAtMs = 0;
  streamRequests = 0;
  streamPending = 0;
  streamCompleted = 0;
  firstStreamAtMs: number | null = null;
  firstRecordAtMs: number | null = null;
  unusual: string | null = null;
  readonly frames: FrameLog[] = [];
  readonly candidates: NetCandidate[] = [];
  private readonly stamps = new WeakMap<Request, { batch: number; submitted: boolean }>();

  constructor(page: Page) {
    page.on("request", (request) => this.onRequest(request));
    page.on("requestfailed", (request) => this.onFailed(request));
    page.on("response", (response) => {
      void this.onResponse(response).catch(() => undefined);
    });
  }

  begin(batch: number): void {
    this.batch = batch;
    this.submitted = false;
    this.streamRequests = 0;
    this.streamPending = 0;
    this.streamCompleted = 0;
    this.firstStreamAtMs = null;
    this.firstRecordAtMs = null;
    this.candidates.length = 0;
  }

  markSubmitted(): void {
    this.submitted = true;
    this.submittedAtMs = Date.now();
  }

  private onRequest(request: Request): void {
    const url = request.url();
    if (!isBatchExecuteUrl(url) && !isStreamChatUrl(url)) return;
    this.stamps.set(request, { batch: this.batch, submitted: this.submitted });
    if (isStreamChatUrl(url) && this.submitted) {
      this.streamRequests += 1;
      this.streamPending += 1;
      this.firstStreamAtMs ??= Date.now();
    }
  }

  private onFailed(request: Request): void {
    const stamp = this.stamps.get(request);
    if (isStreamChatUrl(request.url()) && stamp?.submitted && stamp.batch === this.batch) {
      this.streamPending = Math.max(0, this.streamPending - 1);
    }
  }

  private async onResponse(response: Response): Promise<void> {
    const url = response.url();
    const batchExecute = isBatchExecuteUrl(url);
    const stream = isStreamChatUrl(url);
    if (!batchExecute && !stream) return;
    const stamp = this.stamps.get(response.request()) ?? { batch: this.batch, submitted: this.submitted };
    const current = stamp.batch === this.batch && stamp.submitted;
    let body = "";
    try {
      body = await response.text();
    } catch {
      body = "";
    }
    const unusual = containsUnusualActivity(body);
    const rpcids = batchExecute ? rpcIdsOf(url) : ["StreamChat"];
    if (unusual && this.unusual === null) {
      this.unusual = `${rpcids.join(",")} lúc ${now()}`;
    }
    const frames = batchExecute ? parseEnvelope(body) : [];
    this.frames.push({
      t: now(),
      batch: stamp.batch,
      phase: stamp.submitted ? "post_send" : "pre_send",
      kind: stream ? "stream_chat" : "batchexecute",
      rpcids,
      status: response.status(),
      bytes: body.length,
      frameRpcids: [...new Set(frames.map((frame) => frame.rpcid))],
      errors: frames.flatMap((frame) => (frame.error ? [{ rpcid: frame.rpcid, code: frame.error.code, reasons: frame.error.reasons }] : [])),
      unusual,
    });
    if (stream && current) {
      this.streamPending = Math.max(0, this.streamPending - 1);
      this.streamCompleted += 1;
      return;
    }
    if (!current || frames.length === 0) return;
    for (const record of extractImageRecords(frames, { includeAgentMedia: true })) {
      this.firstRecordAtMs ??= Date.now();
      this.candidates.push({
        mediaId: record.mediaId,
        url: record.url,
        prompt: record.prompt,
        seed: record.seed,
        width: record.width,
        height: record.height,
        sourceRpcId: record.sourceRpcId,
        at: now(),
      });
    }
  }
}

/* ---------- per-batch report ---------- */

interface SavedShot {
  shotId: string;
  file: string | null;
  bytes: number | null;
  width: number | null;
  height: number | null;
  sha256: string | null;
  mediaId: string | null;
  source: string | null;
  mappedBy: string | null;
  score: number | null;
  imagePrompt: string | null;
  error: string | null;
}

interface ChromeRestartInfo {
  /** Browser PIDs of the module's profile before the restart. */
  oldPids: number[];
  startedAt: string;
  readyAt: string | null;
  ms: number | null;
  error: string | null;
}

interface BatchReport {
  runId: string;
  batchIndex: number;
  promptStyle: string;
  /** Browser PIDs of the module's profile (port CHROME_CDP_PORT) while this batch ran. */
  chromePids: number[];
  chromeRestart: ChromeRestartInfo | null;
  sku: string;
  round: number;
  projectKey: string;
  projectUrl: string | null;
  projectCreated: boolean;
  startedAt: string;
  sendAt: string | null;
  sends: number;
  sendClickError: string | null;
  firstStreamChatAfterSendMs: number | null;
  firstRecordAfterSendMs: number | null;
  /** First new image seen anywhere (network record or DOM tile) after Send. */
  firstImageAfterSendMs: number | null;
  /** All the batch's images seen (network or DOM), or null when they never all came. */
  allImagesAfterSendMs: number | null;
  imagesSaved: number;
  turnCompletedAfterSendMs: number | null;
  waitEndedAfterSendMs: number | null;
  waitEndReason: string | null;
  streamChat: { requests: number; completed: number; pending: number };
  completionSentence: { baseline: number; final: number | null };
  unusualBanner: { baseline: number; final: number | null };
  confirmClicks: number;
  expandClicks: number;
  settings: string | null;
  chipsBeforeAgent: number | null;
  composer: unknown;
  promptChars: number;
  networkCandidates: number;
  domCandidates: number;
  shots: SavedShot[];
  unassigned: { key: string; source: string }[];
  rejected: { key: string; reason: string }[];
  unusual: string | null;
  error: string | null;
  frames: FrameLog[];
}

/* ---------- helpers ---------- */

function errorText(error: unknown): string {
  const vi = (error as { message_vi?: unknown } | null)?.message_vi;
  if (typeof vi === "string") return vi;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function readProjects(dataRoot: string): Record<string, string> {
  const path = join(dataRoot, "flow", "projects.json");
  if (!existsSync(path)) return {};
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { projects?: Record<string, string> };
  return parsed.projects ?? {};
}

async function readHealthState(config: Config): Promise<{ state: string; reason: string | null }> {
  const host = config.bind.includes(":") ? `[${config.bind}]` : config.bind;
  try {
    const response = await fetch(`http://${host}:${config.port}/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    const body = (await response.json()) as { flow?: { state?: string; reason_vi?: string | null } };
    return { state: body.flow?.state ?? "unknown", reason: body.flow?.reason_vi ?? null };
  } catch {
    return { state: "unreachable", reason: null };
  }
}

function imageKeyOf(url: string): string | null {
  return extractImageKey(normalizeImageUrl(url));
}

function isDomResult(image: ResultImage): boolean {
  if (image.loading || image.src === "") return false;
  if (image.src.includes(ASB_IMAGE_MARK)) return true;
  return image.src.includes(FLOW_CONTENT_IMAGE_MARK) && Math.max(image.width, image.height) > THUMBNAIL_MAX_LONG_SIDE_PX;
}

interface Ctx {
  config: Config;
  spec: AgentTrialSpec;
  page: Page;
  driver: FlowPageDriver;
  observer: NetworkObserver;
  tap: AgentNetTap;
  sendsUsed: number;
  runId: string;
  chromePids: number[];
  /** Set by main for the batch that follows a restart, cleared before the next batch. */
  chromeRestart: ChromeRestartInfo | null;
}

/** Browser PIDs on the module's profile; an unreadable process list gives []. Never touches another profile. */
async function profileChromePids(profileDir: string): Promise<number[]> {
  try {
    return findProfileBrowserPids(await listChromeProcesses(), profileDir);
  } catch {
    return [];
  }
}

/** One JSON array per round folder: batches of the same SKU and round (e.g. H0358 batch 1 and 3) never overwrite each other. */
function mergeReports(path: string, report: BatchReport): BatchReport[] {
  let existing: unknown[] = [];
  if (existsSync(path)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
      existing = Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      existing = [];
    }
  }
  const same = (item: unknown) => {
    const other = item as Partial<BatchReport> | null;
    return other?.runId === report.runId && other.batchIndex === report.batchIndex;
  };
  return [...(existing.filter((item) => !same(item)) as BatchReport[]), report];
}

class StopRun extends Error {}

/* ---------- one batch ---------- */

async function enableAgentMode(ui: UiActions): Promise<void> {
  if ((await ui.page.locator(S.agentModeActive).count()) > 0) return;
  await ui.click(S.agentModeChip, "nút Agent Mode");
  const deadline = Date.now() + AGENT_TOGGLE_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if ((await ui.page.locator(S.agentModeActive).count()) > 0) return;
    await ui.poll();
  }
  throw new AgentTrialError("Đã bấm Agent Mode nhưng chip không chuyển sang trạng thái bật trong 5 giây.");
}

/**
 * Spec 7.5 steps for a multi-line batch: real click on the editor, clear old text, cursor to end, paste with the older
 * tool's 30-character check (the driver's whole-text check would double a multi-line paste), settle, then verify the
 * editor holds exactly the prompt. A mismatch stops BEFORE Send.
 */
async function pasteBatchPrompt(ui: UiActions, prompt: string): Promise<void> {
  const page = ui.page as unknown as Page;
  await ui.click(S.editor, "ô soạn prompt");
  const existing = await page.evaluate(readEditorInnerText, S.editorCss);
  if (existing === null) throw new AgentTrialError("Không thấy ô soạn prompt.");
  if (existing.trim() !== "") {
    await ui.moveCursorToEnd();
    await ui.press(SELECT_ALL_KEY);
    await ui.press(BACKSPACE_KEY);
  }
  await ui.moveCursorToEnd();
  if (!(await page.evaluate(pasteBatchText, { selector: S.editorCss, text: ` ${prompt}`, probeChars: PASTE_PROBE_CHARS }))) {
    throw new AgentTrialError("Không dán được kịch bản lô vào ô soạn.");
  }
  await ui.pause(PASTE_SETTLE_MS);
  const pasted = await page.evaluate(readEditorInnerText, S.editorCss);
  if (!pastedMatches(pasted, prompt)) {
    throw new AgentTrialError(`Chữ trong ô soạn khác kịch bản lô (${pasted?.length ?? 0} ký tự so với ${prompt.length}); dừng TRƯỚC Send.`);
  }
}

/** Agent chat closed and Agent Mode off, each step waited for; clicks that hit a vanishing control are tolerated. */
async function disableAgentMode(ui: UiActions): Promise<void> {
  for (let attempt = 0; attempt < AGENT_OFF_ATTEMPTS; attempt += 1) {
    const active = (await ui.page.locator(S.agentModeActive).count()) > 0;
    const chatOpen = await ui.isVisible(S.agentChatClose);
    if (!active && !chatOpen) return;
    if (chatOpen) {
      await ui.page.locator(S.agentChatClose).first().click({ timeout: AGENT_TOGGLE_TIMEOUT_MS }).catch(() => undefined);
      await ui.pause(AGENT_SETTLE_MS);
    }
    if ((await ui.page.locator(S.agentModeActive).count()) > 0) {
      await ui.page.locator(S.agentModeChip).first().click({ timeout: AGENT_TOGGLE_TIMEOUT_MS }).catch(() => undefined);
      await ui.pause(AGENT_SETTLE_MS);
    }
  }
  log("Agent Mode vẫn chưa tắt hẳn sau 3 lần; để clearWay xử lý tiếp.");
}

async function clickVisible(page: Page, selector: string, max: number): Promise<number> {
  let clicked = 0;
  const locator = page.locator(selector);
  const count = Math.min(await locator.count(), max);
  for (let index = 0; index < count; index += 1) {
    const target = locator.nth(index);
    if (await target.isVisible().catch(() => false)) {
      await target.click({ timeout: UI_CONTROL_TIMEOUT_MS }).catch(() => undefined);
      clicked += 1;
    }
  }
  return clicked;
}

async function runBatch(ctx: Ctx, batch: AgentBatchSpec, index: number): Promise<BatchReport> {
  const { config, spec, page, driver, observer, tap } = ctx;
  const projectKey = batch.projectKey ?? batch.sku;
  const report: BatchReport = {
    runId: ctx.runId,
    batchIndex: index + 1,
    promptStyle: spec.promptStyle,
    chromePids: ctx.chromePids,
    chromeRestart: ctx.chromeRestart,
    sku: batch.sku,
    round: batch.round,
    projectKey,
    projectUrl: null,
    projectCreated: false,
    startedAt: now(),
    sendAt: null,
    sends: 0,
    sendClickError: null,
    firstStreamChatAfterSendMs: null,
    firstRecordAfterSendMs: null,
    firstImageAfterSendMs: null,
    allImagesAfterSendMs: null,
    imagesSaved: 0,
    turnCompletedAfterSendMs: null,
    waitEndedAfterSendMs: null,
    waitEndReason: null,
    streamChat: { requests: 0, completed: 0, pending: 0 },
    completionSentence: { baseline: 0, final: null },
    unusualBanner: { baseline: 0, final: null },
    confirmClicks: 0,
    expandClicks: 0,
    settings: null,
    chipsBeforeAgent: null,
    composer: null,
    promptChars: 0,
    networkCandidates: 0,
    domCandidates: 0,
    shots: [],
    unassigned: [],
    rejected: [],
    unusual: null,
    error: null,
    frames: [],
  };
  const frameStart = tap.frames.length;
  const outDir = resolveSkuPath(config.dataRoot, batch.sku, `${IMAGES_ROUND_DIR}/round_${batch.round}`);
  mkdirSync(outDir, { recursive: true });
  const finish = async (): Promise<BatchReport> => {
    report.frames = tap.frames.slice(frameStart);
    report.unusual = tap.unusual;
    report.imagesSaved = report.shots.filter((shot) => shot.file !== null).length;
    const reportPath = join(outDir, REPORT_FILE);
    await writeFileAtomic(reportPath, `${JSON.stringify(mergeReports(reportPath, report), null, 2)}\n`);
    return report;
  };

  try {
    const prompt = buildAgentBatchPrompt(batch.shots, { aspectRatio: spec.aspectRatio, model: spec.model, style: spec.promptStyle });
    report.promptChars = prompt.length;
    const references = batchReferences(batch).map((relative) => {
      const form = resolveReferenceForm(relative, (candidate) => existsSync(resolveSkuPath(config.dataRoot, batch.sku, candidate)));
      if (form === null) throw new AgentTrialError(`Không thấy ảnh tham chiếu ${relative} của ${batch.sku}.`);
      return resolveSkuPath(config.dataRoot, batch.sku, form);
    });

    observer.beginScene();
    tap.begin(index);
    await page.bringToFront().catch(() => undefined);
    const known = batch.projectUrl ?? readProjects(config.dataRoot)[projectKey] ?? null;
    report.projectCreated = known === null;
    log(`Lô ${index + 1} (${batch.sku}): mở Project ${known ?? "(mới)"}`);
    report.projectUrl = await driver.openProject(known);
    log(`Project: ${report.projectUrl}`);
    // Real run 05:05: the Agent chat panel follows into the next Project; clearWay's Close click then raced the panel
    // closing ("element was detached"). Turn Agent Mode off with waits first, and retry clearWay once.
    await disableAgentMode(new UiActions(page, { sleep, random: Math.random }));
    try {
      await driver.clearWay();
    } catch (error) {
      log(`clearWay lỗi lần 1 (${errorText(error).split(LINE_BREAK)[0]}); thử lại sau 1,5 s.`);
      await sleep(jitter(AGENT_SETTLE_MS));
      await driver.clearWay();
    }
    report.settings = await driver.applySettings({ aspectRatio: spec.aspectRatio, imagesPerShot: 1, model: spec.model });
    log(`Settings (Agent Mode tắt): ${report.settings}`);
    const attached = await driver.attachReferences(projectKey, references);
    await driver.waitUploadsDone();
    const ui = new UiActions(page, { sleep, random: Math.random });
    report.chipsBeforeAgent = attached.chips.length;
    log(`Chip: ${attached.chips.length} (${attached.reused ? "dùng lại" : "gắn mới"})`);

    if (tap.unusual !== null) throw new StopRun(`Thấy "unusual activity" trước Send: ${tap.unusual}`);
    await enableAgentMode(ui);
    await ui.closeOverlays(); // Escape only while an overlay pane shows: keeps the Agent chat panel (spec 8.4 step 2)
    await ui.pause();
    const composer = await page.evaluate(describeComposer, {
      editorSelector: S.editorCss,
      sendSelector: S.sendButtonCss,
      chipSelector: S.promptChip,
      agentActiveSelector: S.agentModeActive,
    });
    report.composer = composer;
    log(`Agent Mode bật. Ô soạn: ${JSON.stringify(composer)}`);
    if (composer.firstVisibleEditor !== 0 || composer.visibleSendButtons !== 1 || composer.visibleChips !== references.length) {
      throw new AgentTrialError(
        `Giao diện Agent khác dự kiến (ô soạn hiện đầu tiên #${composer.firstVisibleEditor}, nút Send hiện ${composer.visibleSendButtons}, chip hiện ${composer.visibleChips}/${references.length}); dừng TRƯỚC Send.`,
      );
    }

    await pasteBatchPrompt(ui, prompt);
    const beforeKeys = new Set<string>();
    for (const source of await page.evaluate(listImageSources, S.anyImage)) {
      const key = imageKeyOf(source);
      if (key !== null) beforeKeys.add(key);
    }
    report.unusualBanner.baseline = await page.evaluate(countPatternInBody, FLOW_PATTERNS.unusualActivity);
    report.completionSentence.baseline = await page.evaluate(countPatternInBody, FLOW_PATTERNS.agentCompletion);
    if (tap.unusual !== null) throw new StopRun(`Thấy "unusual activity" trước Send: ${tap.unusual}`);
    if (ctx.sendsUsed >= MAX_SENDS_PER_RUN) throw new AgentTrialError("Đã dùng hết số lần Send cho phép trong lượt này.");

    // One Send. hooks.onBeforeSend marks observer + tap BEFORE the click (trap B9).
    const sendStartMs = Date.now();
    try {
      await driver.send();
    } catch (error) {
      report.sendClickError = errorText(error);
      if (!driver.generationSubmitted) throw error;
    }
    if (driver.generationSubmitted) {
      ctx.sendsUsed += 1;
      report.sends += 1;
      report.sendAt = new Date(tap.submittedAtMs || sendStartMs).toISOString();
    }
    log(`Đã Send (lần ${ctx.sendsUsed}/${MAX_SENDS_PER_RUN} của lượt).`);

    // Wait ≤150 s (spec 8.4 steps 6, 8). NO watchdog re-send.
    const sentAt = tap.submittedAtMs || sendStartMs;
    const deadline = sentAt + AGENT_WAIT_TIMEOUT_MS;
    const domSeen = new Map<string, ResultImage>();
    let turnCompletedAt: number | null = null;
    let firstDomAt: number | null = null;
    let allImagesAt: number | null = null;
    let endReason = "timeout_150s";
    while (Date.now() < deadline) {
      if (tap.unusual !== null) {
        endReason = "unusual_frame";
        break;
      }
      const fatal = observer.fatalError;
      if (fatal !== null) {
        report.error = `${fatal.kind} ${fatal.rpcid} code=${fatal.code} ${fatal.reasons.join(",")}`;
        endReason = fatal.kind === RpcErrorKind.UNUSUAL_ACTIVITY ? "unusual_rpc" : `rpc_error_${fatal.kind}`;
        break;
      }
      const banner = await page.evaluate(countPatternInBody, FLOW_PATTERNS.unusualActivity);
      if (banner > report.unusualBanner.baseline) {
        endReason = "unusual_banner";
        break;
      }
      if (report.confirmClicks < MAX_CONFIRM_CLICKS) {
        const clicked = await clickVisible(page, S.agentConfirmButton, 1);
        if (clicked > 0) {
          report.confirmClicks += clicked;
          log("Đã bấm nút xác nhận của Agent (Confirm/Proceed/Generate all).");
        }
      }
      report.expandClicks += await clickVisible(page, S.agentExpandButton, MAX_EXPAND_CLICKS_PER_POLL);
      const tiles = await page.evaluate(scanResultImages, { selector: S.resultImage, chipClass: FLOW_TEXT.chipImageClass, loadingClass: FLOW_TEXT.loadingClass });
      for (const tile of tiles) {
        const key = imageKeyOf(tile.src);
        if (key !== null && !beforeKeys.has(key) && isDomResult(tile) && !domSeen.has(key)) domSeen.set(key, tile);
      }
      const netKeys = new Set(tap.candidates.map((candidate) => candidate.mediaId));
      const collected = Math.max(netKeys.size, domSeen.size);
      if (domSeen.size > 0) firstDomAt ??= Date.now();
      if (collected >= batch.shots.length) {
        allImagesAt = Date.now();
        endReason = "all_images";
        break;
      }
      const completion = await page.evaluate(countPatternInBody, FLOW_PATTERNS.agentCompletion);
      if (
        isTurnComplete({
          streamCompleted: tap.streamCompleted,
          streamPending: tap.streamPending,
          completionCount: completion,
          completionBaseline: report.completionSentence.baseline,
        })
      ) {
        turnCompletedAt ??= Date.now();
        const loading = tiles.some((tile) => tile.loading);
        if (collected > 0 && (!loading || Date.now() - turnCompletedAt >= LOADING_GRACE_MS)) {
          endReason = "turn_complete";
          break;
        }
      }
      await sleep(AGENT_POLL_MS);
    }
    const endedAt = Date.now();
    report.waitEndReason = endReason;
    report.waitEndedAfterSendMs = endedAt - sentAt;
    report.turnCompletedAfterSendMs = turnCompletedAt === null ? null : turnCompletedAt - sentAt;
    report.firstStreamChatAfterSendMs = tap.firstStreamAtMs === null ? null : tap.firstStreamAtMs - sentAt;
    report.firstRecordAfterSendMs = tap.firstRecordAtMs === null ? null : tap.firstRecordAtMs - sentAt;
    const firstSeen = [tap.firstRecordAtMs, firstDomAt].filter((at): at is number => at !== null);
    report.firstImageAfterSendMs = firstSeen.length === 0 ? null : Math.min(...firstSeen) - sentAt;
    report.allImagesAfterSendMs = allImagesAt === null ? null : allImagesAt - sentAt;
    report.streamChat = { requests: tap.streamRequests, completed: tap.streamCompleted, pending: tap.streamPending };
    report.unusualBanner.final = await page.evaluate(countPatternInBody, FLOW_PATTERNS.unusualActivity).catch(() => null);
    report.completionSentence.final = await page.evaluate(countPatternInBody, FLOW_PATTERNS.agentCompletion).catch(() => null);
    log(`Hết chờ sau ${((endedAt - sentAt) / 1000).toFixed(1)} s: ${endReason}. Bản ghi mạng ${tap.candidates.length}, ảnh DOM ${domSeen.size}.`);
    if (endReason.startsWith("unusual")) {
      throw new StopRun(`Flow báo hoạt động bất thường (${endReason}${tap.unusual ? `, ${tap.unusual}` : ""}).`);
    }

    // Claims: nothing that existed before Send (history, uploads, images on the page) is a result (spec 9.1).
    const claims = new ClaimRegistry();
    claims.exclude(observer.exclusions());
    claims.exclude({ imageKeys: beforeKeys });
    interface Candidate extends CandidateImage {
      url: string;
      mediaId: string | null;
      source: string;
    }
    const candidates: Candidate[] = [];
    for (const record of tap.candidates) {
      const long = record.width !== null && record.height !== null ? Math.max(record.width, record.height) : null;
      if (long !== null && long <= THUMBNAIL_MAX_LONG_SIDE_PX) {
        report.rejected.push({ key: record.mediaId, reason: `record ${record.sourceRpcId} ${record.width}x${record.height}` });
        continue;
      }
      const imageKey = imageKeyOf(record.url) ?? undefined;
      if (!claims.tryClaim({ mediaId: record.mediaId, imageKey })) continue;
      candidates.push({ key: record.mediaId, prompt: record.prompt, url: record.url, mediaId: record.mediaId, source: record.sourceRpcId });
    }
    report.networkCandidates = candidates.length;
    if (candidates.length < batch.shots.length) {
      for (const [key, tile] of domSeen) {
        if (!claims.tryClaim({ imageKey: key })) continue;
        candidates.push({ key, prompt: null, url: tile.src, mediaId: null, source: "dom" });
        report.domCandidates += 1;
      }
    }

    const mapping = mapImagesToShots(batch.shots, candidates);
    report.unassigned = mapping.unassigned.map((candidate) => ({ key: candidate.key, source: candidate.source }));
    const download = contextDownloader(page.context().request);
    const hashes = new Set<string>();
    for (const shot of batch.shots) {
      const entry: SavedShot = {
        shotId: shot.shotId,
        file: null,
        bytes: null,
        width: null,
        height: null,
        sha256: null,
        mediaId: null,
        source: null,
        mappedBy: null,
        score: null,
        imagePrompt: null,
        error: null,
      };
      report.shots.push(entry);
      const assignment = mapping.assignments.find((item) => item.shotId === shot.shotId);
      if (assignment === undefined) {
        entry.error = "không nhận được ảnh";
        continue;
      }
      const candidate = assignment.candidate;
      Object.assign(entry, {
        mediaId: candidate.mediaId,
        source: candidate.source,
        mappedBy: assignment.mappedBy,
        score: assignment.score,
        imagePrompt: candidate.prompt === null ? null : candidate.prompt.slice(0, 200),
      });
      try {
        const { bytes } = await download(normalizeImageUrl(candidate.url));
        const size = readImageSize(bytes);
        entry.bytes = bytes.length;
        entry.width = size?.width ?? null;
        entry.height = size?.height ?? null;
        if (size === null) throw new Error("không đọc được định dạng ảnh");
        if (bytes.length < MIN_IMAGE_BYTES || Math.max(size.width, size.height) < MIN_LONG_SIDE_PX) {
          throw new Error(`ảnh nhỏ (${bytes.length} byte, ${size.width}x${size.height})`);
        }
        const sha = createHash("sha256").update(bytes).digest("hex");
        entry.sha256 = sha;
        if (hashes.has(sha)) throw new Error("trùng nội dung với ảnh của cảnh khác");
        hashes.add(sha);
        const file = join(outDir, `image_${shot.shotId}.${extensionFor(size.format)}`);
        await writeFileAtomic(file, bytes);
        entry.file = file;
        log(`Lưu ${shot.shotId}: ${file} (${bytes.length} byte, ${size.width}x${size.height}, ${assignment.mappedBy}, nguồn ${candidate.source})`);
      } catch (error) {
        entry.error = errorText(error);
        log(`Không lưu được ${shot.shotId}: ${entry.error}`);
      }
    }
  } catch (error) {
    report.error = report.error ?? errorText(error);
    await finish();
    throw error;
  }
  return finish();
}

/* ---------- main ---------- */

async function main(argv: readonly string[]): Promise<number> {
  const specPath = argv.find((arg) => !arg.startsWith("--"));
  const ackPaused = argv.includes("--ack-paused");
  if (specPath === undefined) {
    console.error("Cách dùng: npx --prefix host_bridge tsx host_bridge/scripts/flow-agent-trial.ts <spec.json> [--ack-paused]");
    return ExitCode.USAGE;
  }
  const spec = parseAgentTrialSpec(JSON.parse(readFileSync(resolve(specPath), "utf8")));
  for (const batch of spec.batches) {
    buildAgentBatchPrompt(batch.shots, { aspectRatio: spec.aspectRatio, model: spec.model, style: spec.promptStyle }); // fail before Flow
    batchReferences(batch);
  }
  process.loadEnvFile(ENV_FILE);
  const config = loadConfig();

  const health = await readHealthState(config);
  log(`host_bridge /health: flow.state = ${health.state}${health.reason ? ` — ${health.reason}` : ""}`);
  if (health.state === FLOW_STATE_PAUSED && !ackPaused) {
    console.error("Module Flow đang tạm dừng (cầu dao). Không chạy. Thêm --ack-paused chỉ khi Bắp Đại Ca đã quyết định chạy thử.");
    return ExitCode.PAUSED;
  }
  if (health.state === FLOW_STATE_PAUSED) {
    log("--ack-paused: Bắp Đại Ca đã cho chạy thử; KHÔNG gọi /flow/resume, host_bridge giữ nguyên trạng thái tạm dừng.");
  }

  const taint = new TaintStore(taintFilePath(config.dataRoot));
  await taint.load();
  const session = createFlowSession({ profileDir: config.chromeProfileDir, cdpPort: config.chromeCdpPort, isTainted: taint.isTainted });
  const page = await session.getPage();
  let observer: NetworkObserver | null = null;
  let tap: AgentNetTap | null = null;
  const driver = createFlowPageDriver(() => session.getPage(), flowUploadsDir(config.dataRoot), {
    isTainted: taint.isTainted,
    hooks: {
      onBeforeSend: () => {
        observer?.markSubmitted();
        tap?.markSubmitted();
      },
      pendingUploads: () => observer?.pendingUploads() ?? 0,
      uploadMark: () => observer?.uploadMark() ?? 0,
      uploadsCompletedSince: (mark) => observer?.uploadsCompletedSince(mark) ?? 0,
    },
  });
  observer = createNetworkObserver(page, { flag: driver });
  tap = new AgentNetTap(page);
  const ctx: Ctx = {
    config,
    spec,
    page,
    driver,
    observer,
    tap,
    sendsUsed: 0,
    runId: now(),
    chromePids: await profileChromePids(config.chromeProfileDir),
    chromeRestart: null,
  };
  log(`Prompt style: ${spec.promptStyle}. Chrome của module (cổng ${config.chromeCdpPort}): PID ${ctx.chromePids.join(", ") || "?"}.`);

  /** Same steps as the runtime's restartBrowser: close + clean start; the driver forgets chips/settings (new tab). */
  const restartChrome = async (): Promise<void> => {
    const startedMs = Date.now();
    const info: ChromeRestartInfo = { oldPids: ctx.chromePids, startedAt: now(), readyAt: null, ms: null, error: null };
    ctx.chromeRestart = info;
    log(`Đổi Project: khởi động lại Chrome của module (PID cũ ${info.oldPids.join(", ") || "?"}).`);
    ctx.observer.dispose();
    try {
      await session.restart();
      const fresh = await session.getPage();
      observer = createNetworkObserver(fresh, { flag: driver });
      tap = new AgentNetTap(fresh);
      ctx.page = fresh;
      ctx.observer = observer;
      ctx.tap = tap;
    } catch (error) {
      info.error = errorText(error);
      throw error;
    }
    ctx.chromePids = await profileChromePids(config.chromeProfileDir);
    info.readyAt = now();
    info.ms = Date.now() - startedMs;
    log(`Chrome mới sẵn sàng sau ${(info.ms / 1000).toFixed(1)} s: PID ${ctx.chromePids.join(", ") || "?"}.`);
  };

  const reports: BatchReport[] = [];
  let exit: number = ExitCode.OK;
  let previousKey: string | null = null;
  for (const [index, batch] of spec.batches.entries()) {
    if (index > 0 && batch.restBeforeMs !== undefined) {
      const rest = jitter(batch.restBeforeMs);
      log(`Nghỉ ${(rest / 1000).toFixed(1)} s trước lô ${index + 1}.`);
      await sleep(rest);
    }
    const projectKey = batch.projectKey ?? batch.sku;
    ctx.chromeRestart = null;
    try {
      if (needsBrowserRestart(previousKey, projectKey)) await restartChrome();
      previousKey = projectKey;
      const report = await runBatch(ctx, batch, index);
      reports.push(report);
      if (report.shots.some((shot) => shot.file === null)) {
        exit = ExitCode.NOT_ALL_SAVED;
        log(`Lô ${index + 1} không lưu đủ ảnh (${report.imagesSaved}/${report.shots.length}); dừng, không chạy lô sau.`);
        break;
      }
    } catch (error) {
      log(`Lô ${index + 1} dừng: ${errorText(error)}`);
      exit = error instanceof StopRun ? ExitCode.UNUSUAL : ExitCode.FAILED;
      break; // unusual activity or a pre-Send failure: never start the next batch
    }
  }
  const tabs = ctx.page.context().pages().length;
  log(`Tổng số lần Send: ${ctx.sendsUsed}. Số tab trong Chrome: ${tabs}.`);
  for (const report of reports) {
    const saved = report.shots.filter((shot) => shot.file !== null).length;
    log(
      `${report.sku} r${report.round}: ${saved}/${report.shots.length} ảnh, kết thúc chờ ${report.waitEndReason}, ${report.waitEndedAfterSendMs} ms sau Send, Chrome PID ${report.chromePids.join(", ") || "?"}.`,
    );
  }
  return exit;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exit(code);
  },
  (error: unknown) => {
    if (error instanceof ConfigError || error instanceof AgentTrialError) {
      console.error(error.message_vi);
    } else {
      console.error(`Lỗi không lường trước: ${errorText(error)}`);
    }
    process.exit(ExitCode.FAILED);
  },
);
