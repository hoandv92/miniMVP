/**
 * flow/* routes (docs/contracts/host_bridge_api.md). Authentication already ran in server.ts
 * before any of this is reached. Business decisions live in FlowQueue / JobRunner; this file only
 * parses, validates the shape and maps results to HTTP.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { isValidSku } from "../files/paths.js";
import type { FlowJobInput, JobIssue } from "../flow/job/validate.js";
import type { CancelView, EnqueueResult, FlowHealth, JobView, ResumeView } from "../flow/queue.js";
import { isSafeJobId } from "../flow/runner-store.js";
import { FlowRunnerError, FlowRunnerErrorCode } from "../flow/runner-types.js";
import { upscaleErrors } from "../flow/upscale/errors.js";
import type { UpscaleRequest, UpscaleView } from "../flow/upscale/service.js";
import { readJsonObject } from "../http/body.js";
import { ApiError, ErrorCode, flowUnavailableError, HttpStatus, sendJson } from "../http/errors.js";

export const ROUTE_FLOW_JOBS = "/flow/jobs";
export const ROUTE_FLOW_RESUME = "/flow/resume";
export const ROUTE_FLOW_CANCEL = "/flow/cancel";
export const ROUTE_FLOW_OPEN_LOGIN = "/flow/open-login";
export const ROUTE_FLOW_UPSCALE = "/flow/upscale";
const JOB_PATH_PREFIX = `${ROUTE_FLOW_JOBS}/`;

/** What the routes need from the Chrome session; tests pass a fake. */
export interface FlowLoginSession {
  openLoginWindow(): Promise<void>;
}

/** What the routes need from the job queue (FlowQueue); tests may pass a spy. */
export interface FlowJobsApi {
  enqueue(job: FlowJobInput): Promise<EnqueueResult>;
  status(jobId: string): Promise<JobView>;
  resume(): Promise<ResumeView>;
  cancel(jobId: string): Promise<CancelView>;
  health(): FlowHealth;
}

/** What the upscale route needs (FlowUpscaler); tests may pass a spy. */
export interface FlowUpscaleApi {
  upscale(request: UpscaleRequest): Promise<UpscaleView>;
}

export interface FlowRouteDeps {
  flowSession: FlowLoginSession | undefined;
  flowJobs: FlowJobsApi | undefined;
  /** 2K upscale of approved images (FLW-8); missing => FLOW_UNAVAILABLE. */
  flowUpscale?: FlowUpscaleApi | undefined;
  /** Set when the flow runtime failed to start; `/health` then reports `paused` with it. */
  flowUnavailableReason_vi: string | undefined;
}

export interface FlowRouteContext {
  method: string;
  path: string;
  /** Filled for the request log when the body carries a valid SKU. */
  sku: string | null;
}

/* ---------- body schemas (shape only; the runner checks the content) ---------- */

const shotSchema = z.strictObject({
  shotId: z.string(),
  promptText: z.string(),
  referenceImages: z.array(z.string()),
  aspectRatio: z.string().optional(),
  imagesPerShot: z.number().optional(),
});

const jobSchema = z.strictObject({
  jobId: z.string(),
  sku: z.string(),
  round: z.number(),
  /** Image set (IMG-3): absent or 1 = `02_images/round_<n>`, NN >= 2 = `02_images/set_NN/round_<n>`; the runner checks 1..99 (SET_INVALID). */
  set: z.number().optional(),
  projectKey: z.string(),
  defaults: z.strictObject({
    aspectRatio: z.string().optional(),
    imagesPerShot: z.number().optional(),
    model: z.string().optional(),
    /** n8n reads it from `settings.flow_send_interval_ms`. */
    sendIntervalMs: z.number().optional(),
    /** n8n reads it from `settings.flow_project_switch_rest_ms`; the runner checks the range. */
    projectSwitchRestMs: z.number().optional(),
    /** n8n reads it from `settings.flow_restart_browser_on_project_switch` (default true). */
    restartBrowserOnProjectSwitch: z.boolean().optional(),
    /** n8n reads it from `settings.flow_mode` (`agent` | `direct`); the runner checks the value (FLOW_MODE_INVALID). */
    flowMode: z.string().optional(),
    /** n8n reads it from `settings.flow_agent_batch_size`; the runner checks 1–5 (AGENT_BATCH_SIZE_INVALID). */
    agentBatchSize: z.number().optional(),
    /** Agent shot-line style (`json` | `text`); the runner checks the value. */
    promptStyle: z.string().optional(),
  }),
  shots: z.array(shotSchema),
});

