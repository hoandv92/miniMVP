import { describe, expect, it } from "vitest";
import { type RawImage, removeSparkle } from "../src/logic/watermark.js";
import {
  analyseWatermark,
  isStrongSparkle,
  SPARKLE_CONFIDENCE_MIN,
  VISIBLE_MIN_CHANGE,
  type TemplateEvidence,
  type WatermarkAnalysis,
  WatermarkOutcome,
} from "../src/logic/watermark-detect.js";
import { loadSparkleMask, SPARKLE_SIZES, type SparkleMask, WatermarkKind } from "../src/logic/watermark-mask.js";
import { background, busy, compareImages, flat, gradient, noisy, type Rgb, stamp, stampPill } from "./watermark-images.js";

const MAX_ERROR = 2;
const SLOW_TEST_MS = 120_000;
const TIME_BUDGET_MS = 1000;
const TIMING_RUNS = 3;
const CLEAN_SEEDS = 12;
const LARGE_CLEAN_SEEDS = 3;
const STRONG_NOISE = 80;
const MID_GREY: Rgb = [128, 128, 128];

interface Scene {
  name: string;
  make: (size: number) => RawImage;
}

/** Backgrounds where a stamped sparkle is visible and must be removed. */
const VISIBLE_SCENES: Scene[] = [
  { name: "flat dark", make: (size) => flat(size, size, [25, 28, 32]) },
  { name: "flat mid", make: (size) => flat(size, size, [128, 118, 105]) },
  { name: "gradient", make: (size) => gradient(size, [40, 60, 90], [210, 180, 150]) },
  { name: "noise and gradients", make: (size) => background(size, 3) },
  { name: "noise and gradients, RGBA", make: (size) => background(size, 4) },
];

function maskFor(size: number): SparkleMask {
  const mask = loadSparkleMask(size);
  if (mask === null) throw new Error(`no mask for ${size}`);
  return mask;
}

function box(mask: SparkleMask): { x: number; y: number; width: number; height: number } {
  return { x: mask.x, y: mask.y, width: mask.patch, height: mask.patch };
}

function sameBytes(a: RawImage, b: RawImage): boolean {
  return Buffer.from(a.data).equals(Buffer.from(b.data));
}

function analyseUntouched(image: RawImage): WatermarkAnalysis {
  const before = Uint8Array.from(image.data);
  const result = analyseWatermark(image);
  expect(Buffer.from(image.data).equals(Buffer.from(before))).toBe(true);
  return result;
}

function expectKept(result: WatermarkAnalysis): void {
  expect(result.outcome).not.toBe(WatermarkOutcome.Removed);
  expect(result.cleaned).toBeNull();
}

describe("WatermarkOutcome", () => {
  it("names every outcome, the file layer's unsupported_format included", () => {
    expect(Object.values(WatermarkOutcome).sort()).toEqual(
      ["ai_pill_detected", "clean", "removed", "uncertain", "unsupported_format", "unsupported_size"].sort(),
    );
  });
});

describe("analyseWatermark: sparkle on visible backgrounds (WMK-1, WMK-4)", () => {
  for (const size of SPARKLE_SIZES) {
    for (const scene of VISIBLE_SCENES) {
      it(
        `${size}: ${scene.name} with the sparkle is removed, and a second run finds it clean`,
        () => {
          const mask = maskFor(size);
          const original = scene.make(size);
          const stamped = stamp(original, mask);
          const result = analyseUntouched(stamped);
          expect(result.outcome).toBe(WatermarkOutcome.Removed);
          expect(result.kind).toBe(WatermarkKind.Sparkle);
          expect(result.confidence).toBeGreaterThanOrEqual(SPARKLE_CONFIDENCE_MIN);
          const cleaned = result.cleaned as RawImage;
          expect(cleaned).not.toBeNull();
          const { worstInside, changedOutside } = compareImages(cleaned, original, box(mask));
          expect(worstInside).toBeLessThanOrEqual(MAX_ERROR);
          expect(changedOutside).toBe(0);
          const again = analyseUntouched(cleaned);
          expect(again.outcome).toBe(WatermarkOutcome.Clean);
          expect(again.cleaned).toBeNull();
        },
        SLOW_TEST_MS,
      );

      it(
        `${size}: ${scene.name} without a mark is clean and gets no new image`,
        () => {
          const result = analyseUntouched(scene.make(size));
          expect(result.outcome).toBe(WatermarkOutcome.Clean);
          expect(result.kind).toBe(WatermarkKind.None);
          expect(result.cleaned).toBeNull();
          expect(result.confidence).toBeLessThan(SPARKLE_CONFIDENCE_MIN);
        },
        SLOW_TEST_MS,
      );
    }
  }
});

