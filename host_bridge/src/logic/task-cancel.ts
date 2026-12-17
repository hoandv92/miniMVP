/**
 * Task cancel (KQT, spec 2026-12-16-sku-verdict-independent-tasks section 2.4 and 5): `/cancel SKU type NN [confirm]`.
 * Pure: from the SKU's `tasks`, `approvals`, `schedule_slots` rows and the `launch_lock` setting, what Huỷ hẳn writes or why it
 * is refused. telegram_poller writes it: a task whose review is still open goes the existing Huỷ hẳn path of that review
 * (`/logic/approval-cancel`, same `approval_id`); any other task is closed here (task_track changes, slots released, run 01 of
 * the default flow stops `skus.status`). Posts already up and camps already made are never undone.
 */
import { type ApprovalRow, OPEN_APPROVAL_STATE, approvalRun } from "./approvals.js";
import { CAMP_TASK_STEP } from "./camp.js";
import { lockHeld } from "./launch.js";
import { MenuAction, type PromptMessage, encodeMenuCallback } from "./menu.js";
import { type ScheduleSlotRow, SlotKind, SlotState, slotKindOf, slotRunOf } from "./schedule.js";
import { localResumeUrl } from "./telegram-callback.js";
import {
  DEFAULT_FLOW_RUN,
  DEFAULT_FLOW_STEP_TYPE,
  RUN_MAX,
  RUN_MIN,
  SKU_STATUS_CANCELLED,
  TASK_TYPES,
  TYPE_LABEL_VI,
  TaskStatus,
  type TaskRow,
  TaskType,
  laneTasks,
  latestTask,
  runOf,
  statusLabel,
} from "./tasks.js";

/** The hidden word after `/cancel SKU type NN` once Huỷ hẳn was pressed (or typed): only then does anything change. */
export const CANCEL_CONFIRM_TOKEN = "confirm";

/** Why a `/cancel` changes nothing (`reason` of the `cancel_refused` reply). */
export const CancelRefusal = {
  BadSyntax: "bad_syntax",
  UnknownTask: "unknown_task",
  Done: "done",
  Cancelled: "cancelled",
  Posting: "posting",
} as const;
export type CancelRefusal = (typeof CancelRefusal)[keyof typeof CancelRefusal];

/**
 * Questions of the default flow's post run 01 that have no Huỷ button (video_watch: which video, which schedule). Cancelling
 * post 01 closes them so a late press cannot schedule a cancelled run ("Đã xử lý" instead).
 */
const POST_RUN_01_STAGES: readonly string[] = ["video_choice", "schedule"];
/** Types that go out through launch_runner (slot kind = task type). */
const SLOT_TYPES: Readonly<Partial<Record<TaskType, SlotKind>>> = { [TaskType.Post]: SlotKind.Post, [TaskType.Ads]: SlotKind.Ads };
/** A post task at this step has posted on at least one fanpage (run 01: the 2nd fanpage waits after a real post). */
const POST_STEP_POSTED = "launching";
/** Types whose running work (Flow, Gemini) finishes after a cancel without asking for a review (Task 9). */
const IN_FLIGHT_TYPES: readonly TaskType[] = [TaskType.Images, TaskType.Write];
const RUN_ARG_PATTERN = /^\d{1,2}$/;
const RUN_WIDTH = 2;
const SKU_STATUS_BLOCKED = "blocked";
const UNKNOWN_STEP_VI = "không rõ";

export interface TaskCancelInput {
  /** Text after `/cancel`: `SKU type NN [confirm]`. */
  arg: string;
  pattern: RegExp;
  sku_row?: { status?: string | null; status_before_block?: string | null; [column: string]: unknown } | null;
  task_rows: readonly TaskRow[];
  approval_rows: readonly ApprovalRow[];
  /** `schedule_slots` rows (with `id`) of the SKU. */
  slot_rows: readonly Record<string, unknown>[];
  /** `settings.launch_lock` as written (`<execution_id>|<ISO lease end>`). */
  launch_lock?: unknown;
  /** `settings.meta_dry_run` as written; only `false` makes a `dry_run` slot due again. */
  meta_dry_run?: unknown;
  now: string;
}

type SlotId = number | string;

export interface CancelTaskSkuUpdate {
  expect_status: string;
  status: typeof SKU_STATUS_CANCELLED;
  last_error: string;
}

