import sparkle1024 from "./watermark-masks/sparkle-1024.json" with { type: "json" };
import sparkle2048 from "./watermark-masks/sparkle-2048.json" with { type: "json" };

/** WMK: the Gemini sparkle Flow stamps at the bottom right, measured per image size from Flow's flat black and white images. */
export const WatermarkKind = { Sparkle: "sparkle", AiPill: "ai_pill", None: "none" } as const;
export type WatermarkKindValue = (typeof WatermarkKind)[keyof typeof WatermarkKind];

/** Image sizes (square) that have a measured mask; Nano Banana 3 gives 2048, Nano Banana 2.1 gives 1024. */
export const SPARKLE_SIZES = [2048, 1024] as const;

const CHANNEL_MAX = 255;
/** Alpha is stored as 16-bit little-endian values. */
const ALPHA_BYTES = 2;

interface RawMask {
  kind: string;
  size: number;
  x: number;
  y: number;
  patch: number;
  alpha_levels: number;
  colour: number[];
  measured_at: string;
  source: string;
  alpha_base64: string;
  light_base64: string;
}

export interface SparkleMask {
  size: number;
  /** Top-left of the patch in the image, in pixels. */
  x: number;
  y: number;
  /** The patch is `patch` x `patch` pixels. */
  patch: number;
  /** Opacity of the sparkle per patch pixel (row by row), 0..1. */
  alpha: Float64Array;
  /** The sparkle's own light per patch pixel (0..255), the `c` of `observed = (1 - a) * background + c`. */
  light: Float64Array;
  /** Typical colour of the sparkle where it is clear (information only, 0..255). */
  colour: readonly [number, number, number];
  measured_at: string;
  source: string;
}

function decode(raw: RawMask): SparkleMask {
  const bytes = Buffer.from(raw.alpha_base64, "base64");
  const alpha = new Float64Array(bytes.length / ALPHA_BYTES);
  for (let index = 0; index < alpha.length; index++) alpha[index] = bytes.readUInt16LE(index * ALPHA_BYTES) / raw.alpha_levels;
  const [red = 0, green = 0, blue = 0] = raw.colour;
  const light = Float64Array.from(Buffer.from(raw.light_base64, "base64"));
  return { size: raw.size, x: raw.x, y: raw.y, patch: raw.patch, alpha, light, colour: [red, green, blue], measured_at: raw.measured_at, source: raw.source };
}

const MASKS = new Map<number, SparkleMask>([sparkle2048, sparkle1024].map((raw) => [raw.size, decode(raw)]));

/** The mask for a square image of this size, or null when the size has none (WMK `unsupported_size`). */
export function loadSparkleMask(size: number): SparkleMask | null {
  return MASKS.get(size) ?? null;
}

/**
 * Undoes the sparkle on one channel: `observed = (1 - a) * background + light`, so
 * `background = (observed - light) / (1 - a)`. Rounded and kept inside 0..255.
 */
export function restoreChannel(observed: number, alpha: number, light: number): number {
  const restored = (observed - light) / (1 - alpha);
  return Math.min(CHANNEL_MAX, Math.max(0, Math.round(restored)));
}