/** A white image whose sparkle patch already has the sparkle's own colour (light / alpha): laying the mark over it changes nothing. */
function markColouredPatch(size: number): RawImage {
  const mask = maskFor(size);
  const image = flat(size, size, [255, 255, 255]);
  for (let y = 0; y < mask.patch; y++) {
    for (let x = 0; x < mask.patch; x++) {
      const pixel = y * mask.patch + x;
      const alpha = mask.alpha[pixel] ?? 0;
      if (alpha === 0) continue;
      const own = Math.min(255, Math.round((mask.light[pixel] ?? 0) / alpha));
      image.data.fill(own, ((mask.y + y) * size + mask.x + x) * 3, ((mask.y + y) * size + mask.x + x) * 3 + 3);
    }
  }
  return image;
}

describe("analyseWatermark: flat bright white and the invisible-mark policy", () => {
  const whites: Rgb[] = [
    [255, 255, 255],
    [250, 250, 250],
  ];
  for (const size of SPARKLE_SIZES) {
    it(
      `${size}: when removing could change nothing by ${VISIBLE_MIN_CHANGE} levels or more, the image is clean and kept byte for byte`,
      () => {
        const mask = maskFor(size);
        const marked = stamp(markColouredPatch(size), mask);
        // The premise of the policy: on this patch the removal itself changes almost nothing.
        expect(compareImages(removeSparkle(marked, mask), marked, box(mask)).worstInside).toBeLessThan(VISIBLE_MIN_CHANGE);
        const result = analyseUntouched(marked);
        expect(result).toEqual({ kind: WatermarkKind.None, outcome: WatermarkOutcome.Clean, confidence: 0, cleaned: null });
      },
      SLOW_TEST_MS,
    );

    for (const white of whites) {
      // Measured: on flat white the real sparkle is not invisible, it leaves a faint dark outline (up to ~19 levels).
      it(
        `${size}: white ${white[0]} with the sparkle is found by its faint outline and restored exactly`,
        () => {
          const mask = maskFor(size);
          const original = flat(size, size, white);
          const stamped = stamp(original, mask);
          expect(compareImages(removeSparkle(stamped, mask), stamped, box(mask)).worstInside).toBeGreaterThanOrEqual(VISIBLE_MIN_CHANGE);
          const result = analyseUntouched(stamped);
          expect(result.outcome).toBe(WatermarkOutcome.Removed);
          const { worstInside, changedOutside } = compareImages(result.cleaned as RawImage, original, box(mask));
          expect(worstInside).toBeLessThanOrEqual(MAX_ERROR);
          expect(changedOutside).toBe(0);
          expect(analyseUntouched(result.cleaned as RawImage).outcome).toBe(WatermarkOutcome.Clean);
        },
        SLOW_TEST_MS,
      );

      it(
        `${size}: white ${white[0]} without a mark is clean`,
        () => {
          const result = analyseUntouched(flat(size, size, white));
          expect(result.outcome).toBe(WatermarkOutcome.Clean);
          expect(result.cleaned).toBeNull();
        },
        SLOW_TEST_MS,
      );
    }
  }
});

describe("analyseWatermark: never darkens a clean flat dark image", () => {
  const darks: Rgb[] = [
    [0, 0, 0],
    [12, 12, 14],
    [40, 22, 20],
  ];
  for (const size of SPARKLE_SIZES) {
    for (const dark of darks) {
      it(
        `${size}: flat ${dark.join(",")} is clean`,
        () => {
          const result = analyseUntouched(flat(size, size, dark));
          expect(result.outcome).toBe(WatermarkOutcome.Clean);
          expect(result.cleaned).toBeNull();
        },
        SLOW_TEST_MS,
      );
    }
  }
});

