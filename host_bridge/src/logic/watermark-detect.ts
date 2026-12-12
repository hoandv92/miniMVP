import { type RawImage, removeSparkle } from "./watermark.js";
import { loadSparkleMask, restoreChannel, type SparkleMask, WatermarkKind, type WatermarkKindValue } from "./watermark-mask.js";

/**
 * WMK: what the watermark step did with one image. `unsupported_format` is set by the file layer when the PNG cannot be read;
 * `analyseWatermark` never returns it.
 */
export const WatermarkOutcome = {
  Removed: "removed",
  Clean: "clean",
  Uncertain: "uncertain",
  AiPillDetected: "ai_pill_detected",
  UnsupportedSize: "unsupported_size",
  UnsupportedFormat: "unsupported_format",
} as const;
export type WatermarkOutcomeValue = (typeof WatermarkOutcome)[keyof typeof WatermarkOutcome];

export interface WatermarkAnalysis {
  kind: WatermarkKindValue;
  outcome: WatermarkOutcomeValue;
  /** 0..1: how well the image matches the mark's model (sparkle or pill). `removed` needs `SPARKLE_CONFIDENCE_MIN`. */
  confidence: number;
  /** The image with the sparkle removed; set only when `outcome` is `removed`. */
  cleaned: RawImage | null;
}

// ---------------------------------------------------------------------------------------------------------------------------
// Tunable thresholds. First chosen on synthetic images and on the local Flow images (273 square ones), then checked on Bắp Đại Ca's
// labelled set (WMK-8, 42 images, 2026-12-12) with no clean image `removed`. A bigger labelled set is the way to move them.
// ---------------------------------------------------------------------------------------------------------------------------

/**
 * Minimum sparkle confidence for `removed`. Kept at 0.5 after the WMK-8 measurement of 2026-12-12 (42 labelled images: 0 false removals;
 * with the strength band below, 3 of 27 sparkle images left `uncertain`); see docs/runbook/watermark.md. Lowering it needs a bigger set.
 */
export const SPARKLE_CONFIDENCE_MIN = 0.5;
/**
 * Grey levels. When undoing the sparkle would change no colour value in its patch by this much or more, the mark is invisible
 * and the two hypotheses cannot be told apart. Policy agreed for this hard case: keep the image byte for byte, `clean`.
 * Note (measured 2026-12-12): on flat white the real sparkle still leaves a faint dark outline (up to ~19 levels on its edge
 * pixels), so this rule rarely fires on real images; flat white with a sparkle is normally detected by that outline.
 */
export const VISIBLE_MIN_CHANGE = 3;
/** Checked on the WMK-8 labelled set (2026-12-12; docs/runbook/watermark.md): 0 clean images removed. Fitted sparkle strength (1 = exactly Flow's sparkle, 0 = none) at or below which, measured precisely, the image is clean. */
export const CLEAN_STRENGTH_MAX = 0.35;
/** Checked on the WMK-8 labelled set (2026-12-12; docs/runbook/watermark.md): 0 clean images removed. Distance of the fitted strength from 1 at which the strength score reaches 0. */
export const STRENGTH_TOLERANCE = 0.5;
/** Checked on the WMK-8 labelled set (2026-12-12; docs/runbook/watermark.md): 0 clean images removed. Standard error of the fitted strength at which the precision score reaches 0 (the image cannot tell). */
export const STRENGTH_ERROR_MAX = 0.15;
/** Checked on the WMK-8 labelled set (2026-12-12; docs/runbook/watermark.md): 0 clean images removed. Residual under the sparkle after the model, relative to the background's own residual; fit score 0 at this ratio. */
export const FIT_RATIO_MAX = 3;
/** Checked on the WMK-8 labelled set (2026-12-12; docs/runbook/watermark.md): 0 clean images removed. Pixel-to-pixel roughness over the sparkle after removal, relative to the background's; seam score 0 at this ratio. */
export const SEAM_RATIO_MAX = 2;
/** Checked on the WMK-8 labelled set (2026-12-12; docs/runbook/watermark.md): 0 clean images removed. Grey levels: RMS pixel-to-pixel step of the background around the sparkle above which it is too detailed to remove. */
export const DETAIL_GRADIENT_MAX = 24;

