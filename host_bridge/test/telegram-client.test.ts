import { describe, expect, it } from "vitest";
import { createTelegramClient, TELEGRAM_ALLOWED_UPDATES, TELEGRAM_LONG_POLL_TIMEOUT_SECONDS, TelegramError, TelegramErrorCode } from "../src/telegram/client.js";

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

describe("telegram client long poll and answerCallbackQuery (TGL-1, TGL-2)", () => {
  it("long poll sends the long timeout and waits longer than it for the answer", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: [] }));
    await clientWith(fetchImpl, 50).getUpdates(5, { longPoll: true });
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ offset: 5, timeout: TELEGRAM_LONG_POLL_TIMEOUT_SECONDS, allowed_updates: [...TELEGRAM_ALLOWED_UPDATES] });
    expect(TELEGRAM_LONG_POLL_TIMEOUT_SECONDS).toBe(25);
  });

  it("the relay call (no options) still sends timeout 0", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: [] }));
    await clientWith(fetchImpl).getUpdates(5);
    expect(JSON.parse(String(calls[0]?.init.body)).timeout).toBe(0);
  });

  it("an aborted long poll rejects at once with a timeout error", async () => {
    const fetchImpl = ((_url: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      })) as typeof fetch;
    const controller = new AbortController();
    const pending = caught(clientWith(fetchImpl).getUpdates(0, { longPoll: true, signal: controller.signal }));
    controller.abort();
    const error = await pending;
    expect(error).toBeInstanceOf(TelegramError);
    expect((error as TelegramError).code).toBe(TelegramErrorCode.Timeout);
  });

  it("answerCallbackQuery posts the query id and the text", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: true }));
    await clientWith(fetchImpl).answerCallbackQuery("cb1", "Đã nhận");
    expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/answerCallbackQuery`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ callback_query_id: "cb1", text: "Đã nhận" });
  });

  it("answerCallbackQuery refusal never carries the token", async () => {
    const { fetchImpl } = recording(() => jsonResponse(400, { ok: false, error_code: 400, description: "Bad Request: query is too old" }));
    const error = await caught(clientWith(fetchImpl).answerCallbackQuery("cb1", "x"));
    expect(error).toBeInstanceOf(TelegramError);
    expectNoToken(error);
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

describe("telegram client sendMediaGroup", () => {
  it("posts multipart FormData with chat_id, media JSON and photo attachments", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: [{ message_id: 101 }, { message_id: 102 }] }));
    const result = await clientWith(fetchImpl).sendMediaGroup({
      chatId: "-100999",
      caption: "A0123 · vòng 1 · bối cảnh: Bàn gỗ",
      files: [
        { fileName: "image_S1.jpg", mimeType: "image/jpeg", data: new Uint8Array([1, 2, 3]) },
        { fileName: "image_S2.png", mimeType: "image/png", data: new Uint8Array([4, 5, 6, 7]) },
      ],
    });
    expect(result).toEqual({ message_ids: [101, 102] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMediaGroup`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    const body = calls[0]?.init.body;
    expect(body).toBeInstanceOf(FormData);
    const form = body as FormData;
    expect(form.get("chat_id")).toBe("-100999");
    expect(JSON.parse(String(form.get("media")))).toEqual([
      { type: "photo", media: "attach://photo_0", caption: "A0123 · vòng 1 · bối cảnh: Bàn gỗ" },
      { type: "photo", media: "attach://photo_1" },
    ]);
    const p0 = form.get("photo_0") as File;
    const p1 = form.get("photo_1") as File;
    expect(p0.name).toBe("image_S1.jpg");
    expect(p0.type).toBe("image/jpeg");
    expect(new Uint8Array(await p0.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(p1.name).toBe("image_S2.png");
    expect(p1.type).toBe("image/png");
    expect(new Uint8Array(await p1.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6, 7]));
  });

  it("omits caption when caption is omitted or empty", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: [{ message_id: 11 }, { message_id: 12 }] }));
    await clientWith(fetchImpl).sendMediaGroup({
      chatId: "555",
      files: [
        { fileName: "a.jpg", mimeType: "image/jpeg", data: new Uint8Array([1]) },
        { fileName: "b.jpg", mimeType: "image/jpeg", data: new Uint8Array([2]) },
      ],
    });
    const form = calls[0]?.init.body as FormData;
    expect(JSON.parse(String(form.get("media")))).toEqual([
      { type: "photo", media: "attach://photo_0" },
      { type: "photo", media: "attach://photo_1" },
    ]);
  });

  it("maps slow sendMediaGroup to TIMEOUT using mediaTimeoutMs without leaking the token", async () => {
    const fetchImpl = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const client = createTelegramClient({ token: TOKEN, fetchImpl, timeoutMs: 5000, mediaTimeoutMs: 20 });
    const error = await caught(
      client.sendMediaGroup({
        chatId: "555",
        files: [
          { fileName: "a.jpg", mimeType: "image/jpeg", data: new Uint8Array([1]) },
          { fileName: "b.jpg", mimeType: "image/jpeg", data: new Uint8Array([2]) },
        ],
      }),
    );
    expect(error.code).toBe(TelegramErrorCode.Timeout);
    expectNoToken(error);
  });

  it("maps non-array result or missing message_id to BAD_RESPONSE without leaking the token", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { ok: true, result: [{ wrong: true }] }));
    const error = await caught(
      clientWith(fetchImpl).sendMediaGroup({
        chatId: "555",
        files: [
          { fileName: "a.jpg", mimeType: "image/jpeg", data: new Uint8Array([1]) },
          { fileName: "b.jpg", mimeType: "image/jpeg", data: new Uint8Array([2]) },
        ],
      }),
    );
    expect(error.code).toBe(TelegramErrorCode.BadResponse);
    expectNoToken(error);
  });
});
describe("telegram client sendMessage (TSK-2)", () => {
  const keyboard = [[{ text: "Duyệt", callback_data: "a:abcd1234:ok" }], [{ text: "Huỷ", callback_data: "a:abcd1234:cancel" }]];

  it("posts chat_id, text, parse_mode and the inline keyboard as JSON and returns the message id", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: { message_id: 77, chat: { id: 555 } } }));
    const result = await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "Prompt", parseMode: "HTML", buttons: keyboard });
    expect(result).toEqual({ message_id: 77 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      chat_id: "555",
      text: "Prompt",
      parse_mode: "HTML",
      reply_markup: { inline_keyboard: keyboard },
    });
  });

  it("leaves out parse_mode and reply_markup when they are not given or the keyboard is empty", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: { message_id: 1 } }));
    await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "a" });
    await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "b", buttons: [] });
    expect(calls.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      { chat_id: "555", text: "a" },
      { chat_id: "555", text: "b" },
    ]);
  });

  it("maps a refusal (bad keyboard, 400) to REJECTED without leaking the token", async () => {
    const { fetchImpl } = recording(() => jsonResponse(400, { ok: false, description: "Bad Request: BUTTON_DATA_INVALID" }));
    const error = await caught(clientWith(fetchImpl).sendMessage({ chatId: "555", text: "x", buttons: keyboard }));
    expect(error.code).toBe(TelegramErrorCode.Rejected);
    expectNoToken(error);
  });

  it("maps a slow Telegram to TIMEOUT and a network failure to NETWORK without leaking the token", async () => {
    const slow = ((_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      })) as typeof fetch;
    const timeout = await caught(clientWith(slow, 20).sendMessage({ chatId: "555", text: "x" }));
    expect(timeout.code).toBe(TelegramErrorCode.Timeout);
    expectNoToken(timeout);
    const broken = (async (input: string | URL | Request) => {
      throw new TypeError(`fetch failed for ${String(input)}`);
    }) as typeof fetch;
    const network = await caught(clientWith(broken).sendMessage({ chatId: "555", text: "x" }));
    expect(network.code).toBe(TelegramErrorCode.Network);
    expectNoToken(network);
  });

  it("maps a result without a numeric message_id to BAD_RESPONSE", async () => {
    const { fetchImpl } = recording(() => jsonResponse(200, { ok: true, result: { message_id: "77" } }));
    const error = await caught(clientWith(fetchImpl).sendMessage({ chatId: "555", text: "x" }));
    expect(error.code).toBe(TelegramErrorCode.BadResponse);
    expectNoToken(error);
  });
});