export type TaskCancelResult =
  | { kind: "messages"; messages: PromptMessage[] }
  | {
      kind: "cancel_approval";
      sku: string;
      approval_id: string;
      stage: string;
      /** In-container resume url (as /logic/route-callback answers it); null when the stored one is malformed. */
      resume_url: string | null;
      /** `telegram_message_id` of the review, to replace its buttons with the notice; null when unknown. */
      message_id: number | string | null;
      type: TaskType;
      run_no: number;
      release_slot_ids: SlotId[];
    }
  | {
      kind: "cancel_task";
      sku: string;
      task_id: string;
      type: TaskType;
      run_no: number;
      changes: { type: TaskType; run_no: number; status: typeof TaskStatus.Cancelled; step: string; last_error: string }[];
      release_slot_ids: SlotId[];
      close_approval_ids: string[];
      sku_update: CancelTaskSkuUpdate | null;
      text_vi: string;
    }
  | { kind: "refused"; reason: CancelRefusal; text_vi: string };

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const pad = (run: number): string => String(run).padStart(RUN_WIDTH, "0");
const capitalize = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);
const labelOf = (type: TaskType, run: number): string => `${TYPE_LABEL_VI[type]} ${pad(run)}`;
const usage = (sku: string): string => `Dùng: /cancel ${sku} <${TASK_TYPES.join("|")}> <NN>`;
const refused = (reason: CancelRefusal, text_vi: string): TaskCancelResult => ({ kind: "refused", reason, text_vi });
const isFinished = (status: string): boolean => status === TaskStatus.Done || status === TaskStatus.Cancelled;

/** Every unfinished task of the SKU as the command that cancels it, in type then run order. */
function unfinishedList(sku: string, rows: readonly TaskRow[]): string {
  const lines = TASK_TYPES.flatMap((type) =>
    laneTasks(rows, sku, type)
      .filter((row) => !isFinished(text(row.status).toLowerCase()) && runOf(row) !== null)
      .sort((a, b) => (runOf(a) ?? 0) - (runOf(b) ?? 0))
      .map((row) => `/cancel ${sku} ${type} ${pad(runOf(row) ?? 0)} (${statusLabel(text(row.status).toLowerCase())})`),
  );
  return lines.length > 0 ? [`Task chưa xong của ${sku}:`, ...lines].join("\n") : `${sku} không có task nào chưa xong.`;
}

interface OwnSlot {
  id: unknown;
  state: string;
  ms: number;
}

/** Slots of exactly this run (sku, kind = type, run); rows of an unknown kind or run are never ours. */
function ownSlots(rows: readonly Record<string, unknown>[], sku: string, kind: SlotKind, run: number): OwnSlot[] {
  return (rows as unknown as readonly ScheduleSlotRow[]).flatMap((row) => {
    const rowRun = slotRunOf(row);
    const same = text(row.sku).toUpperCase() === sku && slotKindOf(row) === kind && rowRun.ok && rowRun.run_no === run;
    return same ? [{ id: (row as { id?: unknown }).id, state: text(row.state), ms: Date.parse(text(row.slot_at)) }] : [];
  });
}

const slotIds = (slots: readonly OwnSlot[]): SlotId[] =>
  slots.filter((slot) => slot.state === SlotState.Reserved).flatMap((slot) => (typeof slot.id === "number" || (typeof slot.id === "string" && slot.id !== "") ? [slot.id] : []));

/**
 * "Đang đăng thật": launch_runner holds the lock and this run has a slot it may be posting now (reserved, or dry-run once dry
 * run is off) whose time has come. An unreadable time counts as come: never cancel under a run that might be posting.
 */
function postingNow(input: TaskCancelInput, slots: readonly OwnSlot[]): boolean {
  const nowMs = Date.parse(input.now);
  const dryRunOn = text(input.meta_dry_run).toLowerCase() !== "false";
  const due = slots.some(
    (slot) => (slot.state === SlotState.Reserved || (slot.state === SlotState.DryRun && !dryRunOn)) && (Number.isNaN(nowMs) || Number.isNaN(slot.ms) || slot.ms <= nowMs),
  );
  return due && lockHeld(input.launch_lock, "", Number.isNaN(nowMs) ? Number.NEGATIVE_INFINITY : nowMs);
}

/** The newest open review whose stage is exactly this task (approvalRun); null when none. */
function openReview(rows: readonly ApprovalRow[], sku: string, type: TaskType, run: number): ApprovalRow | null {
  const [newest] = rows
    .filter((row) => text(row.sku).toUpperCase() === sku && OPEN_APPROVAL_STATE.test(text(row.state)) && text(row.approval_id) !== "")
    .filter((row) => {
      const owner = approvalRun(text(row.stage));
      return owner !== null && owner.type === type && owner.run_no === run;
    })
    .sort((a, b) => text(b.created_at).localeCompare(text(a.created_at)));
  return newest ?? null;
}