/** Not tuned apart from the pill measurement: 8 of 8 labelled and 22 of 22 local pills found, no false pill (2026-12-12). Minimum pill confidence for `ai_pill_detected`. */
export const AI_PILL_CONFIDENCE_MIN = 0.5;
/** Not tuned apart from the pill measurement: 8 of 8 labelled and 22 of 22 local pills found, no false pill (2026-12-12). A precisely fitted pill strength at or above this, without enough confidence for a detection, is flagged `uncertain`. */
export const AI_PILL_SUSPECT_STRENGTH = 0.35;
/** Not tuned apart from the pill measurement: 8 of 8 labelled and 22 of 22 local pills found, no false pill (2026-12-12). Distance of the fitted pill strength from 1 at which its strength score reaches 0. */
export const AI_PILL_STRENGTH_TOLERANCE = 0.5;
/** Not tuned apart from the pill measurement: 8 of 8 labelled and 22 of 22 local pills found, no false pill (2026-12-12). Standard error of the fitted pill strength at which its precision score reaches 0. */
export const AI_PILL_STRENGTH_ERROR_MAX = 0.15;

// The strength band. Measured 2026-12-12 on 273 real square Flow images: the fitted strength k is bimodal, 34 images at -0.1..0.2
// (no sparkle) and 238 at 0.9..1.2 (sparkle), with only two in between (0.78 on a clean woven background, 0.87 on an upscaled
// source). Textured sparkles score a low combined confidence because fit and seam are penalised, so a strength well inside the
// sparkle cluster, measured precisely, with a fair fit and seam, is accepted without the combined score (docs/runbook/watermark.md).
/** Lowest strength of the band; 0.12 above the highest clean-labelled strength seen in the cluster gap (0.78). */
export const STRONG_STRENGTH_MIN = 0.9;
/** Highest strength of the band; above it the mark is not Flow's own (k = 1.72 on a rescaled source). */
export const STRONG_STRENGTH_MAX = 1.25;
/** Largest standard error of the strength for the band. */
export const STRONG_ERROR_MAX = 0.08;
/** Largest model-fit ratio for the band (measured sparkles: up to 2.1). */
export const STRONG_FIT_MAX = 2.5;
/** Largest seam ratio for the band (measured sparkles: up to 1.5). */
export const STRONG_SEAM_MAX = 1.6;
/**
 * Largest background detail for the band. Only 4 of 273 real images exceed the general limit of 24: three sparkles (H027 26.3 and
 * H0392 25.0, whose forced removal is seamless) and one clean woven image (24.7) that the strength limit already refuses.
 */
export const STRONG_DETAIL_MAX = 30;

/** Sparkle patch pixels whose opacity is below this (measurement noise only) are background samples; the rest is the mark. */
const BACKGROUND_ALPHA_MAX = 0.01;
/** Grey levels: floor for noise levels (8-bit rounding plus the masks' measured accuracy of about 2 levels, WMK-1/WMK-3). */
const NOISE_FLOOR = 2;
/** Fewer background samples than this and the smooth fit is not trusted. */
const BACKGROUND_SAMPLES_MIN = 200;
const COLOUR_CHANNELS = 3;
/** Terms of the quadratic background surface: 1, u, v, u², uv, v². */
const SURFACE_TERMS = 6;
const SINGULAR_PIVOT = 1e-9;
/** Pixel centre offset, and the centre of the normalised patch coordinates. */
const HALF = 0.5;

// ---------------------------------------------------------------------------------------------------------------------------
// The "AI" pill. Measured 2026-12-12 by per-pixel regression on 35 real Flow images that carry it (896x1200, 1024, 1792x2400,
// 2048; D:\camflow\sku, read only): it does not scale with the image and its patch is anchored bottom-right. Opacity 0.505 over
// the whole pill (text included), light 124.8 for the white body (colour about 247) and about 7 for the dark "AI" text.
// ---------------------------------------------------------------------------------------------------------------------------

