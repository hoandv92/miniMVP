/**
 * Real-Flow trial CLI (P1 Task 11–12). Sends a job built from a small spec file to the running host_bridge,
 * polls it every 20 s and prints a per-shot table. Exit 0 only when every shot completed.
 *
 * Run from the repo root:  npx --prefix host_bridge tsx host_bridge/scripts/flow-trial.ts <spec.json>
 *
 * The secret is read from the repo `.env` inside this process and only ever sent as the X-Bridge-Secret
 * header; it is never printed. Refuses to send a job while `/health` reports the Flow lane paused.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError, type Config, loadConfig } from "../src/config.js";
import { resolveSkuPath } from "../src/files/paths.js";
import { type FlowJobInput, flowModeOf } from "../src/flow/job/validate.js";
import { BRIDGE_SECRET_HEADER } from "../src/http/auth.js";
import {
  buildTrialJob,
  ExitCode,
  exitCodeFor,
  FLOW_STATE_PAUSED,
  formatShotTable,
  parseArgs,
  parseTrialSpec,
  progressLine,
  readJobView,
  resolveReferenceForm,
  shouldStopPolling,
  type TrialJobView,
  TrialSpecError,
  USAGE_VI,
} from "./flow-trial-core.js";

const ENV_FILE = fileURLToPath(new URL("../../.env", import.meta.url));
const POLL_INTERVAL_MS = 20_000;
/** Consecutive unanswered polls before giving up (~5 min); the job keeps running inside host_bridge. */
const MAX_POLL_FAILURES = 15;
const REQUEST_TIMEOUT_MS = 15_000;

class BridgeError extends Error {
  /** HTTP status when host_bridge answered; null when it did not answer at all. */
  constructor(
    readonly message_vi: string,
    readonly status: number | null = null,
  ) {
    super(message_vi);
    this.name = "BridgeError";
  }
}

interface Bridge {
  get(path: string): Promise<unknown>;
  post(path: string, body: unknown): Promise<unknown>;
}

function bridgeFor(config: Config): Bridge {
  const host = config.bind.includes(":") ? `[${config.bind}]` : config.bind;
  const base = `http://${host}:${config.port}`;
  const call = async (method: string, path: string, body?: unknown): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: { [BRIDGE_SECRET_HEADER]: config.secret, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new BridgeError(`host_bridge không trả lời ở ${base}. Kiểm tra tác vụ Task Scheduler của host_bridge.`);
    }
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text === "" ? null : JSON.parse(text);
    } catch {
      throw new BridgeError(`host_bridge trả ${response.status} với thân không phải JSON cho ${method} ${path}.`, response.status);
    }
    if (!response.ok) {
      // Error bodies follow the contract ({error: {code, message_vi, action_vi, issues?}}) and never carry the secret.
      throw new BridgeError(`${method} ${path} → ${response.status}\n${JSON.stringify(parsed, null, 2)}`);
    }
    return parsed;
  };
  return { get: (path) => call("GET", path), post: (path, body) => call("POST", path, body ?? {}) };
}

const HTTP_CLIENT_ERROR_MIN = 400;
const HTTP_SERVER_ERROR_MIN = 500;
const isClientError = (status: number | null) => status !== null && status >= HTTP_CLIENT_ERROR_MIN && status < HTTP_SERVER_ERROR_MIN;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const log = (line: string) => console.log(`[${new Date().toLocaleTimeString("vi-VN")}] ${line}`);

interface HealthBody {
  flow?: { state?: string; reason_vi?: string | null };
}

async function readHealth(bridge: Bridge): Promise<{ state: string; reasonVi: string | null }> {
  const body = (await bridge.get("/health")) as HealthBody | null;
  return { state: body?.flow?.state ?? "unknown", reasonVi: body?.flow?.reason_vi ?? null };
}

async function watchJob(bridge: Bridge, jobId: string, expectedShots: number | null): Promise<number> {
  const path = `/flow/jobs/${encodeURIComponent(jobId)}`;
  let failures = 0;
  let view: TrialJobView | null = null;
  for (;;) {
    try {
      view = readJobView(await bridge.get(path));
      failures = 0;
      log(progressLine(view, expectedShots ?? view.shots.length));
      if (shouldStopPolling(view.status)) {
        break;
      }
    } catch (error) {
      if (!(error instanceof BridgeError) || isClientError(error.status)) {
        throw error; // 4xx (unknown job, bad id) will not fix itself; 5xx and no answer may (restart)
      }
      failures += 1;
      log(`${error.message_vi} (lần ${failures}/${MAX_POLL_FAILURES})`);
      if (failures >= MAX_POLL_FAILURES) {
        console.log(`Dừng theo dõi; job vẫn nằm trong host_bridge. Theo dõi lại: flow-trial.ts --watch ${jobId}`);
        return ExitCode.BRIDGE_ERROR;
      }
    }
    await sleep(POLL_INTERVAL_MS);
  }
  console.log(`\nJob ${view.jobId}: ${view.status}${view.reasonVi === null ? "" : ` — ${view.reasonVi}`}`);
  console.log(view.shots.length === 0 ? "(manifest chưa có cảnh nào)" : formatShotTable(view));
  return exitCodeFor(view, expectedShots ?? view.shots.length);
}

