/**
 * Menu route (MNU, docs/contracts/telegram.md "Menu (MNU)"): what one Telegram update means for the menu. It returns a
 * typed command to run on the normal path, menu messages to send, or "pass" (not the menu's business). Pure apart from
 * the injected inbox listing.
 */
import type { InlineButton } from "../telegram/client.js";
import { type ApprovalRow } from "./approvals.js";
import { buildBoard, buildCancelList } from "./menu-board.js";
import {
  classifyText,
  decodeMenuCallback,
  encodeMenuCallback,
  IDEA_PROMPT_IMAGES,
  IDEA_PROMPT_WRITE,
  ideaPromptText,
  MENU_KEYBOARD,
  MenuAction,
  MenuButton,
  type MenuCallback,
  MenuSection,
  skuPromptText,
} from "./menu.js";
import {
  actionCommand,
  activeSkus,
  pendingInboxSkus,
  SKU_LIST_SIZE_MAX,
  SkuAction,
  type SkuListRow,
  skuListMessage,
  skuMessage,
} from "./menu-sku.js";
import { CANCEL_CONFIRM_TOKEN } from "./task-cancel.js";
import { TASK_TYPES, type TaskRow } from "./tasks.js";

export const MENU_DEFAULTS = {
  menu_active_days: 14,
  board_page_size: 15,
  board_done_count: 5,
  menu_sku_list_size: 12,
} as const;

const MENU_COMMANDS = /^\/(menu|start)(@\w+)?$/i;
const INBOX_PER_ROW = 3;
const MENU_OPENED_TEXT = "Menu đã mở. Chọn một mục ở dưới.";
/** Sent after an answer to a ForceReply question: a new keyboard closes the reply box a client may keep open. */
const IDEA_RECEIVED: MenuOutgoing = { text: "✅ Đã nhận ý tưởng.", reply_keyboard: MENU_KEYBOARD };
const REASON_RECEIVED: MenuOutgoing = { text: "✅ Đã nhận lý do.", reply_keyboard: MENU_KEYBOARD };
const SKU_RECEIVED: MenuOutgoing = { text: "✅ Đã nhận mã SKU.", reply_keyboard: MENU_KEYBOARD };
const INBOX_TITLE = "📥 Nhập SKU";
const INBOX_EMPTY_TEXT = "📥 Không có SKU chờ nhập.";
const CANCEL_KEPT_TEXT = "Đã giữ nguyên.";
const BAD_BUTTON_TEXT = "⚠️ Nút không hợp lệ. Mở lại từ menu.";
const APPROVAL_GONE_TEXT = "⚠️ Lượt duyệt này không còn. Mở lại 📋 Bảng việc.";

export interface MenuRouteInput {
  update: unknown;
  tasks: readonly TaskRow[];
  approvals: readonly ApprovalRow[];
  skus: readonly SkuListRow[];
  settings: Record<string, unknown>;
}

export interface MenuOutgoing {
  text: string;
  buttons?: InlineButton[][];
  reply_keyboard?: readonly (readonly string[])[];
  force_reply?: Record<string, never>;
  reply_to_message_id?: number;
  /** Sent instead when the message to reply to is gone. */
  not_found_text?: string;
}

/** The menu message whose button was pressed: the workflow edits it to this text, which drops its keyboard (MNU-10). */
export interface PressedMenu {
  message_id: number;
  text: string;
}

export type MenuRouteResult =
  | { kind: "pass" }
  | { kind: "command"; text: string; keyboard_back?: MenuOutgoing; pressed?: PressedMenu }
  | { kind: "menu"; messages: MenuOutgoing[]; pressed?: PressedMenu };

const PASS: MenuRouteResult = { kind: "pass" };

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function setting(settings: Record<string, unknown>, key: keyof typeof MENU_DEFAULTS): number {
  const value = Number(settings[key]);
  return Number.isInteger(value) && value > 0 ? value : MENU_DEFAULTS[key];
}

interface Context {
  input: MenuRouteInput;
  listInbox: () => Promise<string[]>;
  now: Date;
}

const menu = (...messages: MenuOutgoing[]): MenuRouteResult => ({ kind: "menu", messages });

