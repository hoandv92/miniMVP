import { RESTOCK_TRUE } from "./product-info.js";
import { makeRng } from "./scenes.js";

/** Post types of sop/writing_rules.md (TXT-1, amend 2026-12-11): every post is AIDA, each type is a different hook angle; a customer-story type does not exist on purpose. */
export const PostType = {
  Curiosity: "aida_curiosity",
  Pain: "aida_pain",
  Result: "aida_result",
} as const;
export type PostType = (typeof PostType)[keyof typeof PostType];

export const POST_TYPES: readonly PostType[] = Object.values(PostType);
export const ALWAYS_POST_TYPES: readonly PostType[] = POST_TYPES;
export const POST_TYPES_PER_ROUND = 3;
/** Vietnamese names of the post types, shown in the prompt and on Telegram. */
export const POST_TYPE_LABELS_VI: Readonly<Record<PostType, string>> = {
  aida_curiosity: "AIDA, hook gợi tò mò",
  aida_pain: "AIDA, hook từ nỗi đau được giải",
  aida_result: "AIDA, hook từ kết quả hoặc được khen",
};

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

/** TXT-1 (amend 2026-12-11): the three AIDA hook angles, in a random order; promo and restock no longer pick a type (the prompt folds them into the body when they exist). */
export function pickPostTypes(input: PickPostTypesInput): PickPostTypesResult {
  const rng = makeRng(input.seed);
  return { types: shuffle(POST_TYPES, rng), available: [...POST_TYPES] };
}