/** The corner patch holding the pill: its top-left is (width - 118, height - 113). */
export const AI_PILL_PATCH = { width: 118, height: 113 } as const;
/** The pill inside the patch: a capsule (rounded ends of radius height / 2). */
const AI_PILL_SHAPE = { left: 38, top: 46, width: 48, height: 35 } as const;
const AI_PILL_ALPHA = 0.505;
const AI_PILL_BODY_LIGHT = 124.8;
const AI_PILL_TEXT_LIGHT = 7;
/** The "AI" text as measured; row 0 is patch row 55, column 0 is patch column 48. `#` text, `+` anti-aliased edge, `.` body. */
const AI_PILL_GLYPH_ORIGIN = { x: 48, y: 55 } as const;
const AI_PILL_GLYPH = [
  "........+##+........##+.....",
  "........###+........##+.....",
  ".......+####........##+.....",
  ".......#####+.......##+.....",
  "......+##+##+.......##+.....",
  "......+##.+##+......##+.....",
  "......##+.+##+......##+.....",
  ".....+##+..###......##+.....",
  ".....+##...+##+.....##+.....",
  ".....##+...+##+.....##+.....",
  "....+##+++++###.....##+.....",
  "....###########+....##+.....",
  "...+###########+....##+.....",
  "...+##+......+##+...##+.....",
  "...###.......+##+...##+.....",
  "..+##+........###...##+.....",
  "..+##+........+##+..##+.....",
] as const;
const GlyphCell = { Text: "#", Edge: "+" } as const;

/** Role of a patch pixel in a template fit. */
const Role = { Ignore: 0, Background: 1, Model: 2 } as const;

/** A mark's model over a patch: `observed = (1 - alpha) * background + light`, plus which pixels to fit and to sample. */
export interface Template {
  width: number;
  height: number;
  alpha: Float64Array;
  light: Float64Array;
  role: Uint8Array;
}

/** What one template fit measured. */
export interface TemplateEvidence {
  /** Least-squares strength of the mark from pixel-to-pixel steps (1 = exactly the model, 0 = no mark). */
  strength: number;
  /** Standard error of `strength` from the background's own step noise. */
  strengthError: number;
  /** RMS pixel-to-pixel step of the background samples (how detailed the surroundings are), in grey levels. */
  detail: number;
  /** Mean squared residual under the mark after the model, relative to the background's residual (≈1 or less when it fits). */
  fitRatio: number;
  /** RMS step over the mark after removal, relative to the background's (seam check; ≈1 or less when seamless). */
  seamRatio: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** The pill's model over its corner patch (also used by the tests to draw a synthetic pill). */
export function aiPillTemplate(): Template {
  const { width, height } = AI_PILL_PATCH;
  const alpha = new Float64Array(width * height);
  const light = new Float64Array(width * height);
  const role = new Uint8Array(width * height);
  const radius = AI_PILL_SHAPE.height / 2;
  const centreX = AI_PILL_SHAPE.left + AI_PILL_SHAPE.width / 2;
  const centreY = AI_PILL_SHAPE.top + AI_PILL_SHAPE.height / 2;
  const halfSegment = AI_PILL_SHAPE.width / 2 - radius;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      // Signed distance from the pixel centre to the capsule's edge (negative inside); coverage anti-aliases the edge.
      const along = Math.max(0, Math.abs(x + HALF - centreX) - halfSegment);
      const coverage = clamp01(HALF - (Math.hypot(along, y + HALF - centreY) - radius));
      const cell = AI_PILL_GLYPH[y - AI_PILL_GLYPH_ORIGIN.y]?.[x - AI_PILL_GLYPH_ORIGIN.x];
      const cellLight =
        cell === GlyphCell.Text ? AI_PILL_TEXT_LIGHT : cell === GlyphCell.Edge ? (AI_PILL_TEXT_LIGHT + AI_PILL_BODY_LIGHT) / 2 : AI_PILL_BODY_LIGHT;
      alpha[pixel] = AI_PILL_ALPHA * coverage;
      light[pixel] = cellLight * coverage;
      // The text's anti-aliased edge is only approximated, so it takes no part in the fit.
      role[pixel] = coverage === 0 ? Role.Background : cell === GlyphCell.Edge ? Role.Ignore : Role.Model;
    }
  }
  return { width, height, alpha, light, role };
}

