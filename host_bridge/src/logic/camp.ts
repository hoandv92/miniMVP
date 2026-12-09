/**
 * Camp of run 01 and camp slots in launch_runner (ADS-1, P6 Task 12; docs/contracts/launch_meta_pancake.md "Ô bài" step 4 and
 * "Ô camp"). Pure: `now` and every row are passed in; launch_runner only reshapes and writes what these rules return.
 * - campAfterPost: after the post of run 01 on one fanpage (real or dry run), the ads task of that fanpage and its camp slot.
 * - campPostRef: the post a camp slot advertises, from the ads task input checked against post_history.
 * - campFinish: what the camp slot becomes once meta_ads finished, and the catch-up warning of a late camp.
 * Each fanpage of run 01 gets its own ads task (spec ADS-1 "mỗi fanpage của lượt một task"): `NN` counts per SKU, so the first
 * fanpage gets ads 01, the next ones the next runs, queued behind the running one in the SKU's ads lane.
 */
import type { LogicIssue } from "./issue.js";
import { DRY_RUN_EXTERNAL_ID } from "./outbound.js";
import { type ScheduleSlotRow, ScheduleMode, SlotKind, SlotState, planSlots, scheduleLabel, slotKindOf, slotRunOf } from "./schedule.js";
import { type TaskChange, type TaskRow, TaskStatus, TaskType, checkSku, holdsLane, laneTasks, latestTask, runOf, startTask, taskId } from "./tasks.js";
import { CAMP_SCHEDULE_LABEL_VI, CampSchedule } from "./video-watch.js";

/** Run 01 of the default flow: the only post run whose finish opens a camp (ADS-2: `/post` NN >= 02 never does). */
export const CAMP_POST_RUN = 1;
/** Post number written on every camp slot (run 01's camp and /ads alike: the slot's run is the ads task NN, not a post run). */
export const CAMP_SLOT_POST = 1;
/** Step of an ads task waiting for its camp slot (same word as the post task's step). */
export const CAMP_TASK_STEP = "scheduled";
/** Post reference of a camp whose post was only dry-run: adPlan accepts it in a dry run only (story `<PAGE_ID>_DRY_RUN`). */
export const DRY_RUN_POST_REF = DRY_RUN_EXTERNAL_ID;
/** What campAfterPost does: nothing, a new ads task, the dry-run task of the fanpage reopened, or only its post id added. */
export const CampAction = { None: "none", Open: "open", Reopen: "reopen", Update: "update" } as const;
export type CampAction = (typeof CampAction)[keyof typeof CampAction];

const RUN_WIDTH = 2;
const DIGITS = /^\d+$/;
const STORY_ID = /^\d+_\d+$/;
/** Statuses of an ads task whose camp has not run yet: a real post then only adds its id. */
const OPEN_STATUSES: readonly string[] = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting];

type Settings = Readonly<Record<string, unknown>>;
type Failure = { ok: false; sku: string | null; task_id?: string; error: LogicIssue };

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const pad = (run: number): string => String(run).padStart(RUN_WIDTH, "0");
const fail = (sku: string | null, code: string, message_vi: string, action_vi: string, task_id?: string): Failure => ({
  ok: false,
  sku,
  ...(task_id ? { task_id } : {}),
  error: { code, message_vi, action_vi },
});

function inputOf(row: TaskRow | null): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text(row?.input) || "{}");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export interface CampSlotRow extends ScheduleSlotRow {
  id?: unknown;
  [column: string]: unknown;
}

/** The camp slot row launch_runner inserts into `schedule_slots`. */
export interface CampSlotInsert {
  sku: string;
  fanpage: string;
  kind: typeof SlotKind.Ads;
  slot_at: string;
  state: typeof SlotState.Reserved;
  run_no: number;
  post: number;
  video_file: string;
}

