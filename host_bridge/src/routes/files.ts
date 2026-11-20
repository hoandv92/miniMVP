/**
 * files/* routes (docs/contracts/host_bridge_api.md): intake and the atomic writers. Authentication already ran in server.ts.
 * Business decisions live in src/files/*; this file only parses and validates the body shape and maps results to HTTP.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { intakeSku } from "../files/intake.js";
import { writeSkuJson, writeSkuText } from "../files/write.js";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, HttpStatus, sendJson } from "../http/errors.js";

export const ROUTE_FILES_INTAKE = "/files/intake";
export const ROUTE_FILES_WRITE_JSON = "/files/write-json";
export const ROUTE_FILES_WRITE_TEXT = "/files/write-text";

const MAX_SKU_LENGTH = 64;
const MAX_PATH_LENGTH = 400;
const MAX_PATTERN_LENGTH = 100;
const MAX_TEXT_CONTENT = 500_000;

/** The SKU pattern comes from settings.sku_pattern; a pattern that does not compile is a bad body, not a crash. */
const skuPattern = z
  .string()
  .max(MAX_PATTERN_LENGTH)
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) {
      return undefined;
    }
    try {
      return new RegExp(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "sku_pattern không phải biểu thức chính quy hợp lệ" });
      return z.NEVER;
    }
  });

const intakeBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), sku_pattern: skuPattern });
const writeJsonBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), content: z.unknown(), sku_pattern: skuPattern });
const writeTextBody = z.strictObject({ sku: z.string().max(MAX_SKU_LENGTH), path: z.string().max(MAX_PATH_LENGTH), content: z.string().max(MAX_TEXT_CONTENT), sku_pattern: skuPattern });

export interface FilesRouteContext {
  method: string;
  path: string;
  /** Filled for the request log when the body carries a SKU. */
  sku: string | null;
}

function bodyShapeError(error: z.ZodError): ApiError {
  const detail = error.issues.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`).join("; ");
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu sai dạng (${detail}).`,
    'Gửi {"sku": "A0123"} (và path, content cho write-json / write-text) theo docs/contracts/host_bridge_api.md.',
  );
}

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw bodyShapeError(result.error);
  }
  return result.data;
}

export async function handleFilesRoute(req: IncomingMessage, res: ServerResponse, ctx: FilesRouteContext, deps: { dataRoot: string }): Promise<boolean> {
  if (ctx.method !== "POST") {
    return false;
  }
  if (ctx.path === ROUTE_FILES_INTAKE) {
    const body = parse(intakeBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await intakeSku(deps.dataRoot, body.sku, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_WRITE_JSON) {
    const body = parse(writeJsonBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await writeSkuJson(deps.dataRoot, body.sku, body.path, body.content, { skuPattern: body.sku_pattern }));
    return true;
  }
  if (ctx.path === ROUTE_FILES_WRITE_TEXT) {
    const body = parse(writeTextBody, await readJsonObject(req));
    ctx.sku = body.sku;
    sendJson(res, HttpStatus.Ok, await writeSkuText(deps.dataRoot, body.sku, body.path, body.content, { skuPattern: body.sku_pattern }));
    return true;
  }
  return false;
}
