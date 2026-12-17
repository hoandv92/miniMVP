import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitUntil } from "./wait-until.js";
import { breakerFilePath, BreakerTripKind, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import type { FlowJobInput } from "../../src/flow/job/validate.js";
import { FlowQueue, type QueueRunner } from "../../src/flow/queue.js";
import { FlowJobStore } from "../../src/flow/runner-store.js";
import { FlowRunnerError, FlowRunnerErrorCode, type JobOutcome, JobStatus } from "../../src/flow/runner-types.js";
import type { RequestLogger } from "../../src/http/log.js";
import type { FlowJobsApi } from "../../src/routes/flow.js";
import { createServer, type ServerOptions } from "../../src/server.js";

const SECRET = "q".repeat(40);
const SECRET_HEADER = "X-Bridge-Secret";
const AUTH = { [SECRET_HEADER]: SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };
const QUOTA_TRIP = {
  kind: BreakerTripKind.QUOTA,
  reason: "FLOW_QUOTA",
  message_vi: "Flow báo hết hạn mức tạo ảnh.",
  action_vi: "Chờ hạn mức hồi lại.",
};

function jobBody(jobId = "A0123-r1-1", extra: Record<string, unknown> = {}): FlowJobInput & Record<string, unknown> {
  return {
    jobId,
    sku: "A0123",
    round: 1,
    projectKey: "A0123",
    defaults: { aspectRatio: "3:4", imagesPerShot: 1, model: "imagen-4", sendIntervalMs: 6500 },
    shots: [{ shotId: "1", promptText: "a bottle on a table", referenceImages: [] }],
    ...extra,
  };
}

/** Never finishes a job, so a running job stays running for the duration of a test. */
class HoldingRunner implements QueueRunner {
  readonly runs: FlowJobInput[] = [];
  readonly invalid = new Set<string>();
  private active: string | null = null;
  constructor(private readonly store: FlowJobStore) {}
  validate(job: FlowJobInput): void {
    if (this.invalid.has(job.jobId)) {
      throw new FlowRunnerError(FlowRunnerErrorCode.JOB_INVALID, "Job bị từ chối: thiếu ảnh tham chiếu.", "Chép ảnh vào rồi gửi lại.", [
        { code: "REFERENCE_MISSING", message_vi: "Thiếu ảnh tham chiếu.", action_vi: "Chép ảnh vào." },
      ]);
    }
  }
  async run(job: FlowJobInput): Promise<JobOutcome> {
    this.runs.push(job);
    this.active = job.jobId;
    await this.store.saveJob({ job, status: JobStatus.RUNNING, pauseReason: null });
    return new Promise<JobOutcome>(() => undefined);
  }
  resume(): Promise<JobOutcome> {
    return new Promise<JobOutcome>(() => undefined);
  }
  async recover(): Promise<boolean> {
    return false;
  }
  async cancel(): Promise<boolean> {
    return true;
  }
  activeJobId(): string | null {
    return this.active;
  }
}

let server: Server | undefined;
let baseUrl: string;
let dataRoot: string;
let breaker: CircuitBreaker;
let runner: HoldingRunner;
let queue: FlowQueue;

async function start(options: Partial<ServerOptions> = {}): Promise<void> {
  server = createServer({ secret: SECRET, dataRoot, logger: silentLogger, ...options });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}

async function startWithQueue(): Promise<void> {
  const store = new FlowJobStore(dataRoot);
  runner = new HoldingRunner(store);
  breaker = new CircuitBreaker(breakerFilePath(dataRoot));
  await breaker.load();
  queue = new FlowQueue({ dataRoot, runner, breaker, store });
  await queue.start();
  await start({ flowJobs: queue });
}

function post(path: string, body: unknown, headers: Record<string, string> = AUTH): Promise<Response> {
  return fetch(`${baseUrl}${path}`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

function expectGuidedError(body: { error: { code: string; message_vi: string; action_vi: string } }, code: string): void {
  expect(body.error.code).toBe(code);
  expect(body.error.message_vi.length).toBeGreaterThan(0);
  expect(body.error.action_vi.length).toBeGreaterThan(0);
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-flow-routes-"));
});

afterEach(async () => {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  }
  server = undefined;
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("flow routes authentication", () => {
  it("answers 401 on every flow route without the secret and never touches the queue", async () => {
    const touched: string[] = [];
    const spy: FlowJobsApi = {
      enqueue: async () => {
        touched.push("enqueue");
        return { jobId: "x", queuedPosition: 1 };
      },
      status: async () => {
        touched.push("status");
        throw new Error("unreachable");
      },
      resume: async () => {
        touched.push("resume");
        return { was_paused: false, resumed_job_id: null };
      },
      cancel: async () => {
        touched.push("cancel");
        throw new Error("unreachable");
      },
      health: () => ({ state: "idle", reason_vi: null }),
    };
    await start({ flowJobs: spy });
    const responses = await Promise.all([
      post("/flow/jobs", jobBody(), {}),
      fetch(`${baseUrl}/flow/jobs/A0123-r1-1`),
      post("/flow/resume", {}, {}),
      post("/flow/cancel", { jobId: "A0123-r1-1" }, { [SECRET_HEADER]: "w".repeat(40) }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe("UNAUTHORIZED");
    }
    expect(touched).toEqual([]);
  });

  it("answers 503 FLOW_UNAVAILABLE when host_bridge runs without the flow queue", async () => {
    await start();
    const response = await post("/flow/jobs", jobBody());
    expect(response.status).toBe(503);
    expectGuidedError(await response.json(), "FLOW_UNAVAILABLE");
  });
});

describe("POST /flow/jobs", () => {
  it("accepts a job with 202 {jobId, queued_position} including defaults.sendIntervalMs", async () => {
    await startWithQueue();
    const first = await post("/flow/jobs", jobBody("A0123-r1-1"));
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ jobId: "A0123-r1-1", queued_position: 1 });
    const second = await post("/flow/jobs", jobBody("A0123-r1-2"));
    expect(await second.json()).toEqual({ jobId: "A0123-r1-2", queued_position: 2 });
    await waitUntil(() => expect(runner.runs).toHaveLength(1));
    expect(runner.runs[0]?.defaults.sendIntervalMs).toBe(6500);
  });

  it("accepts defaults.projectSwitchRestMs and hands it to the runner", async () => {
    await startWithQueue();
    const body = jobBody("A0123-r1-rest");
    body.defaults = { ...body.defaults, projectSwitchRestMs: 600_000 };
    const response = await post("/flow/jobs", body);
    expect(response.status).toBe(202);
    await waitUntil(() => expect(runner.runs).toHaveLength(1));
    expect(runner.runs[0]?.defaults.projectSwitchRestMs).toBe(600_000);
  });

  it("accepts defaults.flowMode, agentBatchSize and promptStyle and hands them to the runner unchanged", async () => {
    await startWithQueue();
    const body = jobBody("A0123-r1-agent");
    body.defaults = { ...body.defaults, flowMode: "agent", agentBatchSize: 3, promptStyle: "json" };
    const response = await post("/flow/jobs", body);
    expect(response.status).toBe(202);
    await waitUntil(() => expect(runner.runs).toHaveLength(1));
    expect(runner.runs[0]?.defaults).toMatchObject({ flowMode: "agent", agentBatchSize: 3, promptStyle: "json" });
  });

  it("accepts defaults.fallbackModel and hands it to the runner unchanged (FMS-2)", async () => {
    await startWithQueue();
    const body = jobBody("A0123-r1-fallback");
    body.defaults = { ...body.defaults, model: "Nano Banana 3", fallbackModel: "Nano Banana 2.1" };
    const response = await post("/flow/jobs", body);
    expect(response.status).toBe(202);
    await waitUntil(() => expect(runner.runs).toHaveLength(1));
    expect(runner.runs[0]?.defaults).toMatchObject({ fallbackModel: "Nano Banana 2.1" });
  });

  it("answers 422 FIELD_INVALID when defaults.flowMode is not a string (the runner checks the value)", async () => {
    await startWithQueue();
    const body = jobBody("A0123-r1-badmode");
    body.defaults = { ...body.defaults, flowMode: 1 as never };
    const response = await post("/flow/jobs", body);
    expect(response.status).toBe(422);
    const error = (await response.json()).error;
    expect(error.code).toBe("FLOW_JOB_INVALID");
    expect(error.issues.map((issue: { code: string }) => issue.code)).toContain("FIELD_INVALID");
  });

  it("accepts defaults.restartBrowserOnProjectSwitch and hands it to the runner", async () => {
    await startWithQueue();
    const body = jobBody("A0123-r1-restart");
    body.defaults = { ...body.defaults, restartBrowserOnProjectSwitch: false };
    const response = await post("/flow/jobs", body);
    expect(response.status).toBe(202);
    await waitUntil(() => expect(runner.runs).toHaveLength(1));
    expect(runner.runs[0]?.defaults.restartBrowserOnProjectSwitch).toBe(false);
  });

  it("answers 409 FLOW_PAUSED with the reason while the breaker is open and enqueues nothing", async () => {
    await startWithQueue();
    await breaker.trip(QUOTA_TRIP);
    const response = await post("/flow/jobs", jobBody());
    expect(response.status).toBe(409);
    const body = await response.json();
    expectGuidedError(body, "FLOW_PAUSED");
    expect(body.error.message_vi).toContain(QUOTA_TRIP.message_vi);
    expect(body.error.action_vi).toContain("/resume_flow");
    expect(body.error.reason).toEqual({ code: "FLOW_QUOTA", kind: "quota", message_vi: QUOTA_TRIP.message_vi, action_vi: QUOTA_TRIP.action_vi });
    expect(queue.items()).toEqual([]);
    expect(existsSync(join(dataRoot, "flow", "jobs", "A0123-r1-1"))).toBe(false);
  });

  it("answers 409 FLOW_JOB_CONFLICT for a duplicate jobId", async () => {
    await startWithQueue();
    await post("/flow/jobs", jobBody());
    const response = await post("/flow/jobs", jobBody());
    expect(response.status).toBe(409);
    expectGuidedError(await response.json(), "FLOW_JOB_CONFLICT");
  });

  it("answers 422 FLOW_JOB_INVALID with the runner's issues", async () => {
    await startWithQueue();
    runner.invalid.add("A0123-r1-1");
    const response = await post("/flow/jobs", jobBody());
    expect(response.status).toBe(422);
    const body = await response.json();
    expectGuidedError(body, "FLOW_JOB_INVALID");
    expect(body.error.issues).toEqual([{ code: "REFERENCE_MISSING", message_vi: "Thiếu ảnh tham chiếu.", action_vi: "Chép ảnh vào." }]);
  });

  it("answers 422 with issues for unknown fields and wrong types, before the queue sees the job", async () => {
    await startWithQueue();
    const unknown = await post("/flow/jobs", jobBody("A0123-r1-1", { outputDir: "C:\\Windows" }));
    expect(unknown.status).toBe(422);
    const unknownBody = await unknown.json();
    expectGuidedError(unknownBody, "FLOW_JOB_INVALID");
    expect(unknownBody.error.issues[0].code).toBe("FIELD_UNKNOWN");
    expect(unknownBody.error.issues[0].message_vi).toContain("outputDir");

    const wrongType = await post("/flow/jobs", { ...jobBody(), round: "2" });
    expect(wrongType.status).toBe(422);
    const wrongBody = await wrongType.json();
    expect(wrongBody.error.issues[0].code).toBe("FIELD_INVALID");
    expect(wrongBody.error.issues[0].message_vi).toContain("round");
    expect(queue.items()).toEqual([]);
  });

  it("answers 400 BODY_INVALID for malformed JSON or a non-object body", async () => {
    await startWithQueue();
    const malformed = await post("/flow/jobs", "{ not json");
    expect(malformed.status).toBe(400);
    expectGuidedError(await malformed.json(), "BODY_INVALID");
    const array = await post("/flow/jobs", "[]");
    expect(array.status).toBe(400);
    const empty = await post("/flow/jobs", "");
    expect(empty.status).toBe(400);
  });

  it("answers 400 BODY_TOO_LARGE above the body limit", async () => {
    await startWithQueue();
    const huge = JSON.stringify(jobBody("A0123-r1-1", { padding: "x".repeat(1_100_000) }));
    const response = await post("/flow/jobs", huge);
    expect(response.status).toBe(400);
    expectGuidedError(await response.json(), "BODY_TOO_LARGE");
    expect(queue.items()).toEqual([]);
  });
});

describe("GET /flow/jobs/{jobId}", () => {
  it("returns status, position, reason and manifest", async () => {
    await startWithQueue();
    await post("/flow/jobs", jobBody("A0123-r1-1"));
    await post("/flow/jobs", jobBody("A0123-r1-2"));
    const response = await fetch(`${baseUrl}/flow/jobs/A0123-r1-2`, { headers: AUTH });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ jobId: "A0123-r1-2", status: "queued", queued_position: 2, reason: null, manifest: null });
  });

  it("answers 404 FLOW_JOB_NOT_FOUND for an unknown job", async () => {
    await startWithQueue();
    const response = await fetch(`${baseUrl}/flow/jobs/nope`, { headers: AUTH });
    expect(response.status).toBe(404);
    expectGuidedError(await response.json(), "FLOW_JOB_NOT_FOUND");
  });

  it("answers 400 FLOW_JOB_ID_INVALID for path traversal in the jobId", async () => {
    await startWithQueue();
    for (const raw of ["..%5C..%5Cbreaker", "%2E%2E%2Fqueue", "a%00b", "CON", "%E0%A4%A"]) {
      const response = await fetch(`${baseUrl}/flow/jobs/${raw}`, { headers: AUTH });
      expect(response.status, raw).toBe(400);
      expectGuidedError(await response.json(), "FLOW_JOB_ID_INVALID");
    }
  });
});

describe("POST /flow/resume and POST /flow/cancel", () => {
  it("answers was_paused=false when nothing is paused, with or without a body", async () => {
    await startWithQueue();
    const withBody = await post("/flow/resume", {});
    expect(withBody.status).toBe(200);
    expect(await withBody.json()).toMatchObject({ ok: true, was_paused: false, resumed_job_id: null });
    const noBody = await fetch(`${baseUrl}/flow/resume`, { method: "POST", headers: { [SECRET_HEADER]: SECRET } });
    expect(noBody.status).toBe(200);
  });

  it("closes an open breaker and reports was_paused=true", async () => {
    await startWithQueue();
    await breaker.trip(QUOTA_TRIP);
    const response = await post("/flow/resume", {});
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, was_paused: true });
    expect(typeof body.message_vi).toBe("string");
    expect(breaker.isOpen()).toBe(false);
  });

  it("cancels a queued job and validates the body", async () => {
    await startWithQueue();
    await post("/flow/jobs", jobBody("A0123-r1-1"));
    await post("/flow/jobs", jobBody("A0123-r1-2"));
    const response = await post("/flow/cancel", { jobId: "A0123-r1-2" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, jobId: "A0123-r1-2", cancelled: true, status: "cancelled" });

    const missing = await post("/flow/cancel", {});
    expect(missing.status).toBe(422);
    const unsafe = await post("/flow/cancel", { jobId: "../x" });
    expect(unsafe.status).toBe(400);
    const unknown = await post("/flow/cancel", { jobId: "nope" });
    expect(unknown.status).toBe(404);
  });
});

