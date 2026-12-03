/**
 * `/post SKU [fanpage]` (LCH-2, TSK-1, amend 2026-12-02): post again an old post, an old post with a new video, or a new post
 * (TXT-3), as task `post` NN (NN >= 02; run 01 is the default flow's posting). The choices — which post, which video of
 * `video\`, Đăng ngay / Đăng ngày hôm sau — are buttons; the run's slots then go through the SCH-1 queue (`/logic/plan-slots`
 * with `run_no`, `post`, `video_file`) and launch_runner posts them under the keys `SKU:fanpage:video_upload:NN` /
 * `SKU:fanpage:post:NN`. An opening line the fanpage used within 60 days is only a warning here. Pure.
 */
import { FIRST_VERSION, MAX_VERSION, isValidVersion, postDir, versionLabel } from "../files/versions.js";
import type { LogicIssue } from "./issue.js";
import { khmerChecksPath } from "./khmer-flow.js";
import { DEFAULT_POST_RUN, type VideoEntry, checkLaunchVideo, openingLine, postPathOf, postViPath } from "./launch.js";
import { type OpeningHistoryRow, OPENING_HISTORY_DAYS, openingWarnings } from "./opening.js";
import { ScheduleMode } from "./schedule.js";
import { type TaskChange, type TaskRow, TaskStatus, TaskType, latestTask, nextRunNo, runOf, startTask, taskId } from "./tasks.js";
import { VIDEO_CHOICE_MAX } from "./video.js";
import { type ChoiceButton, videoChoiceButtons } from "./video-watch.js";

/** `/post` runs never take run 01 (the default flow's posting, P5 included): the SKU always counts as having it. */
const DEFAULT_FLOW_POST_IS_RESERVED = true;
/** The task's step once the choices are made and its slots reserved (same name as `skus.status`). */
const STEP_SCHEDULED = "scheduled";
/** The task's step while Bắp Đại Ca picks the post, the video and the mode (Task 10): its row keeps run NN taken. */
export const STEP_POST_CHOICE = "post_choice";
/** request_approval sends 1..9 buttons: the post question keeps the latest ready posts. */
export const POST_BUTTON_MAX = 9;
/** Statuses of another post run that hold the post lane (TSK-1): a new run queues behind them. */
const LANE_STATUSES: readonly string[] = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting];
/** Statuses of this run's own row that still allow the choice (the row written at `/post` time, waiting for the buttons). */
const OPEN_RUN_STATUSES: readonly string[] = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting];
/** Statuses of a run that `/retry SKU post NN` may ask again (a blocked run, or one /retry already set back running/queued). */
const RETRY_ASK_STATUSES: readonly string[] = [...OPEN_RUN_STATUSES, TaskStatus.Blocked];
const POST_CHOICE_PREFIX = "p";
const MAX_BUTTON_LABEL = 40;
const ELLIPSIS = "…";
const LABEL_SEPARATOR = " · ";
const FANPAGE_JOIN = ",";
const LEADING_NON_TEXT = /^[^\p{L}\p{N}]+/u;
const FANPAGE_KEY_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const DIGITS = /^\d+$/;
/** Button choices of the mode question (same as video_watch's schedule question). */
const ModeChoice = { Now: "now", Next: "next" } as const;
const MODE_BY_CHOICE: Readonly<Record<string, ScheduleMode>> = { now: ScheduleMode.Now, next: ScheduleMode.NextDay, next_day: ScheduleMode.NextDay };
const MODE_LABEL_VI: Readonly<Record<ScheduleMode, string>> = { now: "Đăng ngay", next_day: "Đăng ngày hôm sau" };

type Failure = { ok: false; error: LogicIssue };
const issue = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const postLabel = (post: number) => `Bài ${versionLabel(post)}`;

function readFanpages(value: unknown): string[] {
  let list: unknown = value;
  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((item) => text(item).toLowerCase()).filter((item) => FANPAGE_KEY_PATTERN.test(item)))];
}

// ---------------------------------------------------------------------------------------------------------------------
// /post SKU [fanpage]: the run, the fanpages and the posts to read