function board(context: Context, page: number): MenuRouteResult {
  const { input } = context;
  return menu(
    buildBoard({
      tasks: input.tasks,
      approvals: input.approvals,
      page,
      pageSize: setting(input.settings, "board_page_size"),
      doneCount: setting(input.settings, "board_done_count"),
    }),
  );
}

async function inbox(context: Context): Promise<MenuRouteResult> {
  const waiting = pendingInboxSkus(await context.listInbox(), context.input.skus).slice(0, SKU_LIST_SIZE_MAX);
  if (waiting.length === 0) return menu({ text: INBOX_EMPTY_TEXT });
  const buttons: InlineButton[][] = [];
  for (let at = 0; at < waiting.length; at += INBOX_PER_ROW) {
    buttons.push(waiting.slice(at, at + INBOX_PER_ROW).map((sku) => ({ text: sku, callback_data: encodeMenuCallback(MenuAction.INTAKE, sku) })));
  }
  return menu({ text: INBOX_TITLE, buttons });
}

function skuList(context: Context, section: MenuSection): MenuRouteResult {
  const { input } = context;
  const skus = activeSkus({
    skus: input.skus,
    tasks: input.tasks,
    now: context.now,
    activeDays: setting(input.settings, "menu_active_days"),
    listSize: setting(input.settings, "menu_sku_list_size"),
  });
  return menu(skuListMessage(section, skus, input.skus));
}

function chosenSku(context: Context, section: MenuSection, sku: string): MenuRouteResult {
  const skuRow = context.input.skus.find((row) => text(row.sku).toUpperCase() === sku);
  if (!skuRow) return menu({ text: `⚠️ Không có SKU ${sku}.` });
  return menu(skuMessage(section, sku, { tasks: context.input.tasks, skuRow }));
}

function openApproval(context: Context, id: string): MenuRouteResult {
  const row = context.input.approvals.find((approval) => text(approval.approval_id) === id);
  const messageId = Number(row?.telegram_message_id);
  if (!row || !Number.isInteger(messageId) || messageId <= 0) return menu({ text: APPROVAL_GONE_TEXT });
  const sku = text(row.sku).toUpperCase();
  return menu({
    text: `⬆️ Tin duyệt của ${sku}: bấm vào đoạn trích ở trên để tới tin gốc.`,
    reply_to_message_id: messageId,
    not_found_text: `⚠️ Tin duyệt gốc không còn, gõ /status ${sku}.`,
  });
}

const isSection = (value: string): value is MenuSection => (Object.values(MenuSection) as string[]).includes(value);
const isAction = (value: string): value is SkuAction => (Object.values(SkuAction) as string[]).includes(value);
const isIdeaSection = (value: string): boolean => value === MenuSection.IMAGES || value === MenuSection.WRITE;

function buttonAction(context: Context, callback: MenuCallback): MenuRouteResult | Promise<MenuRouteResult> {
  const [first = "", second = "", third = ""] = callback.args;
  const sku = (value: string): string => value.toUpperCase();
  switch (callback.action) {
    case MenuAction.BOARD:
      return board(context, 0);
    case MenuAction.PAGE:
      return board(context, Number(first) || 0);
    case MenuAction.OPEN:
      return openApproval(context, first);
    case MenuAction.CANCELS:
      return menu(buildCancelList({ tasks: context.input.tasks, page: Number(first) || 0, pageSize: setting(context.input.settings, "board_page_size") }));
    case MenuAction.CANCEL_PICK:
    case MenuAction.CANCEL_YES:
      // args: type, SKU, NN. The command does the asking and the cancelling (task-cancel.ts).
      if ((TASK_TYPES as readonly string[]).includes(first) && second && /^\d{1,2}$/.test(third)) {
        const confirm = callback.action === MenuAction.CANCEL_YES ? ` ${CANCEL_CONFIRM_TOKEN}` : "";
        return { kind: "command", text: `/cancel ${sku(second)} ${first} ${third}${confirm}` };
      }
      break;
    case MenuAction.CANCEL_NO:
      return menu({ text: CANCEL_KEPT_TEXT });
    case MenuAction.RETRY:
      if (first && (TASK_TYPES as readonly string[]).includes(second) && /^\d{1,2}$/.test(third)) {
        return { kind: "command", text: `/retry ${sku(first)} ${second} ${third}` };
      }
      break;
    case MenuAction.INBOX:
      return inbox(context);
    case MenuAction.INTAKE:
      if (first) return { kind: "command", text: `/intake ${sku(first)}` };
      break;
    case MenuAction.SKUS:
      if (isSection(first)) return skuList(context, first);
      break;
    case MenuAction.SKU:
      if (isSection(first) && second) return chosenSku(context, first, sku(second));
      break;
    case MenuAction.ACT:
      if (isAction(first) && second) return { kind: "command", text: actionCommand(first, sku(second)) };
      break;
    case MenuAction.NO_IDEA:
      if (isIdeaSection(first) && second) return { kind: "command", text: `/${first} ${sku(second)}` };
      break;
    case MenuAction.IDEA:
      if (isIdeaSection(first) && second) {
        const mark = first === MenuSection.IMAGES ? IDEA_PROMPT_IMAGES : IDEA_PROMPT_WRITE;
        return menu({ text: ideaPromptText(mark, sku(second)), force_reply: {} });
      }
      break;
    case MenuAction.TYPE_SKU:
      if (isSection(first)) return menu({ text: skuPromptText(first), force_reply: {} });
      break;
  }
  return menu({ text: BAD_BUTTON_TEXT });
}

