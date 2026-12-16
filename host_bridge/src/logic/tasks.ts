/**
 * Independent tasks per run (TSK-1, amend 2026-12-02; table `tasks` in docs/contracts/data_tables.md).
 * Every job on a SKU (image set, new post, posting; ads later) is one task row with its own run number `NN` per (sku, type).
 * The same type on one SKU queues behind a running task only (KQT); different types run side by side; a waiting or blocked
 * task does not hold its lane, and a blocked one does not lock the SKU.
 * Pure: the workflow reads the `tasks` rows, calls these rules, then writes the row they return (read before write: Data
 * Tables have no unique constraint, and telegram_poller handles commands one at a time).
 */
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";
import { verdictLine } from "./verdict.js";
import type { LogicIssue } from "./issue.js";

/** Enum `tasks.type`. */
export const TaskType = { Images: "images", Write: "write", Post: "post", Ads: "ads" } as const;
export type TaskType = (typeof TaskType)[keyof typeof TaskType];
/** In display and lane order. */
export const TASK_TYPES: readonly TaskType[] = [TaskType.Images, TaskType.Write, TaskType.Post, TaskType.Ads];

/** Enum `tasks.status`: queued → running ⇄ waiting (waiting for Bắp Đại Ca) → done | blocked | cancelled; blocked → (/retry) running | queued. */
export const TaskStatus = {
  Queued: "queued",
  Running: "running",
  Waiting: "waiting",
  Blocked: "blocked",
  Done: "done",
  Cancelled: "cancelled",
} as const;
export type TaskStatus = (typeof TaskStatus)[keyof typeof TaskStatus];
/**
 * Statuses that hold the (sku, type) lane (KQT, replaces the lane rule of TSK-1): a new task of that lane is queued behind
 * them. Only a running task holds it; queued ones keep the order. A waiting task (for Bắp Đại Ca) or a blocked one does not.
 */
const LANE_STATUSES: readonly string[] = [TaskStatus.Queued, TaskStatus.Running];
/** What a task holding the lane is doing, for the "xếp hàng sau" message. */
const LANE_STATE_VI: Readonly<Record<string, string>> = {
  [TaskStatus.Queued]: "đang xếp hàng",
  [TaskStatus.Running]: "đang chạy",
};
/** Statuses that keep a queued task of the lane from starting (KQT-7): it starts as soon as none runs, a waiting task included. */
const STARTED_STATUSES: readonly string[] = [TaskStatus.Running];
const FINISHED_STATUSES: readonly string[] = [TaskStatus.Done, TaskStatus.Cancelled];
/** Order of the counts in the /status headline. */
const STATUS_ORDER: readonly TaskStatus[] = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting, TaskStatus.Blocked, TaskStatus.Done, TaskStatus.Cancelled];

export const RUN_MIN = 1;
/** Runs are written with two digits (`NN`), as the ad set names `SKU_NN`. */
export const RUN_MAX = 99;
const RUN_WIDTH = 2;
/** The set or post an old SKU already has (no task rows, `02_images\` or `03_content\`) is run 01. */
export const LEGACY_RUN = 1;
export const TASK_ID_SEPARATOR = "-";
const TASK_ID_RUN_PATTERN = /-(\d{1,2})$/;
/** Image and post rounds start at 1; 0 means no round yet. */
const FIRST_ROUND = 1;
const ROUND_TYPES: readonly string[] = [TaskType.Images, TaskType.Write];
const MAX_ERROR_CHARS = 300;
const ELLIPSIS = "…";
const UNKNOWN_TIME = Number.NEGATIVE_INFINITY;

/** Vietnamese name of a task type, lower case (`bộ ảnh 02`). */
export const TYPE_LABEL_VI: Readonly<Record<TaskType, string>> = { images: "bộ ảnh", write: "bài", post: "lượt đăng", ads: "quảng cáo" };
const STATUS_LABEL_VI: Record<TaskStatus, string> = {
  queued: "đang xếp hàng",
  running: "đang chạy",
  waiting: "chờ Bắp Đại Ca",
  blocked: "kẹt",
  done: "xong",
  cancelled: "đã hủy",
};
const UNKNOWN_VI = "không rõ";

/** A row of `tasks` as n8n returns it (other columns such as `id` pass through). */
export interface TaskRow {
  task_id?: string | null;
  sku?: string | null;
  type?: string | null;
  run_no?: number | string | null;
  status?: string | null;
  step?: string | null;
  round?: number | string | null;
  input?: string | null;
  last_error?: string | null;
  status_before_block?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  [column: string]: unknown;
}

