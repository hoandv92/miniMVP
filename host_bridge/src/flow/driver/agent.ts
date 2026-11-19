import { MAX_AGENT_REFERENCE_CHIPS } from "../agent/prompt.js";
import { driverErrors } from "./errors.js";
import { pasteBatchText, readComposer, readEditorText } from "./page-scripts.js";
import { FLOW_SELECTORS } from "./selectors.js";
import { BACKSPACE_KEY, PASTE_SETTLE_MS, SELECT_ALL_KEY, UI_CONTROL_TIMEOUT_MS, type UiActions } from "./ui.js";

/*
 * Agent Mode operations (Flow spec 8.4 as amended for FLW-3 on 2026-11-19), promoted from the Agent trial
 * (scripts/flow-agent-trial.ts, 20/20 images in 4 Sends, docs/runbook/flow-trial.md). FlowPageDriver.submitBatch
 * strings them together inside the UI lock; result collection and shot mapping are NOT here (P1 Task 15).
 *
 * Project rules that differ from the original spec 8.4: Settings only while Agent Mode is OFF (trap B10), ONE Send per
 * batch and no watchdog re-send (step 7 is not done), a confirm button is clicked at most once, "See all" has a hard
 * cap per batch (the trial clicked it 31–73 times).
 */

const S = FLOW_SELECTORS;

/** Every shot of an Agent batch asks for one image (header "1 image per shot, 1x"), so Settings get `x1`. */
export const AGENT_IMAGES_PER_SHOT = 1;
/** Trial: how long the Agent chip may take to show its checked state after a click. */
export const AGENT_TOGGLE_TIMEOUT_MS = 5_000;
/** Own: polling beat while waiting for the Agent chip state. */
export const AGENT_POLL_MS = 400;
/** Trial: rest after closing the Agent chat or toggling Agent Mode, so the panel finishes closing. */
export const AGENT_SETTLE_MS = 1_500;
/** Trial: attempts to close the Agent chat and turn Agent Mode off before Settings. */
export const AGENT_OFF_ATTEMPTS = 3;
/** Older tool: the first 30 pasted characters prove a synthetic paste landed. */
export const PASTE_PROBE_CHARS = 30;
/** First paste plus one retry after a doubled or lost paste; then the batch stops before Send. */
export const MAX_BATCH_PASTE_ATTEMPTS = 2;
/** Own: after Send, how long a "Confirm / Proceed / Generate all" button is looked for (the trial never saw one). */
export const AGENT_CONFIRM_WINDOW_MS = 5_000;
export const AGENT_CONFIRM_POLL_MS = 500;
/** Own: hard cap on "See all" clicks per batch (the trial clicked it 31–73 times; once per collapsed turn is enough). */
export const MAX_SEE_ALL_CLICKS_PER_BATCH = 5;
/** Prepended to every pasted prompt (spec 7.5). */
const PASTE_PREFIX = " ";
const WHITESPACE = /\s+/g;

export enum PastedBatchState {
  Ok = "ok",
  /** Editor empty, or the prompt's first characters are not in it. */
  Missing = "missing",
  /** The prompt's first characters show more than once (paste landed twice). */
  Doubled = "doubled",
  /** Starts like the prompt once but is not the whole prompt (cut short or extra text). */
  Mismatch = "mismatch",
}

const PASTE_STATE_VI: Record<PastedBatchState, string> = {
  [PastedBatchState.Ok]: "khớp",
  [PastedBatchState.Missing]: "không thấy kịch bản",
  [PastedBatchState.Doubled]: "kịch bản bị dán hai lần",
  [PastedBatchState.Mismatch]: "kịch bản bị thiếu hoặc thừa chữ",
};

const squash = (text: string): string => text.replace(WHITESPACE, "");

function occurrences(text: string, part: string): number {
  if (part === "") return 0;
  let count = 0;
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + part.length)) count += 1;
  return count;
}

/**
 * What the editor holds after a batch paste. Whitespace is ignored: ProseMirror turns each line into a paragraph, so
 * `textContent` runs the lines together.
 */
