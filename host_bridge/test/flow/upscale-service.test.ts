import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PathErrorCode, PathGuardError } from "../../src/files/paths.js";
import type { UpscaleImageOutcome, UpscaleImageRequest } from "../../src/flow/driver/upscale.js";
import { breakerFilePath, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import { ErrorGuard } from "../../src/flow/guard/error-guard.js";
import { FLOW_STATE_DIR } from "../../src/flow/guard/state-file.js";
import { TaintStore, taintFilePath } from "../../src/flow/guard/taint.js";
import { FlowRunnerError, FlowRunnerErrorCode } from "../../src/flow/runner-types.js";
import { FlowUpscaleError, FlowUpscaleErrorCode, upscaleErrors } from "../../src/flow/upscale/errors.js";
import { FlowUpscaler, MAX_UPSCALE_FILES } from "../../src/flow/upscale/service.js";

const SKU = "H0358";
const PROJECT = "https://flow.google.com/project/d65105f1-eeae-4ae3-a265-70a33d90258d";
const OTHER_PROJECT = "https://flow.google.com/project/5e8140a0-8cca-434e-a3b0-d1b802b8557a";
const MEDIA_1 = "99ff1808-828e-40ee-bd59-83c6aa92845e";
const MEDIA_2 = "698b8f02-48bb-4e55-a1d2-001db6ac7069";
const MEDIA_3 = "a1607b06-df9e-495f-bd07-ef66f75435c3";

let dataRoot: string;
let laneCalls: number;
let laneRefusal: Error | null;
let driverCalls: UpscaleImageRequest[];
let driverFailOn: Map<string, FlowUpscaleError>;
let tainted: Set<string>;

function write(rel: string, data: string | Buffer): string {
  const path = join(dataRoot, rel);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, data);
  return path;
}

function storeJob(jobId: string, sku: string, projectKey: string, shots: { shotId: string; file: string; mediaId: string }[]): void {
  write(
    join(FLOW_STATE_DIR, "jobs", jobId, "job.json"),
    JSON.stringify({
      schemaVersion: 1,
      job: { jobId, sku, round: 1, projectKey, defaults: {}, shots: shots.map((shot) => ({ shotId: shot.shotId, promptText: "p", referenceImages: [] })) },
      status: "completed",
      pauseReason: null,
      updatedAt: "2026-11-19T00:00:00.000Z",
    }),
  );
  write(
    join(FLOW_STATE_DIR, "jobs", jobId, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      jobId,
      createdAt: "2026-11-19T00:00:00.000Z",
      updatedAt: "2026-11-19T00:00:00.000Z",
      shots: shots.map((shot) => ({ shotId: shot.shotId, status: "completed", files: [shot.file], flowMediaIds: [shot.mediaId], seeds: [1] })),
    }),
  );
}

function projects(map: Record<string, string>): void {
  write(join(FLOW_STATE_DIR, "projects.json"), JSON.stringify({ schemaVersion: 1, projects: map }));
}

function upscaler(): FlowUpscaler {
  return new FlowUpscaler({
    dataRoot,
    lane: {
      runExclusive: async <T>(task: () => Promise<T>): Promise<T> => {
        laneCalls += 1;
        if (laneRefusal) throw laneRefusal;
        return task();
      },
    },
    driver: {
      upscaleToTwoK: async (request: UpscaleImageRequest): Promise<UpscaleImageOutcome> => {
        driverCalls.push(request);
        const failure = driverFailOn.get(request.baseName);
        if (failure) throw failure;
        const path = join(request.targetDir, `${request.baseName}.png`);
        mkdirSync(request.targetDir, { recursive: true });
        writeFileSync(path, "2k");
        return { path, width: 1536, height: 2752, format: "png" };
      },
    },
    isTainted: (url) => tainted.has(url),
    guard: { handle: async () => undefined },
  });
}

async function expectError(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a failure");
    },
    (error: unknown) => error,
  );
}

