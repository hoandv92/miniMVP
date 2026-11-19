/**
 * Agent chat failures (FLW-1 amended 2026-11-19). Pure: no browser.
 *
 * In Agent mode a dead batch may leave no RPC error and no banner, only a chat line such as "Something went wrong.
 * Please try again." (runbook, Agent trial 2: 0/5 images). Two outcomes:
 * - generic failure ⇒ the batch fails (its shots without image become `error`); NOT a breaker trip;
 * - the unusual-activity sentence ⇒ classified as today (the guard trips the breaker, shots go back to `pending`).
 *
 * The page cannot tell which chat messages are new, so the driver side (driver/agent-watch.ts) counts each phrase in
 * the page's visible text before Send and during the wait; only growth counts (`chatSignalSince`). The phrases live in
 * selectors.ts (FLOW_TEXT).
 */
import { FLOW_TEXT } from "../driver/selectors.js";
import type { ShotError } from "../store/manifest.js";

export const AgentChatSignal = {
  GENERIC_FAILURE: "generic_failure",
  UNUSUAL_ACTIVITY: "unusual_activity",
} as const;
export type AgentChatSignalValue = (typeof AgentChatSignal)[keyof typeof AgentChatSignal];

export const AgentChatErrorCode = {
  CHAT_FAILURE: "FLOW_AGENT_CHAT_ERROR",
} as const;

/** Index 0 is the unusual-activity sentence; the rest are generic failures. Counts arrive in this order. */
const UNUSUAL_INDEX = 0;
export const AGENT_CHAT_NEEDLES: readonly string[] = [
  FLOW_TEXT.unusualActivity,
  FLOW_TEXT.agentChatSomethingWrong,
  FLOW_TEXT.agentChatErrorOccurred,
  FLOW_TEXT.agentChatUnexpectedError,
];

const LOWER_NEEDLES = AGENT_CHAT_NEEDLES.map((needle) => needle.toLowerCase());

/** What a piece of chat text says: unusual activity (wins), a generic failure, or nothing. */
export function classifyAgentChatText(text: string): AgentChatSignalValue | null {
  if (typeof text !== "string" || text === "") {
    return null;
  }
  const lower = text.toLowerCase();
  if (lower.includes(LOWER_NEEDLES[UNUSUAL_INDEX] ?? "")) {
    return AgentChatSignal.UNUSUAL_ACTIVITY;
  }
  return LOWER_NEEDLES.some((needle, index) => index !== UNUSUAL_INDEX && lower.includes(needle)) ? AgentChatSignal.GENERIC_FAILURE : null;
}

function isCountList(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    value.length === AGENT_CHAT_NEEDLES.length &&
    value.every((count) => typeof count === "number" && Number.isInteger(count) && count >= 0)
  );
}

/**
 * Signal from phrase counts (aligned with AGENT_CHAT_NEEDLES) taken before Send and now. Only a phrase that shows MORE
 * often than before counts. No baseline or malformed counts ⇒ null: a false batch failure costs a whole batch.
 */
export function chatSignalSince(baseline: readonly number[] | null, current: readonly number[] | null): AgentChatSignalValue | null {
  if (!isCountList(baseline) || !isCountList(current)) {
    return null;
  }
  const grew = (index: number): boolean => (current[index] ?? 0) > (baseline[index] ?? 0);
  if (grew(UNUSUAL_INDEX)) {
    return AgentChatSignal.UNUSUAL_ACTIVITY;
  }
  return AGENT_CHAT_NEEDLES.some((_, index) => index !== UNUSUAL_INDEX && grew(index)) ? AgentChatSignal.GENERIC_FAILURE : null;
}

/** Error of a shot left without image when the Agent chat reported a generic failure. */
export function agentChatShotError(shotId: string): ShotError {
  return {
    code: AgentChatErrorCode.CHAT_FAILURE,
    message_vi: `Khung chat Agent báo lỗi chung («${FLOW_TEXT.agentChatSomethingWrong}» hoặc tương tự) nên lô Agent dừng; cảnh ${shotId} chưa có ảnh.`,
    action_vi:
      "Không tự gửi lại. Chờ vài phút rồi chạy lại lô (cảnh đã có ảnh được giữ nguyên); nếu lỗi lặp lại, mở cửa sổ Chrome của module Flow xem khung chat Agent.",
  };
}
