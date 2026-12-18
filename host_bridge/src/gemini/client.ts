import type { GeminiSettings } from "./settings.js";

/**
 * Multi-key Gemini rotation relay (docs/specs/2026-11-18-mini-mvp.md AI-1, docs/contracts/ai_calls.md).
 * API keys are sent via `x-goog-api-key` header (never in URL) and NEVER appear in any error, response or log.
 */

export const GEMINI_API_BASE_URL =
	"https://generativelanguage.googleapis.com/v1beta/models";
/** One call without images (writing, translation); short so a hanging call moves on quickly (exp/gemini-model-fallback). */
export const GEMINI_CALL_TIMEOUT_MS = 45_000;
/** One call that carries inline images (analysis, scoring). */
export const GEMINI_IMAGE_CALL_TIMEOUT_MS = 75_000;
/** Overloads (503 or no answer) on one model in one call before the relay leaves it for the next model. */
export const MODEL_OVERLOAD_HITS = 2;
/** How long a model that kept failing with 503 is left aside before it is tried again. */
export const MODEL_PAUSE_MS = 2 * 60_000;
/** A model Google does not know (404) is left aside this long when other models remain. */
const MODEL_NOT_FOUND_PAUSE_MS = 60 * 60_000;
/** Whole request budget across keys; below n8n's 240 s node timeout so the relay never burns keys after n8n gave up. */
export const GEMINI_TOTAL_TIMEOUT_MS = 200_000;
export const TRANSIENT_COOLDOWN_MS = 60_000;
export const DEFAULT_DAILY_QUOTA_COOLDOWN_MS = 6 * 3_600_000;
const MAX_PARSED_COOLDOWN_MS = 24 * 3_600_000;
/** A quoted delay below this is not trusted for a daily quota. */
const MIN_DAILY_QUOTA_COOLDOWN_MS = 5 * 60_000;

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVICE_UNAVAILABLE = 503;
const KEY_SHAPE_SCRUB = /(?:AIza[0-9A-Za-z_-]{16,}|AQ\.[0-9A-Za-z._-]{16,})/g;
// Only a quota that names its day window is a daily quota: per-minute free-tier errors carry the same metric name.
const DAILY_QUOTA_HINT = /per_day|PerDay|requests per day|per day/i;
// Google answers 400 INVALID_ARGUMENT (reason API_KEY_INVALID), not 401/403, for a malformed or revoked key.
const INVALID_KEY_HINT = /API_KEY_INVALID|API key (?:not valid|expired)/i;
const RETRY_IN_PATTERN =
	/retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i;

export enum GeminiErrorCode {
	BadRequest = "GEMINI_BAD_REQUEST",
	ModelNotFound = "GEMINI_MODEL_NOT_FOUND",
	KeyRejected = "GEMINI_KEY_REJECTED",
	KeysExhausted = "GEMINI_KEYS_EXHAUSTED",
	/** Google answered 503 "high demand" on every key: more keys do not help. */
	Overloaded = "GEMINI_OVERLOADED",
	BadResponse = "GEMINI_BAD_RESPONSE",
	Upstream = "GEMINI_UPSTREAM_ERROR",
}

/** One try of one key on one model; `outcome` is the HTTP status, "timeout" or "network". Never holds the key. */
export interface GeminiAttempt {
	model: string;
	key_index: number;
	outcome: string;
	ms: number;
}

/** "gemini-3.5-flash k1 503 1.2s; gemini-3.8-flash k2 200 9.8s" for the request log. */
export function summariseAttempts(attempts: readonly GeminiAttempt[]): string {
	return attempts
		.map(
			(attempt) =>
				`${attempt.model} k${attempt.key_index} ${attempt.outcome} ${(attempt.ms / 1000).toFixed(1)}s`,
		)
		.join("; ");
}

export class GeminiError extends Error {
	/** Every try of the failed call (filled by the pool), for the request log. */
	attempts?: GeminiAttempt[];

	constructor(
		readonly code: GeminiErrorCode,
		readonly message_vi: string,
		readonly action_vi: string,
	) {
		super(code);
		this.name = "GeminiError";
	}
}

export interface GeminiPoolStatus {
	configured: number;
	available: number;
}