const approved = (name: string) => `02_images/approved/${name}`;

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-upscale-"));
  laneCalls = 0;
  laneRefusal = null;
  driverCalls = [];
  driverFailOn = new Map();
  tainted = new Set();
  // Round files the jobs wrote, and the approved copies (renamed, as /files/approve-round does).
  write(`sku/${SKU}/02_images/round_8/image_G11.jpg`, "bytes-g11");
  write(`sku/${SKU}/02_images/round_8/image_G12.jpg`, "bytes-g12");
  write(`sku/${SKU}/02_images/round_9/image_AJ12.jpg`, "bytes-aj12");
  storeJob("H0358-r8-1", SKU, "H0358", [
    { shotId: "G11", file: "02_images/round_8/image_G11.jpg", mediaId: MEDIA_2 },
    { shotId: "G12", file: "02_images/round_8/image_G12.jpg", mediaId: MEDIA_3 },
  ]);
  storeJob("H0358-r9-1", SKU, "H0358", [{ shotId: "AJ12", file: "02_images/round_9/image_AJ12.jpg", mediaId: MEDIA_1 }]);
  projects({ H0358: PROJECT, H0359: OTHER_PROJECT });
  write(`sku/${SKU}/${approved("image_1.jpg")}`, "bytes-aj12");
  write(`sku/${SKU}/${approved("image_2.jpg")}`, "bytes-g11");
  write(`sku/${SKU}/${approved("image_3.jpg")}`, "bytes-g12");
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("FlowUpscaler maps approved files to their Flow images", () => {
  it("finds media id and Project by content hash in the SKU's manifests and upscales in request order", async () => {
    const view = await upscaler().upscale({ sku: SKU, files: ["image_1.jpg", "image_2.jpg"] });

    expect(laneCalls).toBe(1);
    expect(driverCalls).toEqual([
      { projectUrl: PROJECT, mediaId: MEDIA_1, targetDir: join(dataRoot, "sku", SKU, "02_images", "approved", "2k"), baseName: "image_1" },
      { projectUrl: PROJECT, mediaId: MEDIA_2, targetDir: join(dataRoot, "sku", SKU, "02_images", "approved", "2k"), baseName: "image_2" },
    ]);
    expect(view).toEqual({
      sku: SKU,
      results: [
        { file: "image_1.jpg", status: "upscaled", path: "02_images/approved/2k/image_1.png", width: 1536, height: 2752 },
        { file: "image_2.jpg", status: "upscaled", path: "02_images/approved/2k/image_2.png", width: 1536, height: 2752 },
      ],
    });
  });

  it("ignores manifests of other SKUs even with identical bytes", async () => {
    write("sku/B0001/02_images/round_1/image_1.jpg", "bytes-aj12");
    storeJob("B0001-r1-1", "B0001", "H0359", [{ shotId: "1", file: "02_images/round_1/image_1.jpg", mediaId: MEDIA_3 }]);
    await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] });
    expect(driverCalls[0]).toMatchObject({ mediaId: MEDIA_1, projectUrl: PROJECT });
  });

  it("an approved file no manifest knows fails SOURCE_UNKNOWN before the lane is taken", async () => {
    write(`sku/${SKU}/${approved("image_4.jpg")}`, "bytes-from-elsewhere");
    const error = await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg", "image_4.jpg"] }));
    expect(error).toMatchObject({ code: FlowUpscaleErrorCode.SOURCE_UNKNOWN, file: "image_4.jpg" });
    expect(laneCalls).toBe(0);
    expect(driverCalls).toEqual([]);
  });

  it("identical bytes under two different media ids fail SOURCE_AMBIGUOUS (no guessing)", async () => {
    write(`sku/${SKU}/02_images/round_10/image_X.jpg`, "bytes-aj12");
    storeJob("H0358-r10-1", SKU, "H0358", [{ shotId: "X", file: "02_images/round_10/image_X.jpg", mediaId: MEDIA_3 }]);
    const error = await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] }));
    expect(error).toMatchObject({ code: FlowUpscaleErrorCode.SOURCE_AMBIGUOUS });
    expect(laneCalls).toBe(0);
  });

  it("two jobs that wrote the same round file: only the newest job's image is on disk, so it is the source (H0417 round 2 retry)", async () => {
    // The old job's file was overwritten by the retry: its manifest still names the path, but its media id is not the bytes on disk.
    write(`sku/${SKU}/02_images/round_2/image_S1.jpg`, "bytes-aj12");
    storeJob("H0358-r2-old", SKU, "H0358", [{ shotId: "S1", file: "02_images/round_2/image_S1.jpg", mediaId: MEDIA_3 }]);
    storeJob("H0358-r2-new", SKU, "H0358", [{ shotId: "S1", file: "02_images/round_2/image_S1.jpg", mediaId: MEDIA_1 }]);
    const manifestOf = (id: string) => join(FLOW_STATE_DIR, "jobs", id, "manifest.json");
    for (const [id, at] of [["H0358-r2-old", "2026-12-07T01:14:29.708Z"], ["H0358-r2-new", "2026-12-09T07:38:26.145Z"]] as const) {
      write(manifestOf(id), JSON.stringify({ schemaVersion: 1, jobId: id, createdAt: at, updatedAt: at, shots: [{ shotId: "S1", status: "completed", files: ["02_images/round_2/image_S1.jpg"], flowMediaIds: [id.endsWith("old") ? MEDIA_3 : MEDIA_1], seeds: [1] }] }));
    }
    await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] });
    expect(driverCalls[0]).toMatchObject({ mediaId: MEDIA_1 });
  });

  it("a Project key missing from projects.json fails PROJECT_UNKNOWN; a tainted Project fails PROJECT_TAINTED", async () => {
    projects({ H0359: OTHER_PROJECT });
    expect(await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] }))).toMatchObject({ code: FlowUpscaleErrorCode.PROJECT_UNKNOWN });
    projects({ H0358: PROJECT });
    tainted.add(PROJECT);
    expect(await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] }))).toMatchObject({ code: FlowUpscaleErrorCode.PROJECT_TAINTED });
    expect(laneCalls).toBe(0);
  });

  it("a corrupt manifest of another job is skipped, not fatal", async () => {
    write(join(FLOW_STATE_DIR, "jobs", "H0358-r7-1", "job.json"), "{broken");
    write(join(FLOW_STATE_DIR, "jobs", "H0358-r6-1", "manifest.json"), "{broken");
    await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] });
    expect(driverCalls).toHaveLength(1);
  });
});

