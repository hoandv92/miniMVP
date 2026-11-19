import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildTrialJob,
  compactUtcStamp,
  ExitCode,
  exitCodeFor,
  formatShotTable,
  parseArgs,
  parseTrialSpec,
  progressLine,
  readJobView,
  resolveReferenceForm,
  shouldStopPolling,
  TRIAL_DEFAULTS,
  TrialSpecError,
} from "../../scripts/flow-trial-core.js";
import { isSafeJobId } from "../../src/flow/runner-store.js";

const NOW = new Date(Date.UTC(2026, 10, 19, 8, 5, 9));
const NFC_NAME = "01_analysis/reference/Chính_01.jpg".normalize("NFC");
const NFD_NAME = NFC_NAME.normalize("NFD");

const spec = (extra: Record<string, unknown> = {}) => ({
  shots: [{ shotId: "S1", promptText: "Studio product photo", referenceImages: [NFC_NAME] }],
  ...extra,
});

describe("parseTrialSpec", () => {
  it("accepts a shots-only spec and defaults referenceImages to empty", () => {
    const parsed = parseTrialSpec({ shots: [{ shotId: "S1", promptText: "p" }] });
    expect(parsed.shots[0]?.referenceImages).toEqual([]);
  });

  it.each([
    ["no shots", { shots: [] }],
    ["unknown top-level field", { ...spec(), outputDir: "C:/x" }],
    ["unknown shot field", { shots: [{ shotId: "S1", promptText: "p", referenceImages: [], seed: 1 }] }],
    ["empty prompt", { shots: [{ shotId: "S1", promptText: "", referenceImages: [] }] }],
    ["round not an integer", { ...spec(), round: 1.5 }],
    ["not an object", ["S1"]],
  ])("rejects %s with a Vietnamese message", (_label, raw) => {
    expect(() => parseTrialSpec(raw)).toThrow(TrialSpecError);
  });

  it("parses the committed sample spec", () => {
    const raw = JSON.parse(readFileSync(new URL("../../scripts/flow-trial.sample.json", import.meta.url), "utf8"));
    const parsed = parseTrialSpec(raw);
    expect(parsed.shots).toHaveLength(5);
    expect(new Set(parsed.shots.map((shot) => shot.shotId)).size).toBe(5);
    for (const shot of parsed.shots) {
      expect(shot.promptText).not.toMatch(/[\r\n]/);
      expect(shot.promptText).not.toMatch(/\d{2,}|%|\$|₫|đ\b/); // no prices, percentages or quantities
    }
  });
});

