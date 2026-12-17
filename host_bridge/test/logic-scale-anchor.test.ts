import { describe, expect, it } from "vitest";
import { MAX_SHOT_LINE_CHARS, shotLine } from "../src/flow/agent/prompt.js";
import { PROMPT_EN_MAX_CHARS, promptMaxChars, SCALE_ANCHOR_SENTENCE } from "../src/logic/scale-anchor.js";

describe("scale anchor constants (ANC-4)", () => {
  it("the fixed sentence is one line of plain English with no digit, bracket or @ (Flow's Agent lines forbid them)", () => {
    expect(SCALE_ANCHOR_SENTENCE).not.toMatch(/[\d[\]@\n\r]/);
    expect(SCALE_ANCHOR_SENTENCE.length).toBeGreaterThan(40);
    expect(SCALE_ANCHOR_SENTENCE).toMatch(/last reference photo/);
    expect(SCALE_ANCHOR_SENTENCE).toMatch(/not her face|never her face/i);
  });

  it("without an anchor the writer keeps the old 360 characters", () => {
    expect(PROMPT_EN_MAX_CHARS).toBe(360);
    expect(promptMaxChars(false)).toBe(360);
  });

  it("with an anchor the writer gets what is left of the 480-character Agent line, and a full-length prompt plus the sentence still fits", () => {
    const room = promptMaxChars(true);
    expect(room).toBeGreaterThan(150);
    expect(room).toBeLessThan(PROMPT_EN_MAX_CHARS);
    const worst = shotLine(4, { shotId: "S10", promptText: `${"x".repeat(room)} ${SCALE_ANCHOR_SENTENCE}` });
    expect(worst.length).toBeLessThanOrEqual(MAX_SHOT_LINE_CHARS);
  });
});
