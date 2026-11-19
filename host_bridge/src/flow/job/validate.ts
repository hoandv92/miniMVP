import { extname } from "node:path";
import { DataArea, isValidSku, PathGuardError, resolveSkuPath } from "../../files/paths.js";

/** Limits from the Flow spec (appendix B, section 3.1). */
export const MAX_REFERENCE_IMAGES = 10;
export const MAX_PROMPT_LENGTH = 480;
export const MIN_IMAGES_PER_SHOT = 1;
export const MAX_IMAGES_PER_SHOT = 4;

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const SAFE_SHOT_ID = /^[A-Za-z0-9_-]{1,40}$/;
const SKU_FOLDER_ROOT = DataArea.Sku;
const IMAGES_FOLDER = "02_images";
const ROUND_FOLDER_PREFIX = "round_";

export interface FlowShotInput {
  shotId: string;
  promptText: string;
  /** Paths relative to the SKU folder, never absolute (docs/contracts/host_bridge_api.md). */
  referenceImages: string[];
  aspectRatio?: string;
  imagesPerShot?: number;
}

export interface FlowJobInput {
  jobId: string;
  sku: string;
  round: number;
  projectKey: string;
  defaults: { aspectRatio?: string; imagesPerShot?: number; model?: string; sendIntervalMs?: number; projectSwitchRestMs?: number; restartBrowserOnProjectSwitch?: boolean };
  shots: FlowShotInput[];
}

export interface JobIssue {
  code: string;
  message_vi: string;
  action_vi: string;
}

export interface ValidatedShot {
  shotId: string;
  referencePaths: string[];
}

export interface JobValidation {
  /** Problems that reject the whole job. */
  jobIssues: JobIssue[];
  /** Problems that fail one shot before anything reaches Flow, keyed by shotId. */
  shotIssues: Record<string, JobIssue[]>;
  shots: ValidatedShot[];
  outputDir: string | null;
}

export interface ValidateContext {
  dataRoot: string;
  /** Absolute path → exists. Injected so the validator stays pure. */
  fileExists: (absolutePath: string) => boolean;
  skuPattern?: RegExp;
}

const issue = (code: string, message_vi: string, action_vi: string): JobIssue => ({ code, message_vi, action_vi });

function validateJobLevel(job: FlowJobInput, skuPattern: RegExp | undefined): JobIssue[] {
  const issues: JobIssue[] = [];
  if (!isValidSku(job.sku, skuPattern)) {
    issues.push(issue("SKU_INVALID", `SKU ${JSON.stringify(job.sku)} không đúng mẫu.`, "Sửa SKU cho khớp mẫu đang dùng (ví dụ A0123) rồi gửi lại job."));
  }
  if (!Number.isInteger(job.round) || job.round < 1) {
    issues.push(issue("ROUND_INVALID", `Vòng ảnh ${JSON.stringify(job.round)} không hợp lệ.`, "Gửi vòng ảnh là số nguyên từ 1 trở lên."));
  }
  if (!Array.isArray(job.shots) || job.shots.length === 0) {
    issues.push(issue("JOB_EMPTY", "Job không có cảnh nào để chạy.", "Thêm ít nhất một cảnh vào job rồi gửi lại."));
    return issues;
  }
  const seen = new Set<string>();
  for (const shot of job.shots) {
    if (!SAFE_SHOT_ID.test(String(shot.shotId))) {
      issues.push(issue("SHOT_ID_INVALID", `Mã cảnh ${JSON.stringify(shot.shotId)} không hợp lệ.`, "Mã cảnh chỉ gồm chữ, số, gạch dưới hoặc gạch nối, tối đa 40 ký tự."));
    }
    if (seen.has(shot.shotId)) {
      issues.push(issue("SHOT_ID_DUPLICATE", `Mã cảnh ${JSON.stringify(shot.shotId)} xuất hiện hai lần trong job.`, "Mỗi cảnh phải có mã riêng; sửa rồi gửi lại cả job."));
    }
    seen.add(shot.shotId);
  }
  return issues;
}

