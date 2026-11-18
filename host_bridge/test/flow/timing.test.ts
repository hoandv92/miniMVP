import { describe, expect, it } from "vitest";
import { JITTER_RATIO, MIN_DELAY_MS, jitter } from "../../src/flow/timing.js";

describe("jitter", () => {
  const base = 1000;

  it("stays within [0.75, 1.25] x base for any random draw", () => {
    for (const draw of [0, 0.0001, 0.25, 0.5, 0.75, 0.9999]) {
      const value = jitter(base, () => draw);
      expect(value).toBeGreaterThanOrEqual(base * (1 - JITTER_RATIO));
      expect(value).toBeLessThanOrEqual(base * (1 + JITTER_RATIO));
    }
  });

  it("hits the bounds at the extreme draws", () => {
    expect(jitter(base, () => 0)).toBe(750);
    expect(jitter(base, () => 0.5)).toBe(1000);
  });

  it("never goes below the floor", () => {
    expect(jitter(10, () => 0)).toBe(MIN_DELAY_MS);
    expect(jitter(0, () => 0.5)).toBe(MIN_DELAY_MS);
  });

  it("rejects a negative or non-finite base", () => {
    expect(() => jitter(-1)).toThrow();
    expect(() => jitter(Number.NaN)).toThrow();
  });

  it("uses Math.random by default and still respects the bounds", () => {
    for (let i = 0; i < 200; i += 1) {
      const value = jitter(base);
      expect(value).toBeGreaterThanOrEqual(750);
      expect(value).toBeLessThanOrEqual(1250);
    }
  });
});
