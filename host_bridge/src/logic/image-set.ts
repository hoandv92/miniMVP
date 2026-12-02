/**
 * New image set on demand (IMG-3, amend 2026-12-02): which scenes a new set may use, and what the optional idea becomes for the
 * script writer. A new set never reuses a scene already used for the SKU, never reuses old images or scripts; the source photos
 * (`00_source`) stay the reference. Pure.
 */
import type { LogicIssue } from "./issue.js";
import { DEFAULT_PICK_COUNT, type SceneRecord, pickScenes } from "./scenes.js";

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

export function planImageSet(input: PlanImageSetInput): PlanImageSetResult {
  const idea = (input.idea ?? "").replace(/\s+/g, " ").trim();
  if (idea.length > IDEA_MAX_LENGTH) {
    return issue("IDEA_TOO_LONG", `Ý tưởng dài ${idea.length} ký tự, tối đa ${IDEA_MAX_LENGTH}.`, "Rút gọn ý tưởng: nêu bối cảnh hoặc không khí, không cần mô tả cả kịch bản.");
  }
  if (MONEY_OR_PERCENT.test(idea)) {
    return issue("IDEA_HAS_NUMBER", "Ý tưởng có số tiền hoặc phần trăm.", "Bỏ giá và phần trăm khỏi ý tưởng: con số chỉ lấy từ thông tin sản phẩm, AI không tự tạo.");
  }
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
