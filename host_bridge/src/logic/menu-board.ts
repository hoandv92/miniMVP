/**
 * Task board of the Telegram menu (MNU-3, MNU-4, MNU-5): what waits for Bắp Đại Ca, what is stuck, running, queued and
 * the newest finished tasks, one page at a time. Pure: the menu route reads the rows and sends the result.
 */
import type { InlineButton } from "../telegram/client.js";
import { type ApprovalRow, OPEN_APPROVAL_STATE } from "./approvals.js";
import { encodeMenuCallback, MenuAction } from "./menu.js";
import { runOf, type TaskRow, TaskStatus, type TaskType, TYPE_LABEL_VI, uniqueTaskRows } from "./tasks.js";

export enum BoardGroup {
  WAITING = "waiting",
  BLOCKED = "blocked",
  RUNNING = "running",
  QUEUED = "queued",
  DONE = "done",
}

const GROUP_TITLE_VI: Readonly<Record<BoardGroup, string>> = {
  [BoardGroup.WAITING]: "⏳ Chờ duyệt",
  [BoardGroup.BLOCKED]: "🔴 Kẹt",
  [BoardGroup.RUNNING]: "▶️ Đang chạy",
  [BoardGroup.QUEUED]: "🕒 Xếp hàng",
  [BoardGroup.DONE]: "✅ Xong gần đây",
};

/** `approvals.stage` names (docs/contracts/data_tables.md); a `_NN` suffix is the run number. */
const STAGE_LABEL_VI: Readonly<Record<string, string>> = {
  info: "thông tin SKU",
  images: "ảnh",
  images_set: "bộ ảnh",
  content: "bài",
  content_post: "bài",
  post_run: "câu hỏi đăng",
  ads_choice: "câu hỏi quảng cáo",
  intake_info: "câu hỏi nhập SKU",
  schedule: "lịch đăng",
  scene_suggestion: "bối cảnh",
  video_choice: "chọn video",
};
const STAGE_RUN_SUFFIX = /_(\d{1,2})$/;

export const BOARD_TITLE = "📋 Bảng việc";
export const BOARD_EMPTY_TEXT = "📋 Không có việc nào.";
/** The relay takes at most 10 keyboard rows; 2 item buttons a row plus the paging row. */
const BUTTONS_PER_ROW = 2;
const MAX_ITEM_ROWS = 9;
export const BOARD_PAGE_SIZE_MAX = BUTTONS_PER_ROW * MAX_ITEM_ROWS;
const MAX_LINE_CHARS = 120;
const PREVIOUS_LABEL = "◀ Trước";
const NEXT_LABEL = "Sau ▶";
const CANCEL_LIST_LABEL = "🗑 Huỷ việc";
export const CANCEL_LIST_TITLE = "🗑 Huỷ việc · chọn một việc";
export const CANCEL_LIST_EMPTY_TEXT = "🗑 Không có việc nào để huỷ.";
/** Tasks a cancel can still close, in board order. */
const UNFINISHED_STATUSES: readonly string[] = [TaskStatus.Waiting, TaskStatus.Blocked, TaskStatus.Running, TaskStatus.Queued];

export interface BoardInput {
  tasks: readonly TaskRow[];
  approvals: readonly ApprovalRow[];
  /** 0-based; out of range is clamped. */
  page: number;
  pageSize: number;
  doneCount: number;
}

export interface BoardMessage {
  text: string;
  buttons: InlineButton[][];
}

interface BoardItem {
  group: BoardGroup;
  line: string;
  button?: InlineButton;
}

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const skuOf = (row: { sku?: unknown }): string => text(row.sku).toUpperCase();
const statusOf = (row: TaskRow): string => text(row.status).toLowerCase();
const timeOf = (value: unknown): number => Date.parse(text(value)) || 0;
const clip = (value: string): string => (value.length > MAX_LINE_CHARS ? `${value.slice(0, MAX_LINE_CHARS - 1)}…` : value);

function stageLabel(stage: string): string {
  const run = STAGE_RUN_SUFFIX.exec(stage);
  const base = run ? stage.slice(0, run.index) : stage;
  const label = STAGE_LABEL_VI[base] ?? stage;
  return run ? `${label} ${run[1]}` : label;
}

function taskName(row: TaskRow): string {
  const type = text(row.type).toLowerCase();
  const run = runOf(row);
  const label = TYPE_LABEL_VI[type as TaskType] ?? type;
  return `${skuOf(row)} ${label}${run === null ? "" : ` ${String(run).padStart(2, "0")}`}`;
}

function approvalItem(row: ApprovalRow): BoardItem {
  const name = `${skuOf(row)} ${stageLabel(text(row.stage))}`;
  const id = text(row.approval_id);
  return {
    group: BoardGroup.WAITING,
    line: `• ${name}`,
    ...(id ? { button: { text: `Mở · ${name}`, callback_data: encodeMenuCallback(MenuAction.OPEN, id) } } : {}),
  };
}

function taskItem(group: BoardGroup, row: TaskRow): BoardItem {
  const name = taskName(row);
  const run = runOf(row);
  const error = group === BoardGroup.BLOCKED ? text(row.last_error) : "";
  const line = `• ${name}${error ? `: ${error.replace(/\s+/g, " ")}` : ""}`;
  if (group !== BoardGroup.BLOCKED || run === null) return { group, line };
  const data = encodeMenuCallback(MenuAction.RETRY, skuOf(row), text(row.type).toLowerCase(), String(run));
  return { group, line, button: { text: `Chạy lại · ${name}`, callback_data: data } };
}