/** The row a workflow inserts for a new task. */
export interface NewTaskRow {
  task_id: string;
  sku: string;
  type: TaskType;
  run_no: number;
  status: TaskStatus;
  step: string;
  round: number;
  input: string;
  last_error: string;
  status_before_block: string;
  created_at: string;
  updated_at: string;
}

type Failure = { ok: false; error: LogicIssue };
const fail = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const pad = (run: number): string => String(run).padStart(RUN_WIDTH, "0");
const capitalize = (value: string): string => value.charAt(0).toUpperCase() + value.slice(1);

export function taskId(sku: string, type: TaskType, run: number): string {
  return [text(sku).toUpperCase(), type, pad(run)].join(TASK_ID_SEPARATOR);
}

function isTaskType(value: string): value is TaskType {
  return (TASK_TYPES as readonly string[]).includes(value);
}

function checkType(raw: unknown): TaskType | Failure {
  const type = text(raw).toLowerCase();
  if (!isTaskType(type)) {
    return fail("TASK_TYPE_INVALID", `Loại task "${type}" không có.`, `Dùng một trong: ${TASK_TYPES.join(", ")}.`);
  }
  return type;
}

export function checkSku(raw: unknown, patternSource: unknown): string | Failure {
  const source = text(patternSource) || DEFAULT_SKU_PATTERN_SOURCE;
  let pattern: RegExp;
  try {
    pattern = new RegExp(source);
  } catch {
    return fail("TASK_SKU_PATTERN_INVALID", `Mẫu SKU "${source}" không phải biểu thức chính quy hợp lệ.`, "Sửa settings.sku_pattern rồi chạy lại.");
  }
  const sku = text(raw).toUpperCase();
  if (sku === "" || !pattern.test(sku)) {
    return fail("TASK_SKU_INVALID", `SKU "${sku}" không hợp lệ.`, `Dùng mã SKU khớp mẫu ${source}.`);
  }
  return sku;
}

/** `run_no`, or the `NN` at the end of `task_id`; null when neither is a run 1..99. */
export function runOf(row: TaskRow): number | null {
  const fromColumn = typeof row.run_no === "string" ? (/^\d+$/.test(row.run_no.trim()) ? Number(row.run_no) : Number.NaN) : Number(row.run_no ?? Number.NaN);
  if (Number.isInteger(fromColumn) && fromColumn >= RUN_MIN && fromColumn <= RUN_MAX) {
    return fromColumn;
  }
  const match = TASK_ID_RUN_PATTERN.exec(text(row.task_id));
  const fromId = match ? Number(match[1]) : Number.NaN;
  return fromId >= RUN_MIN && fromId <= RUN_MAX ? fromId : null;
}

function roundOf(row: TaskRow): number {
  const round = Math.floor(Number(row.round ?? 0));
  return Number.isFinite(round) && round > 0 ? round : 0;
}

function timeOf(value: unknown): number {
  const parsed = Date.parse(text(value));
  return Number.isNaN(parsed) ? UNKNOWN_TIME : parsed;
}

/** Rows of one SKU, one per `task_id` (the latest `updated_at` wins; a later row wins a tie), in input order. */
function rowsOfSku(rows: readonly TaskRow[], sku: string): TaskRow[] {
  const latest = new Map<string, TaskRow>();
  const kept: TaskRow[] = [];
  for (const row of rows) {
    if (text(row.sku).toUpperCase() !== sku) {
      continue;
    }
    const id = text(row.task_id);
    if (id === "") {
      kept.push(row);
      continue;
    }
    const previous = latest.get(id);
    if (!previous) {
      latest.set(id, row);
      kept.push(row);
    } else if (timeOf(row.updated_at) >= timeOf(previous.updated_at)) {
      latest.set(id, row);
      kept[kept.indexOf(previous)] = row;
    }
  }
  return kept;
}

/** Every SKU's rows, one per task id (the latest `updated_at` wins): for views across SKUs (the task board). */
export function uniqueTaskRows(rows: readonly TaskRow[]): TaskRow[] {
  const skus = [...new Set(rows.map((row) => text(row.sku).toUpperCase()))];
  return skus.flatMap((sku) => rowsOfSku(rows, sku));
}

const ofType = (rows: readonly TaskRow[], type: string): TaskRow[] => rows.filter((row) => text(row.type).toLowerCase() === type);
const statusOf = (row: TaskRow): string => text(row.status).toLowerCase();
/** The rows of one lane (sku, type), one per task id (the latest `updated_at` wins), in input order. */
export function laneTasks(rows: readonly TaskRow[], sku: string, type: TaskType): TaskRow[] {
  return ofType(rowsOfSku(rows, text(sku).toUpperCase()), type);
}

