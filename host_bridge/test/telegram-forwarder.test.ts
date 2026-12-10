import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createN8nForwarder, FORWARD_TIMEOUT_MARGIN_MS, FORWARD_TIMEOUT_MS, type ForwardResult, TELEGRAM_INBOX_WEBHOOK_PATH } from "../src/telegram/forwarder.js";

const SECRET = "bridge-secret-Zx9!q7Lm";
const BASE_URL = "http://127.0.0.1:5678";
const UPDATE = { update_id: 900001, callback_query: { id: "cbq-1", data: "approve:A0123" } };

interface Call {
  url: string;
  init: RequestInit;
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function recording(respond: () => Response | Promise<Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** A fetch that never answers on its own and rejects only when the signal aborts, as real fetch does. */
const hangingFetch = ((_input: string | URL | Request, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const signal = init?.signal;
    if (!signal) return;
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  })) as typeof fetch;

function forwarder(fetchImpl: typeof fetch, timeoutMs = 1000) {
  return createN8nForwarder({ baseUrl: BASE_URL, secret: SECRET, fetchImpl, timeoutMs });
}

function expectNoLeak(result: ForwardResult): void {
  const text = JSON.stringify(result);
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain(BASE_URL);
  expect(text).not.toContain("127.0.0.1");
}

describe("n8n forwarder request", () => {
  it("exports the inbox webhook path and a positive default timeout", () => {
    expect(TELEGRAM_INBOX_WEBHOOK_PATH).toBe("/webhook/telegram-update");
    expect(FORWARD_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it("waits longer than telegram_poller may run: an earlier resend would run the approval twice (review 2026-12-10)", () => {
    const workflow = JSON.parse(readFileSync(new URL("../../n8n/workflows/telegram_poller.json", import.meta.url), "utf8")) as { settings: { executionTimeout: number } };
    const executionTimeoutMs = workflow.settings.executionTimeout * 1000;
    expect(FORWARD_TIMEOUT_MS).toBeGreaterThan(executionTimeoutMs);
    expect(FORWARD_TIMEOUT_MS - executionTimeoutMs).toBeGreaterThanOrEqual(FORWARD_TIMEOUT_MARGIN_MS);
  });

  it("POSTs the update as JSON to the inbox webhook with X-Bridge-Secret", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true }));
    await forwarder(fetchImpl).forward(UPDATE);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.url).toBe(`${BASE_URL}${TELEGRAM_INBOX_WEBHOOK_PATH}`);
    expect(call?.init.method).toBe("POST");
    const headers = new Headers(call?.init.headers);
    expect(headers.get("x-bridge-secret")).toBe(SECRET);
    expect(headers.get("content-type")).toBe("application/json");
    expect(JSON.parse(String(call?.init.body))).toEqual(UPDATE);
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("does not follow redirects, so the secret header never reaches another host", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, {}));
    await forwarder(fetchImpl).forward(UPDATE);
    expect(calls[0]?.init.redirect).toBe("manual");
  });

  it("does not double the slash when the base URL ends with one", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, {}));
    await createN8nForwarder({ baseUrl: `${BASE_URL}/`, secret: SECRET, fetchImpl }).forward(UPDATE);
    expect(calls[0]?.url).toBe(`${BASE_URL}${TELEGRAM_INBOX_WEBHOOK_PATH}`);
  });
});