describe("GET /health flow state", () => {
  it("is idle with no runtime at all (still public, still 200)", async () => {
    await start();
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect((await response.json()).flow).toEqual({ state: "idle", reason_vi: null });
  });

  it("is paused with the reason when the flow runtime failed to start", async () => {
    await start({ flowUnavailableReason_vi: "Không đọc được sổ đen Project Flow." });
    const body = await (await fetch(`${baseUrl}/health`)).json();
    expect(body.flow).toEqual({ state: "paused", reason_vi: "Không đọc được sổ đen Project Flow." });
  });

  it("reports idle, running and paused from the real queue and breaker", async () => {
    await startWithQueue();
    const health = async () => (await (await fetch(`${baseUrl}/health`)).json()).flow;
    expect(await health()).toEqual({ state: "idle", reason_vi: null });
    await post("/flow/jobs", jobBody());
    await waitUntil(() => expect(runner.runs).toHaveLength(1));
    expect(await health()).toEqual({ state: "running", reason_vi: null });
    await breaker.trip(QUOTA_TRIP);
    expect(await health()).toEqual({ state: "paused", reason_vi: QUOTA_TRIP.message_vi });
  });

  it("still answers when the flow queue throws", async () => {
    const broken: FlowJobsApi = {
      enqueue: async () => ({ jobId: "x", queuedPosition: 1 }),
      status: async () => {
        throw new Error("x");
      },
      resume: async () => ({ was_paused: false, resumed_job_id: null }),
      cancel: async () => {
        throw new Error("x");
      },
      health: () => {
        throw new Error("breaker not loaded");
      },
    };
    await start({ flowJobs: broken });
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.flow.state).toBe("paused");
    expect(typeof body.flow.reason_vi).toBe("string");
  });
});
