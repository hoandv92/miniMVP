/**
 * Menu rules (MNU, docs/contracts/telegram.md "Menu (MNU)"): the keyboard labels, what a typed text means for the menu and
 * the `m:` callback data. Pure; the menu route turns the result into messages or rewritten commands.
 */

export enum MenuButton {
  BOARD = "📋 Bảng việc",
  INBOX = "📥 Nhập SKU",
  PRODUCTS = "📦 Sản phẩm",
  IMAGES = "🖼 Hình ảnh",
  WRITE = "✍️ Viết bài",
  POST_ADS = "🚀 Đăng & QC",
}

/** The persistent keyboard: 2 rows of 3 labels. */
export const MENU_KEYBOARD: readonly (readonly MenuButton[])[] = [
  [MenuButton.BOARD, MenuButton.INBOX, MenuButton.PRODUCTS],
  [MenuButton.IMAGES, MenuButton.WRITE, MenuButton.POST_ADS],
];

/** Where a chosen SKU leads. */
export enum MenuSection {
  PRODUCT = "product",
  IMAGES = "images",
  WRITE = "write",
  POST_ADS = "postads",
}

export enum MenuAction {
  BOARD = "board",
  PAGE = "page",
  OPEN = "open",
  RETRY = "retry",
  INBOX = "inbox",
  INTAKE = "intake",
  SKUS = "skus",
  SKU = "sku",
  ACT = "act",
  IDEA = "idea",
  NO_IDEA = "noidea",
  TYPE_SKU = "typesku",
  /** Huỷ hẳn of a task cancel (KQT): args type, SKU, NN; rebuilds `/cancel SKU type NN confirm`. */
  CANCEL_YES = "cxly",
  /** Quay lại of a task cancel (KQT): only removes the buttons. */
  CANCEL_NO = "cxln",
  /** The 🗑 Huỷ việc list of the board (KQT): arg page. */
  CANCELS = "cancels",
  /** One task picked in that list: args type, SKU, NN; rebuilds `/cancel SKU type NN`, which asks. */
  CANCEL_PICK = "cxl",
}

export const MENU_CALLBACK_PREFIX = "m:";
/** Bot API: InlineKeyboardButton.callback_data is 1-64 bytes. */
export const CALLBACK_DATA_MAX_BYTES = 64;
const CALLBACK_SEPARATOR = ":";

/** Fixed marks of the ForceReply questions; a reply is read from the first line of the replied message. */
export const IDEA_PROMPT_IMAGES = "🖼 Ý tưởng ảnh mới";
export const IDEA_PROMPT_WRITE = "✍️ Ý tưởng bài mới";
/** ForceReply mark of the /fail reason question (KQT). */
export const FAIL_REASON_PROMPT = "❌ Lý do fail";
/** A menu message a command answers with (`messages` result of routeCommand). */
export interface PromptMessage {
  text: string;
  force_reply?: Record<string, never>;
  buttons?: { text: string; callback_data: string }[][];
}
export const SKU_PROMPT = "🔎 Gõ mã SKU";
const PROMPT_SEPARATOR = " · ";

export type IdeaCommand = "images" | "write";

const IDEA_PROMPTS: Readonly<Record<string, IdeaCommand>> = {
  [IDEA_PROMPT_IMAGES]: "images",
  [IDEA_PROMPT_WRITE]: "write",
};

export function ideaPromptText(mark: string, sku: string): string {
  return `${mark}${PROMPT_SEPARATOR}${sku.toUpperCase()}`;
}

export function skuPromptText(section: MenuSection): string {
  return `${SKU_PROMPT}${PROMPT_SEPARATOR}${section}`;
}

export type TextClass =
  | { kind: "menu_button"; button: MenuButton }
  | { kind: "idea_reply"; command: IdeaCommand; sku: string; idea: string }
  | { kind: "sku_reply"; section: MenuSection; sku: string }
  | { kind: "fail_reason_reply"; sku: string; reason: string }
  | { kind: "other" };

const OTHER: TextClass = { kind: "other" };
const BUTTONS: ReadonlySet<string> = new Set(Object.values(MenuButton));
const SECTIONS: ReadonlySet<string> = new Set(Object.values(MenuSection));

/** A button label always wins (MNU-2); otherwise a reply to one of our questions is its answer; anything else is ordinary text. */
export function classifyText(text: string, repliedText?: string | null): TextClass {
  const answer = text.trim();
  if (BUTTONS.has(answer)) return { kind: "menu_button", button: answer as MenuButton };
  if (!repliedText || answer === "" || answer.startsWith("/")) return OTHER;
  const [mark = "", target = ""] = (repliedText.split("\n")[0] ?? "").split(PROMPT_SEPARATOR);
  if (mark === SKU_PROMPT) {
    return SECTIONS.has(target) ? { kind: "sku_reply", section: target as MenuSection, sku: answer.toUpperCase() } : OTHER;
  }
  if (mark === FAIL_REASON_PROMPT) {
    return target === "" ? OTHER : { kind: "fail_reason_reply", sku: target.toUpperCase(), reason: answer.replace(/\s+/g, " ") };
  }
  const command = IDEA_PROMPTS[mark];
  if (!command || target === "") return OTHER;
  return { kind: "idea_reply", command, sku: target.toUpperCase(), idea: answer.replace(/\s+/g, " ") };
}

export interface MenuCallback {
  action: MenuAction;
  args: string[];
}

const ACTIONS: ReadonlySet<string> = new Set(Object.values(MenuAction));
const byteLength = (value: string): number => Buffer.byteLength(value, "utf8");

/** `m:<action>[:<arg>…]`; throws on a developer mistake (colon in an argument, over 64 bytes). */
export function encodeMenuCallback(action: MenuAction, ...args: string[]): string {
  if (args.some((arg) => arg.includes(CALLBACK_SEPARATOR))) {
    throw new Error(`Menu callback argument must not contain "${CALLBACK_SEPARATOR}".`);
  }
  const data = MENU_CALLBACK_PREFIX + [action, ...args].join(CALLBACK_SEPARATOR);
  if (byteLength(data) > CALLBACK_DATA_MAX_BYTES) {
    throw new Error(`Menu callback data is over ${CALLBACK_DATA_MAX_BYTES} bytes.`);
  }
  return data;
}

/** Null for anything that is not a known menu button (approval `a:` data, unknown action, too long). */
export function decodeMenuCallback(data: string): MenuCallback | null {
  if (!data.startsWith(MENU_CALLBACK_PREFIX) || byteLength(data) > CALLBACK_DATA_MAX_BYTES) return null;
  const [action = "", ...args] = data.slice(MENU_CALLBACK_PREFIX.length).split(CALLBACK_SEPARATOR);
  return ACTIONS.has(action) ? { action: action as MenuAction, args } : null;
}
