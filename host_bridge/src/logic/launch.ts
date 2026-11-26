/**
 * launch_runner rules (SCH-1, LCH-1; P5 Task 8): steps 1-2 of docs/contracts/launch_meta_pancake.md, `video_upload` then
 * `post`. The workflow only reshapes data: which slot runs, what the run needs, which step comes next, how to read each Meta
 * answer and what to write at the end are decided here. Pure: `now` and every row are passed in.
 * Meta order (decision 0009): resumable upload → handle `h` → `POST /<PAGE_ID>/videos` (the post) → wait for `ready` → post id
 * from `/feed`. Tokens never reach host_bridge: n8n keeps them in its credentials.
 */
import type { LogicIssue } from "./issue.js";
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";
import { normaliseOpening } from "./opening.js";
import { OutboundAction, type OutboundDecisionResult, type OutboundRecord, type OutboundRow, decideOutbound } from "./outbound.js";
import { type ScheduleSlotRow, SlotState, dueSlots, scheduleLabel, toScheduleIso } from "./schedule.js";

/** Settings row that keeps launch_runner to one run at a time (n8n has no per-workflow concurrency setting). */
export const LAUNCH_LOCK_KEY = "launch_lock";
/** A lock older than this is a dead run (the workflow's executionTimeout is 60 minutes). */
export const LAUNCH_LOCK_LEASE_MIN = 65;
const LOCK_SEPARATOR = "|";
/** `skus.status` whose reserved slots may run; `launching` covers the 2nd, 3rd... fanpage of a SKU. */
export const LAUNCHABLE_STATUSES: readonly string[] = ["scheduled", "launching"];
export const LAUNCHED_STATUS = "launching";
/** Pinned Graph version (launch_meta_pancake.md, "Đã kiểm"); the workflow URLs use the same base. */
export const GRAPH_API_BASE = "https://graph.facebook.com/v27.0";
/** Video API error codes 1363022 (min 1 KB) and 1363023 (max 2 GB). */
export const VIDEO_MIN_BYTES = 1024;
export const VIDEO_MAX_BYTES = 2 * 1024 ** 3;
export const MAX_UPLOAD_ATTEMPTS = 3;
/** How long the run waits for `video_status = ready` and for the post on `/feed`, from the post call. */
export const VIDEO_PROCESSING_MAX_MIN = 20;
/** The lookup window around a post that stopped half way. */
export const FEED_WINDOW_MARGIN_MIN = 5;
export const DRY_RUN_DIR = "04_launch";
const DRY_RUN_PREFIX = "dry_run_";
const POST_FILE_NAME = "post_km.txt";
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1000;
const HTTP_OK_MIN = 200;
const HTTP_OK_MAX = 299;
const HTTP_SERVER_ERROR_MIN = 500;

export const LaunchStep = { Dry: "dry", Upload: "upload", Post: "post", LookupPost: "lookup_post", CheckVideo: "check_video" } as const;
export type LaunchStep = (typeof LaunchStep)[keyof typeof LaunchStep];
export const MetaStep = {
  UploadSession: "upload_session",
  UploadFile: "upload_file",
  UploadOffset: "upload_offset",
  Post: "post",
  VideoStatus: "video_status",
  Feed: "feed",
} as const;
export type MetaStep = (typeof MetaStep)[keyof typeof MetaStep];
/** What a failed step leaves in `outbound_actions`: `failed` (safe to create again), `unknown` (keep `started`: look up first), `none` (the post exists: touch nothing). */
export const FailureOutcome = { Failed: "failed", Unknown: "unknown", None: "none" } as const;
export type FailureOutcome = (typeof FailureOutcome)[keyof typeof FailureOutcome];
export const FeedPurpose = { Lookup: "lookup", Confirm: "confirm" } as const;
export type FeedPurpose = (typeof FeedPurpose)[keyof typeof FeedPurpose];

