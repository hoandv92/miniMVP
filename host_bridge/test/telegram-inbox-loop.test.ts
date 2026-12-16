import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BOT_COMMANDS } from "../src/logic/bot-commands.js";
import { createBotCommandsSync } from "../src/telegram/bot-commands-sync.js";
import { type GetUpdatesOptions, type SetMyCommandsInput, type TelegramApi, TelegramError, TelegramErrorCode } from "../src/telegram/client.js";
import type { ForwardResult, TelegramForwarder } from "../src/telegram/forwarder.js";
import {
  BACKOFF_MS,
  buildFailureAlertText,
  CALLBACK_RECEIVED_TEXT,
  createInboxLogWriter,
  createInboxLoop,
  FAILURE_ALERT_AFTER,
  InboxErrorCode,
  type InboxLogEntry,
  type InboxLoop,
  type InboxLoopOptions,
  type InboxStatus,
  type InboxUpdateLogEntry,
  TELEGRAM_INBOX_LOG_FILE_NAME,
} from "../src/telegram/inbox-loop.js";
import type { OffsetStore } from "../src/telegram/offset-store.js";

const CHAT_ID = 123456789;
const CHAT_ID_TEXT = String(CHAT_ID);
const OTHER_CHAT_ID = 987654321;
const MESSAGE_TEXT = "noi dung rieng tu cua khach";
const CALLBACK_DATA = "approve:A0123";
const SENDER_NAME = "Lan Nguyen";
const FAKE_TOKEN = "123456:AAFakeTokenDoNotLog";
const MAX_SPINS = 5000;

type ScriptStep = unknown[] | Error;

function callbackUpdate(updateId: number, queryId: string, chatId: number = CHAT_ID): Record<string, unknown> {
  return {
    update_id: updateId,
    callback_query: {
      id: queryId,
      data: CALLBACK_DATA,
      from: { id: chatId, first_name: SENDER_NAME },
      message: { message_id: 7, chat: { id: chatId }, text: MESSAGE_TEXT },
    },
  };
}

function messageUpdate(updateId: number, chatId: number = CHAT_ID): Record<string, unknown> {
  return { update_id: updateId, message: { message_id: 8, text: MESSAGE_TEXT, chat: { id: chatId }, from: { first_name: SENDER_NAME } } };
}

function idOf(update: unknown): number {
  return (update as { update_id: number }).update_id;
}

function abortError(): TelegramError {
  return new TelegramError(TelegramErrorCode.Timeout, "aborted", "none");
}