export interface StartPostRunInput {
  sku: string;
  /** The optional fanpage of `/post SKU fanpage`. */
  fanpage?: string | null;
  /** The `skus` row (its `fanpages` JSON array), or null when there is none. */
  sku_row: { fanpages?: unknown; [column: string]: unknown } | null;
  task_rows: readonly TaskRow[];
  /** Text of `sop/fanpages.json` (`/files/read-sop`), null when it could not be read. */
  fanpages_json_text: string | null;
  now: string;
  sku_pattern?: string | null;
  /** `/retry SKU post NN` at the choice step: ask the choices of run NN again instead of opening a new run (Task 10). */
  post_run?: number | null;
}

export interface PostCandidate {
  post: number;
  post_no: string;
  /** Where the workflow reads the post's checks and Vietnamese text (`/files/read-json`, `/files/read-text`). */
  checks_path: string;
  post_vi_path: string;
}

export type StartPostRunResult =
  | {
      ok: true;
      sku: string;
      post_run: number;
      task_id: string;
      fanpages: string[];
      /** Another post run of the SKU holds the lane: this run waits behind `ahead`. */
      queued: boolean;
      ahead: string[];
      /** Post 01 and every post NN >= 02 whose `write` task is done. */
      candidates: PostCandidate[];
      /** The run's `tasks` row while the buttons wait (task_track writes it before asking): it keeps run NN taken. */
      change: TaskChange & { run_no: number; input: { post_run: number; fanpages: string } };
      message_vi: string;
    }
  | Failure;

type RunOpening = { ok: true; sku: string; post_run: number; task_id: string; queued: boolean; ahead: string[]; message_vi: string } | Failure;

/** Run NN of a `/retry SKU post NN` at the choice step: a /post run (02..99) that exists and is not finished. */
function reopenRun(input: StartPostRunInput, postRun: number): RunOpening {
  const checked = nextRunNo({ sku: input.sku, type: TaskType.Post, rows: [], sku_pattern: input.sku_pattern });
  if (!checked.ok) return checked;
  const sku = checked.sku;
  if (!isValidVersion(postRun) || postRun === DEFAULT_POST_RUN) {
    return issue("POST_RUN_INVALID", `Lượt đăng ${JSON.stringify(postRun)} không hợp lệ.`, `Lượt của /post là ${versionLabel(DEFAULT_POST_RUN + 1)}..${MAX_VERSION}; gõ /post ${sku} để mở lượt mới.`);
  }
  const runNo = versionLabel(postRun);
  const id = taskId(sku, TaskType.Post, postRun);
  const own = latestTask(input.task_rows, sku, TaskType.Post, postRun);
  if (!own) {
    return issue("POST_RUN_NOT_FOUND", `SKU ${sku} không có lượt đăng ${runNo} (task ${id}).`, `Gõ /post ${sku} để mở lượt mới.`);
  }
  const status = text(own.status).toLowerCase();
  if (!RETRY_ASK_STATUSES.includes(status)) {
    return issue("POST_RUN_TAKEN", `Lượt đăng ${runNo} của SKU ${sku} đã ở trạng thái ${status || "không rõ"} (task ${id}), không hỏi lại được.`, `Gõ /post ${sku} để mở lượt mới.`);
  }
  const ahead = postLaneAhead(input.task_rows, sku, postRun);
  const message_vi = ahead.length > 0 ? `Chọn lại lượt đăng ${runNo} của ${sku} (xếp hàng sau: ${ahead.join(", ")}).` : `Chọn lại lượt đăng ${runNo} của ${sku}.`;
  return { ok: true, sku, post_run: postRun, task_id: id, queued: ahead.length > 0, ahead, message_vi };
}