describe("analyseWatermark: detailed and noisy backgrounds (WMK-4: no clean image removed)", () => {
  const cases = [
    ...Array.from({ length: CLEAN_SEEDS }, (_, index) => ({ size: 1024, seed: index + 1 })),
    ...Array.from({ length: LARGE_CLEAN_SEEDS }, (_, index) => ({ size: 2048, seed: index + 101 })),
  ];

  it(
    "never removes anything from clean detailed corners, whatever the seed",
    () => {
      const removed: string[] = [];
      for (const { size, seed } of cases) {
        const result = analyseUntouched(busy(size, seed));
        if (result.outcome === WatermarkOutcome.Removed || result.cleaned !== null) removed.push(`${size}/${seed}`);
      }
      expect(removed).toEqual([]);
    },
    SLOW_TEST_MS,
  );

  it(
    "with the sparkle on detailed corners: removes it correctly or flags it, never calls it clean",
    () => {
      for (const { size, seed } of cases) {
        const mask = maskFor(size);
        const original = busy(size, seed);
        const result = analyseUntouched(stamp(original, mask));
        expect([WatermarkOutcome.Removed, WatermarkOutcome.Uncertain]).toContain(result.outcome);
        if (result.outcome === WatermarkOutcome.Removed) {
          const { worstInside, changedOutside } = compareImages(result.cleaned as RawImage, original, box(mask));
          expect(worstInside).toBeLessThanOrEqual(MAX_ERROR);
          expect(changedOutside).toBe(0);
        }
      }
    },
    SLOW_TEST_MS,
  );

  for (const size of SPARKLE_SIZES) {
    it(
      `${size}: strong noise (+-${STRONG_NOISE}) is never removed when clean, removed or flagged when marked`,
      () => {
        const mask = maskFor(size);
        const original = noisy(size, MID_GREY, STRONG_NOISE, size);
        expectKept(analyseUntouched(original));
        const marked = analyseUntouched(stamp(original, mask));
        expect([WatermarkOutcome.Removed, WatermarkOutcome.Uncertain]).toContain(marked.outcome);
      },
      SLOW_TEST_MS,
    );
  }
});

describe("analyseWatermark: marks that only half match the model are flagged, the image kept", () => {
  const partials = [
    { name: "sparkle at half opacity", options: { strength: 0.5 } },
    { name: "sparkle on the left half of the patch only", options: { coverWidth: 0.5 } },
  ];
  for (const size of SPARKLE_SIZES) {
    for (const partial of partials) {
      for (const scene of [VISIBLE_SCENES[1], VISIBLE_SCENES[3]] as Scene[]) {
        it(
          `${size}: ${partial.name} on ${scene.name} is uncertain, or removed only with confidence above the threshold`,
          () => {
            const result = analyseUntouched(stamp(scene.make(size), maskFor(size), partial.options));
            expect([WatermarkOutcome.Uncertain, WatermarkOutcome.Removed]).toContain(result.outcome);
            if (result.outcome === WatermarkOutcome.Uncertain) expect(result.cleaned).toBeNull();
            else expect(result.confidence).toBeGreaterThanOrEqual(SPARKLE_CONFIDENCE_MIN);
          },
          SLOW_TEST_MS,
        );
      }
    }
  }
});

describe("analyseWatermark: the AI pill is recognised and kept (WMK-5)", () => {
  const pillScenes: Scene[] = [
    { name: "flat mid", make: (size) => flat(size, size, [128, 118, 105]) },
    { name: "flat bright white", make: (size) => flat(size, size, [250, 250, 250]) },
    { name: "flat dark", make: (size) => flat(size, size, [25, 28, 32]) },
    { name: "noise and gradients", make: (size) => background(size, 3) },
  ];
  for (const size of SPARKLE_SIZES) {
    for (const scene of pillScenes) {
      it(
        `${size}: pill on ${scene.name} gives ai_pill_detected and no new image`,
        () => {
          const result = analyseUntouched(stampPill(scene.make(size)));
          expect(result.outcome).toBe(WatermarkOutcome.AiPillDetected);
          expect(result.kind).toBe(WatermarkKind.AiPill);
          expect(result.cleaned).toBeNull();
        },
        SLOW_TEST_MS,
      );
    }

    it(
      `${size}: a faint pill-like mark is flagged uncertain, never removed`,
      () => {
        const result = analyseUntouched(stampPill(flat(size, size, [128, 118, 105]), 0.5));
        expect(result.outcome).toBe(WatermarkOutcome.Uncertain);
        expect(result.cleaned).toBeNull();
      },
      SLOW_TEST_MS,
    );
  }
});

