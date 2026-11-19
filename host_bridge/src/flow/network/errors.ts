/**
 * Pure classification of batchexecute error frames (Flow spec 5.5, bẫy B7).
 *
 * Matching runs on the classified parts of the error only: the numeric status code
 * and reason codes shaped like `UPPER_SNAKE_CASE`, compared token by token. Free-text
 * messages are never substring-searched for `429`, `quota`, etc. The one exception the
 * spec names is the sentence "we noticed some unusual activity", which is searched in
 * every string of the reasons and of the raw block.
 *
 * Precedence (first match wins):
 *   1. unusual activity, explicit (sentence or reason token)
 *   2. safety (reason token)
 *   3. quota (code 8 or reason token)
 *   4. unusual activity, heuristic (code 3 with nothing above)
 * Explicit unusual activity comes first because missing it keeps sending from a flagged
 * account, which is the costliest mistake.
 *
 * The event-log packet `WuwhI` (B1, 2026-11-19) is not part of generation: only explicit
 * unusual-activity evidence on it counts (rule 1); everything else is a non-fatal generic error.
 */
import type { Frame } from "./envelope.js";
import { RpcId } from "./records.js";

export const RpcErrorKind = {
  UNUSUAL_ACTIVITY: "unusual_activity",
  SAFETY: "safety",
  QUOTA: "quota",
  /** Not one of the three kinds; fatal only on `ogiZ0b`. */
  GENERIC: "generic",
} as const;

export type RpcErrorKindValue = (typeof RpcErrorKind)[keyof typeof RpcErrorKind];

/** The three kinds spec 5.5 names; always fatal after Send. */
type ClassifiedKind = Exclude<RpcErrorKindValue, typeof RpcErrorKind.GENERIC>;

/** gRPC-style status codes that carry meaning here. */
export const RpcStatusCode = {
  INVALID_ARGUMENT: 3,
  NOT_FOUND: 5,
  RESOURCE_EXHAUSTED: 8,
} as const;

/** Sentence Flow shows when it flags the account; matched case-insensitively. */
export const UNUSUAL_ACTIVITY_SENTENCE = "we noticed some unusual activity";

/** Only strings with this shape count as reason codes. */
const REASON_CODE_SHAPE = /^[A-Z][A-Z0-9_]*$/;

/** Token patterns: each alternative must be bounded by `_` or the string edges. */
export const UNUSUAL_REASON_PATTERN = /(?:^|_)(?:UNUSUAL_ACTIVITY|BOT|ABUSE|RECAPTCHA)(?:_|$)/;
export const SAFETY_REASON_PATTERN = /(?:^|_)(?:SAFETY|POLICY|UNSAFE|RAI_FILTERED)(?:_|$)/;
export const QUOTA_REASON_PATTERN = /(?:^|_)(?:QUOTA|EXHAUSTED|CREDITS?|RATE_LIMIT(?:ED)?)(?:_|$)/;

/** Errors on these rpcids are fatal after Send even when unclassified. */
const FATAL_RPCIDS: ReadonlySet<string> = new Set([RpcId.IMAGE_RESULT]);

/** Packets outside generation: only explicit unusual-activity evidence on them is fatal (no code 3/8 heuristics). */
const EXPLICIT_ONLY_RPCIDS: ReadonlySet<string> = new Set([RpcId.EVENT_LOG]);

const UNKNOWN_CODE_VI = "không rõ";

const Guidance: Record<ClassifiedKind, { message_vi: string; action_vi: string }> = {
  [RpcErrorKind.UNUSUAL_ACTIVITY]: {
    message_vi: "Flow từ chối do phát hiện hoạt động bất thường. Đã dừng để bảo vệ tài khoản.",
    action_vi:
      "Mở cửa sổ Chrome của module Flow, kiểm tra tài khoản Google và Project đang dùng, rồi chạy tiếp bằng /resume_flow.",
  },
  [RpcErrorKind.SAFETY]: {
    message_vi: "Prompt chạm bộ lọc an toàn của Flow nên ảnh không được tạo.",
    action_vi: "Chỉnh nhẹ mô tả trang phục hoặc bối cảnh của cảnh này rồi chạy lại cảnh.",
  },
  [RpcErrorKind.QUOTA]: {
    message_vi: "Hết hạn mức hoặc chạm giới hạn tốc độ của Flow.",
    action_vi: "Chờ hạn mức Flow làm mới rồi chạy tiếp bằng /resume_flow.",
  },
};

function genericGuidance(rpcid: string, code: number | null, fatal: boolean): { message_vi: string; action_vi: string } {
  const label = `${rpcid} (mã ${code ?? UNKNOWN_CODE_VI})`;
  return fatal
    ? {
        message_vi: `Flow trả lỗi chưa rõ nguyên nhân cho yêu cầu ${label}; cảnh này đã dừng.`,
        action_vi: "Xem nguyên văn khung lỗi trong nhật ký Flow, rồi chạy lại cảnh này.",
      }
    : {
        message_vi: `Flow trả lỗi phụ cho yêu cầu ${label}; việc tạo ảnh vẫn tiếp tục.`,
        action_vi: "Chưa cần làm gì; nếu lỗi lặp lại, xem nguyên văn khung lỗi trong nhật ký Flow.",
      };
}

