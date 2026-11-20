import { containsMoney } from "../product-info.js";

/** A problem found in an AI output; `path` points at the offending field, e.g. `selling_points[1]`. */
export interface AiIssue {
  code: string;
  path: string;
  message_vi: string;
  action_vi: string;
}

export const DEFAULT_IMAGES_PER_SET = 6;
const RETRY_ACTION_VI = "Gọi lại AI một lần kèm danh sách lỗi này (xem docs/contracts/ai_calls.md).";

export function issue(code: string, path: string, message_vi: string, action_vi: string = RETRY_ACTION_VI): AiIssue {
  return { code, path, message_vi, action_vi };
}

export const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Walks every string of the payload and reports money found in it. */
export function moneyIssues(value: unknown, path: string, out: AiIssue[]): void {
  if (typeof value === "string") {
    if (containsMoney(value)) {
      out.push(issue("MONEY_IN_TEXT", path, `Trường ${path} chứa số tiền hoặc ký hiệu tiền tệ.`, "Bỏ mọi con số tiền khỏi nội dung; giá chỉ do Bắp Đại Ca đặt trong product_info.txt."));
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => {
      moneyIssues(item, `${path}[${index}]`, out);
    });
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      moneyIssues(item, path === "" ? key : `${path}.${key}`, out);
    }
  }
}

export function expectedNumbers(expected?: readonly number[], imagesPerSet: number = DEFAULT_IMAGES_PER_SET): number[] {
  if (expected) return [...expected];
  return Array.from({ length: imagesPerSet }, (_, index) => index + 1);
}

export function numbersMatch(actual: readonly unknown[], expected: readonly number[]): boolean {
  if (actual.length !== expected.length) return false;
  const seen = new Set<number>();
  for (const item of actual) {
    if (!Number.isInteger(item) || seen.has(item as number)) return false;
    seen.add(item as number);
  }
  return expected.every((number) => seen.has(number));
}