describe("buildTrialJob", () => {
  it("fills the Task 11 defaults and a host_bridge-safe jobId", () => {
    const job = buildTrialJob(parseTrialSpec(spec()), NOW);
    expect(job).toEqual({
      jobId: "H0358-r1-trial-20261119T080509",
      sku: "H0358",
      round: 1,
      projectKey: "H0358",
      defaults: { aspectRatio: "9:16", imagesPerShot: 1, model: "Nano Banana 2.1", sendIntervalMs: 6000 },
      shots: [{ shotId: "S1", promptText: "Studio product photo", referenceImages: [NFC_NAME] }],
    });
    expect(isSafeJobId(job.jobId)).toBe(true);
  });

  it("lets the spec override sku, round, projectKey and defaults (Task 12 uses two products)", () => {
    const job = buildTrialJob(
      parseTrialSpec(spec({ sku: "A0123", round: 3, projectKey: "A0123-alt", defaults: { aspectRatio: "3:4", sendIntervalMs: 8000 } })),
      NOW,
    );
    expect(job.jobId).toBe("A0123-r3-trial-20261119T080509");
    expect(job.projectKey).toBe("A0123-alt");
    expect(job.defaults).toEqual({ aspectRatio: "3:4", imagesPerShot: TRIAL_DEFAULTS.imagesPerShot, model: TRIAL_DEFAULTS.model, sendIntervalMs: 8000 });
  });

  it("passes defaults.projectSwitchRestMs through only when the spec sets it", () => {
    expect(buildTrialJob(parseTrialSpec(spec()), NOW).defaults).not.toHaveProperty("projectSwitchRestMs");
    const job = buildTrialJob(parseTrialSpec(spec({ defaults: { projectSwitchRestMs: 0 } })), NOW);
    expect(job.defaults.projectSwitchRestMs).toBe(0);
  });

  it("passes defaults.restartBrowserOnProjectSwitch through only when the spec sets it", () => {
    expect(buildTrialJob(parseTrialSpec(spec()), NOW).defaults).not.toHaveProperty("restartBrowserOnProjectSwitch");
    const job = buildTrialJob(parseTrialSpec(spec({ defaults: { restartBrowserOnProjectSwitch: true } })), NOW);
    expect(job.defaults.restartBrowserOnProjectSwitch).toBe(true);
  });

  it("passes defaults.flowMode, agentBatchSize and promptStyle through only when the spec sets them (Task 18 gate)", () => {
    const plain = buildTrialJob(parseTrialSpec(spec()), NOW).defaults;
    expect(plain).not.toHaveProperty("flowMode");
    expect(plain).not.toHaveProperty("agentBatchSize");
    expect(plain).not.toHaveProperty("promptStyle");
    const job = buildTrialJob(parseTrialSpec(spec({ defaults: { flowMode: "agent", agentBatchSize: 3, promptStyle: "json" } })), NOW);
    expect(job.defaults).toMatchObject({ flowMode: "agent", agentBatchSize: 3, promptStyle: "json" });
    expect(buildTrialJob(parseTrialSpec(spec({ defaults: { flowMode: "direct" } })), NOW).defaults.flowMode).toBe("direct");
  });

  it.each([
    { flowMode: "canvas" },
    { agentBatchSize: 0 },
    { agentBatchSize: 6 },
    { agentBatchSize: 2.5 },
    { promptStyle: "yaml" },
  ])("refuses Agent defaults %j in a spec file", (defaults) => {
    expect(() => parseTrialSpec(spec({ defaults }))).toThrow(TrialSpecError);
  });

  it.each([1, "true"])("refuses restartBrowserOnProjectSwitch %j in a spec file", (value) => {
    expect(() => parseTrialSpec(spec({ defaults: { restartBrowserOnProjectSwitch: value } }))).toThrow(TrialSpecError);
  });

  it.each([-1, 3_600_001, 1.5])("refuses projectSwitchRestMs %j in a spec file", (value) => {
    expect(() => parseTrialSpec(spec({ defaults: { projectSwitchRestMs: value } }))).toThrow(TrialSpecError);
  });

  it("does not share reference arrays with the spec", () => {
    const parsed = parseTrialSpec(spec());
    const job = buildTrialJob(parsed, NOW);
    job.shots[0]?.referenceImages.push("x.jpg");
    expect(parsed.shots[0]?.referenceImages).toEqual([NFC_NAME]);
  });

  it("pads the UTC stamp", () => {
    expect(compactUtcStamp(new Date(Date.UTC(2027, 0, 2, 3, 4, 5)))).toBe("20270102T030405");
  });
});

describe("resolveReferenceForm", () => {
  it("keeps a path that exists as written", () => {
    expect(resolveReferenceForm(NFC_NAME, (p) => p === NFC_NAME)).toBe(NFC_NAME);
  });

  it("finds the NFC file when the spec was typed in NFD", () => {
    expect(NFD_NAME).not.toBe(NFC_NAME);
    expect(resolveReferenceForm(NFD_NAME, (p) => p === NFC_NAME)).toBe(NFC_NAME);
  });

  it("finds an NFD file when the spec was typed in NFC", () => {
    expect(resolveReferenceForm(NFC_NAME, (p) => p === NFD_NAME)).toBe(NFD_NAME);
  });

  it("returns null when no form exists", () => {
    expect(resolveReferenceForm(NFC_NAME, () => false)).toBeNull();
  });
});

const view = (status: string, shots: unknown[] | null, reason: unknown = null) =>
  readJobView({ jobId: "J1", status, queued_position: null, reason, manifest: shots === null ? null : { shots } });

const shot = (shotId: string, status: string, extra: Record<string, unknown> = {}) => ({
  shotId,
  status,
  files: [],
  flowMediaIds: [],
  seeds: [],
  durationMs: null,
  attempts: 0,
  ...extra,
});

