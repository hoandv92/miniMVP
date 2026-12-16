import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";
import type { InboxStatus } from "../src/telegram/inbox-loop.js";
import {
  type SendMediaGroupInput,
  type SendMediaGroupResult,
  type SendMessageInput,
  type SendMessageResult,
  TelegramError,
  TelegramErrorCode,
  type TelegramApi,
} from "../src/telegram/client.js";

const SECRET = "q".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };

class FakeTelegram implements TelegramApi {
  offsets: number[] = [];
  deleted = 0;
  mediaGroups: SendMediaGroupInput[] = [];
  failure: TelegramError | undefined;
  updates: unknown[] = [{ update_id: 5, message: { text: "/ping" } }];

  async getUpdates(offset: number): Promise<unknown[]> {
    this.offsets.push(offset);
    if (this.failure) throw this.failure;
    return this.updates;
  }

  answers: { id: string; text: string }[] = [];
  async answerCallbackQuery(id: string, text: string): Promise<void> {
    this.answers.push({ id, text });
  }

  async deleteWebhook(): Promise<void> {
    if (this.failure) throw this.failure;
    this.deleted += 1;
  }

  downloads: string[] = [];
  async downloadFile(fileId: string, _maxBytes: number): Promise<{ data: Uint8Array; file_path: string }> {
    this.downloads.push(fileId);
    if (this.failure) throw this.failure;
    return { data: new Uint8Array([1, 2, 3, 4]), file_path: "videos/x.mp4" };
  }

  async sendMediaGroup(input: SendMediaGroupInput): Promise<SendMediaGroupResult> {
    this.mediaGroups.push(input);
    if (this.failure) throw this.failure;
    return { message_ids: input.files.map((_, idx) => 200 + idx) };
  }

  messages: SendMessageInput[] = [];
  async sendMessage(input: SendMessageInput): Promise<SendMessageResult> {
    this.messages.push(input);
    if (this.failure) throw this.failure;
    return { message_id: 300 + this.messages.length };
  }

  async setMyCommands(): Promise<void> {
    if (this.failure) throw this.failure;
  }
}

let server: Server;
let dataRoot: string;

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-tg-routes-"));
});

async function start(telegram?: TelegramApi, telegramInbox?: { status(): InboxStatus }): Promise<string> {
  server = createServer({ secret: SECRET, dataRoot, logger: silentLogger, telegram, telegramInbox });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  rmSync(dataRoot, { recursive: true, force: true });
});

const post = (base: string, path: string, body: unknown, headers: Record<string, string> = AUTH) =>
  fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

const INBOX_RUNNING: InboxStatus = { running: true, last_ok_at: null, last_error_code: null, consecutive_failures: 0, n8n_reachable: true };

describe("telegram routes", () => {
  it("get-updates is refused with 409 TELEGRAM_INBOX_RUNNING while the inbox loop runs (TGL-11)", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake, { status: () => INBOX_RUNNING });
    const res = await post(base, "/telegram/get-updates", { offset: 12 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("TELEGRAM_INBOX_RUNNING");
    expect(fake.offsets).toEqual([]);
  });

  it("get-updates still works when the inbox loop is stopped (rollback with --no-telegram-inbox)", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake, { status: () => ({ ...INBOX_RUNNING, running: false }) });
    const res = await post(base, "/telegram/get-updates", { offset: 3 });
    expect(res.status).toBe(200);
    expect(fake.offsets).toEqual([3]);
  });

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

