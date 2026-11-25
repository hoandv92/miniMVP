import type { LogicIssue } from "./issue.js";

/** Default for `settings.opening_history_days` (docs/contracts/data_tables.md, TXT-1). */
export const OPENING_HISTORY_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Everything that is not a letter, a combining mark (Khmer vowel signs, NFD accents) or a number. */
const NOT_TEXT = /[^\p{L}\p{M}\p{N}]+/gu;

export interface OpeningHistoryItem {
  fanpage: string;
  opening_line: string;
  /** ISO date-time the post went (or will go) live. */
  posted_at: string;
}

export interface OpeningCheckOptions {
  fanpage: string;
  now?: Date | string;
  days?: number;
}

export interface OpeningCheckResult {
  duplicate: boolean;
  match: OpeningHistoryItem | null;
  errors: LogicIssue[];
}

/** Lower-cases, drops punctuation and emoji and collapses whitespace; diacritics and Khmer letters are kept. */
export function normaliseOpening(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(NOT_TEXT, " ").trim();
}

/** Fanpage keys compare without case or surrounding spaces. */
export const sameFanpage = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A post counts when it is at most `days` old, or scheduled later; an unreadable date counts too (safer to rewrite). */
export function insideWindow(postedAt: string, nowMs: number, days: number): boolean {
  const postedMs = Date.parse(postedAt);
  if (Number.isNaN(postedMs)) return true;
  return nowMs - postedMs <= days * DAY_MS;
}

/** TXT-1: the opening line must not repeat one the same fanpage used within the window. */
export function checkOpening(opening: string, history: readonly OpeningHistoryItem[], options: OpeningCheckOptions): OpeningCheckResult {
  const normalised = normaliseOpening(opening);
  if (normalised === "") {
    return {
      duplicate: false,
      match: null,
      errors: [{ code: "OPENING_EMPTY", message_vi: "Câu mở đầu không có chữ nào.", action_vi: "Viết lại câu mở đầu bằng chữ, không chỉ emoji hay dấu câu." }],
    };
  }
  const days = options.days ?? OPENING_HISTORY_DAYS;
  const nowMs = new Date(options.now ?? Date.now()).getTime();
  const match =
    history.find((item) => sameFanpage(item.fanpage, options.fanpage) && insideWindow(item.posted_at, nowMs, days) && normaliseOpening(item.opening_line) === normalised) ?? null;
  if (!match) {
    return { duplicate: false, match: null, errors: [] };
  }
  return {
    duplicate: true,
    match,
    errors: [
      {
        code: "OPENING_DUPLICATE",
        message_vi: `Câu mở đầu trùng bài fanpage ${options.fanpage} đã đăng (${match.posted_at}): "${match.opening_line}".`,
        action_vi: `Viết câu mở đầu khác, không lặp câu của các bài fanpage này trong ${days} ngày.`,
      },
    ],
  };
}
