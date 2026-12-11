/**
 * Routing of one Telegram `callback_query` (button press) of an approval message (TGL-4, TGL-5, TGL-6; ADR 0014).
 * Moved out of telegram_poller's `Route updates` Code node (decision 0008): the node now only reshapes data and calls
 * `/logic/route-callback`. host_bridge has already answered the callback ("Đã nhận") when this runs, so a refusal is told to
 * Bắp Đại Ca as a short message (`notice_text`). Pure.
 */
import { ApprovalChoice, type ApprovalRow } from "./approvals.js";

export const CALLBACK_PATTERN = /^a:([a-z0-9]{1,16}):([a-z0-9]{1,16})$/;
export const PROMPT_CHOICE = "prompt";
const STATE_WAITING = "waiting";
const STATE_AWAITING_TEXT = "awaiting_text";
const STATE_ANSWERED = "answered";
const STATE_EXPIRED = "expired";
const INTAKE_INFO_STAGE = "intake_info";
const ADS_CHOICE_STAGE = "ads_choice";
const STAGE_IMAGES = "images";
const STAGE_CONTENT = "content";
/** Telegram refuses an edited text over 4096 characters (counted after HTML parsing): a long prompt message is shortened. */
export const MAX_MESSAGE_CHARS = 4096;
const ELLIPSIS = "…";
/** The origin n8n's resume_url is rewritten to (the poller runs inside the n8n container). Path and signature stay as n8n made them. */
export const N8N_LOCAL_ORIGIN = "http://localhost:5678";
const RESUME_URL_PATTERN = /^https?:\/\/[^/?#]+(\/webhook-waiting\/[^\s#]+)$/;

export const StaleReason = {
  Invalid: "Nút không hợp lệ",
  NotFound: "Không tìm thấy lượt duyệt",
  Expired: "Đã hết hạn",
  Handled: "Đã xử lý",
  BadResumeUrl: "Lỗi địa chỉ tiếp tục, báo MeoHuHong",
} as const;

/** What a text-asking button (Góp ý, Sửa, …) asks for; the stage `content` and `intake_info` have their own questions. */
const NEEDS_TEXT: Readonly<Record<string, string>> = {
  edit: "Gõ nội dung cần sửa, ví dụ:\ncolors: đen, bạc",
  fb: "Gõ góp ý theo từng ảnh, ví dụ:\n2,4: tay méo; 4: sai màu nắp",
};
const NEEDS_TEXT_BY_STAGE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [STAGE_CONTENT]: {
    fb: "Gõ góp ý cho lần viết lại, ví dụ:\nmở đầu bằng câu hỏi, nhấn mạnh da mềm",
    // TXT-4 (amend 2026-12-11): Sửa asks for the whole post, not a line to patch.
    edit: "Dán bài hoàn chỉnh của Bắp Đại Ca (không cần mã SKU, code tự thêm). Giá, link, tên shop sẽ bị chặn; phần khung bài chỉ cảnh báo.",
  },
  [INTAKE_INFO_STAGE]: {
    many: "Gõ các khóa fanpage (đúng như trên các nút), cách nhau bằng dấu phẩy.",
    price: "Gõ giá bán bằng USD, chỉ số, ví dụ 17 hoặc 19.5.",
    promo: "Gõ khuyến mãi, chỉ % và số lượng (không ghi số tiền), ví dụ:\nGiảm 30% cho 50 khách đầu tiên",
    agetext: "Gõ khoảng tuổi quảng cáo dạng 25-40 (từ 18 đến 65, tuổi nhỏ trước).",
  },
};
const RUN_LABELS: Readonly<Record<string, string>> = { images_set: "bộ ảnh ", content_post: "bài ", post_run: "lượt đăng " };

export interface CallbackButton {
  text?: unknown;
  callback_data?: unknown;
}

export interface CallbackMessage {
  message_id?: number;
  text?: string;
  reply_markup?: { inline_keyboard?: unknown };
}

export interface CallbackQueryInput {
  id: string;
  data?: string;
  message?: CallbackMessage;
}

export interface SkuRowInput {
  sku?: string | null;
  [column: string]: unknown;
}