/** Never settles on its own; rejects like the real client when the signal aborts. */
function hangUntilAbort(signal: AbortSignal | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

class FakeTelegram implements TelegramApi {
  readonly polls: { offset: number; longPoll: boolean | undefined; signal: AbortSignal | undefined }[] = [];
  readonly answers: { id: string; text: string }[] = [];
  /** performance.now() when each scripted batch was handed back. */
  readonly returnedAt: number[] = [];
  answerImpl: (id: string) => Promise<void> = () => Promise.resolve();
  onAnswer: (id: string) => void = () => undefined;

  constructor(
    private readonly script: ScriptStep[],
    private readonly events: string[],
  ) {}

  getUpdates(offset: number, options?: GetUpdatesOptions): Promise<unknown[]> {
    this.polls.push({ offset, longPoll: options?.longPoll, signal: options?.signal });
    const next = this.script.shift();
    if (next === undefined) return hangUntilAbort(options?.signal);
    if (next instanceof Error) return Promise.reject(next);
    this.returnedAt.push(performance.now());
    return Promise.resolve(next);
  }

  answerCallbackQuery(callbackQueryId: string, text: string): Promise<void> {
    this.events.push(`answer:${callbackQueryId}`);
    this.answers.push({ id: callbackQueryId, text });
    this.onAnswer(callbackQueryId);
    return this.answerImpl(callbackQueryId);
  }

  deleteWebhook(): Promise<void> {
    return Promise.reject(new Error("not used"));
  }

  sendMediaGroup(): Promise<never> {
    return Promise.reject(new Error("not used"));
  }

  sendMessage(): Promise<never> {
    return Promise.reject(new Error("not used"));
  }

  downloadFile(): Promise<never> {
    return Promise.reject(new Error("not used"));
  }

  readonly commandSets: SetMyCommandsInput[] = [];
  setMyCommandsImpl: () => Promise<void> = () => Promise.resolve();
  setMyCommands(input: SetMyCommandsInput): Promise<void> {
    this.commandSets.push(input);
    return this.setMyCommandsImpl();
  }
}

type Responder = (updateId: number, attempt: number) => ForwardResult | Promise<ForwardResult>;

const OK_KNOWN_CHAT: ForwardResult = { ok: true, chatId: CHAT_ID_TEXT };

class FakeForwarder implements TelegramForwarder {
  readonly forwarded: number[] = [];
  private readonly attempts = new Map<number, number>();

  constructor(
    private readonly events: string[],
    public respond: Responder = () => OK_KNOWN_CHAT,
  ) {}

  forward(update: unknown): Promise<ForwardResult> {
    const id = idOf(update);
    const attempt = (this.attempts.get(id) ?? 0) + 1;
    this.attempts.set(id, attempt);
    this.forwarded.push(id);
    this.events.push(`forward:${id}`);
    return Promise.resolve(this.respond(id, attempt));
  }
}

class MemoryOffsetStore implements OffsetStore {
  readonly writes: number[] = [];
  reads = 0;
  failWrites = false;

  constructor(public value: number | null = null) {}

  read(): Promise<number | null> {
    this.reads += 1;
    return Promise.resolve(this.value);
  }

  write(offset: number): Promise<void> {
    this.writes.push(offset);
    if (this.failWrites) return Promise.reject(new Error("disk full"));
    this.value = offset;
    return Promise.resolve();
  }
}

interface Harness {
  loop: InboxLoop;
  events: string[];
  telegram: FakeTelegram;
  forwarder: FakeForwarder;
  store: MemoryOffsetStore;
  logs: InboxLogEntry[];
  sleeps: number[];
  /** status() seen at the start of each backoff wait. */
  sleepStatuses: InboxStatus[];
}

let active: InboxLoop[] = [];

afterEach(async () => {
  await Promise.all(active.map((loop) => loop.stop()));
  active = [];
});

let clock = Date.parse("2026-12-10T02:00:00.000Z");

function setup(script: ScriptStep[], options: { initialOffset?: number | null; respond?: Responder; overrides?: Partial<InboxLoopOptions> } = {}): Harness {
  const events: string[] = [];
  const telegram = new FakeTelegram(script, events);
  const forwarder = new FakeForwarder(events, options.respond);
  const store = new MemoryOffsetStore(options.initialOffset ?? null);
  const logs: InboxLogEntry[] = [];
  const sleeps: number[] = [];
  const sleepStatuses: InboxStatus[] = [];
  let self: InboxLoop | undefined;
  const loop = createInboxLoop({
    telegram,
    forwarder,
    offsetStore: store,
    log: (entry) => {
      logs.push(entry);
    },
    now: () => {
      clock += 5;
      return clock;
    },
    sleep: (ms) => {
      sleeps.push(ms);
      if (self) sleepStatuses.push(self.status());
      return Promise.resolve();
    },
    ...options.overrides,
  });
  self = loop;
  active.push(loop);
  return { loop, events, telegram, forwarder, store, logs, sleeps, sleepStatuses };
}

async function waitFor(condition: () => boolean, label: string): Promise<void> {
  for (let spin = 0; spin < MAX_SPINS; spin += 1) {
    if (condition()) return;
    await new Promise((done) => setImmediate(done));
  }
  throw new Error(`timed out waiting for ${label}`);
}

function updateEntries(logs: InboxLogEntry[]): InboxUpdateLogEntry[] {
  return logs.filter((entry): entry is InboxUpdateLogEntry => "update_id" in entry);
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

describe("inbox loop constants", () => {
  it("exports the backoff, alert threshold, answer text and log file name", () => {
    expect([...BACKOFF_MS]).toEqual([1000, 2000, 5000, 15000, 30000]);
    expect(FAILURE_ALERT_AFTER).toBe(5);
    expect(CALLBACK_RECEIVED_TEXT).toBe("Đã nhận");
    expect(TELEGRAM_INBOX_LOG_FILE_NAME).toBe("telegram_inbox.jsonl");
  });
});

describe("TGL-1 answering callback buttons", () => {
  it("answers a known chat's button before forwarding, in under a second, while n8n hangs; stop() still returns", async () => {
    const h = setup([[messageUpdate(1)], [callbackUpdate(2, "q2")]], {
      respond: (id) => (id === 2 ? new Promise<ForwardResult>(() => undefined) : OK_KNOWN_CHAT),
    });
    let answeredAt = 0;
    h.telegram.onAnswer = () => {
      answeredAt = performance.now();
    };
    h.loop.start();
    await waitFor(() => h.events.includes("forward:2"), "forward of update 2");

    expect(h.events).toEqual(["forward:1", "answer:q2", "forward:2"]);
    expect(h.telegram.answers).toEqual([{ id: "q2", text: CALLBACK_RECEIVED_TEXT }]);
    const batchReturnedAt = h.telegram.returnedAt[1] ?? Number.NaN;
    expect(answeredAt - batchReturnedAt).toBeLessThan(1000);

    await h.loop.stop();
    expect(h.loop.status().running).toBe(false);
    // The hanging update was never confirmed.
    expect(h.store.writes).toEqual([2]);
  });

  it("forwards first and answers afterwards when the allowed chat is not known yet", async () => {
    const h = setup([[callbackUpdate(1, "q1")]]);
    h.loop.start();
    await waitFor(() => h.telegram.answers.length === 1, "answer");
    expect(h.events).toEqual(["forward:1", "answer:q1"]);
    expect(h.telegram.answers[0]?.text).toBe(CALLBACK_RECEIVED_TEXT);
  });

  it("does not answer an unknown chat's button when n8n reports no chat id", async () => {
    const h = setup([[callbackUpdate(1, "q1")], [messageUpdate(2)]], { respond: () => ({ ok: true, chatId: null }) });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 3, "third poll");
    expect(h.telegram.answers).toEqual([]);
    expect(h.forwarder.forwarded).toEqual([1, 2]);
  });

  it("does not answer an unknown chat's button when the forward fails", async () => {
    const h = setup([[callbackUpdate(1, "q1")]], { respond: () => ({ ok: false, status: 500, reason: "http" }) });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.telegram.answers).toEqual([]);
  });

  it("never answers a button from another chat but still forwards it", async () => {
    const h = setup([[messageUpdate(1), callbackUpdate(2, "q2", OTHER_CHAT_ID)]]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.forwarder.forwarded).toEqual([1, 2]);
    expect(h.telegram.answers).toEqual([]);
  });

  it("never answers another chat's button even when it is the first update after start", async () => {
    const h = setup([[callbackUpdate(1, "q1", OTHER_CHAT_ID)]]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.forwarder.forwarded).toEqual([1]);
    expect(h.telegram.answers).toEqual([]);
  });

  it("answers the same query once even when the update is delivered again after a forward failure", async () => {
    const h = setup([[messageUpdate(1)], [callbackUpdate(2, "q2")], [callbackUpdate(2, "q2")]], {
      initialOffset: 1,
      respond: (id, attempt) => (id === 2 && attempt === 1 ? { ok: false, status: null, reason: "timeout" } : OK_KNOWN_CHAT),
    });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 4, "fourth poll");
    expect(h.forwarder.forwarded).toEqual([1, 2, 2]);
    expect(h.telegram.answers.map((a) => a.id)).toEqual(["q2"]);
    expect(h.telegram.polls.map((p) => p.offset)).toEqual([1, 2, 2, 3]);
  });

  it("forwards the button even when answering it fails, and logs the answer error code", async () => {
    const h = setup([[messageUpdate(1), callbackUpdate(2, "q2")]]);
    h.telegram.answerImpl = () => Promise.reject(new TelegramError(TelegramErrorCode.Network, "x", "y"));
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.forwarder.forwarded).toEqual([1, 2]);
    const entry = updateEntries(h.logs).find((e) => e.update_id === 2);
    expect(entry?.answer_error).toBe(TelegramErrorCode.Network);
    expect(entry?.answered_at).toBeNull();
    expect(h.store.writes).toEqual([2, 3]);
  });

  it("forwards without answering a callback that has no message chat", async () => {
    const h = setup([[messageUpdate(1), { update_id: 2, callback_query: { id: "q2", data: CALLBACK_DATA } }]]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.forwarder.forwarded).toEqual([1, 2]);
    expect(h.telegram.answers).toEqual([]);
  });
});

