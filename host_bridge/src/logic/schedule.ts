/**
 * Posting slots (SCH-1, PB-2 of docs/specs/mini-mvp-detail.md; table `schedule_slots` of docs/contracts/data_tables.md).
 * One queue shared by every fanpage: two posts are never closer than `interval_min`. Pure: `now` is always passed in.
 * Phnom Penh is UTC+7 all year (no daylight saving), so local time is a fixed offset.
 */
import type { LogicIssue } from "./issue.js";

export const DEFAULT_START_TIME = "00:05";
export const DEFAULT_INTERVAL_MIN = 15;
export const SCHEDULE_TIMEZONE = "Asia/Phnom_Penh";
/** Offset written on every time this module returns. */
export const SCHEDULE_OFFSET = "+07:00";
/** A post started more than this many minutes after its slot counts as late (warning). */
export const LATE_GRACE_MIN = 2;
export const MIN_INTERVAL_MIN = 1;
export const MAX_INTERVAL_MIN = 120;

export const ScheduleMode = { NextDay: "next_day", Now: "now" } as const;
export type ScheduleMode = (typeof ScheduleMode)[keyof typeof ScheduleMode];
/**
 * `dry_run`: launch_runner ran this slot with `meta_dry_run = true`, nothing went to Meta. While dry run stays on the slot is
 * never due again (one dry run per slot, spacing kept from its `used_at`); once dry run is off it is due like `reserved`.
 */
export const SlotState = { Reserved: "reserved", Used: "used", Released: "released", DryRun: "dry_run" } as const;
export type SlotState = (typeof SlotState)[keyof typeof SlotState];

const MS_PER_MINUTE = 60_000;
const MINUTES_PER_HOUR = 60;
const HOURS_PER_DAY = 24;
const MS_PER_DAY = HOURS_PER_DAY * MINUTES_PER_HOUR * MS_PER_MINUTE;
const OFFSET_HOURS = 7;
const OFFSET_MS = OFFSET_HOURS * MINUTES_PER_HOUR * MS_PER_MINUTE;
const START_TIME_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const INTEGER_TEXT = /^\d+$/;
/** `YYYY-MM-DDTHH:MM`: refuses loose dates that Date.parse would still read. */
const ISO_DATE_TIME_PREFIX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const ISO_LOCAL_LENGTH = "YYYY-MM-DDTHH:MM:SS".length;
const MODE_LABELS: Readonly<Record<ScheduleMode, string>> = { next_day: "Đăng ngày hôm sau", now: "Đăng ngay" };

export interface ScheduleSlotRow {
  /** ISO 8601 with an offset (any offset; compared as instants). */
  slot_at: string;
  sku: string;
  fanpage: string;
  state: SlotState;
  /** `run_at` of the run that used (or dry-ran) the slot: when the run started, not when the post went live; catch-up spacing. */
  used_at?: string | null;
  /**
   * Post run `NN` the slot posts (LCH-2), the post (`03_content/` = 01, `post_NN/`) and the video (`video/...`). Blank on P5 rows:
   * run 01, post 01, the SKU's `skus.video_file`.
   */
  run_no?: number | string | null;
  post?: number | string | null;
  video_file?: string | null;
}

/** Run, post and video of a slot row (defaults for rows written before LCH-2). */
export interface SlotRun {
  run_no: number;
  post: number;
  /** null: the slot does not name a video (run 01 then posts `skus.video_file`). */
  video_file: string | null;
}

export type ScheduleSettings = Readonly<Record<string, unknown>>;

export interface PlanSlotsInput {
  mode: ScheduleMode;
  sku: string;
  fanpages: readonly string[];
  now: string;
  slots: readonly ScheduleSlotRow[];
  settings?: ScheduleSettings;
  /** Post run the slots belong to (LCH-2); default 01, the default flow (video_watch). */
  run_no?: number | null;
  post?: number | null;
  video_file?: string | null;
}

export interface PlannedSlot extends SlotRun {
  sku: string;
  fanpage: string;
  /** Phnom Penh time with `+07:00`. */
  slot_at: string;
  /** The (sku, fanpage, run) already had a `reserved` row: the caller must not write a new one. */
  already_reserved: boolean;
}

type Failure = { ok: false; error: LogicIssue };
export type PlanSlotsResult = { ok: true; slots: PlannedSlot[]; message_vi: string } | Failure;

