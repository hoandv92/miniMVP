import { extname, isAbsolute, relative, sep } from "node:path";
import { DataArea, isValidSku, PathErrorCode, PathGuardError, resolveSkuPath } from "../../files/paths.js";
import { FIRST_VERSION, IMAGES_DIR, imageRoundDir, isValidVersion, MAX_VERSION } from "../../files/versions.js";
import { AgentPromptError, buildAgentBatchPrompt, MAX_AGENT_BATCH_SHOTS, PromptStyle, type PromptStyleValue } from "../agent/prompt.js";

/** Limits from the Flow spec (appendix B, section 3.1). */
export const MAX_REFERENCE_IMAGES = 10;
export const MAX_PROMPT_LENGTH = 850;
export const MIN_IMAGES_PER_SHOT = 1;
export const MAX_IMAGES_PER_SHOT = 4;

/**
 * FLW-7 (amend 2026-11-19): how a job talks to Flow. `agent` (default): Agent Mode, batches of JSON shot lines, one Send
 * per batch. `direct`: Direct Canvas, one Send per shot (fallback). n8n reads it from `settings.flow_mode`; a job keeps
 * its mode for its whole life (never switched on failure).
 */
export const FlowMode = { AGENT: "agent", DIRECT: "direct" } as const;
export type FlowModeValue = (typeof FlowMode)[keyof typeof FlowMode];
export const DEFAULT_FLOW_MODE: FlowModeValue = FlowMode.AGENT;
/** Shots per Agent batch (`settings.flow_agent_batch_size`): a set of 6 runs as 3 + 3. */
export const DEFAULT_AGENT_BATCH_SIZE = 3;
export const MIN_AGENT_BATCH_SIZE = 1;
export const MAX_AGENT_BATCH_SIZE = MAX_AGENT_BATCH_SHOTS;
/** The batch header asks for one image per shot ("1 image per shot, 1x"). */
export const AGENT_IMAGES_PER_SHOT = 1;
/** Placeholder header values: the per-shot check only looks at the shot line (the header is checked when batching). */
const SHOT_CHECK_HEADER = { aspectRatio: "1:1", model: "model" } as const;

const FLOW_MODES: ReadonlySet<unknown> = new Set(Object.values(FlowMode));
const PROMPT_STYLES: ReadonlySet<unknown> = new Set(Object.values(PromptStyle));

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const SAFE_SHOT_ID = /^[A-Za-z0-9_-]{1,40}$/;
const SKU_FOLDER_ROOT = DataArea.Sku;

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
  /** Image set (IMG-3, amend 2026-12-02): absent or 1 = `02_images/round_<n>`, NN >= 2 = `02_images/set_NN/round_<n>`. */
  set?: number;
  projectKey: string;
  defaults: {
    aspectRatio?: string;
    imagesPerShot?: number;
    model?: string;
    /** Model the job starts on when `model` is out of quota (spec FMS-2); absent means there is none. */
    fallbackModel?: string;
    sendIntervalMs?: number;
    projectSwitchRestMs?: number;
    restartBrowserOnProjectSwitch?: boolean;
    /** `settings.flow_mode`; absent means DEFAULT_FLOW_MODE. */
    flowMode?: FlowModeValue;
    /** `settings.flow_agent_batch_size`, 1-5; absent means DEFAULT_AGENT_BATCH_SIZE. Used in Agent mode only. */
    agentBatchSize?: number;
    /** Agent shot-line style; absent means JSON (the style proven on the real Flow). */
    promptStyle?: PromptStyleValue;
  };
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
  /** Absolute round folder the images are written to; null when the job is rejected. */
  outputDir: string | null;
  /** Absolute SKU folder (manifest paths are relative to it); null when the job is rejected. */
  skuDir: string | null;
}

export interface ValidateContext {
  dataRoot: string;
  /** Absolute path → exists. Injected so the validator stays pure. */
  fileExists: (absolutePath: string) => boolean;
  skuPattern?: RegExp;
}

const issue = (code: string, message_vi: string, action_vi: string): JobIssue => ({ code, message_vi, action_vi });

/** The job's mode (only validated values reach the runner). */
export function flowModeOf(job: FlowJobInput): FlowModeValue {
  return job.defaults?.flowMode ?? DEFAULT_FLOW_MODE;
}

export function agentBatchSizeOf(job: FlowJobInput): number {
  return job.defaults?.agentBatchSize ?? DEFAULT_AGENT_BATCH_SIZE;
}