export interface CampAfterPostInput {
  sku: string;
  fanpage: string;
  /** Post run of the slot just posted; absent = 01. */
  run_no?: number | null;
  /** The post run was a dry run (`launch-target` dry_run). */
  dry_run: boolean;
  now: string;
  /** `skus.schedule_mode`: the camp choice of run 01 (`now` | `tomorrow`); anything else is not a usable choice. */
  schedule_mode?: string | null;
  /** Post id of the real post (post_history); blank for a dry run. */
  post_id?: string | null;
  /** Video of the post (ad set and ad names). */
  video_file?: string | null;
  settings?: Settings | null;
  /** Every `schedule_slots` row (the camp queue is shared by every SKU and fanpage). */
  slots: readonly CampSlotRow[];
  /** The SKU's `tasks` rows. */
  tasks: readonly TaskRow[];
  sku_pattern?: string | null;
}

export type CampAfterPostResult =
  | {
      ok: true;
      action: CampAction;
      task_id: string | null;
      run_no: number | null;
      /** For task_track (`changes`): the ads task row to insert or update. */
      changes: TaskChange[];
      /** The camp slot to insert, null when none is needed (none, or the reserved slot is kept). */
      slot: CampSlotInsert | null;
      /** `id`s of the task's `dry_run` camp slots to set `released` (a new slot follows the choice for the real camp). */
      release_slot_ids: unknown[];
      camp_schedule: CampSchedule | null;
      notice_vi: string | null;
    }
  | Failure;

const NOTHING = { ok: true as const, action: CampAction.None, task_id: null, run_no: null, changes: [], slot: null, release_slot_ids: [], camp_schedule: null, notice_vi: null };

/** `now` → Camp chạy ngay; `tomorrow` → 0:05 of the next day. Anything else (blank, the old post value `next_day`) never spends at once. */
function scheduleOf(sku: string, raw: unknown): { schedule: CampSchedule; mode: ScheduleMode; warning_vi: string | null } {
  const value = text(raw).toLowerCase();
  if (value === CampSchedule.Now) return { schedule: CampSchedule.Now, mode: ScheduleMode.Now, warning_vi: null };
  if (value === CampSchedule.Tomorrow) return { schedule: CampSchedule.Tomorrow, mode: ScheduleMode.NextDay, warning_vi: null };
  return {
    schedule: CampSchedule.Tomorrow,
    mode: ScheduleMode.NextDay,
    warning_vi: `⚠️ SKU ${sku} không có lựa chọn lịch camp dùng được (schedule_mode = "${text(raw)}"): xếp "${CAMP_SCHEDULE_LABEL_VI.tomorrow}" để không tiêu tiền ngay. Không muốn camp chạy thì gõ /pause trước giờ đó.`,
  };
}

/** Ads task of run 01 on this fanpage (input `{fanpage, post_run: 1}`), the highest run when there are several. */
function runOneTask(tasks: readonly TaskRow[], sku: string, fanpage: string): TaskRow | null {
  const own = laneTasks(tasks, sku, TaskType.Ads).filter((row) => {
    const input = inputOf(row);
    return text(input.fanpage).toLowerCase() === fanpage.toLowerCase() && Number(input.post_run) === CAMP_POST_RUN;
  });
  own.sort((a, b) => (runOf(b) ?? 0) - (runOf(a) ?? 0));
  return own[0] ?? null;
}

/** Camp slots (not released) of (sku, fanpage, ads run). */
function campSlotsOf(slots: readonly CampSlotRow[], sku: string, fanpage: string, run: number): CampSlotRow[] {
  return slots.filter((slot) => {
    if (slot.state === SlotState.Released || text(slot.sku).toUpperCase() !== sku || text(slot.fanpage).toLowerCase() !== fanpage.toLowerCase()) return false;
    const read = slotRunOf(slot);
    return slotKindOf(slot) === SlotKind.Ads && read.ok && read.run_no === run;
  });
}

