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
export const SELLING_POINTS_MAX = 12;
export const REFERENCE_IMAGES_MIN = 2;
export const REFERENCE_IMAGES_MAX = 3;
export const ANALYSIS_IMAGES_MIN = 2;
export const ANALYSIS_IMAGES_MAX = 6;
export const IMAGE_FACTS_MAX = 20;
export const IMAGE_FACT_MAX_LENGTH = 120;
/** Brief field naming the supplier photo (a person or hand using the product) that Flow copies the size-to-body scale from (spec ANC). */
export const SCALE_ANCHOR_FIELD = "scale_anchor_image";
/** Brief field: the product's real size next to a body is what sells it and is easy to draw wrong, so Flow uses the small-product model (spec FMS). */
export const SIZE_SENSITIVE_FIELD = "size_sensitive";
const ANCHOR_IMAGE_EXTENSION = /\.(?:jpe?g|png|webp)$/iu;

/**
 * Wording an image fact must not carry (INT-5): promises, promotions, delivery, links and phone numbers. Money is caught by `moneyIssues`.
 * `bs` is a backslash built from its code point so the patterns survive any tool that rewrites escapes.
 */
const bs = String.fromCharCode(92);
const FORBIDDEN_FACT_PATTERNS: readonly RegExp[] = [
  /%|％/u,
  new RegExp("(?:https?:|www" + bs + ".)", "iu"),
  new RegExp("[" + bs + "p{L}" + bs + "p{N}-]+" + bs + ".(?:com|net|org|vn|kh|info|shop|store|me|co)(?![" + bs + "p{L}])", "iu"),
  new RegExp("(?<![" + bs + "d.,])(?:" + bs + "+" + bs + "d{2,3}|0)[" + bs + "s.-]?" + bs + "d{2,3}[" + bs + "s.-]?" + bs + "d{3}[" + bs + "s.-]?" + bs + "d{3,4}(?!" + bs + "d)", "u"),
  new RegExp(bs + "d{9,}", "u"),
  /bảo hành|đổi trả|hoàn tiền|giao hàng|khuyến mãi|giảm giá|miễn phí|freeship|cam kết/iu,
];
const APPROXIMATE_FACT = /khoảng|tương đương|xấp xỉ|gần như|ước chừng/iu;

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

  issues.push(...imageFactIssues(brief, context));
  issues.push(...analysisImageIssues(brief, context));
  issues.push(...scaleAnchorIssues(brief, context));
  issues.push(...sizeSensitiveIssues(brief));

  // reference_images, image_fact_sources and analysis_images are real file names, checked against 00_source above and never shown in a post;
  // a name such as "描述图_04.jpeg_dd0c2f20_2K.png" would read as money ("2K"), so only the text fields are checked (H0414, 2026-12-04).
  const { reference_images: _files, image_fact_sources: _factFiles, analysis_images: _analysisFiles, [SCALE_ANCHOR_FIELD]: _anchorFile, ...textFields } = brief;
  moneyIssues(textFields, "", issues);
  return issues;
}

/** `size_sensitive` (FMS-1): optional; missing (an older brief) means no. When present it is a boolean. */
function sizeSensitiveIssues(brief: Record<string, unknown>): AiIssue[] {
  if (!(SIZE_SENSITIVE_FIELD in brief) || typeof brief[SIZE_SENSITIVE_FIELD] === "boolean") return [];
  return [issue("SIZE_SENSITIVE_INVALID", SIZE_SENSITIVE_FIELD, `${SIZE_SENSITIVE_FIELD} phải là true hoặc false.`, "Ghi size_sensitive: yes hoặc size_sensitive: no.")];
}

/**
 * `scale_anchor_image` (ANC-1): optional. Missing (an older brief) or "" means the product has no photo with a person; otherwise one
 * image file of `00_source`. It is a real file name, never shown in a post, so it is not read as money.
 */