export interface DueSlotsInput {
  now: string;
  slots: readonly ScheduleSlotRow[];
  settings?: ScheduleSettings;
  /** `settings.meta_dry_run` of the caller; absent means true (the switch's default), so `dry_run` slots stay done. */
  dry_run?: boolean;
}

export interface DueSlot extends SlotRun {
  sku: string;
  fanpage: string;
  slot_at: string;
  /** When the post may start; never closer than `interval_min` to the previous post. */
  run_at: string;
  late_minutes: number;
  late: boolean;
  warning_vi: string | null;
}

export type DueSlotsResult = { ok: true; due: DueSlot[]; next_slot_at: string | null } | Failure;

interface Resolved {
  startMinute: number;
  intervalMs: number;
}

const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });

const isBlank = (value: unknown) => value === undefined || value === null || (typeof value === "string" && value.trim() === "");

function resolveSettings(settings: ScheduleSettings = {}): Resolved | Failure {
  const timezone = isBlank(settings.timezone) ? SCHEDULE_TIMEZONE : String(settings.timezone).trim();
  if (timezone !== SCHEDULE_TIMEZONE) {
    return fail(
      "SCHEDULE_TIMEZONE_UNSUPPORTED",
      `Múi giờ "${timezone}" chưa được hỗ trợ để xếp giờ đăng.`,
      `Đặt settings.timezone là ${SCHEDULE_TIMEZONE} (giờ Campuchia) rồi chạy lại.`,
    );
  }
  const startText = isBlank(settings.start_time) ? DEFAULT_START_TIME : String(settings.start_time).trim();
  const start = START_TIME_PATTERN.exec(startText);
  if (!start) {
    return fail("SCHEDULE_START_TIME_INVALID", `Giờ bắt đầu "${startText}" không đúng dạng giờ:phút.`, `Đặt settings.start_time dạng HH:MM, ví dụ ${DEFAULT_START_TIME}.`);
  }
  const rawInterval = settings.interval_min;
  let interval = DEFAULT_INTERVAL_MIN;
  if (!isBlank(rawInterval)) {
    const text = String(rawInterval).trim();
    interval = typeof rawInterval === "number" ? rawInterval : INTEGER_TEXT.test(text) ? Number(text) : Number.NaN;
  }
  if (!Number.isInteger(interval) || interval < MIN_INTERVAL_MIN || interval > MAX_INTERVAL_MIN) {
    return fail(
      "SCHEDULE_INTERVAL_INVALID",
      `Khoảng cách giữa hai bài "${String(rawInterval)}" không hợp lệ.`,
      `Đặt settings.interval_min là số nguyên phút từ ${MIN_INTERVAL_MIN} đến ${MAX_INTERVAL_MIN}, mặc định ${DEFAULT_INTERVAL_MIN}.`,
    );
  }
  return { startMinute: Number(start[1]) * MINUTES_PER_HOUR + Number(start[2]), intervalMs: interval * MS_PER_MINUTE };
}

function parseTime(value: string | null | undefined, field: string): number | Failure {
  const text = String(value ?? "").trim();
  const ms = ISO_DATE_TIME_PREFIX.test(text) ? Date.parse(text) : Number.NaN;
  if (Number.isNaN(ms)) {
    return fail("SCHEDULE_TIME_INVALID", `${field} "${text}" không phải ngày giờ ISO.`, "Gửi ngày giờ ISO 8601 có múi giờ, ví dụ 2026-11-27T00:05:00+07:00.");
  }
  return ms;
}

/** First run and post: P5 rows and the default flow. */
export const FIRST_SLOT_RUN = 1;
export const MAX_SLOT_RUN = 99;

function slotNumber(value: unknown, field: string): number | Failure {
  if (isBlank(value)) {
    return FIRST_SLOT_RUN;
  }
  const raw = String(value).trim();
  const number = typeof value === "number" ? value : INTEGER_TEXT.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(number) || number < FIRST_SLOT_RUN || number > MAX_SLOT_RUN) {
    return fail(
      "SCHEDULE_SLOT_RUN_INVALID",
      `Ô giờ có ${field} "${raw}" không hợp lệ; không đoán để tránh đăng nhầm bài.`,
      `Sửa cột ${field} của dòng schedule_slots đó thành số nguyên ${FIRST_SLOT_RUN}..${MAX_SLOT_RUN} (bỏ trống là ${FIRST_SLOT_RUN}).`,
    );
  }
  return number;
}