export interface GeminiGenerateInput {
	model: string;
	/** Models to try, in order, after `model`; missing uses the pool's `fallbackModels`. */
	fallbackModels?: readonly string[];
	/** What the call is for; picks `fallback_models_by_purpose[purpose]` of the live settings when no `fallbackModels` is given (AI-2). */
	purpose?: string;
	contents: readonly unknown[];
	generationConfig?: Record<string, unknown>;
}

export interface GeminiGenerateResult {
	candidates: unknown[];
	usageMetadata: Record<string, unknown>;
	promptFeedback?: unknown;
	/** 1-based index of the key that served the request (never the key string). */
	key_index: number;
	/** The model that answered (the requested one or a fallback). */
	model: string;
	/** Every try of this call, the answering one last. */
	attempts: GeminiAttempt[];
	pool: GeminiPoolStatus;
}

export interface GeminiApi {
	generate(input: GeminiGenerateInput): Promise<GeminiGenerateResult>;
	status(): GeminiPoolStatus;
}

export interface GeminiPoolOptions {
	keys: readonly string[];
	fetchImpl?: typeof fetch;
	timeoutMs?: number;
	/** Budget for one `generate` across all keys; default `GEMINI_TOTAL_TIMEOUT_MS`. */
	totalTimeoutMs?: number;
	baseUrl?: string;
	now?: () => number;
	/** Timeout of one call that carries inline images; default GEMINI_IMAGE_CALL_TIMEOUT_MS. */
	imageTimeoutMs?: number;
	/** Fallback chain used when a request names none and there is no `settings`; default none. */
	fallbackModels?: readonly string[];
	/** Live settings from sop/gemini.json (AI-1, amend 2026-11-26); read at every call, they win over the fixed options above. */
	settings?: () => GeminiSettings;
}

function scrubSecrets(text: string, keys: readonly string[]): string {
	let out = text.replace(KEY_SHAPE_SCRUB, "[REDACTED]");
	for (const key of keys) {
		if (key !== "") {
			out = out.replaceAll(key, "[REDACTED]");
		}
	}
	return out;
}

export function parseRetryDelayMs(text: string): number | undefined {
	const match = RETRY_IN_PATTERN.exec(text);
	if (!match) return undefined;
	const hours = match[1] ? Number(match[1]) : 0;
	const minutes = match[2] ? Number(match[2]) : 0;
	const seconds = match[3] ? Number(match[3]) : 0;
	const totalMs = Math.ceil((hours * 3600 + minutes * 60 + seconds) * 1000);
	if (!Number.isFinite(totalMs) || totalMs <= 0) return undefined;
	return Math.min(totalMs, MAX_PARSED_COOLDOWN_MS);
}

async function readErrorText(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as {
			error?: { message?: unknown; status?: unknown };
		} | null;
		const msg =
			typeof body?.error?.message === "string" ? body.error.message : "";
		const st = typeof body?.error?.status === "string" ? body.error.status : "";
		const details = (body?.error as { details?: unknown } | undefined)?.details;
		const reasons = Array.isArray(details)
			? details
					.map((item) =>
						typeof (item as { reason?: unknown })?.reason === "string"
							? (item as { reason: string }).reason
							: "",
					)
					.filter(Boolean)
					.join(" ")
			: "";
		return `${st} ${reasons} ${msg}`.replace(/\s+/g, " ").trim();
	} catch {
		return "";
	}
}

/**
 * Wait of one call: never past the whole-call budget, so a call started at second 199 is cut at 200 s instead of running its full
 * timeout after n8n (240 s) may have given up (inspect 2026-11-26).
 */
export function callTimeoutFor(
	callTimeoutMs: number,
	totalTimeoutMs: number,
	elapsedMs: number,
): number {
	return Math.max(1, Math.min(callTimeoutMs, totalTimeoutMs - elapsedMs));
}

export function hasInlineImage(contents: readonly unknown[]): boolean {
	return (
		JSON.stringify(contents).includes('"inlineData"') ||
		JSON.stringify(contents).includes('"inline_data"')
	);
}

type ModelOutcome = "overloaded" | "quota" | "not_found";