export function classifyPastedBatch(editorText: string | null, prompt: string): PastedBatchState {
  const got = squash(editorText ?? "");
  if (got === squash(prompt)) return PastedBatchState.Ok;
  const probe = squash(prompt.trim().slice(0, PASTE_PROBE_CHARS));
  const hits = occurrences(got, probe);
  if (hits >= 2) return PastedBatchState.Doubled;
  if (hits === 0 || !got.startsWith(probe)) return PastedBatchState.Missing;
  return PastedBatchState.Mismatch;
}

/** Spec 8.3: 1–10 reference chips per batch. */
export function assertAgentReferenceCount(count: number): void {
  if (count < 1 || count > MAX_AGENT_REFERENCE_CHIPS) {
    throw driverErrors.agentReferenceCount(count, MAX_AGENT_REFERENCE_CHIPS);
  }
}

/** Checked class or `aria-pressed="true"` on the Agent chip (appendix A). */
export async function isAgentModeOn(ui: UiActions): Promise<boolean> {
  return (await ui.page.locator(S.agentModeActive).count()) > 0;
}

/** A click on a control that may be closing; a stuck one is judged by the state check that follows, not here. */
async function clickIfStillThere(ui: UiActions, selector: string, controlVi: string): Promise<void> {
  await ui.clickIfVisible(selector, controlVi).catch(() => false);
  await ui.pause(AGENT_SETTLE_MS);
}

/**
 * Agent chat closed and Agent Mode off, each step waited for (trial `disableAgentMode`). Settings must never be opened
 * while Agent Mode is on (trap B10), so a chip that stays checked is AGENT_MODE_STUCK_ON. A chat panel that stays open
 * with Agent Mode off is left to `clearWay`.
 */
export async function turnAgentModeOff(ui: UiActions): Promise<void> {
  for (let attempt = 0; attempt < AGENT_OFF_ATTEMPTS; attempt += 1) {
    const chatOpen = await ui.isVisible(S.agentChatClose);
    if (!chatOpen && !(await isAgentModeOn(ui))) {
      return;
    }
    if (chatOpen) {
      await clickIfStillThere(ui, S.agentChatClose, "nút đóng khung chat Agent");
    }
    if (await isAgentModeOn(ui)) {
      await clickIfStillThere(ui, S.agentModeChip, "chip Agent Mode");
    }
  }
  if (await isAgentModeOn(ui)) {
    throw driverErrors.agentModeStuckOn();
  }
}

/** One click on the Agent chip, then wait for its checked state. Never clicked twice: a late state would toggle back. */
export async function turnAgentModeOn(ui: UiActions): Promise<void> {
  if (await isAgentModeOn(ui)) {
    return;
  }
  await ui.click(S.agentModeChip, "chip Agent Mode");
  const polls = Math.ceil(AGENT_TOGGLE_TIMEOUT_MS / AGENT_POLL_MS);
  for (let poll = 0; poll < polls; poll += 1) {
    if (await isAgentModeOn(ui)) {
      return;
    }
    await ui.poll(AGENT_POLL_MS);
  }
  if (!(await isAgentModeOn(ui))) {
    throw driverErrors.agentModeNotEnabled(AGENT_TOGGLE_TIMEOUT_MS);
  }
}

/**
 * Trial guard before the paste: the first editor in DOM order (the one the page scripts paste into) is visible, there
 * is exactly one visible Send button, and every chip is on the composer. Anything else could paste or send in the
 * wrong place.
 */
export async function assertAgentComposer(ui: UiActions, expectedChips: number): Promise<void> {
  const state = await ui.page.evaluate(readComposer, {
    editorSelector: S.editorCss,
    sendSelector: S.sendButtonCss,
    chipSelector: S.promptChip,
  });
  if (state.firstVisibleEditor !== 0 || state.visibleSendButtons !== 1 || state.visibleChips !== expectedChips) {
    throw driverErrors.agentComposerUnexpected(state.firstVisibleEditor, state.visibleSendButtons, state.visibleChips, expectedChips);
  }
}

