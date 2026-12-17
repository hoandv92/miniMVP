/**
 * SKU side of the Telegram menu (MNU-7..9): the short list of active SKUs, the SKU card and the action buttons. Every
 * action is the typed command of the same name, so no business rule lives here. Pure.
 */
import type { InlineButton } from "../telegram/client.js";
import { encodeMenuCallback, MenuAction, MenuSection } from "./menu.js";
import { summarizeTasks, type TaskRow, TaskStatus, uniqueTaskRows } from "./tasks.js";
import { Verdict, VERDICT_VI, verdictOf } from "./verdict.js";

export enum SkuAction {
  IMAGES = "images",
  WRITE = "write",
  POST = "post",
  ADS = "ads",
  PROMPT = "prompt",
  VIDEO = "video",
  WIN = "win",
  FAIL = "fail",
  TESTING = "testing",
}

const ACTION_LABEL_VI: Readonly<Record<SkuAction, string>> = {
  [SkuAction.IMAGES]: "Ảnh mới",
  [SkuAction.WRITE]: "Viết bài",
  [SkuAction.POST]: "Đăng",
  [SkuAction.ADS]: "Quảng cáo",
  [SkuAction.PROMPT]: "Prompt",
  [SkuAction.VIDEO]: "Tìm video",
  [SkuAction.WIN]: `${VERDICT_VI.win.icon} ${VERDICT_VI.win.label}`,
  [SkuAction.FAIL]: `${VERDICT_VI.failed.icon} ${VERDICT_VI.failed.label}`,
  [SkuAction.TESTING]: `${VERDICT_VI[""].icon} ${VERDICT_VI[""].label}`,
};

const SECTION_TITLE_VI: Readonly<Record<MenuSection, string>> = {
  [MenuSection.PRODUCT]: "📦 Sản phẩm",
  [MenuSection.IMAGES]: "🖼 Hình ảnh",
  [MenuSection.WRITE]: "✍️ Viết bài",
  [MenuSection.POST_ADS]: "🚀 Đăng & QC",
};

export const NO_IDEA_LABEL = "Không ý tưởng";
export const TYPE_IDEA_LABEL = "Gõ ý tưởng";
export const TYPE_SKU_LABEL = "Gõ mã SKU";

const SKUS_PER_ROW = 3;
/** The relay takes at most 10 keyboard rows, one of them for typing a code. */
export const SKU_LIST_SIZE_MAX = SKUS_PER_ROW * 9;
const ACTIONS_PER_ROW = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** A task that still needs work keeps its SKU on the list however old it is. */
const OPEN_STATUSES: readonly string[] = [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting, TaskStatus.Blocked];

export interface SkuListRow {
  sku?: string;
  verdict?: unknown;
  name?: unknown;
  status?: string | null;
  created_at?: unknown;
  launched_at?: unknown;
  [column: string]: unknown;
}

export interface ActiveSkusInput {
  skus: readonly SkuListRow[];
  tasks: readonly TaskRow[];
  now: Date;
  activeDays: number;
  listSize: number;
}

export interface MenuMessage {
  text: string;
  buttons: InlineButton[][];
}

const text = (value: unknown): string => (value === undefined || value === null ? "" : String(value).trim());
const timeOf = (value: unknown): number => Date.parse(text(value)) || 0;

function rowsOf<T>(items: readonly T[], size: number): T[][] {
  const rows: T[][] = [];
  for (let at = 0; at < items.length; at += size) rows.push(items.slice(at, at + size));
  return rows;
}

/** SKUs with an open task or a change within `activeDays` days (tasks, creation or launch), newest change first. */
export function activeSkus(input: ActiveSkusInput): string[] {
  const tasks = uniqueTaskRows(input.tasks);
  const since = input.now.getTime() - input.activeDays * DAY_MS;
  const size = Math.min(Math.max(1, Math.floor(input.listSize) || 1), SKU_LIST_SIZE_MAX);
  const found = new Map<string, number>();
  for (const row of input.skus) {
    const sku = text(row.sku).toUpperCase();
    if (sku === "") continue;
    const own = tasks.filter((task) => text(task.sku).toUpperCase() === sku);
    const changed = Math.max(timeOf(row.created_at), timeOf(row.launched_at), ...own.flatMap((task) => [timeOf(task.updated_at), timeOf(task.created_at)]));
    const open = own.some((task) => OPEN_STATUSES.includes(text(task.status).toLowerCase()));
    if (open || changed >= since) found.set(sku, Math.max(changed, found.get(sku) ?? 0));
  }
  return [...found].sort((a, b) => b[1] - a[1]).slice(0, size).map(([sku]) => sku);
}

export function skuListMessage(section: MenuSection, skus: readonly string[], rows: readonly SkuListRow[] = []): MenuMessage {
  const verdicts = new Map(rows.map((row) => [text(row.sku).toUpperCase(), verdictOf(row)]));
  const label = (sku: string): string => {
    const verdict = verdicts.get(sku) ?? Verdict.Testing;
    return verdict === Verdict.Testing ? sku : `${sku} ${VERDICT_VI[verdict].icon}`;
  };
  const buttons = rowsOf(
    skus.map((sku) => ({ text: label(sku), callback_data: encodeMenuCallback(MenuAction.SKU, section, sku) })),
    SKUS_PER_ROW,
  );
  buttons.push([{ text: TYPE_SKU_LABEL, callback_data: encodeMenuCallback(MenuAction.TYPE_SKU, section) }]);
  return { text: `${SECTION_TITLE_VI[section]} · ${skus.length > 0 ? "chọn SKU" : "không có SKU đang hoạt động"}`, buttons };
}

const actionButton = (action: SkuAction, sku: string): InlineButton => ({
  text: ACTION_LABEL_VI[action],
  callback_data: encodeMenuCallback(MenuAction.ACT, action, sku),
});

/** The next step after a SKU was chosen in a section. The product card carries the same text as `/status SKU`. */
export function skuMessage(section: MenuSection, sku: string, data: { tasks: readonly TaskRow[]; skuRow?: SkuListRow | null }): MenuMessage {
  const title = `${SECTION_TITLE_VI[section]} · ${sku}`;
  if (section === MenuSection.PRODUCT) {
    const summary = summarizeTasks({ sku, rows: data.tasks, sku_row: data.skuRow ?? null }).text_vi;
    const name = text(data.skuRow?.name);
    return {
      text: name ? `${title} · ${name}\n\n${summary}` : `${title}\n\n${summary}`,
      buttons: rowsOf(Object.values(SkuAction).map((action) => actionButton(action, sku)), ACTIONS_PER_ROW),
    };
  }
  if (section === MenuSection.POST_ADS) {
    return { text: title, buttons: [[actionButton(SkuAction.POST, sku), actionButton(SkuAction.ADS, sku)]] };
  }
  return {
    text: title,
    buttons: [
      [
        { text: NO_IDEA_LABEL, callback_data: encodeMenuCallback(MenuAction.NO_IDEA, section, sku) },
        { text: TYPE_IDEA_LABEL, callback_data: encodeMenuCallback(MenuAction.IDEA, section, sku) },
      ],
    ],
  };
}

/** Inbox folders without a `skus` row yet (MNU-6). */
export function pendingInboxSkus(inbox: readonly string[], skus: readonly SkuListRow[]): string[] {
  const known = new Set(skus.map((row) => text(row.sku).toUpperCase()));
  return inbox.filter((sku) => !known.has(sku.toUpperCase()));
}

export function actionCommand(action: SkuAction, sku: string): string {
  return `/${action} ${sku}`;
}