const VIDEO_TYPES: Readonly<Record<string, string>> = { ".mp4": "video/mp4", ".mov": "video/quicktime" };
/** Resumable Upload API `file_type` lists `video/mp4` only (launch_meta_pancake.md); `.mov` waits for Bắp Đại Ca. */
const REAL_VIDEO_TYPES: readonly string[] = ["video/mp4"];
const VIDEO_READY = "ready";
const VIDEO_BROKEN: readonly string[] = ["error", "upload_failed", "expired"];
/** Meta error codes: token, permission, rate limit, transient. */
const META_TOKEN_CODES: readonly number[] = [102, 190];
const META_PERMISSION_CODES: readonly number[] = [10, 200, 270, 3, 368];
const META_RATE_CODES: readonly number[] = [4, 17, 32, 613, 80001];
const META_TRANSIENT_CODES: readonly number[] = [1, 2];
const STEP_LABELS: Readonly<Record<MetaStep, string>> = {
  upload_session: "mở phiên tải video",
  upload_file: "tải video",
  upload_offset: "hỏi vị trí tải tiếp",
  post: "đăng bài kèm video",
  video_status: "chờ Meta xử lý video",
  feed: "tìm bài trên trang",
};

type Settings = Readonly<Record<string, unknown>>;
export type LaunchFailure = { ok: false; sku: string | null; error: LogicIssue };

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

const sameInstant = (a: string, b: string) => Date.parse(a) === Date.parse(b);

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
}

export interface LaunchTarget {
  sku: string;
  fanpage: string;
  /** `id` of the `schedule_slots` row to mark `used`. */
  slot_id: unknown;
  slot_at: string;
  run_at: string;
  late: boolean;
  late_minutes: number;
  warning_vi: string | null;
  sku_status: string;
  video_file: string;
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
      app_id: string | null;
      target: LaunchTarget;
      next_slot_at: string | null;
    }
  | LaunchFailure;

function lockHeld(value: unknown, executionId: string, nowMs: number): boolean {
  const [owner = "", until = ""] = text(value).split(LOCK_SEPARATOR);
  const untilMs = Date.parse(until);
  return owner !== "" && owner !== executionId && !Number.isNaN(untilMs) && untilMs > nowMs;
}

/**
 * The slot launch_runner posts in this run: `launch_paused` and a live lock stop it; only reserved slots of SKUs that are
 * `scheduled`/`launching` queue (a blocked SKU keeps its slot until `/retry` but does not hold the others back); `used`
 * slots of every SKU keep the catch-up spacing of `/logic/due-slots`. `meta_dry_run` blank means true.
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
  const appId = text(settings.meta_app_id);
  if (!dryRun && !/^\d+$/.test(appId)) {
    return fail(null, "META_APP_ID_MISSING", "settings.meta_app_id trống hoặc sai dạng: chạy thật cần mã app Meta để tải video (quyết định 0009).", "Điền mã app Meta (chỉ chữ số) vào settings.meta_app_id.");
  }

  const statusOf = new Map(input.skus.map((row) => [text(row.sku).toUpperCase(), row]));
  const launchable = (sku: string) => LAUNCHABLE_STATUSES.includes(text(statusOf.get(sku.toUpperCase())?.status));
  const queue = input.slots.filter((slot) => slot.state === SlotState.Used || (slot.state === SlotState.Reserved && launchable(slot.sku)));
  const due = dueSlots({ now: input.now, slots: queue, settings });
  if (!due.ok) return { ok: false, sku: null, error: due.error };
  const first = due.due[0];
  if (!first) {
    return { ok: true, run: false, reason: "idle", message_vi: "Chưa có ô giờ nào tới hạn.", next_slot_at: due.next_slot_at };
  }
  const skuRow = statusOf.get(first.sku.toUpperCase()) ?? {};
  const videoFile = text(skuRow.video_file);
  if (videoFile === "") {
    return fail(first.sku, "LAUNCH_VIDEO_FILE_MISSING", `SKU ${first.sku} tới giờ đăng nhưng skus.video_file trống.`, `Gõ /video ${first.sku} để chọn lại video.`);
  }
  const slotRow = input.slots.find((slot) => slot.state === SlotState.Reserved && slot.sku === first.sku && slot.fanpage === first.fanpage && sameInstant(slot.slot_at, first.slot_at));
  const nextSlot = due.next_slot_at;
  return {
    ok: true,
    run: true,
    dry_run: dryRun,
    lock_value: `${text(input.execution_id)}${LOCK_SEPARATOR}${toScheduleIso(nowMs + LAUNCH_LOCK_LEASE_MIN * MS_PER_MINUTE)}`,
    chat_id: chatId,
    sku_pattern: text(settings.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE,
    app_id: appId === "" ? null : appId,
    target: {
      sku: first.sku,
      fanpage: first.fanpage,
      slot_id: slotRow?.id ?? null,
      slot_at: first.slot_at,
      run_at: first.run_at,
      late: first.late,
      late_minutes: first.late_minutes,
      warning_vi: first.warning_vi,
      sku_status: text(skuRow.status),
      video_file: videoFile,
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
  /** Content of `03_content/checks.json` (`/files/read-json`), null when missing. */
  checks: unknown;
  /** Body of `/files/list-videos`, null when it failed. */
  videos: { video?: readonly VideoEntry[]; source?: readonly VideoEntry[] } | null;
  video_file: string;
}

