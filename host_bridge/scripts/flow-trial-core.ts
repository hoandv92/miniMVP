/**
 * Pure parts of the real-Flow trial CLI (P1 Task 11–12): spec parsing, job building, reference
 * path normalization, result table and exit code. No network, no file system: callers inject both.
 */
import { z } from "zod";
import { PromptStyle } from "../src/flow/agent/prompt.js";
import { FlowMode, type FlowJobInput, MAX_AGENT_BATCH_SIZE, MIN_AGENT_BATCH_SIZE } from "../src/flow/job/validate.js";
import { MAX_PROJECT_SWITCH_REST_MS } from "../src/flow/runner-types.js";

/** Trial inputs chosen by Bắp Đại Ca for Task 11; a spec file may override them. */
export const TRIAL_DEFAULTS = {
  sku: "H0358",
  round: 1,
  aspectRatio: "9:16",
  imagesPerShot: 1,
  model: "Nano Banana 2.1",
  sendIntervalMs: 6000,
} as const;

/** Job statuses after which polling stops (docs/contracts/host_bridge_api.md, GET /flow/jobs/{jobId}). */
export const STOP_POLLING_STATUSES: ReadonlySet<string> = new Set(["completed", "failed", "paused", "cancelled"]);

export const COMPLETED = "completed";
export const FLOW_STATE_PAUSED = "paused";

export const ExitCode = {
  OK: 0,
  /** At least one shot did not complete, or the job ended failed / paused / cancelled. */
  NOT_ALL_COMPLETED: 1,
  USAGE: 2,
  /** `/health` reports the Flow lane paused; nothing was sent. */
  FLOW_PAUSED: 3,
  /** host_bridge unreachable or answered with an error. */
  BRIDGE_ERROR: 4,
} as const;

const shotSpecSchema = z.strictObject({
  shotId: z.string().min(1),
  promptText: z.string().min(1),
  referenceImages: z.array(z.string().min(1)).default([]),
});

const trialSpecSchema = z.strictObject({
  sku: z.string().min(1).optional(),
  round: z.number().int().min(1).optional(),
  projectKey: z.string().min(1).optional(),
  defaults: z
    .strictObject({
      aspectRatio: z.string().min(1).optional(),
      imagesPerShot: z.number().int().optional(),
      model: z.string().min(1).optional(),
      sendIntervalMs: z.number().int().nonnegative().optional(),
      /** Optional: without it host_bridge uses its default rest when the Project key changes. */
      projectSwitchRestMs: z.number().int().min(0).max(MAX_PROJECT_SWITCH_REST_MS).optional(),
      /** Optional: without it host_bridge restarts Chrome on a Project-key switch (its default). */
      restartBrowserOnProjectSwitch: z.boolean().optional(),
      /** Optional: without it host_bridge runs its default mode (agent, FLW-7). */
      flowMode: z.enum([FlowMode.AGENT, FlowMode.DIRECT]).optional(),
      /** Optional: shots per Agent Send; without it host_bridge uses its default (3). */
      agentBatchSize: z.number().int().min(MIN_AGENT_BATCH_SIZE).max(MAX_AGENT_BATCH_SIZE).optional(),
      /** Optional: Agent shot-line style; without it host_bridge uses JSON. */
      promptStyle: z.enum([PromptStyle.JSON, PromptStyle.TEXT]).optional(),
    })
    .optional(),
  shots: z.array(shotSpecSchema).min(1),
});

export type TrialSpec = z.infer<typeof trialSpecSchema>;

export class TrialSpecError extends Error {
  constructor(readonly message_vi: string) {
    super(message_vi);
    this.name = "TrialSpecError";
  }
}

/** Validates the shape of a spec file's parsed JSON. Content rules (prompt length, shotId format…) stay with host_bridge. */
export function parseTrialSpec(raw: unknown): TrialSpec {
  const parsed = trialSpecSchema.safeParse(raw);
  if (!parsed.success) {
    const where = parsed.error.issues.map((issue) => (issue.path.length === 0 ? "(gốc)" : issue.path.join("."))).join(", ");
    throw new TrialSpecError(`File kịch bản thử sai dạng ở: ${where}. Cần {"shots": [{"shotId", "promptText", "referenceImages": [...]}]}.`);
  }
  return parsed.data;
}

