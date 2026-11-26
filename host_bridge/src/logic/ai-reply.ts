/**
 * Reading a Gemini answer and writing the retry prompt (LOGIC-1, decision 0008). Moved out of the six `Parse Gemini`
 * and the two `Build retry Gemini` Code nodes of sku_intake and image_round; pure. The schema check itself stays in
 * `/logic/validate-ai`.
 */

export interface RelayAnswer {
  statusCode?: number | null;
  /** Body of `POST /gemini/generate` (or Gemini's own answer shape). */
  body?: unknown;
  /** n8n's request error, when the call itself failed. */
  error?: { message?: unknown } | null;
}

export interface AiReplyInput {
  relay: RelayAnswer;
  sku: string;
  /** Step name for messages, for example `analyze_product`, `image_script`, `score_images`. */
  step: string;
  /** 1 for the first call, 2 for the retry after a schema error. */
  try_num: number;
  /** True when an empty answer must stop the workflow instead of reaching the schema check. */
  reject_empty?: boolean;
}

export interface UsageLog {
  key_index: number | null;
  /** The model that answered (a fallback when the requested one was overloaded), or null when the relay names none. */
  model: string | null;
  pool: unknown;
  prompt_tokens: number;
  candidate_tokens: number;
  thought_tokens: number;
  total_tokens: number;
}

export interface AiReplyError {
  code: string;
  message_vi: string;
  action_vi: string;
}

export type AiReplyResult = { ok: true; payload: unknown; finish_reason: string; usage: UsageLog } | { ok: false; error: AiReplyError };

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json => (value !== null && typeof value === "object" ? (value as Json) : {});
/** The error text is embedded in JSON by the workflow, so quotes become apostrophes. */
const clean = (value: unknown): string => String(value ?? "").replace(/"/g, "'");
const MAX_ERROR_DETAIL = 180;

function relayError(input: AiReplyInput, body: Json): AiReplyError {
  const apiError = asObject(body.error);
  if (typeof apiError.message_vi === "string" && apiError.message_vi !== "") {
    return {
      code: String(apiError.code || "GEMINI_ERROR"),
      message_vi: clean(apiError.message_vi),
      action_vi: clean(apiError.action_vi || `Gõ /retry ${input.sku} sau khi kiểm tra.`),
    };
  }
  const detail = input.relay.error?.message ?? `HTTP ${input.relay.statusCode ?? "ERR"}`;
  return {
    code: "GEMINI_RELAY_FAILED",
    message_vi: clean(`Lỗi gọi relay Gemini ở bước ${input.step} (lần ${input.try_num}): ${String(detail).slice(0, MAX_ERROR_DETAIL)}`),
    action_vi: clean(`Kiểm host_bridge đang chạy và GEMINI_API_KEYS trong .env, rồi gõ /retry ${input.sku}.`),
  };
}

/** Turns the relay's answer into the parsed payload (or the text, when it is not JSON), usage numbers and the finish reason. */
export function parseAiReply(input: AiReplyInput): AiReplyResult {
  const relay = input.relay;
  const body = asObject(relay.body ?? relay);
  if (relay.error || (relay.statusCode ?? null) !== 200 || body.error) {
    return { ok: false, error: relayError(input, body) };
  }
  const candidate = asObject((Array.isArray(body.candidates) ? body.candidates : [])[0]);
  const parts = (Array.isArray(asObject(candidate.content).parts) ? (asObject(candidate.content).parts as Json[]) : []).map(asObject);
  const textPart = parts.find((part) => !part.thought && typeof part.text === "string") ?? parts[0];
  const text = textPart?.text;
  const finish_reason = String(candidate.finishReason ?? asObject(body.promptFeedback).blockReason ?? "UNKNOWN");

  let payload: unknown = null;
  if (typeof text === "string" && text.trim() !== "") {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (payload === null && input.reject_empty) {
    return {
      ok: false,
      error: {
        code: "GEMINI_EMPTY_REPLY",
        message_vi: `Gemini không trả JSON hợp lệ (lần ${input.try_num}, lý do: ${finish_reason === "UNKNOWN" ? "EMPTY" : finish_reason}).`,
        action_vi: `Gõ /retry ${input.sku} để thử lại; nếu lặp lại thì đổi model trong settings.`,
      },
    };
  }
  const usage = asObject(body.usageMetadata);
  const count = (value: unknown): number => (typeof value === "number" ? value : 0);
  return {
    ok: true,
    payload,
    finish_reason,
    usage: {
      key_index: typeof body.key_index === "number" ? body.key_index : null,
      model: typeof body.model === "string" ? body.model : null,
      pool: body.pool ?? null,
      prompt_tokens: count(usage.promptTokenCount),
      candidate_tokens: count(usage.candidatesTokenCount),
      thought_tokens: count(usage.thoughtsTokenCount),
      total_tokens: count(usage.totalTokenCount),
    },
  };
}

export interface RetryPromptInput {
  prompt_base: string;
  /** Sentence that tells the model its last answer failed the schema check, ending with a colon. */
  intro: string;
  /** Optional line about the previous answer (for example that it had no text), placed after the intro. */
  note?: string;
  /** Set when the previous answer had no text: tells the model why it was empty. */
  previous_finish_reason?: string | null;
  errors: readonly { path?: string; code: string; message_vi: string }[];
}

/** The prompt of the single retry after a schema error: the original prompt, the intro, and every error found. */
export function buildRetryPrompt(input: RetryPromptInput): string {
  const lines = input.errors.map((error) => `- ${error.path || "root"} [${error.code}]: ${error.message_vi}`).join("\n");
  const previous = input.previous_finish_reason ? `\n(Previous response had no text; reason: ${input.previous_finish_reason})` : "";
  return `${input.prompt_base}\n\n${input.intro}${previous}${input.note ?? ""}\n${lines}`;
}
