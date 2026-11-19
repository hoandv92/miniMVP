import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CONTAINMENT_SCORE,
  MappingMethod,
  mapImagesToShots,
  SHOT_ID_SCORE,
  SIMILARITY_THRESHOLD,
  shotIdTagsOf,
  similarityScore,
} from "../../src/flow/agent/mapping.js";
import { parseEnvelope } from "../../src/flow/network/envelope.js";
import { extractAgentImageRecords } from "../../src/flow/network/records.js";

/*
 * FLW-3 (amended 2026-11-19): images of one Agent batch go back to their shot by `[SHOT_ID]`, then by prompt
 * similarity ≥ 0.35. NEVER by arrival order (no FIFO): a shot nobody can be matched to stays without image.
 */

interface Img {
  key: string;
  prompt: string | null;
}

const SCENES = {
  AG01: "white ceramic mug on a wooden table near a bright window",
  AG02: "folded linen shirt on a marble shelf with soft morning light",
  AG03: "leather backpack hanging on a brass hook against a green wall",
};

const shots = (Object.entries(SCENES) as [string, string][]).map(([shotId, promptText]) => ({ shotId, promptText }));
const FIRST = { shotId: "AG01", promptText: SCENES.AG01 };

/** The prompt the Agent records when it keeps the tag (Project H0358 in the trial). */
const tagged = (id: string, scene: string) => `STRICT CLONE of ref product, VERBATIM JSON [SHOT_ID: ${id}]: {"Scene:":"${scene}"}`;
/** The prompt the Agent records when it drops the tag (Project H0359 in the trial). */
const untagged = (scene: string) => `{"Scene:":"${scene}"}`;

function byShot(result: ReturnType<typeof mapImagesToShots<Img>>): Record<string, string | null> {
  return Object.fromEntries(result.shots.map((shot) => [shot.shotId, shot.image?.key ?? null]));
}

describe("shotIdTagsOf", () => {
  it("reads [SHOT_ID: id] and the bare SHOT_ID: id form, case-insensitive on the label", () => {
    expect(shotIdTagsOf("1. [SHOT_ID: AG01] Shot #1")).toEqual(["AG01"]);
    expect(shotIdTagsOf("shot_id:AG02 something")).toEqual(["AG02"]);
    expect(shotIdTagsOf("[ SHOT_ID : AG03 ]")).toEqual(["AG03"]);
  });

  it("returns every distinct tag once, in order, and nothing for null or untagged text", () => {
    expect(shotIdTagsOf("[SHOT_ID: A] x [SHOT_ID: B] y [SHOT_ID: A]")).toEqual(["A", "B"]);
    expect(shotIdTagsOf(null)).toEqual([]);
    expect(shotIdTagsOf("AG01 mentioned without the label")).toEqual([]);
  });
});

describe("similarityScore", () => {
  it("gives the containment score when the image prompt holds the whole scene sentence", () => {
    expect(similarityScore(SCENES.AG01, untagged(SCENES.AG01))).toBe(CONTAINMENT_SCORE);
  });

  it("ignores case, punctuation and JSON escaping for containment", () => {
    const scene = 'mug with a "hand painted" glaze';
    expect(similarityScore(scene, JSON.stringify({ "Scene:": scene.toUpperCase() }))).toBe(CONTAINMENT_SCORE);
  });

  it("otherwise returns the share of the scene's words (4+ letters) found as whole words", () => {
    // scene words ≥ 4 letters: white ceramic wooden table near bright window (7); found: white ceramic table (3)
    expect(similarityScore(SCENES.AG01, "a white ceramic cup on a table")).toBeCloseTo(3 / 7, 5);
  });

  it("does not count a word that only appears inside a longer word", () => {
    expect(similarityScore("near window", "nearby windows")).toBe(0);
  });

  it("is 0 for an empty scene or an empty image prompt", () => {
    expect(similarityScore("", "anything")).toBe(0);
    expect(similarityScore(SCENES.AG01, "   ")).toBe(0);
  });
});