export function createGeminiKeyPool(options: GeminiPoolOptions): GeminiApi {
	const keys = [...options.keys];
	if (keys.length === 0) {
		throw new Error("createGeminiKeyPool requires at least one key");
	}
	const fetchImpl = options.fetchImpl ?? fetch;
	const timeoutMs = options.timeoutMs ?? GEMINI_CALL_TIMEOUT_MS;
	const imageTimeoutMs =
		options.imageTimeoutMs ?? Math.max(timeoutMs, GEMINI_IMAGE_CALL_TIMEOUT_MS);
	const totalTimeoutMs = options.totalTimeoutMs ?? GEMINI_TOTAL_TIMEOUT_MS;
	const baseUrl = (options.baseUrl ?? GEMINI_API_BASE_URL).replace(/\/+$/, "");
	const now = options.now ?? (() => Date.now());
	const poolFallbacks = [...(options.fallbackModels ?? [])];

	/** Keys Google rejected for good (401/403, 400 API_KEY_INVALID). */
	const blocked = new Array<boolean>(keys.length).fill(false);
	/** Quota is per project and per model, so cooldowns are per (key, model). */
	const cooldownUntil = new Map<string, number>();
	/** Models left aside for every key (overloaded or unknown) until this time. */
	const modelPausedUntil = new Map<
		string,
		{ until: number; outcome: ModelOutcome }
	>();
	let nextCursor = 0;

	const slot = (idx: number, model: string): string => `${idx}|${model}`;
	const coolingUntil = (idx: number, model: string): number =>
		cooldownUntil.get(slot(idx, model)) ?? 0;

	function statusAt(ts: number): GeminiPoolStatus {
		let available = 0;
		for (let idx = 0; idx < keys.length; idx += 1) {
			if (blocked[idx]) continue;
			const cooling = [...cooldownUntil.entries()].some(
				([name, until]) => name.startsWith(`${idx}|`) && until > ts,
			);
			if (!cooling) available += 1;
		}
		return { configured: keys.length, available };
	}

	function finalError(
		ts: number,
		outcomes: Map<string, ModelOutcome>,
		overloadedKeys: Set<number>,
		quotaSeen: boolean,
		models: readonly string[],
	): GeminiError {
		if (blocked.every(Boolean)) {
			return new GeminiError(
				GeminiErrorCode.KeyRejected,
				`Tất cả ${keys.length} khóa trong GEMINI_API_KEYS đều bị Google từ chối (401/403, hoặc 400 khóa không hợp lệ).`,
				"Kiểm lại các khóa API trong file .env (tạo từ Google AI Studio), sửa rồi khởi động lại host_bridge.",
			);
		}
		const tried = models.filter((model) => outcomes.has(model));
		const allOverloaded =
			tried.length > 0 &&
			tried.every((model) => outcomes.get(model) === "overloaded");
		if (!quotaSeen && (allOverloaded || overloadedKeys.size > 0)) {
			const names =
				tried.length > 1 ? ` (đã thử cả model ${tried.join(", ")})` : "";
			return new GeminiError(
				GeminiErrorCode.Overloaded,
				overloadedKeys.size > 0
					? `Google báo model Gemini đang quá tải (503) trên cả ${overloadedKeys.size} khóa${names}; đây là lỗi phía Google, không phải hết hạn mức của khóa.`
					: `Các model Gemini${names} đang nghỉ vì vừa bị Google báo quá tải (503); lượt này không gửi thêm yêu cầu nào. Đây là lỗi phía Google, không phải hết hạn mức của khóa.`,
				"Không cần thêm khóa. Đợi vài phút rồi gõ /retry; nếu vẫn lặp lại thì đổi model trong settings.gemini_model_text.",
			);
		}
		const pending = [...cooldownUntil.values()].filter(
			(until) => until > ts && Number.isFinite(until),
		);
		const earliest = pending.length > 0 ? Math.min(...pending) : ts;
		const waitMinutes = Math.max(1, Math.ceil((earliest - ts) / 60_000));
		const names =
			models.length > 1 ? ` cho các model ${models.join(", ")}` : "";
		return new GeminiError(
			GeminiErrorCode.KeysExhausted,
			`Tất cả ${keys.length} khóa Gemini trong GEMINI_API_KEYS đều đang tạm nghỉ hạn mức hoặc nghẽn mạng${names} (khóa sớm nhất mở lại sau khoảng ${waitMinutes} phút).`,
			"Thêm khóa từ Google Cloud Project khác vào GEMINI_API_KEYS trong .env (khởi động lại host_bridge) hoặc đợi hết thời gian nghỉ rồi gõ /retry.",
		);
	}

	return {
		status() {
			return statusAt(now());
		},

		async generate(input) {
			const attempts: GeminiAttempt[] = [];
			try {
				const live = options.settings?.();
				const overloadHitsToLeave =
					live?.model_overload_hits ?? MODEL_OVERLOAD_HITS;
				const modelPauseMs = live?.model_pause_ms ?? MODEL_PAUSE_MS;
				const chain =
					input.fallbackModels ??
					(input.purpose ? live?.fallback_models_by_purpose?.[input.purpose] : undefined) ??
					live?.fallback_models ??
					poolFallbacks;
				const models = [...new Set([input.model, ...chain])];
				const payload = JSON.stringify({
					contents: input.contents,
					...(input.generationConfig
						? { generationConfig: input.generationConfig }
						: {}),
				});
				const callTimeoutMs = hasInlineImage(input.contents)
					? (live?.image_call_timeout_ms ?? imageTimeoutMs)
					: (live?.call_timeout_ms ?? timeoutMs);
				const startedAt = now();
				const outcomes = new Map<string, ModelOutcome>();
				const overloadedKeys = new Set<number>();
				let quotaSeen = false;

				for (const [modelIndex, model] of models.entries()) {
					const isLast = modelIndex === models.length - 1;
					const paused = modelPausedUntil.get(model);
					if (paused && paused.until > now() && !isLast) {
						outcomes.set(model, paused.outcome);
						continue;
					}
					const url = `${baseUrl}/${encodeURIComponent(model)}:generateContent`;
					let overloadHits = 0;
					const startCursor = nextCursor;

					for (let offset = 0; offset < keys.length; offset += 1) {
						const idx = (startCursor + offset) % keys.length;
						const ts = now();
						if (ts - startedAt >= totalTimeoutMs) {
							throw new GeminiError(
								GeminiErrorCode.Upstream,
								`Gemini không trả lời trong ${Math.round(totalTimeoutMs / 1000)} giây qua các khóa và model đã thử (${[...outcomes.keys(), model].filter((m, i, all) => all.indexOf(m) === i).join(", ")}).`,
								"Đợi một lúc rồi gõ /retry; nếu lặp lại thì đổi sang model khác trong settings.gemini_model_text / gemini_model_vision.",
							);
						}
						if (blocked[idx] || coolingUntil(idx, model) > ts) {
							continue;
						}
						nextCursor = (idx + 1) % keys.length;
						const key = keys[idx] ?? "";

						let response: Response;
						const triedAt = now();
						const record = (outcome: string) =>
							attempts.push({
								model,
								key_index: idx + 1,
								outcome,
								ms: Math.max(0, now() - triedAt),
							});
						try {
							response = await fetchImpl(url, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									"x-goog-api-key": key,
								},
								body: payload,
								signal: AbortSignal.timeout(
									callTimeoutFor(callTimeoutMs, totalTimeoutMs, ts - startedAt),
								),
							});
						} catch (error) {
							record(
								error instanceof Error && error.name === "TimeoutError"
									? "timeout"
									: "network",
							);
							// No answer in time or network failure: short cooldown for this key on this model; counts towards leaving the model.
							cooldownUntil.set(
								slot(idx, model),
								now() + TRANSIENT_COOLDOWN_MS,
							);
							overloadHits += 1;
							if (overloadHits >= overloadHitsToLeave && !isLast) {
								outcomes.set(model, "overloaded");
								modelPausedUntil.set(model, {
									until: now() + modelPauseMs,
									outcome: "overloaded",
								});
								break;
							}
							continue;
						}

						record(String(response.status));
						if (response.status === HTTP_OK) {
							let parsed: unknown;
							try {
								parsed = await response.json();
							} catch {
								throw new GeminiError(
									GeminiErrorCode.BadResponse,
									"Gemini trả về phản hồi không đọc được JSON.",
									"Chạy lại bằng /retry; nếu lặp lại thì kiểm nhật ký host_bridge.",
								);
							}
							const obj = parsed as {
								candidates?: unknown;
								usageMetadata?: unknown;
								promptFeedback?: unknown;
							} | null;
							const candidates = Array.isArray(obj?.candidates)
								? obj.candidates
								: [];
							const usageMetadata =
								obj?.usageMetadata &&
								typeof obj.usageMetadata === "object" &&
								!Array.isArray(obj.usageMetadata)
									? (obj.usageMetadata as Record<string, unknown>)
									: {};
							modelPausedUntil.delete(model);
							return {
								candidates,
								usageMetadata,
								...(obj?.promptFeedback !== undefined
									? { promptFeedback: obj.promptFeedback }
									: {}),
								key_index: idx + 1,
								model,
								attempts,
								pool: statusAt(now()),
							};
						}

						const rawErrText = scrubSecrets(
							await readErrorText(response),
							keys,
						);

						if (response.status === HTTP_NOT_FOUND) {
							// A wrong model name is the same for every key: never burn the other keys on it.
							if (isLast) {
								throw new GeminiError(
									GeminiErrorCode.ModelNotFound,
									`Không tìm thấy model Gemini "${model}" (404).`,
									"Kiểm settings.gemini_model_text / settings.gemini_model_vision trong bảng settings của n8n rồi chạy lại.",
								);
							}
							outcomes.set(model, "not_found");
							modelPausedUntil.set(model, {
								until: now() + MODEL_NOT_FOUND_PAUSE_MS,
								outcome: "not_found",
							});
							break;
						}
						if (
							response.status === HTTP_BAD_REQUEST &&
							INVALID_KEY_HINT.test(rawErrText)
						) {
							// The key itself is bad: quarantine it for good and let the next key serve this request.
							blocked[idx] = true;
							continue;
						}
						if (response.status === HTTP_BAD_REQUEST) {
							const detail = rawErrText ? `: ${rawErrText.slice(0, 160)}` : ".";
							throw new GeminiError(
								GeminiErrorCode.BadRequest,
								`Gemini từ chối thân yêu cầu (400)${detail}`,
								"Kiểm lại prompt/schema gửi Gemini rồi chạy lại.",
							);
						}
						if (
							response.status === HTTP_UNAUTHORIZED ||
							response.status === HTTP_FORBIDDEN
						) {
							blocked[idx] = true;
							continue;
						}
						if (response.status === HTTP_TOO_MANY_REQUESTS) {
							const parsedDelay = parseRetryDelayMs(rawErrText);
							const dailyQuota = DAILY_QUOTA_HINT.test(rawErrText);
							// A daily quota with a short quoted delay would send the key back into the call within seconds.
							const delayMs =
								dailyQuota &&
								(parsedDelay === undefined ||
									parsedDelay < MIN_DAILY_QUOTA_COOLDOWN_MS)
									? DEFAULT_DAILY_QUOTA_COOLDOWN_MS
									: Math.max(parsedDelay ?? 0, TRANSIENT_COOLDOWN_MS);
							cooldownUntil.set(slot(idx, model), now() + delayMs);
							quotaSeen = true;
							outcomes.set(model, "quota");
							continue;
						}

						// 500 / 502 / 503 / 504 or unexpected upstream code: short cooldown for this key on this model.
						cooldownUntil.set(slot(idx, model), now() + TRANSIENT_COOLDOWN_MS);
						if (response.status === HTTP_SERVICE_UNAVAILABLE) {
							overloadedKeys.add(idx);
							overloadHits += 1;
							if (!outcomes.has(model)) outcomes.set(model, "overloaded");
							if (overloadHits >= overloadHitsToLeave && !isLast) {
								modelPausedUntil.set(model, {
									until: now() + modelPauseMs,
									outcome: "overloaded",
								});
								break;
							}
						}
					}
				}

				throw finalError(now(), outcomes, overloadedKeys, quotaSeen, models);
			} catch (error) {
				if (error instanceof GeminiError) error.attempts = attempts;
				throw error;
			}
		},
	};
}