const cancelSchema = z.strictObject({ jobId: z.string() });

/** Shape only; FlowUpscaler checks names, count, set (1..99), path guard and identity. */
const upscaleSchema = z.strictObject({ sku: z.string(), files: z.array(z.string()), set: z.number().optional() });

function fieldPath(path: readonly PropertyKey[]): string {
  return path.length === 0 ? "(gốc)" : path.map(String).join(".");
}

function shapeIssues(error: z.ZodError): JobIssue[] {
  return error.issues.map((issue) => {
    if (issue.code === "unrecognized_keys") {
      const where = issue.path.length === 0 ? "" : ` trong ${fieldPath(issue.path)}`;
      return {
        code: "FIELD_UNKNOWN",
        message_vi: `Trường lạ ${issue.keys.map((key) => JSON.stringify(key)).join(", ")}${where}; host_bridge không nhận trường ngoài hợp đồng.`,
        action_vi: "Bỏ trường này khỏi thân yêu cầu (xem docs/contracts/host_bridge_api.md).",
      };
    }
    return {
      code: "FIELD_INVALID",
      message_vi: `Trường ${JSON.stringify(fieldPath(issue.path))} thiếu hoặc sai kiểu dữ liệu.`,
      action_vi: "Sửa trường này theo docs/contracts/host_bridge_api.md rồi gửi lại.",
    };
  });
}

function shapeError(issues: JobIssue[], what_vi: string): FlowRunnerError {
  return new FlowRunnerError(
    FlowRunnerErrorCode.JOB_INVALID,
    `${what_vi} sai dạng, chưa có gì được xếp hàng: ${issues.map((issue) => issue.message_vi).join(" ")}`,
    [...new Set(issues.map((issue) => issue.action_vi))].join(" "),
    issues,
  );
}

function jobIdInvalidError(raw: string): ApiError {
  return new ApiError(
    HttpStatus.BadRequest,
    ErrorCode.FlowJobIdInvalid,
    `Mã job ${JSON.stringify(raw)} không hợp lệ; host_bridge không dựng đường dẫn từ nó.`,
    "Mã job chỉ gồm chữ, số, gạch dưới, gạch nối, tối đa 80 ký tự, không trùng tên thiết bị Windows (CON, NUL…).",
  );
}

/** Decodes and checks a jobId taken from the URL or a body. Never returns an unsafe value. */
function safeJobId(raw: string, encoded: boolean): string {
  let jobId = raw;
  if (encoded) {
    try {
      jobId = decodeURIComponent(raw);
    } catch {
      throw jobIdInvalidError(raw);
    }
  }
  if (!isSafeJobId(jobId)) {
    throw jobIdInvalidError(jobId);
  }
  return jobId;
}

function requireJobs(deps: FlowRouteDeps): FlowJobsApi {
  if (!deps.flowJobs) {
    throw flowUnavailableError();
  }
  return deps.flowJobs;
}

/* ---------- handlers ---------- */

async function postJob(req: IncomingMessage, res: ServerResponse, ctx: FlowRouteContext, deps: FlowRouteDeps): Promise<void> {
  const jobs = requireJobs(deps);
  const body = await readJsonObject(req);
  if (typeof body.sku === "string" && isValidSku(body.sku)) {
    ctx.sku = body.sku;
  }
  const parsed = jobSchema.safeParse(body);
  if (!parsed.success) {
    throw shapeError(shapeIssues(parsed.error), "Job");
  }
  const result = await jobs.enqueue(parsed.data as FlowJobInput);
  sendJson(res, HttpStatus.Accepted, { jobId: result.jobId, queued_position: result.queuedPosition });
}

async function getJob(res: ServerResponse, rawId: string, deps: FlowRouteDeps): Promise<void> {
  const jobs = requireJobs(deps);
  const jobId = safeJobId(rawId, true);
  sendJson(res, HttpStatus.Ok, await jobs.status(jobId));
}

async function postResume(req: IncomingMessage, res: ServerResponse, deps: FlowRouteDeps): Promise<void> {
  const jobs = requireJobs(deps);
  await readJsonObject(req, { optional: true }); // no fields are used; only well-formed JSON is required
  const result = await jobs.resume();
  const message_vi = result.was_paused
    ? `Đã đóng cầu dao module Flow${result.resumed_job_id === null ? "" : ` và chạy tiếp job ${result.resumed_job_id}`}; cảnh bị gián đoạn không chạy lại.`
    : "Module Flow không tạm dừng; không có gì để chạy tiếp.";
  sendJson(res, HttpStatus.Ok, { ok: true, ...result, message_vi });
}

