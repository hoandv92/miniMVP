/**
 * launch_runner rules (SCH-1, LCH-1; P5 Task 8): steps 1-2 of docs/contracts/launch_meta_pancake.md, `video_upload` then
 * `post`. The workflow only reshapes data: which slot runs, what the run needs, which step comes next, how to read each Meta
 * answer and what to write at the end are decided here. Pure: `now` and every row are passed in.
 * Meta order (decision 0009, update 2026-11-27): chunked upload on `POST /<PAGE_ID>/videos` — `upload_phase=start` (session and
 * video id) → `transfer` chunk by chunk over the ranges Meta answers → `finish` with `description` (the post) → wait for `ready`
 * → post id from `/feed`. Tokens never reach host_bridge: n8n keeps them in its credentials and in meta_page_post.
 */
import { FIRST_VERSION, isValidVersion, isVersionFolderName, MAX_VERSION, postDir, versionLabel } from "../files/versions.js";
import type { LogicIssue } from "./issue.js";
import { khmerChecksPath } from "./khmer-flow.js";
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";
import { normaliseOpening } from "./opening.js";
import { OutboundAction, type OutboundDecisionResult, type OutboundRecord, type OutboundRow, decideOutbound } from "./outbound.js";
import { type ScheduleSlotRow, SlotKind, SlotState, dueSlots, scheduleLabel, slotKindOf, slotRunOf, toScheduleIso } from "./schedule.js";
import { type TaskRow, TaskStatus, TaskType, latestTask, taskId } from "./tasks.js";
import { VIDEO_CHUNK_MAX_BYTES } from "./video.js";

export { VIDEO_CHUNK_MAX_BYTES };

/** Settings row that keeps launch_runner to one run at a time (n8n has no per-workflow concurrency setting). */
export const LAUNCH_LOCK_KEY = "launch_lock";
/** A lock older than this is a dead run (the workflow's executionTimeout is 60 minutes). */
export const LAUNCH_LOCK_LEASE_MIN = 65;
const LOCK_SEPARATOR = "|";
/** `skus.status` whose reserved slots may run; `launching` covers the 2nd, 3rd... fanpage of a SKU. */
export const LAUNCHABLE_STATUSES: readonly string[] = ["scheduled", "launching"];
export const LAUNCHED_STATUS = "launching";
/** What a dry run leaves a SKU at when the status it started from is unknown (only launchable SKUs reach a run). */
const DRY_RUN_KEPT_STATUS = "scheduled";
/** Pinned Graph version (launch_meta_pancake.md, "Đã kiểm"); the workflow URLs use the same base. */
export const GRAPH_API_BASE = "https://graph.facebook.com/v27.0";
/** Video API error codes 1363022 (min 1 KB) and 1363023 (max 2 GB). */
export const VIDEO_MIN_BYTES = 1024;
export const VIDEO_MAX_BYTES = 2 * 1024 ** 3;
/** Tries of one chunk range (resends after a transient error, moves to the range of a 1363037 error_data) before stopping. */
export const MAX_UPLOAD_ATTEMPTS = 3;
/** Hard bound on transfer calls of one run (every accepted reply must advance, so this is only a safety net). */
export const MAX_TRANSFER_CALLS = 2500;
/** First transfer of a resumed session: from byte 0, this long (Meta answers 1363037 with its own range when it has more). */
export const RESUME_PROBE_BYTES = 1024 * 1024;
/** Chunk size of Meta's documented chunked-upload example (start answers end_offset 52428800): only for the dry-run estimate. */
export const META_EXAMPLE_CHUNK_BYTES = 52_428_800;
/**
 * Status polls (20 s apart) that may fail to read the video before the run goes on without `ready`: right after a successful
 * `finish`, `GET /<VIDEO_ID>?fields=status` answered `#100/33` "does not exist" (GF393, 2026-11-27). After this many polls
 * the post is looked up on `/feed` anyway and the notice carries a warning.
 */
export const MAX_STATUS_UNREADABLE_POLLS = 15;
/** Graph error `#100` with subcode `33`: object missing or not readable with this token (yet). */
const META_NOT_READABLE = { code: 100, subcode: 33 } as const;
/** How long the run waits for `video_status = ready` and for the post on `/feed`, from the post call. */
export const VIDEO_PROCESSING_MAX_MIN = 20;
/** The lookup window around a post that stopped half way. */
export const FEED_WINDOW_MARGIN_MIN = 5;
export const DRY_RUN_DIR = "04_launch";
const DRY_RUN_PREFIX = "dry_run_";
const POST_FILE_NAME = "post_km.txt";
/** The Vietnamese post of a post folder: its opening line goes to `post_history` (compared by `/logic/check-opening`). */
const POST_VI_FILE_NAME = "post_vi.txt";
/** Run 01 is the default flow's post run (P5 slots and keys); `/post` runs are 02 and up (LCH-2). */
export const DEFAULT_POST_RUN = 1;
const DRY_RUN_RUN_SUFFIX = "_run_";
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1000;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const HTTP_SERVER_ERROR_MIN = 500;

export const LaunchStep = { Dry: "dry", Upload: "upload", Resume: "resume", Post: "post", LookupPost: "lookup_post", CheckVideo: "check_video" } as const;
export type LaunchStep = (typeof LaunchStep)[keyof typeof LaunchStep];
export const MetaStep = {
  UploadStart: "upload_start",
  UploadTransfer: "upload_transfer",
  UploadFinish: "upload_finish",
  VideoStatus: "video_status",
  Feed: "feed",
  VideoNode: "video_node",
} as const;
export type MetaStep = (typeof MetaStep)[keyof typeof MetaStep];
/**
 * What the published object is: a feed `post` (id `<page_id>_<post_id>`), a `reel` (its id is the video id; GF393's
 * 1080x1920, 35 s video went live as https://www.facebook.com/reel/<video_id>, 2026-11-27) or only a `video` whose post id
 * is still unknown (post_history then holds the video id).
 */
export const PostKind = { Post: "post", Reel: "reel", Video: "video" } as const;
export type PostKind = (typeof PostKind)[keyof typeof PostKind];
/** Where meta_page_post stopped: `meta` = its Meta call was made (the relay is Meta's answer); the others = nothing sent to Meta. */
export const SubStage = { Meta: "meta", Input: "input", PageToken: "page_token", VideoRead: "video_read" } as const;
export type SubStage = (typeof SubStage)[keyof typeof SubStage];
/** What a failed step leaves in `outbound_actions`: `failed` (safe to create again), `unknown` (keep `started`: look up first), `none` (the post exists: touch nothing). */
export const FailureOutcome = { Failed: "failed", Unknown: "unknown", None: "none" } as const;
export type FailureOutcome = (typeof FailureOutcome)[keyof typeof FailureOutcome];
export const FeedPurpose = { Lookup: "lookup", Confirm: "confirm" } as const;
export type FeedPurpose = (typeof FeedPurpose)[keyof typeof FeedPurpose];

const VIDEO_TYPES: Readonly<Record<string, string>> = { ".mp4": "video/mp4", ".mov": "video/quicktime" };
/** Only `.mp4` has been checked with Meta (launch_meta_pancake.md); `.mov` waits for Bắp Đại Ca. */
const REAL_VIDEO_TYPES: readonly string[] = ["video/mp4"];
const VIDEO_READY = "ready";
const VIDEO_BROKEN: readonly string[] = ["error", "upload_failed", "expired"];
/** Meta error codes: token, permission, rate limit, transient. */
const META_TOKEN_CODES: readonly number[] = [102, 190];
const META_PERMISSION_CODES: readonly number[] = [10, 200, 270, 3, 368];
const META_RATE_CODES: readonly number[] = [4, 17, 32, 613, 80001];
const META_TRANSIENT_CODES: readonly number[] = [1, 2];
/** Video API upload errors whose documented fix is "try again" (code 6000; subcodes 1363019, 1363030, 1363033, 1363041). */
const META_UPLOAD_RETRY_CODES: readonly number[] = [6000, 1363019, 1363030, 1363033, 1363041];
const STEP_LABELS: Readonly<Record<MetaStep, string>> = {
  upload_start: "mở phiên tải video (upload_phase=start)",
  upload_transfer: "tải một phần video (upload_phase=transfer)",
  upload_finish: "đăng bài kèm video (upload_phase=finish)",
  video_status: "chờ Meta xử lý video",
  feed: "tìm bài trên trang",
  video_node: "đọc chính video",
};

type Settings = Readonly<Record<string, unknown>>;
/** `task_id`: set for a slot of post run NN >= 02 (Task 10): launch_runner tags its error so error_handler blocks that task, not the SKU. */
export type LaunchFailure = { ok: false; sku: string | null; task_id?: string; error: LogicIssue };

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const fail = (sku: string | null, code: string, message_vi: string, action_vi: string): LaunchFailure => ({ ok: false, sku, error: { code, message_vi, action_vi } });

/** Settings switches arrive as text; blank takes the default, anything but true/false is refused (no guessing on a launch). */
function readFlag(settings: Settings, key: string, fallback: boolean): boolean | LaunchFailure {
  const raw = text(settings[key]).toLowerCase();
  if (raw === "") return fallback;
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fail(null, "LAUNCH_SETTING_INVALID", `settings.${key} = "${text(settings[key])}" không phải true hay false.`, `Đặt settings.${key} là true hoặc false rồi chờ lượt chạy sau.`);
}

const isFailure = (value: unknown): value is LaunchFailure => typeof value === "object" && value !== null && (value as LaunchFailure).ok === false;

/** Same second: slot times are written to the second, so a hand-edited value with milliseconds still names its row. */
const sameInstant = (a: string, b: string) => Math.floor(Date.parse(a) / MS_PER_SECOND) === Math.floor(Date.parse(b) / MS_PER_SECOND);

// ---------------------------------------------------------------------------------------------------------------------
// launch-target: is there a slot to post now?

export interface LaunchSkuRow {
  sku?: string | null;
  status?: string | null;
  video_file?: string | null;
  [column: string]: unknown;
}

export interface LaunchSlotRow extends ScheduleSlotRow {
  id?: unknown;
  [column: string]: unknown;
}

