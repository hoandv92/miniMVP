/**
 * `/ads SKU` (ADS-2, P6 Task 13): the posted posts of the SKU as buttons, then one task `ads NN` for the chosen post and camp
 * schedule. Pure; the workflow gathers the rows, asks the questions, writes the task (task_track) and reserves the camp slot
 * (`/logic/plan-slots` with `kind: ads`, `mode` = `plan_mode`). The SKU row is never changed here.
 */
import type { LogicIssue } from "./issue.js";
import { POST_BUTTON_MAX } from "./post-run.js";
import { type ScheduleSlotRow, ScheduleMode, SlotKind, SlotState, scheduleLabel, slotRunOf, toScheduleIso } from "./schedule.js";
import { type TaskRow, TaskType, checkSku, startTask } from "./tasks.js";
import { CAMP_SCHEDULE_LABEL_VI, CampChoice, CampSchedule, type ChoiceButton, campScheduleOfChoice } from "./video-watch.js";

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

export type AdsChoicesResult = { ok: true; sku: string; posts: AdsPost[]; post_buttons: ChoiceButton[]; camp_buttons: ChoiceButton[]; text_vi: string } | Failure;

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
  };
}

export interface AdsStartInput {
  sku: string;
  /** `posts` of /logic/ads-choices, as the workflow kept them. */
  posts: readonly AdsPost[];
  /** Post button pressed (`a1`…). */
  choice: string;
  /** Camp button pressed (`now`, `next`). */
  camp_choice: string;
  tasks: readonly TaskRow[];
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
  const started = startTask({
    sku,
    type: TaskType.Ads,
    rows: input.tasks,
    now: input.now,
    sku_pattern: input.sku_pattern,
    input: { fanpage: post.fanpage, post_id: post.post_id, video: post.video_file, camp_schedule: camp.camp_schedule },
  });
  if (!started.ok) return started;
  return {
    ok: true,
    fanpage: post.fanpage,
    camp_schedule: camp.camp_schedule,
    plan_mode: PLAN_MODE_BY_SCHEDULE[camp.camp_schedule],
    queued: started.queued,
    task: started.task,
    message_vi: `${started.message_vi} Bài: ${post.label}. ${camp.label_vi}.`,
  };
}