async function postCancel(req: IncomingMessage, res: ServerResponse, deps: FlowRouteDeps): Promise<void> {
  const jobs = requireJobs(deps);
  const parsed = cancelSchema.safeParse(await readJsonObject(req));
  if (!parsed.success) {
    throw shapeError(shapeIssues(parsed.error), "Yêu cầu hủy job");
  }
  const jobId = safeJobId(parsed.data.jobId, false);
  sendJson(res, HttpStatus.Ok, { ok: true, ...(await jobs.cancel(jobId)) });
}

async function postUpscale(req: IncomingMessage, res: ServerResponse, ctx: FlowRouteContext, deps: FlowRouteDeps): Promise<void> {
  if (!deps.flowUpscale) {
    throw flowUnavailableError();
  }
  const body = await readJsonObject(req);
  if (typeof body.sku === "string" && isValidSku(body.sku)) {
    ctx.sku = body.sku;
  }
  const parsed = upscaleSchema.safeParse(body);
  if (!parsed.success) {
    const issues = shapeIssues(parsed.error);
    throw upscaleErrors.invalid(
      `Yêu cầu nâng 2K sai dạng, chưa làm gì: ${issues.map((issue) => issue.message_vi).join(" ")}`,
      'Gửi đúng {"sku": "A0123", "files": ["image_1.jpg", …]} theo docs/contracts/host_bridge_api.md.',
    );
  }
  const view = await deps.flowUpscale.upscale(parsed.data);
  sendJson(res, HttpStatus.Ok, { ok: true, ...view });
}

async function postOpenLogin(res: ServerResponse, deps: FlowRouteDeps): Promise<void> {
  if (!deps.flowSession) {
    throw flowUnavailableError();
  }
  await deps.flowSession.openLoginWindow();
  sendJson(res, HttpStatus.Ok, {
    ok: true,
    message_vi:
      "Đã mở Chrome của module Flow tại https://flow.google.com/. Bắp Đại Ca tự đăng nhập Google trong cửa sổ đó; host_bridge không nhập mật khẩu.",
  });
}

/** Handles a flow/* route; false when the method + path is not one of them. */
export async function handleFlowRoute(req: IncomingMessage, res: ServerResponse, ctx: FlowRouteContext, deps: FlowRouteDeps): Promise<boolean> {
  const { method, path } = ctx;
  if (method === "POST" && path === ROUTE_FLOW_JOBS) {
    await postJob(req, res, ctx, deps);
    return true;
  }
  if (method === "GET" && path.startsWith(JOB_PATH_PREFIX) && !path.slice(JOB_PATH_PREFIX.length).includes("/") && path.length > JOB_PATH_PREFIX.length) {
    await getJob(res, path.slice(JOB_PATH_PREFIX.length), deps);
    return true;
  }
  if (method === "POST" && path === ROUTE_FLOW_RESUME) {
    await postResume(req, res, deps);
    return true;
  }
  if (method === "POST" && path === ROUTE_FLOW_CANCEL) {
    await postCancel(req, res, deps);
    return true;
  }
  if (method === "POST" && path === ROUTE_FLOW_UPSCALE) {
    await postUpscale(req, res, ctx, deps);
    return true;
  }
  if (method === "POST" && path === ROUTE_FLOW_OPEN_LOGIN) {
    await postOpenLogin(res, deps);
    return true;
  }
  return false;
}

const HEALTH_UNKNOWN_REASON_VI = "Không đọc được trạng thái module Flow (cầu dao hoặc hàng đợi); coi như đang tạm dừng để an toàn.";

/** `flow` block of `GET /health`. Never throws: /health must answer even when Flow is broken. */
export function flowHealth(deps: FlowRouteDeps): FlowHealth {
  if (deps.flowJobs) {
    try {
      return deps.flowJobs.health();
    } catch {
      return { state: "paused", reason_vi: HEALTH_UNKNOWN_REASON_VI };
    }
  }
  if (deps.flowUnavailableReason_vi !== undefined) {
    return { state: "paused", reason_vi: deps.flowUnavailableReason_vi };
  }
  return { state: "idle", reason_vi: null };
}