export interface LaunchTargetInput {
  now: string;
  /** `$execution.id` of this run: the lock owner. */
  execution_id: string;
  settings: Settings;
  slots: readonly LaunchSlotRow[];
  skus: readonly LaunchSkuRow[];
  /**
   * `tasks` rows (TSK-1): a slot of post run NN >= 02 runs only while task `post` NN is `running`, whatever `skus.status` is.
   * Absent (launch_runner before the LCH-2 wiring): every slot follows `skus.status`, as before.
   */
  tasks?: readonly TaskRow[] | null;
}

export interface LaunchTarget {
  /** `post`: launch_runner posts (video_upload, post); `ads`: it runs meta_ads for the camp of task `ads` NN (P6 Task 12). */
  kind: SlotKind;
  sku: string;
  fanpage: string;
  /** `id` of the `schedule_slots` row to mark `used` (or `dry_run`). */
  slot_id: unknown;
  /** State of that row now (`reserved`, or `dry_run` when a real run takes a slot that was dry-run): the update filters on it. */
  slot_state: string;
  slot_at: string;
  run_at: string;
  late: boolean;
  late_minutes: number;
  warning_vi: string | null;
  sku_status: string;
  video_file: string;
  /** Post run of the slot (`outbound_actions` keys `...:NN`) and the post it publishes; P5 slots: 1 and 1. A camp slot: run = ads NN. */
  run_no: number;
  post: number;
  /** Task `post` NN of a run >= 02 (its errors block the task, not the SKU); null for run 01 (the default flow). A camp slot: `ads` NN, always. */
  task_id: string | null;
  /** `checks.json` of the slot's post (`03_content/checks.json` or `03_content/post_NN/checks.json`): launch-inputs reads it. */
  checks_path: string;
}

export type LaunchTargetResult =
  | { ok: true; run: false; reason: "paused" | "locked" | "idle"; message_vi: string; next_slot_at: string | null }
  | {
      ok: true;
      run: true;
      dry_run: boolean;
      /** Value to write into settings `launch_lock` before anything else. */
      lock_value: string;
      chat_id: string;
      sku_pattern: string;
      target: LaunchTarget;
      next_slot_at: string | null;
    }
  | LaunchFailure;

/** True while `launch_lock` (`<execution_id>|<ISO lease end>`) is held by another run than `executionId` and not expired. */
export function lockHeld(value: unknown, executionId: string, nowMs: number): boolean {
  const [owner = "", until = ""] = text(value).split(LOCK_SEPARATOR);
  const untilMs = Date.parse(until);
  return owner !== "" && owner !== executionId && !Number.isNaN(untilMs) && untilMs > nowMs;
}

/**
 * The slot launch_runner runs now: `launch_paused` and a live lock stop it; only reserved slots of SKUs that are
 * `scheduled`/`launching` queue (a blocked SKU keeps its slot until `/retry` but does not hold the others back); `used`
 * slots of every SKU keep the catch-up spacing of `/logic/due-slots`. `meta_dry_run` blank means true. A `dry_run` slot is
 * a run already done while dry run is on (spacing only, never picked again) and a reserved slot once it is off.
 * Both queues (P6 Task 12): a camp slot (`kind` ads) runs only while its task `ads` NN (NN = the slot's run) is `running`,
 * whatever `skus.status` is (the ads lane never follows or blocks the SKU row); without `tasks` no camp slot runs. One slot
 * per run under the shared `launch_lock`: a post and a camp due together run one after the other, the post first. The two
 * queues keep their own spacing (`/logic/due-slots`). A row of an unknown kind is refused (SCHEDULE_SLOT_KIND_INVALID).
 */