function sparkleTemplate(mask: SparkleMask): Template {
  const role = new Uint8Array(mask.patch * mask.patch);
  for (let pixel = 0; pixel < role.length; pixel++) role[pixel] = (mask.alpha[pixel] ?? 0) < BACKGROUND_ALPHA_MAX ? Role.Background : Role.Model;
  return { width: mask.patch, height: mask.patch, alpha: mask.alpha, light: mask.light, role };
}

const PILL_TEMPLATE = aiPillTemplate();
const SPARKLE_TEMPLATES = new Map<number, Template>();

/** The sparkle's model over its patch (cached per size). */
export function sparkleTemplateFor(mask: SparkleMask): Template {
  let template = SPARKLE_TEMPLATES.get(mask.size);
  if (template === undefined) {
    template = sparkleTemplate(mask);
    SPARKLE_TEMPLATES.set(mask.size, template);
  }
  return template;
}

function surfaceTerms(x: number, y: number, width: number, height: number, out: Float64Array): void {
  const u = x / width - HALF;
  const v = y / height - HALF;
  out[0] = 1;
  out[1] = u;
  out[2] = v;
  out[3] = u * u;
  out[4] = u * v;
  out[5] = v * v;
}

/** Solves the square system (Gauss-Jordan with partial pivoting, in place); null when singular. */
function solve(matrix: Float64Array[], rhs: Float64Array): Float64Array | null {
  const size = rhs.length;
  for (let column = 0; column < size; column++) {
    let pivot = column;
    for (let row = column + 1; row < size; row++) {
      if (Math.abs(matrix[row]?.[column] ?? 0) > Math.abs(matrix[pivot]?.[column] ?? 0)) pivot = row;
    }
    const pivotRow = matrix[pivot] as Float64Array;
    if (Math.abs(pivotRow[column] ?? 0) < SINGULAR_PIVOT) return null;
    [matrix[column], matrix[pivot]] = [pivotRow, matrix[column] as Float64Array];
    [rhs[column], rhs[pivot]] = [rhs[pivot] ?? 0, rhs[column] ?? 0];
    const current = matrix[column] as Float64Array;
    for (let row = 0; row < size; row++) {
      const target = matrix[row] as Float64Array;
      const factor = row === column ? 0 : (target[column] ?? 0) / (current[column] ?? 1);
      if (factor === 0) continue;
      for (let k = column; k < size; k++) target[k] = (target[k] ?? 0) - factor * (current[k] ?? 0);
      rhs[row] = (rhs[row] ?? 0) - factor * (rhs[column] ?? 0);
    }
  }
  return rhs.map((value, index) => value / (matrix[index]?.[index] ?? 1));
}

