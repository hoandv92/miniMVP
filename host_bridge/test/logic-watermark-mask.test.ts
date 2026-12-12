import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodePng } from "../src/files/png.js";
import { loadSparkleMask, restoreChannel, SPARKLE_SIZES } from "../src/logic/watermark-mask.js";

const MAX_ERROR = 2;
/**
 * The flat white image Flow made has a few stray pixels outside the sparkle (alpha about 0.005) that are 3-4 levels below 255 in one
 * channel (measured 2026-12-12: 4 of 88,752 samples at 2048, 9 of 28,227 at 1024). That is noise in the reference, not a mask error,
 * so a tiny share of samples may go over MAX_ERROR, and none may go over HARD_ERROR.
 */
const MAX_SHARE_OVER = 0.0005;
const HARD_ERROR = 4;
const BLACK = 0;
const WHITE = 255;

function fixture(name: string) {
  return decodePng(readFileSync(new URL(`./fixtures/watermark/${name}.png`, import.meta.url)));
}

describe("sparkle masks (WMK-3)", () => {
  for (const size of SPARKLE_SIZES) {
    describe(`${size}x${size}`, () => {
      const mask = loadSparkleMask(size);

      it("describes the patch measured from Flow's flat images", () => {
        expect(mask).not.toBeNull();
        if (mask === null) return;
        expect(mask.size).toBe(size);
        expect(mask.alpha).toHaveLength(mask.patch * mask.patch);
        expect(mask.light).toHaveLength(mask.patch * mask.patch);
        expect(Math.max(...mask.alpha)).toBeGreaterThan(0.29);
        expect(Math.max(...mask.alpha)).toBeLessThan(0.33);
        expect(mask.x + mask.patch).toBeLessThanOrEqual(size);
        expect(mask.y + mask.patch).toBeLessThanOrEqual(size);
      });

      for (const [name, expected] of [["black", BLACK], ["white", WHITE]] as const) {
        it(`restores the flat ${name} background within ${MAX_ERROR} levels`, () => {
          const image = fixture(`${name}-${size}`);
          expect(mask).not.toBeNull();
          if (mask === null) return;
          let worst = 0;
          let over = 0;
          for (let pixel = 0; pixel < mask.patch * mask.patch; pixel++) {
            for (let channel = 0; channel < 3; channel++) {
              const restored = restoreChannel(image.data[pixel * image.channels + channel] ?? 0, mask.alpha[pixel] ?? 0, mask.light[pixel] ?? 0);
              const error = Math.abs(restored - expected);
              worst = Math.max(worst, error);
              if (error > MAX_ERROR) over++;
            }
          }
          expect(worst).toBeLessThanOrEqual(HARD_ERROR);
          expect(over / (mask.patch * mask.patch * 3)).toBeLessThanOrEqual(MAX_SHARE_OVER);
        });
      }
    });
  }

  it("has no mask for a size Flow does not produce", () => {
    expect(loadSparkleMask(1536)).toBeNull();
  });
});