describe("telegram client sendMessage menu markup (MNU-1, MNU-4, MNU-8)", () => {
  const sentBody = (call: Call | undefined) => JSON.parse(String(call?.init.body)) as Record<string, unknown>;

  it("sends a persistent, resized reply keyboard built from rows of labels (MNU-1)", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: { message_id: 9 } }));
    const rows = [
      ["📋 Bảng việc", "📥 Nhập SKU", "📦 Sản phẩm"],
      ["🖼 Hình ảnh", "✍️ Viết bài", "🚀 Đăng & QC"],
    ];
    const result = await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "Menu", replyKeyboard: rows });
    expect(result).toEqual({ message_id: 9 });
    expect(sentBody(calls[0])).toEqual({
      chat_id: "555",
      text: "Menu",
      reply_markup: {
        keyboard: [
          [{ text: "📋 Bảng việc" }, { text: "📥 Nhập SKU" }, { text: "📦 Sản phẩm" }],
          [{ text: "🖼 Hình ảnh" }, { text: "✍️ Viết bài" }, { text: "🚀 Đăng & QC" }],
        ],
        is_persistent: true,
        resize_keyboard: true,
      },
    });
  });

  it("sends force_reply with the input field placeholder, and without one when it is not given (MNU-8)", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: { message_id: 10 } }));
    await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "🖼 Ý tưởng ảnh mới · H0422", forceReply: { placeholder: "Bãi biển, nắng chiều" } });
    await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "🔎 Gõ mã SKU · images", forceReply: {} });
    expect(sentBody(calls[0])).toEqual({
      chat_id: "555",
      text: "🖼 Ý tưởng ảnh mới · H0422",
      reply_markup: { force_reply: true, input_field_placeholder: "Bãi biển, nắng chiều" },
    });
    expect(sentBody(calls[1])).toEqual({ chat_id: "555", text: "🔎 Gõ mã SKU · images", reply_markup: { force_reply: true } });
  });

  it("replies to a message with reply_parameters that refuse to send a detached message (MNU-4)", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: { message_id: 11 } }));
    const buttons = [[{ text: "Mở", callback_data: "m:open:abcd1234" }]];
    await clientWith(fetchImpl).sendMessage({ chatId: "555", text: "Việc chờ duyệt", replyToMessageId: 4242, buttons });
    expect(sentBody(calls[0])).toEqual({
      chat_id: "555",
      text: "Việc chờ duyệt",
      reply_markup: { inline_keyboard: buttons },
      reply_parameters: { message_id: 4242, allow_sending_without_reply: false },
    });
  });

  it("maps Telegram's 'message to be replied not found' to MESSAGE_NOT_FOUND without leaking the token (MNU-4)", async () => {
    const { fetchImpl } = recording(() => jsonResponse(400, { ok: false, error_code: 400, description: "Bad Request: message to be replied not found" }));
    const error = await caught(clientWith(fetchImpl).sendMessage({ chatId: "555", text: "x", replyToMessageId: 4242 }));
    expect(error.code).toBe(TelegramErrorCode.MessageNotFound);
    expect(error.message_vi).toMatch(/tin gốc/i);
    expect(error.action_vi).toMatch(/\/status/);
    expectNoToken(error);
  });

  it("keeps any other 400 refusal as REJECTED", async () => {
    const { fetchImpl } = recording(() => jsonResponse(400, { ok: false, description: "Bad Request: message text is empty" }));
    const error = await caught(clientWith(fetchImpl).sendMessage({ chatId: "555", text: "x", replyToMessageId: 4242 }));
    expect(error.code).toBe(TelegramErrorCode.Rejected);
  });
});

describe("telegram client setMyCommands (MNU-11)", () => {
  const commands = [
    { command: "menu", description: "Mở bàn phím menu: /menu" },
    { command: "status", description: "Xem việc của một SKU: /status SKU" },
  ];

  it("posts the commands with the scope of one chat", async () => {
    const { fetchImpl, calls } = recording(() => jsonResponse(200, { ok: true, result: true }));
    await expect(clientWith(fetchImpl).setMyCommands({ chatId: "555", commands })).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(`https://api.telegram.org/bot${TOKEN}/setMyCommands`);
    expect(calls[0]?.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ commands, scope: { type: "chat", chat_id: "555" } });
  });

  it("maps a refusal to a TelegramError without leaking the token", async () => {
    const { fetchImpl } = recording(() => jsonResponse(400, { ok: false, description: "Bad Request: BOT_COMMAND_INVALID" }));
    const error = await caught(clientWith(fetchImpl).setMyCommands({ chatId: "555", commands }));
    expect(error.code).toBe(TelegramErrorCode.Rejected);
    expectNoToken(error);
  });
});
