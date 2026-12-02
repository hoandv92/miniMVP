/**
 * New image set on demand (IMG-3, amend 2026-12-02): which scenes a new set may use, and what the optional idea becomes for the
 * script writer. A new set never reuses a scene already used for the SKU, never reuses old images or scripts; the source photos
 * (`00_source`) stay the reference. Pure.
 */
import type { LogicIssue } from "./issue.js";
import { idList, normalizeSceneRows } from "./round-context.js";
import { DEFAULT_PICK_COUNT, type SceneRecord, pickScenes } from "./scenes.js";
import { type TaskChange, type TaskRow, TaskStatus, TaskType, nextRunNo, startTask } from "./tasks.js";

export const IDEA_MAX_LENGTH = 300;

/** An amount of money or a percentage in an idea: AI may not make numbers (camflow rules). */
const MONEY_OR_PERCENT = /(?:[$€£₫]\s*\d|\d[\d.,]*\s*(?:%|[$€£₫]|đ(?!\p{L})|đồng|dong|vnd|usd|đô|riel|៛))/iu;

export interface PlanImageSetInput {
  sku: string;
  category: string;
  scenes: readonly SceneRecord[];
  /** Every scene id used for this SKU in any set (`skus.scene_ids` and the sets' `script.json`). */
  used_scene_ids: readonly string[];
  idea?: string | null;
  n?: number;
  explore_ratio?: number;
  seed?: string | number;
}

export type PlanImageSetResult = { ok: true; scene_ids: string[]; idea: string } | { ok: false; error: LogicIssue };

const issue = (code: string, message_vi: string, action_vi: string): { ok: false; error: LogicIssue } => ({ ok: false, error: { code, message_vi, action_vi } });

export type CheckIdeaResult = { ok: true; idea: string } | { ok: false; error: LogicIssue };

/**
 * The reviewer's idea of `/images` and `/write` (IMG-3, TXT-3): spaces collapsed, at most 300 characters, never an amount of money
 * or a percentage (numbers come only from product_info.txt; the AI output still goes through /logic/validate-ai). Empty is fine.
 */
export function checkIdea(raw: string | null | undefined): CheckIdeaResult {
  const idea = (raw ?? "").replace(/\s+/g, " ").trim();
  if (idea.length > IDEA_MAX_LENGTH) {
    return issue("IDEA_TOO_LONG", `Ý tưởng dài ${idea.length} ký tự, tối đa ${IDEA_MAX_LENGTH}.`, "Rút gọn ý tưởng: chỉ nêu hướng chính (bối cảnh, không khí, góc bán), không cần viết cả nội dung.");
  }
  if (MONEY_OR_PERCENT.test(idea)) {
    return issue("IDEA_HAS_NUMBER", "Ý tưởng có số tiền hoặc phần trăm.", "Bỏ giá và phần trăm khỏi ý tưởng: con số chỉ lấy từ thông tin sản phẩm, AI không tự tạo.");
  }
  return { ok: true, idea };
}

export function planImageSet(input: PlanImageSetInput): PlanImageSetResult {
  const checked = checkIdea(input.idea);
  if (!checked.ok) {
    return checked;
  }
  const { idea } = checked;
  const used = new Set(input.used_scene_ids);
  const fresh = input.scenes.filter((scene) => !used.has(scene.scene_id));
  const picked = pickScenes({ category: input.category, scenes: fresh, n: input.n ?? DEFAULT_PICK_COUNT, explore_ratio: input.explore_ratio, seed: input.seed });
  if (picked.scene_ids.length === 0) {
    return issue(
      "NO_FRESH_SCENE",
      `Không còn bối cảnh nào chưa dùng cho SKU ${input.sku} (ngành ${input.category}).`,
      "Thêm bối cảnh vào bảng scenes, hoặc gõ /images kèm ý tưởng bối cảnh riêng.",
    );
  }
  return { ok: true, scene_ids: picked.scene_ids, idea };
}

/** Line added to the script request when the reviewer gave an idea; empty means the AI chooses from the picked scenes. */
export function ideaHint(idea: string): string {
  const text = idea.trim();
  if (text === "") return "";
  return `Reviewer's idea for this NEW set (use it as the direction for the scene and the story; do not reuse any earlier set, shot or scene of this product): ${text}`;
}

