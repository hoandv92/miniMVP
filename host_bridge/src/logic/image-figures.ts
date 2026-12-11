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
const UNIT = `${BS}s*(${FIGURE_UNITS.join("|")})(?![${BS}p{L}${BS}p{N}])`;
/**
 * A figure is either the number (or a range, or a size set) with the unit right after it, or one glued token that mixes letters and
 * digits ("IPX7", "USB3", "3D", "85abc"). A figure never starts inside a longer word or number, and a number glued to letters that are
 * not a known unit is the whole token, never the bare number: "7" of "IPX7" must not allow "bảo hành 7 ngày".
 */
const FIGURE = new RegExp(
  `(?<![${BS}p{L}${BS}p{N}.,])(?:(${NUMBER}(?:${JOINER}${NUMBER})*)(?:${UNIT})?(?![${BS}p{L}${BS}p{N}]|[.,]${BS}d)|(${BS}p{L}*${BS}d[${BS}p{L}${BS}p{N}]*))`,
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

/** Every figure of a text, canonical form, each once, in reading order. */
export function figuresOf(text: string): string[] {
  const found: string[] = [];
  for (const match of normaliseText(text).matchAll(FIGURE)) {
    const figure = canonical(match[1], match[2], match[3]);
    if (!found.includes(figure)) {
      found.push(figure);
    }
  }
  return found;
}

/** The figures of several facts, each once. */
export function figuresOfFacts(facts: readonly string[]): string[] {
  return [...new Set(facts.flatMap((fact) => figuresOf(fact)))];
}

/**
 * The text with its digits normalised and every whole figure in `allowed` blanked out. What is left is checked for stray numbers as
 * before, so "1" of "nhấn nhẹ 1 nút" stays when only the figure "1 l" is allowed. `allowed` holds figures or the facts they came from.
 */
export function stripFigures(text: string, allowed: readonly string[]): string {
  const normalised = normaliseText(text);
  if (allowed.length === 0) {
    return normalised;
  }
  const set = new Set(allowed.flatMap((entry) => [entry, ...figuresOf(entry)]));
  return normalised.replace(FIGURE, (whole, numbers: string | undefined, unit: string | undefined, token: string | undefined) => (set.has(canonical(numbers, unit, token)) ? " " : whole));
}
