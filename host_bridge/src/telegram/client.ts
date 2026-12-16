/**
 * Telegram Bot API relay client (docs/contracts/telegram.md, TG-3).
 * The bot token sits in the request URL, so NO error produced here may carry a fetch error text,
 * cause or stack: every failure is rebuilt from fixed Vietnamese text plus the HTTP status.
 */

import type { BotCommand } from "../logic/bot-commands.js";

export const TELEGRAM_API_BASE_URL = "https://api.telegram.org";
export const TELEGRAM_ALLOWED_UPDATES = ["message", "callback_query"] as const;
/** The relay route `POST /telegram/get-updates` (diagnosis) never waits: timeout=0 returns at once. */
export const TELEGRAM_POLL_TIMEOUT_SECONDS = 0;
/** The inbox loop long-polls (TGL-2, ADR 0014): Telegram holds the call up to this long and answers at once when an update comes. */
export const TELEGRAM_LONG_POLL_TIMEOUT_SECONDS = 25;
export const TELEGRAM_CALL_TIMEOUT_MS = 15_000;
export const TELEGRAM_MEDIA_CALL_TIMEOUT_MS = 240_000;

const HTTP_UNAUTHORIZED = 401;
const HTTP_CONFLICT = 409;
const HTTP_OK = 200;
/** Telegram's 409 text when a webhook is set: "can't use getUpdates method while webhook is active". */
const WEBHOOK_HINT = /webhook/i;
/** Telegram's 400 text when `reply_parameters.message_id` is gone (not in the Bot API docs; checked on the real bot in MNU Task 10). */
const REPLIED_MESSAGE_GONE_HINT = /message to be replied not found/i;

export interface SendMediaGroupFile {
  fileName: string;
  mimeType: string;
  data: Uint8Array;
}

export interface SendMediaGroupInput {
  chatId: string;
  files: readonly SendMediaGroupFile[];
  caption?: string;
}

export interface SendMediaGroupResult {
  message_ids: number[];
}

/** One inline keyboard button; only callback buttons are relayed (callback_data <= 64 bytes, checked by the route). */
export interface InlineButton {
  text: string;
  callback_data: string;
}

/** ForceReply: Telegram opens the reply box on the asked question; the placeholder (1-64 characters) shows in the empty field. */
export interface ForceReplyOptions {
  placeholder?: string;
}

interface SendMessageBase {
  chatId: string;
  text: string;
  parseMode?: "HTML";
  /** Sends the message as a reply to this one; Telegram refuses (MESSAGE_NOT_FOUND) when it is gone instead of sending a detached message. */
  replyToMessageId?: number;
}

/**
 * The one keyboard kind a message carries (Telegram takes one `reply_markup` per message; MNU, docs/contracts/telegram.md):
 * inline buttons, a reply keyboard or force_reply. The type forbids mixing them.
 */
export type ReplyMarkup =
  | {
      /** Inline keyboard rows; absent or empty sends no keyboard. */
      buttons?: readonly (readonly InlineButton[])[];
      replyKeyboard?: never;
      forceReply?: never;
    }
  | {
      /** Persistent, resized reply keyboard: rows of button labels; a press sends the label as a text message. */
      replyKeyboard: readonly (readonly string[])[];
      buttons?: never;
      forceReply?: never;
    }
  | { forceReply: ForceReplyOptions; buttons?: never; replyKeyboard?: never };

export type SendMessageInput = SendMessageBase & ReplyMarkup;

export interface SendMessageResult {
  message_id: number;
}

/** `setMyCommands` for one chat only (BotCommandScopeChat, MNU-11): the suggestions show in Bắp Đại Ca's chat, nowhere else. */
export interface SetMyCommandsInput {
  chatId: string;
  commands: readonly BotCommand[];
}

/** Bot API `BotCommandScope` type of a single chat. */
const COMMAND_SCOPE_CHAT = "chat";

export interface GetUpdatesOptions {
  /** Long poll (TGL-2): Telegram holds the call up to TELEGRAM_LONG_POLL_TIMEOUT_SECONDS. */
  longPoll?: boolean;
  /** Aborts the call at once (the inbox loop stops). */
  signal?: AbortSignal;
}

