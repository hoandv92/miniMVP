import { type AiIssue, isPlainObject, isText, issue, moneyIssues } from "./common.js";

export type { AiIssue } from "./common.js";

export interface BriefContext {
  /** Files of `00_source`, relative with `/`; every `reference_images` entry must be one of them. */
  source_files?: readonly string[];
  /** Allowed `category` values (from sop/scenes_seed.csv); not checked when absent. */
  categories?: readonly string[];
}

export const GENDERS = ["all", "male", "female"] as const;
export const NAME_MAX_LENGTH = 60;
export const AGE_FLOOR = 13;
export const AGE_CEILING = 65;
export const SELLING_POINTS_MIN = 3;
export const SELLING_POINTS_MAX = 5;
export const REFERENCE_IMAGES_MIN = 2;
export const REFERENCE_IMAGES_MAX = 3;

function textList(value: unknown, min: number, max: number): value is string[] {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(isText);
}

/** Checks an AI "brief" (docs/contracts/ai_calls.md, section 1). Returns every problem; an empty list means valid. */
export function validateBrief(payload: unknown, context: BriefContext = {}): AiIssue[] {
  if (!isPlainObject(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  const brief = payload;
  const issues: AiIssue[] = [];

  if (!isText(brief.name) || brief.name.length > NAME_MAX_LENGTH) {
    issues.push(issue("NAME_INVALID", "name", `name phải là chữ không rỗng, tối đa ${NAME_MAX_LENGTH} ký tự.`));
  }
  if (!isText(brief.category)) {
    issues.push(issue("CATEGORY_INVALID", "category", "category phải là chữ không rỗng."));
  } else if (context.categories && !context.categories.includes(brief.category)) {
    issues.push(issue("CATEGORY_UNKNOWN", "category", `category "${brief.category}" không nằm trong danh sách ngành (${context.categories.join(", ")}).`));
  }
  if (!textList(brief.colors, 1, Number.MAX_SAFE_INTEGER)) {
    issues.push(issue("COLORS_INVALID", "colors", "colors phải là danh sách ít nhất một màu (chữ không rỗng)."));
  }
  if (!Array.isArray(brief.sizes) || !brief.sizes.every(isText)) {
    issues.push(issue("SIZES_INVALID", "sizes", "sizes phải là danh sách chữ (có thể rỗng)."));
  }
  if (!(GENDERS as readonly unknown[]).includes(brief.gender)) {
    issues.push(issue("GENDER_INVALID", "gender", `gender phải là một trong ${GENDERS.join(", ")}.`));
  }
  const { age_min: ageMin, age_max: ageMax } = brief;
  const agesOk =
    Number.isInteger(ageMin) && Number.isInteger(ageMax) && (ageMin as number) >= AGE_FLOOR && (ageMax as number) <= AGE_CEILING && (ageMin as number) < (ageMax as number);
  if (!agesOk) {
    issues.push(issue("AGE_INVALID", "age_min", `age_min và age_max phải là số nguyên trong khoảng ${AGE_FLOOR}–${AGE_CEILING} và age_min < age_max.`));
  }
  if (!textList(brief.selling_points, SELLING_POINTS_MIN, SELLING_POINTS_MAX)) {
    issues.push(issue("SELLING_POINTS_INVALID", "selling_points", `selling_points phải có ${SELLING_POINTS_MIN}–${SELLING_POINTS_MAX} câu ngắn (chữ không rỗng).`));
  }
  if (typeof brief.material !== "string") {
    issues.push(issue("MATERIAL_INVALID", "material", "material phải là chữ."));
  }
  if (typeof brief.shape !== "string") {
    issues.push(issue("SHAPE_INVALID", "shape", "shape phải là chữ."));
  }
  if (!Array.isArray(brief.fragile_details) || !brief.fragile_details.every(isText)) {
    issues.push(issue("FRAGILE_DETAILS_INVALID", "fragile_details", "fragile_details phải là danh sách chữ (có thể rỗng)."));
  }

  const references = brief.reference_images;
  if (!textList(references, REFERENCE_IMAGES_MIN, REFERENCE_IMAGES_MAX) || new Set(references).size !== references.length) {
    issues.push(issue("REFERENCE_IMAGES_INVALID", "reference_images", `reference_images phải có ${REFERENCE_IMAGES_MIN}–${REFERENCE_IMAGES_MAX} đường dẫn khác nhau.`));
  } else if (context.source_files) {
    references.forEach((file, index) => {
      if (!context.source_files?.includes(file)) {
        issues.push(issue("REFERENCE_IMAGE_MISSING", `reference_images[${index}]`, `Ảnh "${file}" không có trong ${"00_source"}.`, "Chỉ chọn ảnh có trong danh sách file nguồn đã gửi cho AI."));
      }
    });
  }

  // reference_images are real file names, checked against 00_source above and never shown in a post; a name such as
  // "描述图_04.jpeg_dd0c2f20_2K.png" would read as money ("2K"), so only the text fields are checked (H0414, 2026-12-04).
  const { reference_images: _files, ...textFields } = brief;
  moneyIssues(textFields, "", issues);
  return issues;
}