export function promptStyleOf(job: FlowJobInput): PromptStyleValue {
  return job.defaults?.promptStyle ?? PromptStyle.JSON;
}

/** `defaults.flowMode`, `agentBatchSize`, `promptStyle`, and what Agent mode needs from the whole job. */
function validateModeLevel(job: FlowJobInput): JobIssue[] {
  const issues: JobIssue[] = [];
  const mode: unknown = job.defaults?.flowMode;
  if (mode !== undefined && !FLOW_MODES.has(mode)) {
    issues.push(
      issue(
        "FLOW_MODE_INVALID",
        `Không biết chế độ chạy Flow ${JSON.stringify(mode)}.`,
        `Đặt settings.flow_mode là "${FlowMode.AGENT}" (mặc định) hoặc "${FlowMode.DIRECT}" (dự phòng), rồi gửi lại job. Chưa có gì được gửi sang Flow.`,
      ),
    );
  }
  const size: unknown = job.defaults?.agentBatchSize;
  if (size !== undefined && (typeof size !== "number" || !Number.isInteger(size) || size < MIN_AGENT_BATCH_SIZE || size > MAX_AGENT_BATCH_SIZE)) {
    issues.push(
      issue(
        "AGENT_BATCH_SIZE_INVALID",
        `Số cảnh mỗi lô Agent ${JSON.stringify(size)} không hợp lệ.`,
        `Đặt settings.flow_agent_batch_size là số nguyên từ ${MIN_AGENT_BATCH_SIZE} đến ${MAX_AGENT_BATCH_SIZE} (mặc định ${DEFAULT_AGENT_BATCH_SIZE}: bộ 6 ảnh chạy 3 + 3), rồi gửi lại job.`,
      ),
    );
  }
  const fallbackModel: unknown = job.defaults?.fallbackModel;
  if (fallbackModel !== undefined && (typeof fallbackModel !== "string" || fallbackModel.trim() === "")) {
    issues.push(
      issue(
        "FALLBACK_MODEL_INVALID",
        `Model dự phòng ${JSON.stringify(fallbackModel)} không hợp lệ (cần tên model Flow, không rỗng).`,
        "Bỏ trường defaults.fallbackModel hoặc điền tên model đúng như menu Flow (settings.flow_model_small), rồi gửi lại job. Chưa có gì được gửi sang Flow.",
      ),
    );
  }
  const style: unknown = job.defaults?.promptStyle;
  if (style !== undefined && !PROMPT_STYLES.has(style)) {
    issues.push(
      issue(
        "PROMPT_STYLE_INVALID",
        `Kiểu viết kịch bản lô Agent ${JSON.stringify(style)} không hợp lệ.`,
        `Bỏ trường defaults.promptStyle (mặc định "${PromptStyle.JSON}") hoặc đặt "${PromptStyle.JSON}" / "${PromptStyle.TEXT}", rồi gửi lại job.`,
      ),
    );
  }
  if (issues.length > 0 || flowModeOf(job) !== FlowMode.AGENT) {
    return issues;
  }
  const model = job.defaults?.model;
  if (typeof model !== "string" || model.trim() === "") {
    issues.push(
      issue(
        "AGENT_MODEL_MISSING",
        "Job chế độ Agent không có tên model; dòng đầu của kịch bản lô Agent phải nêu model.",
        "Điền settings.flow_model (tên model đúng như menu Flow) để n8n đưa vào defaults.model, rồi gửi lại job. Chưa có gì được gửi sang Flow.",
      ),
    );
  }
  const shots = Array.isArray(job.shots) ? job.shots : [];
  const wrongCounts = [
    ...(job.defaults?.imagesPerShot !== undefined && job.defaults.imagesPerShot !== AGENT_IMAGES_PER_SHOT ? ["defaults"] : []),
    ...shots.filter((shot) => shot.imagesPerShot !== undefined && shot.imagesPerShot !== AGENT_IMAGES_PER_SHOT).map((shot) => `cảnh ${shot.shotId}`),
  ];
  if (wrongCounts.length > 0) {
    issues.push(
      issue(
        "AGENT_IMAGES_PER_SHOT_INVALID",
        `Chế độ Agent chỉ tạo ${AGENT_IMAGES_PER_SHOT} ảnh mỗi cảnh, nhưng job đặt số ảnh khác ở: ${wrongCounts.join(", ")}.`,
        `Đặt imagesPerShot = ${AGENT_IMAGES_PER_SHOT} (hoặc bỏ trường này) cho job chế độ Agent; cần nhiều ảnh cho một cảnh thì thêm cảnh. Chưa có gì được gửi sang Flow.`,
      ),
    );
  }
  return issues;
}