/** Quadratic surface fitted to the background samples of one channel, evaluated over the patch; null when not trustworthy. */
function fitSurface(observed: Float64Array, template: Template): Float64Array | null {
  const { width, height, role } = template;
  const terms = new Float64Array(SURFACE_TERMS);
  const matrix = Array.from({ length: SURFACE_TERMS }, () => new Float64Array(SURFACE_TERMS));
  const rhs = new Float64Array(SURFACE_TERMS);
  let samples = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const pixel = y * width + x;
      if (role[pixel] !== Role.Background) continue;
      surfaceTerms(x, y, width, height, terms);
      const value = observed[pixel] ?? 0;
      for (let i = 0; i < SURFACE_TERMS; i++) {
        const row = matrix[i] as Float64Array;
        const term = terms[i] ?? 0;
        rhs[i] = (rhs[i] ?? 0) + term * value;
        for (let j = 0; j < SURFACE_TERMS; j++) row[j] = (row[j] ?? 0) + term * (terms[j] ?? 0);
      }
      samples++;
    }
  }
  if (samples < BACKGROUND_SAMPLES_MIN) return null;
  const surface = solve(matrix, rhs);
  if (surface === null) return null;
  const estimate = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      surfaceTerms(x, y, width, height, terms);
      let value = 0;
      for (let i = 0; i < SURFACE_TERMS; i++) value += (terms[i] ?? 0) * (surface[i] ?? 0);
      estimate[y * width + x] = value;
    }
  }
  return estimate;
}

/**
 * Fits the mark's template to the image patch at (left, top) and measures how well "mark present" explains it.
 *
 * Why a model match and not edge sharpness: on flat bright backgrounds the sparkle leaves almost no edge (measured 2026-12-11),
 * and removing a sparkle that is not there darkens a clean image. Two hypotheses per pixel: H1 "marked",
 * observed = (1 - alpha) * background + light, and H0 "clean", observed = background; the mark adds d = light - alpha * background.
 *
 * 1. The background under the mark is estimated by a smooth quadratic surface fitted, per channel, to the patch pixels the
 *    mark never touches. It is only used inside d (where its error is multiplied by alpha <= 0.5) and for the fit ratio.
 * 2. The strength k is fitted on pixel-to-pixel steps, not levels: step(observed) = step(background) + k * step(d), least
 *    squares over every neighbour pair touching the mark, weighted per channel by the background's own step noise. Steps
 *    cancel the smooth part of real backgrounds (wood, fabric, gradients), which a surface fit leaves as large correlated
 *    residuals; on the local Flow images this separated clean (k <= 0.23) from marked (k 0.8-1.2) where a level fit could
 *    not. k = 1 marked, k = 0 clean; its standard error comes from the background's step noise.
 * 3. Two checks of H1 itself: the level residual left after subtracting the mark (fit ratio) and the step roughness left over
 *    the mark after removal (seam ratio), both relative to the background's own, so a blob or object that happens to sit
 *    under the mark does not pass for it.
 */
export function measureTemplate(image: RawImage, left: number, top: number, template: Template): TemplateEvidence | null {
  const { width, height, alpha, light, role } = template;
  const observed = new Float64Array(width * height);
  const signal = new Float64Array(width * height);
  let product = 0;
  let signalEnergy = 0;
  let seamEnergy = 0;
  let pairs = 0;
  let fitSum = 0;
  let fitCount = 0;
  let detailSum = 0;

  for (let channel = 0; channel < COLOUR_CHANNELS; channel++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        observed[y * width + x] = image.data[((top + y) * image.width + left + x) * image.channels + channel] ?? 0;
      }
    }
    const estimate = fitSurface(observed, template);
    if (estimate === null) return null;

    // Background noise: level residual around the surface and pixel-to-pixel steps.
    let levelSquares = 0;
    let levelCount = 0;
    let stepSquares = 0;
    let stepCount = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = y * width + x;
        signal[pixel] = (light[pixel] ?? 0) - (alpha[pixel] ?? 0) * (estimate[pixel] ?? 0);
        if (role[pixel] !== Role.Background) continue;
        levelSquares += ((observed[pixel] ?? 0) - (estimate[pixel] ?? 0)) ** 2;
        levelCount++;
        for (const other of [x + 1 < width ? pixel + 1 : -1, y + 1 < height ? pixel + width : -1]) {
          if (other < 0 || role[other] !== Role.Background) continue;
          stepSquares += ((observed[pixel] ?? 0) - (observed[other] ?? 0)) ** 2;
          stepCount++;
        }
      }
    }
    const levelVariance = Math.max(levelSquares / Math.max(levelCount, 1), NOISE_FLOOR ** 2);
    const stepVariance = Math.max(stepSquares / Math.max(stepCount, 1), NOISE_FLOOR ** 2);
    detailSum += stepVariance;

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const pixel = y * width + x;
        if (role[pixel] === Role.Ignore) continue;
        if (role[pixel] === Role.Model) {
          const residual = (observed[pixel] ?? 0) - (estimate[pixel] ?? 0) - (signal[pixel] ?? 0);
          fitSum += (residual * residual) / levelVariance;
          fitCount++;
        }
        for (const other of [x + 1 < width ? pixel + 1 : -1, y + 1 < height ? pixel + width : -1]) {
          if (other < 0 || role[other] === Role.Ignore) continue;
          if (role[pixel] !== Role.Model && role[other] !== Role.Model) continue;
          const step = (observed[pixel] ?? 0) - (observed[other] ?? 0);
          const markStep = (signal[pixel] ?? 0) - (signal[other] ?? 0);
          product += (step * markStep) / stepVariance;
          signalEnergy += (markStep * markStep) / stepVariance;
          seamEnergy += (step - markStep) ** 2 / stepVariance;
          pairs++;
        }
      }
    }
  }
  if (signalEnergy === 0 || pairs === 0 || fitCount === 0) return null;
  return {
    strength: product / signalEnergy,
    // The colour channels share most of a texture, so they count as one measurement, not three.
    strengthError: Math.sqrt(COLOUR_CHANNELS / signalEnergy),
    detail: Math.sqrt(detailSum / COLOUR_CHANNELS),
    fitRatio: fitSum / fitCount,
    seamRatio: Math.sqrt(seamEnergy / pairs),
  };
}

