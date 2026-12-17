import { describe, expect, it } from "vitest";
import { MAX_SHOT_LINE_CHARS } from "../src/flow/agent/prompt.js";
import { classifyProductTone, dressShots, OUTFIT_SENTENCES, ProductTone } from "../src/logic/outfit.js";
import { OUTFIT_SENTENCE_MAX_CHARS, promptMaxChars } from "../src/logic/scale-anchor.js";

const PERSON = "Exact same product, young slim Khmer woman, fair warm skin, chic outfit, alone holding the bag. Real-life setting, natural uncluttered background.";
const OBJECT = "Exact same product, the bag on a clean wooden table.";
const shot = (shotId: string, promptText: string) => ({ shotId, promptText, referenceImages: ["a.jpg"], imagesPerShot: 1 });
const topOf = (promptText: string): string => /Plain (.+?) top,/.exec(promptText)?.[1] ?? "";

describe("classifyProductTone (ANC-11)", () => {
  it.each([
    [["trắng"], ProductTone.Light],
    [["Kem", "hồng"], ProductTone.Light],
    [["đen"], ProductTone.Dark],
    [["nâu"], ProductTone.Dark],
    [["Black"], ProductTone.Dark],
    [["xanh navy"], ProductTone.Dark],
    [["trắng", "đen"], ProductTone.Unknown],
    [["đỏ"], ProductTone.Unknown],
    [[], ProductTone.Unknown],
  ])("%j is %s", (colors, tone) => {
    expect(classifyProductTone(colors)).toBe(tone);
  });
});

describe("outfit sentences", () => {
  it("are plain English, short enough for the reserve, with bare wrists and no warm neutral colours or digits", () => {
    expect(OUTFIT_SENTENCES.length).toBeGreaterThanOrEqual(6);
    for (const sentence of OUTFIT_SENTENCES) {
      expect(sentence.length).toBeLessThanOrEqual(OUTFIT_SENTENCE_MAX_CHARS);
      expect(sentence).toMatch(/bare wrists, no jewelry/);
      expect(sentence).not.toMatch(/[\d[\]@\n\r]/);
      expect(sentence).not.toMatch(/beige|cream|ivory|sand|khaki|linen/i);
    }
  });

  it("promptMaxChars leaves room for the outfit sentence even without an anchor", () => {
    expect(promptMaxChars(false)).toBeLessThanOrEqual(MAX_SHOT_LINE_CHARS - 56 - 1 - OUTFIT_SENTENCE_MAX_CHARS);
    expect(promptMaxChars(true)).toBeLessThan(promptMaxChars(false));
  });
});

describe("dressShots (ANC-11, ANC-12)", () => {
  it("a light product gets dark tops, each colour once, then the cycle restarts", () => {
    const shots = ["S1", "S2", "S3", "S4"].map((id) => shot(id, PERSON));
    const result = dressShots(shots, ["trắng"]);
    expect(result.ok).toBe(true);
    const tops = (result as { shots: { promptText: string }[] }).shots.map((s) => topOf(s.promptText));
    expect(tops.slice(0, 3).sort()).toEqual(["black", "charcoal grey", "navy"]);
    expect(tops[3]).toBe(tops[0]);
  });

  it("a dark product gets light tops", () => {
    const result = dressShots([shot("S1", PERSON), shot("S2", PERSON)], ["đen"]);
    const tops = (result as { shots: { promptText: string }[] }).shots.map((s) => topOf(s.promptText));
    expect(tops.every((top) => ["white", "light grey", "light denim blue"].includes(top))).toBe(true);
    expect(new Set(tops).size).toBe(2);
  });

  it("an unknown product colour alternates light and dark", () => {
    const result = dressShots([shot("S1", PERSON), shot("S2", PERSON), shot("S3", PERSON)], ["đỏ"]);
    const tops = (result as { shots: { promptText: string }[] }).shots.map((s) => topOf(s.promptText));
    expect(tops).toEqual(["white", "charcoal grey", "light grey"]);
  });

  it("adds bare wrists to every person shot, after what is already there, and leaves other shots alone", () => {
    const anchored = `${PERSON} Keep her size to the product as in the last reference photo.`;
    const result = dressShots([shot("S1", OBJECT), shot("S2", anchored)], ["trắng"]);
    const out = (result as { shots: { promptText: string }[] }).shots;
    expect(out[0]?.promptText).toBe(OBJECT);
    expect(out[1]?.promptText.startsWith(anchored)).toBe(true);
    expect(out[1]?.promptText).toMatch(/bare wrists, no jewelry\.$/);
  });

  it("refuses, never cuts, a line that would pass the Agent limit", () => {
    const long = `${PERSON} ${"x".repeat(MAX_SHOT_LINE_CHARS)}`;
    const result = dressShots([shot("S2", long)], ["trắng"]);
    expect(result).toMatchObject({ ok: false, error: { code: "OUTFIT_PROMPT_TOO_LONG" } });
  });

  it("returns shots untouched when nobody is in them", () => {
    const shots = [shot("S1", OBJECT)];
    expect(dressShots(shots, ["trắng"])).toEqual({ ok: true, shots });
  });
});