describe("FlowUpscaler path guard: only files directly inside approved\\", () => {
  it.each([
    ["../round_8/image_G11.jpg", PathErrorCode.PathInvalid],
    ["2k/image_1.png", PathErrorCode.PathInvalid],
    ["sub\\image_1.jpg", PathErrorCode.PathInvalid],
    ["C:/Windows/win.ini", PathErrorCode.PathInvalid],
    ["/etc/passwd", PathErrorCode.PathInvalid],
  ])("refuses %s with %s and touches nothing", async (file, code) => {
    const error = await expectError(upscaler().upscale({ sku: SKU, files: [file] }));
    expect(error).toBeInstanceOf(PathGuardError);
    expect((error as PathGuardError).code).toBe(code);
    expect(laneCalls).toBe(0);
    expect(driverCalls).toEqual([]);
  });

  it("refuses a malformed SKU with SKU_INVALID", async () => {
    const error = await expectError(upscaler().upscale({ sku: "../x", files: ["image_1.jpg"] }));
    expect((error as PathGuardError).code).toBe(PathErrorCode.SkuInvalid);
  });

  it.each([[[]], [["image_1.txt"]], [["image_1.jpg", "IMAGE_1.JPG"]], [Array.from({ length: MAX_UPSCALE_FILES + 1 }, (_, i) => `image_${i + 1}.jpg`)]])(
    "refuses the file list %j with FLOW_UPSCALE_INVALID",
    async (files) => {
      const error = await expectError(upscaler().upscale({ sku: SKU, files }));
      expect(error).toMatchObject({ code: FlowUpscaleErrorCode.INVALID });
      expect(laneCalls).toBe(0);
    },
  );

  it("a name that is not in approved\\ fails FILE_NOT_FOUND", async () => {
    const error = await expectError(upscaler().upscale({ sku: SKU, files: ["image_6.jpg"] }));
    expect(error).toMatchObject({ code: FlowUpscaleErrorCode.FILE_NOT_FOUND, file: "image_6.jpg" });
  });
});