describe("TGL-2 offset and ordering", () => {
  it("reads the offset at start, long-polls from it and writes it after each accepted update", async () => {
    const h = setup([[messageUpdate(40), messageUpdate(41)]], { initialOffset: 40 });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.store.reads).toBe(1);
    expect(h.telegram.polls[0]?.offset).toBe(40);
    expect(h.telegram.polls[0]?.longPoll).toBe(true);
    expect(h.telegram.polls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(h.store.writes).toEqual([41, 42]);
    expect(h.telegram.polls[1]?.offset).toBe(42);
  });

  it("starts from offset 0 when no offset was saved", async () => {
    const h = setup([]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 1, "first poll");
    expect(h.telegram.polls[0]?.offset).toBe(0);
  });

  it("keeps the offset when n8n refuses, delivers the same update again and moves only after 2xx", async () => {
    const h = setup([[messageUpdate(10)], [messageUpdate(10)]], {
      initialOffset: 10,
      respond: (_id, attempt) => (attempt === 1 ? { ok: false, status: 500, reason: "http" } : OK_KNOWN_CHAT),
    });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 3, "third poll");
    expect(h.telegram.polls.map((p) => p.offset)).toEqual([10, 10, 11]);
    expect(h.forwarder.forwarded).toEqual([10, 10]);
    expect(h.store.writes).toEqual([11]);
    expect(h.sleeps).toEqual([BACKOFF_MS[0]]);
  });

  it("forwards a batch strictly in update_id order", async () => {
    const h = setup([[messageUpdate(7), messageUpdate(5), messageUpdate(6)]], { initialOffset: 5 });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.forwarder.forwarded).toEqual([5, 6, 7]);
    expect(h.store.writes).toEqual([6, 7, 8]);
    expect(h.telegram.polls[1]?.offset).toBe(8);
  });

  it("stops the rest of the batch when one forward fails in the middle", async () => {
    const h = setup([[messageUpdate(5), messageUpdate(6), messageUpdate(7)], [messageUpdate(6), messageUpdate(7)]], {
      initialOffset: 5,
      respond: (id, attempt) => (id === 6 && attempt === 1 ? { ok: false, status: null, reason: "network" } : OK_KNOWN_CHAT),
    });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 3, "third poll");
    expect(h.forwarder.forwarded).toEqual([5, 6, 6, 7]);
    expect(h.telegram.polls.map((p) => p.offset)).toEqual([5, 6, 8]);
    expect(h.store.writes).toEqual([6, 7, 8]);
  });

  it("keeps running on the in-memory offset when saving the offset fails", async () => {
    const h = setup([[messageUpdate(1)], [messageUpdate(2)]], { initialOffset: 1 });
    h.store.failWrites = true;
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 3, "third poll");
    expect(h.telegram.polls.map((p) => p.offset)).toEqual([1, 2, 3]);
    expect(h.store.writes).toEqual([2, 3]);
    const entry = updateEntries(h.logs).find((e) => e.update_id === 1);
    expect(entry?.offset_error).toBe(InboxErrorCode.OffsetWriteFailed);
    expect(h.loop.status().running).toBe(true);
  });
});

