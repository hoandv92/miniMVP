import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/** Header n8n sends on every request except `GET /health`. */
export const BRIDGE_SECRET_HEADER = "X-Bridge-Secret";
const BRIDGE_SECRET_HEADER_KEY = BRIDGE_SECRET_HEADER.toLowerCase();

const DIGEST_ALGORITHM = "sha256";

export const PUBLIC_ROUTES: ReadonlyArray<{ method: string; path: string }> = [{ method: "GET", path: "/health" }];

function digest(value: string): Buffer {
  return createHash(DIGEST_ALGORITHM).update(value, "utf8").digest();
}

/**
 * Constant-time secret comparison. Both sides are hashed first, so the buffers always have
 * equal length: timingSafeEqual never throws and the provided length does not leak through timing.
 */
export function secretsMatch(provided: string | undefined, expected: string): boolean {
  const providedDigest = digest(provided ?? "");
  const expectedDigest = digest(expected);
  const equal = timingSafeEqual(providedDigest, expectedDigest);
  return equal && provided !== undefined && provided.length > 0;
}

export function isPublicRoute(method: string | undefined, path: string): boolean {
  return PUBLIC_ROUTES.some((route) => route.method === method && route.path === path);
}

/** True when the request carries exactly one X-Bridge-Secret header equal to `secret`. */
export function isAuthorized(req: IncomingMessage, secret: string): boolean {
  const header = req.headers[BRIDGE_SECRET_HEADER_KEY];
  const provided = typeof header === "string" ? header : undefined;
  return secretsMatch(provided, secret);
}