function validateJobLevel(job: FlowJobInput, skuPattern: RegExp | undefined): JobIssue[] {
  const issues: JobIssue[] = validateModeLevel(job);
  if (!isValidSku(job.sku, skuPattern)) {
    issues.push(issue("SKU_INVALID", `SKU ${JSON.stringify(job.sku)} không đúng mẫu.`, "Sửa SKU cho khớp mẫu đang dùng (ví dụ A0123) rồi gửi lại job."));
  }
  if (!Number.isInteger(job.round) || job.round < 1) {
    issues.push(issue("ROUND_INVALID", `Vòng ảnh ${JSON.stringify(job.round)} không hợp lệ.`, "Gửi vòng ảnh là số nguyên từ 1 trở lên."));
  }
  if (job.set !== undefined && !isValidVersion(job.set)) {
    issues.push(
      issue(
        "SET_INVALID",
        `Bộ ảnh ${JSON.stringify(job.set)} không hợp lệ.`,
        `Gửi set là số nguyên ${FIRST_VERSION}..${MAX_VERSION} (bỏ trống là bộ 01 trong 02_images), rồi tạo lại job. Chưa có gì được gửi sang Flow.`,
      ),
    );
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
  if (flowModeOf(job) === FlowMode.AGENT) {
    issues.push(...agentShotIssues(job, shot, references.length));
  }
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

/**
 * What an Agent batch line needs from one shot: a `[SHOT_ID]`-safe id, a scene without digits, brackets or `@`, a line
 * within MAX_PROMPT_LENGTH characters, at least one reference image. An empty prompt is already PROMPT_EMPTY.
 */
function agentShotIssues(job: FlowJobInput, shot: FlowShotInput, referenceCount: number): JobIssue[] {
  const issues: JobIssue[] = [];
  const prompt = typeof shot.promptText === "string" ? shot.promptText : "";
  if (prompt.trim() !== "") {
    try {
      buildAgentBatchPrompt([{ shotId: String(shot.shotId), promptText: prompt }], { ...SHOT_CHECK_HEADER, style: promptStyleOf(job) });
    } catch (error) {
      if (!(error instanceof AgentPromptError)) throw error;
      issues.push(issue(error.code, error.message_vi, error.action_vi));
    }
  }
  if (referenceCount === 0) {
    issues.push(
      issue(
        "AGENT_REFERENCE_REQUIRED",
        `Cảnh ${shot.shotId} không có ảnh tham chiếu; lô Agent cần ít nhất một ảnh sản phẩm để giữ đúng sản phẩm.`,
        "Thêm ảnh tham chiếu (trong thư mục SKU) cho cảnh này rồi tạo lại job. Chưa có gì được gửi sang Flow.",
      ),
    );
  }
  return issues;
}

/** Checks a job before anything touches Flow (spec 6.1). Pure: file existence comes from the context. */
export function validateJob(job: FlowJobInput, context: ValidateContext): JobValidation {
  const jobIssues = validateJobLevel(job, context.skuPattern);
  const result: JobValidation = { jobIssues, shotIssues: {}, shots: [], outputDir: null, skuDir: null };
  if (jobIssues.length > 0) {
    return result;
  }
  const options = { area: SKU_FOLDER_ROOT, skuPattern: context.skuPattern };
  const outputDir = resolveSkuPath(context.dataRoot, job.sku, imageRoundDir(job.set ?? FIRST_VERSION, job.round), options);
  // Defence in depth: images are only ever written inside the SKU's images area.
  const imagesRoot = resolveSkuPath(context.dataRoot, job.sku, IMAGES_DIR, options);
  const inside = relative(imagesRoot, outputDir);
  if (inside === "" || inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside)) {
    throw new PathGuardError(PathErrorCode.PathInvalid, `Thư mục ảnh của job nằm ngoài ${IMAGES_DIR} của SKU ${job.sku}.`, "Báo MeoHuHong; không có gì được gửi sang Flow.");
  }
  result.outputDir = outputDir;
  result.skuDir = resolveSkuPath(context.dataRoot, job.sku, "", options);
  for (const shot of job.shots) {
    const { issues, paths } = validateShot(job, shot, context);
    if (issues.length > 0) {
      result.shotIssues[shot.shotId] = issues;
    }
    result.shots.push({ shotId: shot.shotId, referencePaths: paths });
  }
  return result;
}
