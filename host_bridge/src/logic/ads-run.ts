/**
 * `/ads SKU` (ADS-2, P6 Task 13–14): the posted posts of the SKU as buttons, then one task `ads NN` for the chosen post and
 * camp schedule, with its camp slot. Pure; ads_request gathers the rows, asks both questions (approvals stage
 * `ADS_CHOICE_STAGE`), then writes what adsStart returns: the camp slot first, then the task (task_track). The SKU row is
 * never changed here.
 */
import { ADS_CHOICE_STAGE } from "./approvals.js";
import { CAMP_SLOT_POST, CAMP_TASK_STEP, type CampSlotInsert } from "./camp.js";
import type { LogicIssue } from "./issue.js";
import { POST_BUTTON_MAX } from "./post-run.js";
import { type ScheduleSlotRow, ScheduleMode, SlotKind, SlotState, planSlots, scheduleLabel, slotKindOf, slotRunOf, toScheduleIso } from "./schedule.js";
import { type TaskChange, type TaskRow, TaskType, checkSku, startTask } from "./tasks.js";
import { CAMP_SCHEDULE_LABEL_VI, CampChoice, type CampSchedule, type ChoiceButton, campScheduleOfChoice } from "./video-watch.js";

export const ADS_CHOICE_PREFIX = "a";
const LABEL_SEPARATOR = " · ";
const DRY_RUN_LABEL_VI = "chạy thử";
/** A P5 slot (run 01) posts `skus.video_file`. */
const DEFAULT_RUN = 1;
const PLAN_MODE_BY_SCHEDULE: Readonly<Record<CampSchedule, ScheduleMode>> = { now: ScheduleMode.Now, tomorrow: ScheduleMode.NextDay };

type Failure = { ok: false; error: LogicIssue };
const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === null || value === undefined ? "" : String(value).trim());

export interface AdsHistoryRow {
  sku?: string | null;
  fanpage?: string | null;
  post_id?: string | null;
  posted_at?: string | null;
  [column: string]: unknown;
}

export interface AdsPost {
  choice: string;
  fanpage: string;
  /** ID from post_history (post id or, for a P5 Reel, the video id); empty for a dry-run post. */
  post_id: string;
  video_file: string;
  posted_at: string;
  dry_run: boolean;
  label: string;
}

export interface AdsChoicesInput {
  sku: string;
  /** `post_history` rows (any SKU; filtered here). */
  history: readonly AdsHistoryRow[];
  /** `schedule_slots` rows: the used post slot before a post names its video; dry-run post slots while dry run is on. */
  slots: readonly ScheduleSlotRow[];
  /** `skus.video_file`: the video of a P5 run 01 slot. */
  sku_video_file?: string | null;
  dry_run: boolean;
  sku_pattern?: string | null;
}

export type AdsChoicesResult =
  | { ok: true; sku: string; posts: AdsPost[]; post_buttons: ChoiceButton[]; camp_buttons: ChoiceButton[]; text_vi: string; stage: typeof ADS_CHOICE_STAGE }
  | Failure;

const isPostSlot = (slot: ScheduleSlotRow) => text(slot.kind) === "" || text(slot.kind).toLowerCase() === SlotKind.Post;
const sameTarget = (row: { sku?: string | null; fanpage?: string | null }, sku: string, fanpage: string) =>
  text(row.sku).toUpperCase() === sku && text(row.fanpage).toLowerCase() === fanpage;
const stem = (videoFile: string) => {
  const name = videoFile.split(/[\\/]/).pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
};

/** Video of a slot: its own `video_file`, or `skus.video_file` for a run 01 (P5) slot; empty when it cannot be told. */
function slotVideo(slot: ScheduleSlotRow, skuVideo: string): string {
  const run = slotRunOf(slot);
  if (!run.ok) return "";
  return run.video_file ?? (run.run_no === DEFAULT_RUN ? skuVideo : "");
}

/** The post slot that posted a post_history row: same SKU and fanpage, used last at or before `posted_at` (one run at a time). */
function videoOfPost(row: AdsHistoryRow, sku: string, slots: readonly ScheduleSlotRow[], skuVideo: string): string {
  const fanpage = text(row.fanpage).toLowerCase();
  const postedMs = Date.parse(text(row.posted_at));
  let best: { ms: number; slot: ScheduleSlotRow } | null = null;
  for (const slot of slots) {
    if (slot.state !== SlotState.Used || !isPostSlot(slot) || !sameTarget(slot, sku, fanpage)) continue;
    const ms = Date.parse(text(slot.used_at) || slot.slot_at);
    if (Number.isNaN(ms) || Number.isNaN(postedMs) || ms > postedMs) continue;
    if (!best || ms > best.ms) best = { ms, slot };
  }
  return best ? slotVideo(best.slot, skuVideo) : "";
}

