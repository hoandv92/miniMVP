/**
 * telegram/* routes (docs/contracts/host_bridge_api.md): relay of getUpdates / deleteWebhook / sendMediaGroup / sendMessage
 * with the token from the environment. n8n cannot read the Telegram credential's token, so it never calls
 * Telegram directly for these (and Telegram's n8n node v1.2 lacks binaryData support on sendMediaGroup).
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname } from "node:path";
import { z } from "zod";
import { GEMINI_IMAGE_MIME } from "../files/analysis.js";
import { FilesError, FilesErrorCode } from "../files/errors.js";
import { DEFAULT_SKU_PATTERN, DataArea, isValidSku, resolveSkuPath } from "../files/paths.js";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson, telegramInboxRunningError, telegramUnavailableError } from "../http/errors.js";
import { MAX_PATH_LENGTH, MAX_SKU_LENGTH, skuPatternSchema } from "../http/schemas.js";
import { checkTelegramVideo, TELEGRAM_VIDEO_MAX_BYTES } from "../logic/video.js";
import type { ReplyMarkup, SendMediaGroupFile, TelegramApi } from "../telegram/client.js";

export const ROUTE_TELEGRAM_GET_UPDATES = "/telegram/get-updates";
export const ROUTE_TELEGRAM_DELETE_WEBHOOK = "/telegram/delete-webhook";
export const ROUTE_TELEGRAM_SEND_MEDIA_GROUP = "/telegram/send-media-group";
/** A text message with an inline keyboard of any size (TSK-2: the last prompt message repeats the approval buttons). */
export const ROUTE_TELEGRAM_SEND_MESSAGE = "/telegram/send-message";
/** Saves a video sent to the bot into sku\<SKU>\video\ (VID-1, P5 Task 2). */
export const ROUTE_TELEGRAM_SAVE_VIDEO = "/telegram/save-video";

const MIN_MEDIA_GROUP_FILES = 2;
/**
 * Telegram Bot API limits: 4096 characters per message counted AFTER HTML entities are parsed (Telegram refuses a longer one:
 * 502), 64 bytes of callback_data, 64 characters shown per button. The raw text may be longer (`&lt;` counts as one character).
 */
const MAX_MESSAGE_LENGTH = 16_384;
const MAX_CALLBACK_DATA_BYTES = 64;
const MAX_BUTTON_TEXT_LENGTH = 64;
/** Well under Telegram's own keyboard limits; request_approval lays out at most 4 rows of 3. */
const MAX_KEYBOARD_ROWS = 10;
const MAX_ROW_BUTTONS = 8;
/** Telegram's ForceReply.input_field_placeholder: 1-64 characters. */
const MAX_PLACEHOLDER_LENGTH = 64;
const MAX_MEDIA_GROUP_FILES = 10;
const MAX_CAPTION_LENGTH = 1024;
/** Safe margin under Telegram Bot API's 50 MB multipart upload limit. */
export const MAX_MEDIA_GROUP_BYTES = 45 * 1024 * 1024;

export interface TelegramRouteDeps {
  telegram?: TelegramApi;
  /** When it reports `running`, /telegram/get-updates is refused (TGL-11). */
  telegramInbox?: { status(): { running: boolean } };
  dataRoot: string;
}

export interface TelegramRouteContext {
  method: string;
  path: string;
  sku: string | null;
}

