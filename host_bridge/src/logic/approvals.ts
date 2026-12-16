/**
 * Approval keyboards (TSK-2, amend 2026-12-02; docs/contracts/telegram.md, buttons and approvals).
 * request_approval sends `callback_data = a:<approval_id>:<choice>` laid out in rows of 3. When a long message follows an
 * approval message (the prompts of "Lấy prompt" or `/prompt`), its last part repeats the same keyboard so Bắp Đại Ca does not
 * scroll up. A pressed button carries the real keyboard; a typed `/prompt` has none, so it is rebuilt here. Pure.
 */
import type { InlineButton } from "../telegram/client.js";
import type { LogicIssue } from "./issue.js";
import { SKU_STATUS_CANCELLED, TYPE_LABEL_VI, TaskStatus, TaskType, checkSku, taskId } from "./tasks.js";

export interface ApprovalButton {
  label: string;
  choice: string;
}

/** request_approval's layout: 3 buttons per row (Send message (4) = 3 + 1, …). */
export const KEYBOARD_ROW_SIZE = 3;
/** Same pattern as request_approval and telegram_poller (`^a:([a-z0-9]{1,16}):([a-z0-9]{1,16})$`). */
const APPROVAL_ID_PATTERN = /^[a-z0-9]{1,16}$/;
/** Approval states that still wait for Bắp Đại Ca: a button (`waiting`) or a typed answer (`awaiting_text:<choice>[:<update_id>]`). */
export const OPEN_APPROVAL_STATE = /^(waiting|awaiting_text(:.*)?)$/;
const STATE_WAITING = "waiting";
/** Set 01's image review (image_generation, stage `images`); `/prompt SKU` sends set 01's prompts. */
const STAGE_IMAGES = "images";

/**
 * Huỷ (TSK-2): request_approval adds it as the last button of every review that passes `cancellable: true` (image reviews,
 * post choices, the /post questions). Pressing it asks once; the confirm buttons carry `cancelok` / `cancelno`, which
 * request_approval refuses as a caller's choice.
 */
export const ApprovalChoice = { Cancel: "cancel", CancelConfirm: "cancelok", CancelBack: "cancelno" } as const;
export const CANCEL_BUTTON: ApprovalButton = { label: "Huỷ", choice: ApprovalChoice.Cancel };

/** The buttons image_generation puts on an image review (Build approval prompt), in order (Huỷ comes after them). */
export const IMAGE_REVIEW_BUTTONS: readonly ApprovalButton[] = [
  { label: "Duyệt", choice: "ok" },
  { label: "Góp ý", choice: "fb" },
  { label: "Làm lại cả bộ", choice: "redo" },
  { label: "Lấy prompt", choice: "prompt" },
];

/** The inline keyboard request_approval sends for these buttons. */
export function approvalKeyboard(approvalId: string, buttons: readonly ApprovalButton[]): InlineButton[][] {
  const rows: InlineButton[][] = [];
  buttons.forEach((button, index) => {
    if (index % KEYBOARD_ROW_SIZE === 0) rows.push([]);
    rows.at(-1)?.push({ text: button.label, callback_data: `a:${approvalId}:${button.choice}` });
  });
  return rows;
}

/** A row of `approvals` as n8n returns it. */
export interface ApprovalRow {
  approval_id?: string | null;
  sku?: string | null;
  stage?: string | null;
  state?: string | null;
  created_at?: string | null;
  [column: string]: unknown;
}

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());

/**
 * The keyboard a typed `/prompt SKU` repeats: the image review of the SKU's newest set 01 approval still waiting for a button
 * (an approval waiting for a text has no keyboard any more). Null when none.
 */
