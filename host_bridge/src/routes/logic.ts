/**
 * logic/* routes (docs/contracts/host_bridge_api.md): pure text parsers for Telegram replies.
 * A parser finding mistakes in the text still answers 200 with `errors`; only a wrong body shape is 400.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson } from "../http/errors.js";
import { parseEdits } from "../logic/edits.js";
import { parseFeedback } from "../logic/feedback.js";

export const ROUTE_LOGIC_PARSE_FEEDBACK = "/logic/parse-feedback";
export const ROUTE_LOGIC_PARSE_EDITS = "/logic/parse-edits";

/** A SKU album has 6 images (IMG-1); the caller may pass another count. */
const DEFAULT_IMAGE_COUNT = 6;
const MAX_IMAGE_COUNT = 20;
const MAX_TEXT_LENGTH = 4000;

const feedbackBody = z.strictObject({
  text: z.string().max(MAX_TEXT_LENGTH),
  image_count: z.number().int().min(1).max(MAX_IMAGE_COUNT).default(DEFAULT_IMAGE_COUNT),
});
const editsBody = z.strictObject({ text: z.string().max(MAX_TEXT_LENGTH) });

function bodyShapeError(error: z.ZodError): ApiError {
  const detail = error.issues.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`).join("; ");
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu sai dạng (${detail}).`,
    "Gửi {\"text\": \"...\"} (và image_count cho parse-feedback) theo docs/contracts/host_bridge_api.md.",
  );
}

export async function handleLogicRoute(req: IncomingMessage, res: ServerResponse, ctx: { method: string; path: string }): Promise<boolean> {
  if (ctx.method !== "POST") {
    return false;
  }
  if (ctx.path === ROUTE_LOGIC_PARSE_FEEDBACK) {
    const body = feedbackBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, parseFeedback(body.data.text, body.data.image_count));
    return true;
  }
  if (ctx.path === ROUTE_LOGIC_PARSE_EDITS) {
    const body = editsBody.safeParse(await readJsonObject(req));
    if (!body.success) {
      throw bodyShapeError(body.error);
    }
    sendJson(res, HttpStatus.Ok, parseEdits(body.data.text));
    return true;
  }
  return false;
}