/** The run number, fanpages and candidate posts of a `/post` (nothing is written here; `change` is the row to write). */
export function startPostRun(input: StartPostRunInput): StartPostRunResult {
  let opened: RunOpening;
  if (input.post_run === undefined || input.post_run === null) {
    const started = startTask({ sku: input.sku, type: TaskType.Post, rows: input.task_rows, has_legacy: DEFAULT_FLOW_POST_IS_RESERVED, now: input.now, sku_pattern: input.sku_pattern });
    opened = started.ok
      ? { ok: true, sku: started.task.sku, post_run: started.task.run_no, task_id: started.task.task_id, queued: started.queued, ahead: started.ahead, message_vi: started.message_vi }
      : started;
  } else {
    opened = reopenRun(input, input.post_run);
  }
  if (!opened.ok) return opened;
  const { sku, post_run: postRun, task_id } = opened;
  if (!input.sku_row) {
    return issue("SKU_NOT_FOUND", `Không thấy SKU ${sku}.`, `Gõ /intake ${sku} trước.`);
  }
  const own = readFanpages(input.sku_row.fanpages);
  if (own.length === 0) {
    return issue("POST_FANPAGES_EMPTY", `SKU ${sku} chưa có fanpage nào (skus.fanpages trống hoặc hỏng).`, `Ghi fanpage cho SKU ${sku} trong product_info.txt rồi xác nhận lại thông tin.`);
  }
  const asked = text(input.fanpage).toLowerCase();
  if (asked !== "" && !own.includes(asked)) {
    return issue("POST_FANPAGE_NOT_OF_SKU", `Fanpage ${asked} không thuộc SKU ${sku}.`, `Dùng một trong: ${own.join(", ")} (ví dụ /post ${sku} ${own[0]}), hoặc bỏ trống để đăng lên mọi fanpage của SKU.`);
  }
  const fanpages = asked === "" ? own : [asked];
  let pages: unknown;
  try {
    pages = JSON.parse(input.fanpages_json_text ?? "");
  } catch {
    return issue("POST_FANPAGES_UNREADABLE", "Không đọc được sop/fanpages.json (thiếu file hoặc JSON hỏng).", "Sửa sop/fanpages.json rồi gõ lại /post.");
  }
  const noPage = fanpages.filter((fanpage) => {
    const page = isObject(pages) ? pages[fanpage] : undefined;
    return !(isObject(page) && DIGITS.test(text(page.facebook_page_id)));
  });
  if (noPage.length > 0) {
    return issue("POST_PAGE_ID_MISSING", `Fanpage ${noPage.join(", ")} chưa có facebook_page_id trong sop/fanpages.json.`, `Điền facebook_page_id vào sop/fanpages.json rồi gõ lại /post ${sku}.`);
  }
  const written = new Set<number>();
  for (const row of input.task_rows) {
    const run = runOf(row);
    if (text(row.type).toLowerCase() !== TaskType.Write || run === null || run === FIRST_VERSION) continue;
    if (text(latestTask(input.task_rows, sku, TaskType.Write, run)?.status).toLowerCase() === TaskStatus.Done) written.add(run);
  }
  const posts = [FIRST_VERSION, ...[...written].sort((a, b) => a - b)];
  const candidates = posts.map((post) => ({ post, post_no: versionLabel(post), checks_path: khmerChecksPath(post), post_vi_path: postViPath(post) }));
  const change = { type: TaskType.Post, run_no: postRun, status: TaskStatus.Waiting, step: STEP_POST_CHOICE, input: { post_run: postRun, fanpages: fanpages.join(FANPAGE_JOIN) } };
  return { ok: true, sku, post_run: postRun, task_id, fanpages, queued: opened.queued, ahead: opened.ahead, candidates, change, message_vi: opened.message_vi };
}

// ---------------------------------------------------------------------------------------------------------------------
// The choice lists

/** Why post `post` cannot be posted on `fanpages`, or null when it can (translated, `checks.json` ok for each fanpage). */
function postNotReady(checks: unknown, fanpages: readonly string[], post: number): string | null {
  if (!isObject(checks) || checks.ok !== true) {
    return `${postLabel(post)} chưa dịch Khmer xong hoặc ${khmerChecksPath(post)} chưa đạt kiểm tra.`;
  }
  const missing = fanpages.filter((fanpage) => postPathOf(checks, fanpage, post) === null);
  if (missing.length > 0) {
    return `${postLabel(post)} chưa có bài tiếng Khmer đạt kiểm tra cho fanpage: ${missing.join(", ")}.`;
  }
  return null;
}