export interface TelegramApi {
  getUpdates(offset: number, options?: GetUpdatesOptions): Promise<unknown[]>;
  /** Stops the spinner of a pressed inline button (once per query); `text` shows briefly on the phone. */
  answerCallbackQuery(callbackQueryId: string, text: string): Promise<void>;
  deleteWebhook(): Promise<void>;
  sendMediaGroup(input: SendMediaGroupInput): Promise<SendMediaGroupResult>;
  /** A text message with an optional inline keyboard of any size (TSK-2): n8n's Telegram node needs one node per button count. */
  sendMessage(input: SendMessageInput): Promise<SendMessageResult>;
  /** getFile then download (VID-1); refuses a file above `maxBytes` before downloading it. */
  downloadFile(fileId: string, maxBytes: number): Promise<{ data: Uint8Array; file_path: string }>;
  /** Replaces the `/` suggestions of one chat (MNU-11). */
  setMyCommands(input: SetMyCommandsInput): Promise<void>;
}

export enum TelegramErrorCode {
  WebhookSet = "TELEGRAM_WEBHOOK_SET",
  PollConflict = "TELEGRAM_POLL_CONFLICT",
  TokenRejected = "TELEGRAM_TOKEN_REJECTED",
  Rejected = "TELEGRAM_REJECTED",
  Network = "TELEGRAM_NETWORK",
  Timeout = "TELEGRAM_TIMEOUT",
  BadResponse = "TELEGRAM_BAD_RESPONSE",
  FileTooBig = "TELEGRAM_FILE_TOO_BIG",
  /** The message to reply to no longer exists (deleted): MNU-4 tells the owner to type /status SKU. */
  MessageNotFound = "TELEGRAM_MESSAGE_NOT_FOUND",
}

/** A Telegram call that failed. Never carries the token, the URL or the underlying error text. */
export class TelegramError extends Error {
  constructor(
    readonly code: TelegramErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "TelegramError";
  }
}

const RETRY_ACTION_VI = "Chạy lại; nếu vẫn lỗi, kiểm https://status.telegram.org và nhật ký host_bridge.";

function refusal(status: number, description: string): TelegramError {
  if (REPLIED_MESSAGE_GONE_HINT.test(description)) {
    return new TelegramError(
      TelegramErrorCode.MessageNotFound,
      "Tin gốc cần trả lời không còn trên Telegram (có thể đã bị xoá).",
      "Gõ /status SKU để xem lại việc của SKU đó.",
    );
  }
  if (status === HTTP_CONFLICT && !WEBHOOK_HINT.test(description)) {
    // Telegram also answers 409 when two getUpdates calls overlap (or another bot instance polls the same token).
    return new TelegramError(
      TelegramErrorCode.PollConflict,
      "Telegram từ chối getUpdates (409) vì có một lệnh getUpdates khác đang chạy cùng token.",
      "Kiểm không có tiến trình nào khác (workflow n8n chạy chồng, bot khác dùng chung token) đang getUpdates, rồi chạy lại.",
    );
  }
  if (status === HTTP_CONFLICT) {
    return new TelegramError(
      TelegramErrorCode.WebhookSet,
      "Telegram từ chối getUpdates (409) vì bot còn đặt webhook.",
      "Gọi POST /telegram/delete-webhook một lần (xem runbook), rồi chạy lại.",
    );
  }
  if (status === HTTP_UNAUTHORIZED) {
    return new TelegramError(
      TelegramErrorCode.TokenRejected,
      "Telegram từ chối token của bot (401).",
      "Kiểm TELEGRAM_BOT_TOKEN trong file môi trường có đúng token BotFather cấp không, sửa rồi khởi động lại host_bridge.",
    );
  }
  return new TelegramError(TelegramErrorCode.Rejected, `Telegram từ chối yêu cầu (mã ${status}).`, RETRY_ACTION_VI);
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

export interface TelegramClientOptions {
  token: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  mediaTimeoutMs?: number;
  baseUrl?: string;
}

function pickUpdate(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== "object" || raw === null) {
    return undefined;
  }
  const update = raw as Record<string, unknown>;
  if (typeof update.update_id !== "number") {
    return undefined;
  }
  const picked: Record<string, unknown> = { update_id: update.update_id };
  if (update.message !== undefined) {
    picked.message = update.message;
  }
  if (update.callback_query !== undefined) {
    picked.callback_query = update.callback_query;
  }
  return picked;
}

