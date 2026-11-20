import { containsMoney } from "../product-info.js";

/** A problem found in an AI output; `path` points at the offending field, e.g. `selling_points[1]`. */
export interface AiIssue {
  code: string;
  path: string;
  message_vi: string;
  action_vi: string;
}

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
const RETRY_ACTION_VI = "Gọi lại AI một lần kèm danh sách lỗi này (xem docs/contracts/ai_calls.md).";

function issue(code: string, path: string, message_vi: string, action_vi: string = RETRY_ACTION_VI): AiIssue {
  return { code, path, message_vi, action_vi };
}

const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function textList(value: unknown, min: number, max: number): value is string[] {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(isText);
}

/** Walks every string of the payload and reports money found in it. */
function moneyIssues(value: unknown, path: string, out: AiIssue[]): void {
  if (typeof value === "string") {
    if (containsMoney(value)) {
      out.push(issue("MONEY_IN_TEXT", path, `Trường ${path} chứa số tiền hoặc ký hiệu tiền tệ.`, "Bỏ mọi con số tiền khỏi nội dung; giá chỉ do Bắp Đại Ca đặt trong product_info.txt."));
    }
  } else if (Array.isArray(value)) {
    value.forEach((item, index) => {
      moneyIssues(item, `${path}[${index}]`, out);
    });
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      moneyIssues(item, path === "" ? key : `${path}.${key}`, out);
    }
  }
}

/** Checks an AI "brief" (docs/contracts/ai_calls.md, section 1). Returns every problem; an empty list means valid. */
export function validateBrief(payload: unknown, context: BriefContext = {}): AiIssue[] {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return [issue("PAYLOAD_NOT_OBJECT", "", "Kết quả AI không phải một đối tượng JSON.")];
  }
  const brief = payload as Record<string, unknown>;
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

  moneyIssues(brief, "", issues);
  return issues;
}
