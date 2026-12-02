/**
 * Independent tasks per run (TSK-1, amend 2026-12-02; table `tasks` in docs/contracts/data_tables.md).
 * Every job on a SKU (image set, new post, posting; ads later) is one task row with its own run number `NN` per (sku, type).
 * The same type on one SKU queues; different types run side by side; a blocked task does not hold its lane or lock the SKU.
 * Pure: the workflow reads the `tasks` rows, calls these rules, then writes the row they return (read before write: Data
 * Tables have no unique constraint, and telegram_poller handles commands one at a time).
 */
import { DEFAULT_SKU_PATTERN_SOURCE } from "./inputs.js";
import type { LogicIssue } from "./issue.js";

/** Enum `tasks.type`. */
export const TaskType = { Images: "images", Write: "write", Post: "post" } as const;
export type TaskType = (typeof TaskType)[keyof typeof TaskType];
/** In display and lane order. */
export const TASK_TYPES: readonly TaskType[] = [TaskType.Images, TaskType.Write, TaskType.Post];
/** Named in the spec (ADS-1) but not usable before the ads plan. */
export const RESERVED_TASK_TYPES: readonly string[] = ["ads"];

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
/** Statuses that hold the (sku, type) lane: a new task of that lane is queued behind them. */
const LANE_STATUSES: readonly string[] = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting];
/** Statuses of a task that has started and is not finished: while one exists, no queued task of the lane starts. */
const STARTED_STATUSES: readonly string[] = [TaskStatus.Running, TaskStatus.Waiting];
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

const TYPE_LABEL_VI: Record<TaskType, string> = { images: "bộ ảnh", write: "bài", post: "lượt đăng" };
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
  if (RESERVED_TASK_TYPES.includes(type)) {
    return fail("TASK_TYPE_RESERVED", `Loại task "${type}" chưa dùng được (làm sau, theo ADS-1).`, `Dùng một trong: ${TASK_TYPES.join(", ")}.`);
  }
  if (!isTaskType(type)) {
    return fail("TASK_TYPE_INVALID", `Loại task "${type}" không có.`, `Dùng một trong: ${TASK_TYPES.join(", ")}.`);
  }
  return type;
}

function checkSku(raw: unknown, patternSource: unknown): string | Failure {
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

const ofType = (rows: readonly TaskRow[], type: string): TaskRow[] => rows.filter((row) => text(row.type).toLowerCase() === type);
const statusOf = (row: TaskRow): string => text(row.status).toLowerCase();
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

/** A new task of (sku, type): queued behind the lane's queued/running/waiting tasks, running otherwise. */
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
    ? `${capitalize(label)} của ${sku} xếp hàng sau: ${ahead.map((row) => `${TYPE_LABEL_VI[type]} ${pad(runOf(row) ?? 0)}`).join(", ")}.`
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

/** When a task of (sku, type) ends (done, blocked, cancelled): the queued task to start next, FIFO, or null. */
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

/** `/retry SKU [type] [NN]`: the one blocked task to run again, the commands to choose between, or none (legacy retry). */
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
const statusLabel = (status: string): string => (isKnownStatus(status) ? STATUS_LABEL_VI[status] : `${UNKNOWN_VI} (${status})`);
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
  if (status !== TaskStatus.Blocked) {
    return `Luồng chính: ${status}`;
  }
  const before = text(row.status_before_block);
  const error = shortError(row.last_error);
  return `Luồng chính: ${status}${before ? ` (dừng ở ${before})` : ""}.${error ? ` Lỗi: ${error}` : ""}`;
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
  const lines: string[] = [];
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
  if (input.sku_row) {
    lines.push(legacyLine(input.sku_row));
  }
  return { sku, has_tasks: rows.length > 0, counts, text_vi: lines.join("\n") };
}