/**
 * True when the strength sits well inside the sparkle cluster, is measured precisely, and the fit, seam and background detail are
 * fair. Accepts textured sparkles that the combined confidence scores low; never a strength in the gap between the two clusters.
 */
export function isStrongSparkle(evidence: TemplateEvidence): boolean {
  return (
    evidence.strength >= STRONG_STRENGTH_MIN &&
    evidence.strength <= STRONG_STRENGTH_MAX &&
    evidence.strengthError <= STRONG_ERROR_MAX &&
    evidence.fitRatio <= STRONG_FIT_MAX &&
    evidence.seamRatio <= STRONG_SEAM_MAX &&
    evidence.detail <= STRONG_DETAIL_MAX
  );
}

/** Confidence 0..1 that the sparkle is there and matches its model: the product of four scores, each 1 when ideal. */
export function sparkleConfidence(evidence: TemplateEvidence): number {
  const strengthScore = clamp01(1 - Math.abs(evidence.strength - 1) / STRENGTH_TOLERANCE);
  const precisionScore = clamp01(1 - evidence.strengthError / STRENGTH_ERROR_MAX);
  const fitScore = clamp01((FIT_RATIO_MAX - evidence.fitRatio) / (FIT_RATIO_MAX - 1));
  const seamScore = clamp01((SEAM_RATIO_MAX - evidence.seamRatio) / (SEAM_RATIO_MAX - 1));
  return strengthScore * precisionScore * fitScore * seamScore;
}

/** Confidence 0..1 that the "AI" pill is there: its strength near 1, measured precisely. */
export function aiPillConfidence(evidence: TemplateEvidence): number {
  const strengthScore = clamp01(1 - Math.abs(evidence.strength - 1) / AI_PILL_STRENGTH_TOLERANCE);
  const precisionScore = clamp01(1 - evidence.strengthError / AI_PILL_STRENGTH_ERROR_MAX);
  return strengthScore * precisionScore;
}

