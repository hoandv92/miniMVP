/**
 * SKU verdict (KQT, spec 2026-12-16-sku-verdict-independent-tasks): `/win`, `/fail`, `/testing`. A label Bắp Đại Ca sets on
 * the `skus` row (`verdict`, `verdict_reason`, `verdict_at`); it never touches `status`, tasks, slots or camps. Pure.
 */
import { FAIL_REASON_PROMPT, ideaPromptText, type PromptMessage } from "./menu.js";

/** Enum `skus.verdict`; blank is "testing". */
export const Verdict = { Testing: "", Win: "win", Failed: "failed" } as const;
export type Verdict = (typeof Verdict)[keyof typeof Verdict];

/** Icon and name of each verdict, for buttons, cards and lists. */
export const VERDICT_VI: Readonly<Record<Verdict, { icon: string; label: string }>> = {
  [Verdict.Testing]: { icon: "🧪", label: "Đang test" },
  [Verdict.Win]: { icon: "🏆", label: "Win" },
  [Verdict.Failed]: { icon: "❌", label: "Fail" },
};

/** The `skus.verdict` of a row; anything unknown reads as testing. */
export function verdictOf(row: { verdict?: unknown } | null | undefined): Verdict {
  const value = String(row?.verdict ?? "").trim();
  return value === Verdict.Win || value === Verdict.Failed ? value : Verdict.Testing;
}

/** First line of the SKU card and /status. */
export function verdictLine(row: { verdict?: unknown; verdict_reason?: unknown }): string {
  const verdict = verdictOf(row);
  const { icon, label } = VERDICT_VI[verdict];
  const reason = verdict === Verdict.Failed ? String(row.verdict_reason ?? "").trim() : "";
  return `Kết quả: ${icon} ${label}${reason ? `: ${reason}` : ""}`;
}

/** The verdict commands, by command name. */
export const VERDICT_COMMANDS = { win: Verdict.Win, fail: Verdict.Failed, testing: Verdict.Testing } as const;
export type VerdictCommand = keyof typeof VERDICT_COMMANDS;
export const isVerdictCommand = (command: string): command is VerdictCommand => Object.hasOwn(VERDICT_COMMANDS, command);

export const VERDICT_REASON_MAX = 300;

const USAGE_VI: Record<VerdictCommand, string> = { win: "Dùng: /win A0123", fail: "Dùng: /fail A0123 <lý do>", testing: "Dùng: /testing A0123" };

export interface VerdictInput {
  command: VerdictCommand;
  arg: string;
  pattern: RegExp;
  /** The `skus` row of the SKU named in `arg`, or null/absent when there is none. */
  sku_row?: object | null;
  now: string;
}

export interface VerdictUpdate {
  verdict: Verdict;
  verdict_reason: string;
  verdict_at: string | null;
}

export type VerdictResult =
  | { kind: "verdict"; sku: string; update: VerdictUpdate; text_vi: string }
  | { kind: "messages"; messages: PromptMessage[] }
  | { kind: "refused"; text_vi: string };

const doneText = (sku: string, verdict: Verdict, reason: string): string => {
  if (verdict === Verdict.Win) return `🏆 ${sku}: đã ghi Win.`;
  if (verdict === Verdict.Failed) return `❌ ${sku}: đã ghi Fail. Lý do: ${reason}`;
  return `🧪 ${sku}: đưa về Đang test.`;
};

export function planVerdict(input: VerdictInput): VerdictResult {
  const [, rawSku = "", rest = ""] = /^(\S*)\s*([\s\S]*)$/.exec(input.arg.trim()) ?? [];
  const sku = rawSku.toUpperCase();
  const reason = rest.trim();
  const verdict = VERDICT_COMMANDS[input.command];
  if (!input.pattern.test(sku) || (verdict !== Verdict.Failed && reason !== "")) {
    return { kind: "refused", text_vi: USAGE_VI[input.command] };
  }
  if (!input.sku_row) {
    return { kind: "refused", text_vi: `Không có SKU ${sku}.` };
  }
  if (verdict === Verdict.Failed && (reason === "" || reason.length > VERDICT_REASON_MAX)) {
    const ask: PromptMessage = { text: ideaPromptText(FAIL_REASON_PROMPT, sku), force_reply: {} };
    const tooLong: PromptMessage = { text: `⚠️ Lý do dài quá ${VERDICT_REASON_MAX} ký tự. Gõ ngắn lại.` };
    return { kind: "messages", messages: reason === "" ? [ask] : [tooLong, ask] };
  }
  return {
    kind: "verdict",
    sku,
    update: { verdict, verdict_reason: reason, verdict_at: verdict === Verdict.Testing ? null : input.now },
    text_vi: doneText(sku, verdict, reason),
  };
}
