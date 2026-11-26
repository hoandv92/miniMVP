import { normaliseDigits } from "./post-check.js";
import { RESTOCK_TRUE } from "./product-info.js";
import { makeRng } from "./scenes.js";

/** Post types of sop/writing_rules.md; a customer-story type does not exist on purpose. */
export const PostType = {
  Feature: "feature",
  PainSolution: "pain_solution",
  OfferMessage: "offer_message",
  Scarcity: "scarcity",
  Restock: "restock",
} as const;
export type PostType = (typeof PostType)[keyof typeof PostType];

export const POST_TYPES: readonly PostType[] = Object.values(PostType);
export const ALWAYS_POST_TYPES: readonly PostType[] = [PostType.Feature, PostType.PainSolution, PostType.OfferMessage];
export const POST_TYPES_PER_ROUND = 3;
/** Vietnamese names of the post types, shown in the prompt and on Telegram. */
export const POST_TYPE_LABELS_VI: Readonly<Record<PostType, string>> = {
  feature: "giới thiệu tính năng",
  pain_solution: "nỗi đau và giải pháp",
  offer_message: "ưu đãi, nhắn tin nhận giá",
  scarcity: "khan hiếm: số lượng hoặc hạn chót có thật",
  restock: "hàng về lại",
};

const PERCENT = /\d+(?:[.,]\d+)?\s*%/gu;
/** "còn 20 suất", "chỉ 30 suất", "giới hạn 100 sản phẩm", "tối đa 10 đơn". */
const QUANTITY_BEFORE = /(?<![\p{L}])(còn|chỉ|giới hạn|tối đa|duy nhất)(\s+lại)?\s+\d+/u;
/** "50 khách đầu tiên", "100 đơn hàng cuối cùng". */
const QUANTITY_AFTER = /\d+(\s+\p{L}+){0,3}\s+(đầu tiên|cuối cùng)(?![\p{L}])/u;
/** "30/11", "30-11", "30/11/2026". */
const DATE = /(?<!\d)\d{1,2}\s*[/-]\s*\d{1,2}(?!\d)/u;
/** "đến hết ngày 5", "hết tháng 12", "trước ngày 3", "hạn chót 20". */
const DEADLINE_WORD = /(?<![\p{L}])(đến hết|hết|đến|tới|trước|hạn chót|hạn cuối|kết thúc)\s+(ngày|tháng)\s*\d+|(?<![\p{L}])(đến hết|hạn chót|hạn cuối)\s+\d+/u;
/** "trong 3 ngày", "trong 48 giờ". */
const DEADLINE_SPAN = /(?<![\p{L}])trong\s+\d+\s+(ngày|giờ|tiếng|tuần)(?![\p{L}])/u;

export interface PickPostTypesInput {
  promo?: string | null;
  restock?: string | boolean | null;
  seed?: string | number;
}

export interface PickPostTypesResult {
  /** Exactly 3 distinct types for this round. */
  types: PostType[];
  /** Every type allowed for this SKU. */
  available: PostType[];
}

/** True when the promo names a concrete quantity or a deadline (the only case where a scarcity post is honest). */
export function promoHasScarcity(promo: string): boolean {
  const text = normaliseDigits(promo).toLowerCase().replace(PERCENT, " ");
  return [QUANTITY_BEFORE, QUANTITY_AFTER, DATE, DEADLINE_WORD, DEADLINE_SPAN].some((pattern) => pattern.test(text));
}

/** `restock: yes` (or true) in product_info.txt. */
export function isRestock(value: PickPostTypesInput["restock"]): boolean {
  if (value === true) return true;
  return typeof value === "string" && RESTOCK_TRUE.includes(value.trim().toLowerCase());
}

function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const out = [...items];
  for (let index = out.length - 1; index > 0; index -= 1) {
    const other = Math.floor(rng() * (index + 1));
    [out[index], out[other]] = [out[other] as T, out[index] as T];
  }
  return out;
}

/** TXT-1/TXT-2 of the cam-flow spec: conditional types first when they apply, then always-available types, 3 in total. */
export function pickPostTypes(input: PickPostTypesInput): PickPostTypesResult {
  const conditional: PostType[] = [];
  if (input.promo && promoHasScarcity(input.promo)) conditional.push(PostType.Scarcity);
  if (isRestock(input.restock)) conditional.push(PostType.Restock);
  const rng = makeRng(input.seed);
  const filler = shuffle(ALWAYS_POST_TYPES, rng).slice(0, POST_TYPES_PER_ROUND - conditional.length);
  return {
    types: shuffle([...conditional, ...filler], rng),
    available: [...ALWAYS_POST_TYPES, ...conditional],
  };
}
