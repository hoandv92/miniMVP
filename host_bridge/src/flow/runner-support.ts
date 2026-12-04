/**
 * Pure helpers of the Flow JobRunner: runner-level job checks that `validateJob` does not cover,
 * stale image cleanup inside the round folder (flow-trial assumption #33) and SKU-relative paths.
 */
import * as nodeFs from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { FlowJobInput, FlowShotInput, JobIssue } from "./job/validate.js";
import { isSafeJobId } from "./runner-store.js";
import {
  DEFAULT_PROJECT_SWITCH_REST_MS,
  DEFAULT_RESTART_BROWSER_ON_PROJECT_SWITCH,
  DEFAULT_SEND_INTERVAL_MS,
  MAX_PROJECT_SWITCH_REST_MS,
} from "./runner-types.js";
import type { ShotError } from "./store/manifest.js";
import { parseAspectRatio } from "./images/aspect.js";

const IMAGE_FILE_PREFIX = "image_";
/** `image_<shotId>.<ext>` or `image_<shotId>_<i>of<n>.<ext>`, exactly as the collector names files. */
const NUMBERED_SUFFIX = "_\\d+of\\d+";
const EXTENSION = "\\.[A-Za-z0-9]+";
const POSIX_SEPARATOR = "/";

const issue = (code: string, message_vi: string, action_vi: string): JobIssue => ({ code, message_vi, action_vi });

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Job-level problems the runner adds to `validateJob` (they reject the whole job). */
export function runnerJobIssues(job: FlowJobInput): JobIssue[] {
  const issues: JobIssue[] = [];
  if (!isSafeJobId(job.jobId)) {
    issues.push(
      issue(
        "JOB_ID_INVALID",
        `Mã job ${JSON.stringify(job.jobId)} không hợp lệ.`,
        "Mã job chỉ gồm chữ, số, gạch dưới hoặc gạch nối, tối đa 80 ký tự, không trùng tên thiết bị Windows (CON, NUL…).",
      ),
    );
  }
  const interval = job.defaults?.sendIntervalMs;
  if (interval !== undefined && (typeof interval !== "number" || !Number.isFinite(interval) || interval < 0)) {
    issues.push(
      issue(
        "SEND_INTERVAL_INVALID",
        `Giãn cách giữa hai lượt Send ${JSON.stringify(interval)} không hợp lệ.`,
        `Đặt settings.flow_send_interval_ms là số mili giây không âm (mặc định ${DEFAULT_SEND_INTERVAL_MS}).`,
      ),
    );
  }
  const rest = job.defaults?.projectSwitchRestMs;
  if (rest !== undefined && (typeof rest !== "number" || !Number.isFinite(rest) || rest < 0 || rest > MAX_PROJECT_SWITCH_REST_MS)) {
    issues.push(
      issue(
        "PROJECT_SWITCH_REST_INVALID",
        `Thời gian nghỉ khi đổi Project ${JSON.stringify(rest)} không hợp lệ.`,
        `Đặt settings.flow_project_switch_rest_ms là số mili giây từ 0 đến ${MAX_PROJECT_SWITCH_REST_MS} (mặc định ${DEFAULT_PROJECT_SWITCH_REST_MS}; 0 là không nghỉ).`,
      ),
    );
  }
  const restart: unknown = job.defaults?.restartBrowserOnProjectSwitch;
  if (restart !== undefined && typeof restart !== "boolean") {
    issues.push(
      issue(
        "RESTART_BROWSER_FLAG_INVALID",
        `Cờ khởi động lại Chrome khi đổi Project ${JSON.stringify(restart)} không hợp lệ.`,
        `Đặt settings.flow_restart_browser_on_project_switch là true hoặc false (mặc định ${DEFAULT_RESTART_BROWSER_ON_PROJECT_SWITCH}).`,
      ),
    );
  }
  const ids = Array.isArray(job.shots) ? job.shots.map((shot) => String(shot.shotId)) : [];
  for (const base of ids) {
    const numbered = new RegExp(`^${escapeRegExp(base)}${NUMBERED_SUFFIX}$`);
    for (const other of ids) {
      if (numbered.test(other)) {
        issues.push(
          issue(
            "SHOT_ID_AMBIGUOUS",
            `Mã cảnh ${JSON.stringify(other)} trùng tên file ảnh đánh số của cảnh ${JSON.stringify(base)}.`,
            "Đổi mã cảnh để không kết thúc bằng _<số>of<số>, rồi gửi lại cả job.",
          ),
        );
      }
    }
  }
  return issues;
}