/** True when the status holds its lane (queued, running; not waiting or blocked): a new task of that lane queues behind it. */
export const holdsLane = (row: TaskRow): boolean => LANE_STATUSES.includes(statusOf(row));

/** The latest row of task (sku, type, run) (one row per task id, the latest `updated_at` wins), or null. */
export function latestTask(rows: readonly TaskRow[], sku: string, type: TaskType, run: number): TaskRow | null {
  const id = taskId(sku, type, run);
  return rowsOfSku(rows, text(sku).toUpperCase()).find((row) => text(row.task_id) === id) ?? null;
}

/** FIFO: lowest run first, then the oldest `created_at`. */
const byRun = (a: TaskRow, b: TaskRow): number => (runOf(a) ?? RUN_MAX + 1) - (runOf(b) ?? RUN_MAX + 1) || timeOf(a.created_at) - timeOf(b.created_at);

export interface NextRunInput {
  sku: string;
  type: string;
  rows: readonly TaskRow[];
  /** The SKU already has this kind of work from before the tasks table (image set in `02_images\`, post in `03_content\`, a post on Meta). */
  has_legacy?: boolean;
  sku_pattern?: string | null;
}
export type NextRunResult = { ok: true; sku: string; type: TaskType; run_no: number; task_id: string } | Failure;

/** Next run number of (sku, type): one more than the highest run in the rows, legacy work counting as run 01. */
export function nextRunNo(input: NextRunInput): NextRunResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") {
    return sku;
  }
  const type = checkType(input.type);
  if (typeof type !== "string") {
    return type;
  }
  const runs = ofType(rowsOfSku(input.rows, sku), type)
    .map(runOf)
    .filter((run): run is number => run !== null);
  const highest = Math.max(input.has_legacy ? LEGACY_RUN : 0, ...runs);
  const run = highest + 1;
  if (run > RUN_MAX) {
    return fail("TASK_RUN_LIMIT", `${sku} đã có ${RUN_MAX} lượt ${TYPE_LABEL_VI[type]}, không đặt được số lượt mới.`, "Báo người phụ trách kỹ thuật để mở rộng số lượt.");
  }
  return { ok: true, sku, type, run_no: run, task_id: taskId(sku, type, run) };
}

export interface StartTaskInput extends NextRunInput {
  /** What the task works on: image set, post, video, fanpage, idea… Stored as JSON text in `tasks.input`. */
  input?: Record<string, unknown> | null;
  now: string;
}
export type StartTaskResult = { ok: true; queued: boolean; ahead: string[]; task: NewTaskRow; message_vi: string } | Failure;

/** A new task of (sku, type): queued behind the lane's queued/running tasks, running otherwise (a waiting task does not hold it). */
export function startTask(input: StartTaskInput): StartTaskResult {
  const next = nextRunNo(input);
  if (!next.ok) {
    return next;
  }
  const { sku, type, run_no } = next;
  const ahead = ofType(rowsOfSku(input.rows, sku), type)
    .filter((row) => LANE_STATUSES.includes(statusOf(row)))
    .sort(byRun);
  const queued = ahead.length > 0;
  const label = `${TYPE_LABEL_VI[type]} ${pad(run_no)}`;
  const message_vi = queued
    ? `${capitalize(label)} của ${sku} xếp hàng sau: ${ahead.map((row) => `${TYPE_LABEL_VI[type]} ${pad(runOf(row) ?? 0)} (${LANE_STATE_VI[statusOf(row)] ?? statusOf(row)})`).join(", ")}. Mỗi SKU chạy một ${TYPE_LABEL_VI[type]} một lúc; ${label} tự chạy khi ${TYPE_LABEL_VI[type]} trước xong.`
    : `Bắt đầu ${label} của ${sku}.`;
  return {
    ok: true,
    queued,
    ahead: ahead.map((row) => text(row.task_id)),
    task: {
      task_id: next.task_id,
      sku,
      type,
      run_no,
      status: queued ? TaskStatus.Queued : TaskStatus.Running,
      step: "",
      round: 0,
      input: JSON.stringify(input.input ?? {}),
      last_error: "",
      status_before_block: "",
      created_at: input.now,
      updated_at: input.now,
    },
    message_vi,
  };
}