async function onMessage(context: Context, message: Record<string, unknown>): Promise<MenuRouteResult> {
  const typed = typeof message.text === "string" ? message.text.trim() : "";
  if (typed === "") return PASS;
  if (MENU_COMMANDS.test(typed)) return menu({ text: MENU_OPENED_TEXT, reply_keyboard: MENU_KEYBOARD });
  const replied = record(message.reply_to_message)?.text;
  const meaning = classifyText(typed, typeof replied === "string" ? replied : null);
  switch (meaning.kind) {
    case "menu_button":
      switch (meaning.button) {
        case MenuButton.BOARD:
          return board(context, 0);
        case MenuButton.INBOX:
          return inbox(context);
        case MenuButton.PRODUCTS:
          return skuList(context, MenuSection.PRODUCT);
        case MenuButton.IMAGES:
          return skuList(context, MenuSection.IMAGES);
        case MenuButton.WRITE:
          return skuList(context, MenuSection.WRITE);
        case MenuButton.POST_ADS:
          return skuList(context, MenuSection.POST_ADS);
      }
      return PASS;
    case "idea_reply":
      return { kind: "command", text: `/${meaning.command} ${meaning.sku} ${meaning.idea}`, keyboard_back: IDEA_RECEIVED };
    case "fail_reason_reply":
      return { kind: "command", text: `/fail ${meaning.sku} ${meaning.reason}`, keyboard_back: REASON_RECEIVED };
    case "sku_reply": {
      const chosen = chosenSku(context, meaning.section, meaning.sku);
      return chosen.kind === "menu" ? { ...chosen, messages: [...chosen.messages, SKU_RECEIVED] } : chosen;
    }
    default:
      return PASS;
  }
}

/** The text of the pressed button, for the "Đã chọn" line. */
function pressedLabel(message: Record<string, unknown>, data: string): string {
  const rows = record(message.reply_markup)?.inline_keyboard;
  const buttons = Array.isArray(rows) ? rows.flat() : [];
  return text(record(buttons.find((button) => record(button)?.callback_data === data))?.text);
}

async function onCallback(context: Context, query: Record<string, unknown>): Promise<MenuRouteResult> {
  const data = text(query.data);
  const callback = decodeMenuCallback(data);
  if (!callback) return PASS;
  const result = await buttonAction(context, callback);
  const message = record(query.message);
  const messageId = Number(message?.message_id);
  if (result.kind === "pass" || !message || !Number.isInteger(messageId)) return result;
  const label = pressedLabel(message, data);
  const original = text(message.text);
  return { ...result, pressed: { message_id: messageId, text: label ? `${original}\nĐã chọn: ${label}` : original } };
}

export async function menuRoute(input: MenuRouteInput, listInbox: () => Promise<string[]>, now: Date = new Date()): Promise<MenuRouteResult> {
  const context: Context = { input, listInbox, now };
  const update = record(input.update);
  const query = record(update?.callback_query);
  if (query) return onCallback(context, query);
  const message = record(update?.message);
  return message ? onMessage(context, message) : PASS;
}
