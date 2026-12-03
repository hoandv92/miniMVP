import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FlowJobInput } from "../../src/flow/job/validate.js";
import { skuRelativePath } from "../../src/flow/runner-support.js";
import type { UpscaleRequest } from "../../src/flow/upscale/service.js";
import type { RequestLogger } from "../../src/http/log.js";
import type { FlowJobsApi, FlowUpscaleApi } from "../../src/routes/flow.js";
import { createServer, type ServerOptions } from "../../src/server.js";

/** Flow routes and image names on a versioned image set (IMG-3, amend 2026-12-02). */
const SECRET = "v".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };

let server: Server | undefined;
let baseUrl: string;
let dataRoot: string;
let enqueued: FlowJobInput[];
let upscaled: UpscaleRequest[];

const jobsSpy = (): FlowJobsApi => ({
  enqueue: async (job) => {
    enqueued.push(job);
    return { jobId: job.jobId, queuedPosition: 1 };
  },
  status: async () => {
    throw new Error("unused");
  },
  resume: async () => ({ was_paused: false, resumed_job_id: null }),
  cancel: async () => {
    throw new Error("unused");
  },
  health: () => ({ state: "idle", reason_vi: null }),
});
const upscaleSpy = (): FlowUpscaleApi => ({
  upscale: async (request) => {
    upscaled.push(request);
    return { sku: request.sku, results: [] };
  },
});

async function start(options: Partial<ServerOptions> = {}): Promise<void> {
  server = createServer({ secret: SECRET, dataRoot, logger: silentLogger, ...options });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const post = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: "POST", headers: AUTH, body: JSON.stringify(body) });
const job = (extra: Record<string, unknown> = {}) => ({
  jobId: "A0123-s02-r1-1",
  sku: "A0123",
  round: 1,
  projectKey: "A0123",
  defaults: { model: "imagen-4" },
  shots: [{ shotId: "S1", promptText: "a bottle on a table", referenceImages: ["00_source/a.jpg"] }],
  ...extra,
});

beforeEach(async () => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-sets-routes-"));
  enqueued = [];
  upscaled = [];
  await start({ flowJobs: jobsSpy(), flowUpscale: upscaleSpy() });
});

afterEach(async () => {
  if (server?.listening) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  }
  server = undefined;
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("POST /flow/jobs with a set", () => {
  it("accepts an optional set and passes it to the queue; a body without set is unchanged", async () => {
    expect((await post("/flow/jobs", job())).status).toBe(202);
    expect((await post("/flow/jobs", job({ jobId: "A0123-s02-r1-2", set: 2 }))).status).toBe(202);
    expect(enqueued[0]).not.toHaveProperty("set");
    expect(enqueued[1]?.set).toBe(2);
  });

  it("refuses a set that is not a number with 422 FIELD_INVALID", async () => {
    const res = await post("/flow/jobs", job({ set: "02" }));
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; issues: { code: string }[] } };
    expect(body.error.code).toBe("FLOW_JOB_INVALID");
    expect(body.error.issues.map((issue) => issue.code)).toContain("FIELD_INVALID");
    expect(enqueued).toEqual([]);
  });
});

describe("POST /flow/upscale with a set", () => {
  it("accepts an optional set and passes it to the upscaler; still refuses other fields", async () => {
    expect((await post("/flow/upscale", { sku: "A0123", files: ["image_1.jpg"] })).status).toBe(200);
    expect((await post("/flow/upscale", { sku: "A0123", files: ["image_1.jpg"], set: 2 })).status).toBe(200);
    expect(upscaled).toEqual([
      { sku: "A0123", files: ["image_1.jpg"] },
      { sku: "A0123", files: ["image_1.jpg"], set: 2 },
    ]);
    expect((await post("/flow/upscale", { sku: "A0123", files: ["image_1.jpg"], set: "2" })).status).toBe(422);
    expect((await post("/flow/upscale", { sku: "A0123", files: ["image_1.jpg"], post: 2 })).status).toBe(422);
  });
});

describe("skuRelativePath", () => {
  it("gives the image path relative to the SKU folder for set 01 and set 02", () => {
    const skuDir = join("C:", "camflow", "sku", "A0123");
    expect(skuRelativePath(skuDir, join(skuDir, "02_images", "round_1", "image_S1.png"))).toBe("02_images/round_1/image_S1.png");
    expect(skuRelativePath(skuDir, join(skuDir, "02_images", "set_02", "round_1", "image_S1.png"))).toBe("02_images/set_02/round_1/image_S1.png");
  });
});