describe("telegram save-video route (VID-1)", () => {
  it("saves a video sent with its SKU caption into video/, never overwriting, and refuses a bad caption", async () => {
    mkdirSync(join(dataRoot, "sku", "GF393"), { recursive: true });
    const fake = new FakeTelegram();
    const base = await start(fake);
    const first = (await (await post(base, "/telegram/save-video", { caption: "gf393", file_id: "F1", file_name: "clip.mp4", mime_type: "video/mp4", file_size: 4 })).json()) as Record<string, unknown>;
    expect(first).toMatchObject({ ok: true, sku: "GF393", path: "video/clip.mp4", bytes: 4 });
    expect(existsSync(join(dataRoot, "sku", "GF393", "video", "clip.mp4"))).toBe(true);
    const second = (await (await post(base, "/telegram/save-video", { caption: "GF393", file_id: "F2", file_name: "clip.mp4", file_size: 4 })).json()) as Record<string, unknown>;
    expect(second).toMatchObject({ ok: true, path: "video/clip-2.mp4" });
    const bad = (await (await post(base, "/telegram/save-video", { caption: "video mới", file_id: "F3", file_name: "clip.mp4" })).json()) as Record<string, unknown>;
    expect(bad).toMatchObject({ ok: false });
    const unknown = (await (await post(base, "/telegram/save-video", { caption: "ZZ999", file_id: "F4", file_name: "clip.mp4" })).json()) as { ok: boolean; message_vi: string };
    expect(unknown.message_vi).toContain("/intake ZZ999");
    expect(fake.downloads).toEqual(["F1", "F2"]);
    expect((await post(base, "/telegram/save-video", { caption: "GF393" })).status).toBe(400);
  });
});

