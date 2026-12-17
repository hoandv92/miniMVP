/**
 * Flow's "you are out of images for this model" notice (spec FMS-3). Flow shows, in the Agent chat, a sentence such as
 * "You requested 3 images, but you have 0 Nano Banana 3 images left for this 24-hour window (resets in about 19 hours)."
 * Pure: the page text goes in, whether the named model is out and the hours to reset come out. A sentence that is not
 * recognised is NOT a quota problem here: the caller keeps its old behaviour (a timeout with a clear message).
 */

export type QuotaNotice = { exhausted: false } | { exhausted: true; resets_in_hours: number | null };

const escapeForRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RESET_HOURS = /resets?\s+in\s+(?:about\s+)?(\d+)\s+hours?/iu;
/** How far after the "images left" words the reset hint may be (still the same sentence). */
const RESET_WINDOW_CHARS = 120;

export function parseQuotaNotice(pageText: string, model: string): QuotaNotice {
  const name = model.trim();
  if (name === "") return { exhausted: false };
  const modelWords = escapeForRegExp(name).replace(/\\?\s+/g, "\\s+");
  const left = new RegExp(`you\\s+have\\s+0\\s+${modelWords}\\s+images?\\s+left`, "iu").exec(pageText);
  if (left === null) return { exhausted: false };
  const after = pageText.slice(left.index + left[0].length, left.index + left[0].length + RESET_WINDOW_CHARS);
  const hours = RESET_HOURS.exec(after);
  return { exhausted: true, resets_in_hours: hours === null ? null : Number(hours[1]) };
}