function boardItems(input: BoardInput): BoardItem[] {
  const tasks = uniqueTaskRows(input.tasks);
  const withStatus = (status: string): TaskRow[] => tasks.filter((row) => statusOf(row) === status);
  const open = input.approvals.filter((row) => OPEN_APPROVAL_STATE.test(text(row.state)));
  const askedSkus = new Set(open.map(skuOf));
  const done = withStatus(TaskStatus.Done)
    .sort((a, b) => timeOf(b.updated_at) - timeOf(a.updated_at))
    .slice(0, Math.max(0, input.doneCount));
  return [
    ...open.map(approvalItem),
    // A task waiting without any open question (a post waiting for its video) must not disappear from the board.
    ...withStatus(TaskStatus.Waiting)
      .filter((row) => !askedSkus.has(skuOf(row)))
      .map((row) => taskItem(BoardGroup.WAITING, row)),
    ...withStatus(TaskStatus.Blocked).map((row) => taskItem(BoardGroup.BLOCKED, row)),
    ...withStatus(TaskStatus.Running).map((row) => taskItem(BoardGroup.RUNNING, row)),
    ...withStatus(TaskStatus.Queued).map((row) => taskItem(BoardGroup.QUEUED, row)),
    ...done.map((row) => taskItem(BoardGroup.DONE, row)),
  ];
}

export function buildBoard(input: BoardInput): BoardMessage {
  const items = boardItems(input);
  if (items.length === 0) return { text: BOARD_EMPTY_TEXT, buttons: [] };
  const size = Math.min(Math.max(1, Math.floor(input.pageSize) || 1), BOARD_PAGE_SIZE_MAX);
  const pages = Math.ceil(items.length / size);
  const page = Math.min(Math.max(0, Math.floor(input.page) || 0), pages - 1);
  const shown = items.slice(page * size, (page + 1) * size);

  const lines = [pages > 1 ? `${BOARD_TITLE} · Trang ${page + 1}/${pages}` : BOARD_TITLE];
  let group: BoardGroup | null = null;
  for (const item of shown) {
    if (item.group !== group) {
      group = item.group;
      lines.push("", GROUP_TITLE_VI[group]);
    }
    lines.push(clip(item.line));
  }

  const itemButtons = shown.flatMap((item) => (item.button ? [item.button] : []));
  const buttons: InlineButton[][] = [];
  for (let at = 0; at < itemButtons.length; at += BUTTONS_PER_ROW) {
    buttons.push(itemButtons.slice(at, at + BUTTONS_PER_ROW));
  }
  const paging = pageButtons(MenuAction.PAGE, page, pages);
  // Shares the paging row: a row of its own would pass the relay's 10 rows.
  if (uniqueTaskRows(input.tasks).some((row) => UNFINISHED_STATUSES.includes(statusOf(row)))) {
    paging.push({ text: CANCEL_LIST_LABEL, callback_data: encodeMenuCallback(MenuAction.CANCELS, "0") });
  }
  if (paging.length > 0) buttons.push(paging);
  return { text: lines.join("\n"), buttons };
}

function pageButtons(action: MenuAction, page: number, pages: number): InlineButton[] {
  const buttons: InlineButton[] = [];
  if (page > 0) buttons.push({ text: PREVIOUS_LABEL, callback_data: encodeMenuCallback(action, String(page - 1)) });
  if (page < pages - 1) buttons.push({ text: NEXT_LABEL, callback_data: encodeMenuCallback(action, String(page + 1)) });
  return buttons;
}

/** Every unfinished task with a button that asks to cancel it (KQT-8), one page at a time. */
export function buildCancelList(input: { tasks: readonly TaskRow[]; page: number; pageSize: number }): BoardMessage {
  const rows = uniqueTaskRows(input.tasks)
    .filter((row) => UNFINISHED_STATUSES.includes(statusOf(row)) && runOf(row) !== null)
    .sort((a, b) => taskName(a).localeCompare(taskName(b), "vi"));
  if (rows.length === 0) return { text: CANCEL_LIST_EMPTY_TEXT, buttons: [] };
  const size = Math.min(Math.max(1, Math.floor(input.pageSize) || 1), BOARD_PAGE_SIZE_MAX);
  const pages = Math.ceil(rows.length / size);
  const page = Math.min(Math.max(0, Math.floor(input.page) || 0), pages - 1);
  const shown = rows.slice(page * size, (page + 1) * size);
  const items = shown.map((row) => ({
    text: taskName(row),
    callback_data: encodeMenuCallback(MenuAction.CANCEL_PICK, text(row.type).toLowerCase(), skuOf(row), String(runOf(row)).padStart(2, "0")),
  }));
  const buttons: InlineButton[][] = [];
  for (let at = 0; at < items.length; at += BUTTONS_PER_ROW) buttons.push(items.slice(at, at + BUTTONS_PER_ROW));
  const paging = pageButtons(MenuAction.CANCELS, page, pages);
  if (paging.length > 0) buttons.push(paging);
  const title = pages > 1 ? `${CANCEL_LIST_TITLE} · Trang ${page + 1}/${pages}` : CANCEL_LIST_TITLE;
  return { text: [title, "", ...shown.map((row) => `• ${taskName(row)}`)].join("\n"), buttons };
}