export interface RouteCallbackInput {
  update_id: number;
  query: CallbackQueryInput;
  /** The `approvals` rows (n8n sends the whole table; only the pressed one is read). */
  approvals: readonly ApprovalRow[];
  /** The `skus` rows (only `/logic/approval-cancel` needs the SKU's own row). */
  skus: readonly SkuRowInput[];
  chat_id: string;
  sku_pattern: string;
}

export type CallbackRoute = Record<string, unknown> & { action: CallbackAction };
export type CallbackAction = "stale" | "prompt" | "cancel_ask" | "cancel_back" | "cancel" | "ask" | "resume";

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value));
const escapeHtml = (value: unknown): string => text(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Every button of the pressed message, flattened (any kind, as Telegram sent them). */
function rawButtons(message: CallbackMessage | undefined): CallbackButton[] {
  const rows = message?.reply_markup?.inline_keyboard;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row: unknown) => (Array.isArray(row) ? (row as CallbackButton[]) : []));
}

/** The pressed message's keyboard: callback buttons only (link buttons are dropped), empty rows removed. */
export function keyboardOf(message: CallbackMessage | undefined): { text: string; callback_data: string }[][] {
  const rows = message?.reply_markup?.inline_keyboard;
  if (!Array.isArray(rows)) return [];
  return rows
    .map((row: unknown) =>
      (Array.isArray(row) ? (row as CallbackButton[]) : [])
        .filter((b) => typeof b?.text === "string" && typeof b?.callback_data === "string")
        .map((b) => ({ text: b.text as string, callback_data: b.callback_data as string })),
    )
    .filter((row) => row.length > 0);
}

/** The message text with "Đã chọn: <label>" appended, cut so the result stays within Telegram's 4096 characters. */
export function editedText(original: unknown, label: string): string {
  const tail = `\n\nĐã chọn: ${label}`;
  const room = MAX_MESSAGE_CHARS - tail.length - ELLIPSIS.length;
  const body = text(original);
  return `${escapeHtml(body.length > room ? body.slice(0, room) + ELLIPSIS : body)}\n\n<i>Đã chọn: ${escapeHtml(label)}</i>`;
}

const setOfStage = (stage: unknown): number | null => {
  const found = /^images_set_(\d{2})$/.exec(text(stage));
  return found ? Number(found[1]) : null;
};
const postOfStage = (stage: unknown): number | null => {
  const found = /^content_post_(\d{2})$/.exec(text(stage));
  return found ? Number(found[1]) : null;
};

/** `…/webhook-waiting/<execution>?signature=…` of n8n with the origin replaced by the in-container one; other shapes → null. */
export function localResumeUrl(url: unknown): string | null {
  const parsed = RESUME_URL_PATTERN.exec(text(url));
  return parsed ? N8N_LOCAL_ORIGIN + parsed[1] : null;
}

/** Which approval a press is for: the id in `a:<approval_id>:<choice>`. */
export function parseCallbackData(data: unknown): { approval_id: string; choice: string } | null {
  const match = CALLBACK_PATTERN.exec(text(data));
  return match ? { approval_id: match[1] as string, choice: match[2] as string } : null;
}