describe("FlowUpscaler lane, freshness and no retry", () => {
  it("skips a file whose 2K copy is newer than the approved file, without taking the lane", async () => {
    const twoK = write(`sku/${SKU}/02_images/approved/2k/image_1.webp`, "old 2k");
    const future = new Date(Date.now() + 60_000);
    utimesSync(twoK, future, future);
    const view = await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] });
    expect(view.results).toEqual([{ file: "image_1.jpg", status: "skipped_fresh", path: "02_images/approved/2k/image_1.webp", width: null, height: null }]);
    expect(laneCalls).toBe(0);
    expect(driverCalls).toEqual([]);
  });

  it("re-upscales when the 2K copy is older than the approved file (a new round was approved)", async () => {
    const twoK = write(`sku/${SKU}/02_images/approved/2k/image_1.png`, "stale 2k");
    const past = new Date(Date.now() - 3_600_000);
    utimesSync(twoK, past, past);
    await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] });
    expect(driverCalls).toHaveLength(1);
  });

  it("stops at the first failure: earlier results ride on the error, later files are not tried, nothing is retried", async () => {
    driverFailOn.set("image_2", upscaleErrors.resultTimeout(180_000));
    const error = await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg", "image_2.jpg", "image_3.jpg"] }));
    expect(error).toBeInstanceOf(FlowUpscaleError);
    const typed = error as FlowUpscaleError;
    expect(typed.code).toBe(FlowUpscaleErrorCode.RESULT_TIMEOUT);
    expect(typed.clickAttempted).toBe(true);
    expect(typed.file).toBe("image_2.jpg");
    expect(typed.results.map((result) => result.file)).toEqual(["image_1.jpg"]);
    expect(driverCalls.map((call) => call.baseName)).toEqual(["image_1", "image_2"]);
  });

  it("a lane refusal (paused / busy) passes through and the driver is never called", async () => {
    laneRefusal = new FlowRunnerError(FlowRunnerErrorCode.PAUSED, "Cầu dao đang mở.", "Chờ /resume_flow.");
    const error = await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg"] }));
    expect(error).toBe(laneRefusal);
    expect(driverCalls).toEqual([]);
  });
});

// Inspect of P1: the unusual-activity banner during a 2K upscale only answered 502; the breaker stayed closed.
describe("FlowUpscaler unusual activity trips the breaker (spec 5, FLW-5)", () => {
  it("judges the banner with the ErrorGuard: breaker open, Project tainted, the error still reaches the caller", async () => {
    const breaker = new CircuitBreaker(breakerFilePath(dataRoot), { now: () => new Date(Date.UTC(2026, 10, 19)), sleep: async () => undefined });
    const taint = new TaintStore(taintFilePath(dataRoot), { now: () => new Date(Date.UTC(2026, 10, 19)), sleep: async () => undefined });
    await Promise.all([breaker.load(), taint.load()]);
    const guard = new ErrorGuard({ breaker, taint });
    driverFailOn.set("image_1", upscaleErrors.unusualActivity());
    const subject = new FlowUpscaler({
      dataRoot,
      lane: { runExclusive: async <T>(task: () => Promise<T>): Promise<T> => task() },
      driver: {
        upscaleToTwoK: async (request: UpscaleImageRequest): Promise<UpscaleImageOutcome> => {
          driverCalls.push(request);
          throw driverFailOn.get(request.baseName) ?? new Error("unexpected");
        },
      },
      isTainted: (url) => taint.isTainted(url),
      guard,
    });
    const error = await expectError(subject.upscale({ sku: SKU, files: ["image_1.jpg", "image_2.jpg"] }));
    expect((error as FlowUpscaleError).code).toBe(FlowUpscaleErrorCode.UNUSUAL_ACTIVITY);
    expect(breaker.isOpen()).toBe(true);
    expect(taint.isTainted(PROJECT)).toBe(true);
    expect(driverCalls.map((call) => call.baseName)).toEqual(["image_1"]);
  });

  it("other upscale failures never trip the breaker", async () => {
    const breaker = new CircuitBreaker(breakerFilePath(dataRoot), { now: () => new Date(Date.UTC(2026, 10, 19)), sleep: async () => undefined });
    const taint = new TaintStore(taintFilePath(dataRoot), { now: () => new Date(Date.UTC(2026, 10, 19)), sleep: async () => undefined });
    await Promise.all([breaker.load(), taint.load()]);
    driverFailOn.set("image_1", upscaleErrors.resultTimeout(180_000));
    const subject = new FlowUpscaler({
      dataRoot,
      lane: { runExclusive: async <T>(task: () => Promise<T>): Promise<T> => task() },
      driver: {
        upscaleToTwoK: async (request: UpscaleImageRequest): Promise<UpscaleImageOutcome> => {
          throw driverFailOn.get(request.baseName) ?? new Error("unexpected");
        },
      },
      isTainted: (url) => taint.isTainted(url),
      guard: new ErrorGuard({ breaker, taint }),
    });
    await expectError(subject.upscale({ sku: SKU, files: ["image_1.jpg"] }));
    expect(breaker.isOpen()).toBe(false);
    expect(taint.isTainted(PROJECT)).toBe(false);
  });
});

