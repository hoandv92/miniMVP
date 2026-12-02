import type { LogicIssue } from "./issue.js";

const SEGMENT_SEPARATOR = /[;\n]/;
const NUMBER_SEPARATOR = /[,\s]+/;
/** The words "ảnh" / "hình" (optionally followed by "số") in front of the numbers before the colon. */
const IMAGE_LABEL = /(?:ảnh|hình)\s*(?:số\s*)?/giu;
/** "2 và 4" / "2 & 4" before the colon mean "2, 4". */
const NUMBER_JOINER = /\s+(?:và|&)\s+/giu;
const FIRST_IMAGE_NO = 1;
const FEEDBACK_EXAMPLE = "2,4: tay méo; 4: sai màu nắp";

export interface FeedbackItem {
  image_no: number;
  note: string;
}

export interface FeedbackResult {
  items: FeedbackItem[];
  redo: number[];
  errors: LogicIssue[];
}

function issue(code: string, message_vi: string): LogicIssue {
  return { code, message_vi, action_vi: `Gõ lại góp ý theo dạng "${FEEDBACK_EXAMPLE}" (số ảnh, dấu hai chấm, lời chê; nhiều ý cách nhau bằng dấu chấm phẩy).` };
}

/** "Ảnh 3, 5, 6 ..." / "ảnh 2 và 4 ...": the numbers written right after the word "ảnh" (or "hình"). */
const NAMED_IMAGES = /(?:ảnh|hình)\s*(?:số\s*)?(\d+(?:\s*(?:,|và|&)\s*\d+)*)/giu;

/** A sentence without "N:" is read as plain feedback: the images it names, or every image when it names none. */
function parsePlainSentence(segment: string, imageCount: number): { items: FeedbackItem[]; errors: LogicIssue[] } {
  const named = new Set<number>();
  for (const match of segment.matchAll(NAMED_IMAGES)) {
    for (const digits of (match[1] ?? "").match(/\d+/g) ?? []) {
      named.add(Number(digits));
    }
  }
  const outside = [...named].filter((value) => value < FIRST_IMAGE_NO || value > imageCount);
  if (outside.length > 0) {
    return { items: [], errors: [issue("IMAGE_NO_OUT_OF_RANGE", `Ảnh số ${outside[0]} không có: bộ ảnh chỉ có ảnh ${FIRST_IMAGE_NO} đến ${imageCount}.`)] };
  }
  const targets = named.size > 0 ? [...named].sort((x, y) => x - y) : Array.from({ length: imageCount }, (_, index) => FIRST_IMAGE_NO + index);
  return { items: targets.map((image_no) => ({ image_no, note: segment })), errors: [] };
}

function parseSegment(segment: string, imageCount: number): { items: FeedbackItem[]; errors: LogicIssue[] } {
  const colon = segment.indexOf(":");
  if (colon < 0) {
    return parsePlainSentence(segment, imageCount);
  }
  const note = segment.slice(colon + 1).trim();
  // "Ảnh 1:", "hình số 2 và 4:" are the natural way to write the numbers: drop the label words, keep the numbers.
  const numberPart = segment.slice(0, colon).replace(IMAGE_LABEL, " ").replace(NUMBER_JOINER, ",");
  const tokens = numberPart.trim().split(NUMBER_SEPARATOR).filter((token) => token !== "");
  const errors: LogicIssue[] = [];
  const numbers: number[] = [];
  if (tokens.length === 0) {
    errors.push(issue("IMAGE_NO_INVALID", `Ý "${segment}" chưa ghi số ảnh.`));
  }
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      errors.push(issue("IMAGE_NO_INVALID", `"${token}" không phải số ảnh.`));
      continue;
    }
    const value = Number(token);
    if (value < FIRST_IMAGE_NO || value > imageCount) {
      errors.push(issue("IMAGE_NO_OUT_OF_RANGE", `Ảnh số ${value} không có: bộ ảnh chỉ có ảnh ${FIRST_IMAGE_NO} đến ${imageCount}.`));
      continue;
    }
    numbers.push(value);
  }
  if (note === "") {
    errors.push(issue("NOTE_EMPTY", `Ý "${segment}" chưa ghi lời chê sau dấu hai chấm.`));
  }
  return { items: errors.length === 0 ? numbers.map((image_no) => ({ image_no, note })) : [], errors };
}

/** Parses "2,4: tay méo; 4: sai màu nắp". Any error means no items and no redo list: the caller asks again. */
export function parseFeedback(text: string, imageCount: number): FeedbackResult {
  const segments = text.split(SEGMENT_SEPARATOR).map((part) => part.trim()).filter((part) => part !== "");
  if (segments.length === 0) {
    return { items: [], redo: [], errors: [issue("FEEDBACK_EMPTY", "Góp ý đang trống.")] };
  }
  const items: FeedbackItem[] = [];
  const errors: LogicIssue[] = [];
  for (const segment of segments) {
    const parsed = parseSegment(segment, imageCount);
    items.push(...parsed.items);
    errors.push(...parsed.errors);
  }
  if (errors.length > 0) {
    return { items: [], redo: [], errors };
  }
  const redo = [...new Set(items.map((item) => item.image_no))].sort((a, b) => a - b);
  return { items, redo, errors };
}
