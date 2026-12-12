import { describe, expect, it } from "vitest";
import { type RawImage, removeSparkle } from "../src/logic/watermark.js";
import { loadSparkleMask, SPARKLE_SIZES, type SparkleMask } from "../src/logic/watermark-mask.js";
import { background, stamp } from "./watermark-images.js";

const MAX_ERROR = 2;

describe("removeSparkle (WMK-1)", () => {
  for (const size of SPARKLE_SIZES) {
    for (const channels of [3, 4] as const) {
      describe(`${size}x${size} with ${channels} channels`, () => {
        const mask = loadSparkleMask(size) as SparkleMask;
        const original = background(size, channels);
        const stamped = stamp(original, mask);
        const cleaned = removeSparkle(stamped, mask);

        it("restores the background inside the patch within 2 levels", () => {
          let worst = 0;
          for (let y = 0; y < mask.patch; y++) {
            for (let x = 0; x < mask.patch; x++) {
              const at = ((mask.y + y) * size + (mask.x + x)) * channels;
              for (let channel = 0; channel < 3; channel++) {
                worst = Math.max(worst, Math.abs((cleaned.data[at + channel] ?? 0) - (original.data[at + channel] ?? 0)));
              }
            }
          }
          expect(worst).toBeLessThanOrEqual(MAX_ERROR);
        });

        it("changes nothing outside the patch, byte for byte, and never the transparency", () => {
          let changedOutside = 0;
          for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
              const inside = x >= mask.x && x < mask.x + mask.patch && y >= mask.y && y < mask.y + mask.patch;
              const at = (y * size + x) * channels;
              for (let channel = 0; channel < channels; channel++) {
                const isAlphaChannel = channel === 3;
                if ((!inside || isAlphaChannel) && cleaned.data[at + channel] !== stamped.data[at + channel]) changedOutside++;
              }
            }
          }
          expect(changedOutside).toBe(0);
        });

        it("does not touch the image it was given", () => {
          const before = Uint8Array.from(stamped.data);
          removeSparkle(stamped, mask);
          expect(Buffer.from(stamped.data).equals(Buffer.from(before))).toBe(true);
        });
      });
    }
  }

  it("keeps values inside 0..255 when the pixel is darker than the sparkle's own light", () => {
    const mask = loadSparkleMask(1024) as SparkleMask;
    const black: RawImage = { width: 1024, height: 1024, channels: 3, data: new Uint8Array(1024 * 1024 * 3) };
    const cleaned = removeSparkle(black, mask);
    // A Uint8Array wraps round instead of clamping, so a negative result would show up as a bright pixel.
    let brightest = 0;
    for (let y = 0; y < mask.patch; y++) {
      for (let x = 0; x < mask.patch; x++) {
        const at = ((mask.y + y) * 1024 + (mask.x + x)) * 3;
        for (let channel = 0; channel < 3; channel++) brightest = Math.max(brightest, cleaned.data[at + channel] ?? 0);
      }
    }
    expect(brightest).toBe(0);
  });

  it("refuses an image whose size does not match the mask", () => {
    const mask = loadSparkleMask(1024) as SparkleMask;
    const small: RawImage = { width: 512, height: 512, channels: 3, data: new Uint8Array(512 * 512 * 3) };
    expect(() => removeSparkle(small, mask)).toThrow();
  });
});