export function adsChoices(input: AdsChoicesInput): AdsChoicesResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return sku;
  const skuVideo = text(input.sku_video_file);
  const offered: Omit<AdsPost, "choice">[] = [];
  const unknownVideo: string[] = [];
  for (const row of input.history) {
    const postId = text(row.post_id);
    const postedMs = Date.parse(text(row.posted_at));
    if (text(row.sku).toUpperCase() !== sku || postId === "" || Number.isNaN(postedMs)) continue;
    const fanpage = text(row.fanpage).toLowerCase();
    const video = videoOfPost(row, sku, input.slots, skuVideo);
    if (video === "") {
      unknownVideo.push(`${fanpage} ${scheduleLabel(postedMs)}`);
      continue;
    }
    offered.push({ fanpage, post_id: postId, video_file: video, posted_at: toScheduleIso(postedMs), dry_run: false, label: [fanpage, scheduleLabel(postedMs), stem(video)].join(LABEL_SEPARATOR) });
  }
  if (input.dry_run) {
    for (const slot of input.slots) {
      const ms = Date.parse(text(slot.used_at) || slot.slot_at);
      if (slot.state !== SlotState.DryRun || !isPostSlot(slot) || text(slot.sku).toUpperCase() !== sku || Number.isNaN(ms)) continue;
      const video = slotVideo(slot, skuVideo);
      if (video === "") continue;
      const fanpage = text(slot.fanpage).toLowerCase();
      offered.push({ fanpage, post_id: "", video_file: video, posted_at: toScheduleIso(ms), dry_run: true, label: [fanpage, scheduleLabel(ms), stem(video), DRY_RUN_LABEL_VI].join(LABEL_SEPARATOR) });
    }
  }
  if (offered.length === 0) {
    const why = unknownVideo.length > 0 ? ` (không biết video của bài: ${unknownVideo.join(", ")})` : "";
    return fail("ADS_NO_POSTS", `SKU ${sku} chưa có bài đã đăng nào để chạy quảng cáo${why}.`, `Đăng bài trước (luồng mặc định hoặc /post ${sku}) rồi gõ lại /ads ${sku}.`);
  }
  const newest = [...offered].sort((a, b) => Date.parse(b.posted_at) - Date.parse(a.posted_at));
  const posts = newest.slice(0, POST_BUTTON_MAX).map((post, index) => ({ choice: `${ADS_CHOICE_PREFIX}${index + 1}`, ...post }));
  const lines = [
    `📣 Quảng cáo bài đã đăng · SKU ${sku}`,
    ...(newest.length > posts.length ? [`(Chỉ hiện ${POST_BUTTON_MAX} bài mới nhất trong ${newest.length} bài.)`] : []),
    ...(unknownVideo.length > 0 ? [`(Bỏ qua bài ${unknownVideo.join(", ")}: không biết video của bài.)`] : []),
    "Chọn bài, rồi lịch camp.",
  ];
  return {
    ok: true,
    sku,
    posts,
    post_buttons: posts.map((post) => ({ label: post.label, choice: post.choice })),
    camp_buttons: [
      { label: CAMP_SCHEDULE_LABEL_VI.now, choice: CampChoice.Now },
      { label: CAMP_SCHEDULE_LABEL_VI.tomorrow, choice: CampChoice.Next },
    ],
    text_vi: lines.join("\n"),
    stage: ADS_CHOICE_STAGE,
  };
}

/** A `schedule_slots` row with its Data Table `id` (orphan camp slots are released by id). */
export type AdsSlotRow = ScheduleSlotRow & { id?: unknown };

export interface AdsStartInput {
  sku: string;
  /** `posts` of /logic/ads-choices, as the workflow kept them. */
  posts: readonly AdsPost[];
  /** Post button pressed (`a1`…). */
  choice: string;
  /** Camp button pressed (`now`, `next`). */
  camp_choice: string;
  tasks: readonly TaskRow[];
  /** Every `schedule_slots` row with its `id` (the camp queue is shared by every SKU and fanpage). */
  slots: readonly AdsSlotRow[];
  /** `settings` (`interval_min`, `start_time`) for the camp slot. */
  settings?: Readonly<Record<string, unknown>> | null;
  now: string;
  dry_run: boolean;
  sku_pattern?: string | null;
}