function scaleAnchorIssues(brief: Record<string, unknown>, context: BriefContext): AiIssue[] {
  if (!(SCALE_ANCHOR_FIELD in brief)) return [];
  const anchor = brief[SCALE_ANCHOR_FIELD];
  const invalid = (detail: string): AiIssue[] => [
    issue("SCALE_ANCHOR_INVALID", SCALE_ANCHOR_FIELD, `${SCALE_ANCHOR_FIELD} ${detail}`, "Để trống nếu không có ảnh có người dùng sản phẩm, hoặc chọn một ảnh có trong danh sách file nguồn đã gửi cho AI."),
  ];
  if (typeof anchor !== "string") return invalid("phải là chữ (có thể rỗng).");
  if (anchor === "") return [];
  if (!ANCHOR_IMAGE_EXTENSION.test(anchor)) return invalid(`"${anchor}" không phải file ảnh .jpg, .jpeg, .png hoặc .webp.`);
  if (context.source_files && !context.source_files.includes(anchor)) return invalid(`"${anchor}" không có trong 00_source.`);
  return [];
}

/** `image_facts` (INT-5): optional list of short technical-spec sentences read from the photos; `image_fact_sources` names the photo of each one. */
function imageFactIssues(brief: Record<string, unknown>, context: BriefContext): AiIssue[] {
  const issues: AiIssue[] = [];
  const facts = brief.image_facts;
  if (facts === undefined) {
    return issues;
  }
  if (!Array.isArray(facts) || facts.length > IMAGE_FACTS_MAX || !facts.every((fact) => isText(fact) && fact.length <= IMAGE_FACT_MAX_LENGTH)) {
    issues.push(issue("IMAGE_FACT_INVALID", "image_facts", `image_facts phải là danh sách tối đa ${IMAGE_FACTS_MAX} câu chữ không rỗng, mỗi câu tối đa ${IMAGE_FACT_MAX_LENGTH} ký tự.`));
    return issues;
  }
  facts.forEach((fact: string, index) => {
    if (FORBIDDEN_FACT_PATTERNS.some((pattern) => pattern.test(fact))) {
      issues.push(
        issue("IMAGE_FACT_FORBIDDEN", `image_facts[${index}]`, `image_facts[${index}] có chữ không được ghi: giá, khuyến mãi, phần trăm, bảo hành, đổi trả, giao hàng, link hoặc số điện thoại.`, "Chỉ ghi thông số kỹ thuật đọc được trên ảnh (kích thước, cân nặng, pin, kết nối, chất liệu...)."),
      );
    }
    if (APPROXIMATE_FACT.test(fact)) {
      issues.push(issue("IMAGE_FACT_APPROXIMATE", `image_facts[${index}]`, `image_facts[${index}] có chữ ước lượng ("khoảng", "tương đương", "xấp xỉ").`, "Ghi đúng con số như trên ảnh, không làm tròn và không ước lượng."));
    }
  });
  const sources = brief.image_fact_sources;
  if (sources !== undefined) {
    const sameLength = Array.isArray(sources) && sources.length === facts.length;
    if (!sameLength || !sources.every(isText)) {
      issues.push(issue("IMAGE_FACT_INVALID", "image_fact_sources", "image_fact_sources phải có đúng một tên ảnh cho mỗi câu của image_facts, cùng thứ tự."));
    } else if (context.source_files) {
      sources.forEach((file: string, index) => {
        if (!context.source_files?.includes(file)) {
          issues.push(issue("IMAGE_FACT_INVALID", `image_fact_sources[${index}]`, `Ảnh "${file}" không có trong 00_source.`, "Chỉ ghi ảnh có trong danh sách file nguồn đã gửi cho AI."));
        }
      });
    }
  }
  return issues;
}

/** `analysis_images` (INT-2): the 2-6 photos the AI used to understand the product; every reference image is one of them. */
function analysisImageIssues(brief: Record<string, unknown>, context: BriefContext): AiIssue[] {
  const files = brief.analysis_images;
  if (files === undefined) {
    return [];
  }
  const references = Array.isArray(brief.reference_images) ? brief.reference_images : [];
  const valid =
    textList(files, ANALYSIS_IMAGES_MIN, ANALYSIS_IMAGES_MAX) &&
    new Set(files).size === files.length &&
    references.every((file) => files.includes(file as string)) &&
    (context.source_files === undefined || files.every((file) => context.source_files?.includes(file)));
  return valid ? [] : [issue("ANALYSIS_IMAGES_INVALID", "analysis_images", `analysis_images phải có ${ANALYSIS_IMAGES_MIN}–${ANALYSIS_IMAGES_MAX} ảnh khác nhau có trong 00_source và gồm mọi ảnh của reference_images.`)];
}
