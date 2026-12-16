/**
 * Telegram inbox loop (TGL-1, TGL-2, TGL-7, TGL-8, ADR 0014).
 * Long-polls getUpdates, answers inline buttons of the allowed chat at once ("Đã nhận"), then pushes every
 * update, one at a time and in update_id order, to the n8n inbox webhook. The offset moves only after n8n
 * accepted an update, so a refused or unreachable n8n never loses one (at-least-once delivery).
 * The JSONL log carries ids, kinds, timings and codes only: never message text, callback data, names,
 * chat ids, tokens or URLs.
 */
import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { LOG_DIR_NAME } from "../http/log.js";
import { type TelegramApi, TelegramError } from "./client.js";
import type { ForwardFailureReason, ForwardResult, TelegramForwarder } from "./forwarder.js";
import type { OffsetStore } from "./offset-store.js";

/** Waits between failed rounds; the last value repeats. */
export const BACKOFF_MS: readonly number[] = [1000, 2000, 5000, 15000, 30000];
/** Consecutive failed rounds after which one failure-streak alert is raised. */
export const FAILURE_ALERT_AFTER = 5;
/** Text shown briefly on the phone when a button is answered (spec TGL-1). */
export const CALLBACK_RECEIVED_TEXT = "Đã nhận";
/** Inbox log under `<CAMFLOW_DATA_ROOT>\logs\`. */
export const TELEGRAM_INBOX_LOG_FILE_NAME = "telegram_inbox.jsonl";
/** How many answered callback query ids are remembered to avoid answering one twice. */
export const ANSWERED_QUERY_MEMORY = 256;
/** Offset used when nothing was saved yet: Telegram then resends every unconfirmed update. */
const INITIAL_OFFSET = 0;

export enum InboxErrorCode {
  ForwardHttp = "N8N_FORWARD_HTTP",
  ForwardNetwork = "N8N_FORWARD_NETWORK",
  ForwardTimeout = "N8N_FORWARD_TIMEOUT",
  OffsetWriteFailed = "TELEGRAM_OFFSET_WRITE_FAILED",
  Unexpected = "TELEGRAM_INBOX_UNEXPECTED",
}

const FORWARD_FAILURE_CODES: Record<ForwardFailureReason, InboxErrorCode> = {
  http: InboxErrorCode.ForwardHttp,
  network: InboxErrorCode.ForwardNetwork,
  timeout: InboxErrorCode.ForwardTimeout,
};

export type UpdateKind = "callback" | "message" | "other";
/** "ok" when n8n answered 2xx; the HTTP status of a refusal; the reason when no status came back. */
export type N8nStatus = "ok" | number | ForwardFailureReason;

export interface InboxUpdateLogEntry {
  update_id: number;
  kind: UpdateKind;
  /** When the getUpdates call that delivered this update returned. */
  received_at: string;
  /** When answerCallbackQuery succeeded; null when not answered. */
  answered_at: string | null;
  /** When n8n accepted the update; null when it did not. */
  forwarded_at: string | null;
  n8n_status: N8nStatus;
  answer_error?: string;
  offset_error?: string;
}

export interface InboxAlertLogEntry {
  event: "failure_streak";
  at: string;
  error_code: string | null;
  consecutive_failures: number;
}

export type InboxLogEntry = InboxUpdateLogEntry | InboxAlertLogEntry;

export interface InboxStatus {
  running: boolean;
  last_ok_at: string | null;
  last_error_code: string | null;
  consecutive_failures: number;
  /** null until the first forward; then whether the last forward reached n8n with a 2xx. */
  n8n_reachable: boolean | null;
}

export interface InboxLoopOptions {
  telegram: TelegramApi;
  forwarder: TelegramForwarder;
  offsetStore: OffsetStore;
  log: (entry: InboxLogEntry) => Promise<void> | void;
  now?: () => number;
  /** Resolves after `ms` or as soon as `signal` aborts; must not reject. */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  backoffMs?: readonly number[];
  failureAlertAfter?: number;
  /** Called once each time consecutive failures reach `failureAlertAfter`. Errors are ignored. */
  onFailureAlert?: (status: InboxStatus) => void;
  /**
   * Called with the allowed chat after every update n8n accepted and named the chat for (MNU-11: bot command suggestions).
   * Must not block: it is not awaited, and its errors are ignored.
   */
  onChatId?: (chatId: string) => void;
}

export interface InboxLoop {
  start(): void;
  /** Aborts the pending long poll or wait and resolves when the loop has ended. */
  stop(): Promise<void>;
  status(): InboxStatus;
  /** The Telegram chat n8n reported as the allowed one (from an accepted update), or null until one was accepted. */
  chatId(): string | null;
}