export interface NextQueuedInput {
  sku: string;
  type: string;
  rows: readonly TaskRow[];
  now: string;
  sku_pattern?: string | null;
}
export type NextQueuedResult =
  | { ok: true; reason: "start"; start: { task: TaskRow; update: { status: TaskStatus; updated_at: string } } }
  | { ok: true; reason: "lane_busy" | "empty"; start: null }
  | Failure;

/** When a task of (sku, type) stops running (waiting, done, blocked, cancelled): the queued task to start next, FIFO, or null. */
export function nextQueuedTask(input: NextQueuedInput): NextQueuedResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") {
    return sku;
  }
  const type = checkType(input.type);
  if (typeof type !== "string") {
    return type;
  }
  const lane = ofType(rowsOfSku(input.rows, sku), type);
  if (lane.some((row) => STARTED_STATUSES.includes(statusOf(row)))) {
    return { ok: true, reason: "lane_busy", start: null };
  }
  const [first] = lane.filter((row) => statusOf(row) === TaskStatus.Queued).sort(byRun);
  if (!first) {
    return { ok: true, reason: "empty", start: null };
  }
  return { ok: true, reason: "start", start: { task: first, update: { status: TaskStatus.Running, updated_at: input.now } } };
}

export interface PickRetryInput {
  sku: string;
  type?: TaskType | null;
  run_no?: number | null;
  rows: readonly TaskRow[];
}
export type PickRetryResult =
  | { kind: "task"; task: TaskRow; restore_status: TaskStatus; start_round: number | null }
  | { kind: "choose"; choices: string[] }
  | { kind: "none" };

function typeRank(type: string): number {
  const index = (TASK_TYPES as readonly string[]).indexOf(type);
  return index === -1 ? TASK_TYPES.length : index;
}
const byTypeThenRun = (a: TaskRow, b: TaskRow): number => typeRank(text(a.type).toLowerCase()) - typeRank(text(b.type).toLowerCase()) || byRun(a, b);

/** The `/retry` command for one blocked task, with the run only when its type has several blocked tasks. */
function retryCommand(sku: string, row: TaskRow, blocked: readonly TaskRow[]): string {
  const type = text(row.type).toLowerCase();
  const sameType = blocked.filter((other) => text(other.type).toLowerCase() === type).length;
  return sameType > 1 ? `/retry ${sku} ${type} ${pad(runOf(row) ?? 0)}` : `/retry ${sku} ${type}`;
}

/**
 * `/retry SKU [type] [NN]`: the one blocked task to run again, the commands to choose between, or none (legacy retry).
 * The task goes back queued only when its lane has a running or queued task (KQT), running otherwise.
 */
export function pickRetryTask(input: PickRetryInput): PickRetryResult {
  const sku = text(input.sku).toUpperCase();
  const rows = rowsOfSku(input.rows, sku);
  const blocked = rows
    .filter((row) => statusOf(row) === TaskStatus.Blocked)
    .filter((row) => !input.type || text(row.type).toLowerCase() === input.type)
    .filter((row) => input.run_no === undefined || input.run_no === null || runOf(row) === input.run_no)
    .sort(byTypeThenRun);
  if (blocked.length === 0) {
    return { kind: "none" };
  }
  if (blocked.length > 1) {
    return { kind: "choose", choices: blocked.map((row) => retryCommand(sku, row, blocked)) };
  }
  const [task] = blocked as [TaskRow];
  const type = text(task.type).toLowerCase();
  const laneBusy = ofType(rows, type).some((row) => row !== task && LANE_STATUSES.includes(statusOf(row)));
  return {
    kind: "task",
    task,
    restore_status: laneBusy ? TaskStatus.Queued : TaskStatus.Running,
    start_round: ROUND_TYPES.includes(type) ? Math.max(FIRST_ROUND, roundOf(task)) : null,
  };
}

export interface LegacySkuRow {
  sku?: string | null;
  verdict?: unknown;
  verdict_reason?: unknown;
  status?: string | null;
  status_before_block?: string | null;
  last_error?: string | null;
  [column: string]: unknown;
}
export interface SummaryInput {
  sku: string;
  rows: readonly TaskRow[];
  /** The `skus` row: its status is the default flow's (and the only one of an old SKU without task rows). */
  sku_row?: LegacySkuRow | null;
}
export interface SummaryResult {
  sku: string;
  has_tasks: boolean;
  /** Number of tasks per status (unknown statuses as written). */
  counts: Record<string, number>;
  text_vi: string;
}