const getUpdatesBody = z.strictObject({ offset: z.number().int().min(0) });
const MAX_FILE_ID_LENGTH = 256;
const MAX_FILE_NAME_LENGTH = 255;
const MAX_MIME_LENGTH = 100;
/** Highest `-N` suffix tried before giving up on a free file name. */
const MAX_NAME_SUFFIX = 99;
const saveVideoBody = z.strictObject({
  caption: z.string().max(MAX_CAPTION_LENGTH).nullable().optional(),
  file_id: z.string().min(1).max(MAX_FILE_ID_LENGTH),
  file_name: z.string().max(MAX_FILE_NAME_LENGTH).nullable().optional(),
  mime_type: z.string().max(MAX_MIME_LENGTH).nullable().optional(),
  file_size: z.number().int().min(0).nullable().optional(),
  sku_pattern: skuPatternSchema,
});
const emptyBody = z.strictObject({});
const inlineButton = z.strictObject({
  text: z.string().trim().min(1).max(MAX_BUTTON_TEXT_LENGTH),
  callback_data: z
    .string()
    .min(1)
    .refine((value) => Buffer.byteLength(value, "utf8") <= MAX_CALLBACK_DATA_BYTES, { message: `callback_data quá ${MAX_CALLBACK_DATA_BYTES} byte` }),
});
const sendMessageBody = z.strictObject({
  chat_id: z.string().trim().min(1).max(64),
  text: z.string().min(1).max(MAX_MESSAGE_LENGTH),
  parse_mode: z.literal("HTML").optional(),
  buttons: z.array(z.array(inlineButton).min(1).max(MAX_ROW_BUTTONS)).max(MAX_KEYBOARD_ROWS).optional(),
  /** MNU-1: persistent reply keyboard, rows of labels; unlike `buttons`, an empty keyboard is refused. */
  reply_keyboard: z
    .array(z.array(z.string().trim().min(1).max(MAX_BUTTON_TEXT_LENGTH)).min(1).max(MAX_ROW_BUTTONS))
    .min(1)
    .max(MAX_KEYBOARD_ROWS)
    .optional(),
  /** MNU-8: the question the owner answers by replying to it. */
  force_reply: z.strictObject({ input_field_placeholder: z.string().trim().min(1).max(MAX_PLACEHOLDER_LENGTH).optional() }).optional(),
  /** MNU-4: reply to this message; gone => TELEGRAM_MESSAGE_NOT_FOUND. */
  reply_to_message_id: z.number().int().positive().optional(),
});
type SendMessageBody = z.infer<typeof sendMessageBody>;

/** The one keyboard kind of the message; refuses a body that asks for more than one (Telegram takes one reply_markup). */
function replyMarkupOf(body: SendMessageBody): ReplyMarkup {
  const { buttons, reply_keyboard, force_reply } = body;
  const hasInline = buttons !== undefined && buttons.length > 0;
  const given = [hasInline ? "buttons" : undefined, reply_keyboard ? "reply_keyboard" : undefined, force_reply ? "force_reply" : undefined].filter(
    (field) => field !== undefined,
  );
  if (given.length > 1) {
    throw new ApiError(
      HttpStatus.BadRequest,
      ErrorCode.BodyInvalid,
      `Một tin chỉ mang được một loại bàn phím, thân yêu cầu có cả ${given.join(", ")}.`,
      "Chỉ gửi một trong buttons, reply_keyboard, force_reply cho mỗi tin (docs/contracts/telegram.md, mục Menu).",
    );
  }
  if (reply_keyboard) return { replyKeyboard: reply_keyboard };
  if (force_reply) {
    const placeholder = force_reply.input_field_placeholder;
    return { forceReply: placeholder !== undefined ? { placeholder } : {} };
  }
  return hasInline ? { buttons } : {};
}

const sendMediaGroupBody = z.strictObject({
  chat_id: z.string().trim().min(1).max(64),
  sku: z.string().max(MAX_SKU_LENGTH),
  files: z.array(z.string().min(1).max(MAX_PATH_LENGTH)).min(MIN_MEDIA_GROUP_FILES).max(MAX_MEDIA_GROUP_FILES),
  caption: z.string().max(MAX_CAPTION_LENGTH).optional(),
  sku_pattern: skuPatternSchema,
});

function bodyShapeError(error: z.ZodError): ApiError {
  const detail = error.issues.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`).join("; ");
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu sai dạng (${detail}).`,
    "Gửi đúng thân JSON cho telegram/* theo docs/contracts/host_bridge_api.md.",
  );
}

