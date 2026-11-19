/**
 * telegram/* routes (docs/contracts/host_bridge_api.md): relay of getUpdates / deleteWebhook with the
 * token from the environment. n8n cannot read the Telegram credential's token, so it never calls Telegram for these.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson, telegramUnavailableError } from "../http/errors.js";
import type { TelegramApi } from "../telegram/client.js";

export const ROUTE_TELEGRAM_GET_UPDATES = "/telegram/get-updates";
export const ROUTE_TELEGRAM_DELETE_WEBHOOK = "/telegram/delete-webhook";

export interface TelegramRouteDeps {
  telegram?: TelegramApi;
}

const getUpdatesBody = z.strictObject({ offset: z.number().int().min(0) });
const emptyBody = z.strictObject({});

function bodyShapeError(error: z.ZodError): ApiError {
  const detail = error.issues.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`).join("; ");
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu sai dạng (${detail}).`,
    'Gửi {"offset": <số nguyên ≥ 0>} cho get-updates và {} cho delete-webhook theo docs/contracts/host_bridge_api.md.',
  );
}

export async function handleTelegramRoute(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: { method: string; path: string },
  deps: TelegramRouteDeps,
): Promise<boolean> {
  if (ctx.method !== "POST" || (ctx.path !== ROUTE_TELEGRAM_GET_UPDATES && ctx.path !== ROUTE_TELEGRAM_DELETE_WEBHOOK)) {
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
  const body = emptyBody.safeParse(await readJsonObject(req, { optional: true }));
  if (!body.success) {
    throw bodyShapeError(body.error);
  }
  await telegram.deleteWebhook();
  sendJson(res, HttpStatus.Ok, { ok: true });
  return true;
}