function isKnownStatus(status: string): status is TaskStatus {
  return (STATUS_ORDER as readonly string[]).includes(status);
}
export const statusLabel = (status: string): string => (isKnownStatus(status) ? STATUS_LABEL_VI[status] : `${UNKNOWN_VI} (${status})`);
/** Known types start with a capital at the start of a line; an unknown type is shown as written. */
const lineTypeLabel = (type: string): string => (isTaskType(type) ? capitalize(TYPE_LABEL_VI[type]) : type);
function shortError(value: unknown): string {
  const error = text(value);
  return error.length > MAX_ERROR_CHARS ? `${error.slice(0, MAX_ERROR_CHARS - 1)}${ELLIPSIS}` : error;
}

function taskLine(sku: string, row: TaskRow, blocked: readonly TaskRow[]): string {
  const type = text(row.type).toLowerCase();
  const status = statusOf(row);
  let line = `• ${lineTypeLabel(type)} ${pad(runOf(row) ?? 0)}: ${statusLabel(status)}`;
  const round = roundOf(row);
  if (round > 0 && ROUND_TYPES.includes(type) && status !== TaskStatus.Done && status !== TaskStatus.Cancelled) {
    line += ` (vòng ${round})`;
  }
  if (status === TaskStatus.Blocked) {
    const error = shortError(row.last_error);
    line += `.${error ? ` Lỗi: ${error}` : ""} Gõ ${retryCommand(sku, row, blocked)}`;
  }
  return line;
}

function legacyLine(row: LegacySkuRow): string {
  const status = text(row.status) || UNKNOWN_VI;
  if (status === SKU_STATUS_CANCELLED) {
    // TSK-2: Bắp Đại Ca pressed Huỷ on a review of the default flow: closed, not stuck; the note says where and what next.
    const note = shortError(row.last_error);
    return `Luồng chính: đã huỷ (đóng, không kẹt).${note ? ` ${note}` : ""}`;
  }
  if (status !== TaskStatus.Blocked) {
    return `Luồng chính: ${status}`;
  }
  const before = text(row.status_before_block);
  const error = shortError(row.last_error);
  return `Luồng chính: ${status}${before ? ` (dừng ở ${before})` : ""}.${error ? ` Lỗi: ${error}` : ""}`;
}

/** Steps before the default flow has any task: only `skus.status` can say where the SKU is. */
const INTAKE_STATUSES: readonly string[] = ["intake", "analyzing", "info_review"];

/** The main flow line is shown only when the tasks cannot say it (KQT, spec 2.2). */
function saysMoreThanTasks(row: LegacySkuRow, tasks: readonly TaskRow[]): boolean {
  const status = text(row.status);
  if (tasks.length === 0 || INTAKE_STATUSES.includes(status)) {
    return true;
  }
  return status === TaskStatus.Blocked && !tasks.some((task) => statusOf(task) === TaskStatus.Blocked);
}

/** Short /status text of a SKU: one line per task (unfinished ones and the latest finished per type), then the legacy status. */
export function summarizeTasks(input: SummaryInput): SummaryResult {
  const sku = text(input.sku).toUpperCase();
  const rows = rowsOfSku(input.rows, sku).sort(byTypeThenRun);
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const status = statusOf(row);
    counts[status] = (counts[status] ?? 0) + 1;
  }
  const lines: string[] = input.sku_row ? [verdictLine(input.sku_row)] : [];
  if (rows.length === 0) {
    lines.push(`${sku}: chưa có task nào.`);
  } else {
    const unknownStatuses = Object.keys(counts).filter((status) => !isKnownStatus(status));
    const parts = [...STATUS_ORDER.filter((status) => counts[status]), ...unknownStatuses].map((status) => `${counts[status]} ${statusLabel(status)}`);
    lines.push(`${sku}: ${rows.length} task (${parts.join(", ")})`);
    const blocked = rows.filter((row) => statusOf(row) === TaskStatus.Blocked);
    const types = [...new Set(rows.map((row) => text(row.type).toLowerCase()))];
    for (const type of types) {
      const lane = rows.filter((row) => text(row.type).toLowerCase() === type);
      const finished = lane.filter((row) => FINISHED_STATUSES.includes(statusOf(row)));
      const latestFinished = finished.at(-1);
      for (const row of lane) {
        if (!FINISHED_STATUSES.includes(statusOf(row)) || row === latestFinished) {
          lines.push(taskLine(sku, row, blocked));
        }
      }
      const older = finished.length - 1;
      if (older > 0) {
        lines.push(`• ${lineTypeLabel(type)}: ${older} lượt cũ hơn đã xong hoặc hủy`);
      }
    }
  }
  if (input.sku_row && saysMoreThanTasks(input.sku_row, rows)) {
    lines.push(legacyLine(input.sku_row));
  }
  return { sku, has_tasks: rows.length > 0, counts, text_vi: lines.join("\n") };
}

