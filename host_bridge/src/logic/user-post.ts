import type { LogicIssue } from "./issue.js";
import { type OpeningHistoryRow, openingWarnings } from "./opening.js";
import { POST_MAX_CHARS, type PostCheckOptions, checkPost, countPostChars } from "./post-check.js";

/**
 * A post pasted by the operator at the "Sửa" button (TXT-4, amend 2026-12-11). The operator wrote it, so only what can hurt the page
 * is a block (money, a link, a shop name, a placeholder that code would fill with a price); a number that is not money ("2 ngăn",
 * "giảm 30%") is neither blocked nor warned (amend 2026-12-12); the frame of the content standard (length, lines, emoji, cliches...) is only a warning.
 */
export const BLOCKING_CODES: readonly string[] = ["POST_EMPTY", "MONEY_IN_POST", "LINK_IN_POST", "PLACEHOLDER_NOT_ALLOWED"];
export const SHOP_NAME_CODE = "SHOP_NAME_IN_POST";
export const OPENING_REPEATED_CODE = "OPENING_REPEATED";
/** A pasted post may run this much over POST_MAX_CHARS (a warning); longer is blocked (TXT-4, amend 2026-12-11; 450 -> 675 since TXT-5). */
export const USER_POST_OVERSHOOT = 1.5;
export const TOO_LONG_CODE = "POST_TOO_LONG_FOR_EDIT";
export const USER_POST_MAX_CHARS = Math.floor(POST_MAX_CHARS * USER_POST_OVERSHOOT);

export interface CheckUserPostInput {
  text: string;
  sku: string;
  /** Accepted for compatibility and passed on to `checkPost`, which no longer uses them (amend 2026-12-12). */
  promo?: string | null;
  allowed_numbers?: readonly string[];
  allowed_figures?: readonly string[];
  layout?: PostCheckOptions["layout"];
  /** Shop names that must not appear in a post (case-insensitive, whole words). */
  shop_names?: readonly string[];
  /** The SKU's fanpages and the `post_history` rows, for the repeated-opening warning. */
  fanpages: readonly string[];
  history: readonly OpeningHistoryRow[];
  days?: number;
  now?: Date | string;
}

export interface UserPostWarning {
  code: string;
  message_vi: string;
}

export type CheckUserPostResult =
  | { ok: true; text_vi: string; opening_line: string; warnings: UserPostWarning[] }
  | { ok: false; errors: LogicIssue[] };

const SPECIAL_CHARS = ".*+?^${}()|[]" + String.fromCharCode(92);
const escapeRegExp = (value: string): string => [...value].map((ch) => (SPECIAL_CHARS.includes(ch) ? String.fromCharCode(92) + ch : ch)).join("");

/** The name as whole words, case-insensitive; spaces match any run of spaces. */
function wholeWord(name: string): RegExp {
  const bs = String.fromCharCode(92);
  const body = escapeRegExp(name).split(" ").join(bs + "s+");
  return new RegExp("(?<![" + bs + "p{L}" + bs + "p{N}])" + body + "(?![" + bs + "p{L}" + bs + "p{N}])", "iu");
}

/** First sentence of the first line, without the leading emoji or spaces. */
function openingOf(text: string): string {
  const firstLine = text.split("\n").map((line) => line.trim()).find((line) => line !== "") ?? "";
  const plain = firstLine.replace(/^[^\p{L}\p{N}]+/u, "");
  const end = /[.!?…]+(?=\s|$)/u.exec(plain);
  return (end ? plain.slice(0, end.index + end[0].length) : plain).trim();
}

export function checkUserPost(input: CheckUserPostInput): CheckUserPostResult {
  const own = new RegExp(`\\(\\s*${escapeRegExp(input.sku)}\\s*\\)\\s*$`, "iu");
  const text = input.text.replace(/\r\n?/gu, "\n").trim().replace(own, "").trim();
  const checked = checkPost(text, { promo: input.promo, allowed_numbers: input.allowed_numbers, allowed_figures: input.allowed_figures, layout: input.layout });
  const errors: LogicIssue[] = checked.errors.filter((error) => BLOCKING_CODES.includes(error.code));

  const shop = (input.shop_names ?? []).map((name) => name.trim()).filter((name) => name !== "").find((name) => wholeWord(name).test(text));
  if (shop !== undefined) {
    errors.push({ code: SHOP_NAME_CODE, message_vi: `Bài có tên shop "${shop}".`, action_vi: "Bỏ tên shop khỏi bài đăng, rồi dán lại bài." });
  }
  const chars = countPostChars(text);
  if (chars > USER_POST_MAX_CHARS) {
    errors.push({
      code: TOO_LONG_CODE,
      message_vi: `Bài có ${chars} ký tự, vượt mức cho phép ${USER_POST_MAX_CHARS} ký tự (khung ${POST_MAX_CHARS} ký tự, cho vượt tới 50%). Bài chưa được lưu.`,
      action_vi: `Rút bài còn tối đa ${USER_POST_MAX_CHARS} ký tự (kiểm tra xem có dán lặp bài không), rồi dán lại.`,
    });
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const opening_line = openingOf(text);
  // Every finding of checkPost that does not block (frame errors and the cliche advice) is a warning for a pasted post.
  const warnings: UserPostWarning[] = [...checked.errors, ...checked.warnings].map((finding) => ({ code: finding.code, message_vi: finding.message_vi }));
  for (const message_vi of openingWarnings(opening_line, input.fanpages, input.history, { now: input.now, days: input.days })) {
    warnings.push({ code: OPENING_REPEATED_CODE, message_vi });
  }
  return { ok: true, text_vi: text, opening_line, warnings };
}