function shortLabel(post: number, postVi: string | null | undefined): string {
  const opening = openingLine(text(postVi)).replace(LEADING_NON_TEXT, "");
  const label = opening === "" ? postLabel(post) : `${postLabel(post)}${LABEL_SEPARATOR}${opening}`;
  return label.length > MAX_BUTTON_LABEL ? `${label.slice(0, MAX_BUTTON_LABEL - 1)}${ELLIPSIS}` : label;
}

export interface PostChoicePost {
  post: number;
  /** Content of the post's `checks.json`, null when missing. */
  checks: unknown;
  /** Text of the post's `post_vi.txt` (label only), null when missing. */
  post_vi?: string | null;
}

export interface PostRunChoicesInput {
  sku: string;
  fanpages: readonly string[];
  posts: readonly PostChoicePost[];
  /** Body of `/files/list-videos`, null when it failed. Only `video\` is offered. */
  videos: { video?: readonly VideoEntry[]; source?: readonly VideoEntry[] } | null;
}

export type PostRunChoicesResult =
  | {
      ok: true;
      posts: { post: number; post_no: string; ready: boolean; label: string; reason_vi: string | null }[];
      /** `p<post>` for each ready post. */
      post_buttons: ChoiceButton[];
      /** The videos offered, in button order (`v1` is the first). */
      videos: VideoEntry[];
      video_buttons: ChoiceButton[];
      mode_buttons: ChoiceButton[];
      text_vi: string;
    }
  | Failure;

