/**
 * telegram/* routes (docs/contracts/host_bridge_api.md): relay of getUpdates / deleteWebhook / sendMediaGroup
 * with the token from the environment. n8n cannot read the Telegram credential's token, so it never calls
 * Telegram directly for these (and Telegram's n8n node v1.2 lacks binaryData support on sendMediaGroup).
 */
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname } from "node:path";
import { z } from "zod";
import { GEMINI_IMAGE_MIME } from "../files/analysis.js";
import { FilesError, FilesErrorCode } from "../files/errors.js";
import { DataArea, resolveSkuPath } from "../files/paths.js";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson, telegramUnavailableError } from "../http/errors.js";
import { MAX_PATH_LENGTH, MAX_SKU_LENGTH, skuPatternSchema } from "../http/schemas.js";
import type { SendMediaGroupFile, TelegramApi } from "../telegram/client.js";

export const ROUTE_TELEGRAM_GET_UPDATES = "/telegram/get-updates";
export const ROUTE_TELEGRAM_DELETE_WEBHOOK = "/telegram/delete-webhook";
export const ROUTE_TELEGRAM_SEND_MEDIA_GROUP = "/telegram/send-media-group";

const MIN_MEDIA_GROUP_FILES = 2;
const MAX_MEDIA_GROUP_FILES = 10;
const MAX_CAPTION_LENGTH = 1024;
/** Safe margin under Telegram Bot API's 50 MB multipart upload limit. */
export const MAX_MEDIA_GROUP_BYTES = 45 * 1024 * 1024;

export interface TelegramRouteDeps {
  telegram?: TelegramApi;
  dataRoot: string;
}

export interface TelegramRouteContext {
  method: string;
  path: string;
  sku: string | null;
}

const getUpdatesBody = z.strictObject({ offset: z.number().int().min(0) });
const emptyBody = z.strictObject({});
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

export async function handleTelegramRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: TelegramRouteContext,
  deps: TelegramRouteDeps,
): Promise<boolean> {
  const isTelegramPath =
    ctx.path === ROUTE_TELEGRAM_GET_UPDATES ||
    ctx.path === ROUTE_TELEGRAM_DELETE_WEBHOOK ||
    ctx.path === ROUTE_TELEGRAM_SEND_MEDIA_GROUP;
  if (ctx.method !== "POST" || !isTelegramPath) {
    return false;
  }
  const { telegram } = deps;
  if (!telegram) {
    throw telegramUnavailableError();
  }
  if (ctx.path === ROUTE_TELEGRAM_GET_UPDATES) {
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