export interface LaunchVideo extends VideoEntry {
  file_type: string;
}

export type LaunchInputsResult =
  | { ok: true; page_id: string; ad_account_id: string; page_name: string; post_path: string; video: LaunchVideo; warnings_vi: string[] }
  | LaunchFailure;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function postPathOf(checks: unknown, fanpage: string): string | null {
  if (!isObject(checks) || checks.ok !== true || !Array.isArray(checks.fanpages)) return null;
  const entry = checks.fanpages.find((page) => isObject(page) && text(page.fanpage).toLowerCase() === fanpage.toLowerCase());
  if (!isObject(entry) || entry.ok !== true || !Array.isArray(entry.files)) return null;
  const path = entry.files.map(text).find((file) => file.endsWith(`/${POST_FILE_NAME}`));
  return path ?? null;
}

const extensionOf = (path: string) => {
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : path.slice(dot).toLowerCase();
};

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
  const postPath = postPathOf(input.checks, fanpage);
  if (postPath === null) {
    return fail(sku, "LAUNCH_CONTENT_NOT_READY", `Bài tiếng Khmer của ${fanpage} chưa đạt kiểm tra (03_content/checks.json thiếu, không đạt hoặc không có fanpage này).`, `Chạy lại bước dịch Khmer của SKU ${sku} rồi gõ /retry ${sku}.`);
  }
  const listed = [...(input.videos?.video ?? []), ...(input.videos?.source ?? [])];
  const video = input.videos ? listed.find((entry) => entry.path === input.video_file) : undefined;
  if (!video) {
    return fail(sku, "LAUNCH_VIDEO_NOT_FOUND", `Không thấy video ${input.video_file} trong thư mục SKU ${sku}.`, `Bỏ video vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ /video ${sku}.`);
  }
  if (!Number.isInteger(video.bytes) || video.bytes < VIDEO_MIN_BYTES || video.bytes > VIDEO_MAX_BYTES) {
    return fail(sku, "LAUNCH_VIDEO_SIZE_INVALID", `Video ${video.name} nặng ${video.bytes} byte, ngoài giới hạn của Meta (1 KB đến 2 GB).`, `Dùng video khác rồi gõ /video ${sku}.`);
  }
  const fileType = VIDEO_TYPES[extensionOf(video.path)] ?? "";
  const warnings: string[] = [];
  if (!REAL_VIDEO_TYPES.includes(fileType)) {
    if (!input.dry_run) {
      return fail(sku, "LAUNCH_VIDEO_TYPE_UNSUPPORTED", `Video ${video.name} không phải .mp4; Resumable Upload của Meta chỉ ghi nhận video/mp4.`, `Đổi video sang .mp4 rồi gõ /video ${sku}, hoặc Bắp Đại Ca quyết cách xử lý .mov.`);
    }
    warnings.push(`Video ${video.name} là .mov: chạy thật sẽ dừng vì Meta chỉ ghi nhận video/mp4.`);
  }
  return {
    ok: true,
    page_id: pageId,
    ad_account_id: isObject(page) ? text(page.ad_account_id) : "",
    page_name: isObject(page) ? text(page.display_name) || fanpage : fanpage,
    post_path: postPath,
    video: { name: video.name, path: video.path, bytes: video.bytes, file_type: fileType },
    warnings_vi: warnings,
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
  app_id?: string | null;
  rows: readonly OutboundRow[];
  /** `post_km` of the fanpage, already filled and ending with `(SKU)`. */
  post_km: string;
  target: { slot_at: string; run_at: string; late: boolean; late_minutes: number; warning_vi?: string | null };
  inputs: { page_id: string; page_name?: string | null; post_path?: string | null; video: LaunchVideo };
  warnings_vi?: readonly string[];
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
  upload: { file_name: string; file_length: number; file_type: string };
  upload_handle: string | null;
  post_video_id: string | null;
  /** When the post call was (last) made: the start of the wait for `ready`. */
  post_started_at: string | null;
  lookup: { since: string; until: string; since_unix: number; until_unix: number } | null;
  after_lookup_miss: LaunchStep | null;
  dry_run_file: { path: string; content: Record<string, unknown> } | null;
}

