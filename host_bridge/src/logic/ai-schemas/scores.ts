import { type AiIssue, expectedNumbers, isPlainObject, isText, issue, numbersMatch } from "./common.js";

export interface ScoresContext {
  /** Explicit image numbers expected (e.g. `[2, 4]` for partial redo); defaults to `1..images_per_set`. */
  expected_shots?: readonly number[];
  /** Images per set when `expected_shots` is omitted; defaults to 6. */
  images_per_set?: number;
}

function validateScoreItem(item: unknown, index: number, issues: AiIssue[]): void {
  const basePath = `images[${index}]`;
  if (!isPlainObject(item)) {
    issues.push(issue("IMAGE_SCORE_INVALID", basePath, `${basePath} phải là một đối tượng JSON.`));
    return;
  }
  if (typeof item.pass !== "boolean") {
    issues.push(issue("PASS_INVALID", `${basePath}.pass`, "pass phải là true hoặc false."));
  }
  if (!Array.isArray(item.issues) || !item.issues.every(isText)) {
    issues.push(issue("ISSUES_INVALID", `${basePath}.issues`, "issues phải là danh sách các chuỗi mô tả lỗi không rỗng (có thể rỗng [])."));
  }
  if (typeof item.confidence !== "number" || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) {
    issues.push(issue("CONFIDENCE_OUT_OF_RANGE", `${basePath}.confidence`, "confidence phải là số trong khoảng từ 0 đến 1."));
  }
}

/** Checks an AI "scores" output (docs/contracts/ai_calls.md, section 3). Returns every problem; an empty list means valid. */
export function validateScores(payload: unknown, context: ScoresContext = {}): AiIssue[] {
  if (!isPlainObject(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  const issues: AiIssue[] = [];
  const expected = expectedNumbers(context.expected_shots, context.images_per_set);

  if (!Array.isArray(payload.images)) {
    issues.push(issue("IMAGES_MISMATCH", "images", `images phải là danh sách điểm cho đúng các ảnh (${expected.join(", ")}).`));
  } else {
    const imageNos = payload.images.map((item) => (isPlainObject(item) ? item.image_no : undefined));
    if (!numbersMatch(imageNos, expected)) {
      issues.push(issue("IMAGES_MISMATCH", "images", `Danh sách image_no không khớp hoặc bị trùng với các ảnh cần chấm (${expected.join(", ")}).`));
    }
    payload.images.forEach((item, index) => {
      validateScoreItem(item, index, issues);
    });
  }

  return issues;
}