export type AdsStartResult =
  | {
      ok: true;
      fanpage: string;
      camp_schedule: CampSchedule;
      /** `mode` of /logic/plan-slots (`kind: ads`) for the camp slot. */
      plan_mode: ScheduleMode;
      queued: boolean;
      task: ReturnType<typeof startTask> extends infer R ? (R extends { ok: true; task: infer T } ? T : never) : never;
      /** For task_track: the new task at step `scheduled` (running, or queued behind the SKU's ads task). */
      changes: TaskChange[];
      /** The camp slot to insert (written before the task, so a task never waits without its slot). */
      slot: CampSlotInsert;
      /** `id`s of camp slots of this run left by an earlier /ads that stopped before its task row: set them `released`. */
      release_slot_ids: unknown[];
      message_vi: string;
    }
  | Failure;

export function adsStart(input: AdsStartInput): AdsStartResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") return sku;
  const post = input.posts.find((entry) => entry.choice === text(input.choice));
  if (!post) {
    return fail("ADS_CHOICE_INVALID", `Lựa chọn "${text(input.choice)}" không có trong các bài của /ads ${sku} (có thể đã hết hạn).`, `Gõ lại /ads ${sku} để chọn bài.`);
  }
  if (post.dry_run && !input.dry_run) {
    return fail("ADS_POST_DRY_ONLY", `Bài ${post.label} chỉ là bài chạy thử, chưa có trên trang; chạy thử đã tắt.`, `Gõ lại /ads ${sku} và chọn bài đã đăng thật.`);
  }
  const camp = campScheduleOfChoice(input.camp_choice);
  if (!camp.ok) return camp;
  const taskInput = { fanpage: post.fanpage, post_id: post.post_id, video: post.video_file, camp_schedule: camp.camp_schedule };
  const started = startTask({ sku, type: TaskType.Ads, rows: input.tasks, now: input.now, sku_pattern: input.sku_pattern, input: taskInput });
  if (!started.ok) return started;
  const run = started.task.run_no;
  // No task row holds this run yet (it is the SKU's next ads run): a camp slot of it was left by an earlier /ads that stopped
  // between the slot and the task. It is released and never reused (its fanpage or video may differ from this choice).
  const orphans = input.slots.filter((slot) => {
    if ((slot.state !== SlotState.Reserved && slot.state !== SlotState.DryRun) || text(slot.sku).toUpperCase() !== sku) return false;
    const read = slotRunOf(slot);
    return slotKindOf(slot) === SlotKind.Ads && read.ok && read.run_no === run;
  });
  const mode = PLAN_MODE_BY_SCHEDULE[camp.camp_schedule];
  const planned = planSlots({
    mode,
    kind: SlotKind.Ads,
    sku,
    fanpages: [post.fanpage],
    now: input.now,
    slots: input.slots.filter((slot) => !orphans.includes(slot)),
    settings: input.settings ?? {},
    run_no: run,
    post: CAMP_SLOT_POST,
    video_file: post.video_file,
  });
  if (!planned.ok) return planned;
  const [planSlot] = planned.slots;
  if (!planSlot) {
    return fail("ADS_SLOT_NONE", `Không xếp được ô camp cho quảng cáo của ${sku} trên ${post.fanpage}.`, `Gõ lại /ads ${sku}; lặp lại thì báo người phụ trách kỹ thuật.`);
  }
  const task = { ...started.task, step: CAMP_TASK_STEP };
  return {
    ok: true,
    fanpage: post.fanpage,
    camp_schedule: camp.camp_schedule,
    plan_mode: mode,
    queued: started.queued,
    task,
    changes: [{ type: TaskType.Ads, run_no: run, status: task.status, step: CAMP_TASK_STEP, input: taskInput }],
    slot: { sku, fanpage: post.fanpage, kind: SlotKind.Ads, slot_at: planSlot.slot_at, state: SlotState.Reserved, run_no: run, post: CAMP_SLOT_POST, video_file: post.video_file },
    release_slot_ids: orphans.map((slot) => slot.id),
    message_vi: `${started.message_vi} Bài: ${post.label}. ${camp.label_vi}: ô camp ${scheduleLabel(Date.parse(planSlot.slot_at))}.`,
  };
}
