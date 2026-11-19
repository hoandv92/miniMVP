import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";
import { TelegramError, TelegramErrorCode, type TelegramApi } from "../src/telegram/client.js";

const SECRET = "q".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };

class FakeTelegram implements TelegramApi {
  offsets: number[] = [];
  deleted = 0;
  failure: TelegramError | undefined;
  updates: unknown[] = [{ update_id: 5, message: { text: "/ping" } }];

  async getUpdates(offset: number): Promise<unknown[]> {
    this.offsets.push(offset);
    if (this.failure) throw this.failure;
    return this.updates;
  }

  async deleteWebhook(): Promise<void> {
    if (this.failure) throw this.failure;
    this.deleted += 1;
  }
}

let server: Server;

async function start(telegram?: TelegramApi): Promise<string> {
  server = createServer({ secret: SECRET, dataRoot: "unused", logger: silentLogger, telegram });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

const post = (base: string, path: string, body: unknown, headers: Record<string, string> = AUTH) =>
  fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

describe("telegram routes", () => {
  it("get-updates forwards the offset and returns the updates", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/get-updates", { offset: 12 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updates: fake.updates });
    expect(fake.offsets).toEqual([12]);
  });

  it.each([{ offset: -1 }, { offset: 1.5 }, { offset: "3" }, {}, { offset: 1, extra: true }])("get-updates rejects body %j with 400", async (body) => {
    const base = await start(new FakeTelegram());
    const res = await post(base, "/telegram/get-updates", body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BODY_INVALID");
  });

  it("delete-webhook answers {ok:true}", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/delete-webhook", {});
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(fake.deleted).toBe(1);
  });

  it("delete-webhook rejects a body with fields", async () => {
    const base = await start(new FakeTelegram());
    const res = await post(base, "/telegram/delete-webhook", { x: 1 });
    expect(res.status).toBe(400);
  });

  it("answers 503 TELEGRAM_UNAVAILABLE without a client while /health keeps working", async () => {
    const base = await start(undefined);
    for (const path of ["/telegram/get-updates", "/telegram/delete-webhook"]) {
      const res = await post(base, path, path.endsWith("updates") ? { offset: 0 } : {});
      expect(res.status).toBe(503);
      const json = (await res.json()) as { error: { code: string; message_vi: string; action_vi: string } };
      expect(json.error.code).toBe("TELEGRAM_UNAVAILABLE");
      expect(json.error.action_vi).toContain("TELEGRAM_BOT_TOKEN");
    }
    expect((await fetch(`${base}/health`)).status).toBe(200);
  });

  it("requires the bridge secret", async () => {
    const base = await start(new FakeTelegram());
    const res = await post(base, "/telegram/get-updates", { offset: 0 }, { "content-type": "application/json" });
    expect(res.status).toBe(401);
  });

  it("maps a Telegram refusal to 502 with its own message_vi/action_vi", async () => {
    const fake = new FakeTelegram();
    fake.failure = new TelegramError(TelegramErrorCode.WebhookSet, "Telegram còn webhook.", "Gọi delete-webhook.");
    const base = await start(fake);
    const res = await post(base, "/telegram/get-updates", { offset: 0 });
    expect(res.status).toBe(502);
    const json = (await res.json()) as { error: { code: string; message_vi: string; action_vi: string } };
    expect(json.error).toEqual({ code: "TELEGRAM_WEBHOOK_SET", message_vi: "Telegram còn webhook.", action_vi: "Gọi delete-webhook." });
  });

  it("maps delete-webhook failures to 502 too", async () => {
    const fake = new FakeTelegram();
    fake.failure = new TelegramError(TelegramErrorCode.TokenRejected, "Token sai.", "Sửa token.");
    const base = await start(fake);
    const res = await post(base, "/telegram/delete-webhook", {});
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("TELEGRAM_TOKEN_REJECTED");
  });
});