/** Buttons of the three questions: ready posts with a short label, the videos of `video\`, now or next day. */
export function postRunChoices(input: PostRunChoicesInput): PostRunChoicesResult {
  const sku = text(input.sku).toUpperCase();
  const posts = input.posts
    .filter((entry) => isValidVersion(entry.post))
    .map((entry) => {
      const reason = postNotReady(entry.checks, input.fanpages, entry.post);
      return { post: entry.post, post_no: versionLabel(entry.post), ready: reason === null, label: shortLabel(entry.post, entry.post_vi), reason_vi: reason };
    });
  const allReady = posts.filter((entry) => entry.ready);
  // More ready posts than buttons: the latest ones (posts may arrive in any order).
  const ready = [...allReady].sort((a, b) => a.post - b.post).slice(-POST_BUTTON_MAX);
  if (ready.length === 0) {
    const reasons = posts.map((entry) => entry.reason_vi).filter(Boolean);
    return issue("POST_NONE_READY", `SKU ${sku} chưa có bài nào đăng được. ${reasons.join(" ")}`.trim(), `Chờ bài dịch Khmer xong (hoặc gõ /write ${sku} để viết bài mới) rồi gõ lại /post ${sku}.`);
  }
  const videos = [...(input.videos?.video ?? [])].slice(0, VIDEO_CHOICE_MAX);
  if (videos.length === 0) {
    return issue("POST_VIDEO_NONE", `SKU ${sku} chưa có video trong thư mục video.`, `Bỏ video (.mp4) vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ lại /post ${sku}.`);
  }
  const notReady = posts.filter((entry) => !entry.ready).map((entry) => `(${entry.reason_vi})`);
  const hidden = allReady.length > ready.length ? [`(Chỉ hiện ${POST_BUTTON_MAX} bài mới nhất trong ${allReady.length} bài đăng được.)`] : [];
  const lines = [`📣 Đăng lại / đăng bài mới · SKU ${sku}`, `Fanpage: ${input.fanpages.join(", ")}`, ...notReady, ...hidden, "Chọn bài, rồi video, rồi giờ đăng."];
  return {
    ok: true,
    posts,
    post_buttons: ready.map((entry) => ({ label: entry.label, choice: `${POST_CHOICE_PREFIX}${entry.post}` })),
    videos,
    video_buttons: videoChoiceButtons(videos),
    mode_buttons: [
      { label: MODE_LABEL_VI.now, choice: ModeChoice.Now },
      { label: MODE_LABEL_VI.next_day, choice: ModeChoice.Next },
    ],
    text_vi: lines.join("\n"),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The chosen combination

export interface CheckPostRunInput {
  sku: string;
  post_run: number;
  post: number;
  video_file: string;
  fanpages: readonly string[];
  /** `now`, `next` (button) or `next_day`. */
  mode: string;
  /** Content of the chosen post's `checks.json`, null when missing. */
  checks: unknown;
  /** Text of the chosen post's `post_vi.txt`, null when missing: its opening line is compared with `post_history`. */
  post_vi?: string | null;
  videos: { video?: readonly VideoEntry[]; source?: readonly VideoEntry[] } | null;
  /** `settings.meta_dry_run`: `.mov` passes only a dry run. */
  dry_run: boolean;
  /** `post_history` rows. */
  history: readonly OpeningHistoryRow[];
  now: string;
  /** `settings.opening_history_days`, default 60. */
  days?: number;
  task_rows: readonly TaskRow[];
  sku_pattern?: string | null;
}

export type CheckPostRunResult =
  | {
      ok: true;
      sku: string;
      post_run: number;
      task_id: string;
      post: number;
      video_file: string;
      fanpages: string[];
      mode: ScheduleMode;
      queued: boolean;
      /** The `tasks` row of the run (task_track): `running` at step `scheduled`, or `queued` behind another post run. */
      change: TaskChange & { run_no: number; input: { post_run: number; post: number; video: string; fanpages: string; mode: ScheduleMode } };
      /** Columns of each `schedule_slots` row of this run (`/logic/plan-slots` takes the same fields). */
      slot: { run_no: number; post: number; video_file: string };
      post_dir: string;
      post_vi_path: string;
      /** For the notice: repeated opening lines, `.mov` in a dry run, no `post_vi.txt`. Never a block. */
      warnings_vi: string[];
      message_vi: string;
    }
  | Failure;

/** Lane check of the post type: another run of the SKU queued, running or waiting (not this run). */
function postLaneAhead(rows: readonly TaskRow[], sku: string, postRun: number): string[] {
  const runs = new Set<number>();
  for (const row of rows) {
    const run = runOf(row);
    if (text(row.sku).toUpperCase() === sku && text(row.type).toLowerCase() === TaskType.Post && run !== null && run !== postRun) runs.add(run);
  }
  return [...runs]
    .sort((a, b) => a - b)
    .filter((run) => LANE_STATUSES.includes(text(latestTask(rows, sku, TaskType.Post, run)?.status).toLowerCase()))
    .map((run) => taskId(sku, TaskType.Post, run));
}

/**
 * The chosen post, video, fanpages and mode of `/post` run NN: the post is translated and its `checks.json` passed for every
 * fanpage; the video is in `video\` and Meta can take it (same check as launch-inputs); the run is 02..99 and not used yet.
 * Returns the run's task row, the slot columns and the warnings (an opening line already used on a fanpage within the window).
 */
export function checkPostRun(input: CheckPostRunInput): CheckPostRunResult {
  const checkedSku = nextRunNo({ sku: input.sku, type: TaskType.Post, rows: [], sku_pattern: input.sku_pattern });
  if (!checkedSku.ok) return checkedSku;
  const sku = checkedSku.sku;
  const postRun = input.post_run;
  if (!isValidVersion(postRun) || postRun === DEFAULT_POST_RUN) {
    return issue("POST_RUN_INVALID", `Lượt đăng ${JSON.stringify(postRun)} không hợp lệ.`, `Lượt của /post là ${versionLabel(DEFAULT_POST_RUN + 1)}..${MAX_VERSION} (lượt 01 là luồng mặc định); gõ lại /post ${sku}.`);
  }
  const runNo = versionLabel(postRun);
  const mode = MODE_BY_CHOICE[text(input.mode).toLowerCase()];
  if (!mode) {
    return issue("POST_MODE_INVALID", `Chế độ đăng "${text(input.mode)}" không có.`, "Chọn Đăng ngay hoặc Đăng ngày hôm sau.");
  }
  const post = input.post;
  if (!isValidVersion(post)) {
    return issue("POST_INVALID", `Số bài ${JSON.stringify(post)} không hợp lệ.`, `Chọn bài ${versionLabel(FIRST_VERSION)}..${MAX_VERSION} trong danh sách nút.`);
  }
  const fanpages = [...new Set(input.fanpages.map((fanpage) => text(fanpage).toLowerCase()).filter(Boolean))];
  if (fanpages.length === 0) {
    return issue("POST_FANPAGES_EMPTY", `Lượt đăng ${runNo} của SKU ${sku} không có fanpage nào.`, `Gõ lại /post ${sku} (hoặc /post ${sku} <fanpage>).`);
  }
  const id = taskId(sku, TaskType.Post, postRun);
  const own = text(latestTask(input.task_rows, sku, TaskType.Post, postRun)?.status).toLowerCase();
  if (own !== "" && !OPEN_RUN_STATUSES.includes(own)) {
    return issue("POST_RUN_TAKEN", `Lượt đăng ${runNo} của SKU ${sku} đã ở trạng thái ${own} (task ${id}).`, `Gõ lại /post ${sku} để mở lượt mới; task kẹt thì gõ /retry ${sku} post ${runNo}.`);
  }
  const notReady = postNotReady(input.checks, fanpages, post);
  if (notReady !== null) {
    return issue("POST_NOT_READY", notReady, `Chờ ${postLabel(post)} dịch Khmer xong và qua kiểm tra (hoặc chạy lại bước dịch), rồi gõ lại /post ${sku}.`);
  }
  const video = (input.videos?.video ?? []).find((entry) => entry.path === text(input.video_file));
  if (!video) {
    return issue("POST_VIDEO_NOT_IN_FOLDER", `Không thấy video ${text(input.video_file) || "(trống)"} trong thư mục video của SKU ${sku}.`, `Bỏ video vào D:\\camflow\\sku\\${sku}\\video\\ rồi gõ lại /post ${sku}.`);
  }
  const checkedVideo = checkLaunchVideo(sku, video, input.dry_run);
  if (!checkedVideo.ok) return { ok: false, error: checkedVideo.error };
  const warnings = [...checkedVideo.warnings_vi];
  const viPath = postViPath(post);
  const opening = openingLine(text(input.post_vi));
  if (opening === "") {
    warnings.push(`Không đọc được post_vi.txt của ${postLabel(post)} (${viPath}): không so được câu mở đầu với các bài đã đăng.`);
  } else {
    warnings.push(...openingWarnings(opening, fanpages, input.history, { now: input.now, days: input.days ?? OPENING_HISTORY_DAYS }));
  }
  const ahead = postLaneAhead(input.task_rows, sku, postRun);
  const queued = ahead.length > 0;
  const taskInput = { post_run: postRun, post, video: video.path, fanpages: fanpages.join(FANPAGE_JOIN), mode };
  const where = `${postLabel(post)} · video ${video.name} · ${fanpages.join(", ")} · ${MODE_LABEL_VI[mode]}`;
  return {
    ok: true,
    sku,
    post_run: postRun,
    task_id: id,
    post,
    video_file: video.path,
    fanpages,
    mode,
    queued,
    change: { type: TaskType.Post, run_no: postRun, status: queued ? TaskStatus.Queued : TaskStatus.Running, step: STEP_SCHEDULED, input: taskInput },
    slot: { run_no: postRun, post, video_file: video.path },
    post_dir: postDir(post),
    post_vi_path: viPath,
    warnings_vi: warnings,
    message_vi: queued
      ? `SKU ${sku}, lượt đăng ${runNo} (${where}) xếp hàng sau: ${ahead.join(", ")}.`
      : `SKU ${sku}, lượt đăng ${runNo}: ${where}.`,
  };
}