describe("mapImagesToShots: [SHOT_ID] first", () => {
  it("maps tagged images to their shot whatever the arrival order", () => {
    const images: Img[] = [
      { key: "m3", prompt: tagged("AG03", SCENES.AG03) },
      { key: "m1", prompt: tagged("AG01", SCENES.AG01) },
      { key: "m2", prompt: tagged("AG02", SCENES.AG02) },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: "m1", AG02: "m2", AG03: "m3" });
    expect(result.shots.map((shot) => shot.method)).toEqual([MappingMethod.SHOT_ID, MappingMethod.SHOT_ID, MappingMethod.SHOT_ID]);
    expect(result.shots.every((shot) => shot.score === SHOT_ID_SCORE)).toBe(true);
    expect(result.unassigned).toEqual([]);
  });

  it("trusts the tag over the text: a tag wins even when the scene text names another shot", () => {
    const images: Img[] = [{ key: "m1", prompt: tagged("AG02", SCENES.AG01) }];
    expect(byShot(mapImagesToShots(images, shots))).toEqual({ AG01: null, AG02: "m1", AG03: null });
  });

  it("a second image with the same tag is extra, never moved to another shot", () => {
    const images: Img[] = [
      { key: "first", prompt: tagged("AG01", SCENES.AG01) },
      { key: "second", prompt: tagged("AG01", SCENES.AG02) },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: "first", AG02: null, AG03: null });
    expect(result.unassigned.map((image) => image.key)).toEqual(["second"]);
  });

  it("an image tagged with a shot outside this batch, or with several shots, is never assigned", () => {
    const images: Img[] = [
      { key: "foreign", prompt: tagged("ZZ99", SCENES.AG01) },
      { key: "whole-batch", prompt: `${tagged("AG02", SCENES.AG02)} ${tagged("AG03", SCENES.AG03)}` },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: null, AG02: null, AG03: null });
    expect(result.unassigned.map((image) => image.key)).toEqual(["foreign", "whole-batch"]);
  });
});

describe("mapImagesToShots: similarity when the Agent drops the tag", () => {
  it("maps by the verbatim scene sentence (trial H0359: 10/10)", () => {
    const images: Img[] = [
      { key: "b", prompt: untagged(SCENES.AG02) },
      { key: "c", prompt: untagged(SCENES.AG03) },
      { key: "a", prompt: untagged(SCENES.AG01) },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: "a", AG02: "b", AG03: "c" });
    expect(result.shots.every((shot) => shot.method === MappingMethod.SIMILARITY && shot.score === CONTAINMENT_SCORE)).toBe(true);
  });

  it("maps a rewritten prompt whose word share reaches the threshold", () => {
    const images: Img[] = [{ key: "r", prompt: "a mug, white and ceramic, standing on the table" }];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: "r", AG02: null, AG03: null });
    expect(result.shots[0]?.score).toBeGreaterThanOrEqual(SIMILARITY_THRESHOLD);
  });

  it("does not map below the threshold and keeps the image as extra (no FIFO)", () => {
    const images: Img[] = [{ key: "weak", prompt: "a white object" }];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: null, AG02: null, AG03: null });
    expect(result.shots.every((shot) => shot.method === null && shot.score === 0)).toBe(true);
    expect(result.unassigned.map((image) => image.key)).toEqual(["weak"]);
  });

  it("never assigns an image without a prompt, even when exactly one shot is still free (no FIFO)", () => {
    const images: Img[] = [
      { key: "a", prompt: untagged(SCENES.AG01) },
      { key: "b", prompt: untagged(SCENES.AG02) },
      { key: "blind", prompt: null },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: "a", AG02: "b", AG03: null });
    expect(result.unassigned.map((image) => image.key)).toEqual(["blind"]);
  });

  it("assigns best scores first, each image and each shot at most once", () => {
    // "partial" arrives first and reaches the threshold for AG02 only (4/9 words); "verbatim" holds the AG02
    // sentence. Taking images in arrival order would give AG02 the weaker match.
    const images: Img[] = [
      { key: "partial", prompt: "folded linen shirt on marble" },
      { key: "verbatim", prompt: untagged(SCENES.AG02) },
    ];
    expect(similarityScore(SCENES.AG02, "folded linen shirt on marble")).toBeGreaterThanOrEqual(SIMILARITY_THRESHOLD);
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: null, AG02: "verbatim", AG03: null });
    expect(result.unassigned.map((image) => image.key)).toEqual(["partial"]);
  });

  it("breaks score ties deterministically: earlier image, then earlier shot", () => {
    const twin = [
      { shotId: "T1", promptText: "same scene words here" },
      { shotId: "T2", promptText: "same scene words here" },
    ];
    const images: Img[] = [
      { key: "i1", prompt: untagged("same scene words here") },
      { key: "i2", prompt: untagged("same scene words here") },
    ];
    expect(byShot(mapImagesToShots(images, twin))).toEqual({ T1: "i1", T2: "i2" });
    expect(byShot(mapImagesToShots([...images].reverse(), twin))).toEqual({ T1: "i2", T2: "i1" });
  });

  it("a tagged shot is not offered again to untagged images", () => {
    const images: Img[] = [
      { key: "untagged-a", prompt: untagged(SCENES.AG01) },
      { key: "tagged-a", prompt: tagged("AG01", SCENES.AG01) },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result)).toEqual({ AG01: "tagged-a", AG02: null, AG03: null });
    expect(result.unassigned.map((image) => image.key)).toEqual(["untagged-a"]);
  });
});

