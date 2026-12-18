import { MAX_SHOT_LINE_CHARS, shotLine } from "../../flow/agent/prompt.js";
import { isPersonShotPrompt, WRIST_SENTENCE_MAX_CHARS, SCALE_ANCHOR_SENTENCE } from "../scale-anchor.js";
import { type AiIssue, DEFAULT_IMAGES_PER_SET, expectedNumbers, isPlainObject, isText, issue, moneyIssues, numbersMatch } from "./common.js";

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

/** A full set uses two or three scenes (IMG-5, amend 2026-12-18). */
export const MIN_SCENES_PER_SET = 2;
export const MAX_SCENES_PER_SET = 3;
/** Person shots needed before they must be spread over more than one scene. */
const MIN_PERSON_SHOTS_TO_SPREAD = 2;

export const ALLOWED_ASPECT_RATIOS = ["3:4", "4:3", "1:1", "9:16", "16:9"] as const;
const DEFAULT_FLOW_MODE = "agent";
const AGENT_FORBIDDEN_CHARS = /[\d[\]]/;

function validateShot(
  shot: unknown,
  index: number,
  flowMode: "agent" | "direct",
  scaleAnchor: boolean,
  candidateSceneIds: readonly string[] | undefined,
  issues: AiIssue[],
): void {
  const basePath = `shots[${index}]`;
  if (!isPlainObject(shot)) {
    issues.push(issue("SHOT_INVALID", basePath, `${basePath} phải là một đối tượng JSON.`));
    return;
  }
  if (!isText(shot.scene_id)) {
    issues.push(issue("SHOT_SCENE_ID_INVALID", `${basePath}.scene_id`, "Mỗi cảnh phải có scene_id (bối cảnh của cảnh đó), là chữ không rỗng."));
  } else if (candidateSceneIds && !candidateSceneIds.includes(shot.scene_id)) {
    issues.push(
      issue("SCENE_ID_NOT_CANDIDATE", `${basePath}.scene_id`, `scene_id "${shot.scene_id}" của cảnh không nằm trong danh sách bối cảnh ứng viên (${candidateSceneIds.join(", ")}).`),
    );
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
    // A person shot also gets the wrists sentence (ANC-12); its worst-case length is reserved here.
    const reserved = `${withAnchor ? ` ${SCALE_ANCHOR_SENTENCE}` : ""}${isPerson ? ` ${"x".repeat(WRIST_SENTENCE_MAX_CHARS)}` : ""}`;
    const wrapped = shotLine(0, { shotId, promptText: `${promptEn.trimEnd()}${reserved}` });
    if (wrapped.length > MAX_SHOT_LINE_CHARS) {
      issues.push(issue("PROMPT_TOO_LONG", `${basePath}.prompt_en`, `Dòng cảnh Agent sau khi bọc dài ${wrapped.length} ký tự, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự.`));
    }
  } else if (promptEn.trim().length > MAX_SHOT_LINE_CHARS) {
    issues.push(issue("PROMPT_TOO_LONG", `${basePath}.prompt_en`, `prompt_en dài ${promptEn.trim().length} ký tự, vượt tối đa ${MAX_SHOT_LINE_CHARS} ký tự.`));
  }
}

/**
 * IMG-5: the top `scene_id` is one of the shots' scenes; a full set (no `expected_shots`) uses two or three distinct scenes and does
 * not put all its person shots in one scene. A partial redo keeps each shot's old scene, so it may use one.
 */
function validateSceneSpread(payload: Record<string, unknown>, fullSet: boolean, issues: AiIssue[]): void {
  const shots = (payload.shots as unknown[]).filter(isPlainObject);
  const shotScenes = shots.map((shot) => (isText(shot.scene_id) ? shot.scene_id : null));
  const distinct = [...new Set(shotScenes.filter((scene): scene is string => scene !== null))];
  if (isText(payload.scene_id) && distinct.length > 0 && !distinct.includes(payload.scene_id)) {
    issues.push(issue("SCENE_ID_NOT_IN_SHOTS", "scene_id", `scene_id đầu kịch bản "${payload.scene_id}" phải là bối cảnh của ít nhất một cảnh (${distinct.join(", ")}).`));
  }
  if (!fullSet) return;
  if (distinct.length < MIN_SCENES_PER_SET || distinct.length > MAX_SCENES_PER_SET) {
    issues.push(
      issue("SCENES_PER_SET_INVALID", "shots", `Bộ ảnh dùng ${distinct.length} bối cảnh, cần từ ${MIN_SCENES_PER_SET} đến ${MAX_SCENES_PER_SET} (mỗi cảnh một scene_id).`),
    );
  }
  const personScenes = shots
    .filter((shot) => isText(shot.prompt_en) && isPersonShotPrompt(shot.prompt_en))
    .map((shot) => (isText(shot.scene_id) ? shot.scene_id : null));
  if (personScenes.length >= MIN_PERSON_SHOTS_TO_SPREAD && new Set(personScenes).size === 1) {
    issues.push(issue("PERSON_SHOTS_ONE_SCENE", "shots", "Các cảnh có người đang cùng một bối cảnh; đặt chúng ở ít nhất hai bối cảnh khác nhau."));
  }
}

/** IMG-7: no two shots of a script carry the same `prompt_en` (compared in lower case with whitespace collapsed). */
function validateDistinctPrompts(shots: unknown[], issues: AiIssue[]): void {
  const byPrompt = new Map<string, string[]>();
  shots.forEach((shot, index) => {
    if (!isPlainObject(shot) || !isText(shot.prompt_en)) return;
    const key = shot.prompt_en.trim().replace(/\s+/g, " ").toLowerCase();
    const label = Number.isInteger(shot.shot_no) ? String(shot.shot_no) : String(index + 1);
    byPrompt.set(key, [...(byPrompt.get(key) ?? []), label]);
  });
  for (const labels of byPrompt.values()) {
    if (labels.length < 2) continue;
    issues.push(issue("PROMPT_DUPLICATE", "shots", `Các cảnh ${labels.join(", ")} có prompt_en giống hệt nhau; mỗi cảnh phải có prompt riêng (góc máy, tư thế, nơi chụp khác nhau).`));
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
      validateShot(shot, index, flowMode, context.scale_anchor === true, context.candidate_scene_ids, issues);
    });
    // A full set lists every shot of the set (the workflow always sends `expected_shots`); a partial redo lists fewer.
    validateDistinctPrompts(payload.shots, issues);
    validateSceneSpread(payload, expected.length >= (context.images_per_set ?? DEFAULT_IMAGES_PER_SET), issues);
  }

  moneyIssues(payload, "", issues);
  return issues;
}