/**
 * After the post of run 01 on one fanpage: the ads task of that fanpage and its camp slot (ADS-1, contract "Ô bài" step 4).
 * - Run NN >= 02: nothing (ADS-2, only `/ads` opens camps for them).
 * - No ads task of run 01 on the fanpage yet: a new one (next ads run of the SKU; queued when the ads lane is busy) and a camp
 *   slot per `skus.schedule_mode` (dry run too: the camp then runs as a dry run).
 * - It exists: a dry run or a repeat changes nothing; a cancelled task stays cancelled; a camp already run for real stays.
 *   A real post after a dry run gives the task its post id: a task still waiting for its reserved slot keeps it; otherwise
 *   (done after a dry-run camp, blocked without a real post) the task is reopened, its `dry_run` slots released and a new
 *   slot reserved per the choice (a reserved slot is kept).
 */
export function campAfterPost(input: CampAfterPostInput): CampAfterPostResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return { ok: false, sku: null, error: sku.error };
  const fanpage = text(input.fanpage).toLowerCase();
  if ((input.run_no ?? CAMP_POST_RUN) !== CAMP_POST_RUN) return NOTHING;
  const postId = text(input.post_id);
  if (!input.dry_run && postId === "") {
    return fail(sku, "CAMP_POST_ID_MISSING", `Bài thật của ${sku} trên ${fanpage} không có mã bài: không giữ ô camp.`, `Gõ /retry ${sku} để tìm lại mã bài; camp được giữ sau đó.`);
  }
  const video = text(input.video_file);
  if (video === "") {
    return fail(sku, "CAMP_VIDEO_MISSING", `Bài của ${sku} trên ${fanpage} không ghi video: không đặt được tên nhóm quảng cáo, không giữ ô camp.`, `Gõ /ads ${sku} để tạo quảng cáo cho bài đó.`);
  }
  const { schedule, mode, warning_vi } = scheduleOf(sku, input.schedule_mode);
  const existing = runOneTask(input.tasks, sku, fanpage);
  const taskInput = (base: Record<string, unknown>) => ({ ...base, fanpage, post_run: CAMP_POST_RUN, post_id: postId, video, camp_schedule: schedule });
  const plan = (run: number, slots: readonly CampSlotRow[]) =>
    planSlots({ mode, kind: SlotKind.Ads, sku, fanpages: [fanpage], now: input.now, slots, settings: input.settings ?? {}, run_no: run, post: CAMP_SLOT_POST, video_file: video });
  const insertOf = (slotAt: string, run: number): CampSlotInsert => ({ sku, fanpage, kind: SlotKind.Ads, slot_at: slotAt, state: SlotState.Reserved, run_no: run, post: CAMP_SLOT_POST, video_file: video });
  const lines = (head: string, slotAt: string, queued: boolean) =>
    [head, `${CAMP_SCHEDULE_LABEL_VI[schedule]}: ô camp ${scheduleLabel(Date.parse(slotAt))}.${queued ? " Task xếp hàng sau quảng cáo đang chạy của SKU." : ""}`, ...(warning_vi ? [warning_vi] : [])].join("\n");

  if (!existing) {
    const started = startTask({ sku, type: TaskType.Ads, rows: input.tasks, now: input.now, sku_pattern: input.sku_pattern, input: taskInput({}) });
    if (!started.ok) return { ok: false, sku, error: started.error };
    const run = started.task.run_no;
    const planned = plan(run, input.slots);
    if (!planned.ok) return { ok: false, sku, error: planned.error };
    const slot = planned.slots[0];
    if (!slot) return NOTHING;
    const id = taskId(sku, TaskType.Ads, run);
    return {
      ok: true,
      action: CampAction.Open,
      task_id: id,
      run_no: run,
      changes: [{ type: TaskType.Ads, run_no: run, status: started.task.status, step: CAMP_TASK_STEP, input: taskInput({}) }],
      slot: slot.already_reserved ? null : insertOf(slot.slot_at, run),
      release_slot_ids: [],
      camp_schedule: schedule,
      notice_vi: lines(`📣 Mở quảng cáo ${pad(run)} của ${sku} trên ${fanpage}.`, slot.slot_at, started.queued),
    };
  }

  const run = runOf(existing) ?? CAMP_POST_RUN;
  const status = text(existing.status).toLowerCase();
  const own = campSlotsOf(input.slots, sku, fanpage, run);
  if (input.dry_run || status === TaskStatus.Cancelled || own.some((slot) => slot.state === SlotState.Used)) return NOTHING;
  const id = taskId(sku, TaskType.Ads, run);
  const reserved = own.find((slot) => slot.state === SlotState.Reserved);
  const nextInput = taskInput(inputOf(existing));
  if (OPEN_STATUSES.includes(status) && reserved) {
    return {
      ok: true,
      action: CampAction.Update,
      task_id: id,
      run_no: run,
      changes: [{ type: TaskType.Ads, run_no: run, status, step: text(existing.step) || CAMP_TASK_STEP, input: nextInput }],
      slot: null,
      release_slot_ids: [],
      camp_schedule: schedule,
      notice_vi: `📣 Quảng cáo ${pad(run)} của ${sku} trên ${fanpage} dùng bài thật vừa lên; ô camp giữ nguyên lúc ${scheduleLabel(Date.parse(reserved.slot_at))}.`,
    };
  }
  const busy = laneTasks(input.tasks, sku, TaskType.Ads).some((row) => runOf(row) !== run && holdsLane(row));
  const released = own.filter((slot) => slot.state === SlotState.DryRun);
  const releasedIds = released.map((slot) => slot.id);
  let slotAt: string;
  let insert: CampSlotInsert | null = null;
  if (reserved) {
    slotAt = reserved.slot_at;
  } else {
    const planned = plan(
      run,
      input.slots.filter((slot) => !released.includes(slot)),
    );
    if (!planned.ok) return { ok: false, sku, error: planned.error };
    const slot = planned.slots[0];
    if (!slot) return NOTHING;
    slotAt = slot.slot_at;
    insert = slot.already_reserved ? null : insertOf(slot.slot_at, run);
  }
  return {
    ok: true,
    action: CampAction.Reopen,
    task_id: id,
    run_no: run,
    changes: [{ type: TaskType.Ads, run_no: run, status: busy ? TaskStatus.Queued : TaskStatus.Running, step: CAMP_TASK_STEP, input: nextInput }],
    slot: insert,
    release_slot_ids: releasedIds,
    camp_schedule: schedule,
    notice_vi: lines(`📣 Bài thật của ${sku} trên ${fanpage} đã lên: mở lại quảng cáo ${pad(run)} (lần chạy thử trước không tạo gì trên Meta).`, slotAt, busy),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// camp-post-ref: the post of a camp slot

export interface CampHistoryRow {
  sku?: string | null;
  fanpage?: string | null;
  post_id?: string | null;
  [column: string]: unknown;
}

export interface CampPostRefInput {
  sku: string;
  fanpage: string;
  /** Run of the camp slot = task `ads` NN. */
  run_no: number;
  /** `launch-target` dry_run (meta_ads decides its own dry run from the same setting). */
  dry_run: boolean;
  tasks: readonly TaskRow[];
  /** `post_history` rows of the SKU. */
  history: readonly CampHistoryRow[];
  sku_pattern?: string | null;
}

export type CampPostRefResult = { ok: true; task_id: string; post_id: string | null; video_id: string | null } | Failure;

/**
 * The meta_ads input of a camp slot: the post id the ads task holds, found in post_history for that SKU and fanpage. An id
 * with `_` (`<PAGE_ID>_<POST_ID>`) goes as `post_id`, a digits-only id (Reel or video, P5) as `video_id`. A real run with no
 * post id, or one post_history does not hold, blocks the ads task: no other post is ever picked. A dry run without a real post
 * uses the DRY_RUN marker (adPlan writes it only to the dry-run file).
 */
export function campPostRef(input: CampPostRefInput): CampPostRefResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return { ok: false, sku: null, error: sku.error };
  const fanpage = text(input.fanpage).toLowerCase();
  const id = taskId(sku, TaskType.Ads, input.run_no);
  const label = `quảng cáo ${pad(input.run_no)} của ${sku} trên ${fanpage}`;
  const task = latestTask(input.tasks, sku, TaskType.Ads, input.run_no);
  if (!task) {
    return fail(sku, "CAMP_TASK_MISSING", `Ô camp của ${label} không có task ${id} trong bảng tasks.`, `Gõ /ads ${sku} để tạo lại quảng cáo cho bài đó.`, id);
  }
  const postId = text(inputOf(task).post_id);
  if (postId === "") {
    if (input.dry_run) return { ok: true, task_id: id, post_id: DRY_RUN_POST_REF, video_id: null };
    return fail(
      sku,
      "CAMP_POST_MISSING",
      `Task ${label} chưa có bài thật (bài đã chọn mới chạy thử): không tạo camp cho bài chưa có trên trang.`,
      Number(inputOf(task).post_run) === CAMP_POST_RUN
        ? `Khi bài thật lên (tắt chạy thử), hệ thống tự mở lại task này; hoặc gõ /ads ${sku} để chọn bài đã đăng.`
        : `Gõ /ads ${sku} và chọn một bài đã đăng thật (task của /ads không mở lại khi bài thật lên).`,
      id,
    );
  }
  const recorded = input.history.some((row) => text(row.sku).toUpperCase() === sku && text(row.fanpage).toLowerCase() === fanpage && text(row.post_id) === postId);
  if (!recorded && !input.dry_run) {
    return fail(sku, "CAMP_POST_NOT_IN_HISTORY", `Bài ${postId} của ${label} không có trong post_history của ${fanpage}.`, `Kiểm post_history; gõ /ads ${sku} để chọn bài đã đăng (hệ thống không chọn bài khác).`, id);
  }
  if (STORY_ID.test(postId)) return { ok: true, task_id: id, post_id: postId, video_id: null };
  if (DIGITS.test(postId)) return { ok: true, task_id: id, post_id: null, video_id: postId };
  return fail(sku, "CAMP_POST_ID_INVALID", `Mã bài "${postId}" của ${label} không phải ID bài viết hay mã video.`, `Gõ /ads ${sku} để chọn bài đã đăng.`, id);
}

