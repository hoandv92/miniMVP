/**
 * Agent result → shot mapping (FLW-3 amended 2026-11-19, Flow spec 8.4 step 9 as amended). Pure.
 *
 * Promoted from the Agent trial (scripts/flow-agent-core.ts, 20/20 correct: 10 by tag, 10 by the verbatim scene
 * sentence), with the project's rules:
 * 1. `[SHOT_ID: <id>]` in the image prompt binds the image to that shot only. A second image with the same tag, a tag
 *    of a shot outside the batch, or several different tags in one prompt ⇒ never assigned.
 * 2. Untagged images: containment of the whole scene sentence (score 500), else the share of the scene's words of 4+
 *    letters found as whole words in the image prompt; ≥ 0.35 to count. Best score first, each image and each shot at
 *    most once; ties go to the earlier image, then the earlier shot (deterministic).
 * 3. NO FIFO: an image without prompt, or below the threshold, is never assigned; its shot stays without image (the
 *    collector reports it as `error`), and the image is listed in `unassigned`.
 * Differences from the trial: the bare id (without the `SHOT_ID:` label) no longer counts; words match whole, not as
 * substrings; text is compared after lowercasing and replacing punctuation (JSON quotes, escapes) with spaces.
 */

export const SHOT_ID_SCORE = 1000;
export const CONTAINMENT_SCORE = 500;
/** Spec 8.4 step 9. */
export const SIMILARITY_THRESHOLD = 0.35;
/** Shorter words carry no meaning for similarity (older tool). */
const MIN_TOKEN_LENGTH = 4;

/** `SHOT_ID: <id>`, with or without the square brackets; the id follows prompt.ts SHOT_ID_PATTERN. */
const SHOT_ID_TAG = /SHOT_ID\s*:\s*([A-Za-z][A-Za-z0-9_-]{0,31})/gi;
const NON_WORD = /[^\p{L}\p{N}]+/gu;

export const MappingMethod = { SHOT_ID: "shot_id", SIMILARITY: "similarity" } as const;
export type MappingMethodValue = (typeof MappingMethod)[keyof typeof MappingMethod];

export interface MappingShot {
  shotId: string;
  promptText: string;
}

export interface MappingImage {
  /** Dedupe identity (mediaId); the first image of a key wins. */
  key: string;
  /** The prompt the Agent recorded for the image; null ⇒ never assigned. */
  prompt: string | null;
}

export interface ShotMapping<I extends MappingImage> {
  shotId: string;
  image: I | null;
  method: MappingMethodValue | null;
  /** 1000 by tag, 500 by containment, else the word share; 0 when unmapped. */
  score: number;
}

export interface MappingResult<I extends MappingImage> {
  /** One entry per shot, in input order. */
  shots: ShotMapping<I>[];
  /** Images given to no shot, in input order (extras, unmatched, untagged without prompt). */
  unassigned: I[];
}

/** Every distinct shot id tagged in a prompt, in order of first appearance. */
export function shotIdTagsOf(prompt: string | null): string[] {
  if (typeof prompt !== "string") {
    return [];
  }
  const tags: string[] = [];
  for (const match of prompt.matchAll(SHOT_ID_TAG)) {
    const id = match[1];
    if (id !== undefined && !tags.includes(id)) {
      tags.push(id);
    }
  }
  return tags;
}

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(NON_WORD, " ").trim();
}

function tokensOf(normalized: string): string[] {
  return normalized === "" ? [] : normalized.split(" ");
}

/** Similarity of an image prompt to a scene sentence (see file header, rule 2). */
export function similarityScore(sceneText: string, imagePrompt: string): number {
  const scene = normalize(typeof sceneText === "string" ? sceneText : "");
  const candidate = normalize(typeof imagePrompt === "string" ? imagePrompt : "");
  if (scene === "" || candidate === "") {
    return 0;
  }
  if (` ${candidate} `.includes(` ${scene} `)) {
    return CONTAINMENT_SCORE;
  }
  const wanted = [...new Set(tokensOf(scene).filter((token) => [...token].length >= MIN_TOKEN_LENGTH))];
  if (wanted.length === 0) {
    return 0;
  }
  const present = new Set(tokensOf(candidate));
  return wanted.filter((token) => present.has(token)).length / wanted.length;
}

/** The batch shot a single tag names: exact id first, else a unique case-insensitive match. */
function shotForTag(tag: string, shots: readonly MappingShot[]): number {
  const exact = shots.findIndex((shot) => shot.shotId === tag);
  if (exact !== -1) {
    return exact;
  }
  const loose = shots.flatMap((shot, index) => (shot.shotId.toLowerCase() === tag.toLowerCase() ? [index] : []));
  return loose.length === 1 ? (loose[0] ?? -1) : -1;
}

interface Pair {
  image: number;
  shot: number;
  score: number;
}

/** Maps a batch's images to its shots (file header). Throws RangeError on duplicate shot ids. */
export function mapImagesToShots<I extends MappingImage>(images: readonly I[], shots: readonly MappingShot[]): MappingResult<I> {
  const ids = shots.map((shot) => shot.shotId);
  if (new Set(ids).size !== ids.length) {
    throw new RangeError("duplicate shotId in an Agent batch");
  }
  const unique: I[] = [];
  const keys = new Set<string>();
  for (const image of Array.isArray(images) ? images : []) {
    if (typeof image?.key !== "string" || keys.has(image.key)) continue;
    keys.add(image.key);
    unique.push(image);
  }

  const result: ShotMapping<I>[] = shots.map((shot) => ({ shotId: shot.shotId, image: null, method: null, score: 0 }));
  const used = new Set<number>();
  const untagged: number[] = [];

  // Rule 1: tags, in arrival order.
  unique.forEach((image, index) => {
    const tags = shotIdTagsOf(image.prompt);
    if (tags.length === 0) {
      untagged.push(index);
      return;
    }
    const shot = tags.length === 1 ? shotForTag(tags[0] ?? "", shots) : -1;
    const slot = result[shot];
    if (slot !== undefined && slot.image === null) {
      Object.assign(slot, { image, method: MappingMethod.SHOT_ID, score: SHOT_ID_SCORE });
      used.add(index);
    }
  });

  // Rule 2: best-unique similarity over untagged images and shots still free.
  const pairs: Pair[] = [];
  for (const imageIndex of untagged) {
    const prompt = unique[imageIndex]?.prompt;
    if (typeof prompt !== "string" || prompt.trim() === "") continue;
    shots.forEach((shot, shotIndex) => {
      if (result[shotIndex]?.image !== null) return;
      const score = similarityScore(shot.promptText, prompt);
      if (score >= SIMILARITY_THRESHOLD) pairs.push({ image: imageIndex, shot: shotIndex, score });
    });
  }
  pairs.sort((a, b) => b.score - a.score || a.image - b.image || a.shot - b.shot);
  for (const pair of pairs) {
    const slot = result[pair.shot];
    if (slot === undefined || slot.image !== null || used.has(pair.image)) continue;
    Object.assign(slot, { image: unique[pair.image] ?? null, method: MappingMethod.SIMILARITY, score: pair.score });
    used.add(pair.image);
  }

  return { shots: result, unassigned: unique.filter((_, index) => !used.has(index)) };
}