// ---------------------------------------------------------------------------------------------------------------------
// Default flow after /intake (Task 5): its image work, writing and posting are run 01 of `images`, `write`, `post`.

/** The default flow always works on run 01 of each type (set 01 = `02_images\`, post 01 = `03_content\`). */
export const DEFAULT_FLOW_RUN = 1;
/** Which task a `skus.status` step of the default flow belongs to; intake steps (`intake`, `analyzing`, `info_review`) belong to none. */
export const DEFAULT_FLOW_STEP_TYPE: Readonly<Record<string, TaskType>> = {
  images: TaskType.Images,
  images_review: TaskType.Images,
  content: TaskType.Write,
  content_review: TaskType.Write,
  translating: TaskType.Write,
  waiting_video: TaskType.Post,
  ready: TaskType.Post,
  scheduled: TaskType.Post,
  launching: TaskType.Post,
};
const SKU_STATUS_BLOCKED = "blocked";
/** `skus.status` once Bắp Đại Ca cancelled a review of the default flow (TSK-2): the main flow stops there for good. */
export const SKU_STATUS_CANCELLED = "cancelled";
/** Longest `tasks.last_error` kept (the /status line shows 300 characters). */
const MAX_STORED_ERROR_CHARS = 1000;

/** One change of one task: the workflow's step, the status it puts the task in, and what it knows (round, error, input). */
export interface TaskChange {
  type: string;
  status: string;
  /** Same names as `skus.status`; `/retry` starts again from it. */
  step: string;
  /** Default run 01 (the default flow). */
  run_no?: number | null;
  /** Absent keeps the row's round. */
  round?: number | null;
  /** Absent: kept when blocking, cleared otherwise. */
  last_error?: string | null;
  /** Absent keeps the row's input. */
  input?: Record<string, unknown> | null;
}

/** The `skus` row right after the default flow wrote its status (the data table update returns it). */
export interface DefaultFlowSkuRow extends LegacySkuRow {
  image_round?: number | string | null;
  content_round?: number | string | null;
  video_file?: string | null;
}

function countOf(value: unknown): number {
  const count = Math.floor(Number(value ?? 0));
  return Number.isFinite(count) && count > 0 ? count : 0;
}

/** The task changes of the default flow's step in `skus.status` (run 01 of the step's type); none for intake steps. */
export function defaultFlowChanges(row: DefaultFlowSkuRow): TaskChange[] {
  const status = text(row.status);
  const imageRound = countOf(row.image_round);
  const contentRound = countOf(row.content_round);
  switch (status) {
    case "images":
      return [{ type: TaskType.Images, status: TaskStatus.Running, step: status, round: imageRound }];
    case "images_review":
      return [{ type: TaskType.Images, status: TaskStatus.Waiting, step: status, round: imageRound }];
    case "content":
      return [
        { type: TaskType.Images, status: TaskStatus.Done, step: "images_review" },
        { type: TaskType.Write, status: TaskStatus.Running, step: status, round: contentRound },
      ];
    case "content_review":
      return [{ type: TaskType.Write, status: TaskStatus.Waiting, step: status, round: contentRound }];
    case "translating":
      return [{ type: TaskType.Write, status: TaskStatus.Running, step: status, round: contentRound }];
    case "waiting_video":
      return [
        { type: TaskType.Write, status: TaskStatus.Done, step: "translating" },
        { type: TaskType.Post, status: TaskStatus.Waiting, step: status },
      ];
    case "ready": {
      const video = text(row.video_file);
      return [{ type: TaskType.Post, status: TaskStatus.Waiting, step: status, ...(video ? { input: { video } } : {}) }];
    }
    case "scheduled":
    case "launching":
      return [{ type: TaskType.Post, status: TaskStatus.Running, step: status }];
    case SKU_STATUS_BLOCKED: {
      const before = text(row.status_before_block);
      const type = DEFAULT_FLOW_STEP_TYPE[before];
      return type ? [{ type, status: TaskStatus.Blocked, step: before, last_error: text(row.last_error) }] : [];
    }
    default:
      return [];
  }
}

