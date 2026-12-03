/**
 * Ad names and the daily budget cap (ADS-1, AD-1; P6 Task 7). Pure; `now` is always passed in.
 * Camp `SKU | PAGE | Mess`; ad set and ad `SKU | PAGE | DDMMYY | <video file stem>`; message template = SKU (sop/message_template.md).
 * The budget is whole VND: VND has no minor unit in the Marketing API, so no factor and no minimum (P6 Task 4).
 */
import type { LogicIssue } from "./issue.js";
import { checkSku } from "./tasks.js";

export const NAME_SEPARATOR = " | ";
export const CAMPAIGN_SUFFIX = "Mess";
/** Phnom Penh is UTC+7 all year (as in schedule.ts). */
const OFFSET_MS = 7 * 60 * 60_000;
const YEAR_DIGITS = 2;
const PAD = 2;
/** `|` splits the name parts; a part containing it would make the name unreadable by name lookup. */
const NAME_PART_FORBIDDEN = "|";
const WHOLE_NUMBER = /^\d+$/;
const THOUSANDS = /\B(?=(\d{3})+(?!\d))/g;

type Failure = { ok: false; error: LogicIssue };
const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());
const vnd = (value: number): string => `${String(value).replace(THOUSANDS, ".")} ₫`;

export interface AdNamesInput {
  sku: string;
  /** `page_code` of the fanpage in sop/fanpages.json. */
  page_code: string;
  now: string;
  /** Video of the post, relative path in the SKU folder (e.g. `video/01.mp4`). */
  video_file: string;
  sku_pattern?: string | null;
}

export type AdNamesResult = { ok: true; campaign: string; adset: string; ad: string; message_template: string } | Failure;

/** `DDMMYY` of an instant in +07:00; null when the time cannot be read. */
function localDate(now: string): string | null {
  const ms = Date.parse(now);
  if (Number.isNaN(ms)) return null;
  const local = new Date(ms + OFFSET_MS);
  const two = (value: number) => String(value).padStart(PAD, "0");
  return `${two(local.getUTCDate())}${two(local.getUTCMonth() + 1)}${String(local.getUTCFullYear()).slice(-YEAR_DIGITS)}`;
}

/** File name without folder and without its last extension. */
function videoStem(videoFile: string): string {
  const name = videoFile.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return (dot > 0 ? name.slice(0, dot) : dot === 0 ? "" : name).trim();
}

export function adNames(input: AdNamesInput): AdNamesResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return sku;
  const page = text(input.page_code);
  if (page === "") {
    return fail("ADS_PAGE_CODE_MISSING", `Fanpage của ${sku} chưa có page_code.`, "Ghi page_code cho fanpage đó trong sop/fanpages.json.");
  }
  const stem = videoStem(text(input.video_file));
  if (stem === "") {
    return fail("ADS_VIDEO_MISSING", `Không biết video của quảng cáo ${sku} (video_file "${text(input.video_file)}").`, "Chọn lại video của lượt đăng; tên nhóm lấy theo tên file video.");
  }
  for (const part of [page, stem]) {
    if (part.includes(NAME_PART_FORBIDDEN)) {
      return fail("ADS_NAME_PART_INVALID", `"${part}" có ký tự "|" nên không dùng làm tên camp hay nhóm được.`, "Đổi page_code hoặc tên file video cho không còn ký tự |.");
    }
  }
  const date = localDate(input.now);
  if (date === null) {
    return fail("ADS_TIME_INVALID", `Thời điểm "${input.now}" không đọc được.`, "Báo người phụ trách kỹ thuật: bên gọi phải gửi giờ ISO 8601.");
  }
  const adset = [sku, page, date, stem].join(NAME_SEPARATOR);
  return { ok: true, campaign: [sku, page, CAMPAIGN_SUFFIX].join(NAME_SEPARATOR), adset, ad: adset, message_template: sku };
}

export interface CheckBudgetInput {
  /** `settings.budget_vnd_default` (number or text). */
  budget_vnd?: unknown;
  /** `settings.budget_vnd_cap`; empty refuses every camp. */
  cap_vnd?: unknown;
}

export type CheckBudgetResult = { ok: true; budget_vnd: number; cap_vnd: number } | Failure;

/** A whole positive VND amount, from a number or digits only; null otherwise. */
function wholeVnd(value: unknown): number | null {
  const raw = typeof value === "number" ? value : WHOLE_NUMBER.test(text(value)) ? Number(text(value)) : Number.NaN;
  return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
}

export function checkBudget(input: CheckBudgetInput): CheckBudgetResult {
  if (text(input.cap_vnd) === "") {
    return fail("ADS_BUDGET_CAP_MISSING", "Chưa có trần ngân sách (settings.budget_vnd_cap) nên không tạo camp.", "Bắp Đại Ca ghi budget_vnd_cap (số đồng mỗi ngày) trong bảng settings.");
  }
  const budget = wholeVnd(input.budget_vnd);
  const cap = wholeVnd(input.cap_vnd);
  if (budget === null || cap === null) {
    return fail("ADS_BUDGET_INVALID", `Ngân sách "${text(input.budget_vnd)}" hoặc trần "${text(input.cap_vnd)}" không phải số đồng nguyên dương.`, "Sửa budget_vnd_default và budget_vnd_cap trong settings: chỉ chữ số, không dấu chấm.");
  }
  if (budget > cap) {
    return fail("ADS_BUDGET_OVER_CAP", `Ngân sách ${vnd(budget)} mỗi ngày vượt trần ${vnd(cap)}.`, "Giảm budget_vnd_default hoặc Bắp Đại Ca nâng budget_vnd_cap trong settings.");
  }
  return { ok: true, budget_vnd: budget, cap_vnd: cap };
}