/** Shot-level problems the runner adds (the shot errors before Flow, the others run). */
export function runnerShotIssues(job: FlowJobInput, shot: FlowShotInput): JobIssue[] {
  const aspectRatio = shot.aspectRatio ?? job.defaults?.aspectRatio;
  if (typeof aspectRatio !== "string" || aspectRatio.trim() === "") {
    return [
      issue(
        "ASPECT_RATIO_MISSING",
        `Cảnh ${shot.shotId} không có tỉ lệ khung (job và cảnh đều không đặt).`,
        "Đặt defaults.aspectRatio của job (lấy từ settings) rồi gửi lại job. Chưa có gì được gửi sang Flow.",
      ),
    ];
  }
  if (parseAspectRatio(aspectRatio) === null) {
    return [
      issue(
        "ASPECT_RATIO_INVALID",
        `Tỉ lệ khung "${aspectRatio}" của cảnh ${shot.shotId} không đúng dạng rộng:cao (ví dụ 1:1).`,
        "Sửa settings.image_aspect_ratio (ví dụ 1:1) rồi chạy lại. Chưa có gì được gửi sang Flow.",
      ),
    ];
  }
  return [];
}

/** Several issues of one shot as one manifest error: first code, all causes and actions. */
export function shotErrorFromIssues(issues: readonly JobIssue[]): ShotError {
  const first = issues[0];
  if (first === undefined) {
    throw new RangeError("shotErrorFromIssues needs at least one issue");
  }
  return {
    code: first.code,
    message_vi: issues.map((entry) => entry.message_vi).join(" "),
    action_vi: [...new Set(issues.map((entry) => entry.action_vi))].join(" "),
  };
}

export function sendIntervalOf(job: FlowJobInput): number {
  return job.defaults?.sendIntervalMs ?? DEFAULT_SEND_INTERVAL_MS;
}

export function projectSwitchRestOf(job: FlowJobInput): number {
  return job.defaults?.projectSwitchRestMs ?? DEFAULT_PROJECT_SWITCH_REST_MS;
}

export function restartBrowserOnProjectSwitchOf(job: FlowJobInput): boolean {
  return job.defaults?.restartBrowserOnProjectSwitch ?? DEFAULT_RESTART_BROWSER_ON_PROJECT_SWITCH;
}

/** `02_images/round_1/image_S1.png` or `02_images/set_02/round_1/image_S1.png`: relative to the SKU folder, `/` separators. */
export function skuRelativePath(skuDir: string, absolutePath: string): string {
  return relative(skuDir, absolutePath).split(sep).join(POSIX_SEPARATOR);
}

export function isShotImageName(shotId: string, fileName: string): boolean {
  return new RegExp(`^${escapeRegExp(IMAGE_FILE_PREFIX + shotId)}(?:${NUMBERED_SUFFIX})?${EXTENSION}$`).test(fileName);
}

export interface CleanupFs {
  readdir(path: string): Promise<string[]>;
  rm(path: string, options: { force: boolean }): Promise<void>;
}

const defaultCleanupFs: CleanupFs = {
  readdir: (path) => nodeFs.readdir(path),
  rm: (path, options) => nodeFs.rm(path, options),
};

/**
 * Removes `image_<shotId>.*` / `image_<shotId>_<i>of<n>.*` files of an earlier attempt from the round
 * folder (only that folder, never recursive), except `keep` (just written) and `protectedNames`
 * (files other shots of the manifest reference). Returns the removed names. Never throws: a file
 * that cannot be removed stays (it is not in the manifest, so it misleads nobody).
 */
export async function removeStaleShotImages(
  outputDir: string,
  shotId: string,
  keep: readonly string[],
  protectedNames: readonly string[] = [],
  fs: Partial<CleanupFs> = {},
): Promise<string[]> {
  const io = { ...defaultCleanupFs, ...fs };
  const spared = new Set([...keep, ...protectedNames].map((name) => name.toLowerCase()));
  let names: string[];
  try {
    names = await io.readdir(outputDir);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!isShotImageName(shotId, name) || spared.has(name.toLowerCase())) {
      continue;
    }
    try {
      await io.rm(join(outputDir, name), { force: true });
      removed.push(name);
    } catch {
      // locked by another program: left in place
    }
  }
  return removed;
}