export interface TrackTasksInput {
  sku: string;
  rows: readonly TaskRow[];
  now: string;
  sku_pattern?: string | null;
  /** The `skus` row after a default-flow step: its changes come from `defaultFlowChanges`. */
  sku_row?: DefaultFlowSkuRow | null;
  /** Explicit changes (they win over `sku_row`): a step that does not change `skus.status`, a launch, a `/retry`. */
  changes?: readonly TaskChange[] | null;
}
export interface TaskWrite {
  /** `insert` a new row, or `update` every row with this `task_id` (duplicates included). */
  op: "insert" | "update";
  task_id: string;
  row: NewTaskRow;
}
/** A queued task task_track starts because its lane freed (its row is already in `writes` as `running`). */
export interface QueuedStart {
  task_id: string;
  sku: string;
  type: TaskType;
  run_no: number;
  /** Image set NN (= run), for an `images` task. */
  set?: number;
  /** Post NN (= run), for a `write` task (/write, TXT-3, Task 8). */
  post?: number;
  /** From the task input; "" when none or unreadable. */
  idea: string;
  /** The task's round (a retried task restarts there), at least 1. */
  start_round: number;
  /** `write` only: the step to start from (`translating` runs the Khmer translation again, anything else writes the drafts). */
  step?: string;
  /** True when the task was waiting in the queue before this call (task_track tells Bắp Đại Ca); false for a task just added. */
  from_queue: boolean;
  message_vi: string;
}
export type TrackTasksResult = { ok: true; sku: string; writes: TaskWrite[]; starts: QueuedStart[] } | Failure;

/**
 * Types whose runs NN >= 02 task_track starts by itself: image sets (/images, Task 7), posts (/write, Task 8) and post runs
 * (/post, Task 10: a running post run is all launch_runner needs to post its reserved slots; task_track only tells Bắp Đại Ca).
 */
/** ADS-1, ADS-2 (P6): an ads task NN >= 02 (`/ads SKU`) also starts by itself when its own lane frees. */
const AUTO_START_TYPES: readonly TaskType[] = [TaskType.Images, TaskType.Write, TaskType.Post, TaskType.Ads];

/**
 * Queued tasks that task_track may start by itself when their lane frees: image sets, posts and post runs NN >= 02.
 * A queued run 01 (a /retry of the default flow) needs its legacy retry and stays queued, except an ads task: ads 01 (the camp
 * of run 01's post, P6 Task 12) has no legacy retry and only waits for its lane, so it starts like any other ads task.
 */
function canAutoStart(row: NewTaskRow): boolean {
  return AUTO_START_TYPES.includes(row.type) && (row.run_no > DEFAULT_FLOW_RUN || row.type === TaskType.Ads);
}

/** The set of a started image task, or the post of a started write task (a post run starts no workflow: nothing). */
function startTarget(row: NewTaskRow): Pick<QueuedStart, "set" | "post"> {
  // A post run or an ads task starts no workflow here: launch_runner runs their slots.
  if (row.type === TaskType.Post || row.type === TaskType.Ads) {
    return {};
  }
  return row.type === TaskType.Write ? { post: row.run_no } : { set: row.run_no };
}

function inputIdea(input: string): string {
  try {
    const parsed: unknown = JSON.parse(input);
    const idea = parsed !== null && typeof parsed === "object" ? (parsed as { idea?: unknown }).idea : undefined;
    return typeof idea === "string" ? idea : "";
  } catch {
    return "";
  }
}

function isTaskStatus(value: string): value is TaskStatus {
  return (Object.values(TaskStatus) as string[]).includes(value);
}

/** A stored row in the shape a workflow writes back (other columns such as `id` are left out). */
function normalizedRow(row: TaskRow, sku: string, type: TaskType, run: number, now: string): NewTaskRow {
  const status = statusOf(row);
  return {
    task_id: taskId(sku, type, run),
    sku,
    type,
    run_no: run,
    status: isTaskStatus(status) ? status : TaskStatus.Running,
    step: text(row.step),
    round: roundOf(row),
    input: text(row.input) || "{}",
    last_error: text(row.last_error),
    status_before_block: text(row.status_before_block),
    created_at: text(row.created_at) || now,
    updated_at: now,
  };
}

const cutError = (value: unknown): string => text(value).slice(0, MAX_STORED_ERROR_CHARS);

