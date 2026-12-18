import { describe, expect, it } from "vitest";
import { MAX_SHOT_LINE_CHARS, shotLine } from "../src/flow/agent/prompt.js";
import { anchorShots, WRIST_SENTENCE_MAX_CHARS, PROMPT_EN_MAX_CHARS, promptMaxChars, SCALE_ANCHOR_SENTENCE } from "../src/logic/scale-anchor.js";

describe("scale anchor constants (ANC-4)", () => {
  it("the fixed sentence is one line of plain English with no digit, bracket or @ (Flow's Agent lines forbid them)", () => {
    expect(SCALE_ANCHOR_SENTENCE).not.toMatch(/[\d[\]@\n\r]/);
    expect(SCALE_ANCHOR_SENTENCE.length).toBeGreaterThan(40);
    expect(SCALE_ANCHOR_SENTENCE).toMatch(/last reference photo/);
    expect(SCALE_ANCHOR_SENTENCE).toMatch(/size/);
  });

  it("the sentence asks for a different face, outfit, pose, camera angle and place, not only a ban on copying (H0395, ANC-4)", () => {
    for (const word of ["different", "face", "outfit", "pose", "camera angle", "place"]) {
      expect(SCALE_ANCHOR_SENTENCE).toContain(word);
    }
    expect(SCALE_ANCHOR_SENTENCE.length).toBeLessThanOrEqual(130);
  });

  it("the writer is told less than the hard limit, so a 15 to 30 percent overshoot still passes (H0351, 2026-12-18)", () => {
    const hard = MAX_SHOT_LINE_CHARS - 56 - 1 - WRIST_SENTENCE_MAX_CHARS;
    expect(PROMPT_EN_MAX_CHARS).toBe(450); // raised with the 850 line cap after the 2026-12-18 length trial
    expect(promptMaxChars(false)).toBe(450);
    expect(hard - promptMaxChars(false)).toBeGreaterThanOrEqual(60);
    expect(hard - 1 - SCALE_ANCHOR_SENTENCE.length - promptMaxChars(true)).toBeGreaterThanOrEqual(30);
  });

  it("with an anchor the writer gets at most what is left of the Agent line, and a full-length prompt plus the sentence still fits", () => {
    const room = promptMaxChars(true);
    expect(room).toBeGreaterThan(150);
    expect(room).toBeLessThanOrEqual(PROMPT_EN_MAX_CHARS);
    const worst = shotLine(4, { shotId: "S10", promptText: `${"x".repeat(room)} ${SCALE_ANCHOR_SENTENCE} ${"y".repeat(WRIST_SENTENCE_MAX_CHARS)}` });
    expect(worst.length).toBeLessThanOrEqual(MAX_SHOT_LINE_CHARS);
  });
});

const ANCHOR = "01_analysis/reference/anchor.jpg";
const REFS = ["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.jpg", "01_analysis/reference/ref_3.jpg"];
const PERSON = "Exact same product as the reference images, young slim Khmer woman, fair warm skin, chic outfit, alone holding the bag. Real-life setting, natural uncluttered background.";
const OBJECT = "Exact same product as the reference images, the bag on a clean wooden table. Real-life setting, natural uncluttered background.";
const shot = (shotId: string, promptText: string, referenceImages: string[] = REFS) => ({ shotId, promptText, referenceImages, aspectRatio: "1:1", imagesPerShot: 1 });

describe("anchorShots (ANC-3, ANC-4)", () => {
  it("gives a shot with a person the first two references, the anchor last, and the fixed sentence", () => {
    const result = anchorShots([shot("S2", PERSON)], ANCHOR);
    expect(result).toEqual({
      ok: true,
      shots: [{ ...shot("S2", `${PERSON} ${SCALE_ANCHOR_SENTENCE}`, [REFS[0] as string, REFS[1] as string, ANCHOR]) }],
    });
  });

  it("does not touch a shot without a person", () => {
    expect(anchorShots([shot("S1", OBJECT)], ANCHOR)).toEqual({ ok: true, shots: [shot("S1", OBJECT)] });
  });

  it("recognises a man too, in any case", () => {
    const man = "Exact same product, Young Slim Khmer Man, fair warm skin, smart casual, alone wearing the watch.";
    const result = anchorShots([shot("S3", man)], ANCHOR);
    expect(result).toMatchObject({ ok: true, shots: [{ referenceImages: [REFS[0], REFS[1], ANCHOR] }] });
  });

  it("keeps two references plus the anchor when the SKU has only two references", () => {
    const result = anchorShots([shot("S2", PERSON, [REFS[0] as string, REFS[1] as string])], ANCHOR);
    expect(result).toMatchObject({ ok: true, shots: [{ referenceImages: [REFS[0], REFS[1], ANCHOR] }] });
  });

  it("never sends the same photo twice when the anchor is also a reference", () => {
    const result = anchorShots([shot("S2", PERSON, [REFS[0] as string, ANCHOR, REFS[2] as string])], ANCHOR);
    expect(result).toMatchObject({ ok: true, shots: [{ referenceImages: [REFS[0], REFS[2], ANCHOR] }] });
  });

  it("drops a reference that is the same source photo as the anchor, even under another file name (H0395, ANC-3)", () => {
    const result = anchorShots([shot("S2", PERSON, [REFS[0] as string, REFS[1] as string])], ANCHOR, [REFS[0] as string]);
    expect(result).toMatchObject({ ok: true, shots: [{ referenceImages: [REFS[1], ANCHOR] }] });
  });

  it("takes the next references when the duplicate was among the first two", () => {
    const result = anchorShots([shot("S2", PERSON)], ANCHOR, [REFS[0] as string]);
    expect(result).toMatchObject({ ok: true, shots: [{ referenceImages: [REFS[1], REFS[2], ANCHOR] }] });
  });

  it("leaves a shot without a person alone even when a duplicate is named", () => {
    const result = anchorShots([shot("S1", OBJECT)], ANCHOR, [REFS[0] as string]);
    expect(result).toEqual({ ok: true, shots: [shot("S1", OBJECT)] });
  });

  it("keeps at least one reference besides the anchor when every reference is a duplicate", () => {
    const result = anchorShots([shot("S2", PERSON, [REFS[0] as string])], ANCHOR, [REFS[0] as string]);
    expect(result).toMatchObject({ ok: true, shots: [{ referenceImages: [REFS[0], ANCHOR] }] });
  });

  it("without an anchor every shot is returned unchanged", () => {
    const shots = [shot("S1", OBJECT), shot("S2", PERSON)];
    expect(anchorShots(shots, null)).toEqual({ ok: true, shots });
    expect(anchorShots(shots, "")).toEqual({ ok: true, shots });
  });

  it("refuses, never cuts, a shot whose Agent line would pass the line cap with the sentence", () => {
    const longPerson = `${PERSON} ${"x".repeat(MAX_SHOT_LINE_CHARS)}`;
    const result = anchorShots([shot("S2", longPerson)], ANCHOR);
    expect(result).toMatchObject({ ok: false, error: { code: "ANCHOR_PROMPT_TOO_LONG" } });
    expect((result as { error: { message_vi: string } }).error.message_vi).toMatch(/S2/);
    const fits = `${PERSON}${" x".repeat(Math.floor((promptMaxChars(true) - PERSON.length) / 2))}`;
    expect(anchorShots([shot("S2", fits)], ANCHOR)).toMatchObject({ ok: true });
  });
});
