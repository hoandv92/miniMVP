import type { IncomingMessage } from "node:http";
import { ApiError, ErrorCode, HttpStatus } from "./errors.js";

/** Largest JSON body host_bridge accepts (a Flow job with many shots is a few KB). */
export const MAX_JSON_BODY_BYTES = 1_048_576;

export function bodyTooLargeError(limitBytes: number): ApiError {
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyTooLarge,
    `Thân yêu cầu lớn hơn giới hạn ${limitBytes} byte nên host_bridge không đọc.`,
    "Kiểm node HTTP Request của n8n chỉ gửi đúng dữ liệu theo docs/contracts/host_bridge_api.md (không gửi ảnh hay dữ liệu thừa).",
  );
}

export function bodyInvalidError(detail_vi: string): ApiError {
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.BodyInvalid,
    `Thân yêu cầu không hợp lệ: ${detail_vi}.`,
    "Gửi thân yêu cầu là một đối tượng JSON đúng dạng trong docs/contracts/host_bridge_api.md (node HTTP Request của n8n: Body Content Type = JSON).",
  );
}

/**
 * Reads the whole body as UTF-8 text. Above `limitBytes` the rest is drained (not kept) so the
 * client still receives the structured 400 instead of a reset connection.
 */
export async function readBodyText(req: IncomingMessage, limitBytes = MAX_JSON_BODY_BYTES): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    total += buffer.length;
    if (total > limitBytes) {
      tooLarge = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(buffer);
  }
  if (tooLarge) {
    throw bodyTooLargeError(limitBytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Parses a JSON object body. `optional` lets an empty body stand for `{}`.
 * Arrays, primitives and malformed JSON are 400 BODY_INVALID.
 */
export async function readJsonObject(req: IncomingMessage, options: { optional?: boolean; limitBytes?: number } = {}): Promise<Record<string, unknown>> {
  const text = await readBodyText(req, options.limitBytes);
  if (text.trim() === "") {
    if (options.optional) {
      return {};
    }
    throw bodyInvalidError("thân rỗng, cần một đối tượng JSON");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw bodyInvalidError("không phải JSON hợp lệ");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw bodyInvalidError("cần một đối tượng JSON, không phải mảng hay giá trị đơn");
  }
  return parsed as Record<string, unknown>;
}
