import { existsSync, statSync } from "node:fs";
import { isIPv4, isIPv6 } from "node:net";
import { isAbsolute } from "node:path";
import { z } from "zod";

export const MIN_SECRET_LENGTH = 32;
export const DEFAULT_PORT = 8790;
export const DEFAULT_BIND = "127.0.0.1";
export const DEFAULT_CHROME_CDP_PORT = 9333;
export const DEFAULT_N8N_BASE_URL = "http://localhost:5678";
const MAX_PORT = 65535;

export interface Config {
  port: number;
  bind: string;
  secret: string;
  dataRoot: string;
  chromeProfileDir: string;
  chromeCdpPort: number;
  n8nBaseUrl: string;
  n8nApiKey: string | undefined;
  /** Telegram relay (TG-3); undefined makes /telegram/* answer 503. */
  telegramBotToken: string | undefined;
  /** Gemini multi-key rotation relay (AI-1); empty array makes /gemini/* answer 503. */
  geminiApiKeys: readonly string[];
}

/** Thrown when the environment is invalid. Never carries secret values. */
export class ConfigError extends Error {
  readonly code = "CONFIG_INVALID";
  readonly message_vi: string;
  readonly action_vi: string;

  constructor(readonly fields: string[], details: string[]) {
    super(`Invalid configuration: ${fields.join(", ")}`);
    this.name = "ConfigError";
    this.message_vi = `Cấu hình .env không hợp lệ: ${details.join("; ")}.`;
    this.action_vi = "Mở file .env ở thư mục gốc repo, sửa các dòng trên theo .env.example rồi chạy lại host_bridge.";
  }
}

const emptyToUndefined = (value: unknown) => (value === "" ? undefined : value);

const IPV4_LOOPBACK_PREFIX = "127.";
const IPV6_LOOPBACK = "::1";

/**
 * Decision 0007: host_bridge listens on loopback only (Docker Desktop forwards host.docker.internal to it).
 * Literal IPs only: "localhost" may resolve to either family, and any wider bind needs a new decision.
 */
function isLoopbackAddress(address: string): boolean {
  return (isIPv4(address) && address.startsWith(IPV4_LOOPBACK_PREFIX)) || (isIPv6(address) && address === IPV6_LOOPBACK);
}

const TELEGRAM_TOKEN_PATTERN = /^\d+:[A-Za-z0-9_-]{30,}$/;
const GEMINI_API_KEY_PATTERN = /^(?:AIza[0-9A-Za-z_-]{30,60}|AQ\.[0-9A-Za-z._-]{30,120})$/;

const geminiKeysSchema = z
  .string()
  .optional()
  .transform((raw, ctx) => {
    if (raw === undefined || raw.trim() === "") {
      return [] as string[];
    }
    const tokens = raw
      .split(/[,;\s]+/)
      .map((part) => part.replace(/^["']+|["']+$/g, "").trim())
      .filter((part) => part !== "");
    if (tokens.length === 0) {
      return [] as string[];
    }
    const deduped: string[] = [];
    for (let idx = 0; idx < tokens.length; idx += 1) {
      const token = tokens[idx] ?? "";
      if (!GEMINI_API_KEY_PATTERN.test(token)) {
        ctx.addIssue({
          code: "custom",
          message: `khóa thứ ${idx + 1} (dài ${token.length} ký tự) sai định dạng khóa Gemini API (AIza... hoặc AQ....)`,
        });
        return z.NEVER;
      }
      if (!deduped.includes(token)) {
        deduped.push(token);
      }
    }
    return deduped;
  });

const port = (fallback: number) =>
  z.preprocess(emptyToUndefined, z.coerce.number().int().min(1).max(MAX_PORT).default(fallback));

const absolutePath = z.string().min(1).refine(isAbsolute, { message: "phải là đường dẫn tuyệt đối" });

const existingDirectory = absolutePath.refine((path) => existsSync(path) && statSync(path).isDirectory(), {
  message: "thư mục không tồn tại",
});

const envSchema = z.object({
  HOST_BRIDGE_PORT: port(DEFAULT_PORT),
  HOST_BRIDGE_BIND: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .refine(isLoopbackAddress, { message: "chỉ được là địa chỉ loopback (127.x.x.x hoặc ::1), xem quyết định 0007" })
      .default(DEFAULT_BIND),
  ),
  HOST_BRIDGE_SECRET: z.string().min(MIN_SECRET_LENGTH, { message: `cần ít nhất ${MIN_SECRET_LENGTH} ký tự` }),
  CAMFLOW_DATA_ROOT: existingDirectory,
  CHROME_PROFILE_DIR: absolutePath,
  CHROME_CDP_PORT: port(DEFAULT_CHROME_CDP_PORT),
  N8N_BASE_URL: z.preprocess(emptyToUndefined, z.url().default(DEFAULT_N8N_BASE_URL)),
  N8N_API_KEY: z.preprocess(emptyToUndefined, z.string().optional()),
  TELEGRAM_BOT_TOKEN: z.preprocess(
    emptyToUndefined,
    z.string().regex(TELEGRAM_TOKEN_PATTERN, { message: "sai dạng token của BotFather (<số>:<chuỗi ≥ 30 ký tự>)" }).optional(),
  ),
  GEMINI_API_KEYS: geminiKeysSchema,
});

/** Validates the environment and returns a typed config, or throws ConfigError. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    // Only field names and rule messages are reported; input values are never echoed.
    const details = result.error.issues.map((issue) => `${String(issue.path[0])} ${issue.message}`);
    throw new ConfigError(fields, details);
  }
  const e = result.data;
  return {
    port: e.HOST_BRIDGE_PORT,
    bind: e.HOST_BRIDGE_BIND,
    secret: e.HOST_BRIDGE_SECRET,
    dataRoot: e.CAMFLOW_DATA_ROOT,
    chromeProfileDir: e.CHROME_PROFILE_DIR,
    chromeCdpPort: e.CHROME_CDP_PORT,
    n8nBaseUrl: e.N8N_BASE_URL,
    n8nApiKey: e.N8N_API_KEY,
    telegramBotToken: e.TELEGRAM_BOT_TOKEN,
    geminiApiKeys: e.GEMINI_API_KEYS,
  };
}