describe("FlowUpscaler on a versioned image set (IMG-3, amend 2026-12-02)", () => {
  const SET2_MEDIA = "0b9a7c55-3f0e-4c1e-9d55-6f1f2d2c0a11";

  beforeEach(() => {
    write(`sku/${SKU}/02_images/set_02/round_1/image_S1.jpg`, "bytes-set2-s1");
    storeJob("H0358-s02-r1-1", SKU, "H0358", [{ shotId: "S1", file: "02_images/set_02/round_1/image_S1.jpg", mediaId: SET2_MEDIA }]);
    write(`sku/${SKU}/02_images/set_02/approved/image_1.jpg`, "bytes-set2-s1");
  });

  it("set 1 answers exactly like a request without set", async () => {
    const view = await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"], set: 1 });
    expect(view.results).toEqual([{ file: "image_1.jpg", status: "upscaled", path: "02_images/approved/2k/image_1.png", width: 1536, height: 2752 }]);
    expect(driverCalls[0]?.targetDir).toBe(join(dataRoot, "sku", SKU, "02_images", "approved", "2k"));
    expect(driverCalls[0]?.mediaId).toBe(MEDIA_1);
  });

  it("upscales an approved image of set 02 into set_02/approved/2k, never into set 01", async () => {
    const view = await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"], set: 2 });
    expect(driverCalls).toEqual([
      { projectUrl: PROJECT, mediaId: SET2_MEDIA, targetDir: join(dataRoot, "sku", SKU, "02_images", "set_02", "approved", "2k"), baseName: "image_1" },
    ]);
    expect(view).toEqual({ sku: SKU, results: [{ file: "image_1.jpg", status: "upscaled", path: "02_images/set_02/approved/2k/image_1.png", width: 1536, height: 2752 }] });
  });

  it("skips a fresh 2K copy of set 02 and reports its set path", async () => {
    write(`sku/${SKU}/02_images/set_02/approved/2k/image_1.png`, "2k");
    const view = await upscaler().upscale({ sku: SKU, files: ["image_1.jpg"], set: 2 });
    expect(driverCalls).toEqual([]);
    expect(view.results).toEqual([{ file: "image_1.jpg", status: "skipped_fresh", path: "02_images/set_02/approved/2k/image_1.png", width: null, height: null }]);
  });

  it("names the set's approved folder when the file is missing, and refuses a bad set or a path out of it", async () => {
    const missing = (await expectError(upscaler().upscale({ sku: SKU, files: ["image_4.jpg"], set: 2 }))) as FlowUpscaleError;
    expect(missing.code).toBe(FlowUpscaleErrorCode.FILE_NOT_FOUND);
    expect(missing.message_vi).toContain("02_images\\set_02\\approved");
    for (const set of [0, 100, 1.5]) {
      expect(await expectError(upscaler().upscale({ sku: SKU, files: ["image_1.jpg"], set }))).toBeInstanceOf(PathGuardError);
    }
    const outside = (await expectError(upscaler().upscale({ sku: SKU, files: ["../approved/image_1.jpg"], set: 2 }))) as PathGuardError;
    expect(outside.code).toBe(PathErrorCode.PathInvalid);
    expect(driverCalls).toEqual([]);
  });
});