describe("telegram send-media-group route", () => {
  function seedRoundImages(sku = "A0123"): void {
    const roundDir = join(dataRoot, "sku", sku, "02_images", "round_1");
    mkdirSync(roundDir, { recursive: true });
    writeFileSync(join(roundDir, "image_S1.jpg"), Buffer.from("jpg-1"));
    writeFileSync(join(roundDir, "image_S2.png"), Buffer.from("png-2"));
    writeFileSync(join(roundDir, "image_S3.webp"), Buffer.from("webp-3"));
    writeFileSync(join(roundDir, "notes.txt"), "not an image");
  }

  it("reads SKU images, relays sendMediaGroup with caption, logs sku and returns message_ids", async () => {
    seedRoundImages("A0123");
    const logs: { sku: string | null; path: string; status: number }[] = [];
    const fake = new FakeTelegram();
    server = createServer({
      secret: SECRET,
      dataRoot,
      logger: {
        write: async (entry) => {
          logs.push({ sku: entry.sku, path: entry.path, status: entry.status });
        },
      },
      telegram: fake,
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const res = await post(base, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "A0123",
      files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png", "02_images/round_1/image_S3.webp"],
      caption: "A0123 · vòng 1 · bối cảnh: Bàn gỗ",
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, sku: "A0123", message_ids: [200, 201, 202] });
    expect(fake.mediaGroups).toHaveLength(1);
    expect(fake.mediaGroups[0]?.chatId).toBe("-100123");
    expect(fake.mediaGroups[0]?.caption).toBe("A0123 · vòng 1 · bối cảnh: Bàn gỗ");
    expect(fake.mediaGroups[0]?.files.map((f) => ({ fileName: f.fileName, mimeType: f.mimeType, bytes: f.data.length }))).toEqual([
      { fileName: "image_S1.jpg", mimeType: "image/jpeg", bytes: 5 },
      { fileName: "image_S2.png", mimeType: "image/png", bytes: 5 },
      { fileName: "image_S3.webp", mimeType: "image/webp", bytes: 6 },
    ]);
    await new Promise((r) => setTimeout(r, 10));
    expect(logs[0]).toEqual({ sku: "A0123", path: "/telegram/send-media-group", status: 200 });
  });

  it("rejects malformed bodies (file count <2 or >10, long caption, empty chat_id, extra key) with 400", async () => {
    seedRoundImages("A0123");
    const base = await start(new FakeTelegram());
    const badBodies = [
      { chat_id: "-100123", sku: "A0123", files: ["02_images/round_1/image_S1.jpg"] },
      { chat_id: "-100123", sku: "A0123", files: Array.from({ length: 11 }, () => "02_images/round_1/image_S1.jpg") },
      { chat_id: "", sku: "A0123", files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"] },
      { chat_id: "-100123", sku: "A0123", files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"], caption: "x".repeat(1025) },
      { chat_id: "-100123", sku: "A0123", files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"], extra: 1 },
      { chat_id: "-100123", sku: "A0123", files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"], sku_pattern: "(" },
    ];
    for (const body of badBodies) {
      const res = await post(base, "/telegram/send-media-group", body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BODY_INVALID");
    }
  });

  it("enforces SKU pattern, path guard, image extension, file existence and total size limit", async () => {
    seedRoundImages("A0123");
    const base = await start(new FakeTelegram());

    const badSku = await post(base, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "bad",
      files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"],
    });
    expect(badSku.status).toBe(422);
    expect(((await badSku.json()) as { error: { code: string } }).error.code).toBe("SKU_INVALID");

    const badPath = await post(base, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "A0123",
      files: ["02_images/round_1/image_S1.jpg", "../secret.jpg"],
    });
    expect(badPath.status).toBe(400);
    expect(((await badPath.json()) as { error: { code: string } }).error.code).toBe("PATH_INVALID");

    const badExt = await post(base, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "A0123",
      files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/notes.txt"],
    });
    expect(badExt.status).toBe(400);
    expect(((await badExt.json()) as { error: { code: string } }).error.code).toBe("EXTENSION_NOT_ALLOWED");

    const missing = await post(base, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "A0123",
      files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/missing.jpg"],
    });
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: { code: string } }).error.code).toBe("SKU_FILE_NOT_FOUND");

    // Exceeding 45 MB total is rejected before reading all buffers into Telegram.
    const bigDir = join(dataRoot, "sku", "B0001", "02_images", "round_1");
    mkdirSync(bigDir, { recursive: true });
    writeFileSync(join(bigDir, "big_1.jpg"), Buffer.alloc(23 * 1024 * 1024));
    writeFileSync(join(bigDir, "big_2.jpg"), Buffer.alloc(23 * 1024 * 1024));
    const tooLarge = await post(base, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "B0001",
      files: ["02_images/round_1/big_1.jpg", "02_images/round_1/big_2.jpg"],
    });
    expect(tooLarge.status).toBe(400);
    expect(((await tooLarge.json()) as { error: { code: string } }).error.code).toBe("BODY_TOO_LARGE");
  });

  it("returns 503 when telegram client is missing and 502 when Telegram refuses", async () => {
    seedRoundImages("A0123");
    const noTgBase = await start(undefined);
    const unavailable = await post(noTgBase, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "A0123",
      files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"],
    });
    expect(unavailable.status).toBe(503);
    expect(((await unavailable.json()) as { error: { code: string } }).error.code).toBe("TELEGRAM_UNAVAILABLE");

    await new Promise<void>((resolve) => server.close(() => resolve()));
    const fake = new FakeTelegram();
    fake.failure = new TelegramError(TelegramErrorCode.Rejected, "Telegram từ chối.", "Kiểm chat_id.");
    const tgBase = await start(fake);
    const refused = await post(tgBase, "/telegram/send-media-group", {
      chat_id: "-100123",
      sku: "A0123",
      files: ["02_images/round_1/image_S1.jpg", "02_images/round_1/image_S2.png"],
    });
    expect(refused.status).toBe(502);
    expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("TELEGRAM_REJECTED");
  });
});
describe("telegram send-message route (TSK-2: the last prompt message repeats the approval keyboard)", () => {
  const keyboard = [
    [
      { text: "Duyệt", callback_data: "a:abcd1234:ok" },
      { text: "Góp ý", callback_data: "a:abcd1234:fb" },
    ],
    [{ text: "Lấy prompt", callback_data: "a:abcd1234:prompt" }],
  ];

  it("sends the text with its inline keyboard rows and answers the message id", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", { chat_id: "555", text: "Prompt &lt;1&gt;", parse_mode: "HTML", buttons: keyboard });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, message_id: 301 });
    expect(fake.messages).toEqual([{ chatId: "555", text: "Prompt &lt;1&gt;", parseMode: "HTML", buttons: keyboard }]);
  });

  it("sends a plain message when there are no buttons (absent or empty)", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    expect((await post(base, "/telegram/send-message", { chat_id: "555", text: "a" })).status).toBe(200);
    expect((await post(base, "/telegram/send-message", { chat_id: "555", text: "b", buttons: [] })).status).toBe(200);
    expect(fake.messages).toEqual([
      { chatId: "555", text: "a" },
      { chatId: "555", text: "b" },
    ]);
  });

  it.each([
    { text: "x" },
    { chat_id: "555", text: "" },
    { chat_id: "555", text: "x".repeat(16_385) },
    { chat_id: "555", text: "x", parse_mode: "Markdown" },
    { chat_id: "555", text: "x", buttons: [[]] },
    { chat_id: "555", text: "x", buttons: [[{ text: "", callback_data: "a:b:c" }]] },
    { chat_id: "555", text: "x", buttons: [[{ text: "Duyệt", callback_data: "" }]] },
    { chat_id: "555", text: "x", buttons: [[{ text: "Duyệt", callback_data: `a:${"é".repeat(32)}` }]] },
    { chat_id: "555", text: "x", buttons: [[{ text: "Duyệt", callback_data: "a:b:ok", url: "https://example.com" }]] },
    { chat_id: "555", text: "x", buttons: Array.from({ length: 11 }, () => [{ text: "a", callback_data: "a:b:ok" }]) },
    { chat_id: "555", text: "x", buttons: [Array.from({ length: 9 }, () => ({ text: "a", callback_data: "a:b:ok" }))] },
    { chat_id: "555", text: "x", extra: 1 },
  ])("rejects body %j with 400 and sends nothing", async (body) => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BODY_INVALID");
    expect(fake.messages).toEqual([]);
  });

  it("returns 503 without a client and 502 with Telegram's own message when Telegram refuses", async () => {
    const unavailable = await post(await start(undefined), "/telegram/send-message", { chat_id: "555", text: "x" });
    expect(unavailable.status).toBe(503);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const fake = new FakeTelegram();
    fake.failure = new TelegramError(TelegramErrorCode.Rejected, "Telegram từ chối yêu cầu (mã 400).", "Chạy lại.");
    const refused = await post(await start(fake), "/telegram/send-message", { chat_id: "555", text: "x", buttons: keyboard });
    expect(refused.status).toBe(502);
    expect(((await refused.json()) as { error: { code: string } }).error).toEqual({ code: "TELEGRAM_REJECTED", message_vi: "Telegram từ chối yêu cầu (mã 400).", action_vi: "Chạy lại." });
  });
});

