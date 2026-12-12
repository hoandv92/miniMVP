import type { LogicIssue } from "./issue.js";

/** Default for `settings.opening_history_days` (docs/contracts/data_tables.md, TXT-1). */
export const OPENING_HISTORY_DAYS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Everything that is not a letter, a combining mark (Khmer vowel signs, NFD accents) or a number. */
const NOT_TEXT = /[^\p{L}\p{M}\p{N}]+/gu;
/**
 * Emoji parts that Unicode files as marks, so NOT_TEXT would keep them: variation selectors (✂️ = U+2702 U+FE0F) and
 * the combining keycap (1️⃣). H0414, 2026-12-04: a draft opening "✂️ …" never matched its own opening_line.
 */
const EMOJI_MARKS = /[︀-️⃣]|\uDB40[\uDD00-\uDDEF]/gu;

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
  return text.normalize("NFKC").toLowerCase().replace(EMOJI_MARKS, "").replace(NOT_TEXT, " ").trim();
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

/** A `post_history` row as n8n returns it (columns may be null). */
export interface OpeningHistoryRow {
  fanpage?: string | null;
  opening_line?: string | null;
  posted_at?: string | null;
  [column: string]: unknown;
}

const plain = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());

/**
 * LCH-2 (amend 2026-12-02): posting again on purpose (`/post`) may repeat an opening line the fanpage used within the window.
 * That is only a warning for the Telegram notice, never a block; AI drafts get the `checkOpening` issue as a warning too (TXT-5). One line per fanpage hit.
 */
export function openingWarnings(opening: string, fanpages: readonly string[], history: readonly OpeningHistoryRow[], options: { now?: Date | string; days?: number } = {}): string[] {
  if (normaliseOpening(opening) === "") return [];
  const days = options.days ?? OPENING_HISTORY_DAYS;
  const items = history.map((row) => ({ fanpage: plain(row.fanpage), opening_line: plain(row.opening_line), posted_at: plain(row.posted_at) }));
  const warnings: string[] = [];
  for (const fanpage of fanpages) {
    const result = checkOpening(opening, items, { fanpage, now: options.now, days });
    if (result.duplicate && result.match) {
      const when = result.match.posted_at.slice(0, 10) || "không rõ ngày";
      warnings.push(`Câu mở đầu "${opening.trim()}" đã dùng trên fanpage ${fanpage} (bài ngày ${when}, trong ${days} ngày): vẫn đăng theo lựa chọn, chỉ cảnh báo.`);
    }
  }
  return warnings;
}

/** Two openings of one round sharing this share of their words (or more) are too close (TXT-1, amend 2026-11-26). */
export const ROUND_OPENING_MAX_OVERLAP = 0.6;

/** Shared words over all words of two openings, after normaliseOpening; 0 when both are empty. */
export function openingOverlap(a: string, b: string): number {
  const words = (text: string) => new Set(normaliseOpening(text).split(" ").filter(Boolean));
  const left = words(a);
  const right = words(b);
  const union = new Set([...left, ...right]);
  if (union.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / union.size;
}

/** For each opening too close to an earlier one of the same round, the issue about it (a warning on drafts since TXT-5); the earlier one stays. */
export function checkRoundOpenings(openings: readonly string[]): Map<number, LogicIssue[]> {
  const issues = new Map<number, LogicIssue[]>();
  openings.forEach((opening, index) => {
    const earlier = openings.findIndex((other, otherIndex) => otherIndex < index && openingOverlap(opening, other) >= ROUND_OPENING_MAX_OVERLAP);
    if (earlier < 0) return;
    issues.set(index, [
      {
        code: "OPENING_SIMILAR_IN_ROUND",
        message_vi: `Câu mở đầu gần giống câu mở của Bài ${earlier + 1} trong cùng vòng ("${openings[earlier]}"); phải tránh câu đó.`,
        action_vi: "Mở bài bằng một góc khác hẳn (thiết kế, chất liệu, công năng hoặc cảm giác khác), không lặp chữ của bài kia.",
      },
    ]);
  });
  return issues;
}