/** The message sent to Bắp Đại Ca when the failure streak reaches `failureAlertAfter` (TGL-8). Never carries a secret or a URL. */
export function buildFailureAlertText(status: InboxStatus): string {
  const code = status.last_error_code ?? "không rõ";
  return [
    `⚠️ host_bridge chưa chuyển được tin Telegram sang n8n (${status.consecutive_failures} lần liên tiếp, mã ${code}).`,
    "Kiểm n8n còn chạy không và workflow telegram_poller còn Active không; xem /health của host_bridge (telegram_inbox).",
    "Tin gửi trong lúc này chưa mất: host_bridge giữ lại và gửi lại khi n8n nhận được.",
  ].join("\n");
}

const STOPPED = Symbol("stopped");
type Stopped = typeof STOPPED;

/** Settles with `promise`, or with STOPPED as soon as `signal` aborts (the promise is left running). */
function untilStopped<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | Stopped> {
  if (signal.aborted) {
    promise.catch(() => undefined);
    return Promise.resolve(STOPPED);
  }
  return new Promise<T | Stopped>((resolve, reject) => {
    const onAbort = () => resolve(STOPPED);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    if (signal.aborted) {
      done();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      done();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      done();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function errorCode(error: unknown): string {
  return error instanceof TelegramError ? error.code : InboxErrorCode.Unexpected;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

interface ParsedUpdate {
  raw: unknown;
  updateId: number;
  kind: UpdateKind;
  /** Callback query id and its message chat id, when both are present. */
  query: { id: string; chatId: string } | null;
}

function parseUpdate(raw: unknown): ParsedUpdate | undefined {
  const update = asRecord(raw);
  const updateId = update?.update_id;
  if (!update || typeof updateId !== "number" || !Number.isSafeInteger(updateId) || updateId < 0) {
    return undefined;
  }
  const callback = asRecord(update.callback_query);
  if (callback) {
    const chatId = asRecord(asRecord(callback.message)?.chat)?.id;
    const hasChat = typeof chatId === "number" || (typeof chatId === "string" && chatId !== "");
    const query = typeof callback.id === "string" && callback.id !== "" && hasChat ? { id: callback.id, chatId: String(chatId) } : null;
    return { raw, updateId, kind: "callback", query };
  }
  return { raw, updateId, kind: update.message !== undefined ? "message" : "other", query: null };
}

export function createInboxLoop(options: InboxLoopOptions): InboxLoop {
  const { telegram, forwarder, offsetStore } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? abortableSleep;
  const backoffMs = options.backoffMs && options.backoffMs.length > 0 ? options.backoffMs : BACKOFF_MS;
  const failureAlertAfter = options.failureAlertAfter ?? FAILURE_ALERT_AFTER;

  const state: InboxStatus = { running: false, last_ok_at: null, last_error_code: null, consecutive_failures: 0, n8n_reachable: null };
  let knownChatId: string | null = null;
  const answered = new Set<string>();
  let controller: AbortController | undefined;
  let loopDone: Promise<void> | undefined;

  const iso = () => new Date(now()).toISOString();

  async function log(entry: InboxLogEntry): Promise<void> {
    try {
      await options.log(entry);
    } catch {
      // The log must never stop the loop.
    }
  }

  function rememberAnswered(queryId: string): void {
    answered.add(queryId);
    if (answered.size > ANSWERED_QUERY_MEMORY) {
      const oldest = answered.values().next().value;
      if (oldest !== undefined) answered.delete(oldest);
    }
  }

  /** Starts answering a button; the result is a timestamp or an error code and never rejects. */
  function answer(queryId: string): Promise<{ at: string } | { error: string }> {
    rememberAnswered(queryId);
    let call: Promise<void>;
    try {
      call = telegram.answerCallbackQuery(queryId, CALLBACK_RECEIVED_TEXT);
    } catch (error) {
      return Promise.resolve({ error: errorCode(error) });
    }
    return call.then(
      () => ({ at: iso() }),
      (error: unknown) => ({ error: errorCode(error) }),
    );
  }

  function mayAnswer(update: ParsedUpdate, chatId: string | null): update is ParsedUpdate & { query: { id: string; chatId: string } } {
    return update.query !== null && chatId !== null && update.query.chatId === chatId && !answered.has(update.query.id);
  }

  async function fail(code: string, signal: AbortSignal): Promise<void> {
    state.consecutive_failures += 1;
    state.last_error_code = code;
    if (state.consecutive_failures === failureAlertAfter) {
      await log({ event: "failure_streak", at: iso(), error_code: code, consecutive_failures: state.consecutive_failures });
      try {
        options.onFailureAlert?.({ ...state });
      } catch {
        // An alert hook must never stop the loop.
      }
    }
    const wait = backoffMs[Math.min(state.consecutive_failures, backoffMs.length) - 1] ?? 0;
    await sleep(wait, signal);
  }

  function succeed(): void {
    state.last_ok_at = iso();
    state.consecutive_failures = 0;
    state.last_error_code = null;
  }

  /** Answers (when allowed), forwards and confirms one update. Resolves to null when n8n accepted it, else the failure code. */
  async function processUpdate(update: ParsedUpdate, receivedAt: string, offset: { value: number }, signal: AbortSignal): Promise<string | null | Stopped> {
    const answering = mayAnswer(update, knownChatId) ? answer(update.query.id) : undefined;
    const forwarding = forwarder.forward(update.raw).catch((): ForwardResult => ({ ok: false, status: null, reason: "network" }));
    const result = await untilStopped(forwarding, signal);
    if (result === STOPPED) return STOPPED;

    const forwardedAt = result.ok ? iso() : null;
    let answerOutcome = answering ? await untilStopped(answering, signal) : undefined;
    if (answerOutcome === STOPPED) return STOPPED;

    const entry: InboxUpdateLogEntry = {
      update_id: update.updateId,
      kind: update.kind,
      received_at: receivedAt,
      answered_at: null,
      forwarded_at: forwardedAt,
      n8n_status: result.ok ? "ok" : (result.status ?? result.reason),
    };

    if (result.ok) {
      state.n8n_reachable = true;
      if (result.chatId !== null) {
        knownChatId = result.chatId;
        try {
          options.onChatId?.(result.chatId);
        } catch {
          // A chat hook must never stop the loop.
        }
      }
      // First button after start (chat unknown before): answer now that n8n named the allowed chat.
      if (!answerOutcome && mayAnswer(update, result.chatId)) {
        answerOutcome = await untilStopped(answer(update.query.id), signal);
        if (answerOutcome === STOPPED) return STOPPED;
      }
      offset.value = Math.max(offset.value, update.updateId + 1);
      try {
        await offsetStore.write(offset.value);
      } catch {
        entry.offset_error = InboxErrorCode.OffsetWriteFailed;
      }
      state.last_ok_at = forwardedAt;
    } else {
      state.n8n_reachable = false;
    }

    if (answerOutcome && "at" in answerOutcome) entry.answered_at = answerOutcome.at;
    if (answerOutcome && "error" in answerOutcome) entry.answer_error = answerOutcome.error;
    await log(entry);
    return result.ok ? null : FORWARD_FAILURE_CODES[result.reason];
  }

  async function run(signal: AbortSignal): Promise<void> {
    const offset = { value: (await offsetStore.read().catch(() => null)) ?? INITIAL_OFFSET };
    while (!signal.aborted) {
      let batch: unknown[];
      try {
        batch = await telegram.getUpdates(offset.value, { longPoll: true, signal });
      } catch (error) {
        if (signal.aborted) return;
        await fail(errorCode(error), signal);
        continue;
      }
      if (signal.aborted) return;
      const receivedAt = iso();
      const updates = batch
        .map(parseUpdate)
        .filter((update) => update !== undefined)
        .sort((a, b) => a.updateId - b.updateId);

      let refusedCode: string | null = null;
      for (const update of updates) {
        const outcome = await processUpdate(update, receivedAt, offset, signal);
        if (outcome === STOPPED) return;
        if (outcome !== null) {
          // Keep the offset: this update and the rest of the batch come back with the next poll, in order.
          refusedCode = outcome;
          break;
        }
      }
      if (refusedCode !== null) {
        await fail(refusedCode, signal);
      } else {
        succeed();
      }
    }
  }

  return {
    start() {
      if (loopDone) return;
      const abort = new AbortController();
      controller = abort;
      state.running = true;
      loopDone = run(abort.signal)
        .catch(() => {
          state.last_error_code = InboxErrorCode.Unexpected;
        })
        .finally(() => {
          state.running = false;
          if (controller === abort) {
            controller = undefined;
            loopDone = undefined;
          }
        });
    },
    async stop() {
      controller?.abort();
      await loopDone;
    },
    chatId() {
      return knownChatId;
    },
    status() {
      return { ...state };
    },
  };
}

export interface InboxLogWriterOptions {
  dataRoot: string;
  onError?: (error: unknown) => void;
}

function defaultLogError(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`host_bridge: không ghi được nhật ký hộp thư Telegram (${reason}).`);
}

/** Appends inbox log entries to `<dataRoot>\logs\telegram_inbox.jsonl`. Never rejects. */
export function createInboxLogWriter(options: InboxLogWriterOptions): (entry: InboxLogEntry) => Promise<void> {
  const logDir = join(options.dataRoot, LOG_DIR_NAME);
  const filePath = join(logDir, TELEGRAM_INBOX_LOG_FILE_NAME);
  const onError = options.onError ?? defaultLogError;
  return async (entry) => {
    try {
      await mkdir(logDir, { recursive: true });
      await appendFile(filePath, `${JSON.stringify(entry)}\n`, "utf8");
    } catch (error) {
      try {
        onError(error);
      } catch {
        // Logging must never break the loop.
      }
    }
  };
}
