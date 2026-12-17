/**
 * Wrists (spec ANC-12): bộ ảnh vòng 3 của H0398 có trang sức lạ ở cổ tay trên 3 ảnh dù SOP đã cấm, so the code, not the AI, appends one
 * fixed sentence to every shot with a person. Clothes stay the script writer's free choice under the style guidance in the SOP
 * (Bắp Đại Ca 2026-12-18: casual, neutral, soft, few patterns, no colour table that would make every set look alike).
 * Pure: no browser, no file system.
 */
import { MAX_SHOT_LINE_CHARS, shotLine } from "../flow/agent/prompt.js";
import { type AnchorableShot, isPersonShotPrompt } from "./scale-anchor.js";

export const BARE_WRISTS_SENTENCE = "Bare wrists, no jewelry.";
/** For a product that is itself worn on the wrist, finger or neck: the wrists cannot be bare, so only OTHER jewellery is banned. */
export const OTHER_JEWELRY_SENTENCE = "No other jewelry.";

/** Product names (Vietnamese or English, compared without accents) of things worn like jewellery or a watch. */
const WORN_WORDS = ["dong ho", "vong", "lac", "nhan", "day chuyen", "trang suc", "khuyen tai", "bong tai", "watch", "bracelet", "ring", "necklace", "earring", "earrings", "jewelry", "jewellery"];

const plain = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/giu, "d")
    .toLowerCase();

const hasWord = (text: string, words: readonly string[]): boolean => words.some((word) => new RegExp(`(?:^|[^a-z])${word}(?:$|[^a-z])`, "u").test(text));

/** True when the product name says it is a watch or jewellery, so a person shot must keep the wrists free for it. */
export const isWornProduct = (productName: string): boolean => hasWord(plain(productName), WORN_WORDS);

const WIDEST_BATCH_POSITION = 4;

export type WristShotsResult<T extends AnchorableShot> =
  | { ok: true; shots: T[] }
  | { ok: false; error: { code: string; message_vi: string; action_vi: string } };

/**
 * Appends the wrists sentence to every shot with a person. A line that would pass the Agent limit is refused, never cut.
 * Call after `anchorShots`, so the anchor sentence stays first.
 */
export function clearWrists<T extends AnchorableShot>(shots: readonly T[], productName = ""): WristShotsResult<T> {
  const sentence = isWornProduct(productName) ? OTHER_JEWELRY_SENTENCE : BARE_WRISTS_SENTENCE;
  const out: T[] = [];
  for (const shot of shots) {
    if (!isPersonShotPrompt(shot.promptText)) {
      out.push(shot);
      continue;
    }
    const promptText = `${shot.promptText.trimEnd()} ${sentence}`;
    const line = shotLine(WIDEST_BATCH_POSITION, { shotId: shot.shotId, promptText });
    if (line.length > MAX_SHOT_LINE_CHARS) {
      return {
        ok: false,
        error: {
          code: "WRISTS_PROMPT_TOO_LONG",
          message_vi: `Cảnh ${shot.shotId} có người dài ${line.length} ký tự sau khi thêm câu cổ tay, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự của một dòng Agent.`,
          action_vi: "Chạy lại vòng ảnh để AI viết kịch bản ngắn hơn. Chưa có gì được gửi sang Flow.",
        },
      };
    }
    out.push({ ...shot, promptText });
  }
  return { ok: true, shots: out };
}
