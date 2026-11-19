import { describe, expect, it } from "vitest";
import { createTelegramClient, TELEGRAM_ALLOWED_UPDATES, TelegramError, TelegramErrorCode } from "../src/telegram/client.js";

const TOKEN = "123456789:AAEhBP0av28jKz7QxYtLmNoPqRsTuVwXyZ_-1";

interface Call {
  url: string;
  init: RequestInit;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function clientWith(fetchImpl: typeof fetch, timeoutMs = 1000) {
  return createTelegramClient({ token: TOKEN, fetchImpl, timeoutMs });
}

function recording(response: () => Response): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function caught(promise: Promise<unknown>): Promise<TelegramError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(TelegramError);
    return error as TelegramError;
  }
  throw new Error("expected a rejection");
}

function expectNoToken(error: TelegramError): void {
  const everything = JSON.stringify([error.message, error.message_vi, error.action_vi, error.code, error.stack ?? "", String(error.cause ?? "")]);
  expect(everything).not.toContain(TOKEN);
  expect(everything).not.toContain(TOKEN.split(":")[1]);
}

describe("telegram client getUpdates", () => {
  it("posts offset, timeout=0 and allowed_updates to the bot URL", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: [] }));
    await clientWith(fetchImpl).getUpdates(42);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/getUpdates`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ offset: 42, timeout: 0, allowed_updates: [...TELEGRAM_ALLOWED_UPDATES] });
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("passes through only update_id, message and callback_query", async () => {
    const result = [
      { update_id: 7, message: { text: "/ping" }, edited_message: { text: "x" }, channel_post: {} },
      { update_id: 8, callback_query: { data: "a:1:ok" }, inline_query: {} },
      { message: { text: "no id" } },
      "garbage",
    ];
    const { fetchImpl } = recording(() => jsonResponse(200, { ok: true, result }));
    const updates = await clientWith(fetchImpl).getUpdates(0);
    expect(updates).toEqual([
      { update_id: 7, message: { text: "/ping" } },
      { update_id: 8, callback_query: { data: "a:1:ok" } },
    ]);
  });

  it("maps 409 to WEBHOOK_SET with its own guidance", async () => {
    const { fetchImpl } = recording(() => jsonResponse(409, { ok: false, error_code: 409, description: "Conflict: can't use getUpdates method while webhook is active" }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.WebhookSet);
    expect(error.action_vi).toContain("delete-webhook");
    expectNoToken(error);
  });

  it("maps a 409 caused by another getUpdates caller to POLL_CONFLICT, not to the webhook message", async () => {
    const { fetchImpl } = recording(() => jsonResponse(409, { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.PollConflict);
    expect(error.message_vi).not.toContain("webhook");
    expect(error.action_vi).not.toContain("delete-webhook");
    expectNoToken(error);
  });

  it("maps a 409 with an unreadable body to POLL_CONFLICT", async () => {
    const { fetchImpl } = recording(() => new Response("not json", { status: 409 }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.PollConflict);
  });

  it("maps 401 to TOKEN_REJECTED", async () => {
    const { fetchImpl } = recording(() => jsonResponse(401, { ok: false, error_code: 401, description: "Unauthorized" }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.TokenRejected);
    expect(error.action_vi).toContain("TELEGRAM_BOT_TOKEN");
    expectNoToken(error);
  });

  it("maps other refusals to REJECTED", async () => {
    const { fetchImpl } = recording(() => jsonResponse(429, { ok: false, error_code: 429, description: "Too Many Requests" }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.Rejected);
    expect(error.message_vi).toContain("429");
    expectNoToken(error);
  });

  it("hides the token when fetch fails with an error that contains the URL", async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const failure = new TypeError("fetch failed", { cause: new Error(`getaddrinfo ENOTFOUND ${String(input)}`) });
      failure.stack = `TypeError: fetch failed at ${String(input)}`;
      throw failure;
    }) as typeof fetch;
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.Network);
    expectNoToken(error);
  });

  it("maps a slow Telegram to TIMEOUT", async () => {
    const fetchImpl = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const error = await caught(clientWith(fetchImpl, 20).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.Timeout);
    expectNoToken(error);
  });

  it("maps a non-JSON answer to BAD_RESPONSE", async () => {
    const { fetchImpl } = recording(() => new Response("<html>", { status: 200 }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.BadResponse);
  });

  it("maps ok:true with a result that is not an array to BAD_RESPONSE", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { ok: true, result: {} }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.BadResponse);
  });
});

describe("telegram client deleteWebhook", () => {
  it("calls deleteWebhook on the bot URL and resolves", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: true }));
    await expect(clientWith(fetchImpl).deleteWebhook()).resolves.toBeUndefined();
    expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/deleteWebhook`);
    expect(calls[0]?.init.method).toBe("POST");
  });

  it("maps a 409 caused by another getUpdates caller to POLL_CONFLICT, not to the webhook message", async () => {
    const { fetchImpl } = recording(() => jsonResponse(409, { ok: false, error_code: 409, description: "Conflict: terminated by other getUpdates request; make sure that only one bot instance is running" }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.PollConflict);
    expect(error.message_vi).not.toContain("webhook");
    expect(error.action_vi).not.toContain("delete-webhook");
    expectNoToken(error);
  });

  it("maps a 409 with an unreadable body to POLL_CONFLICT", async () => {
    const { fetchImpl } = recording(() => new Response("not json", { status: 409 }));
    const error = await caught(clientWith(fetchImpl).getUpdates(0));
    expect(error.code).toBe(TelegramErrorCode.PollConflict);
  });

  it("maps 401 to TOKEN_REJECTED", async () => {
    const { fetchImpl } = recording(() => jsonResponse(401, { ok: false, error_code: 401 }));
    const error = await caught(clientWith(fetchImpl).deleteWebhook());
    expect(error.code).toBe(TelegramErrorCode.TokenRejected);
  });
});