describe("readJobView / exitCodeFor", () => {
  it("is 0 only when the job and every expected shot completed", () => {
    const done = view("completed", [shot("S1", "completed", { files: ["02_images/round_1/image_S1.png"], durationMs: 18000 })]);
    expect(exitCodeFor(done, 1)).toBe(ExitCode.OK);
  });

  it.each([
    ["a completed job with an errored shot", view("completed", [shot("S1", "completed"), shot("S2", "error")]), 2],
    ["a paused job", view("paused", [shot("S1", "pending")], { message_vi: "Cầu dao mở" }), 1],
    ["a manifest missing shots", view("completed", [shot("S1", "completed")]), 2],
    ["a failed job with no manifest", view("failed", null), 1],
    ["a cancelled job", view("cancelled", [shot("S1", "skipped")]), 1],
  ])("is non-zero for %s", (_label, jobView, expected) => {
    expect(exitCodeFor(jobView, expected)).toBe(ExitCode.NOT_ALL_COMPLETED);
  });

  it("reads reason and shot error message_vi", () => {
    const jobView = view("paused", [shot("S1", "error", { error: { code: "X", message_vi: "Prompt chạm bộ lọc an toàn", action_vi: "a" } })], {
      code: "FLOW_QUOTA",
      kind: "quota",
      message_vi: "Hết hạn mức",
      action_vi: "Chờ",
    });
    expect(jobView.reasonVi).toBe("Hết hạn mức");
    expect(jobView.shots[0]?.errorVi).toBe("Prompt chạm bộ lọc an toàn");
  });

  it("rejects a body that is not a job view", () => {
    expect(() => readJobView({ error: { code: "FLOW_JOB_NOT_FOUND" } })).toThrow(TrialSpecError);
  });
});

describe("polling and output", () => {
  it.each([
    ["completed", true],
    ["failed", true],
    ["paused", true],
    ["cancelled", true],
    ["queued", false],
    ["running", false],
  ])("stops polling on %s: %s", (status, expected) => {
    expect(shouldStopPolling(status)).toBe(expected);
  });

  it("prints one aligned row per shot with message_vi only", () => {
    const table = formatShotTable(
      view("completed", [
        shot("S1", "completed", { files: ["02_images/round_1/image_S1.png"], durationMs: 18000 }),
        shot("S10", "error", { error: { code: "X", message_vi: "Chưa nhận được ảnh sau 90 giây.", action_vi: "a" } }),
      ]),
    );
    const lines = table.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/^shot\s+status\s+files\s+durationMs\s+error$/);
    expect(lines[1]).toContain("image_S1.png");
    expect(lines[2]).toContain("Chưa nhận được ảnh sau 90 giây.");
    expect(table).not.toContain("action");
  });

  it("summarizes progress", () => {
    expect(progressLine(view("running", [shot("S1", "completed"), shot("S2", "running"), shot("S3", "pending")]), 3)).toBe(
      "running: 1/3 completed, 1 running, 1 pending",
    );
  });
});

describe("parseArgs", () => {
  it.each([
    [["spec.json"], { kind: "run", specPath: "spec.json", dryRun: false }],
    [["--dry-run", "spec.json"], { kind: "run", specPath: "spec.json", dryRun: true }],
    [["--health"], { kind: "health" }],
    [["--resume"], { kind: "resume" }],
    [["--cancel", "J1"], { kind: "cancel", jobId: "J1" }],
    [["--watch", "J1"], { kind: "watch", jobId: "J1", expectedShots: null }],
    [["--watch", "J1", "5"], { kind: "watch", jobId: "J1", expectedShots: 5 }],
  ])("parses %j", (argv, expected) => {
    expect(parseArgs(argv)).toEqual(expected);
  });

  it.each([[[]], [["--cancel"]], [["--watch", "J1", "zero"]], [["--bogus"]], [["a.json", "b.json"]], [["--health", "x"]], [["--dry-run"]], [["--dry-run", "--health"]]])(
    "rejects %j",
    (argv) => {
      expect(parseArgs(argv)).toBeNull();
    },
  );
});