describe("analyseWatermark: sizes without a mask", () => {
  const shapes = [
    { width: 1536, height: 1536 },
    { width: 2048, height: 1024 },
    { width: 1024, height: 2048 },
  ];
  for (const { width, height } of shapes) {
    it(`${width}x${height} is unsupported_size and kept`, () => {
      const result = analyseUntouched(flat(width, height, MID_GREY));
      expect(result).toEqual({ kind: WatermarkKind.None, outcome: WatermarkOutcome.UnsupportedSize, confidence: 0, cleaned: null });
    });
  }

  it("refuses pixel data that does not match the stated size", () => {
    const broken: RawImage = { width: 1024, height: 1024, channels: 3, data: new Uint8Array(10) };
    expect(() => analyseWatermark(broken)).toThrow();
  });
});

describe("analyseWatermark: speed", () => {
  it(
    `analyses a 2048 image in under ${TIME_BUDGET_MS} ms`,
    () => {
      const stamped = stamp(background(2048, 3), maskFor(2048));
      const clean = background(2048, 3);
      analyseWatermark(stamped);
      const started = performance.now();
      for (let run = 0; run < TIMING_RUNS; run++) {
        analyseWatermark(stamped);
        analyseWatermark(clean);
      }
      const perImage = (performance.now() - started) / (2 * TIMING_RUNS);
      expect(perImage).toBeLessThan(TIME_BUDGET_MS);
      expect(sameBytes(clean, background(2048, 3))).toBe(true);
    },
    SLOW_TEST_MS,
  );
});

describe("isStrongSparkle: the strength band that keeps textured sparkles (WMK-8, 2026-12-12)", () => {
  /** Evidence of a sparkle on a textured background: right strength, precise, but the model fit and seam are only fair. */
  const textured: TemplateEvidence = { strength: 0.95, strengthError: 0.03, detail: 10, fitRatio: 1.9, seamRatio: 1.5 };

  it("accepts a strength near 1, measured precisely, with a fair fit and seam", () => {
    expect(isStrongSparkle(textured)).toBe(true);
  });

  it("refuses the strength that a woven clean background produced by chance (0.78)", () => {
    expect(isStrongSparkle({ ...textured, strength: 0.78, strengthError: 0.05 })).toBe(false);
  });

  it("refuses a strength far above 1 (a scaled-up copy of the mark, not Flow's own)", () => {
    expect(isStrongSparkle({ ...textured, strength: 1.72 })).toBe(false);
  });

  it("accepts a very detailed background (woven, 26) when the strength is right, as measured on H027 and H0392", () => {
    expect(isStrongSparkle({ ...textured, strength: 1.01, strengthError: 0.06, detail: 26.3, fitRatio: 0.73, seamRatio: 0.86 })).toBe(true);
    expect(isStrongSparkle({ ...textured, strength: 1.19, strengthError: 0.06, detail: 25, fitRatio: 1.47, seamRatio: 0.57 })).toBe(true);
  });

  it("still refuses the woven clean background whose strength came by chance (0.78 at detail 24.7)", () => {
    expect(isStrongSparkle({ strength: 0.78, strengthError: 0.05, detail: 24.7, fitRatio: 0.87, seamRatio: 1 })).toBe(false);
  });

  it("refuses an imprecise measurement, a poor fit, a rough seam and an extremely detailed background", () => {
    expect(isStrongSparkle({ ...textured, strengthError: 0.09 })).toBe(false);
    expect(isStrongSparkle({ ...textured, fitRatio: 3 })).toBe(false);
    expect(isStrongSparkle({ ...textured, seamRatio: 1.9 })).toBe(false);
    expect(isStrongSparkle({ ...textured, detail: 31 })).toBe(false);
  });
});
