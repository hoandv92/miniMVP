import type { LogicIssue } from "./issue.js";

/** Keys that may only be changed in the product file, never through Telegram (INT-2). */
export const LOCKED_EDIT_KEYS: readonly string[] = ["sell_price_usd", "promo", "budget_vnd", "fanpages"];

const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
const LINE_SEPARATOR = /\r?\n/;
const EDITS_EXAMPLE = "colors: đen, bạc";

export interface EditsResult {
  edits: Record<string, string>;
  errors: LogicIssue[];
}

function issue(code: string, message_vi: string, action_vi?: string): LogicIssue {
  return { code, message_vi, action_vi: action_vi ?? `Gõ lại mỗi dòng một mục theo dạng "${EDITS_EXAMPLE}".` };
}

function parseLine(line: string): { key: string; value: string } | LogicIssue {
  const colon = line.indexOf(":");
  if (colon < 0) {
    return issue("LINE_FORMAT", `Dòng "${line}" thiếu dấu hai chấm giữa tên mục và giá trị.`);
  }
  const key = line.slice(0, colon).trim();
  const value = line.slice(colon + 1).trim();
  if (!KEY_PATTERN.test(key)) {
    return issue("KEY_INVALID", `Tên mục "${key}" không hợp lệ: chỉ dùng chữ thường không dấu, số và gạch dưới (ví dụ colors).`);
  }
  if (LOCKED_EDIT_KEYS.includes(key)) {
    return issue("KEY_LOCKED", `Mục ${key} không sửa được qua Telegram.`, `Sửa ${key} trực tiếp trong file product_info.txt của SKU rồi nhập lại.`);
  }
  if (value === "") {
    return issue("VALUE_EMPTY", `Mục ${key} chưa có giá trị.`);
  }
  return { key, value };
}

/** Parses "key: value" lines. Any error means no edits at all: the caller asks again. */
export function parseEdits(text: string): EditsResult {
  const lines = text.split(LINE_SEPARATOR).map((line) => line.trim()).filter((line) => line !== "");
  if (lines.length === 0) {
    return { edits: {}, errors: [issue("EDITS_EMPTY", "Chưa có dòng nào để sửa.")] };
  }
  const edits: Record<string, string> = {};
  const errors: LogicIssue[] = [];
  for (const line of lines) {
    const parsed = parseLine(line);
    if ("code" in parsed) {
      errors.push(parsed);
    } else {
      edits[parsed.key] = parsed.value;
    }
  }
  return errors.length > 0 ? { edits: {}, errors } : { edits, errors };
}
