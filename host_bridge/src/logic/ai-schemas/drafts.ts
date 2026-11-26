import { normaliseOpening } from "../opening.js";
import { POST_TYPES, POST_TYPES_PER_ROUND } from "../post-types.js";
import { type AiIssue, isPlainObject, isText, issue } from "./common.js";

export interface DraftsContext {
  /** Types picked by `/logic/pick-post-types` for this round; checked when provided. */
  allowed_types?: readonly string[];
}

const LINE_BREAK = /\r?\n/u;
/** A sentence ends at a run of . ! ? … followed by whitespace or the end of the line. */
const SENTENCE_END = /[.!?…]+(?=\s|$)/u;

/** The first non-empty line of the text, and its first sentence. */
function openingCandidates(text: string): string[] {
  const firstLine = text.split(LINE_BREAK).map((line) => line.trim()).find((line) => line !== "") ?? "";
  const end = SENTENCE_END.exec(firstLine);
  const firstSentence = end ? firstLine.slice(0, end.index + end[0].length) : firstLine;
  return [firstLine, firstSentence].map(normaliseOpening);
}

function validateDraft(draft: unknown, index: number, allowed: readonly string[] | undefined, issues: AiIssue[]): void {
  const basePath = `drafts[${index}]`;
  if (!isPlainObject(draft)) {
    issues.push(issue("DRAFT_INVALID", basePath, `${basePath} phải là một đối tượng JSON.`));
    return;
  }
  if (typeof draft.type !== "string" || !(POST_TYPES as readonly string[]).includes(draft.type)) {
    issues.push(issue("DRAFT_TYPE_INVALID", `${basePath}.type`, `type phải là một trong ${POST_TYPES.join(", ")}.`));
  } else if (allowed && !allowed.includes(draft.type)) {
    issues.push(issue("DRAFT_TYPE_NOT_ALLOWED", `${basePath}.type`, `Kiểu bài "${draft.type}" không được chọn cho vòng này (${allowed.join(", ")}).`));
  }
  if (!isText(draft.text_vi)) {
    issues.push(issue("DRAFT_TEXT_INVALID", `${basePath}.text_vi`, "text_vi phải là chữ không rỗng."));
  }
  const opening = typeof draft.opening_line === "string" ? normaliseOpening(draft.opening_line) : "";
  if (opening === "") {
    issues.push(issue("OPENING_LINE_INVALID", `${basePath}.opening_line`, "opening_line phải là câu mở đầu có chữ, không rỗng."));
  } else if (isText(draft.text_vi) && !openingCandidates(draft.text_vi).includes(opening)) {
    issues.push(issue("OPENING_LINE_MISMATCH", `${basePath}.opening_line`, "opening_line phải đúng là câu đầu (hoặc dòng đầu) của text_vi."));
  }
}

/** Checks an AI "drafts" output (docs/contracts/ai_calls.md, section 4). Money and numbers are checked later by `/logic/check-post`. */
export function validateDrafts(payload: unknown, context: DraftsContext = {}): AiIssue[] {
  if (!isPlainObject(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  if (!Array.isArray(payload.drafts) || payload.drafts.length !== POST_TYPES_PER_ROUND) {
    return [issue("DRAFTS_COUNT", "drafts", `drafts phải là danh sách đúng ${POST_TYPES_PER_ROUND} bài.`)];
  }
  const issues: AiIssue[] = [];
  payload.drafts.forEach((draft, index) => {
    validateDraft(draft, index, context.allowed_types, issues);
  });
  const types = payload.drafts.map((draft) => (isPlainObject(draft) ? draft.type : undefined)).filter((type) => typeof type === "string");
  if (new Set(types).size !== types.length) {
    issues.push(issue("DRAFT_TYPE_DUPLICATE", "drafts", `${POST_TYPES_PER_ROUND} bài phải thuộc ${POST_TYPES_PER_ROUND} kiểu bài khác nhau.`));
  }
  return issues;
}