/** Largest change (grey levels) that undoing the sparkle would make to any colour value in its patch. */
function largestRemovalChange(image: RawImage, mask: SparkleMask): number {
  let largest = 0;
  for (let y = 0; y < mask.patch; y++) {
    for (let x = 0; x < mask.patch; x++) {
      const pixel = y * mask.patch + x;
      const alpha = mask.alpha[pixel] ?? 0;
      if (alpha === 0) continue;
      const at = ((mask.y + y) * image.width + (mask.x + x)) * image.channels;
      for (let channel = 0; channel < COLOUR_CHANNELS; channel++) {
        const observed = image.data[at + channel] ?? 0;
        largest = Math.max(largest, Math.abs(restoreChannel(observed, alpha, mask.light[pixel] ?? 0) - observed));
      }
    }
  }
  return largest;
}

function analysis(kind: WatermarkKindValue, outcome: WatermarkOutcomeValue, confidence: number, cleaned: RawImage | null = null): WatermarkAnalysis {
  return { kind, outcome, confidence, cleaned };
}

/**
 * WMK decision rule, pure: finds Flow's mark in the bottom-right corner and decides remove, keep or flag. Only the two corner
 * patches are read. Safety first: when in doubt the image is kept as it is (`cleaned` null) and flagged.
 *
 * 1. Not a square 2048 or 1024 image → `unsupported_size`.
 * 2. The "AI" pill matches its model → `ai_pill_detected` (never removed); a precise but partial pill-like match → `uncertain`.
 *    The pill's geometry was measured on 35 real images; its thresholds are described next to each constant.
 * 3. Undoing the sparkle would change nothing visible (< VISIBLE_MIN_CHANGE) → `clean`, byte for byte.
 * 4. The fitted sparkle strength is ≈ 0 and precise → `clean`.
 * 5. Sparkle confidence ≥ SPARKLE_CONFIDENCE_MIN and the surroundings not too detailed → `removed` (reverse alpha blend).
 * 6. Anything else → `uncertain`.
 * A removed image analysed again is `clean` (WMK-4): its fitted strength is ≈ 0.
 */
export function analyseWatermark(image: RawImage): WatermarkAnalysis {
  if (image.channels < COLOUR_CHANNELS || image.data.length !== image.width * image.height * image.channels) {
    throw new Error(`Pixel data does not match a ${image.width}x${image.height} image with ${image.channels} channels.`);
  }
  const mask = image.width === image.height ? loadSparkleMask(image.width) : null;
  if (mask === null) return analysis(WatermarkKind.None, WatermarkOutcome.UnsupportedSize, 0);

  const pill = measureTemplate(image, image.width - AI_PILL_PATCH.width, image.height - AI_PILL_PATCH.height, PILL_TEMPLATE);
  if (pill !== null) {
    const confidence = aiPillConfidence(pill);
    if (confidence >= AI_PILL_CONFIDENCE_MIN) return analysis(WatermarkKind.AiPill, WatermarkOutcome.AiPillDetected, confidence);
    if (pill.strength >= AI_PILL_SUSPECT_STRENGTH && pill.strengthError <= AI_PILL_STRENGTH_ERROR_MAX) {
      return analysis(WatermarkKind.AiPill, WatermarkOutcome.Uncertain, confidence);
    }
  }

  if (largestRemovalChange(image, mask) < VISIBLE_MIN_CHANGE) return analysis(WatermarkKind.None, WatermarkOutcome.Clean, 0);

  const evidence = measureTemplate(image, mask.x, mask.y, sparkleTemplateFor(mask));
  if (evidence === null) return analysis(WatermarkKind.None, WatermarkOutcome.Uncertain, 0);
  const confidence = sparkleConfidence(evidence);
  if (evidence.strength <= CLEAN_STRENGTH_MAX && evidence.strengthError <= STRENGTH_ERROR_MAX) {
    return analysis(WatermarkKind.None, WatermarkOutcome.Clean, confidence);
  }
  if ((confidence >= SPARKLE_CONFIDENCE_MIN && evidence.detail <= DETAIL_GRADIENT_MAX) || isStrongSparkle(evidence)) {
    return analysis(WatermarkKind.Sparkle, WatermarkOutcome.Removed, confidence, removeSparkle(image, mask));
  }
  return analysis(WatermarkKind.Sparkle, WatermarkOutcome.Uncertain, confidence);
}
