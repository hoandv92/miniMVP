import { z } from "zod";

export const MAX_SKU_LENGTH = 64;
export const MAX_PATH_LENGTH = 400;
const MAX_PATTERN_LENGTH = 100;

/** The SKU pattern comes from settings.sku_pattern; a pattern that does not compile is a bad body, not a crash. */
export const skuPatternSchema = z
  .string()
  .max(MAX_PATTERN_LENGTH)
  .optional()
  .transform((value, ctx) => {
    if (value === undefined) {
      return undefined;
    }
    try {
      return new RegExp(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "sku_pattern không phải biểu thức chính quy hợp lệ" });
      return z.NEVER;
    }
  });
