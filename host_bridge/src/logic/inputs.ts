/**
 * Input and configuration checks of the P3 workflows (LOGIC-1, decision 0008): SKU pattern, settings, models, Flow settings,
 * redo lists, and the category list of the scenes CSV. Moved out of the sku_intake and image_round Code nodes; pure.
 * Messages keep the `[sku=...]` tag the error handler reads, except where a SKU row must not be blocked.
 */
import { resolveScaleAnchor } from "./image-rounds.js";
import type { ScaleAnchorModeValue } from "./scale-anchor.js";

export const DEFAULT_SKU_PATTERN_SOURCE = "^[A-Z][A-Z0-9]{2,15}$";
const MAX_ROUND = 20;
const MIN_IMAGES = 1;
const MAX_IMAGES = 20;
const DEFAULT_IMAGES_PER_SET = 6;
const FALLBACK_CATEGORY = "all";
const CATEGORIES_COLUMN = 3;
const FLOW_MODES = ["agent", "direct"] as const;
const DEFAULTS = { flow_send_interval_ms: 6000, flow_project_switch_rest_ms: 60000, flow_agent_batch_size: 3, explore_ratio: 0.3, recent_scene_window: 10 } as const;

type Settings = Record<string, unknown>;
export interface InputError {
  code: string;
  message_vi: string;
  action_vi: string;
}
const fail = (code: string, message_vi: string): { ok: false; error: InputError } => ({ ok: false, error: { code, message_vi, action_vi: "" } });
const text = (value: unknown): string => String(value ?? "").trim();