// ---------------------------------------------------------------------------------------------------------------------
// camp-finish: the camp slot once meta_ads is done

export interface CampFinishInput {
  sku: string;
  fanpage: string;
  run_no: number;
  /** meta_ads's own `dry_run` (its answer), so the slot matches what was really done. */
  dry_run: boolean;
  target: { slot_at: string; run_at: string; late: boolean; late_minutes: number };
}

export type CampFinishResult = { ok: true; slot: { state: typeof SlotState.Used | typeof SlotState.DryRun; used_at: string }; notice_vi: string | null };

/**
 * A real camp uses its slot; a dry-run camp marks it `dry_run` (never due again while dry run is on, due again once it is off),
 * both with `used_at = run_at` (catch-up spacing). A late camp (machine off) says so: meta_ads's notice does not.
 */
export function campFinish(input: CampFinishInput): CampFinishResult {
  const state = input.dry_run ? SlotState.DryRun : SlotState.Used;
  const notice_vi = input.target.late
    ? `⚠️ Camp ${text(input.sku).toUpperCase()} · ${text(input.fanpage)} (quảng cáo ${pad(input.run_no)}) chạy bù: ô ${scheduleLabel(Date.parse(input.target.slot_at))} trễ ${input.target.late_minutes} phút (máy tắt hoặc bận lúc tới giờ).`
    : null;
  return { ok: true, slot: { state, used_at: input.target.run_at }, notice_vi };
}
