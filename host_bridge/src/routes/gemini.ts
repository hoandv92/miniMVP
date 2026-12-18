/**
 * gemini/* routes (docs/contracts/host_bridge_api.md, AI-1): multi-key Gemini rotation relay.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import {
	type GeminiApi,
	GeminiError,
	type GeminiPoolStatus,
	summariseAttempts,
} from "../gemini/client.js";
import { MAX_FALLBACK_MODELS, MODEL_NAME_PATTERN, PURPOSE_PATTERN } from "../gemini/settings.js";
import { readJsonObject } from "../http/body.js";
import {
	ApiError,
	ErrorCode,
	geminiUnavailableError,
	HttpStatus,
	sendJson,
} from "../http/errors.js";
import { MAX_SKU_LENGTH } from "../http/schemas.js";

export const ROUTE_GEMINI_GENERATE = "/gemini/generate";
/** Allows up to 9 base64 inline images (e.g. reference photos + 6 generated images in score_images). */
export const MAX_GEMINI_BODY_BYTES = 26_214_400;


const generateBody = z.strictObject({
	sku: z.string().max(MAX_SKU_LENGTH).optional(),
	model: z
		.string()
		.regex(MODEL_NAME_PATTERN, { message: "tên model không hợp lệ" }),
	contents: z.array(z.unknown()).min(1).max(60),
	generationConfig: z.record(z.string(), z.unknown()).optional(),
	/** Models tried after `model` when it is overloaded or out of quota; missing uses the relay default. */
	fallback_models: z
		.array(
			z
				.string()
				.regex(MODEL_NAME_PATTERN, { message: "tên model không hợp lệ" }),
		)
		.max(MAX_FALLBACK_MODELS)
		.optional(),
	/** What the call is for; picks the fallback chain of that purpose in sop/gemini.json (AI-2). */
	purpose: z
		.string()
		.regex(PURPOSE_PATTERN, { message: "purpose không hợp lệ" })
		.optional(),
});

export interface GeminiRouteDeps {
	gemini?: GeminiApi;
}

export interface GeminiRouteContext {
	method: string;
	path: string;
	sku: string | null;
	/** The Gemini model that answered, for the request log. */
	model?: string;
	/** Summary of every Gemini try, for the request log. */
	attempts?: string;
}

export function geminiHealth(deps: GeminiRouteDeps): GeminiPoolStatus {
	return deps.gemini ? deps.gemini.status() : { configured: 0, available: 0 };
}

function bodyShapeError(error: z.ZodError): ApiError {
	const detail = error.issues
		.map((issue) => `${issue.path.join(".") || "thân"}: ${issue.message}`)
		.join("; ");
	return new ApiError(
		HttpStatus.BadRequest,
		ErrorCode.BodyInvalid,
		`Thân yêu cầu Gemini sai dạng (${detail}).`,
		'Gửi {"model", "contents", "generationConfig"?, "sku"?} theo docs/contracts/host_bridge_api.md.',
	);
}

export async function handleGeminiRoute(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: GeminiRouteContext,
	deps: GeminiRouteDeps,
): Promise<boolean> {
	if (ctx.method !== "POST" || ctx.path !== ROUTE_GEMINI_GENERATE) {
		return false;
	}
	if (!deps.gemini) {
		throw geminiUnavailableError();
	}
	const body = generateBody.safeParse(
		await readJsonObject(req, { limitBytes: MAX_GEMINI_BODY_BYTES }),
	);
	if (!body.success) {
		throw bodyShapeError(body.error);
	}
	if (body.data.sku) {
		ctx.sku = body.data.sku;
	}
	const result = await deps.gemini
		.generate({
			model: body.data.model,
			contents: body.data.contents,
			generationConfig: body.data.generationConfig,
			...(body.data.fallback_models
				? { fallbackModels: body.data.fallback_models }
				: {}),
			...(body.data.purpose ? { purpose: body.data.purpose } : {}),
		})
		.catch((error: unknown) => {
			if (error instanceof GeminiError && error.attempts)
				ctx.attempts = summariseAttempts(error.attempts);
			throw error;
		});
	ctx.model = result.model;
	ctx.attempts = summariseAttempts(result.attempts);
	sendJson(res, HttpStatus.Ok, result);
	return true;
}