describe("n8n forwarder success", () => {
  it("200 with telegram_chat_id → ok with that chat id", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { telegram_chat_id: "-1001234567890" }));
    const result = await forwarder(fetchImpl).forward(UPDATE);
    expect(result).toEqual({ ok: true, chatId: "-1001234567890" });
  });

  it("200 without telegram_chat_id → ok with chatId null", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { received: true }));
    expect(await forwarder(fetchImpl).forward(UPDATE)).toEqual({ ok: true, chatId: null });
  });

  it("a non-string telegram_chat_id → chatId null", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { telegram_chat_id: 12345 }));
    expect(await forwarder(fetchImpl).forward(UPDATE)).toEqual({ ok: true, chatId: null });
  });

  it("an empty telegram_chat_id → chatId null", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { telegram_chat_id: "" }));
    expect(await forwarder(fetchImpl).forward(UPDATE)).toEqual({ ok: true, chatId: null });
  });

  it("a 2xx with a non-JSON body is still ok, chatId null", async () => {
    const { fetchImpl } = recording(() => new Response("Workflow was started", { status: 200 }));
    expect(await forwarder(fetchImpl).forward(UPDATE)).toEqual({ ok: true, chatId: null });
  });

  it("a 2xx JSON array or null body is ok, chatId null", async () => {
    const { fetchImpl: arrayFetch } = recording(() => jsonResponse(200, [{ telegram_chat_id: "1" }]));
    expect(await forwarder(arrayFetch).forward(UPDATE)).toEqual({ ok: true, chatId: null });
    const { fetchImpl: nullFetch } = recording(() => jsonResponse(200, null));
    expect(await forwarder(nullFetch).forward(UPDATE)).toEqual({ ok: true, chatId: null });
  });

  it("204 No Content is ok, chatId null", async () => {
    const { fetchImpl } = recording(() => new Response(null, { status: 204 }));
    expect(await forwarder(fetchImpl).forward(UPDATE)).toEqual({ ok: true, chatId: null });
  });
});

describe("n8n forwarder failures never throw and never leak", () => {
  it.each([[500], [401], [403], [404], [302]])("HTTP %s → ok:false reason http with the status", async (status) => {
    const { fetchImpl } = recording(() => jsonResponse(status, { message: `bad secret ${SECRET} at ${BASE_URL}` }));
    const result = await forwarder(fetchImpl).forward(UPDATE);
    expect(result).toEqual({ ok: false, status, reason: "http" });
    expectNoLeak(result);
  });

  it("a rejected fetch (connection refused) → ok:false reason network, status null", async () => {
    const fetchImpl = (async () => {
      throw new TypeError(`fetch failed: connect ECONNREFUSED ${BASE_URL}${TELEGRAM_INBOX_WEBHOOK_PATH} secret=${SECRET}`);
    }) as typeof fetch;
    const result = await forwarder(fetchImpl).forward(UPDATE);
    expect(result).toEqual({ ok: false, status: null, reason: "network" });
    expectNoLeak(result);
  });

  it("a fetch that throws synchronously → ok:false reason network", async () => {
    const fetchImpl = (() => {
      throw new Error(`boom ${SECRET}`);
    }) as unknown as typeof fetch;
    const result = await forwarder(fetchImpl).forward(UPDATE);
    expect(result).toEqual({ ok: false, status: null, reason: "network" });
    expectNoLeak(result);
  });

  it("n8n not answering within timeoutMs → ok:false reason timeout, status null", async () => {
    const started = Date.now();
    const result = await forwarder(hangingFetch, 30).forward(UPDATE);
    expect(result).toEqual({ ok: false, status: null, reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(2000);
    expectNoLeak(result);
  });

  it("an update that cannot be serialised → ok:false reason network, no fetch call", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, {}));
    const cyclic: Record<string, unknown> = { update_id: 1 };
    cyclic.self = cyclic;
    const result = await forwarder(fetchImpl).forward(cyclic);
    expect(result).toEqual({ ok: false, status: null, reason: "network" });
    expect(calls).toHaveLength(0);
  });

  it("a 2xx whose body stream fails is still ok (n8n already accepted the update)", async () => {
    const body = new ReadableStream({
      start(controller) {
        controller.error(new Error(`stream broke ${SECRET}`));
      },
    });
    const { fetchImpl } = recording(() => new Response(body, { status: 200 }));
    const result = await forwarder(fetchImpl).forward(UPDATE);
    expect(result).toEqual({ ok: true, chatId: null });
    expectNoLeak(result);
  });
});
