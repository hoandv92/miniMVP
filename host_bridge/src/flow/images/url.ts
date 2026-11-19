/**
 * Pure helpers for Google image URLs (Flow spec 9.1, 9.3).
 * Without the `=s0` suffix Google serves a thumbnail, so every URL is normalized before download.
 */

/** Suffix that asks Google for the original-size image. */
export const FULL_SIZE_SUFFIX = "=s0";

/**
 * Hosts whose URLs take a size suffix. `flow-content.google` is deliberately absent: its URLs come signed from Flow's
 * own frames and are already full size, so rewriting the path breaks the signature (real run: `=s0` gave HTTP 403,
 * the signed URL as delivered gave 200 and the original 768x1376 image).
 */
const IMAGE_HOST_PATTERN = /^https:\/\/(?:[a-z0-9-]+\.)*(?:googleusercontent\.com|ggpht\.com|flow\.google\.com)\//i;

/** Trailing size directive on the path part, e.g. `=w512-h768`, `=s1024-c`, `=s0`. */
const SIZE_SUFFIX_PATTERN = /=[ws]\d+(?:-[a-z0-9]+)*$/i;

const UUID_PATTERN = /\/image\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const ASB_PATTERN = /\/asb\/([A-Za-z0-9_-]+)/;
const ASB_KEY_PREFIX = "asb:";

function splitQuery(url: string): { path: string; query: string } {
  const index = url.indexOf("?");
  return index === -1 ? { path: url, query: "" } : { path: url.slice(0, index), query: url.slice(index) };
}

/** Returns the URL asking for the full-size image; other URLs come back unchanged. Idempotent, never throws. */
export function normalizeImageUrl(url: string): string {
  if (typeof url !== "string" || !IMAGE_HOST_PATTERN.test(url)) {
    return url;
  }
  const { path, query } = splitQuery(url);
  const withoutSize = path.replace(SIZE_SUFFIX_PATTERN, "");
  return `${withoutSize}${FULL_SIZE_SUFFIX}${query}`;
}

/**
 * The asset token of an `/asb/<token>` URL (path part after `/asb/`, up to `=`, `?` or `&`), or `null`.
 * B2: a prompt chip's `img` src (`flow.google.com/asb/<token>=s512-rw`) carries the same token as the uploaded
 * asset's `as29s` record, so it identifies which asset a chip shows.
 */
export function extractAssetToken(url: string | null | undefined): string | null {
  if (typeof url !== "string") {
    return null;
  }
  return ASB_PATTERN.exec(url)?.[1] ?? null;
}

/** Stable identity of an image: the UUID of `/image/<uuid>`, or `asb:<token>`; `null` when neither is present. */
export function extractImageKey(url: string): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const uuid = UUID_PATTERN.exec(url);
  if (uuid?.[1]) {
    return uuid[1].toLowerCase();
  }
  const asb = ASB_PATTERN.exec(url);
  if (asb?.[1]) {
    // The token pattern stops at `=`, `?` and `&`, so size suffixes and queries never reach the key.
    return `${ASB_KEY_PREFIX}${asb[1]}`;
  }
  return null;
}
