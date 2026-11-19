/**
 * Pure decoder for Google `batchexecute` response bodies (Flow spec 5.2).
 *
 * A body looks like:
 *   )]}'
 *   <length>
 *   [["wrb.fr","<rpcid>","<payload as JSON string>",null,null,null,"generic"],["di",12],...]
 *   <length>
 *   [["e",4,null,null,123]]
 *
 * This module only unwraps the envelope into frames. Interpreting payloads (image
 * records, media ids) and classifying errors belong to `records.ts` / `errors.ts`.
 * It never throws: any unusable input yields `[]`.
 */

/** Anti-XSSI guard that Google prepends to every batchexecute body. */
export const XSSI_PREFIX = ")]}'";

/** First element of an array node that carries one RPC result. */
export const FRAME_MARKER = "wrb.fr";

/** Type URL fragment identifying a `google.rpc.ErrorInfo` detail inside an error block. */
export const ERROR_INFO_MARKER = "google.rpc.ErrorInfo";

/** Reason codes worth surfacing even when they sit outside an ErrorInfo detail. Whole-string match only. */
export const KNOWN_REASON_PATTERN =
  /^(?:PUBLIC_ERROR_[A-Z0-9_]+|RESOURCE_EXHAUSTED|UNAUTHENTICATED|PERMISSION_DENIED|SAFETY_[A-Z0-9_]+|RAI_FILTERED)$/;

const LINE_BREAK_PATTERN = /\r?\n/;
const BYTE_ORDER_MARK = "﻿";
const JSON_ARRAY_START = "[";

/** Positions inside a `wrb.fr` node. */
const FrameIndex = {
  RPC_ID: 1,
  PAYLOAD: 2,
  ERROR_BLOCK: 5,
} as const;

/** Position of the numeric status code inside an error block. */
const ERROR_CODE_INDEX = 0;

export interface FrameError {
  /** Numeric status code from `errorBlock[0]` (e.g. 3, 5, 8); `null` when absent or not a number. */
  code: number | null;
  /** Every string inside ErrorInfo details plus known reason codes found anywhere; deduplicated, first-seen order. */
  reasons: string[];
  /** The error block exactly as decoded, kept for operator logs. */
  raw: unknown[];
}

export interface Frame {
  rpcid: string;
  /** Decoded payload; the original string when it was not valid JSON; `null` when the frame had none. */
  payload: unknown;
  /** `false` only when the payload was a string that failed to decode and is kept raw. */
  payloadParsed: boolean;
  /** Present only when the payload is null and position 5 holds an error block. */
  error?: FrameError;
}

type ParseResult = { ok: true; value: unknown } | { ok: false };

function tryParseJson(text: string): ParseResult {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    // Covers SyntaxError and RangeError (pathological nesting): both mean "not usable".
    return { ok: false };
  }
}

function stripPrefix(body: string): string {
  let text = body.startsWith(BYTE_ORDER_MARK) ? body.slice(BYTE_ORDER_MARK.length) : body;
  text = text.trimStart();
  return text.startsWith(XSSI_PREFIX) ? text.slice(XSSI_PREFIX.length) : text;
}

function isFrameNode(node: unknown[]): boolean {
  return node[0] === FRAME_MARKER && typeof node[FrameIndex.RPC_ID] === "string";
}

function decodePayload(raw: unknown): Pick<Frame, "payload" | "payloadParsed"> {
  if (typeof raw !== "string") {
    return { payload: raw ?? null, payloadParsed: true };
  }
  const parsed = tryParseJson(raw);
  return parsed.ok ? { payload: parsed.value, payloadParsed: true } : { payload: raw, payloadParsed: false };
}

/** Pushes children in reverse so popping the stack visits them in document order. */
function pushChildren(stack: unknown[], node: unknown[]): void {
  for (let index = node.length - 1; index >= 0; index -= 1) {
    stack.push(node[index]);
  }
}

/** Collects all strings below `root` (iteratively), skipping the ErrorInfo type URL itself. */
function collectStrings(root: unknown[], into: Set<string>): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node === "string") {
      if (!node.includes(ERROR_INFO_MARKER)) {
        into.add(node);
      }
    } else if (Array.isArray(node)) {
      pushChildren(stack, node);
    }
  }
}

function hasErrorInfoMarker(node: unknown[]): boolean {
  return node.some((item) => typeof item === "string" && item.includes(ERROR_INFO_MARKER));
}

function extractReasons(block: unknown[]): string[] {
  const reasons = new Set<string>();
  const stack: unknown[] = [block];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node === "string") {
      if (KNOWN_REASON_PATTERN.test(node)) {
        reasons.add(node);
      }
    } else if (Array.isArray(node)) {
      if (hasErrorInfoMarker(node)) {
        collectStrings(node, reasons);
        continue;
      }
      pushChildren(stack, node);
    }
  }
  return [...reasons];
}

function toFrame(node: unknown[]): Frame {
  const rawPayload = node[FrameIndex.PAYLOAD];
  const frame: Frame = { rpcid: node[FrameIndex.RPC_ID] as string, ...decodePayload(rawPayload) };
  const errorBlock = node[FrameIndex.ERROR_BLOCK];
  if (rawPayload == null && Array.isArray(errorBlock)) {
    const code = errorBlock[ERROR_CODE_INDEX];
    frame.error = {
      code: typeof code === "number" ? code : null,
      reasons: extractReasons(errorBlock),
      raw: errorBlock,
    };
  }
  return frame;
}

/** Depth-first, document-order search for frame nodes. Iterative so deep nesting cannot overflow the stack. */
function collectFrames(root: unknown, into: Frame[]): void {
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!Array.isArray(node)) {
      continue;
    }
    if (isFrameNode(node)) {
      into.push(toFrame(node));
      continue;
    }
    pushChildren(stack, node);
  }
}

/**
 * Decodes a batchexecute body into its `wrb.fr` frames, in document order.
 * Never throws; returns `[]` for empty, non-string or unrecognisable input.
 */
export function parseEnvelope(body: string): Frame[] {
  if (typeof body !== "string" || body.length === 0) {
    return [];
  }
  const text = stripPrefix(body);
  const frames: Frame[] = [];

  for (const rawLine of text.split(LINE_BREAK_PATTERN)) {
    const line = rawLine.trim();
    if (!line.startsWith(JSON_ARRAY_START)) {
      continue; // blank lines and chunk length numbers
    }
    const parsed = tryParseJson(line);
    if (parsed.ok) {
      collectFrames(parsed.value, frames);
    }
  }

  if (frames.length === 0) {
    const whole = tryParseJson(text.trim());
    if (whole.ok) {
      collectFrames(whole.value, frames);
    }
  }

  return frames;
}
