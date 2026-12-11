/**
 * Figures of an image fact (INT-5, amend 2026-12-11): the numbers read from a photo count as one piece, with their decimals, range,
 * size set and unit ("1L", "5.4", "87~108 MHz", "160*125*150mm"). A loose digit taken out of such a figure ("1" of "1L") is not allowed.
 * Standalone on purpose: post-check.ts imports it, so it must not import post-check.ts back.
 */

/** Units that stick to a figure; a letter after the number that is not one of these is just a word ("1 lần", "5 hộp"). */
export const FIGURE_UNITS: readonly string[] = [
  "mm", "cm", "km", "kg", "mg", "ml", "kwh", "kw", "wh", "khz", "mhz", "ghz", "mah", "hz", "gb", "mb", "tb", "ah", "db", "inch", "°c", "°f",
  "giờ", "phút", "giây", "m", "g", "l", "w", "v", "h",
];

const KHMER_DIGIT_ZERO = 0x17e0;
const KHMER_DIGITS = /[០-៩]/gu;
const BS = String.fromCharCode(92);

const NUMBER = `${BS}d+(?:[.,]${BS}d+)?`;
const JOINER = `${BS}s*(?:[~–—-]|[*x×])${BS}s*`;
/** Only Latin letters stick to a number: Khmer and other scripts are written without spaces, so a number right against them is not glued. */
const LATIN = `${BS}p{Script=Latin}`;
const UNIT = `${BS}s*(${FIGURE_UNITS.join("|")})(?![${LATIN}${BS}p{N}])`;
/**
 * A figure is either the number (or a range, or a size set) with the unit right after it, or one glued token that mixes letters and
 * digits ("IPX7", "USB3", "3D", "85abc"). A figure never starts inside a longer word or number, and a number glued to letters that are
 * not a known unit is the whole token, never the bare number: "7" of "IPX7" must not allow "bảo hành 7 ngày".
 */
const FIGURE = new RegExp(
  `(?<![${LATIN}${BS}p{N}.,])(?:(${NUMBER}(?:${JOINER}${NUMBER})*)(?:${UNIT})?(?![${LATIN}${BS}p{N}]|[.,]${BS}d)|(${LATIN}*${BS}d[${LATIN}${BS}p{N}]*(?:[.,]${BS}d[${LATIN}${BS}p{N}]*)*))`,
  "giu",
);

function normaliseText(text: string): string {
  return text.normalize("NFKC").replace(KHMER_DIGITS, (digit) => String((digit.codePointAt(0) ?? KHMER_DIGIT_ZERO) - KHMER_DIGIT_ZERO));
}

/** "14,5 x 10,5 – 22" and "14.5X10.5~22" read the same: dot decimals, `~` for a range, `x` for a size set, no spaces; a glued token is lowercase. */
function canonical(numbers: string | undefined, unit: string | undefined, token: string | undefined): string {
  if (token !== undefined) {
    return token.toLowerCase();
  }
  const body = (numbers ?? "")
    .replace(new RegExp(`${BS}s+`, "gu"), "")
    .replace(/,/gu, ".")
    .replace(/[–—-]/gu, "~")
    .replace(/[*×x]/giu, "x");
  return unit === undefined ? body : `${body} ${unit.toLowerCase()}`;
}

const WORD_AFTER = new RegExp(`^[ ${BS}t]+(${BS}p{L}[${BS}p{L}${BS}p{N}]*)`, "u");
/** The word right before the number; a colon between them ("Pin: 18650") does not break the pairing. */
const WORD_BEFORE = new RegExp(`(${BS}p{L}[${BS}p{L}${BS}p{N}]*)(?:[ ${BS}t]*[:：][ ${BS}t]*|[ ${BS}t]+)$`, "u");

/**
 * The forms a figure may take. A bare number (no unit, not glued to letters) goes with the word beside it, so "3" of "Bộ gồm 3 món"
 * reads "3 món" and "Bluetooth 5.4" reads "bluetooth 5.4": the word right after it, else the word right before it, never across a
 * punctuation mark. In a text the number may stand with either word (`pair`), so a text "Giao hàng trong 3 ngày" cannot use "3 món".
 * `pair` false (the Khmer texts, whose words are not the Vietnamese ones) keeps the bare number.
 */
function forms(input: string, start: number, end: number, numbers: string | undefined, unit: string | undefined, token: string | undefined, pair: boolean, fact: boolean): string[] {
  const own = canonical(numbers, unit, token);
  if (token !== undefined || unit !== undefined || !pair) {
    return [own];
  }
  const after = WORD_AFTER.exec(input.slice(end))?.[1]?.toLowerCase();
  const before = WORD_BEFORE.exec(input.slice(0, start))?.[1]?.toLowerCase();
  const pairs = [after === undefined ? null : `${own} ${after}`, before === undefined ? null : `${before} ${own}`].filter((item): item is string => item !== null);
  if (pairs.length === 0) {
    return [own];
  }
  return fact ? [pairs[0] as string] : pairs;
}

/** Every figure of a text, canonical form, each once, in reading order. `pair` false leaves bare numbers bare (Khmer texts). */
export function figuresOf(text: string, pair = true): string[] {
  const found: string[] = [];
  const input = normaliseText(text);
  for (const match of input.matchAll(FIGURE)) {
    const start = match.index ?? 0;
    for (const figure of forms(input, start, start + match[0].length, match[1], match[2], match[3], pair, true)) {
      if (!found.includes(figure)) {
        found.push(figure);
      }
    }
  }
  return found;
}

/** The figures of several facts, each once. */
export function figuresOfFacts(facts: readonly string[], pair = true): string[] {
  return [...new Set(facts.flatMap((fact) => figuresOf(fact, pair)))];
}

/**
 * The text with its digits normalised and every whole figure in `allowed` blanked out. What is left is checked for stray numbers as
 * before, so "1" of "nhấn nhẹ 1 nút" stays when only the figure "1 l" is allowed. `allowed` holds figures or the facts they came from.
 */
export function stripFigures(text: string, allowed: readonly string[], pair = true): string {
  const normalised = normaliseText(text);
  if (allowed.length === 0) {
    return normalised;
  }
  const set = new Set(allowed.flatMap((entry) => [entry, ...figuresOf(entry, pair)]));
  return normalised.replace(FIGURE, (whole: string, numbers: string | undefined, unit: string | undefined, token: string | undefined, offset: number) =>
    forms(normalised, offset, offset + whole.length, numbers, unit, token, pair, false).some((form) => set.has(form)) ? " " : whole,
  );
}
