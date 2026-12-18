import { describe, expect, it } from "vitest";
import { MAX_SHOT_LINE_CHARS } from "../src/flow/agent/prompt.js";
import { BARE_WRISTS_SENTENCE, clearWrists, isWornProduct, OTHER_JEWELRY_SENTENCE } from "../src/logic/outfit.js";
import { promptMaxChars, WRIST_SENTENCE_MAX_CHARS } from "../src/logic/scale-anchor.js";

const PERSON = "Exact same product, young slim Khmer woman, fair warm skin, chic outfit, alone holding the bag. Real-life setting, natural uncluttered background.";
const OBJECT = "Exact same product, the bag on a clean wooden table.";
const shot = (shotId: string, promptText: string) => ({ shotId, promptText, referenceImages: ["a.jpg"], imagesPerShot: 1 });
const promptsOf = (result: unknown): string[] => (result as { shots: { promptText: string }[] }).shots.map((s) => s.promptText);

describe("wrist sentences (ANC-12)", () => {
  it("are one plain line with no digit, bracket or @, and fit the reserve", () => {
    for (const sentence of [BARE_WRISTS_SENTENCE, OTHER_JEWELRY_SENTENCE]) {
      expect(sentence.length).toBeLessThanOrEqual(WRIST_SENTENCE_MAX_CHARS);
      expect(sentence).not.toMatch(/[\d[\]@\n\r]/);
    }
    expect(BARE_WRISTS_SENTENCE).toMatch(/bare wrists, no jewelry/i);
  });

  it("promptMaxChars leaves room for it even without an anchor", () => {
    expect(promptMaxChars(false)).toBeLessThanOrEqual(MAX_SHOT_LINE_CHARS - 56 - 1 - WRIST_SENTENCE_MAX_CHARS);
    expect(promptMaxChars(true)).toBeLessThanOrEqual(promptMaxChars(false));
  });
});

describe("clearWrists", () => {
  it("adds the sentence at the end of every person shot, after what is already there, and leaves other shots alone", () => {
    const anchored = `${PERSON} Keep her size to the product as in the last reference photo.`;
    const out = promptsOf(clearWrists([shot("S1", OBJECT), shot("S2", anchored), shot("S3", PERSON)]));
    expect(out[0]).toBe(OBJECT);
    expect(out[1]).toBe(`${anchored} ${BARE_WRISTS_SENTENCE}`);
    expect(out[2]).toBe(`${PERSON} ${BARE_WRISTS_SENTENCE}`);
  });

  it("never touches the clothes: no colour or garment is added", () => {
    expect(promptsOf(clearWrists([shot("S2", PERSON)]))[0]).toBe(`${PERSON} ${BARE_WRISTS_SENTENCE}`);
  });

  it("a watch or jewellery keeps its own wrist: only other jewellery is banned", () => {
    const text = promptsOf(clearWrists([shot("S2", PERSON)], "Đồng hồ nữ"))[0] ?? "";
    expect(text.endsWith(OTHER_JEWELRY_SENTENCE)).toBe(true);
    expect(text).not.toMatch(/bare wrists/i);
  });

  it("refuses, never cuts, a line that would pass the Agent limit", () => {
    const result = clearWrists([shot("S2", `${PERSON} ${"x".repeat(MAX_SHOT_LINE_CHARS)}`)]);
    expect(result).toMatchObject({ ok: false, error: { code: "WRISTS_PROMPT_TOO_LONG" } });
  });

  it("returns shots untouched when nobody is in them", () => {
    const shots = [shot("S1", OBJECT)];
    expect(clearWrists(shots)).toEqual({ ok: true, shots });
  });
});

describe("isWornProduct", () => {
  it.each([
    ["Đồng hồ nữ dây da", true],
    ["Vòng tay bạc", true],
    ["Nhẫn đôi", true],
    ["Watch strap", true],
    ["Túi xách đeo chéo", false],
    ["Máy xay sinh tố", false],
    ["", false],
  ])("%s -> %s", (name, worn) => {
    expect(isWornProduct(name)).toBe(worn);
  });
});
