import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UpscaleImageRequest } from "../../src/flow/driver/upscale.js";
import { breakerFilePath, BreakerTripKind, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import { FLOW_STATE_DIR } from "../../src/flow/guard/state-file.js";
import type { FlowJobInput } from "../../src/flow/job/validate.js";
import { FlowQueue, type QueueRunner } from "../../src/flow/queue.js";
import { FlowJobStore } from "../../src/flow/runner-store.js";
import { type JobOutcome, JobStatus } from "../../src/flow/runner-types.js";
import { upscaleErrors } from "../../src/flow/upscale/errors.js";
import { FlowUpscaler } from "../../src/flow/upscale/service.js";
import type { RequestLogger } from "../../src/http/log.js";
import type { FlowUpscaleApi } from "../../src/routes/flow.js";
import { createServer, type ServerOptions } from "../../src/server.js";

const SECRET = "q".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };
const SKU = "H0358";
const PROJECT = "https://flow.google.com/project/d65105f1-eeae-4ae3-a265-70a33d90258d";
const MEDIA = "99ff1808-828e-40ee-bd59-83c6aa92845e";

/** Never finishes a job, so the lane stays busy. */
class HoldingRunner implements QueueRunner {
  private active: string | null = null;
  constructor(private readonly store: FlowJobStore) {}
  validate(): void {}
  async run(job: FlowJobInput): Promise<JobOutcome> {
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
let driverCalls: UpscaleImageRequest[];

async function start(options: Partial<ServerOptions>): Promise<void> {
  server = createServer({ secret: SECRET, dataRoot, logger: silentLogger, ...options });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function post(body: unknown, headers: Record<string, string> = AUTH): Promise<Response> {
  return fetch(`${baseUrl}/flow/upscale`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

function write(rel: string, data: string): void {
  const path = join(dataRoot, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data);
}

/** A real FlowUpscaler on a real FlowQueue; only the UI driver is fake (and must not be reached on a refusal). */
async function startWithRealLane(): Promise<{ queue: FlowQueue; breaker: CircuitBreaker }> {
  write(`sku/${SKU}/02_images/round_9/image_AJ12.jpg`, "bytes-aj12");
  write(`sku/${SKU}/02_images/approved/image_1.jpg`, "bytes-aj12");
  write(
    join(FLOW_STATE_DIR, "jobs", "H0358-r9-1", "job.json"),
    JSON.stringify({ schemaVersion: 1, job: { jobId: "H0358-r9-1", sku: SKU, round: 9, projectKey: SKU, defaults: {}, shots: [] }, status: "completed", pauseReason: null, updatedAt: "x" }),
  );
  write(
    join(FLOW_STATE_DIR, "jobs", "H0358-r9-1", "manifest.json"),
    JSON.stringify({ shots: [{ shotId: "AJ12", status: "completed", files: ["02_images/round_9/image_AJ12.jpg"], flowMediaIds: [MEDIA] }] }),
  );
  write(join(FLOW_STATE_DIR, "projects.json"), JSON.stringify({ schemaVersion: 1, projects: { [SKU]: PROJECT } }));
  const store = new FlowJobStore(dataRoot);
  const breaker = new CircuitBreaker(breakerFilePath(dataRoot));
  await breaker.load();
  const queue = new FlowQueue({ dataRoot, runner: new HoldingRunner(store), breaker, store });
  await queue.start();
  const upscaler = new FlowUpscaler({
    dataRoot,
    lane: queue,
    isTainted: () => false,
    guard: { handle: async () => undefined },
    driver: {
      upscaleToTwoK: async (request) => {
        driverCalls.push(request);
        mkdirSync(request.targetDir, { recursive: true });
        const path = join(request.targetDir, `${request.baseName}.png`);
        writeFileSync(path, "2k");
        return { path, width: 1536, height: 2752, format: "png" };
      },
    },
  });
  await start({ flowJobs: queue, flowUpscale: upscaler });
  return { queue, breaker };
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-upscale-routes-"));
  driverCalls = [];
});

afterEach(async () => {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  }
  server = undefined;
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("POST /flow/upscale", () => {
  it("answers 401 without the secret and never calls the upscaler", async () => {
    const upscale = vi.fn();
    await start({ flowUpscale: { upscale } });
    const response = await post({ sku: SKU, files: ["image_1.jpg"] }, { "content-type": "application/json" });
    expect(response.status).toBe(401);
    expect(upscale).not.toHaveBeenCalled();
  });

  it("answers 503 FLOW_UNAVAILABLE when the Flow module is not running", async () => {
    await start({});
    const response = await post({ sku: SKU, files: ["image_1.jpg"] });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("FLOW_UNAVAILABLE");
  });

  it.each([
    [{ sku: SKU, files: ["image_1.jpg"], force: true }],
    [{ sku: SKU, files: "image_1.jpg" }],
    [{ sku: SKU }],
  ])("answers 422 FLOW_UPSCALE_INVALID for the body %j", async (body) => {
    const upscale = vi.fn();
    await start({ flowUpscale: { upscale } });
    const response = await post(body);
    expect(response.status).toBe(422);
    const json = await response.json();
    expect(json.error.code).toBe("FLOW_UPSCALE_INVALID");
    expect(json.error.action_vi.length).toBeGreaterThan(0);
    expect(upscale).not.toHaveBeenCalled();
  });

  it("answers 200 with the per-file results", async () => {
    await startWithRealLane();
    const response = await post({ sku: SKU, files: ["image_1.jpg"] });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      sku: SKU,
      results: [{ file: "image_1.jpg", status: "upscaled", path: "02_images/approved/2k/image_1.png", width: 1536, height: 2752 }],
    });
    expect(driverCalls).toEqual([expect.objectContaining({ projectUrl: PROJECT, mediaId: MEDIA, baseName: "image_1" })]);
  });

  it("answers 400 PATH_INVALID for a file outside approved\\ and never drives Flow", async () => {
    await startWithRealLane();
    const response = await post({ sku: SKU, files: ["../round_9/image_AJ12.jpg"] });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("PATH_INVALID");
    expect(driverCalls).toEqual([]);
  });

  it("answers 409 FLOW_PAUSED with the reason while the breaker is open, and never drives Flow", async () => {
    const { breaker } = await startWithRealLane();
    await breaker.trip({ kind: BreakerTripKind.QUOTA, reason: "FLOW_QUOTA", message_vi: "Flow báo hết hạn mức.", action_vi: "Chờ hạn mức hồi lại." });
    const response = await post({ sku: SKU, files: ["image_1.jpg"] });
    expect(response.status).toBe(409);
    const json = await response.json();
    expect(json.error.code).toBe("FLOW_PAUSED");
    expect(json.error.reason.code).toBe("FLOW_QUOTA");
    expect(driverCalls).toEqual([]);
  });

  it("answers 409 FLOW_BUSY while a job holds the lane, and never drives Flow", async () => {
    const { queue } = await startWithRealLane();
    await queue.enqueue({ jobId: "H0358-r10-1", sku: SKU, round: 10, projectKey: SKU, defaults: {}, shots: [] });
    await vi.waitFor(() => expect(queue.health().state).toBe("running"));
    const response = await post({ sku: SKU, files: ["image_1.jpg"] });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("FLOW_BUSY");
    expect(driverCalls).toEqual([]);
  });

  it("answers 502 with click_attempted, the failed file and the finished results after a failure past the 2K click", async () => {
    const failure = upscaleErrors.resultTimeout(180_000).inRequest("image_2.jpg", [
      { file: "image_1.jpg", status: "upscaled", path: "02_images/approved/2k/image_1.png", width: 1536, height: 2752 },
    ]);
    await start({ flowUpscale: { upscale: async () => Promise.reject(failure) } satisfies FlowUpscaleApi });
    const response = await post({ sku: SKU, files: ["image_1.jpg", "image_2.jpg"] });
    expect(response.status).toBe(502);
    const json = await response.json();
    expect(json.error).toMatchObject({ code: "FLOW_UPSCALE_RESULT_TIMEOUT", click_attempted: true, file: "image_2.jpg" });
    expect(json.error.results).toHaveLength(1);
    expect(json.error.message_vi.length).toBeGreaterThan(0);
  });
});