/** Open questions of post 01 without a Huỷ path (video_watch), closed with the task. */
function otherOpenQuestions(rows: readonly ApprovalRow[], sku: string, type: TaskType, run: number): string[] {
  if (type !== TaskType.Post || run !== DEFAULT_FLOW_RUN) {
    return [];
  }
  return rows
    .filter((row) => text(row.sku).toUpperCase() === sku && POST_RUN_01_STAGES.includes(text(row.stage)) && OPEN_APPROVAL_STATE.test(text(row.state)))
    .map((row) => text(row.approval_id))
    .filter((id) => id !== "");
}

/**
 * Run 01 of the default flow stops the main flow while the SKU is still at a step of this task's type (DEFAULT_FLOW_STEP_TYPE),
 * or blocked at one (`status_before_block`): otherwise /retry of the SKU would start the cancelled task again.
 */
function skuUpdate(input: TaskCancelInput, sku: string, type: TaskType, run: number): CancelTaskSkuUpdate | null {
  const status = text(input.sku_row?.status);
  const step = status === SKU_STATUS_BLOCKED ? text(input.sku_row?.status_before_block) : status;
  if (run !== DEFAULT_FLOW_RUN || !input.sku_row || DEFAULT_FLOW_STEP_TYPE[step] !== type) {
    return null;
  }
  return {
    expect_status: status,
    status: SKU_STATUS_CANCELLED,
    last_error: `Bắp Đại Ca huỷ luồng chính ở bước ${step} bằng /cancel (KQT). Làm tiếp bằng /images ${sku}, /write ${sku}, /post ${sku}.`,
  };
}

/** What already went out and stays: a real post (a used slot, or step launching) or a camp (a used slot, or a Meta step). */
function wentOut(type: TaskType, step: string, slots: readonly OwnSlot[]): string | null {
  const used = slots.some((slot) => slot.state === SlotState.Used);
  if (type === TaskType.Post && (used || step === POST_STEP_POSTED)) {
    return "Bài đã đăng của lượt này vẫn giữ nguyên trên fanpage (không gỡ).";
  }
  if (type === TaskType.Ads && (used || (step !== "" && step !== CAMP_TASK_STEP))) {
    return "Camp, nhóm, quảng cáo đã tạo trên Meta (nếu có) vẫn giữ nguyên (không tắt, không xoá).";
  }
  return null;
}

export interface TaskAliveInput {
  sku: string;
  type: TaskType | string;
  /** Absent or null: run 01 of the default flow (post 01 has no `post_run`). */
  run_no?: number | null;
  /** The SKU's `tasks` rows, read just before the check. */
  rows: readonly TaskRow[];
}

/**
 * KQT-11 (`POST /logic/task-alive`): a task cancelled while its images or post were being made asks for no review and writes no
 * task or SKU status any more. Only a `cancelled` task is dead; a task without a row (an old SKU) is alive, as before KQT.
 */
export function taskAlive(input: TaskAliveInput): { alive: boolean } {
  const type = text(input.type).toLowerCase() as TaskType;
  const task = latestTask(input.rows, input.sku, type, input.run_no ?? DEFAULT_FLOW_RUN);
  return { alive: text(task?.status).toLowerCase() !== TaskStatus.Cancelled };
}

