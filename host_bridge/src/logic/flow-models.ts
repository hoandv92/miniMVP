/**
 * Which Flow image model a SKU's job starts on, and which one it falls back to when that model is out of quota (spec FMS).
 * Pure: the model names come from `settings`; only the default of the small-product model is written here.
 */
import { itemValue } from "./round-context.js";

/** Used when `settings.flow_model_small` has no value: Nano Banana 2.1 drew small goods closer to their real size (A/B, 2026-12-17). */
export const DEFAULT_SMALL_FLOW_MODEL = "Nano Banana 2.1";
const SIZE_SENSITIVE_KEY = "size_sensitive";

type Row = Record<string, unknown>;

export interface PickFlowModelsInput {
  /** `settings` as a key → value record (the bridge-side view of the n8n table). */
  settings: Row;
  /** `01_analysis/brief.json`: items are `{value, source}` or plain values. */
  brief: Row;
}

export type PickFlowModelsResult =
  | { ok: true; model: string; fallback_model?: string }
  | { ok: false; error: { code: string; message_vi: string; action_vi: string } };

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : value === undefined || value === null ? "" : String(value).trim());
const same = (a: string, b: string): boolean => a.replace(/\s+/g, " ").toLowerCase() === b.replace(/\s+/g, " ").toLowerCase();

/** Size-sensitive goods start on the small-product model and fall back to the main one; every other SKU is the other way round. */
export function pickFlowModels(input: PickFlowModelsInput): PickFlowModelsResult {
  const main = text(input.settings.flow_model);
  if (main === "") {
    return {
      ok: false,
      error: {
        code: "FLOW_MODEL_MISSING",
        message_vi: "Thiếu settings.flow_model trong bảng settings của n8n (tên model Flow, ví dụ Nano Banana 3).",
        action_vi: "Điền settings.flow_model rồi gõ /retry. Chưa có gì được gửi sang Flow.",
      },
    };
  }
  const small = text(input.settings.flow_model_small) || DEFAULT_SMALL_FLOW_MODEL;
  const sensitive = itemValue(input.brief[SIZE_SENSITIVE_KEY]) === true;
  const [model, other] = sensitive ? [small, main] : [main, small];
  return same(model, other) ? { ok: true, model: main } : { ok: true, model, fallback_model: other };
}
