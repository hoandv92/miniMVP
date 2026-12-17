import { MAX_SHOT_LINE_CHARS, shotLine } from "../../flow/agent/prompt.js";
import { isPersonShotPrompt, OUTFIT_SENTENCE_MAX_CHARS, SCALE_ANCHOR_SENTENCE } from "../scale-anchor.js";
import { type AiIssue, expectedNumbers, isPlainObject, isText, issue, moneyIssues, numbersMatch } from "./common.js";

export interface ScriptContext {
  /** Candidate scene ids from `/logic/pick-scenes`; checked when provided. */
  candidate_scene_ids?: readonly string[];
  /** Explicit shot numbers expected (e.g. `[2, 4]` for partial redo); defaults to `1..images_per_set`. */
  expected_shots?: readonly number[];
  /** Shots per set when `expected_shots` is omitted; defaults to 6. */
  images_per_set?: number;
  /** Flow execution mode; `"agent"` (default) forbids digits/brackets and checks the wrapped JSON shot line length. */
  flow_mode?: "agent" | "direct";
  /** True when the SKU has a scale anchor: a shot with a person gets `SCALE_ANCHOR_SENTENCE` appended, so its wrapped line must fit with it (ANC-4). */
  scale_anchor?: boolean;
}

export const ALLOWED_ASPECT_RATIOS = ["3:4", "4:3", "1:1", "9:16", "16:9"] as const;
const DEFAULT_FLOW_MODE = "agent";
const AGENT_FORBIDDEN_CHARS = /[\d[\]]/;

function validateShot(shot: unknown, index: number, flowMode: "agent" | "direct", scaleAnchor: boolean, issues: AiIssue[]): void {
  const basePath = `shots[${index}]`;
  if (!isPlainObject(shot)) {
    issues.push(issue("SHOT_INVALID", basePath, `${basePath} phải là một đối tượng JSON.`));
    return;
  }
  if (!isText(shot.purpose_vi)) {
    issues.push(issue("PURPOSE_INVALID", `${basePath}.purpose_vi`, "purpose_vi phải là chữ không rỗng."));
  }
  // aspect_ratio is optional (IMG-2, FLW-9): the Flow ratio comes from settings.image_aspect_ratio. A value that is present must still be allowed.
  if (shot.aspect_ratio !== undefined && (typeof shot.aspect_ratio !== "string" || !(ALLOWED_ASPECT_RATIOS as readonly string[]).includes(shot.aspect_ratio))) {
    issues.push(issue("ASPECT_RATIO_INVALID", `${basePath}.aspect_ratio`, `aspect_ratio phải là một trong ${ALLOWED_ASPECT_RATIOS.join(", ")}.`));
  }
  if (!isText(shot.prompt_en)) {
    issues.push(issue("PROMPT_INVALID", `${basePath}.prompt_en`, "prompt_en phải là chữ không rỗng."));
    return;
  }
  const promptEn = shot.prompt_en;
  if (/[\r\n]/.test(promptEn)) {
    issues.push(issue("PROMPT_MULTILINE", `${basePath}.prompt_en`, "prompt_en phải nằm trên một dòng, không xuống dòng."));
  }
  if (promptEn.includes("@")) {
    issues.push(issue("PROMPT_FORBIDDEN_AT", `${basePath}.prompt_en`, "prompt_en không được chứa ký tự @."));
  }
  if (flowMode === "agent") {
    if (AGENT_FORBIDDEN_CHARS.test(promptEn)) {
      issues.push(issue("PROMPT_AGENT_FORBIDDEN_CHARS", `${basePath}.prompt_en`, "prompt_en ở chế độ Agent không được chứa chữ số hoặc dấu ngoặc vuông [ ]."));
    }
    const shotId = Number.isInteger(shot.shot_no) ? `S${shot.shot_no}` : `S${index + 1}`;
    const isPerson = isPersonShotPrompt(promptEn);
    const withAnchor = scaleAnchor && isPerson;
    // A person shot also gets the outfit sentence (ANC-11/12); its worst-case length is reserved here.
    const reserved = `${withAnchor ? ` ${SCALE_ANCHOR_SENTENCE}` : ""}${isPerson ? ` ${"x".repeat(OUTFIT_SENTENCE_MAX_CHARS)}` : ""}`;
    const wrapped = shotLine(0, { shotId, promptText: `${promptEn.trimEnd()}${reserved}` });
    if (wrapped.length > MAX_SHOT_LINE_CHARS) {
      issues.push(issue("PROMPT_TOO_LONG", `${basePath}.prompt_en`, `Dòng cảnh Agent sau khi bọc dài ${wrapped.length} ký tự, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự.`));
    }
  } else if (promptEn.trim().length > MAX_SHOT_LINE_CHARS) {
    issues.push(issue("PROMPT_TOO_LONG", `${basePath}.prompt_en`, `prompt_en dài ${promptEn.trim().length} ký tự, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự.`));
  }
}

/** Checks an AI "script" (docs/contracts/ai_calls.md, section 2). Returns every problem; an empty list means valid. */
export function validateScript(payload: unknown, context: ScriptContext = {}): AiIssue[] {
  if (!isPlainObject(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  const issues: AiIssue[] = [];
  const flowMode = context.flow_mode ?? DEFAULT_FLOW_MODE;
  const expected = expectedNumbers(context.expected_shots, context.images_per_set);

  if (!isText(payload.scene_id)) {
    issues.push(issue("SCENE_ID_INVALID", "scene_id", "scene_id phải là chữ không rỗng."));
  } else if (context.candidate_scene_ids && !context.candidate_scene_ids.includes(payload.scene_id)) {
    issues.push(issue("SCENE_ID_NOT_CANDIDATE", "scene_id", `scene_id "${payload.scene_id}" không nằm trong danh sách bối cảnh ứng viên (${context.candidate_scene_ids.join(", ")}).`));
  }

  if (!isText(payload.story_vi)) {
    issues.push(issue("STORY_INVALID", "story_vi", "story_vi phải là chữ không rỗng."));
  }

  if (!Array.isArray(payload.shots)) {
    issues.push(issue("SHOTS_MISMATCH", "shots", `shots phải là danh sách đúng các cảnh (${expected.join(", ")}).`));
  } else {
    const shotNos = payload.shots.map((item) => (isPlainObject(item) ? item.shot_no : undefined));
    if (!numbersMatch(shotNos, expected)) {
      issues.push(issue("SHOTS_MISMATCH", "shots", `Danh sách shot_no không khớp hoặc bị trùng với các cảnh cần tạo (${expected.join(", ")}).`));
    }
    payload.shots.forEach((shot, index) => {
      validateShot(shot, index, flowMode, context.scale_anchor === true, issues);
    });
  }

  moneyIssues(payload, "", issues);
  return issues;
}
