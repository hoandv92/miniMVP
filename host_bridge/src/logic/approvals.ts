/**
 * Approval keyboards (TSK-2, amend 2026-12-02; docs/contracts/telegram.md, buttons and approvals).
 * request_approval sends `callback_data = a:<approval_id>:<choice>` laid out in rows of 3. When a long message follows an
 * approval message (the prompts of "Lấy prompt" or `/prompt`), its last part repeats the same keyboard so Bắp Đại Ca does not
 * scroll up. A pressed button carries the real keyboard; a typed `/prompt` has none, so it is rebuilt here. Pure.
 */
import type { InlineButton } from "../telegram/client.js";

export interface ApprovalButton {
  label: string;
  choice: string;
}

/** request_approval's layout: 3 buttons per row (Send message (4) = 3 + 1, …). */
export const KEYBOARD_ROW_SIZE = 3;
/** Same pattern as request_approval and telegram_poller (`^a:([a-z0-9]{1,16}):([a-z0-9]{1,16})$`). */
const APPROVAL_ID_PATTERN = /^[a-z0-9]{1,16}$/;
const STATE_WAITING = "waiting";
/** Set 01's image review (image_generation, stage `images`); `/prompt SKU` sends set 01's prompts. */
const STAGE_IMAGES = "images";

/** The buttons image_generation puts on an image review (Build approval prompt), in order. */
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
  return { approval_id: approvalId, buttons: approvalKeyboard(approvalId, IMAGE_REVIEW_BUTTONS) };
}