/** Run, post and video of a slot row: blank = run 01, post 01, no video (P5 rows); anything set but not 1..99 is refused. */
export function slotRunOf(row: ScheduleSlotRow): ({ ok: true } & SlotRun) | Failure {
  const run_no = slotNumber(row.run_no, "run_no");
  if (isFailure(run_no)) {
    return run_no;
  }
  const post = slotNumber(row.post, "post");
  if (isFailure(post)) {
    return post;
  }
  const video = String(row.video_file ?? "").trim();
  return { ok: true, run_no, post, video_file: video === "" ? null : video };
}

const isFailure = (value: unknown): value is Failure => typeof value === "object" && value !== null && (value as Failure).ok === false;

/** Phnom Penh time with the `+07:00` offset, e.g. `2026-11-27T00:05:00+07:00`. */
export function toScheduleIso(ms: number): string {
  return `${new Date(ms + OFFSET_MS).toISOString().slice(0, ISO_LOCAL_LENGTH)}${SCHEDULE_OFFSET}`;
}

/** Vietnamese label, e.g. `0:05 ngày 27/11`. */
export function scheduleLabel(ms: number): string {
  const local = new Date(ms + OFFSET_MS);
  const minutes = String(local.getUTCMinutes()).padStart(2, "0");
  return `${local.getUTCHours()}:${minutes} ngày ${local.getUTCDate()}/${local.getUTCMonth() + 1}`;
}

const floorToMinute = (ms: number) => Math.floor(ms / MS_PER_MINUTE) * MS_PER_MINUTE;

/** First candidate: `start_time` of the next Phnom Penh day, or the next interval mark from now (a mark equal to now counts). */
function firstCandidate(mode: ScheduleMode, nowMs: number, resolved: Resolved): number {
  const localNow = nowMs + OFFSET_MS;
  if (mode === ScheduleMode.NextDay) {
    const localMidnight = Math.floor(localNow / MS_PER_DAY) * MS_PER_DAY;
    return localMidnight + MS_PER_DAY + resolved.startMinute * MS_PER_MINUTE - OFFSET_MS;
  }
  return Math.ceil(localNow / resolved.intervalMs) * resolved.intervalMs - OFFSET_MS;
}

/**
 * Reserve one slot per (sku, fanpage). A candidate is taken when a `reserved`/`dry_run`/`used` row of any SKU or fanpage is
 * less than `interval_min` away (on one grid this is "same instant"); `released` rows free their slot. A `dry_run` row is
 * still the reserved slot of its pair (it posts for real once dry run is off).
 */