function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (ch === "," && !quoted) {
      fields.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

/** Categories named in `sop/scenes_seed.csv` (the generic `all` excluded), in first-seen order. */
export function sceneCategories(csvText: string): string[] {
  const lines = csvText.replace(/^﻿/, "").split(/\r?\n/).filter((line) => line.trim() !== "");
  const seen = new Set<string>();
  for (const line of lines.slice(1)) {
    for (const token of (splitCsvLine(line)[CATEGORIES_COLUMN] ?? "").split(";")) {
      const category = token.trim();
      if (category !== "" && category !== FALLBACK_CATEGORY) {
        seen.add(category);
      }
    }
  }
  return [...seen];
}

function skuPatternOf(settings: Settings): string {
  return text(settings.sku_pattern) || DEFAULT_SKU_PATTERN_SOURCE;
}

export interface IntakeInput {
  sku: unknown;
  retry?: unknown;
  settings: Settings;
  sku_row_exists: boolean;
  fanpages_json_text: string;
  scenes_csv_text: string;
}

export interface IntakeConfig {
  sku: string;
  is_retry: boolean;
  has_existing_row: boolean;
  reuse_existing_sku: boolean;
  sku_pattern: string;
  chat_id: string;
  vision_model: string;
  fanpage_keys: string[];
  categories: string[];
}

/** Checks for `/intake` before anything leaves the inbox. A refusal that must not block an existing SKU carries no tag. */
export function checkIntakeInput(input: IntakeInput): { ok: true; config: IntakeConfig } | { ok: false; error: InputError } {
  const sku = text(input.sku).toUpperCase();
  const sku_pattern = skuPatternOf(input.settings);
  if (!new RegExp(sku_pattern).test(sku)) {
    return fail("SKU_PATTERN", `SKU "${sku}" không khớp mẫu ${sku_pattern}.`);
  }
  const is_retry = Boolean(input.retry);
  if (input.sku_row_exists && !is_retry) {
    // Intentionally no [sku=...] tag, so the error handler never overwrites an existing SKU's status.
    return fail("SKU_EXISTS", `SKU ${sku} đã có trong bảng skus, không nhập lại.`);
  }
  const tag = `[sku=${sku}] `;
  const chat_id = text(input.settings.telegram_chat_id);
  if (chat_id === "") {
    return fail("CHAT_MISSING", `${tag}Thiếu settings.telegram_chat_id trong n8n.`);
  }
  const vision_model = text(input.settings.gemini_model_vision);
  if (vision_model === "") {
    return fail("VISION_MODEL_MISSING", `${tag}Thiếu settings.gemini_model_vision trong n8n.`);
  }
  let fanpage_keys: string[];
  try {
    fanpage_keys = Object.keys(JSON.parse(input.fanpages_json_text) as Record<string, unknown>).filter((key) => !key.startsWith("_"));
  } catch {
    return fail("FANPAGES_INVALID", `${tag}File sop/fanpages.json không phải JSON hợp lệ.`);
  }
  return {
    ok: true,
    config: {
      sku,
      is_retry,
      has_existing_row: input.sku_row_exists,
      reuse_existing_sku: is_retry && input.sku_row_exists,
      sku_pattern,
      chat_id,
      vision_model,
      fanpage_keys,
      categories: sceneCategories(input.scenes_csv_text),
    },
  };
}

function numberOr(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export interface RoundInput {
  sku: unknown;
  round: unknown;
  redo_images?: unknown;
  feedback?: unknown;
  feedback_text?: unknown;
  settings: Settings;
  sku_row_exists: boolean;
}

export interface RoundConfig {
  sku: string;
  sku_pattern: string;
  round: number;
  has_prev_round: boolean;
  prev_round: number;
  images_per_set: number;
  shots_to_make: number[];
  keep: number[];
  feedback_text: string;
  text_model: string;
  vision_model: string;
  flow_mode: (typeof FLOW_MODES)[number];
  flow_model: string;
  flow_send_interval_ms: number;
  flow_project_switch_rest_ms: number;
  flow_restart_browser_on_project_switch: boolean;
  flow_agent_batch_size: number;
  explore_ratio: number;
  recent_scene_window: number;
  /** `settings.scale_anchor` resolved (ANC-8): `"off"` only when the row says off. */
  scale_anchor: ScaleAnchorModeValue;
}

/** Checks for one image round: SKU, round number, models, Flow settings, and which images this round makes or keeps. */
export function checkRoundInput(input: RoundInput): { ok: true; config: RoundConfig } | { ok: false; error: InputError } {
  const { settings } = input;
  const sku = text(input.sku).toUpperCase();
  const sku_pattern = skuPatternOf(settings);
  if (!new RegExp(sku_pattern).test(sku)) {
    return fail("SKU_PATTERN", `SKU "${sku}" không khớp mẫu ${sku_pattern}.`);
  }
  const tag = `[sku=${sku}] `;
  const round = Number(input.round);
  if (!Number.isInteger(round) || round < 1 || round > MAX_ROUND) {
    return fail("ROUND_INVALID", `${tag}Số vòng ảnh round=${JSON.stringify(input.round)} không hợp lệ (cần số nguyên 1..${MAX_ROUND}).`);
  }
  if (!input.sku_row_exists) {
    return fail("SKU_NOT_FOUND", `${tag}Không thấy SKU ${sku} trong bảng skus.`);
  }
  const text_model = text(settings.gemini_model_text);
  if (text_model === "") {
    return fail("TEXT_MODEL_MISSING", `${tag}Thiếu settings.gemini_model_text trong bảng settings của n8n.`);
  }
  const vision_model = text(settings.gemini_model_vision);
  if (vision_model === "") {
    return fail("VISION_MODEL_MISSING", `${tag}Thiếu settings.gemini_model_vision trong bảng settings của n8n.`);
  }
  const flowModeText = text(settings.flow_mode) || FLOW_MODES[0];
  if (!(FLOW_MODES as readonly string[]).includes(flowModeText)) {
    return fail("FLOW_MODE_INVALID", `${tag}settings.flow_mode="${flowModeText}" không hợp lệ (chỉ nhận agent hoặc direct).`);
  }
  const flow_mode = flowModeText as RoundConfig["flow_mode"];
  const flow_model = text(settings.flow_model);
  if (flow_mode === "agent" && flow_model === "") {
    return fail(
      "FLOW_MODEL_MISSING",
      `${tag}Thiếu settings.flow_model trong bảng settings của n8n (chế độ agent bắt buộc có tên model Flow, ví dụ Nano Banana 2.1). Hãy điền settings.flow_model rồi gõ /retry ${sku}.`,
    );
  }
  const images_per_set = Number(settings.images_per_set || DEFAULT_IMAGES_PER_SET);
  if (!Number.isInteger(images_per_set) || images_per_set < MIN_IMAGES || images_per_set > MAX_IMAGES) {
    return fail("IMAGES_PER_SET_INVALID", `${tag}settings.images_per_set không hợp lệ: ${JSON.stringify(settings.images_per_set)}`);
  }

  const all = Array.from({ length: images_per_set }, (_, index) => index + 1);
  let shots_to_make = [...all];
  let keep: number[] = [];
  const redo = input.redo_images;
  if (round >= 2 && Array.isArray(redo) && redo.length > 0) {
    const unique = [...new Set(redo.map((value) => Number(value)))].filter((value) => Number.isInteger(value) && value >= 1 && value <= images_per_set).sort((a, b) => a - b);
    if (unique.length === 0) {
      return fail("REDO_INVALID", `${tag}Danh sách redo_images không chứa số ảnh hợp lệ trong 1..${images_per_set}.`);
    }
    shots_to_make = unique;
    keep = all.filter((value) => !unique.includes(value));
  }

  return {
    ok: true,
    config: {
      sku,
      sku_pattern,
      round,
      has_prev_round: round >= 2,
      prev_round: Math.max(1, round - 1),
      images_per_set,
      shots_to_make,
      keep,
      feedback_text: text(input.feedback ?? input.feedback_text),
      text_model,
      vision_model,
      flow_mode,
      flow_model,
      flow_send_interval_ms: numberOr(settings.flow_send_interval_ms, DEFAULTS.flow_send_interval_ms),
      flow_project_switch_rest_ms: numberOr(settings.flow_project_switch_rest_ms, DEFAULTS.flow_project_switch_rest_ms),
      flow_restart_browser_on_project_switch: text(settings.flow_restart_browser_on_project_switch ?? "true").toLowerCase() !== "false",
      flow_agent_batch_size: numberOr(settings.flow_agent_batch_size, DEFAULTS.flow_agent_batch_size),
      explore_ratio: numberOr(settings.explore_ratio, DEFAULTS.explore_ratio),
      recent_scene_window: Math.max(1, Math.floor(numberOr(settings.recent_scene_window, DEFAULTS.recent_scene_window))),
      scale_anchor: resolveScaleAnchor(settings.scale_anchor).mode,
    },
  };
}