function loadSpecJob(specPath: string, config: Config): { job: FlowJobInput; missing: string[] } {
  const raw: unknown = JSON.parse(readFileSync(resolve(specPath), "utf8"));
  const job = buildTrialJob(parseTrialSpec(raw), new Date());
  const missing: string[] = [];
  for (const shot of job.shots) {
    shot.referenceImages = shot.referenceImages.map((relative) => {
      const onDisk = resolveReferenceForm(relative, (form) => {
        try {
          return existsSync(resolveSkuPath(config.dataRoot, job.sku, form));
        } catch {
          return false; // invalid SKU or path: reported as missing, host_bridge would reject it anyway
        }
      });
      if (onDisk === null) {
        missing.push(`${shot.shotId}: ${relative}`);
        return relative;
      }
      return onDisk;
    });
  }
  return { job, missing };
}

async function runSpec(bridge: Bridge, config: Config, specPath: string, dryRun: boolean): Promise<number> {
  const { job, missing } = loadSpecJob(specPath, config);
  if (missing.length > 0) {
    console.error(`Không thấy ảnh tham chiếu (hoặc đường dẫn không hợp lệ) trong thư mục SKU ${job.sku}, chưa gửi gì:\n  ${missing.join("\n  ")}`);
    return ExitCode.USAGE;
  }
  const health = await readHealth(bridge);
  if (health.state === FLOW_STATE_PAUSED) {
    console.error(`Module Flow đang tạm dừng: ${health.reasonVi ?? "(không rõ lý do)"}\nKhông gửi job. Chỉ Bắp Đại Ca quyết định chạy tiếp (--resume).`);
    return ExitCode.FLOW_PAUSED;
  }
  if (dryRun) {
    console.log(`flow.state = ${health.state}. Job sẽ gửi (chưa gửi gì):
${JSON.stringify(job, null, 2)}`);
    return ExitCode.OK;
  }
  const accepted = (await bridge.post("/flow/jobs", job)) as { jobId: string; queued_position: number };
  log(
    `Đã gửi job ${accepted.jobId} (${job.shots.length} cảnh, chế độ ${flowModeOf(job)}, model ${job.defaults.model}, ${job.defaults.aspectRatio}), vị trí trong hàng ${accepted.queued_position}.`,
  );
  return watchJob(bridge, accepted.jobId, job.shots.length);
}

async function main(argv: readonly string[]): Promise<number> {
  const command = parseArgs(argv);
  if (command === null) {
    console.error(USAGE_VI);
    return ExitCode.USAGE;
  }
  process.loadEnvFile(ENV_FILE);
  const config = loadConfig();
  const bridge = bridgeFor(config);

  switch (command.kind) {
    case "health": {
      const health = await readHealth(bridge);
      console.log(`flow.state = ${health.state}${health.reasonVi === null ? "" : ` — ${health.reasonVi}`}`);
      return health.state === FLOW_STATE_PAUSED ? ExitCode.FLOW_PAUSED : ExitCode.OK;
    }
    case "resume": {
      const result = (await bridge.post("/flow/resume", {})) as { resumed_job_id: string | null; message_vi: string };
      console.log(result.message_vi);
      return result.resumed_job_id === null ? ExitCode.OK : watchJob(bridge, result.resumed_job_id, null);
    }
    case "cancel": {
      const result = (await bridge.post("/flow/cancel", { jobId: command.jobId })) as { cancelled: boolean; status: string };
      console.log(`Hủy job ${command.jobId}: cancelled=${result.cancelled}, status=${result.status}`);
      return ExitCode.OK;
    }
    case "watch":
      return watchJob(bridge, command.jobId, command.expectedShots);
    case "run":
      return runSpec(bridge, config, command.specPath, command.dryRun);
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ConfigError || error instanceof BridgeError || error instanceof TrialSpecError) {
      console.error(error.message_vi);
    } else if (error instanceof SyntaxError) {
      console.error(`File kịch bản không phải JSON hợp lệ: ${error.message}`);
    } else {
      console.error(`Lỗi không lường trước: ${error instanceof Error ? error.message : String(error)}`);
    }
    process.exitCode = error instanceof TrialSpecError || error instanceof SyntaxError ? ExitCode.USAGE : ExitCode.BRIDGE_ERROR;
  },
);