export function promptKeyboard(input: { sku: string; rows: readonly ApprovalRow[] }): { approval_id: string; buttons: InlineButton[][] } | null {
  const sku = text(input.sku).toUpperCase();
  const [newest] = input.rows
    .filter((row) => text(row.sku).toUpperCase() === sku && text(row.stage) === STAGE_IMAGES && text(row.state) === STATE_WAITING)
    .filter((row) => APPROVAL_ID_PATTERN.test(text(row.approval_id)))
    .sort((a, b) => text(b.created_at).localeCompare(text(a.created_at)));
  if (!newest) {
    return null;
  }
  const approvalId = text(newest.approval_id);
  return { approval_id: approvalId, buttons: approvalKeyboard(approvalId, [...IMAGE_REVIEW_BUTTONS, CANCEL_BUTTON]) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Huỷ hẳn (TSK-2): which task a review belongs to and what cancelling it closes.

const RUN_WIDTH = 2;
const pad = (run: number): string => String(run).padStart(RUN_WIDTH, "0");

export interface ApprovalRun {
  type: TaskType;
  run_no: number;
  /** The task step the review waits at (`images_review`, `content_review`, `post_choice`); also `skus.status` for run 01. */
  step: string;
  /** Run 01 of the default flow after /intake: its review also holds `skus.status`. */
  default_flow: boolean;
  label_vi: string;
}

/**
 * Stage of both `/ads SKU` questions (ADS-2, P6 Task 14: which post, which camp schedule). Task `ads NN` is only opened once
 * both are answered (/logic/ads-start), so Huỷ there closes the dialogue and nothing else; the SKU row is never touched.
 */
export const ADS_CHOICE_STAGE = "ads_choice";

/**
 * Stage of every question of the `/intake SKU` dialog (INT-3, amend 2026-12-04; P6 Task 18). The dialog runs while the SKU is
 * still in inbox, before any `skus` row or task exists, so Huỷ hẳn (and expiry) only ends the dialogue: nothing moves.
 */
export const INTAKE_INFO_STAGE = "intake_info";

/** Stages of the reviews that carry Huỷ, and the task they belong to. Other stages (info, schedule, video_choice) have no Huỷ. */
const RUN_STAGES: readonly { pattern: RegExp; type: TaskType; step: string }[] = [
  { pattern: /^images$/, type: TaskType.Images, step: "images_review" },
  { pattern: /^images_set_(\d{2})$/, type: TaskType.Images, step: "images_review" },
  { pattern: /^content$/, type: TaskType.Write, step: "content_review" },
  { pattern: /^content_post_(\d{2})$/, type: TaskType.Write, step: "content_review" },
  { pattern: /^post_run_(\d{2})$/, type: TaskType.Post, step: "post_choice" },
];
const DEFAULT_FLOW_RUN = 1;
const FIRST_EXTRA_RUN = 2;

export function approvalRun(stage: string): ApprovalRun | null {
  for (const { pattern, type, step } of RUN_STAGES) {
    const match = pattern.exec(text(stage));
    if (!match) continue;
    const run = match[1] === undefined ? DEFAULT_FLOW_RUN : Number(match[1]);
    // A run written in the stage is NN >= 02 (run 01 has the plain stage); post runs are never 01 (/post never reposts run 01).
    if (match[1] !== undefined && run < FIRST_EXTRA_RUN) return null;
    return { type, run_no: run, step, default_flow: match[1] === undefined, label_vi: `${TYPE_LABEL_VI[type]} ${pad(run)}` };
  }
  return null;
}

/** What stops in the default flow, by the step its review waits at. */
const MAIN_FLOW_STOP_VI: Readonly<Record<string, string>> = {
  images_review: "duyệt ảnh: không tự viết bài, không tìm video",
  content_review: "chọn bài: không dịch Khmer, không tìm video",
};

export interface CancelSkuUpdate {
  /** Update `skus` only while its status is still this (read before write: the row may have moved on). */
  expect_status: string;
  status: typeof SKU_STATUS_CANCELLED;
  last_error: string;
}
export type CancelPlan =
  | {
      ok: true;
      sku: string;
      /** null for the /intake dialog (INTAKE_INFO_STAGE): it belongs to no task type. */
      type: TaskType | null;
      /** null for the /ads questions (ADS_CHOICE_STAGE): no task exists before both answers, so `changes` is empty. */
      run_no: number | null;
      task_id: string | null;
      default_flow: boolean;
      /** For task_track: the task becomes `cancelled` (closed: no more rounds, no next step, not stuck for /retry, /status). */
      changes: { type: TaskType; run_no: number; status: typeof TaskStatus.Cancelled; step: string; last_error: string }[];
      /** Run 01 only, when the SKU still waits at that step: the main flow stops there (`skus.status = cancelled`). */
      sku_update: CancelSkuUpdate | null;
      notice_vi: string;
    }
  | { ok: false; error: LogicIssue };

export interface PlanCancelInput {
  sku: string;
  stage: string;
  /** The `skus` row of the SKU (its status decides whether the default flow stops), null when there is none. */
  sku_row?: { status?: string | null; [column: string]: unknown } | null;
  sku_pattern?: string | null;
}

/** "Huỷ hẳn" on a review: the task to close and, for run 01 of the default flow, the main flow to stop. */
export function planApprovalCancel(input: PlanCancelInput): CancelPlan {
  const sku = checkSku(input.sku, input.sku_pattern);
  if (typeof sku !== "string") {
    return sku;
  }
  if (text(input.stage) === ADS_CHOICE_STAGE) {
    return {
      ok: true,
      sku,
      type: TaskType.Ads,
      run_no: null,
      task_id: null,
      default_flow: false,
      changes: [],
      sku_update: null,
      notice_vi: `🛑 Đã huỷ /ads ${sku}: không mở task quảng cáo, không giữ ô camp. Gõ lại /ads ${sku} khi cần.`,
    };
  }
  if (text(input.stage) === INTAKE_INFO_STAGE) {
    return {
      ok: true,
      sku,
      type: null,
      run_no: null,
      task_id: null,
      default_flow: false,
      changes: [],
      sku_update: null,
      notice_vi: `🛑 Đã huỷ nhập SKU ${sku}: thư mục vẫn ở inbox, chưa ghi product_info.txt, chưa tạo SKU. Gõ /intake ${sku} để nhập lại.`,
    };
  }
  const run = approvalRun(input.stage);
  if (!run) {
    return {
      ok: false,
      error: {
        code: "APPROVAL_NOT_CANCELLABLE",
        message_vi: `Lượt duyệt "${text(input.stage)}" của ${sku} không có nút Huỷ.`,
        action_vi: "Chỉ huỷ được tin duyệt ảnh, chọn bài và các câu hỏi của /intake, /post, /ads.",
      },
    };
  }
  const stops = run.default_flow && text(input.sku_row?.status) === run.step;
  const commands = `/images ${sku}, /write ${sku}, /post ${sku}`;
  const notice_vi = stops
    ? `🛑 Đã huỷ ${run.label_vi} của ${sku}. Luồng chính của SKU dừng ở bước ${MAIN_FLOW_STOP_VI[run.step] ?? run.step}.\nMuốn làm tiếp: ${commands}.`
    : `🛑 Đã huỷ ${run.label_vi} của ${sku}: task đóng hẳn, không làm thêm vòng, không làm bước sau.`;
  return {
    ok: true,
    sku,
    type: run.type,
    run_no: run.run_no,
    task_id: taskId(sku, run.type, run.run_no),
    default_flow: run.default_flow,
    changes: [{ type: run.type, run_no: run.run_no, status: TaskStatus.Cancelled, step: run.step, last_error: `Bắp Đại Ca bấm Huỷ ở bước ${run.step}.` }],
    sku_update: stops
      ? { expect_status: run.step, status: SKU_STATUS_CANCELLED, last_error: `Bắp Đại Ca huỷ luồng chính ở bước ${run.step} (TSK-2). Làm tiếp bằng ${commands}.` }
      : null,
    notice_vi,
  };
}
