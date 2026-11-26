import { appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

/** Project timezone; the daily log file is named by the local date here. */
export const LOG_TIMEZONE = "Asia/Phnom_Penh";
export const LOG_DIR_NAME = "logs";
export const LOG_FILE_PREFIX = "host_bridge-";
export const LOG_FILE_EXTENSION = ".jsonl";
export const REDACTED = "[REDACTED]";

/** One line of the request log. Never holds the secret, headers, bodies or image content. */
export interface RequestLogEntry {
  method: string;
  path: string;
  sku: string | null;
  /** Gemini model that answered (gemini/generate only). */
  model?: string;
  /** Every Gemini try of the call: model, key number (never the key), outcome, seconds. */
  attempts?: string;
  status: number;
  duration_ms: number;
}

export interface RequestLogger {
  /** Appends one line. Implementations must never reject in normal use; callers still guard. */
  write(entry: RequestLogEntry): Promise<void>;
}

export interface RequestLoggerOptions {
  dataRoot: string;
  /** Redacted from every string field before writing. */
  secret: string;
  now?: () => Date;
  onError?: (error: unknown) => void;
}

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: LOG_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** `YYYY-MM-DD` of `date` in LOG_TIMEZONE. */
export function logDate(date: Date): string {
  const parts = Object.fromEntries(dateFormatter.formatToParts(date).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function logFilePath(dataRoot: string, date: Date): string {
  return join(dataRoot, LOG_DIR_NAME, `${LOG_FILE_PREFIX}${logDate(date)}${LOG_FILE_EXTENSION}`);
}

function redact(value: string, secret: string): string {
  if (secret === "") {
    return value;
  }
  return value.replaceAll(secret, REDACTED).replaceAll(encodeURIComponent(secret), REDACTED);
}

function defaultOnError(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`host_bridge: không ghi được nhật ký yêu cầu (${reason}).`);
}

/** Daily JSONL request log under `<dataRoot>\logs\`. Write failures are reported, never thrown. */
export function createRequestLogger(options: RequestLoggerOptions): RequestLogger {
  const { dataRoot, secret, now = () => new Date(), onError = defaultOnError } = options;
  const logDir = join(dataRoot, LOG_DIR_NAME);

  return {
    async write(entry) {
      try {
        const at = now();
        const line = {
          ts: at.toISOString(),
          method: redact(entry.method, secret),
          path: redact(entry.path, secret),
          sku: entry.sku === null ? null : redact(entry.sku, secret),
          ...(entry.model ? { model: redact(entry.model, secret) } : {}),
          ...(entry.attempts ? { attempts: redact(entry.attempts, secret) } : {}),
          status: entry.status,
          duration_ms: entry.duration_ms,
        };
        await mkdir(logDir, { recursive: true });
        await appendFile(logFilePath(dataRoot, at), `${JSON.stringify(line)}\n`, "utf8");
      } catch (error) {
        try {
          onError(error);
        } catch {
          // Logging must never break a request.
        }
      }
    },
  };
}
