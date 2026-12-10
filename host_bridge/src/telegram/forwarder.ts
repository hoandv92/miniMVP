/**
 * Pushes one Telegram update to the internal n8n webhook `telegram_inbox` (TGL-2, TGL-9, ADR 0014).
 * The secret header and the URL are never put in a result: every outcome is a fixed shape built
 * from the HTTP status only. `forward` never rejects, so the inbox loop can treat any non-ok as
 * "do not move the offset, retry later".
 */

/** Path of the n8n inbox webhook, appended to `config.n8nBaseUrl`. */
export const TELEGRAM_INBOX_WEBHOOK_PATH = "/webhook/telegram-update";
/** `executionTimeout` of telegram_poller (n8n/workflows/telegram_poller.json, settings), in ms. A test keeps the two in step. */
export const POLLER_EXECUTION_TIMEOUT_MS = 180_000;
/** Spare time on top of the longest the poller may run. */
export const FORWARD_TIMEOUT_MARGIN_MS = 30_000;
/**
 * Longest wait for n8n to accept one update. It must outlast the longest telegram_poller execution: past it the same update
 * is sent again while the first execution still runs, the approvals row still reads `waiting`, and the approval would be
 * resumed twice (review 2026-12-10). Resending early frees no queue anyway: the next update waits for this one.
 */
export const FORWARD_TIMEOUT_MS = POLLER_EXECUTION_TIMEOUT_MS + FORWARD_TIMEOUT_MARGIN_MS;
export const BRIDGE_SECRET_HEADER = "X-Bridge-Secret";
/** n8n answers with this field when it already knows the Telegram chat of the update. */
export const FORWARD_CHAT_ID_FIELD = "telegram_chat_id";

const JSON_CONTENT_TYPE = "application/json";
const HTTP_SUCCESS_MIN = 200;
const HTTP_SUCCESS_MAX = 299;
const TRAILING_SLASHES = /\/+$/;

export type ForwardFailureReason = "http" | "network" | "timeout";

export type ForwardResult = { ok: true; chatId: string | null } | { ok: false; status: number | null; reason: ForwardFailureReason };

export interface TelegramForwarder {
  /** Never rejects. `ok: true` means n8n answered 2xx and the offset may move past this update. */
  forward(update: unknown): Promise<ForwardResult>;
}

export interface N8nForwarderOptions {
  baseUrl: string;
  secret: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

function isSuccess(status: number): boolean {
  return status >= HTTP_SUCCESS_MIN && status <= HTTP_SUCCESS_MAX;
}

/** The chat id n8n reports, or null for any body that is not a JSON object with a non-empty string field. */
async function readChatId(response: Response): Promise<string | null> {
  try {
    const parsed = JSON.parse(await response.text()) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }
    const chatId = (parsed as Record<string, unknown>)[FORWARD_CHAT_ID_FIELD];
    return typeof chatId === "string" && chatId !== "" ? chatId : null;
  } catch {
    // Empty, non-JSON or broken body: n8n still accepted the update.
    return null;
  }
}

export function createN8nForwarder(options: N8nForwarderOptions): TelegramForwarder {
  const { secret } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? FORWARD_TIMEOUT_MS;
  const url = `${options.baseUrl.replace(TRAILING_SLASHES, "")}${TELEGRAM_INBOX_WEBHOOK_PATH}`;

  return {
    async forward(update) {
      let body: string;
      try {
        body = JSON.stringify(update);
      } catch {
        return { ok: false, status: null, reason: "network" };
      }
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": JSON_CONTENT_TYPE, [BRIDGE_SECRET_HEADER]: secret },
          body,
          // A redirect would carry the secret header to another place: treat it as a refusal instead.
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (error) {
        // The caught error may quote the URL or request details: it is dropped, not wrapped.
        return { ok: false, status: null, reason: isTimeout(error) ? "timeout" : "network" };
      }
      if (!isSuccess(response.status)) {
        // Release the connection; the body (which could echo the request) is never read into a result.
        await response.body?.cancel().catch(() => undefined);
        return { ok: false, status: response.status, reason: "http" };
      }
      return { ok: true, chatId: await readChatId(response) };
    },
  };
}