const pad2 = (value: number): string => String(value).padStart(2, "0");

/** `20261119T081500` in UTC: sortable and matches host_bridge's job-id rule `^[A-Za-z0-9_-]{1,80}$`. */
export function compactUtcStamp(now: Date): string {
  return (
    `${now.getUTCFullYear()}${pad2(now.getUTCMonth() + 1)}${pad2(now.getUTCDate())}` +
    `T${pad2(now.getUTCHours())}${pad2(now.getUTCMinutes())}${pad2(now.getUTCSeconds())}`
  );
}

/**
 * Windows keeps file names exactly as written (NTFS does not normalize Unicode), so `Chính_01.jpg` typed
 * as NFD would not find an NFC file. Returns the first form that exists, or null.
 */
export function resolveReferenceForm(relativePath: string, exists: (relativePath: string) => boolean): string | null {
  const forms = [relativePath, relativePath.normalize("NFC"), relativePath.normalize("NFD")];
  return forms.find((form) => exists(form)) ?? null;
}

/** Job body for `POST /flow/jobs`; `referenceImages` must already be in their on-disk form. */
export function buildTrialJob(spec: TrialSpec, now: Date): FlowJobInput {
  const sku = spec.sku ?? TRIAL_DEFAULTS.sku;
  const round = spec.round ?? TRIAL_DEFAULTS.round;
  const rest = spec.defaults?.projectSwitchRestMs;
  const restart = spec.defaults?.restartBrowserOnProjectSwitch;
  const { flowMode, agentBatchSize, promptStyle } = spec.defaults ?? {};
  return {
    jobId: `${sku}-r${round}-trial-${compactUtcStamp(now)}`,
    sku,
    round,
    projectKey: spec.projectKey ?? sku,
    defaults: {
      aspectRatio: spec.defaults?.aspectRatio ?? TRIAL_DEFAULTS.aspectRatio,
      imagesPerShot: spec.defaults?.imagesPerShot ?? TRIAL_DEFAULTS.imagesPerShot,
      model: spec.defaults?.model ?? TRIAL_DEFAULTS.model,
      sendIntervalMs: spec.defaults?.sendIntervalMs ?? TRIAL_DEFAULTS.sendIntervalMs,
      ...(rest === undefined ? {} : { projectSwitchRestMs: rest }),
      ...(restart === undefined ? {} : { restartBrowserOnProjectSwitch: restart }),
      ...(flowMode === undefined ? {} : { flowMode }),
      ...(agentBatchSize === undefined ? {} : { agentBatchSize }),
      ...(promptStyle === undefined ? {} : { promptStyle }),
    },
    shots: spec.shots.map((shot) => ({ shotId: shot.shotId, promptText: shot.promptText, referenceImages: [...shot.referenceImages] })),
  };
}

/* ---------- reading GET /flow/jobs/{jobId} ---------- */

export interface TrialShotRow {
  shotId: string;
  status: string;
  files: string[];
  durationMs: number | null;
  errorVi: string | null;
}

export interface TrialJobView {
  jobId: string;
  status: string;
  reasonVi: string | null;
  shots: TrialShotRow[];
}

const shotViewSchema = z.object({
  shotId: z.string(),
  status: z.string(),
  files: z.array(z.string()).catch([]),
  durationMs: z.number().nullable().catch(null),
  error: z.object({ message_vi: z.string() }).nullish().catch(null),
});

const jobViewSchema = z.object({
  jobId: z.string(),
  status: z.string(),
  reason: z.object({ message_vi: z.string() }).nullish().catch(null),
  manifest: z.object({ shots: z.array(shotViewSchema) }).nullish().catch(null),
});

/** Tolerant reader: an unknown or missing manifest yields no rows instead of a crash. */
export function readJobView(raw: unknown): TrialJobView {
  const parsed = jobViewSchema.safeParse(raw);
  if (!parsed.success) {
    throw new TrialSpecError("host_bridge trả trạng thái job không đúng hợp đồng GET /flow/jobs/{jobId}.");
  }
  const view = parsed.data;
  return {
    jobId: view.jobId,
    status: view.status,
    reasonVi: view.reason?.message_vi ?? null,
    shots: (view.manifest?.shots ?? []).map((shot) => ({
      shotId: shot.shotId,
      status: shot.status,
      files: shot.files,
      durationMs: shot.durationMs,
      errorVi: shot.error?.message_vi ?? null,
    })),
  };
}