/** Set 01 is always the default flow's (`02_images\`): `/images` makes set 02 or later, even for a SKU without set 01 yet. */
const DEFAULT_FLOW_SET_IS_RESERVED = true;
const STEP_IMAGES = "images";

export interface StartImageSetInput {
  sku: string;
  idea?: string | null;
  /** The `skus` row of the SKU, or null when there is none. */
  sku_row: { category?: unknown; scene_ids?: unknown; [column: string]: unknown } | null;
  /** Reference-usable photos in `00_source` (`/files/image-set-inputs`). */
  source_images: number;
  /** Scenes of every round of every set, from the scripts (`/files/image-set-inputs`); `skus.scene_ids` is added here. */
  used_scene_ids: readonly string[];
  /** `scenes` rows as n8n returns them. */
  scenes: readonly Record<string, unknown>[];
  /** The SKU's `tasks` rows. */
  task_rows: readonly TaskRow[];
  now: string;
  sku_pattern?: string | null;
  explore_ratio?: number;
  seed?: string | number;
}

export type StartImageSetResult =
  | {
      ok: true;
      sku: string;
      set: number;
      task_id: string;
      queued: boolean;
      scene_ids: string[];
      idea: string;
      /**
       * The `tasks` row to write through task_track, always `queued`: task_track starts it at once when the lane is free
       * (`queued` false) or when the task ahead ends, through the same start path (trackTasks `starts`).
       */
      change: TaskChange & { run_no: number; round: number; input: { set: number; idea: string } };
      message_vi: string;
    }
  | { ok: false; error: LogicIssue };

/**
 * `/images SKU [idea]` (IMG-3, TSK-1, Task 7): checks the SKU (row, source photos, category), plans fresh scenes from the idea,
 * and opens task `images` NN (NN >= 02; set NN lives in `02_images\set_NN\`). Queued behind an image task of the SKU that is
 * queued, running or waiting. Changes nothing of the SKU's main status or set 01.
 */
export function startImageSet(input: StartImageSetInput): StartImageSetResult {
  const next = nextRunNo({ sku: input.sku, type: TaskType.Images, rows: input.task_rows, has_legacy: DEFAULT_FLOW_SET_IS_RESERVED, sku_pattern: input.sku_pattern });
  if (!next.ok) {
    return next;
  }
  const { sku, run_no: set } = next;
  if (!input.sku_row) {
    return issue("SKU_NOT_FOUND", `Không thấy SKU ${sku}.`, `Gõ /intake ${sku} trước, rồi /images ${sku}.`);
  }
  if (!(input.source_images > 0)) {
    return issue("NO_SOURCE_PHOTOS", `SKU ${sku} chưa có ảnh gốc trong 00_source.`, `Bỏ ảnh sản phẩm (.jpg, .png, .webp) vào D:\\camflow\\sku\\${sku}\\00_source\\ rồi gõ lại /images ${sku}.`);
  }
  const category = String(input.sku_row.category ?? "").trim();
  if (category === "") {
    return issue("CATEGORY_MISSING", `SKU ${sku} chưa có ngành hàng.`, `Xác nhận lại thông tin SKU ${sku} (chọn ngành hàng) rồi gõ lại /images.`);
  }
  const used = [...new Set([...idList(input.sku_row.scene_ids), ...input.used_scene_ids.map(String)])];
  const plan = planImageSet({ sku, category, scenes: normalizeSceneRows(input.scenes), used_scene_ids: used, idea: input.idea, explore_ratio: input.explore_ratio, seed: input.seed ?? `${sku}-set${set}` });
  if (!plan.ok) {
    return plan;
  }
  const taskInput = { set, idea: plan.idea };
  const started = startTask({ sku, type: TaskType.Images, rows: input.task_rows, has_legacy: DEFAULT_FLOW_SET_IS_RESERVED, input: taskInput, now: input.now, sku_pattern: input.sku_pattern });
  if (!started.ok) {
    return started;
  }
  const { task, queued } = started;
  return {
    ok: true,
    sku,
    set,
    task_id: task.task_id,
    queued,
    scene_ids: plan.scene_ids,
    idea: plan.idea,
    change: { type: TaskType.Images, run_no: set, status: TaskStatus.Queued, step: STEP_IMAGES, round: 0, input: taskInput },
    message_vi: started.message_vi,
  };
}