export function launchTarget(input: LaunchTargetInput): LaunchTargetResult {
  const settings = input.settings;
  const paused = readFlag(settings, "launch_paused", false);
  if (isFailure(paused)) return paused;
  const dryRun = readFlag(settings, "meta_dry_run", true);
  if (isFailure(dryRun)) return dryRun;
  const nowMs = Date.parse(input.now);
  if (paused) {
    return { ok: true, run: false, reason: "paused", message_vi: "Đang tạm dừng lên sóng (settings.launch_paused = true).", next_slot_at: null };
  }
  if (lockHeld(settings[LAUNCH_LOCK_KEY], text(input.execution_id), nowMs)) {
    return { ok: true, run: false, reason: "locked", message_vi: "Lượt launch_runner trước chưa xong, chờ lượt sau.", next_slot_at: null };
  }
  const chatId = text(settings.telegram_chat_id);
  if (chatId === "") {
    return fail(null, "LAUNCH_CHAT_ID_MISSING", "settings.telegram_chat_id trống: launch_runner không có chỗ báo kết quả.", "Điền telegram_chat_id trong bảng settings.");
  }

  const statusOf = new Map(input.skus.map((row) => [text(row.sku).toUpperCase(), row]));
  const runs = new Map<LaunchSlotRow, number>();
  for (const slot of input.slots) {
    const run = slotRunOf(slot);
    if (!run.ok) return { ok: false, sku: text(slot.sku) || null, error: run.error };
    runs.set(slot, run.run_no);
  }
  const tasks = input.tasks;
  const runOfRow = (slot: LaunchSlotRow) => runs.get(slot) ?? DEFAULT_POST_RUN;
  const launchable = (slot: LaunchSlotRow) => {
    const run = runOfRow(slot);
    // An unreadable kind stays in the queue so that due-slots refuses it (never guessed).
    if (slotKindOf(slot) === SlotKind.Ads) {
      return text(tasks ? latestTask(tasks, slot.sku, TaskType.Ads, run)?.status : "").toLowerCase() === TaskStatus.Running;
    }
    if (run !== DEFAULT_POST_RUN && tasks) {
      return text(latestTask(tasks, slot.sku, TaskType.Post, run)?.status).toLowerCase() === TaskStatus.Running;
    }
    return LAUNCHABLE_STATUSES.includes(text(statusOf.get(slot.sku.toUpperCase())?.status));
  };
  const waiting = (slot: ScheduleSlotRow) => slot.state === SlotState.Reserved || (slot.state === SlotState.DryRun && !dryRun);
  const ran = (slot: ScheduleSlotRow) => slot.state === SlotState.Used || (slot.state === SlotState.DryRun && dryRun);
  const queue = input.slots.filter((slot) => ran(slot) || (waiting(slot) && launchable(slot)));
  const due = dueSlots({ now: input.now, slots: queue, settings, dry_run: dryRun });
  if (!due.ok) return { ok: false, sku: null, error: due.error };
  const first = due.due[0];
  if (!first) {
    return { ok: true, run: false, reason: "idle", message_vi: "Chưa có ô giờ nào tới hạn.", next_slot_at: due.next_slot_at };
  }
  const skuRow = statusOf.get(first.sku.toUpperCase()) ?? {};
  const camp = first.kind === SlotKind.Ads;
  // A camp slot names the video of its post (ad set name); a run NN slot names its own video; a P5 slot (run 01) posts skus.video_file.
  const videoFile = first.video_file ?? (first.run_no === DEFAULT_POST_RUN && !camp ? text(skuRow.video_file) : "");
  const runTaskId = camp ? taskId(first.sku.toUpperCase(), TaskType.Ads, first.run_no) : first.run_no === DEFAULT_POST_RUN ? null : taskId(first.sku.toUpperCase(), TaskType.Post, first.run_no);
  if (camp && videoFile === "") {
    return {
      ...fail(first.sku, "LAUNCH_CAMP_VIDEO_MISSING", `Ô camp quảng cáo ${versionLabel(first.run_no)} của SKU ${first.sku} trên ${first.fanpage} không ghi video (tên nhóm quảng cáo cần tên video).`, `Gõ /ads ${first.sku} để tạo lại quảng cáo cho bài đó.`),
      task_id: runTaskId as string,
    };
  }
  if (videoFile === "") {
    if (runTaskId !== null) {
      return { ...fail(first.sku, "LAUNCH_VIDEO_FILE_MISSING", `Ô giờ lượt đăng ${versionLabel(first.run_no)} của SKU ${first.sku} không ghi video.`, `Gõ /post ${first.sku} để chọn lại bài và video.`), task_id: runTaskId };
    }
    return fail(first.sku, "LAUNCH_VIDEO_FILE_MISSING", `SKU ${first.sku} tới giờ đăng nhưng skus.video_file trống.`, `Gõ /video ${first.sku} để chọn lại video.`);
  }
  const slotRow = input.slots.find(
    (slot) =>
      waiting(slot) &&
      slotKindOf(slot) === first.kind &&
      slot.sku === first.sku &&
      slot.fanpage === first.fanpage &&
      sameInstant(slot.slot_at, first.slot_at) &&
      runOfRow(slot) === first.run_no,
  );
  if (camp && (slotRow === undefined || slotRow.id === null || slotRow.id === undefined)) {
    // Never run a camp whose slot row cannot be marked afterwards (it would run again every minute while the task stays running).
    return {
      ...fail(first.sku, "LAUNCH_CAMP_SLOT_ROW_MISSING", `Ô camp quảng cáo ${versionLabel(first.run_no)} của SKU ${first.sku} trên ${first.fanpage} tới giờ nhưng không tìm được dòng ô trong schedule_slots để đánh dấu.`, `Kiểm schedule_slots (id, slot_at) rồi gõ /retry ${first.sku} ads ${String(first.run_no).padStart(2, "0")}.`),
      task_id: runTaskId as string,
    };
  }
  const nextSlot = due.next_slot_at;
  return {
    ok: true,
    run: true,
    dry_run: dryRun,
    lock_value: `${text(input.execution_id)}${LOCK_SEPARATOR}${toScheduleIso(nowMs + LAUNCH_LOCK_LEASE_MIN * MS_PER_MINUTE)}`,
    chat_id: chatId,
    sku_pattern: text(settings.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE,
    target: {
      kind: first.kind,
      sku: first.sku,
      fanpage: first.fanpage,
      slot_id: slotRow?.id ?? null,
      slot_state: slotRow?.state ?? SlotState.Reserved,
      slot_at: first.slot_at,
      run_at: first.run_at,
      late: first.late,
      late_minutes: first.late_minutes,
      warning_vi: first.warning_vi,
      sku_status: text(skuRow.status),
      video_file: videoFile,
      run_no: first.run_no,
      post: first.post,
      task_id: runTaskId,
      checks_path: khmerChecksPath(first.post),
    },
    next_slot_at: nextSlot,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// launch-inputs: page, post file and video of the (sku, fanpage)

export interface VideoEntry {
  name: string;
  path: string;
  bytes: number;
}

export interface LaunchInputsInput {
  sku: string;
  fanpage: string;
  dry_run: boolean;
  /** Text of `sop/fanpages.json` (`/files/read-sop`), null when it could not be read. */
  fanpages_json_text: string | null;
  /** Content of the post's `checks.json` (`/files/read-json`; `03_content/checks.json` for post 01), null when missing. */
  checks: unknown;
  /** Post to publish (TXT-3, LCH-2): absent or 1 = `03_content/`, NN >= 2 = `03_content/post_NN/`. */
  post?: number;
  /** Body of `/files/list-videos`, null when it failed. */
  videos: { video?: readonly VideoEntry[]; source?: readonly VideoEntry[] } | null;
  video_file: string;
}

export interface LaunchVideo extends VideoEntry {
  file_type: string;
}

export type LaunchInputsResult =
  | {
      ok: true;
      page_id: string;
      ad_account_id: string;
      page_name: string;
      post_path: string;
      /** `post_vi.txt` of the post (opening line of `post_history`): `03_content/post_vi.txt` or `03_content/post_NN/post_vi.txt`. */
      post_vi_path: string;
      video: LaunchVideo;
      warnings_vi: string[];
    }
  | LaunchFailure;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** True when `path` is a file of post `post` itself: inside its folder and, for post 01, not inside a `post_NN` folder. */
function inPost(path: string, post: number): boolean {
  const dir = `${postDir(post)}/`;
  if (!path.startsWith(dir)) return false;
  const first = path.slice(dir.length).split("/")[0] ?? "";
  return post !== FIRST_VERSION || !isVersionFolderName(first);
}

/** `post_km.txt` of `fanpage` in post `post` when its `checks.json` passed (the whole post and that fanpage), else null. */
export function postPathOf(checks: unknown, fanpage: string, post: number): string | null {
  if (!isObject(checks) || checks.ok !== true || !Array.isArray(checks.fanpages)) return null;
  const entry = checks.fanpages.find((page) => isObject(page) && text(page.fanpage).toLowerCase() === fanpage.toLowerCase());
  if (!isObject(entry) || entry.ok !== true || !Array.isArray(entry.files)) return null;
  const path = entry.files.map(text).find((file) => file.endsWith(`/${POST_FILE_NAME}`) && inPost(file, post));
  return path ?? null;
}

const extensionOf = (path: string) => {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot).toLowerCase();
};

/** `post_vi.txt` of post `post`. */
export const postViPath = (post: number = FIRST_VERSION): string => `${postDir(post)}/${POST_VI_FILE_NAME}`;

/**
 * A video Meta can take: 1 KB..2 GB, `.mp4` for a real run; `.mov` only in a dry run, with a warning (not checked with Meta yet).
 * Shared by launch-inputs and the `/post` choice check (LCH-2). No check of the MP4 boxes (`moov`) exists yet (P6 plan).
 */
export function checkLaunchVideo(sku: string, video: VideoEntry, dryRun: boolean): { ok: true; video: LaunchVideo; warnings_vi: string[] } | LaunchFailure {
  if (!Number.isInteger(video.bytes) || video.bytes < VIDEO_MIN_BYTES || video.bytes > VIDEO_MAX_BYTES) {
    return fail(sku, "LAUNCH_VIDEO_SIZE_INVALID", `Video ${video.name} nặng ${video.bytes} byte, ngoài giới hạn của Meta (1 KB đến 2 GB).`, `Dùng video khác rồi gõ /video ${sku}.`);
  }
  const fileType = VIDEO_TYPES[extensionOf(video.path)] ?? "";
  const warnings: string[] = [];
  if (!REAL_VIDEO_TYPES.includes(fileType)) {
    if (!dryRun) {
      return fail(sku, "LAUNCH_VIDEO_TYPE_UNSUPPORTED", `Video ${video.name} không phải .mp4; .mov chưa được kiểm với Meta.`, `Đổi video sang .mp4 rồi gõ /video ${sku}, hoặc Bắp Đại Ca quyết cách xử lý .mov.`);
    }
    warnings.push(`Video ${video.name} là .mov: chạy thật sẽ dừng vì .mov chưa được kiểm với Meta.`);
  }
  return { ok: true, video: { name: video.name, path: video.path, bytes: video.bytes, file_type: fileType }, warnings_vi: warnings };
}

/**
 * Inputs of one launch: page id and ad account from `fanpages.json` (never typed in a workflow), the Khmer post that
 * `khmer_translation` checked for this fanpage (`checks.json`), and the chosen video, still present and inside Meta's limits.
 */
export function launchInputs(input: LaunchInputsInput): LaunchInputsResult {
  const { sku, fanpage } = input;
  let pages: unknown;
  try {
    pages = JSON.parse(input.fanpages_json_text ?? "");
  } catch {
    return fail(sku, "LAUNCH_FANPAGES_UNREADABLE", "Không đọc được sop/fanpages.json (thiếu file hoặc JSON hỏng).", "Sửa sop/fanpages.json rồi gõ /retry.");
  }
  const page = isObject(pages) ? pages[fanpage] : undefined;
  const pageId = isObject(page) ? text(page.facebook_page_id) : "";
  if (!/^\d+$/.test(pageId)) {
    return fail(sku, "LAUNCH_PAGE_ID_MISSING", `Fanpage ${fanpage} chưa có facebook_page_id trong sop/fanpages.json.`, `Điền facebook_page_id của ${fanpage} vào sop/fanpages.json rồi gõ /retry ${sku}.`);
  }
  const post = input.post ?? FIRST_VERSION;
  if (!isValidVersion(post)) {
    return fail(sku, "POST_INVALID", `Số bài ${JSON.stringify(post)} không hợp lệ.`, `Gửi post là số nguyên ${FIRST_VERSION}..${MAX_VERSION} (bỏ trống là bài 01).`);
  }
  const postPath = postPathOf(input.checks, fanpage, post);
  if (postPath === null) {
    return fail(sku, "LAUNCH_CONTENT_NOT_READY", `Bài tiếng Khmer của ${fanpage} chưa đạt kiểm tra (${khmerChecksPath(post)} thiếu, không đạt hoặc không có fanpage này).`, `Chạy lại bước dịch Khmer của SKU ${sku} rồi gõ /retry ${sku}.`);
  }
  const listed = [...(input.videos?.video ?? []), ...(input.videos?.source ?? [])];
  const video = input.videos ? listed.find((entry) => entry.path === input.video_file) : undefined;
  if (!video) {
    return fail(sku, "LAUNCH_VIDEO_NOT_FOUND", `Không thấy video ${input.video_file} trong thư mục SKU ${sku}.`, `Bỏ video vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ /video ${sku}.`);
  }
  const checked = checkLaunchVideo(sku, video, input.dry_run);
  if (!checked.ok) return checked;
  return {
    ok: true,
    page_id: pageId,
    ad_account_id: isObject(page) ? text(page.ad_account_id) : "",
    page_name: isObject(page) ? text(page.display_name) || fanpage : fanpage,
    post_path: postPath,
    post_vi_path: postViPath(post),
    video: checked.video,
    warnings_vi: checked.warnings_vi,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// launch-plan: dedupe both steps and choose where this run starts

export interface LaunchPlanInput {
  sku: string;
  fanpage: string;
  dry_run: boolean;
  now: string;
  sku_pattern?: string | null;
  rows: readonly OutboundRow[];
  /** `post_km` of the fanpage, already filled and ending with `(SKU)`. */
  post_km: string;
  target: { slot_at: string; run_at: string; late: boolean; late_minutes: number; warning_vi?: string | null };
  inputs: { page_id: string; page_name?: string | null; post_path?: string | null; video: LaunchVideo };
  warnings_vi?: readonly string[];
  /** Post run of the slot (`target.run_no` of launch-target): keys `...:NN`; default 01 (P5 rows without `NN` are run 01). */
  run_no?: number;
  /** Post the run publishes (dry-run file only); default 01. */
  post?: number;
}

/** One chunked-upload session on the Page: the video object exists from `start`; `finish` publishes it. */
export interface UploadSession {
  video_id: string;
  upload_session_id: string;
}

/** Bytes `start_offset` (inclusive) to `end_offset` (exclusive) of the video, as Meta answers them. */
export interface ChunkRange {
  start_offset: number;
  end_offset: number;
}

/** Where the transfer loop is: the range to send next, the try at this range, transfer calls so far, resume probe or not. */
export interface TransferState extends ChunkRange {
  attempt: number;
  calls: number;
  resume: boolean;
}

export interface LaunchPlan {
  ok: true;
  dry_run: boolean;
  next: LaunchStep;
  keys: { video_upload: string; post: string };
  decisions: { video_upload: OutboundDecisionResult; post: OutboundDecisionResult };
  /** Rows to insert now: dry-run `done` rows and repairs of `started` rows that already have an id. */
  records_now: OutboundRecord[];
  /** `started` rows to insert right before each real call (null when the row already exists). */
  records: { video_upload: OutboundRecord | null; post: OutboundRecord | null };
  upload: { path: string; file_size: number };
  /** The session of a `video_upload` row that is done (from its `external_id`), null when a new one must be opened. */
  upload_session: UploadSession | null;
  /** `resume`: the first transfer (a probe from byte 0; Meta answers where it stands). */
  transfer: TransferState | null;
  post_video_id: string | null;
  /** When the post call was (last) made: the start of the wait for `ready`. */
  post_started_at: string | null;
  lookup: { since: string; until: string; since_unix: number; until_unix: number; video_id: string | null } | null;
  after_lookup_miss: LaunchStep | null;
  warnings_vi: string[];
  dry_run_file: { path: string; content: Record<string, unknown> } | null;
}

export type LaunchPlanResult = LaunchPlan | LaunchFailure;

const UPLOAD_ID_SEPARATOR = ":";
const DIGITS = /^\d+$/;

/** `external_id` of a `video_upload` row: `<video_id>:<upload_session_id>` (short; both are Meta numeric ids). */
export const uploadExternalId = (session: UploadSession): string => `${session.video_id}${UPLOAD_ID_SEPARATOR}${session.upload_session_id}`;

/** Reads `<video_id>:<upload_session_id>`; anything else (an old resumable handle `4:...`, `DRY_RUN`) is null. */
export function parseUploadExternalId(value: unknown): UploadSession | null {
  const parts = text(value).split(UPLOAD_ID_SEPARATOR);
  if (parts.length !== 2 || !parts.every((part) => DIGITS.test(part))) return null;
  return { video_id: parts[0] as string, upload_session_id: parts[1] as string };
}

function rowTimeIso(row: OutboundRow | null): string | null {
  for (const value of [row?.created_at, row?.updated_at]) {
    const ms = Date.parse(text(value));
    if (!Number.isNaN(ms)) return toScheduleIso(ms);
  }
  return null;
}

/** `04_launch/dry_run_<YYYYMMDD_HHmmss>.json`; a run NN >= 02 adds `_run_NN` so each run has its own file. */
function dryRunFileName(nowMs: number, run: number): string {
  const local = toScheduleIso(nowMs);
  const stamp = `${local.slice(0, 10).replace(/-/g, "")}_${local.slice(11, 19).replace(/:/g, "")}`;
  const suffix = run === DEFAULT_POST_RUN ? "" : `${DRY_RUN_RUN_SUFFIX}${versionLabel(run)}`;
  return `${DRY_RUN_DIR}/${DRY_RUN_PREFIX}${stamp}${suffix}.json`;
}

function dryRunContent(input: LaunchPlanInput, upload: OutboundDecisionResult, post: OutboundDecisionResult, nowMs: number): Record<string, unknown> {
  const { page_id: pageId, video } = input.inputs;
  const videosUrl = `${GRAPH_API_BASE}/${pageId}/videos`;
  return {
    dry_run: true,
    note_vi:
      "Chạy thử (meta_dry_run = true): không gửi gì lên Meta. Đây là các lệnh và tham số một lượt chạy thật sẽ gửi (tải nhiều phần upload_phase, quyết định 0009 cập nhật 2026-11-27). Mỗi lệnh tới /videos do sub-workflow meta_page_post gửi bằng Page token nó vừa lấy; token không ghi ở đây.",
    created_at: toScheduleIso(nowMs),
    sku: input.sku,
    fanpage: input.fanpage,
    run_no: input.run_no ?? DEFAULT_POST_RUN,
    post: input.post ?? FIRST_VERSION,
    page_name: text(input.inputs.page_name) || input.fanpage,
    page_id: pageId,
    slot_at: input.target.slot_at,
    run_at: input.target.run_at,
    late_minutes: input.target.late_minutes,
    warning_vi: input.target.warning_vi ?? null,
    warnings_vi: [...(input.warnings_vi ?? [])],
    video: { path: video.path, name: video.name, bytes: video.bytes, file_type: video.file_type },
    post_path: input.inputs.post_path ?? null,
    post_text: input.post_km,
    steps: [
      {
        action: OutboundAction.VideoUpload,
        idempotency_key: upload.key,
        decision: upload.decision,
        external_id_vi: "<video_id>:<upload_session_id> ghi ngay khi start trả lời",
        chunks: {
          max_chunk_bytes: VIDEO_CHUNK_MAX_BYTES,
          meta_example_chunk_bytes: META_EXAMPLE_CHUNK_BYTES,
          count_estimate: Math.ceil(video.bytes / META_EXAMPLE_CHUNK_BYTES),
          note_vi: `Số phần thật do Meta quyết qua end_offset mỗi lần trả lời; ước tính theo phần 50 MiB trong ví dụ của Meta. host_bridge đọc tối đa ${VIDEO_CHUNK_MAX_BYTES} byte một phần.`,
        },
        requests: [
          { method: "GET", url: `${GRAPH_API_BASE}/${pageId}`, query: { fields: "access_token" }, note_vi: "meta_page_post lấy Page token bằng token System User trước mỗi lệnh /videos bên dưới." },
          { method: "POST", url: videosUrl, form: { upload_phase: "start", file_size: video.bytes }, note_vi: "Trả upload_session_id, video_id, start_offset, end_offset." },
          {
            method: "POST",
            url: videosUrl,
            form: { upload_phase: "transfer", upload_session_id: "<upload_session_id>", start_offset: "<start_offset Meta trả>", video_file_chunk: `<byte start_offset..end_offset-1 của ${video.path}, multipart>` },
            note_vi: `Lặp tới khi start_offset = end_offset = ${video.bytes}. Lỗi tạm: gửi lại phần đó tối đa ${MAX_UPLOAD_ATTEMPTS} lần.`,
          },
        ],
      },
      {
        action: OutboundAction.Post,
        idempotency_key: post.key,
        decision: post.decision,
        requests: [
          { method: "POST", url: videosUrl, form: { upload_phase: "finish", upload_session_id: "<upload_session_id>", description: input.post_km, published: "true" }, note_vi: "Đăng bài; trả success: true. external_id = video_id." },
          {
            method: "GET",
            via: "meta_page_post",
            url: `${GRAPH_API_BASE}/<VIDEO_ID>`,
            query: { fields: "status" },
            note_vi: `Bằng Page token. Hỏi tới khi video_status = ready, tối đa ${VIDEO_PROCESSING_MAX_MIN} phút; Meta chưa đọc được video (#100/33) sau ${MAX_STATUS_UNREADABLE_POLLS} lần thì đi tiếp kèm cảnh báo.`,
          },
          { method: "GET", via: "meta_page_post", url: `${GRAPH_API_BASE}/${pageId}/feed`, query: { fields: "id,message,created_time,object_id,is_published", limit: 25 }, note_vi: "Bằng Page token. Tìm mã bài (object_id = mã video)." },
          {
            method: "GET",
            via: "meta_page_post",
            url: `${GRAPH_API_BASE}/<VIDEO_ID>`,
            query: { fields: "id,created_time,permalink_url" },
            note_vi: `Bằng Page token, mỗi vòng /feed chưa có bài: chưa có permalink thì chờ tiếp, quá ${VIDEO_PROCESSING_MAX_MIN} phút thì dùng đường lùi (Reel không hiện trên /feed): permalink /reel/<id> = Reel, mã Reel là mã video.`,
          },
        ],
      },
    ],
  };
}

/**
 * Both dedupe decisions of the (sku, fanpage) and the step this run starts at (chunked upload, decision 0009 update 2026-11-27).
 * `video_upload` = the session on the Page (`started` before `start`, `done` with `<video_id>:<upload_session_id>` as soon as
 * `start` answers); `post` = `finish`, which publishes that very video (`done` with the video id). Real run: a finished post
 * only waits for the video (`check_video`); a finish that stopped half way is looked up on `/feed` first (`lookup_post`); an open
 * session is resumed (`resume`: probe from byte 0, Meta answers where it stands), never started again; otherwise a new session
 * (`upload`). A `started` upload row without an id gets a new session: the half-made video object is never published.
 * Dry run: every step is written `done` with `DRY_RUN` and the file lists what a real run would send.
 */
export function planLaunch(input: LaunchPlanInput): LaunchPlanResult {
  const { sku, fanpage } = input;
  const post = input.post_km.trim();
  if (post === "") {
    return fail(sku, "LAUNCH_POST_EMPTY", `Bài tiếng Khmer của ${fanpage} rỗng.`, `Chạy lại bước dịch Khmer của SKU ${sku} rồi gõ /retry ${sku}.`);
  }
  if (!post.endsWith(`(${sku})`)) {
    return fail(sku, "LAUNCH_POST_SKU_MISSING", `Bài tiếng Khmer của ${fanpage} không kết thúc bằng (${sku}).`, `Chạy lại bước dịch Khmer của SKU ${sku} rồi gõ /retry ${sku}.`);
  }
  const run = input.run_no ?? DEFAULT_POST_RUN;
  const decide = (action: OutboundAction) => decideOutbound({ sku, fanpage, action, run, sku_pattern: input.sku_pattern, rows: input.rows, dry_run: input.dry_run });
  const upload = decide(OutboundAction.VideoUpload);
  if (!upload.ok) return { ok: false, sku, error: upload.error };
  const postDecision = decide(OutboundAction.Post);
  if (!postDecision.ok) return { ok: false, sku, error: postDecision.error };
  const nowMs = Date.parse(input.now);
  const video = input.inputs.video;
  const warnings = [...(input.warnings_vi ?? [])];
  const base = {
    ok: true as const,
    dry_run: input.dry_run,
    keys: { video_upload: upload.key, post: postDecision.key },
    decisions: { video_upload: upload, post: postDecision },
    upload: { path: video.path, file_size: video.bytes },
    transfer: null,
    lookup: null,
    after_lookup_miss: null,
  };

  if (input.dry_run) {
    const recordsNow = [upload.record, postDecision.record].filter((record): record is OutboundRecord => record !== null);
    return {
      ...base,
      next: LaunchStep.Dry,
      records_now: recordsNow,
      records: { video_upload: null, post: null },
      upload_session: null,
      post_video_id: null,
      post_started_at: null,
      warnings_vi: warnings,
      dry_run_file: { path: dryRunFileName(nowMs, run), content: dryRunContent(input, upload, postDecision, nowMs) },
    };
  }

  const repairs = [upload, postDecision].filter((d) => d.decision === "skip" && d.record !== null).map((d) => d.record as OutboundRecord);
  const session = upload.decision === "skip" ? parseUploadExternalId(upload.external_id) : null;
  const real = { ...base, records_now: repairs, upload_session: session, dry_run_file: null };

  if (postDecision.decision === "skip") {
    return { ...real, next: LaunchStep.CheckVideo, records: { video_upload: null, post: null }, post_video_id: postDecision.external_id, post_started_at: rowTimeIso(postDecision.row) ?? toScheduleIso(nowMs), warnings_vi: warnings };
  }
  if (upload.decision === "skip" && session === null) {
    return fail(
      sku,
      "LAUNCH_UPLOAD_ID_INVALID",
      `Dòng outbound_actions ${upload.key} đã done nhưng external_id không có dạng <video_id>:<upload_session_id> (có thể là handle của cách tải cũ): không nối tiếp được phiên tải.`,
      `Kiểm fanpage không có bài lỗi của ${sku}, sửa dòng ${upload.key} (và dòng ${postDecision.key} nếu có) thành failed rồi gõ /retry ${sku}.`,
    );
  }
  if (upload.decision === "lookup") {
    warnings.push(`Lần trước đã gửi lệnh mở phiên tải video cho ${fanpage} nhưng không nhận được mã phiên: mở phiên mới. Video dở dang của phiên cũ (nếu có) không được đăng.`);
  }
  const uploadRecord = upload.decision === "create" ? upload.record : null;

  if (postDecision.decision === "lookup") {
    const startedMs = Date.parse(rowTimeIso(postDecision.row) ?? input.now);
    const sinceMs = startedMs - FEED_WINDOW_MARGIN_MIN * MS_PER_MINUTE;
    const untilMs = nowMs + FEED_WINDOW_MARGIN_MIN * MS_PER_MINUTE;
    return {
      ...real,
      next: LaunchStep.LookupPost,
      records: { video_upload: uploadRecord, post: null },
      post_video_id: null,
      post_started_at: null,
      lookup: {
        since: toScheduleIso(sinceMs),
        until: toScheduleIso(untilMs),
        since_unix: Math.floor(sinceMs / MS_PER_SECOND),
        until_unix: Math.floor(untilMs / MS_PER_SECOND),
        video_id: session?.video_id ?? null,
      },
      // finish of the same session can only publish that one video: sending it again never makes a second post.
      after_lookup_miss: session ? LaunchStep.Post : LaunchStep.Upload,
      warnings_vi: warnings,
    };
  }
  if (session) {
    return {
      ...real,
      next: LaunchStep.Resume,
      records: { video_upload: null, post: postDecision.record },
      transfer: { start_offset: 0, end_offset: Math.min(video.bytes, RESUME_PROBE_BYTES), attempt: 1, calls: 0, resume: true },
      post_video_id: null,
      post_started_at: null,
      warnings_vi: warnings,
    };
  }
  return { ...real, next: LaunchStep.Upload, records: { video_upload: uploadRecord, post: postDecision.record }, post_video_id: null, post_started_at: null, warnings_vi: warnings };
}

// ---------------------------------------------------------------------------------------------------------------------
// meta-reply: read one Meta answer

export interface MetaRelay {
  statusCode?: number | null;
  body?: unknown;
  /** Set by n8n when the call itself failed (network, timeout). */
  error?: unknown;
}

export interface MetaReplyInput {
  step: MetaStep;
  /** Where meta_page_post stopped (default `meta`: the Meta call was made and `relay` is its answer). */
  stage?: SubStage;
  relay: MetaRelay;
  now: string;
  /** upload_start, upload_transfer: size of the whole file. */
  file_size?: number;
  /** upload_transfer: the range just sent, its try number (1 first), transfer calls before this one, resume probe or not. */
  range?: ChunkRange;
  attempt?: number;
  calls?: number;
  resume?: boolean;
  /** upload_finish: the video of the session; `resent` when finish is sent again after a lookup miss. video_status: poll number (1 first). */
  video_id?: string | null;
  resent?: boolean;
  /** video_status, feed confirm: when the post call was made. */
  started_at?: string | null;
  /** feed lookup: the Page's Reels (`/video_reels`) and videos (`/videos`) lists, read too because a Reel is not on `/feed`. */
  reels_relay?: MetaRelay | null;
  videos_relay?: MetaRelay | null;
  /** video_node: the page (to read a permalink) and whether the status poll could read the video. */
  page_id?: string | null;
  status_readable?: boolean;
  /** feed: `post_km` as sent, the video id when known, and the lookup window. */
  purpose?: FeedPurpose;
  message?: string;
  since?: string | null;
  until?: string | null;
}

export type MetaFailure = { ok: false; outcome: FailureOutcome; fail_actions: OutboundAction[]; error: LogicIssue };
export type MetaReplyResult =
  | { ok: true; session: UploadSession; external_id: string; range: ChunkRange }
  | { ok: true; complete: false; next: ChunkRange; attempt: number; calls: number; resume: boolean }
  | { ok: true; complete: true; calls: number }
  | { ok: true; video_id: string }
  | { ok: true; ready: boolean; video_status: string; proceed?: true; warning_vi?: string }
  | { ok: true; found: true; post_id: string; video_id: string | null; posted_at: string | null; post_kind: PostKind; next: "check_video" | "finish" }
  | { ok: true; found: false; next: "miss" | "wait" | "video" }
  | { ok: true; found: true; post_id: string; video_id: string; posted_at: string | null; post_kind: PostKind; warning_vi: string | null }
  | MetaFailure;

interface MetaErrorInfo {
  transport: boolean;
  status: number | null;
  code: number | null;
  subcode: number | null;
  transient: boolean;
  detail: string;
}

function metaErrorOf(relay: MetaRelay): MetaErrorInfo | null {
  const status = typeof relay.statusCode === "number" ? relay.statusCode : null;
  const body = isObject(relay.body) ? relay.body : {};
  const metaError = isObject(body.error) ? body.error : null;
  if (relay.error !== undefined && relay.error !== null) {
    const message = isObject(relay.error) ? text(relay.error.message) : text(relay.error);
    return { transport: true, status, code: null, subcode: null, transient: true, detail: message || "không gọi được" };
  }
  if (status === null) return { transport: true, status, code: null, subcode: null, transient: true, detail: "không có phản hồi" };
  if (metaError || status < HTTP_OK_MIN || status > HTTP_OK_MAX) {
    const code = metaError && typeof metaError.code === "number" ? metaError.code : null;
    const subcode = metaError && typeof metaError.error_subcode === "number" ? metaError.error_subcode : null;
    const detail = metaError ? `(#${code ?? "?"}${subcode !== null ? `/${subcode}` : ""}) ${text(metaError.message)}` : `HTTP ${status}`;
    return { transport: false, status, code, subcode, transient: metaError?.is_transient === true, detail };
  }
  return null;
}

function metaAction(info: MetaErrorInfo | null, fallback: string): string {
  if (info?.code !== null && info?.code !== undefined) {
    if (META_TOKEN_CODES.includes(info.code)) return "Token Meta hết hạn hoặc sai: tạo lại token System User, cập nhật credential meta_system_user trong n8n, rồi gõ /retry.";
    if (META_PERMISSION_CODES.includes(info.code)) return "System User thiếu quyền trên fanpage (pages_manage_posts, pages_read_engagement, pages_show_list): cấp quyền trong Business Manager rồi gõ /retry.";
    if (META_RATE_CODES.includes(info.code)) return "Meta đang giới hạn số lệnh gọi: chờ khoảng 1 giờ rồi gõ /retry.";
  }
  return fallback;
}

/** `detail` explains a failure Meta did not report itself; `extra` is added after Meta's own error. */
function metaFail(step: MetaStep, outcome: FailureOutcome, failActions: OutboundAction[], code: string, info: MetaErrorInfo | null, detail: string, fallbackAction: string, extra = ""): MetaFailure {
  const where = `Meta, bước ${STEP_LABELS[step]}`;
  const reason = info ? (info.transport ? `không gọi được (${info.detail})` : `trả lỗi ${info.detail}`) : detail;
  return { ok: false, outcome, fail_actions: failActions, error: { code, message_vi: `${where}: ${reason}${extra ? ` — ${extra}` : ""}.`, action_vi: metaAction(info, fallbackAction) } };
}

/** meta_page_post stopped before its Meta call (input refused, no Page token, chunk not readable): nothing was sent to Meta. */
function subStageFail(step: MetaStep, stage: SubStage, relay: MetaRelay, outcome: FailureOutcome, failActions: OutboundAction[], keepNote: string): MetaFailure {
  const info = metaErrorOf(relay);
  const why = info ? (info.transport ? `không gọi được (${info.detail})` : `trả lỗi ${info.detail}`) : "không rõ";
  if (stage === SubStage.PageToken) {
    const message_vi = `Meta, bước lấy Page token (trước khi ${STEP_LABELS[step]}): ${info ? why : "không trả Page token"}.`;
    const action_vi = metaAction(info, `Kiểm System User được giao fanpage này và credential meta_system_user còn hạn, rồi gõ /retry. ${keepNote}`.trim());
    return { ok: false, outcome, fail_actions: failActions, error: { code: "META_PAGE_TOKEN_FAILED", message_vi, action_vi } };
  }
  if (stage === SubStage.VideoRead) {
    return { ok: false, outcome, fail_actions: failActions, error: { code: "LAUNCH_VIDEO_READ_FAILED", message_vi: `Không đọc được phần video qua host_bridge (${info ? why : `HTTP ${relay.statusCode ?? "ERR"}`}).`, action_vi: `Kiểm file video và host_bridge rồi gõ /retry. ${keepNote}` } };
  }
  const message = isObject(relay.error) ? text(relay.error.message) : text(relay.error);
  return { ok: false, outcome, fail_actions: failActions, error: { code: "LAUNCH_SUB_INPUT_INVALID", message_vi: `launch_runner gửi dữ liệu sai cho meta_page_post: ${message || "không rõ"}.`, action_vi: `Kiểm Page id trong sop/fanpages.json, video và post_km rồi gõ /retry. ${keepNote}` } };
}

const isTransient = (info: MetaErrorInfo) =>
  info.transport ||
  info.transient ||
  (info.status !== null && info.status >= HTTP_SERVER_ERROR_MIN) ||
  (info.code !== null && META_TRANSIENT_CODES.includes(info.code)) ||
  [info.code, info.subcode].some((value) => value !== null && META_UPLOAD_RETRY_CODES.includes(value));

/** Meta sends offsets as strings ("0") or numbers; anything else is NaN. */
function offsetOf(value: unknown): number {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : Number.NaN;
  const raw = text(value);
  return DIGITS.test(raw) ? Number(raw) : Number.NaN;
}

type RangeCheck = { ok: true; range: ChunkRange; complete: boolean } | { ok: false; code: string; detail: string };

/** A range Meta wants next: inside the file, not reversed, at most one chunk; `start = end = file_size` means every byte is there. */
function checkRange(startRaw: unknown, endRaw: unknown, fileSize: number): RangeCheck {
  const start = offsetOf(startRaw);
  const end = offsetOf(endRaw);
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || end > fileSize || (start === end && end !== fileSize)) {
    return { ok: false, code: "META_UPLOAD_RANGE_INVALID", detail: `trả khoảng byte không hợp lệ (start_offset ${text(startRaw) || "?"}, end_offset ${text(endRaw) || "?"}, file ${fileSize} byte)` };
  }
  if (end - start > VIDEO_CHUNK_MAX_BYTES) {
    return { ok: false, code: "META_UPLOAD_CHUNK_TOO_LARGE", detail: `đòi một phần ${end - start} byte, lớn hơn giới hạn ${VIDEO_CHUNK_MAX_BYTES} byte của host_bridge` };
  }
  return { ok: true, range: { start_offset: start, end_offset: end }, complete: start === end };
}

function readStart(input: MetaReplyInput): MetaReplyResult {
  const step = MetaStep.UploadStart;
  const again = "Gõ /retry để mở phiên tải mới (chưa có bài nào được đăng).";
  const stage = input.stage ?? SubStage.Meta;
  if (stage !== SubStage.Meta) return subStageFail(step, stage, input.relay, FailureOutcome.Failed, [OutboundAction.VideoUpload], "");
  const info = metaErrorOf(input.relay);
  // Whatever went wrong, nothing is published before finish: the row fails and the next run opens a new session.
  if (info) return metaFail(step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_FAILED", info, "", again);
  const body = isObject(input.relay.body) ? input.relay.body : {};
  const session = { video_id: text(body.video_id), upload_session_id: text(body.upload_session_id) };
  if (!DIGITS.test(session.video_id) || !DIGITS.test(session.upload_session_id)) {
    return metaFail(step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_FAILED", null, "không trả upload_session_id hoặc video_id", again);
  }
  const range = checkRange(body.start_offset, body.end_offset, input.file_size ?? 0);
  if (!range.ok) return metaFail(step, FailureOutcome.Failed, [OutboundAction.VideoUpload], range.code, null, range.detail, again);
  if (range.range.start_offset !== 0 || range.complete) {
    return metaFail(step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_RANGE_INVALID", null, `phiên mới không bắt đầu từ byte 0 (start_offset ${range.range.start_offset})`, again);
  }
  return { ok: true, session, external_id: uploadExternalId(session), range: range.range };
}

function readTransfer(input: MetaReplyInput): MetaReplyResult {
  const step = MetaStep.UploadTransfer;
  const fileSize = input.file_size ?? 0;
  const sent = input.range ?? { start_offset: 0, end_offset: 0 };
  const attempt = input.attempt ?? 1;
  const calls = (input.calls ?? 0) + 1;
  const resume = input.resume === true;
  const keep = "Gõ /retry: hệ thống nối tiếp phiên tải cũ, không mở phiên mới.";
  const stage = input.stage ?? SubStage.Meta;
  if (stage !== SubStage.Meta) return subStageFail(step, stage, input.relay, FailureOutcome.None, [], "Phiên tải được giữ để nối tiếp.");
  if (calls >= MAX_TRANSFER_CALLS) {
    return metaFail(step, FailureOutcome.None, [], "META_UPLOAD_TOO_MANY_CALLS", null, `đã gửi ${calls} lệnh transfer mà chưa xong`, keep);
  }
  const moveTo = (check: RangeCheck, nextAttempt: number): MetaReplyResult => {
    if (!check.ok) return metaFail(step, FailureOutcome.None, [], check.code, null, check.detail, keep);
    if (check.complete) return { ok: true, complete: true, calls };
    return { ok: true, complete: false, next: check.range, attempt: nextAttempt, calls, resume: false };
  };
  const info = metaErrorOf(input.relay);
  if (!info) {
    const body = isObject(input.relay.body) ? input.relay.body : {};
    const check = checkRange(body.start_offset, body.end_offset, fileSize);
    if (check.ok && !check.complete && check.range.start_offset <= sent.start_offset) {
      return metaFail(step, FailureOutcome.None, [], "META_UPLOAD_STALLED", null, `nhận phần ${sent.start_offset}..${sent.end_offset} nhưng không tiến (start_offset ${check.range.start_offset})`, keep);
    }
    return moveTo(check, 1);
  }
  const body = isObject(input.relay.body) ? input.relay.body : {};
  const metaError = isObject(body.error) ? body.error : {};
  const errorData = isObject(metaError.error_data) ? metaError.error_data : null;
  const canTryAgain = attempt < MAX_UPLOAD_ATTEMPTS;
  // 1363037 (Video API error codes): Meta got another start_offset than it expects and says in error_data which range it wants.
  if (errorData && "start_offset" in errorData) {
    const check = checkRange(errorData.start_offset, errorData.end_offset, fileSize);
    if (check.ok && canTryAgain) return moveTo(check, attempt + 1);
    if (!check.ok) return metaFail(step, FailureOutcome.None, [], check.code, info, "", keep, check.detail);
  }
  if (isTransient(info) && canTryAgain) return { ok: true, complete: false, next: { start_offset: sent.start_offset, end_offset: sent.end_offset }, attempt: attempt + 1, calls, resume };
  if (resume) {
    return metaFail(
      step,
      FailureOutcome.Failed,
      [OutboundAction.VideoUpload],
      "META_UPLOAD_SESSION_LOST",
      info,
      "",
      "Gõ /retry để tải lại video bằng phiên mới.",
      "phiên tải cũ không nối tiếp được; /retry sẽ mở phiên mới (video dở dang của phiên cũ không được đăng)",
    );
  }
  return metaFail(step, FailureOutcome.None, [], "META_UPLOAD_FAILED", info, "", keep, `phần ${sent.start_offset}..${sent.end_offset}, ${attempt} lần gửi`);
}

function readFinish(input: MetaReplyInput): MetaReplyResult {
  const step = MetaStep.UploadFinish;
  const videoId = text(input.video_id);
  const stage = input.stage ?? SubStage.Meta;
  // finish was not sent: the post row fails, the session stays (the next run resumes and sends finish again).
  if (stage !== SubStage.Meta) return subStageFail(step, stage, input.relay, FailureOutcome.Failed, [OutboundAction.Post], "");
  const info = metaErrorOf(input.relay);
  const body = isObject(input.relay.body) ? input.relay.body : {};
  if (!info && (body.success === true || text(body.success) === "true") && DIGITS.test(videoId)) return { ok: true, video_id: videoId };
  const refused = info !== null && !info.transport && info.status !== null && info.status < HTTP_SERVER_ERROR_MIN;
  if (refused && !input.resent) {
    return metaFail(step, FailureOutcome.Failed, [OutboundAction.Post, OutboundAction.VideoUpload], "META_POST_FAILED", info, "", "Sửa theo lỗi trên rồi gõ /retry (video sẽ được tải lại bằng phiên mới).");
  }
  if (refused) {
    return metaFail(
      step,
      FailureOutcome.Unknown,
      [],
      "META_POST_UNCLEAR",
      info,
      "",
      `Mở fanpage tìm bài có video ${videoId}: có thì gõ /retry để tìm lại mã bài; không có thì sửa hai dòng outbound_actions (video_upload, post) của SKU thành failed rồi gõ /retry.`,
      "lệnh finish gửi lại (sau khi không thấy bài trên /feed) bị từ chối; bài có thể đã lên",
    );
  }
  return metaFail(step, FailureOutcome.Unknown, [], "META_POST_UNCLEAR", info, "trả 200 nhưng không có success: true", "Gõ /retry: hệ thống tìm bài trên trang trước, chỉ gửi finish lại khi không thấy.");
}

/** Meta returns `2019-01-02T18:31:28+0000` (Pages guide) or a UNIX time (Post reference): both are read. */
function metaTimeMs(value: unknown): number {
  if (typeof value === "number") return value * MS_PER_SECOND;
  const raw = text(value);
  if (/^\d+$/.test(raw)) return Number(raw) * MS_PER_SECOND;
  return Date.parse(raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
}

const sameMessage = (a: string, b: string) => a.replace(/\r\n/g, "\n").normalize("NFC").trim() === b.replace(/\r\n/g, "\n").normalize("NFC").trim();

const isoOrNull = (ms: number) => (Number.isNaN(ms) ? null : toScheduleIso(ms));

/**
 * The permalink of a video, read only when it clearly names the object: `/reel/<video_id>` → a Reel (its id is the video id);
 * `/<page_id>/posts/<n>` or `permalink.php?story_fbid=<n>&id=<page_id>` → the post `<page_id>_<n>`. Anything else is null.
 */
export function postIdFromPermalink(url: unknown, pageId: string, videoId: string): { kind: "reel" | "post"; post_id: string } | null {
  const raw = text(url);
  if (raw === "") return null;
  let parsed: URL;
  try {
    parsed = new URL(raw, "https://www.facebook.com");
  } catch {
    return null;
  }
  if (!/(^|\.)facebook\.com$/.test(parsed.hostname)) return null;
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length === 2 && parts[0] === "reel" && DIGITS.test(videoId) && parts[1] === videoId) return { kind: PostKind.Reel, post_id: videoId };
  if (!DIGITS.test(pageId)) return null;
  if (parts.length === 3 && parts[0] === pageId && parts[1] === "posts" && DIGITS.test(parts[2] ?? "")) return { kind: PostKind.Post, post_id: `${pageId}_${parts[2]}` };
  if (parts.length === 1 && parts[0] === "permalink.php") {
    const story = parsed.searchParams.get("story_fbid") ?? "";
    if (DIGITS.test(story) && parsed.searchParams.get("id") === pageId) return { kind: PostKind.Post, post_id: `${pageId}_${story}` };
  }
  return null;
}

/** True while `started_at` is known and `VIDEO_PROCESSING_MAX_MIN` have not passed since it. */
function stillWithinWait(input: MetaReplyInput): boolean {
  const startedMs = Date.parse(text(input.started_at));
  const nowMs = Date.parse(input.now);
  if (Number.isNaN(startedMs) || Number.isNaN(nowMs)) return false;
  return nowMs <= startedMs + VIDEO_PROCESSING_MAX_MIN * MS_PER_MINUTE;
}

function readFeed(input: MetaReplyInput): MetaReplyResult {
  const purpose = input.purpose ?? FeedPurpose.Lookup;
  const info = metaErrorOf(input.relay);
  const nowMs = Date.parse(input.now);
  const videoId = text(input.video_id);
  const sinceMs = Date.parse(text(input.since));
  const untilMs = Date.parse(text(input.until));
  const inWindow = (ms: number) => !Number.isNaN(ms) && (Number.isNaN(sinceMs) || ms >= sinceMs) && (Number.isNaN(untilMs) || ms <= untilMs);
  const itemsOf = (relay: MetaRelay | null | undefined) => {
    if (!relay || metaErrorOf(relay)) return null;
    const body = isObject(relay.body) ? relay.body : {};
    return Array.isArray(body.data) ? body.data.filter(isObject) : [];
  };
  // A Reel is not on /feed (GF393): its id is the video id. A Page video counts only with post_km as description (finish sets it).
  const listHit = (relay: MetaRelay | null | undefined, kind: PostKind): MetaReplyResult | null => {
    const items = itemsOf(relay);
    if (!items) return null;
    const timeOf = (item: Record<string, unknown>) => metaTimeMs(item.updated_time ?? item.created_time);
    const textMatches = (item: Record<string, unknown>) => sameMessage(text(item.description), text(input.message)) && text(input.message) !== "";
    const hit =
      kind === PostKind.Reel
        ? items.find((item) => (videoId !== "" && text(item.id) === videoId) || (textMatches(item) && inWindow(timeOf(item))))
        : items.find((item) => textMatches(item) && ((videoId !== "" && text(item.id) === videoId) || inWindow(timeOf(item))));
    if (!hit || !DIGITS.test(text(hit.id))) return null;
    const id = text(hit.id);
    return { ok: true, found: true, post_id: id, video_id: id, posted_at: isoOrNull(timeOf(hit)), post_kind: kind, next: "check_video" };
  };
  const notFound = (): MetaReplyResult => {
    if (purpose === FeedPurpose.Lookup) return { ok: true, found: false, next: "miss" };
    // Not on /feed: the video itself is read next, in every round (a Reel never shows on /feed; LCH-3). That read decides
    // between waiting another round and the end of the wait (readVideoNode).
    return { ok: true, found: false, next: "video" };
  };
  const others = () => (purpose === FeedPurpose.Lookup ? (listHit(input.reels_relay, PostKind.Reel) ?? listHit(input.videos_relay, PostKind.Video)) : null);
  if (info) {
    if (purpose === FeedPurpose.Confirm) return notFound();
    return others() ?? metaFail(MetaStep.Feed, FailureOutcome.Unknown, [], "META_FEED_UNREADABLE", info, "", "Kiểm mạng và quyền đọc fanpage rồi gõ /retry; bài chưa được tạo lại để tránh đăng trùng.");
  }
  const items = itemsOf(input.relay) ?? [];
  const hit =
    (videoId !== "" ? items.find((item) => text(item.object_id) === videoId) : undefined) ??
    items.find((item) => sameMessage(text(item.message), text(input.message)) && inWindow(metaTimeMs(item.created_time)));
  if (!hit || text(hit.id) === "") return others() ?? notFound();
  const foundVideo = text(hit.object_id) || videoId || null;
  return {
    ok: true,
    found: true,
    post_id: text(hit.id),
    video_id: foundVideo,
    posted_at: isoOrNull(metaTimeMs(hit.created_time)),
    post_kind: PostKind.Post,
    next: purpose === FeedPurpose.Lookup && foundVideo ? "check_video" : "finish",
  };
}

/**
 * The video itself (`GET /<VIDEO_ID>?fields=id,created_time,permalink_url`, Page token), read in every round in which `/feed`
 * did not show the post (LCH-3). A Reel permalink gives the Reel (id = video id); a post permalink gives the post id. With no
 * link yet the read waits another round until `VIDEO_PROCESSING_MAX_MIN` after `started_at`; after that the run still ends
 * with the video id as post id and a loud notice, as long as the video is readable (here, or by the status poll before). Only
 * a video unreadable both ways is `META_POST_NOT_FOUND`.
 */
function readVideoNode(input: MetaReplyInput): MetaReplyResult {
  const step = MetaStep.VideoNode;
  const videoId = text(input.video_id);
  const stage = input.stage ?? SubStage.Meta;
  const info = metaErrorOf(input.relay);
  const body = isObject(input.relay.body) ? input.relay.body : {};
  const readable = stage === SubStage.Meta && !info && DIGITS.test(videoId) && text(body.id) === videoId;
  const link = readable ? postIdFromPermalink(body.permalink_url, text(input.page_id), videoId) : null;
  // LCH-3: while the video is young and shows no post link yet, wait another round. Without `started_at` (an old caller) the
  // wait is over, as before.
  if (!link && stillWithinWait(input)) return { ok: true, found: false, next: "wait" };
  if (!readable && input.status_readable !== true) {
    return metaFail(
      step,
      FailureOutcome.None,
      [],
      "META_POST_NOT_FOUND",
      null,
      `video ${videoId || "?"} không đọc được (cả trạng thái lẫn chính video${info ? `: ${info.detail}` : ""}) và không thấy trên /feed sau ${VIDEO_PROCESSING_MAX_MIN} phút`,
      "Mở fanpage kiểm video: có thì gõ /retry để đọc lại; không có thì sửa hai dòng outbound_actions (video_upload, post) của SKU thành failed rồi gõ /retry.",
    );
  }
  const posted_at = readable ? isoOrNull(metaTimeMs(body.created_time)) : null;
  if (link) return { ok: true, found: true, post_id: link.post_id, video_id: videoId, posted_at, post_kind: link.kind, warning_vi: null };
  return {
    ok: true,
    found: true,
    post_id: videoId,
    video_id: videoId,
    posted_at,
    post_kind: PostKind.Video,
    warning_vi: `Video ${videoId} đã lên trang nhưng chưa tìm được mã bài (không có trên /feed, permalink không chỉ ra bài): post_history tạm ghi mã video. P6 phải tìm mã bài thật hoặc dùng video_id trước khi tạo quảng cáo.`,
  };
}

/**
 * Reads one Meta answer of launch_runner and says what it leaves behind. `start` problems fail the upload row (nothing is
 * published before finish; a new session is safe). `transfer` follows Meta's ranges: every accepted reply must advance, a
 * transient error resends the same range and a 1363037 error moves to the range Meta names, both up to `MAX_UPLOAD_ATTEMPTS`;
 * a stop keeps the session for the next run, except a resume probe Meta cannot place (the old session is gone: new one next
 * time). `finish` refused fails both rows; unclear keeps the post `started` for the `/feed` lookup; a refused finish that was
 * sent again is unclear too (the post may be up). Once the post exists nothing is undone (`none`).
 */
export function metaReply(input: MetaReplyInput): MetaReplyResult {
  const info = metaErrorOf(input.relay);
  const body = isObject(input.relay.body) ? input.relay.body : {};
  switch (input.step) {
    case MetaStep.UploadStart:
      return readStart(input);
    case MetaStep.UploadTransfer:
      return readTransfer(input);
    case MetaStep.UploadFinish:
      return readFinish(input);
    case MetaStep.VideoStatus: {
      const status = isObject(body.status) ? text(body.status.video_status) : "";
      const stage = input.stage ?? SubStage.Meta;
      if (stage !== SubStage.Meta) return subStageFail(input.step, stage, input.relay, FailureOutcome.None, [], "Bài đã đăng; không đụng dòng outbound_actions nào.");
      if (info) {
        const notReadable = info.code === META_NOT_READABLE.code && info.subcode === META_NOT_READABLE.subcode;
        if (!notReadable && !isTransient(info)) {
          return metaFail(input.step, FailureOutcome.None, [], "META_VIDEO_STATUS_UNREADABLE", info, "", "Bài đã đăng. Kiểm mạng rồi gõ /retry để hỏi lại trạng thái video.");
        }
        // finish already succeeded for this video: an object Meta cannot show yet is waited for, then the post is looked up anyway.
        if ((input.attempt ?? 1) < MAX_STATUS_UNREADABLE_POLLS) return { ok: true, ready: false, video_status: "unreadable" };
        const reason = info.transport ? `không gọi được (${info.detail})` : `lỗi ${info.detail}`;
        return {
          ok: true,
          ready: false,
          video_status: "unreadable",
          proceed: true,
          warning_vi: `Video ${text(input.video_id) || "vừa đăng"}: trạng thái xử lý chưa đọc được, kiểm trang (Meta ${reason} sau ${MAX_STATUS_UNREADABLE_POLLS} lần hỏi). Lệnh finish đã thành công, nhưng chưa biết video có xử lý xong không: mở fanpage xem video chạy được.`,
        };
      }
      if (VIDEO_BROKEN.includes(status)) {
        return metaFail(input.step, FailureOutcome.None, [], "META_VIDEO_FAILED", null, `video_status = ${status}`, "Mở fanpage, xóa bài lỗi, sửa hai dòng outbound_actions (video_upload, post) của SKU thành failed rồi gõ /retry.");
      }
      if (status === VIDEO_READY) return { ok: true, ready: true, video_status: status };
      const startedMs = Date.parse(text(input.started_at) || input.now);
      if (Date.parse(input.now) > startedMs + VIDEO_PROCESSING_MAX_MIN * MS_PER_MINUTE) {
        return metaFail(input.step, FailureOutcome.None, [], "META_VIDEO_TIMEOUT", null, `sau ${VIDEO_PROCESSING_MAX_MIN} phút video vẫn ở trạng thái "${status || "không rõ"}"`, "Bài đã đăng. Chờ thêm rồi gõ /retry để hỏi lại trạng thái video.");
      }
      return { ok: true, ready: false, video_status: status || "unknown" };
    }
    case MetaStep.Feed:
      return readFeed(input);
    case MetaStep.VideoNode:
      return readVideoNode(input);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// launch-finish: what to write once the post is up (or the dry run is written)

export interface LaunchFinishInput {
  sku: string;
  fanpage: string;
  page_name?: string | null;
  dry_run: boolean;
  now: string;
  /**
   * `sku_status`: `skus.status` when the run started (launch-target's `target.sku_status`); a dry run keeps it.
   * `slots`: `schedule_slots` rows of the SKU read at the start of the run (this slot still `reserved` or `dry_run` in them);
   * inside `target` (a passthrough object) so that an older host_bridge still accepts the body (TSK-1, Task 5).
   */
  target: {
    slot_at: string;
    run_at: string;
    late: boolean;
    late_minutes: number;
    warning_vi?: string | null;
    sku_status?: string | null;
    slots?: readonly { sku?: string | null; fanpage?: string | null; slot_at?: string | null; state?: string | null; run_no?: number | string | null; kind?: string | null }[] | null;
  };
  /** Post run of the slot (LCH-2): run NN >= 02 never changes `skus.status`; default 01. `post`: only for the notice. */
  run_no?: number;
  post?: number;
  post_id: string | null;
  video_id?: string | null;
  /** `created_time` of the post on Meta, any Meta time format. */
  posted_at?: string | number | null;
  /** `03_content/post_vi.txt`: the opening line is compared in Vietnamese (`/logic/check-opening`). */
  post_vi?: string | null;
  history: readonly { post_id?: string | null }[];
  /** What the post id is (`/logic/meta-reply`); blank = a feed post. post_history has no column for it: the notice says it. */
  post_kind?: PostKind | null;
  dry_run_path?: string | null;
  warnings_vi?: readonly string[];
}

export type LaunchFinishResult =
  | {
      ok: true;
      history_row: { fanpage: string; sku: string; opening_line: string; post_id: string; posted_at: string } | null;
      slot: { state: typeof SlotState.Used | typeof SlotState.DryRun; used_at: string };
      sku_status: string;
      /** False for a run NN >= 02: `skus.status` belongs to the default flow and is not written (TSK-1). */
      update_sku: boolean;
      run_no: number;
      /** TSK-1 (Task 5): the default flow's post task (`post` 01) is done: a real post and no other slot of the SKU left to post. */
      post_done: boolean;
      notice_vi: string;
    }
  | LaunchFailure;

/** Slot states still waiting to be posted (a dry run slot is posted for real once dry run is off). */
const PENDING_SLOT_STATES: readonly string[] = [SlotState.Reserved, SlotState.DryRun];

/**
 * True when, besides the slot just posted, the SKU has no slot of this run left to post (no slot rows given: not known, false).
 * `pending`: the slot states still to post; a dry run of run NN counts only `reserved` (its `dry_run` slots are done in dry run).
 */
function lastSlotPosted(input: LaunchFinishInput, pending: readonly string[] = PENDING_SLOT_STATES): boolean {
  const slots = input.target.slots;
  if (!slots) {
    return false;
  }
  const sku = text(input.sku).toUpperCase();
  const thisSlotMs = Date.parse(input.target.slot_at);
  const run = input.run_no ?? DEFAULT_POST_RUN;
  // Only the slots of this run count (P5 slots without run_no are run 01); an unreadable run is pending (not done).
  const sameRun = (slot: { run_no?: number | string | null }) => {
    const read = slotRunOf({ slot_at: "", sku, fanpage: "", state: SlotState.Reserved, run_no: slot.run_no });
    return !read.ok || read.run_no === run;
  };
  // Camp slots (ADS-1) are another queue: only post slots (blank kind too) keep the post task open; an unreadable kind does.
  const isCamp = (slot: { kind?: string | null }) => slotKindOf({ slot_at: "", sku, fanpage: "", state: SlotState.Reserved, kind: slot.kind }) === SlotKind.Ads;
  return !slots.some(
    (slot) =>
      text(slot.sku).toUpperCase() === sku &&
      !isCamp(slot) &&
      pending.includes(text(slot.state)) &&
      sameRun(slot) &&
      !(text(slot.fanpage) === input.fanpage && Date.parse(text(slot.slot_at)) === thisSlotMs),
  );
}

/** First line with letters of the Vietnamese post (drafts' `opening_line` is its first sentence or line). */
export function openingLine(post: string): string {
  return (
    post
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => normaliseOpening(line) !== "") ?? ""
  );
}

/**
 * The end of one launch: slot `used` at `run_at` (catch-up spacing reads it), SKU `launching`, a `post_history` row for a real
 * post (read before write by `post_id`; none for a dry run, it would block the opening line for 60 days), and the notice.
 * A dry run consumes nothing: the slot becomes `dry_run` (due again once dry run is off) and the SKU keeps its status.
 */
export function launchFinish(input: LaunchFinishInput): LaunchFinishResult {
  const { sku, fanpage } = input;
  const page = text(input.page_name) || fanpage;
  const run = input.run_no ?? DEFAULT_POST_RUN;
  const isRun = run !== DEFAULT_POST_RUN;
  const runLabel = isRun ? `, lượt đăng ${versionLabel(run)} · bài ${versionLabel(input.post ?? FIRST_VERSION)}` : "";
  const slotLabel = `${scheduleLabel(Date.parse(input.target.slot_at))}${runLabel}`;
  const extra = [input.target.late && input.target.warning_vi ? `⚠️ ${input.target.warning_vi}` : "", ...(input.warnings_vi ?? []).map((w) => `⚠️ ${w}`)].filter(Boolean);
  const slot = { state: SlotState.Used, used_at: input.target.run_at } as const;
  if (input.dry_run) {
    const before = text(input.target.sku_status);
    const kept = isRun || LAUNCHABLE_STATUSES.includes(before) ? before : DRY_RUN_KEPT_STATUS;
    const reopen = "chạy thử không dùng mất ô giờ. Khi Bắp Đại Ca tắt chạy thử (meta_dry_run = false), ô giờ này mở lại và được đăng thật (đăng bù nếu đã qua giờ).";
    // A post task (run 01 included) ends once each of its slots has been dry-run, so it never holds the SKU's post lane
    // for ever and a queued /post run can start. A run NN >= 02 is then not posted for real (a slot of run NN runs only while
    // its task runs); the run 01 slots stay `dry_run` and are posted for real once dry run is off.
    const runDone = lastSlotPosted(input, [SlotState.Reserved]);
    const runLine = runDone
      ? `Trạng thái chính của SKU ${sku} không đổi. Lượt đăng ${versionLabel(run)} đã chạy thử hết các ô và kết thúc: khi tắt chạy thử, lượt này không tự đăng thật; muốn đăng thật thì gõ /post ${sku} sau khi tắt chạy thử.`
      : `Trạng thái chính của SKU ${sku} không đổi: ${reopen}`;
    const lines = [
      `🧪 CHẠY THỬ (meta_dry_run = true), không gửi gì lên Meta: SKU ${sku} · ${page} · ô ${slotLabel}.`,
      `Đã ghi ${text(input.dry_run_path)} với video, Page id và nội dung bài sẽ gửi. Mở file để duyệt trước khi Bắp Đại Ca tắt chạy thử.`,
      isRun ? runLine : `SKU ${sku} vẫn ở ${kept}: ${reopen}`,
      ...extra,
    ];
    return {
      ok: true,
      history_row: null,
      slot: { state: SlotState.DryRun, used_at: input.target.run_at },
      sku_status: kept,
      update_sku: !isRun,
      run_no: run,
      post_done: runDone,
      notice_vi: lines.join("\n"),
    };
  }
  const postId = text(input.post_id);
  if (postId === "") {
    return fail(sku, "LAUNCH_POST_ID_MISSING", `Đã đăng lên ${fanpage} nhưng chưa có mã bài để lưu post_history.`, `Gõ /retry ${sku} để tìm lại mã bài.`);
  }
  const postedMs = metaTimeMs(input.posted_at);
  const known = input.history.some((row) => text(row.post_id) === postId);
  const historyRow = known ? null : { fanpage, sku, opening_line: openingLine(text(input.post_vi)), post_id: postId, posted_at: toScheduleIso(Number.isNaN(postedMs) ? Date.parse(input.now) : postedMs) };
  const head = (() => {
    if (input.post_kind === PostKind.Reel) {
      return [`✅ Đã đăng SKU ${sku} lên ${page} dạng Reel (ô ${slotLabel}).`, `Mã Reel (= mã video): ${postId}.`, "ℹ️ P6: kiểm quảng cáo cần object_story_id hay video_id cho Reel này."];
    }
    if (input.post_kind === PostKind.Video) {
      return [
        `✅ Đã đăng SKU ${sku} lên ${page} (ô ${slotLabel}).`,
        `Mã video: ${postId}.`,
        `⚠️ post_history tạm ghi mã video ${postId} vì chưa tìm được mã bài thật (không có trên /feed, permalink không chỉ ra bài): P6 phải tìm mã bài (object_story_id) hoặc dùng video_id trước khi tạo quảng cáo.`,
      ];
    }
    return [`✅ Đã đăng SKU ${sku} lên ${page} (ô ${slotLabel}).`, `Mã bài: ${postId}${text(input.video_id) ? ` · mã video: ${text(input.video_id)}` : ""}.`];
  })();
  const statusLine = isRun ? `Trạng thái chính của SKU ${sku} không đổi (lượt đăng ${versionLabel(run)} là task riêng).` : `SKU ${sku}: ${LAUNCHED_STATUS}.`;
  const lines = [...head, statusLine, ...extra];
  const skuStatus = isRun ? text(input.target.sku_status) : LAUNCHED_STATUS;
  return { ok: true, history_row: historyRow, slot, sku_status: skuStatus, update_sku: !isRun, run_no: run, post_done: lastSlotPosted(input), notice_vi: lines.join("\n") };
}