export function routeCallback(input: RouteCallbackInput): CallbackRoute {
  const { query, update_id: updateId, chat_id: chatId } = input;
  const stale = (notice: string): CallbackRoute => ({ action: "stale", callback_query_id: query.id, notice_text: notice });

  const parsed = parseCallbackData(query.data);
  if (parsed === null) return stale(StaleReason.Invalid);
  const row = input.approvals.find((r) => r.approval_id === parsed.approval_id);
  if (row === undefined) return stale(StaleReason.NotFound);
  const state = text(row.state);
  if (state === STATE_EXPIRED) return stale(StaleReason.Expired);
  if (state !== STATE_WAITING) return stale(StaleReason.Handled);
  const resumeUrl = localResumeUrl(row.resume_url);
  if (resumeUrl === null) return stale(StaleReason.BadResumeUrl);

  const choice = parsed.choice;
  const stage = text(row.stage);
  const rowSku = text(row.sku);

  if (choice === PROMPT_CHOICE) {
    // IMG-4: send the prompts of the set; the approval stays waiting for Duyệt / Góp ý.
    const set = setOfStage(stage);
    return { action: "prompt", sku: rowSku, image_no: null, ...(set ? { set } : {}), chat_id: chatId, callback_query_id: query.id, buttons: keyboardOf(query.message) };
  }

  if (choice === ApprovalChoice.Cancel || choice === ApprovalChoice.CancelConfirm || choice === ApprovalChoice.CancelBack) {
    // Display only: what the question names. What Huỷ hẳn closes is decided by /logic/approval-cancel.
    const runOfStage = /^(images_set|content_post|post_run)_(\d{2})$/.exec(stage);
    const defaultFlow = stage === STAGE_IMAGES || stage === STAGE_CONTENT;
    const adsChoice = stage === ADS_CHOICE_STAGE;
    const intakeInfo = stage === INTAKE_INFO_STAGE;
    const stageName = runOfStage
      ? `${RUN_LABELS[runOfStage[1] as string]}${runOfStage[2]}`
      : stage === STAGE_IMAGES ? "bộ ảnh 01" : stage === STAGE_CONTENT ? "bài 01" : stage;
    const what = intakeInfo ? `nhập SKU ${rowSku} (/intake)` : adsChoice ? `/ads ${rowSku}` : `${stageName} của ${rowSku}`;
    const common = { callback_query_id: query.id, approval_id: row.approval_id, chat_id: chatId, message_id: query.message?.message_id };
    if (choice === ApprovalChoice.Cancel) {
      const effect = intakeInfo
        ? "Huỷ hẳn: thư mục vẫn ở inbox, chưa ghi product_info.txt, chưa tạo SKU."
        : adsChoice
          ? "Huỷ hẳn: không mở task quảng cáo, không giữ ô camp."
          : defaultFlow
            ? "Huỷ hẳn: đóng task, luồng chính của SKU dừng ở bước này (không tự làm bước sau)."
            : "Huỷ hẳn: đóng task, không làm thêm vòng, không làm bước sau.";
      return {
        action: "cancel_ask",
        ...common,
        confirm_text: escapeHtml(`Chắc chắn huỷ ${what}?\n${effect}\nQuay lại: lượt duyệt vẫn chờ.`),
        confirm_ok: `a:${row.approval_id}:${ApprovalChoice.CancelConfirm}`,
        confirm_no: `a:${row.approval_id}:${ApprovalChoice.CancelBack}`,
      };
    }
    if (choice === ApprovalChoice.CancelBack) {
      return { action: "cancel_back", ...common, edited_text: editedText(query.message?.text, "Quay lại (lượt duyệt vẫn chờ)") };
    }
    const sku = rowSku.toUpperCase();
    return {
      action: "cancel",
      ...common,
      sku,
      stage,
      resume_url: resumeUrl,
      sku_row: input.skus.find((r) => r.sku === sku) ?? null,
      sku_pattern: input.sku_pattern,
    };
  }

  const buttons = rawButtons(query.message);
  const label = text(buttons.find((b) => b?.callback_data === query.data)?.text) || choice;
  const set = setOfStage(stage);
  const post = postOfStage(stage);
  const baseQuestion = NEEDS_TEXT_BY_STAGE[post ? STAGE_CONTENT : stage]?.[choice] ?? NEEDS_TEXT[choice];
  // The question names the set or the post, so the next text clearly belongs to it.
  const runLabel = set ? ` · bộ ảnh ${String(set).padStart(2, "0")}` : post ? ` · bài ${String(post).padStart(2, "0")}` : stage === INTAKE_INFO_STAGE ? " · nhập SKU" : "";
  const question = baseQuestion && runLabel ? `${rowSku}${runLabel}: ${baseQuestion}` : baseQuestion;
  // awaiting_text:<choice>:<update_id>: when several approvals wait for a text, the text goes to the one pressed last.
  const newState = question ? `${STATE_AWAITING_TEXT}:${choice}:${updateId}` : STATE_ANSWERED;
  return {
    action: question ? "ask" : "resume",
    callback_query_id: query.id,
    approval_id: row.approval_id,
    choice,
    resume_url: resumeUrl,
    chat_id: chatId,
    message_id: query.message?.message_id,
    edited_text: editedText(query.message?.text, label),
    question: escapeHtml(question ?? ""),
    new_state: newState,
  };
}