async function readMediaFiles(
  dataRoot: string,
  sku: string,
  rels: readonly string[],
  skuPattern?: RegExp,
): Promise<SendMediaGroupFile[]> {
  const resolved: { fullPath: string; fileName: string; mimeType: string; size: number }[] = [];
  let totalBytes = 0;

  for (const rel of rels) {
    const normalized = rel.replace(/\\/g, "/");
    const fullPath = resolveSkuPath(dataRoot, sku, normalized, { area: DataArea.Sku, skuPattern });
    const mimeType = GEMINI_IMAGE_MIME[extname(fullPath).toLowerCase()];
    if (!mimeType) {
      throw new FilesError(
        FilesErrorCode.ExtensionNotAllowed,
        `File "${normalized}" không phải ảnh .jpg/.png/.webp.`,
        "Chỉ truyền đường dẫn ảnh .jpg, .jpeg, .png hoặc .webp.",
      );
    }
    let stats: Awaited<ReturnType<typeof stat>>;
    try {
      stats = await stat(fullPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new FilesError(FilesErrorCode.SkuFileNotFound, `Không thấy ảnh ${normalized} trong SKU ${sku}.`, "Kiểm đường dẫn ảnh rồi thử lại.");
      }
      throw error;
    }
    if (!stats.isFile()) {
      throw new FilesError(FilesErrorCode.SkuFileNotFound, `Đường dẫn ${normalized} trong SKU ${sku} không phải file ảnh.`, "Chỉ truyền đường dẫn file ảnh.");
    }
    totalBytes += stats.size;
    if (totalBytes > MAX_MEDIA_GROUP_BYTES) {
      throw new ApiError(
        HttpStatus.BadRequest,
        ErrorCode.BodyTooLarge,
        `Tổng dung lượng album ảnh vượt giới hạn ${MAX_MEDIA_GROUP_BYTES} byte (45 MB) khi gửi Telegram.`,
        "Thu nhỏ ảnh hoặc gửi ít ảnh hơn trong một album.",
      );
    }
    resolved.push({ fullPath, fileName: basename(fullPath), mimeType, size: stats.size });
  }

  const loaded: SendMediaGroupFile[] = [];
  for (const item of resolved) {
    loaded.push({ fileName: item.fileName, mimeType: item.mimeType, data: await readFile(item.fullPath) });
  }
  return loaded;
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** `clip.mp4`, then `clip-2.mp4`, `clip-3.mp4`…: a video already in video\ is never overwritten. */
async function freeVideoPath(dataRoot: string, sku: string, fileName: string, skuPattern?: RegExp): Promise<{ rel: string; abs: string }> {
  const ext = extname(fileName);
  const stem = fileName.slice(0, fileName.length - ext.length);
  for (let n = 1; n <= MAX_NAME_SUFFIX; n += 1) {
    const rel = `video/${n === 1 ? fileName : `${stem}-${n}${ext}`}`;
    const abs = resolveSkuPath(dataRoot, sku, rel, { area: DataArea.Sku, skuPattern });
    try {
      await stat(abs);
    } catch {
      return { rel, abs };
    }
  }
  throw new FilesError(FilesErrorCode.WriteFailed, `Thư mục video của SKU ${sku} đã có quá nhiều file tên ${fileName}.`, "Dọn bớt file trùng tên trong thư mục video rồi gửi lại.");
}

export async function handleTelegramRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: TelegramRouteContext,
  deps: TelegramRouteDeps,
): Promise<boolean> {
  const isTelegramPath =
    ctx.path === ROUTE_TELEGRAM_GET_UPDATES ||
    ctx.path === ROUTE_TELEGRAM_DELETE_WEBHOOK ||
    ctx.path === ROUTE_TELEGRAM_SEND_MEDIA_GROUP ||
    ctx.path === ROUTE_TELEGRAM_SEND_MESSAGE ||
    ctx.path === ROUTE_TELEGRAM_SAVE_VIDEO;
  if (ctx.method !== "POST" || !isTelegramPath) {
    return false;
  }
  const { telegram } = deps;
  if (!telegram) {
    throw telegramUnavailableError();
  }
  if (ctx.path === ROUTE_TELEGRAM_GET_UPDATES) {
    if (deps.telegramInbox?.status().running) {
      throw telegramInboxRunningError();
    }
    const body = getUpdatesBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, { updates: await telegram.getUpdates(body.data.offset) });
    return true;
  }
  if (ctx.path === ROUTE_TELEGRAM_DELETE_WEBHOOK) {
    const body = emptyBody.safeParse(await readJsonObject(req, { optional: true }));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    await telegram.deleteWebhook();
    sendJson(res, HttpStatus.Ok, { ok: true });
    return true;
  }

  if (ctx.path === ROUTE_TELEGRAM_SEND_MESSAGE) {
    const body = sendMessageBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const { chat_id, text, parse_mode, reply_to_message_id } = body.data;
    const sent = await telegram.sendMessage({
      chatId: chat_id,
      text,
      ...(parse_mode ? { parseMode: parse_mode } : {}),
      ...(reply_to_message_id !== undefined ? { replyToMessageId: reply_to_message_id } : {}),
      ...replyMarkupOf(body.data),
    });
    sendJson(res, HttpStatus.Ok, { ok: true, message_id: sent.message_id });
    return true;
  }

  if (ctx.path === ROUTE_TELEGRAM_SAVE_VIDEO) {
    const body = saveVideoBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    const pattern = body.data.sku_pattern ?? DEFAULT_SKU_PATTERN;
    const captionSku = String(body.data.caption ?? "").trim().toUpperCase();
    const skuExists = isValidSku(captionSku, pattern) && (await isDirectory(resolveSkuPath(deps.dataRoot, captionSku, "", { area: DataArea.Sku, skuPattern: pattern })));
    const verdict = checkTelegramVideo({
      caption: body.data.caption,
      file_name: body.data.file_name,
      mime_type: body.data.mime_type,
      file_size: body.data.file_size,
      sku_pattern: pattern.source,
      sku_exists: skuExists,
    });
    if (!verdict.ok) {
      sendJson(res, HttpStatus.Ok, { ok: false, message_vi: verdict.message_vi });
      return true;
    }
    ctx.sku = verdict.sku;
    const target = await freeVideoPath(deps.dataRoot, verdict.sku, verdict.file_name, pattern);
    const file = await telegram.downloadFile(body.data.file_id, TELEGRAM_VIDEO_MAX_BYTES);
    await mkdir(resolveSkuPath(deps.dataRoot, verdict.sku, "video", { area: DataArea.Sku, skuPattern: pattern }), { recursive: true });
    await writeFile(target.abs, file.data);
    sendJson(res, HttpStatus.Ok, {
      ok: true,
      sku: verdict.sku,
      path: target.rel,
      bytes: file.data.byteLength,
      message_vi: `Đã lưu video cho SKU ${verdict.sku}: ${target.rel} (${Math.round(file.data.byteLength / 1024)} KB). Gõ /video ${verdict.sku} để chọn giờ đăng.`,
    });
    return true;
  }

  const body = sendMediaGroupBody.safeParse(await readJsonObject(req));
  if (!body.success) {
    throw bodyShapeError(body.error);
  }
  ctx.sku = body.data.sku;
  const files = await readMediaFiles(deps.dataRoot, body.data.sku, body.data.files, body.data.sku_pattern);
  const sent = await telegram.sendMediaGroup({
    chatId: body.data.chat_id,
    files,
    ...(body.data.caption ? { caption: body.data.caption } : {}),
  });
  sendJson(res, HttpStatus.Ok, { ok: true, sku: body.data.sku, message_ids: sent.message_ids });
  return true;
}
