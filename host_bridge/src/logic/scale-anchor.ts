/**
 * Scale anchor (spec ANC): a supplier photo of a person using the product is sent to Flow as the LAST reference photo of every
 * shot that shows a person, so the product keeps its real size next to a body. Pure: no browser, no file system.
 */
import { MAX_SHOT_LINE_CHARS, shotLine } from "../flow/agent/prompt.js";

/** Longest `prompt_en` the script writer may produce when no anchor sentence follows it. */
export const PROMPT_EN_MAX_CHARS = 450;
/** What the script writer is told to stay under the real limit by: live runs (H0351, 2026-12-18) show Gemini overshoots a told maximum by 15 to 30 percent, and the validator's limit is hard. */
const PROMPT_TOLD_MARGIN = 30;
/** What an Agent shot line adds around the scene text (`N. [SHOT_ID: S10] Shot #N (1x): {"Scene:":"…"}`), with room to spare. */
const AGENT_WRAPPER_ALLOWANCE = 56;
const SENTENCE_GAP = 1;

/**
 * Fixed text the code appends to the `prompt_en` of a shot with a person and an anchor. English, one line, no digit, bracket or @
 * (Flow's Agent lines forbid them). It asks for the SIZE only: the lesson of the H0397 trial is that a model copies the whole
 * composition of a reference photo unless told not to. A plain "never her clothes, pose or background" was ignored on H0395
 * (2026-12-18: same shirt, trousers and back view as the anchor), so the sentence now asks for what to change.
 */
export const SCALE_ANCHOR_SENTENCE = "Keep the product size on the body as in the last reference photo, but with a different face, outfit, pose, camera angle and place.";

/** Settings switch `settings.scale_anchor`. */
export const ScaleAnchorMode = { On: "on", Off: "off" } as const;
export type ScaleAnchorModeValue = (typeof ScaleAnchorMode)[keyof typeof ScaleAnchorMode];

/**
 * Room kept for the wrists sentence the code appends to every person shot (`outfit.ts`, ANC-12). An upper bound: a test checks
 * every real sentence against it. Lives here so the script validator and `promptMaxChars` need no import of `outfit.ts`.
 */
export const WRIST_SENTENCE_MAX_CHARS = 26;

/** Characters the script writer may use for `prompt_en`: what is left of the Agent line once the wrists sentence (and the anchor sentence, with an anchor) are appended. */
export function promptMaxChars(anchorOn: boolean): number {
  const anchorRoom = anchorOn ? SENTENCE_GAP + SCALE_ANCHOR_SENTENCE.length : 0;
  return Math.min(PROMPT_EN_MAX_CHARS, MAX_SHOT_LINE_CHARS - AGENT_WRAPPER_ALLOWANCE - SENTENCE_GAP - WRIST_SENTENCE_MAX_CHARS - anchorRoom - PROMPT_TOLD_MARGIN);
}

/**
 * A shot shows a person when its prompt carries the model phrase the script prompt makes the writer copy verbatim
 * (`young slim Khmer woman|man, fair warm skin, ...`, sop/prompts/image_script.md rule 5). The scripts hold no other flag for it.
 */
const PERSON_SHOT_PATTERN = /\byoung slim Khmer (?:woman|man)\b/iu;
/** Photos that go with a shot, the anchor included: Flow's Agent attaches at most three per shot in this pipeline. */
const REFERENCES_BEFORE_ANCHOR = 2;
/** Position of a shot in an Agent batch: the largest wraps the longest line, so the check uses it. */
const WIDEST_BATCH_POSITION = 4;

/** True when a shot prompt shows a person (see `PERSON_SHOT_PATTERN`). */
export const isPersonShotPrompt = (promptText: string): boolean => PERSON_SHOT_PATTERN.test(promptText);

export interface AnchorableShot {
  shotId: string;
  promptText: string;
  referenceImages: readonly string[];
}

export type AnchorShotsResult<T extends AnchorableShot> =
  | { ok: true; shots: T[] }
  | { ok: false; error: { code: string; message_vi: string; action_vi: string } };

/**
 * Gives every shot with a person the anchor photo as its LAST reference (replacing the third one) and the fixed sentence at the end
 * of its prompt. Shots without a person, and every shot when there is no anchor, come back unchanged. A line that would pass the
 * Agent limit is refused, never cut (Flow's own rule, `AGENT_SHOT_LINE_TOO_LONG`).
 *
 * `duplicateReferences` are reference files that are the same SOURCE photo as the anchor under another file name (intake copies one
 * source to both `ref_N` and `anchor`, so comparing names never matches; H0395, ANC-3). They are dropped from the person shots,
 * unless that would leave no reference besides the anchor.
 */
export function anchorShots<T extends AnchorableShot>(shots: readonly T[], anchorFile: string | null, duplicateReferences: readonly string[] = []): AnchorShotsResult<T> {
  if (anchorFile === null || anchorFile.trim() === "") {
    return { ok: true, shots: [...shots] };
  }
  const anchor = anchorFile.trim();
  const out: T[] = [];
  for (const shot of shots) {
    if (!isPersonShotPrompt(shot.promptText)) {
      out.push(shot);
      continue;
    }
    const promptText = `${shot.promptText.trimEnd()} ${SCALE_ANCHOR_SENTENCE}`;
    const line = shotLine(WIDEST_BATCH_POSITION, { shotId: shot.shotId, promptText });
    if (line.length > MAX_SHOT_LINE_CHARS) {
      return {
        ok: false,
        error: {
          code: "ANCHOR_PROMPT_TOO_LONG",
          message_vi: `Cảnh ${shot.shotId} có người dài ${line.length} ký tự sau khi thêm câu giữ tỉ lệ, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự của một dòng Agent.`,
          action_vi: "Chạy lại vòng ảnh để AI viết kịch bản ngắn hơn, hoặc đặt settings.scale_anchor thành off. Chưa có gì được gửi sang Flow.",
        },
      };
    }
    const others = shot.referenceImages.filter((file) => file !== anchor);
    const distinct = others.filter((file) => !duplicateReferences.includes(file));
    const referenceImages = [...(distinct.length > 0 ? distinct : others).slice(0, REFERENCES_BEFORE_ANCHOR), anchor];
    out.push({ ...shot, promptText, referenceImages });
  }
  return { ok: true, shots: out };
}
