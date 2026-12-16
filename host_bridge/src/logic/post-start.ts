/**
 * New post on demand (TXT-3, TSK-1, Task 8): `/write SKU [idea]` opens task `write` NN (NN >= 02; post 01 is the default flow's
 * and lives in `03_content\`). Post NN is written in `03_content\post_NN\` by the same content_writing and khmer_translation as
 * post 01, but it runs on its task state: it never reads or writes `skus.status` / `content_round`, never starts the video
 * watch or posting (`/post`, Task 10). Pure.
 */
import { FIRST_VERSION, postDir, versionLabel } from "../files/versions.js";
import { checkIdea } from "./image-set.js";
import type { LogicIssue } from "./issue.js";
import { type TaskChange, type TaskRow, TaskStatus, TaskType, latestTask, nextRunNo, startTask, taskId } from "./tasks.js";

/** Approvals and feedback stage of post 01 (the default flow), as before tasks. */
export const CONTENT_STAGE = "content";
/** Post NN >= 02 has its own stage, so two reviews of one SKU (and their feedback rows) never mix: `content_post_02`. */
const POST_STAGE_PREFIX = "content_post_";
const POST_LABEL_PREFIX_VI = " · bài ";
/** Post 01 is always the default flow's (`03_content\`): `/write` makes post 02 or later, even for a SKU without post 01 yet. */
const DEFAULT_FLOW_POST_IS_RESERVED = true;
/** The task's first step: the 3 drafts (same name as `skus.status` of post 01). */
const STEP_DRAFTS = "content";
/** `skus.status` values before the product info is confirmed: there is no confirmed `brief.json` to write from. */
const UNCONFIRMED_STATUSES: readonly string[] = ["intake", "analyzing", "info_review"];
const SKU_STATUS_BLOCKED = "blocked";

type Failure = { ok: false; error: LogicIssue };
const issue = (code: string, message_vi: string, action_vi: string): Failure => ({ ok: false, error: { code, message_vi, action_vi } });
const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());

/** Stage of the drafts review and the feedback rows of a post: `content` for post 01, `content_post_NN` otherwise. */
export function contentStage(post: number = FIRST_VERSION): string {
  return post === FIRST_VERSION ? CONTENT_STAGE : `${POST_STAGE_PREFIX}${versionLabel(post)}`;
}

/**
 * Direction line put first in the drafts request when the reviewer gave an idea; "" without an idea. Once there is feedback on
 * the post, the idea steps back: the newer words win where they differ, otherwise the model keeps writing to the first idea.
 */
export function postIdeaHint(idea: string, hasFeedback = false): string {
  const value = idea.trim();
  if (value === "") return "";
  if (hasFeedback) {
    return `Ý tưởng ban đầu của người duyệt cho bài này (góp ý bên dưới được ưu tiên: trái nhau thì theo góp ý mới nhất, chỉ giữ phần ý tưởng không trái; không thêm con số nào ngoài số được phép): ${value}`;
  }
  return `Ý tưởng của người duyệt cho BÀI MỚI này (dùng làm hướng viết cho cả 3 bài; không chép bài cũ của sản phẩm; không thêm con số nào ngoài số được phép): ${value}`;
}

/** What the workflows need to run post NN >= 02: its folder, label, approvals stage, task and idea. */
export interface PostRun {
  post: number;
  post_no: string;
  /** `03_content/post_NN`. */
  post_dir: string;
  /** Added after the SKU in Telegram texts: ` · bài 02`. */
  post_label: string;
  approval_stage: string;
  task_id: string;
  idea: string;
}

export function postRun(sku: string, post: number, idea?: string | null): PostRun {
  const post_no = versionLabel(post);
  return {
    post,
    post_no,
    post_dir: postDir(post),
    post_label: `${POST_LABEL_PREFIX_VI}${post_no}`,
    approval_stage: contentStage(post),
    task_id: taskId(sku, TaskType.Write, post),
    idea: text(idea).replace(/\s+/g, " "),
  };
}

export interface CheckPostTaskInput {
  sku: string;
  post: number;
  /** The SKU's `tasks` rows. */
  rows: readonly TaskRow[];
}

/**
 * Post NN >= 02 runs only while its task `write` NN is running (task_track or /retry set it so just before). Anything else is a
 * stale or doubled run: refused WITHOUT the [sku=...] tag, so error_handler blocks neither the SKU nor the task.
 */