export function shouldStopPolling(status: string): boolean {
  return STOP_POLLING_STATUSES.has(status);
}

/** 0 only when the job completed AND every shot completed (a completed job may hold errored shots). */
export function exitCodeFor(view: TrialJobView, expectedShots: number): number {
  const allDone =
    view.status === COMPLETED && view.shots.length === expectedShots && view.shots.every((shot) => shot.status === COMPLETED);
  return allDone ? ExitCode.OK : ExitCode.NOT_ALL_COMPLETED;
}

const TABLE_HEADER = ["shot", "status", "files", "durationMs", "error"] as const;
const COLUMN_GAP = "  ";

/** Compact fixed-width table; the error column holds message_vi only. */
export function formatShotTable(view: TrialJobView): string {
  const rows = view.shots.map((shot) => [
    shot.shotId,
    shot.status,
    shot.files.length === 0 ? "-" : shot.files.join(", "),
    shot.durationMs === null ? "-" : String(shot.durationMs),
    shot.errorVi ?? "",
  ]);
  const all = [[...TABLE_HEADER], ...rows];
  const widths = TABLE_HEADER.map((_, column) => Math.max(...all.map((row) => (row[column] ?? "").length)));
  return all
    .map((row) => row.map((cell, column) => (column === row.length - 1 ? cell : cell.padEnd(widths[column] ?? 0))).join(COLUMN_GAP).trimEnd())
    .join("\n");
}

/** One progress line per poll, e.g. `running: 2/5 completed, 1 error`. */
export function progressLine(view: TrialJobView, expectedShots: number): string {
  const counts = new Map<string, number>();
  for (const shot of view.shots) {
    counts.set(shot.status, (counts.get(shot.status) ?? 0) + 1);
  }
  const done = counts.get(COMPLETED) ?? 0;
  const others = [...counts.entries()]
    .filter(([status]) => status !== COMPLETED)
    .map(([status, count]) => `${count} ${status}`)
    .join(", ");
  return `${view.status}: ${done}/${expectedShots} completed${others === "" ? "" : `, ${others}`}`;
}

/* ---------- command line ---------- */

export type TrialCommand =
  | { kind: "run"; specPath: string; dryRun: boolean }
  | { kind: "health" }
  | { kind: "resume" }
  | { kind: "cancel"; jobId: string }
  | { kind: "watch"; jobId: string; expectedShots: number | null };

export const USAGE_VI = [
  "Cách dùng (chạy từ thư mục gốc repo):",
  "  npx --prefix host_bridge tsx host_bridge/scripts/flow-trial.ts <spec.json>   gửi job thử và theo dõi tới khi xong",
  "  ... flow-trial.ts --dry-run <spec.json>      chỉ dựng job, kiểm ảnh tham chiếu và /health, in JSON; không gửi",
  "  ... flow-trial.ts --health                    xem trạng thái module Flow",
  "  ... flow-trial.ts --resume                    đóng cầu dao, chạy tiếp job đang tạm dừng (chỉ Bắp Đại Ca quyết)",
  "  ... flow-trial.ts --cancel <jobId>            hủy một job",
  "  ... flow-trial.ts --watch <jobId> [số cảnh]   chỉ theo dõi một job đã gửi",
].join("\n");

export function parseArgs(argv: readonly string[]): TrialCommand | null {
  const [first, second, third] = argv;
  if (argv.length === 1 && first === "--health") return { kind: "health" };
  if (argv.length === 1 && first === "--resume") return { kind: "resume" };
  if (argv.length === 2 && first === "--cancel" && second) return { kind: "cancel", jobId: second };
  if ((argv.length === 2 || argv.length === 3) && first === "--watch" && second) {
    if (third === undefined) return { kind: "watch", jobId: second, expectedShots: null };
    const expected = Number(third);
    return Number.isInteger(expected) && expected > 0 ? { kind: "watch", jobId: second, expectedShots: expected } : null;
  }
  if (argv.length === 2 && first === "--dry-run" && second && !second.startsWith("--")) return { kind: "run", specPath: second, dryRun: true };
  if (argv.length === 1 && first && !first.startsWith("--")) return { kind: "run", specPath: first, dryRun: false };
  return null;
}