export function planTaskCancel(input: TaskCancelInput): TaskCancelResult {
  const parts = input.arg.split(/\s+/).filter((part) => part !== "");
  const [rawSku = "", rawType = "", rawRun = "", rawConfirm, ...rest] = parts;
  const sku = rawSku.toUpperCase();
  if (!input.pattern.test(sku)) {
    return refused(CancelRefusal.BadSyntax, usage("A0123"));
  }
  const type = rawType.toLowerCase();
  const run = RUN_ARG_PATTERN.test(rawRun) ? Number(rawRun) : Number.NaN;
  const confirmOk = rawConfirm === undefined || rawConfirm.toLowerCase() === CANCEL_CONFIRM_TOKEN;
  if (!(TASK_TYPES as readonly string[]).includes(type) || !(run >= RUN_MIN && run <= RUN_MAX) || !confirmOk || rest.length > 0) {
    return refused(CancelRefusal.BadSyntax, [usage(sku), unfinishedList(sku, input.task_rows)].join("\n"));
  }
  const taskType = type as TaskType;
  const confirmed = rawConfirm !== undefined;
  const label = labelOf(taskType, run);
  const task = latestTask(input.task_rows, sku, taskType, run);
  if (!task) {
    return refused(CancelRefusal.UnknownTask, [`Không có task ${label} của ${sku}.`, usage(sku), unfinishedList(sku, input.task_rows)].join("\n"));
  }
  const status = text(task.status).toLowerCase();
  const step = text(task.step);
  if (status === TaskStatus.Done) {
    return refused(CancelRefusal.Done, `${capitalize(label)} của ${sku} đã xong: không huỷ được, không đổi gì.`);
  }
  const slotKind = SLOT_TYPES[taskType];
  const slots = slotKind ? ownSlots(input.slot_rows, sku, slotKind, run) : [];
  if (slotKind && postingNow(input, slots)) {
    return refused(CancelRefusal.Posting, `⏳ ${capitalize(label)} của ${sku} đang đăng thật (launch_runner đang chạy ô đã tới giờ của lượt này): chờ xong rồi huỷ, gõ lại /cancel ${sku} ${taskType} ${pad(run)}.`);
  }
  const review = openReview(input.approval_rows, sku, taskType, run);
  const release = slotIds(slots);
  const closeIds = otherOpenQuestions(input.approval_rows, sku, taskType, run);
  const update = skuUpdate(input, sku, taskType, run);
  const alreadyCancelled = status === TaskStatus.Cancelled;
  if (alreadyCancelled && !review && release.length === 0 && closeIds.length === 0 && !update) {
    return refused(CancelRefusal.Cancelled, `${capitalize(label)} của ${sku} đã huỷ từ trước: không còn gì để làm.`);
  }
  if (!confirmed) {
    const effect = alreadyCancelled
      ? "Task đã huỷ nhưng còn phần dở (lượt duyệt, ô giờ hoặc luồng chính): Huỷ hẳn làm nốt."
      : `Huỷ hẳn: đóng task (đang ${statusLabel(status)}, bước ${step || UNKNOWN_STEP_VI}), không làm bước sau.`;
    return {
      kind: "messages",
      messages: [
        {
          text: [`Chắc chắn huỷ ${label} của ${sku}?`, effect, "Quay lại: không đổi gì."].join("\n"),
          buttons: [
            [
              { text: "Huỷ hẳn", callback_data: encodeMenuCallback(MenuAction.CANCEL_YES, taskType, sku, pad(run)) },
              { text: "Quay lại", callback_data: encodeMenuCallback(MenuAction.CANCEL_NO) },
            ],
          ],
        },
      ],
    };
  }
  if (review) {
    const messageId = review.telegram_message_id;
    return {
      kind: "cancel_approval",
      sku,
      approval_id: text(review.approval_id),
      stage: text(review.stage),
      resume_url: localResumeUrl(review.resume_url),
      message_id: typeof messageId === "number" || (typeof messageId === "string" && messageId !== "") ? messageId : null,
      type: taskType,
      run_no: run,
      release_slot_ids: release,
    };
  }
  const lines = [
    alreadyCancelled
      ? `🛑 ${capitalize(label)} của ${sku} đã huỷ từ trước: làm nốt phần còn dở.`
      : `🛑 Đã huỷ ${label} của ${sku}: task đóng hẳn, không làm thêm vòng, không làm bước sau.`,
  ];
  if (release.length > 0) lines.push(`Nhả ${release.length} ô giờ đã giữ của lượt này: không đăng, không tạo camp từ các ô đó.`);
  if (closeIds.length > 0) lines.push("Câu hỏi video / lịch đăng đang chờ của lượt này đã đóng.");
  if (update) lines.push(`Luồng chính của ${sku} dừng ở bước ${step || update.expect_status}. Muốn làm tiếp: /images ${sku}, /write ${sku}, /post ${sku}.`);
  if (!alreadyCancelled && status === TaskStatus.Running && IN_FLIGHT_TYPES.includes(taskType)) {
    lines.push("Việc đang gửi dở (Flow, Gemini) chạy nốt nhưng không tạo lượt duyệt mới.");
  }
  const left = wentOut(taskType, step, slots);
  if (left) lines.push(left);
  return {
    kind: "cancel_task",
    sku,
    task_id: text(task.task_id),
    type: taskType,
    run_no: run,
    changes: [{ type: taskType, run_no: run, status: TaskStatus.Cancelled, step, last_error: `Bắp Đại Ca huỷ bằng /cancel ở bước ${step || UNKNOWN_STEP_VI}.` }],
    release_slot_ids: release,
    close_approval_ids: closeIds,
    sku_update: update,
    text_vi: lines.join("\n"),
  };
}