/** Old text out with the keyboard (chips sit outside ProseMirror and stay, B1). */
async function clearEditor(ui: UiActions): Promise<void> {
  const existing = await ui.page.evaluate(readEditorText, S.editorCss);
  if (existing === null) {
    throw driverErrors.editorNotFound();
  }
  if (existing.trim() === "") {
    return;
  }
  await ui.moveCursorToEnd();
  await ui.press(SELECT_ALL_KEY);
  await ui.press(BACKSPACE_KEY);
}

/**
 * Spec 7.5 for a multi-line batch: a REAL click on the editor, old text cleared, cursor to the end, paste with the
 * 30-character probe, settle, then the editor must hold exactly the prompt. A doubled, lost or cut paste is cleared
 * and pasted once more; still wrong after that is AGENT_PASTE_MISMATCH, before Send. Returns the attempts used.
 */
export async function pasteBatchPrompt(ui: UiActions, prompt: string): Promise<number> {
  let state = PastedBatchState.Missing;
  let pasted = "";
  for (let attempt = 1; attempt <= MAX_BATCH_PASTE_ATTEMPTS; attempt += 1) {
    await ui.click(S.editor, "ô soạn prompt");
    await clearEditor(ui);
    await ui.moveCursorToEnd();
    const args = { selector: S.editorCss, text: `${PASTE_PREFIX}${prompt}`, probeChars: PASTE_PROBE_CHARS };
    if (!(await ui.page.evaluate(pasteBatchText, args))) {
      throw driverErrors.editorNotFound();
    }
    await ui.pause(PASTE_SETTLE_MS);
    const text = await ui.page.evaluate(readEditorText, S.editorCss);
    if (text === null) {
      throw driverErrors.editorNotFound();
    }
    pasted = text;
    state = classifyPastedBatch(text, prompt);
    if (state === PastedBatchState.Ok) {
      return attempt;
    }
  }
  throw driverErrors.agentPasteMismatch(PASTE_STATE_VI[state], MAX_BATCH_PASTE_ATTEMPTS, pasted.trim().length, prompt.length);
}

/**
 * After Send only: if "Confirm / Proceed / Generate all" shows within the short window, click it ONCE. Best effort:
 * Send has happened, so nothing here may throw.
 */
export async function clickConfirmOnce(ui: UiActions): Promise<boolean> {
  const polls = Math.ceil(AGENT_CONFIRM_WINDOW_MS / AGENT_CONFIRM_POLL_MS);
  for (let poll = 0; poll <= polls; poll += 1) {
    if (await ui.isVisible(S.agentConfirmButton).catch(() => false)) {
      return ui.clickIfVisible(S.agentConfirmButton, "nút xác nhận của Agent").catch(() => false);
    }
    if (poll < polls) {
      await ui.poll(AGENT_CONFIRM_POLL_MS);
    }
  }
  return false;
}

/** "See all" under a collapsed Agent turn, at most MAX_SEE_ALL_CLICKS_PER_BATCH clicks per batch (Task 15 calls it). */
export class SeeAllBudget {
  private used = 0;

  get clicksUsed(): number {
    return this.used;
  }

  /** A new batch starts with a full budget. */
  reset(): void {
    this.used = 0;
  }

  /**
   * Clicks one visible "See all". An absent button costs nothing; a spent budget touches nothing. Best effort: a click
   * that fails still counts and is reported as false.
   */
  async click(ui: UiActions): Promise<boolean> {
    if (this.used >= MAX_SEE_ALL_CLICKS_PER_BATCH || !(await ui.isVisible(S.agentExpandButton))) {
      return false;
    }
    this.used += 1;
    try {
      await ui.page.locator(S.agentExpandButton).first().click({ timeout: UI_CONTROL_TIMEOUT_MS });
    } catch {
      return false;
    }
    await ui.pause();
    return true;
  }
}