export interface RpcErrorContext {
  /** `true` once Send was clicked for the current shot (set before the click, bẫy B9). */
  generationSubmitted: boolean;
}

export interface RpcErrorResult {
  kind: RpcErrorKindValue;
  fatal: boolean;
  rpcid: string;
  code: number | null;
  reasons: string[];
  /** The error block exactly as decoded (same reference), for operator logs. */
  raw: unknown;
  message_vi: string;
  action_vi: string;
}

export interface EnvelopeErrorSummary {
  /** First fatal error in frame order, or `null`. */
  fatal: RpcErrorResult | null;
  /** Every non-fatal error, in frame order. */
  nonFatal: RpcErrorResult[];
}

interface NormalizedError {
  rpcid: string;
  code: number | null;
  reasons: string[];
  raw: unknown;
}

function normalize(frame: unknown): NormalizedError | null {
  if (typeof frame !== "object" || frame === null) {
    return null;
  }
  const { rpcid, error } = frame as Partial<Frame>;
  if (typeof error !== "object" || error === null) {
    return null;
  }
  const { code, reasons, raw } = error as Partial<NonNullable<Frame["error"]>>;
  return {
    rpcid: typeof rpcid === "string" ? rpcid : "",
    code: typeof code === "number" ? code : null,
    reasons: Array.isArray(reasons) ? reasons.filter((reason): reason is string => typeof reason === "string") : [],
    raw,
  };
}

/** Iterative, cycle-safe check whether any string below `root` satisfies `test`. */
function someString(root: unknown, test: (value: string) => boolean): boolean {
  const seen = new Set<unknown[]>();
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (typeof node === "string") {
      if (test(node)) {
        return true;
      }
    } else if (Array.isArray(node) && !seen.has(node)) {
      seen.add(node);
      for (const child of node) {
        stack.push(child);
      }
    }
  }
  return false;
}

function containsUnusualSentence(value: string): boolean {
  return value.toLowerCase().includes(UNUSUAL_ACTIVITY_SENTENCE);
}

function hasReasonCode(reasons: readonly string[], pattern: RegExp): boolean {
  return reasons.some((reason) => REASON_CODE_SHAPE.test(reason) && pattern.test(reason));
}

/** Applies the precedence documented at the top of this file. */
function detectKind(error: NormalizedError): ClassifiedKind | null {
  const { code, reasons, raw } = error;
  if (
    hasReasonCode(reasons, UNUSUAL_REASON_PATTERN) ||
    someString(reasons, containsUnusualSentence) ||
    someString(raw, containsUnusualSentence)
  ) {
    return RpcErrorKind.UNUSUAL_ACTIVITY;
  }
  if (EXPLICIT_ONLY_RPCIDS.has(error.rpcid)) {
    return null;
  }
  if (hasReasonCode(reasons, SAFETY_REASON_PATTERN)) {
    return RpcErrorKind.SAFETY;
  }
  if (code === RpcStatusCode.RESOURCE_EXHAUSTED || hasReasonCode(reasons, QUOTA_REASON_PATTERN)) {
    return RpcErrorKind.QUOTA;
  }
  if (code === RpcStatusCode.INVALID_ARGUMENT) {
    return RpcErrorKind.UNUSUAL_ACTIVITY;
  }
  return null;
}

function isBaselineNoise(error: NormalizedError): boolean {
  return error.rpcid === RpcId.MEDIA_BY_ID && error.code === RpcStatusCode.NOT_FOUND;
}

/**
 * Classifies one frame's error.
 * Returns `null` when the frame has no error, when it arrived before Send (history
 * loading) or when it is `as29s` NOT_FOUND noise (media-by-id lookup before an upload). After Send
 * the three kinds are fatal (only explicit unusual activity on the `WuwhI` event log); unclassified
 * errors are fatal on `ogiZ0b` and non-fatal elsewhere.
 */
export function classifyFrameError(frame: Frame, ctx: RpcErrorContext): RpcErrorResult | null {
  if (ctx?.generationSubmitted !== true) {
    return null;
  }
  const error = normalize(frame);
  if (error === null) {
    return null;
  }
  const kind = detectKind(error);
  if (kind !== null) {
    return { ...error, kind, fatal: true, ...Guidance[kind] };
  }
  if (isBaselineNoise(error)) {
    return null;
  }
  const fatal = FATAL_RPCIDS.has(error.rpcid);
  return { ...error, kind: RpcErrorKind.GENERIC, fatal, ...genericGuidance(error.rpcid, error.code, fatal) };
}

/** Classifies every frame: the first fatal error plus all non-fatal ones, in frame order. */
export function classifyEnvelopeErrors(frames: readonly Frame[], ctx: RpcErrorContext): EnvelopeErrorSummary {
  const summary: EnvelopeErrorSummary = { fatal: null, nonFatal: [] };
  if (!Array.isArray(frames)) {
    return summary;
  }
  for (const frame of frames) {
    const result = classifyFrameError(frame, ctx);
    if (result === null) {
      continue;
    }
    if (!result.fatal) {
      summary.nonFatal.push(result);
    } else if (summary.fatal === null) {
      summary.fatal = result;
    }
  }
  return summary;
}
