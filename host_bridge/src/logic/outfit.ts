/**
 * Outfit and wrists (spec ANC-11, ANC-12): the script writer kept dressing every person in beige and adding odd jewellery, so the
 * code, not the AI, names the top colour and bans jewellery on every shot with a person. Pure: no browser, no file system.
 * Top colours are neutral and soft (Bắp Đại Ca 2026-12-18) and contrast with the product so the product stands out.
 */
import { MAX_SHOT_LINE_CHARS, shotLine } from "../flow/agent/prompt.js";
import { type AnchorableShot, isPersonShotPrompt } from "./scale-anchor.js";

export const ProductTone = { Light: "light", Dark: "dark", Unknown: "unknown" } as const;
export type ProductToneValue = (typeof ProductTone)[keyof typeof ProductTone];

/** Tops for a dark product, in the order they are handed out. */
export const LIGHT_TOPS = ["white", "light grey", "light denim blue"] as const;
/** Tops for a light product. */
export const DARK_TOPS = ["charcoal grey", "navy", "black"] as const;
/** Unknown product colour: light and dark take turns. */
const MIXED_TOPS = ["white", "charcoal grey", "light grey", "navy", "light denim blue", "black"] as const;

const WRISTS_PHRASE = "bare wrists, no jewelry";
const outfitSentence = (top: string): string => `Plain ${top} top, soft neutral bottoms, ${WRISTS_PHRASE}.`;
/** Every sentence the code can append (tests check each against `OUTFIT_SENTENCE_MAX_CHARS`). */
export const OUTFIT_SENTENCES: readonly string[] = [...new Set<string>([...LIGHT_TOPS, ...DARK_TOPS, ...MIXED_TOPS])].map(outfitSentence);

/** Brief colours are Vietnamese (`analyze_product.md`); English is accepted too. Compared without accents. */
const LIGHT_WORDS = ["trang", "kem", "be", "vang", "hong", "bac", "ghi", "nhat", "white", "cream", "beige", "yellow", "pink", "silver", "light", "ivory"];
const DARK_WORDS = ["den", "nau", "navy", "do do", "do ruou", "tim than", "xam dam", "xam than", "reu", "black", "brown", "burgundy", "maroon", "dark", "charcoal"];

const plain = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/giu, "d")
    .toLowerCase();

const hasWord = (text: string, words: readonly string[]): boolean => words.some((word) => new RegExp(`(?:^|[^a-z])${word}(?:$|[^a-z])`, "u").test(text));

/** Light, dark or unknown from the brief's colour names; a mix of both counts as unknown. */
export function classifyProductTone(colors: readonly string[]): ProductToneValue {
  let light = 0;
  let dark = 0;
  for (const color of colors) {
    const text = plain(color);
    const isDark = hasWord(text, DARK_WORDS);
    const isLight = !isDark && hasWord(text, LIGHT_WORDS);
    dark += isDark ? 1 : 0;
    light += isLight ? 1 : 0;
  }
  if (light > 0 && dark === 0) {
    return ProductTone.Light;
  }
  if (dark > 0 && light === 0) {
    return ProductTone.Dark;
  }
  return ProductTone.Unknown;
}

const WIDEST_BATCH_POSITION = 4;

export type DressShotsResult<T extends AnchorableShot> =
  | { ok: true; shots: T[] }
  | { ok: false; error: { code: string; message_vi: string; action_vi: string } };

/**
 * Appends one outfit sentence to every shot with a person: tops contrast with the product, each colour once while any is left.
 * A line that would pass the Agent limit is refused, never cut. Call after `anchorShots`, so the anchor sentence stays first.
 */
export function dressShots<T extends AnchorableShot>(shots: readonly T[], productColors: readonly string[]): DressShotsResult<T> {
  const tone = classifyProductTone(productColors);
  const pool: readonly string[] = tone === ProductTone.Light ? DARK_TOPS : tone === ProductTone.Dark ? LIGHT_TOPS : MIXED_TOPS;
  const out: T[] = [];
  let given = 0;
  for (const shot of shots) {
    if (!isPersonShotPrompt(shot.promptText)) {
      out.push(shot);
      continue;
    }
    const top = pool[given % pool.length] as string;
    given += 1;
    const promptText = `${shot.promptText.trimEnd()} ${outfitSentence(top)}`;
    const line = shotLine(WIDEST_BATCH_POSITION, { shotId: shot.shotId, promptText });
    if (line.length > MAX_SHOT_LINE_CHARS) {
      return {
        ok: false,
        error: {
          code: "OUTFIT_PROMPT_TOO_LONG",
          message_vi: `Cảnh ${shot.shotId} có người dài ${line.length} ký tự sau khi thêm câu áo và cổ tay, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự của một dòng Agent.`,
          action_vi: "Chạy lại vòng ảnh để AI viết kịch bản ngắn hơn. Chưa có gì được gửi sang Flow.",
        },
      };
    }
    out.push({ ...shot, promptText });
  }
  return { ok: true, shots: out };
}
