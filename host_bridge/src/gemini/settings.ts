/**
 * Tunable settings of the Gemini relay (AI-1, amend 2026-11-26): the fallback model chain, call timeouts and how long an
 * overloaded model is left aside. They live in `sop/gemini.json` so Bắp Đại Ca can change them without a restart; the file is
 * reread when it changes, and a broken file never stops the relay (the last good settings stay in use).
 */
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";

/** One Gemini model name; shared with the /gemini/generate route. */
export const MODEL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
/** Longest fallback chain, in sop/gemini.json and in a request's `fallback_models`. */
export const MAX_FALLBACK_MODELS = 5;
const MIN_TIMEOUT_MS = 5_000;
/** n8n gives a Gemini node 240 s; one call must stay well below it. */
const MAX_TIMEOUT_MS = 180_000;
const MAX_PAUSE_MS = 60 * 60_000;
const MAX_OVERLOAD_HITS = 10;

/** A call purpose, e.g. `image_script` (AI-2): lowercase words joined by `_`. */
export const PURPOSE_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;

export interface GeminiSettings {
  fallback_models: string[];
  /** Chain tried after the main model for one call purpose, instead of `fallback_models` (AI-2). */
  fallback_models_by_purpose?: Record<string, string[]>;
  call_timeout_ms: number;
  image_call_timeout_ms: number;
  model_pause_ms: number;
  model_overload_hits: number;
}

/** Used only when `sop/gemini.json` cannot be read at all; same values as the committed file. */
export const DEFAULT_GEMINI_SETTINGS: GeminiSettings = {
  fallback_models: ["gemini-3.8-flash", "gemini-3.5-flash-lite"],
  fallback_models_by_purpose: { image_script: ["gemini-3.8-flash", "gemini-3.6-flash"] },
  call_timeout_ms: 90_000,
  image_call_timeout_ms: 75_000,
  model_pause_ms: 120_000,
  model_overload_hits: 1,
};

const timeout = z.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS);
const schema = z.strictObject({
  _note: z.string().optional(),
  fallback_models: z.array(z.string().regex(MODEL_NAME_PATTERN)).max(MAX_FALLBACK_MODELS),
  fallback_models_by_purpose: z
    .record(z.string().regex(PURPOSE_PATTERN), z.array(z.string().regex(MODEL_NAME_PATTERN)).max(MAX_FALLBACK_MODELS))
    .optional(),
  call_timeout_ms: timeout,
  image_call_timeout_ms: timeout,
  model_pause_ms: z.number().int().min(0).max(MAX_PAUSE_MS),
  model_overload_hits: z.number().int().min(1).max(MAX_OVERLOAD_HITS),
});

export type ParseGeminiSettingsResult = { ok: true; settings: GeminiSettings } | { ok: false; message_vi: string };

export function parseGeminiSettings(value: unknown): ParseGeminiSettingsResult {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join(".") || "file"}: ${issue.message}`).join("; ");
    return { ok: false, message_vi: `sop/gemini.json sai dạng (${detail}); relay giữ cấu hình đọc được lần trước.` };
  }
  const { _note: _ignored, ...settings } = parsed.data;
  return { ok: true, settings };
}

export interface GeminiSettingsSource {
  get(): GeminiSettings;
}

export interface GeminiSettingsSourceOptions {
  /** Told once per bad version of the file (missing, unreadable, invalid). */
  onError?: (message_vi: string) => void;
}

/** Reads `path` on first use and again whenever its modification time changes. */
export function createGeminiSettingsSource(path: string, options: GeminiSettingsSourceOptions = {}): GeminiSettingsSource {
  const report = options.onError ?? ((message: string) => console.error(message));
  let current: GeminiSettings = DEFAULT_GEMINI_SETTINGS;
  /** Version (mtime) last read successfully; a failed read is retried at the next call (a file locked or half written on Windows). */
  let loadedVersion: string | null = null;
  /** Version whose failure was already reported, so a broken file is reported once. */
  let reportedVersion: string | null = null;
  const fail = (version: string, message: string) => {
    if (reportedVersion !== version) report(message);
    reportedVersion = version;
    return current;
  };
  const keeping = () => (loadedVersion === null ? "relay dùng cấu hình mặc định" : "relay giữ cấu hình đọc được lần trước");

  return {
    get() {
      let version: string;
      try {
        version = String(statSync(path).mtimeMs);
      } catch {
        return fail("missing", `Không thấy sop/gemini.json (${path}); ${keeping()}.`);
      }
      if (version === loadedVersion) return current;
      let raw: unknown;
      try {
        raw = JSON.parse(readFileSync(path, "utf8"));
      } catch {
        return fail(version, `sop/gemini.json không đọc được hoặc không phải JSON hợp lệ; ${keeping()}.`);
      }
      const result = parseGeminiSettings(raw);
      if (!result.ok) return fail(version, result.message_vi);
      current = result.settings;
      loadedVersion = version;
      reportedVersion = null;
      return current;
    },
  };
}