/** Telegram's own description of a refusal; it never contains the token. Unreadable body => empty text. */
async function refusalDescription(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { description?: unknown } | null;
    return typeof body?.description === "string" ? body.description : "";
  } catch {
    return "";
  }
}

/** The one `reply_markup` of a message, or undefined for a plain message (an empty inline keyboard counts as none). */
function buildReplyMarkup(input: SendMessageInput): Record<string, unknown> | undefined {
  if (input.replyKeyboard) {
    return {
      keyboard: input.replyKeyboard.map((row) => row.map((label) => ({ text: label }))),
      is_persistent: true,
      resize_keyboard: true,
    };
  }
  if (input.forceReply) {
    const { placeholder } = input.forceReply;
    return { force_reply: true, ...(placeholder !== undefined ? { input_field_placeholder: placeholder } : {}) };
  }
  if (input.buttons && input.buttons.length > 0) {
    return { inline_keyboard: input.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.callback_data }))) };
  }
  return undefined;
}

export function createTelegramClient(options: TelegramClientOptions): TelegramApi {
  const { token } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? TELEGRAM_CALL_TIMEOUT_MS;
  const mediaTimeoutMs = options.mediaTimeoutMs ?? TELEGRAM_MEDIA_CALL_TIMEOUT_MS;
  const baseUrl = options.baseUrl ?? TELEGRAM_API_BASE_URL;

  async function post(method: string, init: { headers?: Record<string, string>; body: string | FormData }, callTimeoutMs: number, abort?: AbortSignal): Promise<unknown> {
    let response: Response;
    try {
      response = await fetchImpl(`${baseUrl}/bot${token}/${method}`, {
        method: "POST",
        ...init,
        signal: abort ? AbortSignal.any([abort, AbortSignal.timeout(callTimeoutMs)]) : AbortSignal.timeout(callTimeoutMs),
      });
    } catch (error) {
      // The caught error may quote the URL (and so the token): it is dropped, not wrapped.
      if (isTimeout(error)) {
        throw new TelegramError(TelegramErrorCode.Timeout, `Telegram không trả lời trong ${callTimeoutMs} ms.`, RETRY_ACTION_VI);
      }
      throw new TelegramError(TelegramErrorCode.Network, "Không nối được tới Telegram từ máy chạy host_bridge.", "Kiểm mạng của máy rồi chạy lại.");
    }
    if (response.status !== HTTP_OK) {
      throw refusal(response.status, await refusalDescription(response));
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new TelegramError(TelegramErrorCode.BadResponse, "Telegram trả về dữ liệu không đọc được.", RETRY_ACTION_VI);
    }
    const parsed = body as { ok?: unknown; result?: unknown } | null;
    if (parsed?.ok !== true) {
      throw new TelegramError(TelegramErrorCode.BadResponse, "Telegram trả về dữ liệu sai dạng.", RETRY_ACTION_VI);
    }
    return parsed.result;
  }

  function call(method: string, payload: Record<string, unknown>, callTimeoutMs = timeoutMs, abort?: AbortSignal): Promise<unknown> {
    return post(method, { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }, callTimeoutMs, abort);
  }

  return {
    async getUpdates(offset, getOptions = {}) {
      const waitSeconds = getOptions.longPoll ? TELEGRAM_LONG_POLL_TIMEOUT_SECONDS : TELEGRAM_POLL_TIMEOUT_SECONDS;
      // A long poll may legitimately last the whole wait, so the call may too, plus the normal margin.
      const callTimeoutMs = timeoutMs + waitSeconds * 1000;
      const result = await call("getUpdates", { offset, timeout: waitSeconds, allowed_updates: [...TELEGRAM_ALLOWED_UPDATES] }, callTimeoutMs, getOptions.signal);
      if (!Array.isArray(result)) {
        throw new TelegramError(TelegramErrorCode.BadResponse, "Telegram trả về danh sách cập nhật sai dạng.", RETRY_ACTION_VI);
      }
      return result.map(pickUpdate).filter((update) => update !== undefined);
    },
    async answerCallbackQuery(callbackQueryId, text) {
      await call("answerCallbackQuery", { callback_query_id: callbackQueryId, text });
    },
    async deleteWebhook() {
      await call("deleteWebhook", {});
    },
    async downloadFile(fileId, maxBytes) {
      const info = (await call("getFile", { file_id: fileId })) as { file_path?: unknown; file_size?: unknown } | null;
      if (typeof info?.file_path !== "string" || info.file_path === "") {
        throw new TelegramError(TelegramErrorCode.BadResponse, "Telegram không trả đường dẫn của file.", RETRY_ACTION_VI);
      }
      const tooBig = () => new TelegramError(TelegramErrorCode.FileTooBig, `File trên Telegram lớn hơn ${maxBytes} byte, bot không tải.`, "Bỏ file vào thư mục của SKU thay vì gửi qua bot.");
      if (typeof info.file_size === "number" && info.file_size > maxBytes) throw tooBig();
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}/file/bot${token}/${info.file_path}`, { signal: AbortSignal.timeout(mediaTimeoutMs) });
      } catch (error) {
        // The caught error may quote the URL (and so the token): it is dropped, not wrapped.
        if (isTimeout(error)) {
          throw new TelegramError(TelegramErrorCode.Timeout, `Telegram không trả file trong ${mediaTimeoutMs} ms.`, RETRY_ACTION_VI);
        }
        throw new TelegramError(TelegramErrorCode.Network, "Không tải được file từ Telegram về máy chạy host_bridge.", "Kiểm mạng của máy rồi gửi lại video.");
      }
      if (response.status !== HTTP_OK) {
        throw new TelegramError(TelegramErrorCode.Rejected, `Telegram từ chối tải file (mã ${response.status}).`, RETRY_ACTION_VI);
      }
      const data = new Uint8Array(await response.arrayBuffer());
      if (data.byteLength > maxBytes) throw tooBig();
      return { data, file_path: info.file_path };
    },
    async sendMessage(input) {
      const payload: Record<string, unknown> = { chat_id: input.chatId, text: input.text };
      if (input.parseMode) payload.parse_mode = input.parseMode;
      const replyMarkup = buildReplyMarkup(input);
      if (replyMarkup) payload.reply_markup = replyMarkup;
      if (input.replyToMessageId !== undefined) {
        payload.reply_parameters = { message_id: input.replyToMessageId, allow_sending_without_reply: false };
      }
      const result = (await call("sendMessage", payload)) as { message_id?: unknown } | null;
      if (typeof result?.message_id !== "number") {
        throw new TelegramError(TelegramErrorCode.BadResponse, "Telegram trả về tin nhắn sai dạng (thiếu message_id).", RETRY_ACTION_VI);
      }
      return { message_id: result.message_id };
    },
    async setMyCommands(input) {
      const commands = input.commands.map(({ command, description }) => ({ command, description }));
      await call("setMyCommands", { commands, scope: { type: COMMAND_SCOPE_CHAT, chat_id: input.chatId } });
    },
    async sendMediaGroup(input) {
      const form = new FormData();
      const media = input.files.map((_, idx) => ({
        type: "photo",
        media: `attach://photo_${idx}`,
        ...(idx === 0 && input.caption ? { caption: input.caption } : {}),
      }));
      form.append("chat_id", input.chatId);
      form.append("media", JSON.stringify(media));
      for (let idx = 0; idx < input.files.length; idx += 1) {
        const file = input.files[idx];
        if (!file) continue;
        // Copy into a plain Uint8Array backed by ArrayBuffer so BlobPart typing stays strict-safe.
        const blob = new Blob([Uint8Array.from(file.data)], { type: file.mimeType });
        form.append(`photo_${idx}`, blob, file.fileName);
      }
      const result = await post("sendMediaGroup", { body: form }, mediaTimeoutMs);
      if (!Array.isArray(result) || result.some((item) => typeof (item as { message_id?: unknown })?.message_id !== "number")) {
        throw new TelegramError(TelegramErrorCode.BadResponse, "Telegram trả về danh sách tin nhắn album sai dạng.", RETRY_ACTION_VI);
      }
      return { message_ids: result.map((item) => (item as { message_id: number }).message_id) };
    },
  };
}