describe("telegram send-message route: menu keyboards, force reply and replies (MNU-1, MNU-4, MNU-8)", () => {
  const menuRows = [
    ["📋 Bảng việc", "📥 Nhập SKU", "📦 Sản phẩm"],
    ["🖼 Hình ảnh", "✍️ Viết bài", "🚀 Đăng & QC"],
  ];
  const inline = [[{ text: "Mở", callback_data: "m:open:abcd1234" }]];

  it("relays a reply keyboard of labels (MNU-1)", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", { chat_id: "555", text: "Menu", reply_keyboard: menuRows });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, message_id: 301 });
    expect(fake.messages).toEqual([{ chatId: "555", text: "Menu", replyKeyboard: menuRows }]);
  });

  it("relays force_reply with or without a placeholder (MNU-8)", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const asked = await post(base, "/telegram/send-message", { chat_id: "555", text: "🖼 Ý tưởng ảnh mới · H0422", force_reply: { input_field_placeholder: "Bãi biển" } });
    expect(asked.status).toBe(200);
    expect((await post(base, "/telegram/send-message", { chat_id: "555", text: "🔎 Gõ mã SKU · images", force_reply: {} })).status).toBe(200);
    expect(fake.messages).toEqual([
      { chatId: "555", text: "🖼 Ý tưởng ảnh mới · H0422", forceReply: { placeholder: "Bãi biển" } },
      { chatId: "555", text: "🔎 Gõ mã SKU · images", forceReply: {} },
    ]);
  });

  it("relays reply_to_message_id with any one keyboard kind or none (MNU-4)", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    expect((await post(base, "/telegram/send-message", { chat_id: "555", text: "a", reply_to_message_id: 4242, buttons: inline })).status).toBe(200);
    expect((await post(base, "/telegram/send-message", { chat_id: "555", text: "b", reply_to_message_id: 7 })).status).toBe(200);
    expect(fake.messages).toEqual([
      { chatId: "555", text: "a", replyToMessageId: 4242, buttons: inline },
      { chatId: "555", text: "b", replyToMessageId: 7 },
    ]);
  });

  it("treats an empty buttons array as no keyboard, so it may go with another kind", async () => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", { chat_id: "555", text: "Menu", buttons: [], reply_keyboard: menuRows });
    expect(res.status).toBe(200);
    expect(fake.messages).toEqual([{ chatId: "555", text: "Menu", replyKeyboard: menuRows }]);
  });

  it.each([
    { label: "inline + reply keyboard", body: { buttons: inline, reply_keyboard: menuRows } },
    { label: "inline + force reply", body: { buttons: inline, force_reply: {} } },
    { label: "reply keyboard + force reply", body: { reply_keyboard: menuRows, force_reply: {} } },
    { label: "all three", body: { buttons: inline, reply_keyboard: menuRows, force_reply: { input_field_placeholder: "x" } } },
  ])("rejects two keyboard kinds in one message ($label) with 400 and a Vietnamese guide", async ({ body }) => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", { chat_id: "555", text: "x", ...body });
    expect(res.status).toBe(400);
    const error = ((await res.json()) as { error: { code: string; message_vi: string; action_vi: string } }).error;
    expect(error.code).toBe("BODY_INVALID");
    expect(error.message_vi).toMatch(/một loại bàn phím/);
    expect(error.action_vi).not.toBe("");
    expect(fake.messages).toEqual([]);
  });

  it.each([
    { chat_id: "555", text: "x", reply_keyboard: [] },
    { chat_id: "555", text: "x", reply_keyboard: [[]] },
    { chat_id: "555", text: "x", reply_keyboard: [[""]] },
    { chat_id: "555", text: "x", reply_keyboard: [["   "]] },
    { chat_id: "555", text: "x", reply_keyboard: [["a".repeat(65)]] },
    { chat_id: "555", text: "x", reply_keyboard: [[{ text: "Menu" }]] },
    { chat_id: "555", text: "x", reply_keyboard: Array.from({ length: 11 }, () => ["a"]) },
    { chat_id: "555", text: "x", reply_keyboard: [Array.from({ length: 9 }, () => "a")] },
    { chat_id: "555", text: "x", force_reply: true },
    { chat_id: "555", text: "x", force_reply: { input_field_placeholder: "" } },
    { chat_id: "555", text: "x", force_reply: { input_field_placeholder: "a".repeat(65) } },
    { chat_id: "555", text: "x", force_reply: { selective: true } },
    { chat_id: "555", text: "x", reply_to_message_id: 0 },
    { chat_id: "555", text: "x", reply_to_message_id: -3 },
    { chat_id: "555", text: "x", reply_to_message_id: 1.5 },
    { chat_id: "555", text: "x", reply_to_message_id: "4242" },
  ])("rejects body %j with 400 and sends nothing", async (body) => {
    const fake = new FakeTelegram();
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", body);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BODY_INVALID");
    expect(fake.messages).toEqual([]);
  });

  it("answers 502 TELEGRAM_MESSAGE_NOT_FOUND when the replied message is gone (MNU-4)", async () => {
    const fake = new FakeTelegram();
    fake.failure = new TelegramError(TelegramErrorCode.MessageNotFound, "Tin gốc không còn.", "Gõ /status SKU.");
    const base = await start(fake);
    const res = await post(base, "/telegram/send-message", { chat_id: "555", text: "x", reply_to_message_id: 4242 });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: unknown }).error).toEqual({ code: "TELEGRAM_MESSAGE_NOT_FOUND", message_vi: "Tin gốc không còn.", action_vi: "Gõ /status SKU." });
  });
});
