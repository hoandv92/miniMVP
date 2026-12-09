/**
 * video_watch rules (VID-1, SCH-2, ADS-1; P5 Task 4, P6 Task 2): which SKUs a run looks at, the video choice buttons and the
 * camp schedule question (the post itself always goes out now). Pure; the workflow only gathers rows and calls the routes (decision 0008).
 */
import type { LogicIssue } from "./issue.js";
import { type ScheduleSettings, type ScheduleSlotRow, ScheduleMode, planSlots, scheduleLabel } from "./schedule.js";
import { formatPrice } from "./templates.js";

export const VideoWatchSource = { Schedule: "schedule", Command: "command" } as const;
export type VideoWatchSource = (typeof VideoWatchSource)[keyof typeof VideoWatchSource];

const STATUS_WAITING_VIDEO = "waiting_video";
const STATUS_READY = "ready";
/** `/video SKU` also re-asks a SKU whose schedule question was lost (expired). */
const COMMAND_STATUSES: readonly string[] = [STATUS_WAITING_VIDEO, STATUS_READY];
/** Approval stages that belong to this workflow (docs/contracts/data_tables.md). */
const VIDEO_STAGES: readonly string[] = ["video_choice", "schedule"];
/** Approval states that still wait for Bắp Đại Ca. */
const OPEN_STATES: readonly string[] = ["waiting", "awaiting_text"];
const MAX_BUTTON_LABEL = 40;
const ELLIPSIS = "…";

/** When the camp of run 01 starts (ADS-1, amend 2026-12-03): with the post, or from 0:05 of the next calendar day. */
export const CampSchedule = { Now: "now", Tomorrow: "tomorrow" } as const;
export type CampSchedule = (typeof CampSchedule)[keyof typeof CampSchedule];
/** Button choices of the camp question; `next` is the token the old schedule question used, so the workflow keeps it. */
export const CampChoice = { Now: "now", Next: "next" } as const;
const CAMP_SCHEDULE_BY_CHOICE: Readonly<Record<string, CampSchedule>> = {
  [CampChoice.Now]: CampSchedule.Now,
  [CampChoice.Next]: CampSchedule.Tomorrow,
  [CampSchedule.Tomorrow]: CampSchedule.Tomorrow,
};
export const CAMP_SCHEDULE_LABEL_VI: Readonly<Record<CampSchedule, string>> = { now: "Camp chạy ngay", tomorrow: "Camp 0:05 ngày mai" };

export interface WatchRow {
  sku?: string | null;
  status?: string | null;
}

export interface ApprovalRow {
  sku?: string | null;
  stage?: string | null;
  state?: string | null;
}

export interface VideoWatchTargetsInput {
  source: VideoWatchSource;
  /** The SKU of `/video SKU`; only for the command source. */
  sku?: string | null;
  rows: readonly WatchRow[];
  open_approvals: readonly ApprovalRow[];
}

export interface VideoWatchTargets {
  targets: string[];
  /** Answer to send for a `/video` that cannot run; null when there is nothing to say. */
  reply_vi: string | null;
}

const isOpen = (approval: ApprovalRow, sku: string) =>
  String(approval.sku ?? "").toUpperCase() === sku &&
  VIDEO_STAGES.includes(String(approval.stage ?? "")) &&
  OPEN_STATES.some((state) => String(approval.state ?? "").startsWith(state));

export function videoWatchTargets(input: VideoWatchTargetsInput): VideoWatchTargets {
  const hasOpen = (sku: string) => input.open_approvals.some((approval) => isOpen(approval, sku));
  if (input.source === VideoWatchSource.Schedule) {
    const targets = input.rows
      .filter((row) => row.status === STATUS_WAITING_VIDEO)
      .map((row) => String(row.sku ?? "").toUpperCase())
      .filter((sku) => sku !== "" && !hasOpen(sku));
    return { targets, reply_vi: null };
  }
  const sku = String(input.sku ?? "").trim().toUpperCase();
  const row = input.rows.find((candidate) => String(candidate.sku ?? "").toUpperCase() === sku);
  if (!row) {
    return { targets: [], reply_vi: `Không có SKU ${sku || "(trống)"}. Gõ /video kèm mã SKU, ví dụ /video GF393.` };
  }
  if (!COMMAND_STATUSES.includes(String(row.status ?? ""))) {
    return { targets: [], reply_vi: `SKU ${sku} đang ở trạng thái ${row.status || "không rõ"}, không phải bước chờ video.` };
  }
  if (hasOpen(sku)) {
    return { targets: [], reply_vi: `SKU ${sku} đang chờ Bắp Đại Ca trả lời câu hỏi video hoặc giờ đăng trên Telegram.` };
  }
  return { targets: [sku], reply_vi: null };
}