export type LaunchPlanResult = LaunchPlan | LaunchFailure;

function rowTimeIso(row: OutboundRow | null): string | null {
  for (const value of [row?.created_at, row?.updated_at]) {
    const ms = Date.parse(text(value));
    if (!Number.isNaN(ms)) return toScheduleIso(ms);
  }
  return null;
}

function dryRunFileName(nowMs: number): string {
  const local = toScheduleIso(nowMs);
  const stamp = `${local.slice(0, 10).replace(/-/g, "")}_${local.slice(11, 19).replace(/:/g, "")}`;
  return `${DRY_RUN_DIR}/${DRY_RUN_PREFIX}${stamp}.json`;
}

function dryRunContent(input: LaunchPlanInput, upload: OutboundDecisionResult, post: OutboundDecisionResult, nowMs: number): Record<string, unknown> {
  const { page_id: pageId, video } = input.inputs;
  const appId = text(input.app_id) || "<settings.meta_app_id chưa điền>";
  return {
    dry_run: true,
    note_vi: "Chạy thử (meta_dry_run = true): không gửi gì lên Meta. Đây là các lệnh và tham số một lượt chạy thật sẽ gửi. Token nằm trong credential n8n meta_system_user, không ghi ở đây.",
    created_at: toScheduleIso(nowMs),
    sku: input.sku,
    fanpage: input.fanpage,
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
        requests: [
          { method: "POST", url: `${GRAPH_API_BASE}/${appId}/uploads`, query: { file_name: video.name, file_length: video.bytes, file_type: video.file_type } },
          { method: "POST", url: `${GRAPH_API_BASE}/upload:<UPLOAD_SESSION_ID>`, headers: { file_offset: "0" }, body: `<${video.bytes} byte của ${video.path}>` },
        ],
      },
      {
        action: OutboundAction.Post,
        idempotency_key: post.key,
        decision: post.decision,
        requests: [
          { method: "GET", url: `${GRAPH_API_BASE}/${pageId}`, query: { fields: "access_token" }, note_vi: "Lấy Page token bằng token System User." },
          { method: "POST", url: `${GRAPH_API_BASE}/${pageId}/videos`, form: { fbuploader_video_file_chunk: "<h của bước video_upload>", description: input.post_km, published: "true" } },
          { method: "GET", url: `${GRAPH_API_BASE}/<VIDEO_ID>`, query: { fields: "status" }, note_vi: `Hỏi tới khi video_status = ready, tối đa ${VIDEO_PROCESSING_MAX_MIN} phút.` },
          { method: "GET", url: `${GRAPH_API_BASE}/${pageId}/feed`, query: { fields: "id,message,created_time,object_id,is_published", limit: 100 }, note_vi: "Tìm mã bài (object_id = mã video)." },
        ],
      },
    ],
  };
}