/**
 * The rows to write for the default flow's progress (read before write: the caller read the SKU's `tasks` rows just before).
 * A missing row is inserted, except for a block (an old SKU without rows keeps the legacy `/retry`); a cancelled task is left alone.
 * Blocking keeps the status the task had (`status_before_block`) and the error; any other change clears the error.
 * In every lane a change touched, when no task of that lane runs (a waiting one does not count, KQT-7), the oldest queued task
 * that can start by itself (`canAutoStart`) is set running and returned in `starts` for task_track to launch: the next of the
 * queue when a task ends or moves to waiting, or a task just added queued (/images) when its lane is free.
 * A change to running is written as given: a waiting task going on (new round, after approval) is never queued (KQT).
 */
export function trackTasks(input: TrackTasksInput): TrackTasksResult {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") {
    return sku;
  }
  const changes = input.changes ?? (input.sku_row ? defaultFlowChanges(input.sku_row) : []);
  const current = new Map<string, NewTaskRow>();
  for (const row of rowsOfSku(input.rows, sku)) {
    const type = text(row.type).toLowerCase();
    const run = runOf(row);
    if (isTaskType(type) && run !== null) {
      current.set(taskId(sku, type, run), normalizedRow(row, sku, type, run, input.now));
    }
  }
  const writes = new Map<string, TaskWrite>();
  /** Lanes touched by a change: when none of their tasks runs, their next queued task may start. */
  const lanes = new Set<TaskType>();
  for (const change of changes) {
    const type = checkType(change.type);
    if (typeof type !== "string") {
      return type;
    }
    const status = text(change.status).toLowerCase();
    if (!isTaskStatus(status)) {
      return fail("TASK_STATUS_INVALID", `Trạng thái task "${status}" không có.`, `Dùng một trong: ${Object.values(TaskStatus).join(", ")}.`);
    }
    const run = change.run_no ?? DEFAULT_FLOW_RUN;
    if (!Number.isInteger(run) || run < RUN_MIN || run > RUN_MAX) {
      return fail("TASK_RUN_LIMIT", `Lượt ${run} không hợp lệ (${RUN_MIN}..${RUN_MAX}).`, "Báo người phụ trách kỹ thuật.");
    }
    const id = taskId(sku, type, run);
    const existing = current.get(id);
    const blocking = status === TaskStatus.Blocked;
    if ((!existing && blocking) || existing?.status === TaskStatus.Cancelled) {
      continue;
    }
    const base: NewTaskRow = existing ?? {
      task_id: id,
      sku,
      type,
      run_no: run,
      status: TaskStatus.Running,
      step: "",
      round: 0,
      input: "{}",
      last_error: "",
      status_before_block: "",
      created_at: input.now,
      updated_at: input.now,
    };
    const wasBlocked = base.status === TaskStatus.Blocked;
    const row: NewTaskRow = {
      ...base,
      status,
      step: text(change.step) || base.step,
      round: change.round === undefined || change.round === null ? base.round : countOf(change.round),
      input: change.input ? JSON.stringify(change.input) : base.input,
      last_error: blocking ? cutError(change.last_error ?? base.last_error) : cutError(change.last_error ?? ""),
      status_before_block: blocking && !wasBlocked && existing ? base.status : base.status_before_block,
      updated_at: input.now,
    };
    current.set(id, row);
    writes.set(id, { op: writes.get(id)?.op ?? (existing ? "update" : "insert"), task_id: id, row });
    lanes.add(type);
  }
  const starts: QueuedStart[] = [];
  for (const type of lanes) {
    const lane = [...current.values()].filter((row) => row.type === type);
    if (lane.some((row) => STARTED_STATUSES.includes(row.status))) {
      continue;
    }
    const [first] = lane.filter((row) => row.status === TaskStatus.Queued && canAutoStart(row)).sort((a, b) => byRun({ ...a }, { ...b }));
    if (!first) {
      continue;
    }
    const row: NewTaskRow = { ...first, status: TaskStatus.Running, updated_at: input.now };
    const fromQueue = writes.get(row.task_id)?.op !== "insert";
    current.set(row.task_id, row);
    writes.set(row.task_id, { op: writes.get(row.task_id)?.op ?? "update", task_id: row.task_id, row });
    starts.push({
      task_id: row.task_id,
      sku,
      type,
      run_no: row.run_no,
      ...startTarget(row),
      idea: inputIdea(row.input),
      start_round: Math.max(FIRST_ROUND, row.round),
      ...(type === TaskType.Write ? { step: row.step } : {}),
      from_queue: fromQueue,
      message_vi: `Bắt đầu ${TYPE_LABEL_VI[type]} ${pad(row.run_no)} của ${sku}${fromQueue ? " (tới lượt trong hàng chờ)" : ""}.`,
    });
  }
  return { ok: true, sku, writes: [...writes.values()], starts };
}