export interface ChoiceButton {
  label: string;
  choice: string;
}

/** Buttons `v1`…`vN` for several videos in `video\` (the caller keeps at most VIDEO_CHOICE_MAX). */
export function videoChoiceButtons(files: readonly { name: string }[]): ChoiceButton[] {
  return files.map((file, index) => {
    const label = `${index + 1}. ${file.name}`;
    return { label: label.length > MAX_BUTTON_LABEL ? `${label.slice(0, MAX_BUTTON_LABEL - 1)}${ELLIPSIS}` : label, choice: `v${index + 1}` };
  });
}

export interface ScheduleChoiceInput {
  sku: string;
  name?: string | null;
  fanpages: readonly string[];
  video_name: string;
  /** `sell_price_usd` (the price in the /SKU template). */
  price: unknown;
  now: string;
  slots: readonly ScheduleSlotRow[];
  settings?: ScheduleSettings;
}

export type ScheduleChoiceResult = { ok: true; text_vi: string; buttons: ChoiceButton[] } | { ok: false; error: LogicIssue };

/** The camp schedule question, with the time the post itself will go out (always now, SCH-2; nothing is reserved here). */
export function scheduleChoice(input: ScheduleChoiceInput): ScheduleChoiceResult {
  const now = planSlots({ mode: ScheduleMode.Now, sku: input.sku, fanpages: input.fanpages, now: input.now, slots: input.slots, settings: input.settings });
  if (!now.ok) return now;
  const times = (slots: readonly { fanpage: string; slot_at: string }[]) => slots.map((slot) => `${scheduleLabel(Date.parse(slot.slot_at))} (${slot.fanpage})`).join(", ");
  const lines = [
    `🎬 SKU ${input.sku}${input.name ? ` · ${input.name}` : ""}`,
    `Fanpage: ${input.fanpages.join(", ")}`,
    `Video: ${input.video_name}`,
    `Giá trong mẫu /SKU: ${formatPrice(input.price) ?? "chưa có"}`,
    "",
    `Bài đăng ngay: ${times(now.slots)}`,
    "",
    "Chọn lịch camp:",
  ];
  return {
    ok: true,
    text_vi: lines.join("\n"),
    buttons: [
      { label: CAMP_SCHEDULE_LABEL_VI.now, choice: CampChoice.Now },
      { label: CAMP_SCHEDULE_LABEL_VI.tomorrow, choice: CampChoice.Next },
    ],
  };
}

export type CampScheduleResult = { ok: true; camp_schedule: CampSchedule; label_vi: string } | { ok: false; error: LogicIssue };

/** The camp schedule of a button choice (`now`, `next`); anything else is refused, never guessed. */
export function campScheduleOfChoice(choice: unknown): CampScheduleResult {
  const key = String(choice ?? "").trim().toLowerCase();
  const schedule = CAMP_SCHEDULE_BY_CHOICE[key];
  if (!schedule) {
    return {
      ok: false,
      error: { code: "CAMP_SCHEDULE_INVALID", message_vi: `Lịch camp "${key}" không có.`, action_vi: `Bấm ${CAMP_SCHEDULE_LABEL_VI.now} hoặc ${CAMP_SCHEDULE_LABEL_VI.tomorrow}.` },
    };
  }
  return { ok: true, camp_schedule: schedule, label_vi: CAMP_SCHEDULE_LABEL_VI[schedule] };
}