/**
 * Both dedupe decisions of the (sku, fanpage) and the step this run starts at. Real run: a finished post only waits for the
 * video (`check_video`); a post that stopped half way is looked up on `/feed` first (`lookup_post`); otherwise upload (unless
 * a handle is already done) then post. A `started` video upload without a handle starts a new session (nothing exists on the
 * Page yet). Dry run: every step is written `done` with `DRY_RUN` and the file lists what a real run would send.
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
  const decide = (action: OutboundAction) => decideOutbound({ sku, fanpage, action, sku_pattern: input.sku_pattern, rows: input.rows, dry_run: input.dry_run });
  const upload = decide(OutboundAction.VideoUpload);
  if (!upload.ok) return { ok: false, sku, error: upload.error };
  const postDecision = decide(OutboundAction.Post);
  if (!postDecision.ok) return { ok: false, sku, error: postDecision.error };
  const nowMs = Date.parse(input.now);
  const video = input.inputs.video;
  const base = {
    ok: true as const,
    dry_run: input.dry_run,
    keys: { video_upload: upload.key, post: postDecision.key },
    decisions: { video_upload: upload, post: postDecision },
    upload: { file_name: video.name, file_length: video.bytes, file_type: video.file_type },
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
      upload_handle: null,
      post_video_id: null,
      post_started_at: null,
      dry_run_file: { path: dryRunFileName(nowMs), content: dryRunContent(input, upload, postDecision, nowMs) },
    };
  }

  const repairs = [upload, postDecision].filter((d) => d.decision === "skip" && d.record !== null).map((d) => d.record as OutboundRecord);
  const handle = upload.decision === "skip" ? upload.external_id : null;
  const real = { ...base, records_now: repairs, upload_handle: handle, dry_run_file: null };
  const needsUpload = handle === null;
  if (needsUpload && !/^\d+$/.test(text(input.app_id))) {
    return fail(sku, "META_APP_ID_MISSING", "settings.meta_app_id trống hoặc sai dạng: chạy thật cần mã app Meta để tải video (quyết định 0009).", "Điền mã app Meta (chỉ chữ số) vào settings.meta_app_id rồi gõ /retry.");
  }
  const uploadRecord = upload.decision === "create" ? upload.record : null;

  if (postDecision.decision === "skip") {
    return { ...real, next: LaunchStep.CheckVideo, records: { video_upload: null, post: null }, post_video_id: postDecision.external_id, post_started_at: rowTimeIso(postDecision.row) ?? toScheduleIso(nowMs) };
  }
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
      lookup: { since: toScheduleIso(sinceMs), until: toScheduleIso(untilMs), since_unix: Math.floor(sinceMs / MS_PER_SECOND), until_unix: Math.floor(untilMs / MS_PER_SECOND) },
      after_lookup_miss: needsUpload ? LaunchStep.Upload : LaunchStep.Post,
    };
  }
  return {
    ...real,
    next: needsUpload ? LaunchStep.Upload : LaunchStep.Post,
    records: { video_upload: uploadRecord, post: postDecision.record },
    post_video_id: null,
    post_started_at: null,
  };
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
  relay: MetaRelay;
  now: string;
  /** upload_file: 1 for the first try. */
  attempt?: number;
  /** upload_offset: size of the whole file. */
  file_length?: number;
  /** video_status, feed confirm: when the post call was made. */
  started_at?: string | null;
  /** feed: `post_km` as sent, the video id when known, and the lookup window. */
  purpose?: FeedPurpose;
  message?: string;
  video_id?: string | null;
  since?: string | null;
  until?: string | null;
}