export function checkPostTask(input: CheckPostTaskInput): { ok: true; task_id: string } | Failure {
  const sku = text(input.sku).toUpperCase();
  const id = taskId(sku, TaskType.Write, input.post);
  const row = latestTask(input.rows, sku, TaskType.Write, input.post);
  const status = text(row?.status).toLowerCase();
  if (status !== TaskStatus.Running) {
    const post_no = versionLabel(input.post);
    return issue(
      "POST_TASK_NOT_RUNNING",
      `Bài ${post_no} của SKU ${sku} đang ở trạng thái ${status || "chưa có task"} (task ${id}), chỉ chạy khi task đang chạy.`,
      `Gõ /status ${sku} để xem; task kẹt thì gõ /retry ${sku} write ${post_no}.`,
    );
  }
  return { ok: true, task_id: id };
}

export interface StartPostInput {
  sku: string;
  idea?: string | null;
  /** The `skus` row of the SKU, or null when there is none. */
  sku_row: { status?: unknown; status_before_block?: unknown; [column: string]: unknown } | null;
  /** `01_analysis/brief.json` of the SKU was read (what content_writing writes from). */
  has_brief: boolean;
  /** The SKU's `tasks` rows. */
  task_rows: readonly TaskRow[];
  now: string;
  sku_pattern?: string | null;
}

export type StartPostResult =
  | {
      ok: true;
      sku: string;
      post: number;
      task_id: string;
      queued: boolean;
      idea: string;
      /**
       * The `tasks` row to write through task_track, always `queued`: task_track starts it at once when the lane is free
       * (`queued` false) or when the write task ahead ends (trackTasks `starts`).
       */
      change: TaskChange & { run_no: number; round: number; input: { post: number; idea: string } };
      message_vi: string;
    }
  | Failure;

/**
 * `/write SKU [idea]` (TXT-3, TSK-1, Task 8): checks the SKU (row, confirmed info, brief) and the idea, and opens task `write` NN
 * (NN >= 02), queued behind a write task of the SKU that is queued, running or waiting. Changes nothing of the SKU's main status,
 * `content_round` or post 01.
 */
export function startPost(input: StartPostInput): StartPostResult {
  const next = nextRunNo({ sku: input.sku, type: TaskType.Write, rows: input.task_rows, has_legacy: DEFAULT_FLOW_POST_IS_RESERVED, sku_pattern: input.sku_pattern });
  if (!next.ok) {
    return next;
  }
  const { sku, run_no: post } = next;
  const row = input.sku_row;
  if (!row) {
    return issue("SKU_NOT_FOUND", `Không thấy SKU ${sku}.`, `Gõ /intake ${sku} trước, rồi /write ${sku}.`);
  }
  const status = text(row.status);
  const step = status === SKU_STATUS_BLOCKED ? text(row.status_before_block) : status;
  if (UNCONFIRMED_STATUSES.includes(step)) {
    return issue("INFO_NOT_CONFIRMED", `SKU ${sku} chưa xác nhận thông tin sản phẩm (trạng thái ${status}).`, `Xác nhận thông tin SKU ${sku} trước, rồi gõ lại /write ${sku}.`);
  }
  if (!input.has_brief) {
    return issue("BRIEF_MISSING", `SKU ${sku} chưa có 01_analysis\\brief.json để viết bài.`, `Xác nhận lại thông tin SKU ${sku} (/retry ${sku} ở bước intake) để có brief.json, rồi gõ lại /write ${sku}.`);
  }
  const checked = checkIdea(input.idea);
  if (!checked.ok) {
    return checked;
  }
  const { idea } = checked;
  const taskInput = { post, idea };
  const started = startTask({ sku, type: TaskType.Write, rows: input.task_rows, has_legacy: DEFAULT_FLOW_POST_IS_RESERVED, input: taskInput, now: input.now, sku_pattern: input.sku_pattern });
  if (!started.ok) {
    return started;
  }
  return {
    ok: true,
    sku,
    post,
    task_id: started.task.task_id,
    queued: started.queued,
    idea,
    change: { type: TaskType.Write, run_no: post, status: TaskStatus.Queued, step: STEP_DRAFTS, round: 0, input: taskInput },
    message_vi: started.message_vi,
  };
}
