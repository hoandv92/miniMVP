/**
 * Scale anchor (spec ANC): a supplier photo of a person using the product is sent to Flow as the LAST reference photo of every
 * shot that shows a person, so the product keeps its real size next to a body. Pure: no browser, no file system.
 */
import { MAX_SHOT_LINE_CHARS } from "../flow/agent/prompt.js";

/** Longest `prompt_en` the script writer may produce when no anchor sentence follows it. */
export const PROMPT_EN_MAX_CHARS = 360;
/** What an Agent shot line adds around the scene text (`N. [SHOT_ID: S10] Shot #N (1x): {"Scene:":"…"}`), with room to spare. */
const AGENT_WRAPPER_ALLOWANCE = 80;
const SENTENCE_GAP = 1;

/**
 * Fixed text the code appends to the `prompt_en` of a shot with a person and an anchor. English, one line, no digit, bracket or @
 * (Flow's Agent lines forbid them). It asks for the SIZE only: the lesson of the H0397 trial is that a model copies the whole
 * composition of a reference photo unless told not to.
 */
export const SCALE_ANCHOR_SENTENCE = "Match the product's size to her body as in the last reference photo; copy only that scale, never her face, clothes, pose or background.";

/** Settings switch `settings.scale_anchor`. */
export const ScaleAnchorMode = { On: "on", Off: "off" } as const;
export type ScaleAnchorModeValue = (typeof ScaleAnchorMode)[keyof typeof ScaleAnchorMode];

/** Characters the script writer may use for `prompt_en`: all 360, or what is left once the anchor sentence is appended. */
export function promptMaxChars(anchorOn: boolean): number {
  return anchorOn ? MAX_SHOT_LINE_CHARS - AGENT_WRAPPER_ALLOWANCE - SENTENCE_GAP - SCALE_ANCHOR_SENTENCE.length : PROMPT_EN_MAX_CHARS;
}