describe("mapImagesToShots: input hygiene", () => {
  it("keeps the first image of a repeated key (as29s and bOKtO deliver the same image)", () => {
    const images: Img[] = [
      { key: "m1", prompt: tagged("AG01", SCENES.AG01) },
      { key: "m1", prompt: tagged("AG01", SCENES.AG01) },
    ];
    const result = mapImagesToShots(images, shots);
    expect(byShot(result).AG01).toBe("m1");
    expect(result.unassigned).toEqual([]);
  });

  it("returns every shot in input order with null image when nothing came", () => {
    const result = mapImagesToShots([], shots);
    expect(result.shots).toEqual([
      { shotId: "AG01", image: null, method: null, score: 0 },
      { shotId: "AG02", image: null, method: null, score: 0 },
      { shotId: "AG03", image: null, method: null, score: 0 },
    ]);
  });

  it("refuses duplicate shot ids (the batch prompt builder never sends them)", () => {
    expect(() => mapImagesToShots([], [FIRST, FIRST])).toThrow(RangeError);
  });
});

describe("mapImagesToShots on real masked Agent records", () => {
  it("maps the tagged record by [SHOT_ID] and the untagged one by its scene sentence", () => {
    const read = (name: string) =>
      readFileSync(fileURLToPath(new URL(`../fixtures/batchexecute/${name}`, import.meta.url)), "utf8");
    const records = extractAgentImageRecords([
      ...parseEnvelope(read("real-agent-bokto-no-shot-id.txt")),
      ...parseEnvelope(read("real-agent-as29s-shot-id.txt")),
      ...parseEnvelope(read("real-agent-bokto-shot-id.txt")),
    ]);
    const images = records.map((record) => ({ key: record.mediaId, prompt: record.prompt }));
    const result = mapImagesToShots(images, [
      { shotId: "AG01", promptText: "MASKED_TEXT_2" },
      { shotId: "AG02", promptText: "MASKED_TEXT_3" },
    ]);
    expect(result.shots.map((shot) => [shot.shotId, shot.image?.key, shot.method])).toEqual([
      ["AG01", "00000000-0000-4000-8000-000000000001", MappingMethod.SHOT_ID],
      ["AG02", "00000000-0000-4000-8000-000000000007", MappingMethod.SIMILARITY],
    ]);
    expect(result.unassigned).toEqual([]);
  });
});