describe("TGL-8 getUpdates failures and status", () => {
  it("backs off on 409, 502, network and timeout errors without moving the offset, then resets on success", async () => {
    const h = setup(
      [
        new TelegramError(TelegramErrorCode.PollConflict, "x", "y"),
        new TelegramError(TelegramErrorCode.Rejected, "x", "y"),
        new TelegramError(TelegramErrorCode.Network, "x", "y"),
        new TelegramError(TelegramErrorCode.Timeout, "x", "y"),
        new TelegramError(TelegramErrorCode.WebhookSet, "x", "y"),
        new TelegramError(TelegramErrorCode.Network, "x", "y"),
        new TypeError("unexpected"),
        [],
      ],
      { initialOffset: 42, overrides: { failureAlertAfter: 100 } },
    );
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 9, "ninth poll");
    expect(h.sleeps).toEqual([1000, 2000, 5000, 15000, 30000, 30000, 30000]);
    expect(h.sleepStatuses.map((s) => s.consecutive_failures)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(h.sleepStatuses.map((s) => s.last_error_code)).toEqual([
      TelegramErrorCode.PollConflict,
      TelegramErrorCode.Rejected,
      TelegramErrorCode.Network,
      TelegramErrorCode.Timeout,
      TelegramErrorCode.WebhookSet,
      TelegramErrorCode.Network,
      InboxErrorCode.Unexpected,
    ]);
    expect(h.telegram.polls.every((p) => p.offset === 42)).toBe(true);
    expect(h.store.writes).toEqual([]);
    const status = h.loop.status();
    expect(status.consecutive_failures).toBe(0);
    expect(status.last_error_code).toBeNull();
    expect(status.last_ok_at).toMatch(ISO);
  });

  it("records the Telegram error code of a failed poll", async () => {
    const h = setup([new TelegramError(TelegramErrorCode.PollConflict, "x", "y")]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.loop.status()).toMatchObject({ running: true, consecutive_failures: 1, last_error_code: TelegramErrorCode.PollConflict, last_ok_at: null });
  });

  it("reports status before start, after an accepted update and after a refused one", async () => {
    const h = setup([[messageUpdate(1)], [messageUpdate(2)]], {
      respond: (id) => (id === 2 ? { ok: false, status: 503, reason: "http" } : OK_KNOWN_CHAT),
    });
    expect(h.loop.status()).toEqual({ running: false, last_ok_at: null, last_error_code: null, consecutive_failures: 0, n8n_reachable: null });

    h.loop.start();
    expect(h.loop.status().running).toBe(true);
    await waitFor(() => h.telegram.polls.length === 3, "third poll after the refusal backoff");
    expect(h.sleeps).toEqual([BACKOFF_MS[0]]);
    const status = h.loop.status();
    expect(status.running).toBe(true);
    expect(status.n8n_reachable).toBe(false);
    expect(status.consecutive_failures).toBe(1);
    expect(status.last_error_code).toBe(InboxErrorCode.ForwardHttp);
    expect(status.last_ok_at).toMatch(ISO);
  });

  it("marks n8n reachable after an accepted update", async () => {
    const h = setup([[messageUpdate(1)]]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    expect(h.loop.status()).toMatchObject({ n8n_reachable: true, consecutive_failures: 0, last_error_code: null });
  });

  it("maps forward network and timeout failures to their own codes", async () => {
    const h = setup([[messageUpdate(1)], [messageUpdate(1)]], {
      respond: (_id, attempt) => ({ ok: false, status: null, reason: attempt === 1 ? "network" : "timeout" }),
    });
    h.loop.start();
    await waitFor(() => h.sleeps.length === 2, "second backoff");
    expect(h.sleepStatuses.map((s) => s.last_error_code)).toEqual([InboxErrorCode.ForwardNetwork, InboxErrorCode.ForwardTimeout]);
    expect(h.sleepStatuses.map((s) => s.n8n_reachable)).toEqual([false, false]);
    expect(h.sleeps).toEqual([1000, 2000]);
  });

  it("logs one failure-streak alert when failures reach the threshold, and calls the alert hook once", async () => {
    const alerts: number[] = [];
    const errors = Array.from({ length: 5 }, () => new TelegramError(TelegramErrorCode.Network, "x", "y"));
    const h = setup(errors, { overrides: { failureAlertAfter: 3, onFailureAlert: (s) => alerts.push(s.consecutive_failures) } });
    h.loop.start();
    await waitFor(() => h.sleeps.length === 5, "five backoffs");
    expect(alerts).toEqual([3]);
    const streaks = h.logs.filter((entry) => "event" in entry);
    expect(streaks).toHaveLength(1);
    expect(streaks[0]).toMatchObject({ event: "failure_streak", error_code: TelegramErrorCode.Network, consecutive_failures: 3 });
  });

  it("chatId() is null until n8n reports the allowed chat, then returns it (TGL-8 alert target)", async () => {
    const h = setup([[messageUpdate(11)]]);
    expect(h.loop.chatId()).toBeNull();
    h.loop.start();
    await waitFor(() => h.forwarder.forwarded.length === 1, "first forward");
    await waitFor(() => h.loop.chatId() !== null, "chat learned");
    expect(h.loop.chatId()).toBe(CHAT_ID_TEXT);
  });

  it("buildFailureAlertText names the error and the count, tells what to check, and never carries a secret", () => {
    const status: InboxStatus = { running: true, last_ok_at: null, last_error_code: InboxErrorCode.ForwardHttp, consecutive_failures: 5, n8n_reachable: false };
    const text = buildFailureAlertText(status);
    expect(text).toContain(InboxErrorCode.ForwardHttp);
    expect(text).toContain("5");
    expect(text).toContain("telegram_poller");
    expect(text).not.toContain(FAKE_TOKEN);
    expect(buildFailureAlertText({ ...status, last_error_code: null })).toContain("không rõ");
  });

  it("stop() aborts a pending long poll promptly and does not count it as a failure", async () => {
    const h = setup([]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 1, "first poll");
    const signal = h.telegram.polls[0]?.signal;
    const started = performance.now();
    await h.loop.stop();
    expect(performance.now() - started).toBeLessThan(500);
    expect(signal?.aborted).toBe(true);
    expect(h.loop.status()).toMatchObject({ running: false, consecutive_failures: 0, last_error_code: null });
  });

  it("stop() interrupts a backoff wait", async () => {
    let sleeping = false;
    const h = setup([new TelegramError(TelegramErrorCode.Network, "x", "y")], {
      overrides: {
        sleep: (_ms, signal) =>
          new Promise<void>((done) => {
            sleeping = true;
            signal.addEventListener("abort", () => done(), { once: true });
          }),
      },
    });
    h.loop.start();
    await waitFor(() => sleeping, "backoff wait");
    await h.loop.stop();
    expect(h.loop.status().running).toBe(false);
    expect(h.telegram.polls).toHaveLength(1);
  });

  it("start() twice is a no-op", async () => {
    const h = setup([]);
    h.loop.start();
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 1, "first poll");
    for (let spin = 0; spin < 50; spin += 1) await new Promise((done) => setImmediate(done));
    expect(h.telegram.polls).toHaveLength(1);
    expect(h.store.reads).toBe(1);
  });

  it("stop() before start() resolves at once", async () => {
    const h = setup([]);
    await h.loop.stop();
    expect(h.loop.status().running).toBe(false);
  });

  it("uses a real abortable default sleep when none is injected", async () => {
    const events: string[] = [];
    const telegram = new FakeTelegram([new TelegramError(TelegramErrorCode.Network, "x", "y")], events);
    const loop = createInboxLoop({ telegram, forwarder: new FakeForwarder(events), offsetStore: new MemoryOffsetStore(), log: () => undefined, backoffMs: [60_000] });
    active.push(loop);
    loop.start();
    await waitFor(() => loop.status().consecutive_failures === 1, "first failure");
    const started = performance.now();
    await loop.stop();
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("TGL-7 inbox log", () => {
  it("writes one entry per update with timings and no message text, callback data, names or token", async () => {
    const h = setup([[messageUpdate(1), callbackUpdate(2, "q2"), { update_id: 3 }]]);
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 2, "second poll");
    const entries = updateEntries(h.logs);
    expect(entries.map((e) => [e.update_id, e.kind])).toEqual([
      [1, "message"],
      [2, "callback"],
      [3, "other"],
    ]);
    for (const entry of entries) {
      expect(entry.received_at).toMatch(ISO);
      expect(entry.forwarded_at).toMatch(ISO);
      expect(entry.n8n_status).toBe("ok");
      expect(Object.keys(entry).sort()).toEqual(["answered_at", "forwarded_at", "kind", "n8n_status", "received_at", "update_id"]);
    }
    // All updates of one batch share the moment getUpdates returned.
    expect(new Set(entries.map((e) => e.received_at)).size).toBe(1);
    expect(entries[0]?.answered_at).toBeNull();
    expect(entries[1]?.answered_at).toMatch(ISO);
    expect(Date.parse(entries[1]?.answered_at ?? "")).toBeGreaterThanOrEqual(Date.parse(entries[1]?.received_at ?? ""));

    const text = JSON.stringify(h.logs);
    for (const forbidden of [MESSAGE_TEXT, CALLBACK_DATA, SENDER_NAME, FAKE_TOKEN, "q2", CHAT_ID_TEXT]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("logs the n8n status or failure reason and no forwarded_at for a refused update", async () => {
    const h = setup([[messageUpdate(1)], [messageUpdate(1)]], {
      respond: (_id, attempt) => (attempt === 1 ? { ok: false, status: 502, reason: "http" } : { ok: false, status: null, reason: "network" }),
    });
    h.loop.start();
    await waitFor(() => updateEntries(h.logs).length === 2, "two entries");
    const entries = updateEntries(h.logs);
    expect(entries.map((e) => e.n8n_status)).toEqual([502, "network"]);
    expect(entries.map((e) => e.forwarded_at)).toEqual([null, null]);
  });

  it("keeps running when the log sink throws", async () => {
    const h = setup([[messageUpdate(1)], [messageUpdate(2)]], {
      overrides: {
        log: () => {
          throw new Error("sink broken");
        },
      },
    });
    h.loop.start();
    await waitFor(() => h.telegram.polls.length === 3, "third poll");
    expect(h.forwarder.forwarded).toEqual([1, 2]);
  });
});

describe("inbox log writer", () => {
  let dataRoot: string | undefined;

  afterEach(async () => {
    if (dataRoot) await rm(dataRoot, { recursive: true, force: true });
    dataRoot = undefined;
  });

  it("appends one JSON line per entry to logs/telegram_inbox.jsonl", async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "camflow-inbox-"));
    const write = createInboxLogWriter({ dataRoot });
    const first: InboxUpdateLogEntry = {
      update_id: 1,
      kind: "message",
      received_at: "2026-12-10T02:00:00.000Z",
      answered_at: null,
      forwarded_at: "2026-12-10T02:00:00.010Z",
      n8n_status: "ok",
    };
    await write(first);
    await write({ ...first, update_id: 2 });
    const lines = (await readFile(join(dataRoot, "logs", TELEGRAM_INBOX_LOG_FILE_NAME), "utf8")).trim().split("\n");
    expect(lines.map((line) => (JSON.parse(line) as { update_id: number }).update_id)).toEqual([1, 2]);
  });

  it("reports a write failure through onError and never rejects", async () => {
    dataRoot = await mkdtemp(join(tmpdir(), "camflow-inbox-"));
    // A file where the logs folder should be makes mkdir fail.
    await writeFile(join(dataRoot, "logs"), "not a folder", "utf8");
    const errors: unknown[] = [];
    const write = createInboxLogWriter({ dataRoot, onError: (error) => errors.push(error) });
    await expect(write({ event: "failure_streak", at: "2026-12-10T02:00:00.000Z", error_code: null, consecutive_failures: 5 })).resolves.toBeUndefined();
    expect(errors).toHaveLength(1);
  });
});

describe("MNU-11 owner chat reported to onChatId", () => {
  it("reports the chat n8n names on each accepted update, never on a refused one", async () => {
    const reported: string[] = [];
    // Telegram delivers update 2 again after n8n refused it once.
    const h = setup([[messageUpdate(1)], [messageUpdate(2)], [messageUpdate(2)]], {
      respond: (id, attempt) => (id === 2 && attempt === 1 ? { ok: false, status: 500, reason: "http" } : OK_KNOWN_CHAT),
      overrides: { onChatId: (chatId) => reported.push(chatId) },
    });
    h.loop.start();
    await waitFor(() => h.store.value === 3, "both accepted");
    expect(h.forwarder.forwarded).toEqual([1, 2, 2]);
    expect(reported).toEqual([CHAT_ID_TEXT, CHAT_ID_TEXT]);
  });

  it("does not report when n8n names no chat", async () => {
    const reported: string[] = [];
    const h = setup([[messageUpdate(1)]], { respond: () => ({ ok: true, chatId: null }), overrides: { onChatId: (chatId) => reported.push(chatId) } });
    h.loop.start();
    await waitFor(() => h.store.value === 2, "accepted");
    expect(reported).toEqual([]);
  });

  it("a throwing onChatId never stops the loop", async () => {
    const h = setup([[messageUpdate(1)], [messageUpdate(2)]], {
      overrides: {
        onChatId: () => {
          throw new Error("boom");
        },
      },
    });
    h.loop.start();
    await waitFor(() => h.store.value === 3, "both accepted");
    expect(h.forwarder.forwarded).toEqual([1, 2]);
  });

  it("wired to createBotCommandsSync (as server.ts does): set once when the chat is first known", async () => {
    const holder: { sync?: (chatId: string) => Promise<void> } = {};
    const h = setup([[messageUpdate(1)], [messageUpdate(2)], [messageUpdate(3)]], { overrides: { onChatId: (chatId) => void holder.sync?.(chatId) } });
    holder.sync = createBotCommandsSync({ telegram: h.telegram, log: () => undefined });
    h.loop.start();
    await waitFor(() => h.store.value === 4, "three accepted");
    expect(h.telegram.commandSets).toEqual([{ chatId: CHAT_ID_TEXT, commands: BOT_COMMANDS }]);
  });

  it("a setMyCommands failure is only logged: updates keep flowing", async () => {
    const lines: string[] = [];
    const holder: { sync?: (chatId: string) => Promise<void> } = {};
    const h = setup([[messageUpdate(1)], [messageUpdate(2)]], { overrides: { onChatId: (chatId) => void holder.sync?.(chatId) } });
    h.telegram.setMyCommandsImpl = () => Promise.reject(new TelegramError(TelegramErrorCode.Timeout, "Telegram không trả lời.", "Chạy lại."));
    holder.sync = createBotCommandsSync({ telegram: h.telegram, log: (line) => lines.push(line) });
    h.loop.start();
    await waitFor(() => h.store.value === 3 && lines.length === 2, "both accepted and both failures logged");
    expect(h.forwarder.forwarded).toEqual([1, 2]);
    expect(h.loop.status().consecutive_failures).toBe(0);
    expect(lines.every((line) => line.includes(TelegramErrorCode.Timeout))).toBe(true);
  });
});