function validateShot(job: FlowJobInput, shot: FlowShotInput, context: ValidateContext): { issues: JobIssue[]; paths: string[] } {
  const issues: JobIssue[] = [];
  const paths: string[] = [];
  const prompt = typeof shot.promptText === "string" ? shot.promptText : "";

  if (prompt.trim() === "") {
    issues.push(issue("PROMPT_EMPTY", `Cảnh ${shot.shotId} không có prompt.`, "Điền prompt cho cảnh này rồi tạo lại job."));
  } else if (prompt.length > MAX_PROMPT_LENGTH) {
    issues.push(issue("PROMPT_TOO_LONG", `Prompt của cảnh ${shot.shotId} dài ${prompt.length} ký tự, quá giới hạn ${MAX_PROMPT_LENGTH}.`, "Rút gọn prompt rồi tạo lại job."));
  } else if (/[\r\n]/.test(prompt)) {
    issues.push(issue("PROMPT_MULTILINE", `Prompt của cảnh ${shot.shotId} có nhiều dòng, Flow cần đúng một dòng.`, "Gộp prompt thành một dòng rồi tạo lại job."));
  }

  const perShot = shot.imagesPerShot ?? job.defaults?.imagesPerShot ?? MIN_IMAGES_PER_SHOT;
  if (!Number.isInteger(perShot) || perShot < MIN_IMAGES_PER_SHOT || perShot > MAX_IMAGES_PER_SHOT) {
    issues.push(issue("IMAGES_PER_SHOT_INVALID", `Số ảnh mỗi cảnh ${JSON.stringify(perShot)} của cảnh ${shot.shotId} ngoài khoảng ${MIN_IMAGES_PER_SHOT}–${MAX_IMAGES_PER_SHOT}.`, "Đổi số ảnh mỗi cảnh về từ 1 đến 4."));
  }

  const references = Array.isArray(shot.referenceImages) ? shot.referenceImages : [];
  if (references.length > MAX_REFERENCE_IMAGES) {
    issues.push(issue("TOO_MANY_REFERENCES", `Cảnh ${shot.shotId} có ${references.length} ảnh tham chiếu, tối đa ${MAX_REFERENCE_IMAGES}.`, "Bớt ảnh tham chiếu của cảnh này."));
    return { issues, paths };
  }

  for (const relative of references) {
    let absolute: string;
    try {
      absolute = resolveSkuPath(context.dataRoot, job.sku, String(relative), { skuPattern: context.skuPattern });
    } catch (error) {
      if (error instanceof PathGuardError) {
        issues.push(issue("REFERENCE_PATH_INVALID", `Ảnh tham chiếu ${JSON.stringify(relative)} của cảnh ${shot.shotId} bị từ chối: ${error.message_vi}`, error.action_vi));
        continue;
      }
      throw error;
    }
    // Path safety is decided first; the extension check only sees paths already inside the SKU folder.
    if (!IMAGE_EXTENSIONS.has(extname(absolute).toLowerCase())) {
      issues.push(issue("REFERENCE_NOT_IMAGE", `Ảnh tham chiếu ${JSON.stringify(relative)} của cảnh ${shot.shotId} không phải file ảnh (.jpg, .png, .webp).`, "Chỉ dùng file ảnh làm ảnh tham chiếu."));
      continue;
    }
    if (!context.fileExists(absolute)) {
      issues.push(issue("REFERENCE_MISSING", `Không thấy ảnh tham chiếu ${JSON.stringify(relative)} của cảnh ${shot.shotId} trong thư mục SKU.`, "Chép ảnh vào đúng thư mục SKU hoặc sửa đường dẫn, rồi tạo lại job. Chưa có gì được gửi sang Flow."));
      continue;
    }
    paths.push(absolute);
  }
  return { issues, paths };
}

/** Checks a job before anything touches Flow (spec 6.1). Pure: file existence comes from the context. */
export function validateJob(job: FlowJobInput, context: ValidateContext): JobValidation {
  const jobIssues = validateJobLevel(job, context.skuPattern);
  const result: JobValidation = { jobIssues, shotIssues: {}, shots: [], outputDir: null };
  if (jobIssues.length > 0) {
    return result;
  }
  result.outputDir = resolveSkuPath(context.dataRoot, job.sku, `${IMAGES_FOLDER}/${ROUND_FOLDER_PREFIX}${job.round}`, {
    area: SKU_FOLDER_ROOT,
    skuPattern: context.skuPattern,
  });
  for (const shot of job.shots) {
    const { issues, paths } = validateShot(job, shot, context);
    if (issues.length > 0) {
      result.shotIssues[shot.shotId] = issues;
    }
    result.shots.push({ shotId: shot.shotId, referencePaths: paths });
  }
  return result;
}