export type MetaFailure = { ok: false; outcome: FailureOutcome; fail_actions: OutboundAction[]; error: LogicIssue };
export type MetaReplyResult =
  | { ok: true; session_id: string }
  | { ok: true; done: true; handle: string }
  | { ok: true; done: false; retry: true }
  | { ok: true; file_offset: number }
  | { ok: true; video_id: string }
  | { ok: true; ready: boolean; video_status: string }
  | { ok: true; found: true; post_id: string; video_id: string | null; posted_at: string | null; next: "check_video" | "finish" }
  | { ok: true; found: false; next: "miss" | "wait" }
  | MetaFailure;

interface MetaErrorInfo {
  transport: boolean;
  status: number | null;
  code: number | null;
  detail: string;
}

function metaErrorOf(relay: MetaRelay): MetaErrorInfo | null {
  const status = typeof relay.statusCode === "number" ? relay.statusCode : null;
  const body = isObject(relay.body) ? relay.body : {};
  const metaError = isObject(body.error) ? body.error : null;
  if (relay.error !== undefined && relay.error !== null) {
    const message = isObject(relay.error) ? text(relay.error.message) : text(relay.error);
    return { transport: true, status, code: null, detail: message || "không gọi được" };
  }
  if (status === null) return { transport: true, status, code: null, detail: "không có phản hồi" };
  if (metaError || status < HTTP_OK_MIN || status > HTTP_OK_MAX) {
    const code = metaError && typeof metaError.code === "number" ? metaError.code : null;
    const sub = metaError && typeof metaError.error_subcode === "number" ? `/${metaError.error_subcode}` : "";
    const detail = metaError ? `(#${code ?? "?"}${sub}) ${text(metaError.message)}` : `HTTP ${status}`;
    return { transport: false, status, code, detail };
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

function metaFail(step: MetaStep, outcome: FailureOutcome, failActions: OutboundAction[], code: string, info: MetaErrorInfo | null, detail: string, fallbackAction: string): MetaFailure {
  const where = `Meta, bước ${STEP_LABELS[step]}`;
  const reason = info ? (info.transport ? `không gọi được (${info.detail})` : `trả lỗi ${info.detail}`) : detail;
  return { ok: false, outcome, fail_actions: failActions, error: { code, message_vi: `${where}: ${reason}.`, action_vi: metaAction(info, fallbackAction) } };
}

const isTransient = (info: MetaErrorInfo) => info.transport || (info.status !== null && info.status >= HTTP_SERVER_ERROR_MIN) || (info.code !== null && META_TRANSIENT_CODES.includes(info.code));

/** Meta returns `2019-01-02T18:31:28+0000` (Pages guide) or a UNIX time (Post reference): both are read. */
function metaTimeMs(value: unknown): number {
  if (typeof value === "number") return value * MS_PER_SECOND;
  const raw = text(value);
  if (/^\d+$/.test(raw)) return Number(raw) * MS_PER_SECOND;
  return Date.parse(raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
}

const sameMessage = (a: string, b: string) => a.replace(/\r\n/g, "\n").normalize("NFC").trim() === b.replace(/\r\n/g, "\n").normalize("NFC").trim();

function readFeed(input: MetaReplyInput): MetaReplyResult {
  const purpose = input.purpose ?? FeedPurpose.Lookup;
  const info = metaErrorOf(input.relay);
  const nowMs = Date.parse(input.now);
  const deadlinePassed = () => nowMs > Date.parse(text(input.started_at) || input.now) + VIDEO_PROCESSING_MAX_MIN * MS_PER_MINUTE;
  const notFound = (): MetaReplyResult => {
    if (purpose === FeedPurpose.Lookup) return { ok: true, found: false, next: "miss" };
    if (!deadlinePassed()) return { ok: true, found: false, next: "wait" };
    return metaFail(MetaStep.Feed, FailureOutcome.None, [], "META_POST_NOT_FOUND", null, `video ${text(input.video_id)} đã lên nhưng sau ${VIDEO_PROCESSING_MAX_MIN} phút vẫn chưa thấy bài trên /feed`, "Mở fanpage kiểm bài; có bài thì gõ /retry để tìm lại mã bài.");
  };
  if (info) {
    if (purpose === FeedPurpose.Confirm) return notFound();
    return metaFail(MetaStep.Feed, FailureOutcome.Unknown, [], "META_FEED_UNREADABLE", info, "", "Kiểm mạng và quyền đọc fanpage rồi gõ /retry; bài chưa được tạo lại để tránh đăng trùng.");
  }
  const body = isObject(input.relay.body) ? input.relay.body : {};
  const items = Array.isArray(body.data) ? body.data.filter(isObject) : [];
  const videoId = text(input.video_id);
  const sinceMs = Date.parse(text(input.since));
  const untilMs = Date.parse(text(input.until));
  const inWindow = (ms: number) => !Number.isNaN(ms) && (Number.isNaN(sinceMs) || ms >= sinceMs) && (Number.isNaN(untilMs) || ms <= untilMs);
  const hit =
    (videoId !== "" ? items.find((item) => text(item.object_id) === videoId) : undefined) ??
    items.find((item) => sameMessage(text(item.message), text(input.message)) && inWindow(metaTimeMs(item.created_time)));
  if (!hit || text(hit.id) === "") return notFound();
  const createdMs = metaTimeMs(hit.created_time);
  const foundVideo = text(hit.object_id) || videoId || null;
  return {
    ok: true,
    found: true,
    post_id: text(hit.id),
    video_id: foundVideo,
    posted_at: Number.isNaN(createdMs) ? null : toScheduleIso(createdMs),
    next: purpose === FeedPurpose.Lookup && foundVideo ? "check_video" : "finish",
  };
}

/**
 * Reads one Meta answer of launch_runner and says what it leaves behind. Upload failures are `failed` (nothing is on the
 * Page, creating again is safe); a broken upload is resumed up to `MAX_UPLOAD_ATTEMPTS`. A post refused by Meta fails the
 * post and the upload (a new handle on retry); an unclear post answer (network, 5xx, no id) stays `started` so the next run
 * looks it up on `/feed` before posting again. Once the post exists nothing is undone (`none`).
 */
export function metaReply(input: MetaReplyInput): MetaReplyResult {
  const info = metaErrorOf(input.relay);
  const body = isObject(input.relay.body) ? input.relay.body : {};
  const retryAction = "Kiểm mạng rồi gõ /retry.";
  switch (input.step) {
    case MetaStep.UploadSession: {
      const id = text(body.id);
      if (info || !id.startsWith("upload:")) {
        return metaFail(input.step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_FAILED", info, `không trả mã phiên upload:...`, retryAction);
      }
      return { ok: true, session_id: id };
    }
    case MetaStep.UploadFile: {
      const handle = text(body.h);
      if (!info && handle !== "") return { ok: true, done: true, handle };
      if ((info === null || isTransient(info)) && (input.attempt ?? 1) < MAX_UPLOAD_ATTEMPTS) return { ok: true, done: false, retry: true };
      return metaFail(input.step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_FAILED", info, "không trả handle h", retryAction);
    }
    case MetaStep.UploadOffset: {
      const offset = typeof body.file_offset === "number" ? body.file_offset : Number(text(body.file_offset));
      const length = input.file_length ?? Number.POSITIVE_INFINITY;
      if (info || !Number.isInteger(offset) || offset < 0) {
        return metaFail(input.step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_FAILED", info, "không trả file_offset", retryAction);
      }
      if (offset >= length) {
        return metaFail(input.step, FailureOutcome.Failed, [OutboundAction.VideoUpload], "META_UPLOAD_HANDLE_LOST", null, "file đã tải đủ nhưng mất handle h", "Gõ /retry để tải lại video bằng phiên mới.");
      }
      return { ok: true, file_offset: offset };
    }
    case MetaStep.Post: {
      const id = text(body.id);
      if (!info && id !== "") return { ok: true, video_id: id };
      if (info && !info.transport && info.status !== null && info.status < HTTP_SERVER_ERROR_MIN) {
        return metaFail(input.step, FailureOutcome.Failed, [OutboundAction.Post, OutboundAction.VideoUpload], "META_POST_FAILED", info, "", "Sửa theo lỗi trên rồi gõ /retry (video sẽ được tải lại).");
      }
      return metaFail(input.step, FailureOutcome.Unknown, [], "META_POST_UNCLEAR", info, "trả 200 nhưng không có mã video", "Gõ /retry: hệ thống tìm bài trên trang trước, chỉ đăng lại khi không thấy.");
    }
    case MetaStep.VideoStatus: {
      const status = isObject(body.status) ? text(body.status.video_status) : "";
      if (info) {
        return metaFail(input.step, FailureOutcome.None, [], "META_VIDEO_STATUS_UNREADABLE", info, "", "Bài đã đăng. Kiểm mạng rồi gõ /retry để hỏi lại trạng thái video.");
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
  target: { slot_at: string; run_at: string; late: boolean; late_minutes: number; warning_vi?: string | null };
  post_id: string | null;
  video_id?: string | null;
  /** `created_time` of the post on Meta, any Meta time format. */
  posted_at?: string | number | null;
  /** `03_content/post_vi.txt`: the opening line is compared in Vietnamese (`/logic/check-opening`). */
  post_vi?: string | null;
  history: readonly { post_id?: string | null }[];
  dry_run_path?: string | null;
  warnings_vi?: readonly string[];
}

export type LaunchFinishResult =
  | {
      ok: true;
      history_row: { fanpage: string; sku: string; opening_line: string; post_id: string; posted_at: string } | null;
      slot: { state: "used"; used_at: string };
      sku_status: string;
      notice_vi: string;
    }
  | LaunchFailure;

/** First line with letters of the Vietnamese post (drafts' `opening_line` is its first sentence or line). */
function openingLine(post: string): string {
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
 */
export function launchFinish(input: LaunchFinishInput): LaunchFinishResult {
  const { sku, fanpage } = input;
  const page = text(input.page_name) || fanpage;
  const slotLabel = scheduleLabel(Date.parse(input.target.slot_at));
  const extra = [input.target.late && input.target.warning_vi ? `⚠️ ${input.target.warning_vi}` : "", ...(input.warnings_vi ?? []).map((w) => `⚠️ ${w}`)].filter(Boolean);
  const slot = { state: SlotState.Used, used_at: input.target.run_at } as const;
  if (input.dry_run) {
    const lines = [
      `🧪 CHẠY THỬ (meta_dry_run = true), không gửi gì lên Meta: SKU ${sku} · ${page} · ô ${slotLabel}.`,
      `Đã ghi ${text(input.dry_run_path)} với video, Page id và nội dung bài sẽ gửi. Mở file để duyệt trước khi Bắp Đại Ca tắt chạy thử.`,
      `SKU ${sku}: ${LAUNCHED_STATUS}.`,
      ...extra,
    ];
    return { ok: true, history_row: null, slot, sku_status: LAUNCHED_STATUS, notice_vi: lines.join("\n") };
  }
  const postId = text(input.post_id);
  if (postId === "") {
    return fail(sku, "LAUNCH_POST_ID_MISSING", `Đã đăng lên ${fanpage} nhưng chưa có mã bài để lưu post_history.`, `Gõ /retry ${sku} để tìm lại mã bài.`);
  }
  const postedMs = metaTimeMs(input.posted_at);
  const known = input.history.some((row) => text(row.post_id) === postId);
  const historyRow = known ? null : { fanpage, sku, opening_line: openingLine(text(input.post_vi)), post_id: postId, posted_at: toScheduleIso(Number.isNaN(postedMs) ? Date.parse(input.now) : postedMs) };
  const lines = [`✅ Đã đăng SKU ${sku} lên ${page} (ô ${slotLabel}).`, `Mã bài: ${postId}${text(input.video_id) ? ` · mã video: ${text(input.video_id)}` : ""}.`, `SKU ${sku}: ${LAUNCHED_STATUS}.`, ...extra];
  return { ok: true, history_row: historyRow, slot, sku_status: LAUNCHED_STATUS, notice_vi: lines.join("\n") };
}
