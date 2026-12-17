/**
 * Flow's "you are out of images for this model" notice (spec FMS-3). Flow shows, in the Agent chat, a sentence such as
 * "You requested 3 images, but you have 0 Nano Banana 3 images left for this 24-hour window (resets in about 19 hours)."
 * Pure: the page text goes in, whether the named model is out and the hours to reset come out. A sentence that is not
 * recognised is NOT a quota problem here: the caller keeps its old behaviour (a timeout with a clear message).
 */

export type ExhaustedNotice = { exhausted: true; resets_in_hours: number | null };
export type QuotaNotice = { exhausted: false } | ExhaustedNotice;

const escapeForRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const RESET_HOURS = /resets?\s+in\s+(?:about\s+)?(\d+)\s+hours?/iu;
/** How far after the "images left" words the reset hint may be (still the same sentence). */
const RESET_WINDOW_CHARS = 120;

function noticePattern(model: string): RegExp | null {
  const name = model.trim();
  if (name === "") return null;
  const modelWords = escapeForRegExp(name).replace(/\\?\s+/g, "\\s+");
  return new RegExp(`you\\s+have\\s+0\\s+${modelWords}\\s+images?\\s+left`, "giu");
}

/** How many notices of `model` the text holds (the pre-Send baseline and the later count are compared, so an old notice on the page never counts). */
export function countQuotaNotices(pageText: string, model: string): number {
  const pattern = noticePattern(model);
  return pattern === null ? 0 : [...pageText.matchAll(pattern)].length;
}

export function parseQuotaNotice(pageText: string, model: string): QuotaNotice {
  const pattern = noticePattern(model);
  if (pattern === null) return { exhausted: false };
  const matches = [...pageText.matchAll(pattern)];
  const left = matches.at(-1);
  if (left === undefined) return { exhausted: false };
  const start = (left.index ?? 0) + left[0].length;
  const hours = RESET_HOURS.exec(pageText.slice(start, start + RESET_WINDOW_CHARS));
  return { exhausted: true, resets_in_hours: hours === null ? null : Number(hours[1]) };
}