export function planSlots(input: PlanSlotsInput): PlanSlotsResult {
  const resolved = resolveSettings(input.settings);
  if (isFailure(resolved)) {
    return resolved;
  }
  const nowMs = parseTime(input.now, "now");
  if (isFailure(nowMs)) {
    return nowMs;
  }
  const fanpages = [...new Set(input.fanpages.map((fanpage) => fanpage.trim()).filter((fanpage) => fanpage !== ""))];
  if (fanpages.length === 0) {
    return fail("SCHEDULE_FANPAGES_EMPTY", `SKU ${input.sku} chưa có fanpage nào để xếp giờ đăng.`, "Ghi fanpage cho SKU trong product_info.txt rồi chạy lại.");
  }
  const planned = slotRunOf({ slot_at: "", sku: input.sku, fanpage: "", state: SlotState.Reserved, run_no: input.run_no, post: input.post, video_file: input.video_file });
  if (isFailure(planned)) {
    return planned;
  }
  const { ok: _planned, ...run } = planned;
  const taken: number[] = [];
  const reservedByFanpage = new Map<string, number>();
  for (const row of input.slots) {
    if (row.state === SlotState.Released) {
      continue;
    }
    const ms = parseTime(row.slot_at, "slot_at");
    if (isFailure(ms)) {
      return ms;
    }
    const rowRun = slotRunOf(row);
    if (isFailure(rowRun)) {
      return rowRun;
    }
    taken.push(ms);
    // A reserved slot holds its (sku, fanpage, run): another run of the SKU on that fanpage gets its own slot (LCH-2).
    const holdsPair = row.state === SlotState.Reserved || row.state === SlotState.DryRun;
    if (holdsPair && row.sku === input.sku && rowRun.run_no === run.run_no && !reservedByFanpage.has(row.fanpage)) {
      reservedByFanpage.set(row.fanpage, ms);
    }
  }
  const isTaken = (candidate: number) => taken.some((ms) => Math.abs(ms - candidate) < resolved.intervalMs);
  const slots: PlannedSlot[] = [];
  let candidate = firstCandidate(input.mode, nowMs, resolved);
  for (const fanpage of fanpages) {
    const existing = reservedByFanpage.get(fanpage);
    if (existing !== undefined) {
      slots.push({ sku: input.sku, fanpage, slot_at: toScheduleIso(existing), already_reserved: true, ...run });
      continue;
    }
    while (isTaken(candidate)) {
      candidate += resolved.intervalMs;
    }
    taken.push(candidate);
    slots.push({ sku: input.sku, fanpage, slot_at: toScheduleIso(candidate), already_reserved: false, ...run });
  }
  const parts = slots.map((slot) => `${slot.fanpage} lúc ${scheduleLabel(Date.parse(slot.slot_at))}${slot.already_reserved ? " (ô đã giữ từ trước)" : ""}`);
  return { ok: true, slots, message_vi: `SKU ${input.sku} (${MODE_LABELS[input.mode]}): ${parts.join("; ")}.` };
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The `reserved` slots launch_runner may post now. Catch-up keeps `interval_min` from the latest run (`used_at`, floored to
 * the minute so the seconds of a tick do not drift the queue; `slot_at` when a used row has no `used_at`). `dry_run` slots
 * count as runs while `dry_run` is on (never due again) and as `reserved` once the caller says `dry_run: false`.
 */
export function dueSlots(input: DueSlotsInput): DueSlotsResult {
  const resolved = resolveSettings(input.settings);
  if (isFailure(resolved)) {
    return resolved;
  }
  const nowMs = parseTime(input.now, "now");
  if (isFailure(nowMs)) {
    return nowMs;
  }
  const dryRun = input.dry_run ?? true;
  let previousRun: number | null = null;
  const queue: { row: ScheduleSlotRow; ms: number; run: SlotRun }[] = [];
  for (const row of input.slots) {
    const ran = row.state === SlotState.Used || (row.state === SlotState.DryRun && dryRun);
    const waiting = row.state === SlotState.Reserved || (row.state === SlotState.DryRun && !dryRun);
    if (ran) {
      const usedMs = parseTime(isBlank(row.used_at) ? row.slot_at : row.used_at, isBlank(row.used_at) ? "slot_at" : "used_at");
      if (isFailure(usedMs)) {
        return usedMs;
      }
      const anchor = floorToMinute(usedMs);
      previousRun = previousRun === null ? anchor : Math.max(previousRun, anchor);
    } else if (waiting) {
      const ms = parseTime(row.slot_at, "slot_at");
      if (isFailure(ms)) {
        return ms;
      }
      const slotRun = slotRunOf(row);
      if (isFailure(slotRun)) {
        return slotRun;
      }
      const { ok: _ok, ...run } = slotRun;
      queue.push({ row, ms, run });
    }
  }
  queue.sort((a, b) => a.ms - b.ms || compareText(a.row.sku, b.row.sku) || compareText(a.row.fanpage, b.row.fanpage));
  const nowFloor = floorToMinute(nowMs);
  const due: DueSlot[] = [];
  for (const { row, ms, run } of queue) {
    const runMs = Math.max(ms, nowFloor, previousRun === null ? ms : previousRun + resolved.intervalMs);
    if (runMs > nowMs) {
      return { ok: true, due, next_slot_at: toScheduleIso(runMs) };
    }
    const lateMinutes = Math.floor((runMs - ms) / MS_PER_MINUTE);
    const late = lateMinutes > LATE_GRACE_MIN;
    due.push({
      sku: row.sku,
      fanpage: row.fanpage,
      slot_at: toScheduleIso(ms),
      run_at: toScheduleIso(runMs),
      late_minutes: lateMinutes,
      late,
      warning_vi: late ? `Đăng bù SKU ${row.sku} lên ${row.fanpage}: ô ${scheduleLabel(ms)} trễ ${lateMinutes} phút (máy tắt hoặc bận lúc tới giờ).` : null,
      ...run,
    });
    previousRun = runMs;
  }
  return { ok: true, due, next_slot_at: null };
}
