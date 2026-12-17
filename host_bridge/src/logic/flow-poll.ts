/**
 * What to do after asking host_bridge for a Flow job's state (LOGIC-1, decision 0008): wait, give up, report the reason, or
 * take the finished images by image number. Moved out of the image_round `Check Flow status` Code node; pure.
 */
import { FIRST_VERSION, imageRoundDir } from "../files/versions.js";

/** Polls before giving up: 90 polls every 20 s = 30 minutes (the Wait node holds the 20 s). */
export const FLOW_MAX_POLLS = 90;
const WAITING_STATUSES: readonly string[] = ["queued", "running"];
const STOPPED_STATUSES: readonly string[] = ["paused", "failed", "cancelled"];
const SHOT_PREFIX = "S";

export interface FlowPollInput {
  sku: string;
  round: number;
  /** Image set (IMG-3): absent or 1 = `02_images/`, NN >= 2 = `02_images/set_NN/`; only names the folder in messages. */
  set?: number;
  job_id: string;
  /** Image numbers this round makes. */
  shots_to_make: readonly number[];
  /** Number of this poll, starting at 1. */
  poll_count: number;
  max_polls?: number;
  /** Body of `GET /flow/jobs/{id}` (an empty object when the call failed). */
  job: {
    status?: unknown;
    reason?: { code?: unknown; message_vi?: unknown; action_vi?: unknown } | null;
    manifest?: { shots?: unknown } | null;
  };
}

export interface FlowPollError {
  code: string;
  message_vi: string;
  action_vi: string;
}

export type FlowPollResult =
  | { ok: true; done: false; status: string; poll_count: number }
  | { ok: true; done: true; status: string; poll_count: number; generated_by_shot: Record<string, string>; models_by_shot?: Record<string, { model: string; reason: string }> }
  | { ok: false; error: FlowPollError };

const fail = (code: string, message_vi: string, action_vi: string): { ok: false; error: FlowPollError } => ({ ok: false, error: { code, message_vi, action_vi } });
/** The error text is embedded in JSON by the workflow, so quotes become apostrophes. */
const clean = (value: unknown): string => String(value ?? "").replace(/"/g, "'");

interface ManifestShot {
  shotId?: unknown;
  status?: unknown;
  files?: unknown;
  /** Flow model and why (FMS-4); absent for an older runner. */
  model?: unknown;
  modelReason?: unknown;
  error?: { code?: unknown; message_vi?: unknown } | null;
}

export function decideFlowPoll(input: FlowPollInput): FlowPollResult {
  const status = String(input.job.status ?? "");
  const maxPolls = input.max_polls ?? FLOW_MAX_POLLS;

  if (WAITING_STATUSES.includes(status)) {
    if (input.poll_count >= maxPolls) {
      return fail(
        "FLOW_POLL_TIMEOUT",
        `Job Flow ${input.job_id} chờ quá 30 phút (${input.poll_count} lần hỏi, trạng thái ${status}).`,
        `Kiểm cửa sổ Chrome module Flow và nhật ký host_bridge, rồi /retry ${input.sku}.`,
      );
    }
    return { ok: true, done: false, status, poll_count: input.poll_count };
  }

  if (STOPPED_STATUSES.includes(status)) {
    const reason = input.job.reason ?? {};
    return fail(
      String(reason.code || `FLOW_${status.toUpperCase()}`),
      clean(`Job Flow ${status}: ${reason.message_vi || "dừng bất thường."}`),
      clean(reason.action_vi || "Kiểm cửa sổ Chrome Flow và gõ /resume_flow nếu cầu dao đang mở."),
    );
  }

  if (status === "completed") {
    const shots = input.job.manifest?.shots;
    if (!Array.isArray(shots)) {
      return fail("FLOW_MANIFEST_MISSING", "Job Flow completed nhưng thiếu manifest.shots.", `Kiểm nhật ký host_bridge rồi /retry ${input.sku}.`);
    }
    const failed: string[] = [];
    const generated_by_shot: Record<string, string> = {};
    const models_by_shot: Record<string, { model: string; reason: string }> = {};
    for (const shotNo of input.shots_to_make) {
      const shotId = `${SHOT_PREFIX}${shotNo}`;
      const entry = (shots as ManifestShot[]).find((shot) => shot.shotId === shotId);
      if (entry?.status !== "completed" || !Array.isArray(entry.files) || entry.files.length === 0) {
        const reason = entry?.error?.message_vi || `trạng thái ${entry?.status ?? "thiếu"}`;
        const code = entry?.error?.code ? `[${entry.error.code}] ` : "";
        failed.push(`${shotId}: ${code}${reason}`);
      } else {
        generated_by_shot[String(shotNo)] = String(entry.files[0]).replace(/\\/g, "/");
        if (typeof entry.model === "string" && entry.model !== "") {
          models_by_shot[String(shotNo)] = { model: entry.model, reason: typeof entry.modelReason === "string" ? entry.modelReason : "" };
        }
      }
    }
    if (failed.length > 0) {
      return fail(
        "FLOW_SHOTS_FAILED",
        clean(`Một số cảnh sinh ảnh thất bại trên Flow: ${failed.join("; ")}`),
        `Kiểm ảnh trong ${imageRoundDir(input.set ?? FIRST_VERSION, input.round)}/ hoặc chạy lại bằng /retry ${input.sku}.`,
      );
    }
    return { ok: true, done: true, status, poll_count: input.poll_count, generated_by_shot, ...(Object.keys(models_by_shot).length === 0 ? {} : { models_by_shot }) };
  }

  return fail("FLOW_STATUS_UNKNOWN", `Trạng thái job Flow không xác định: ${status || "(trống)"}.`, `Kiểm nhật ký host_bridge rồi /retry ${input.sku}.`);
}
