/**
 * Image prompts for Bắp Đại Ca (IMG-4, amend 2026-12-02): the prompt of each image of a set, taken from the latest round that
 * made that image (later rounds only redo some images), and the Telegram messages that carry them. Pure.
 */

/** Telegram allows 4096 characters per message; keep a margin for the HTML escaping done by the sender. */
export const PROMPT_MESSAGE_MAX = 3900;
const FIRST_IMAGE_NO = 1;

export interface RoundScript {
  round: number;
  /** Parsed `round_<N>/script.json`, or null when it could not be read. */
  script: unknown;
}

export interface ImagePrompt {
  image_no: number;
  round: number;
  purpose_vi: string;
  prompt_en: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

/** For each image number, the prompt of the highest round whose script has that shot. */
export function latestPrompts(rounds: readonly RoundScript[]): ImagePrompt[] {
  const byImage = new Map<number, ImagePrompt>();
  for (const { round, script } of [...rounds].sort((a, b) => a.round - b.round)) {
    const shots = isRecord(script) && Array.isArray(script.shots) ? script.shots : [];
    for (const shot of shots) {
      if (!isRecord(shot)) continue;
      const imageNo = Number(shot.shot_no);
      const prompt = typeof shot.prompt_en === "string" ? shot.prompt_en.trim() : "";
      if (!Number.isInteger(imageNo) || imageNo < FIRST_IMAGE_NO || prompt === "") continue;
      byImage.set(imageNo, { image_no: imageNo, round, purpose_vi: typeof shot.purpose_vi === "string" ? shot.purpose_vi : "", prompt_en: prompt });
    }
  }
  return [...byImage.values()].sort((a, b) => a.image_no - b.image_no);
}

export interface PromptMessagesInput {
  sku: string;
  prompts: readonly ImagePrompt[];
  /** One image, or null for the whole set. */
  image_no: number | null;
}

export type PromptMessagesResult = { ok: true; messages: string[] } | { ok: false; message_vi: string };

const block = (sku: string, prompt: ImagePrompt): string =>
  `🧾 ${sku} · Ảnh ${prompt.image_no} (vòng ${prompt.round})${prompt.purpose_vi ? ` · ${prompt.purpose_vi}` : ""}\n${prompt.prompt_en}`;

/** Plain-text messages (the sender escapes them), each under PROMPT_MESSAGE_MAX; a prompt is never split across messages. */
export function promptMessages(input: PromptMessagesInput): PromptMessagesResult {
  if (input.prompts.length === 0) {
    return { ok: false, message_vi: `SKU ${input.sku} chưa có prompt ảnh nào (chưa sinh vòng ảnh nào).` };
  }
  const chosen = input.image_no === null ? input.prompts : input.prompts.filter((prompt) => prompt.image_no === input.image_no);
  if (chosen.length === 0) {
    const numbers = input.prompts.map((prompt) => prompt.image_no).join(", ");
    return { ok: false, message_vi: `Ảnh ${input.image_no} của SKU ${input.sku} không có prompt. Các ảnh có prompt: ${numbers}.` };
  }
  const messages: string[] = [];
  let current = "";
  for (const prompt of chosen) {
    const text = block(input.sku, prompt).slice(0, PROMPT_MESSAGE_MAX);
    if (current !== "" && current.length + 2 + text.length > PROMPT_MESSAGE_MAX) {
      messages.push(current);
      current = "";
    }
    current = current === "" ? text : `${current}\n\n${text}`;
  }
  messages.push(current);
  return { ok: true, messages };
}
