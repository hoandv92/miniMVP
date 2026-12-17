import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  agentBatchSizeOf,
  DEFAULT_AGENT_BATCH_SIZE,
  DEFAULT_FLOW_MODE,
  FlowMode,
  flowModeOf,
  MAX_PROMPT_LENGTH,
  MAX_REFERENCE_IMAGES,
  type FlowJobInput,
  type FlowShotInput,
  promptStyleOf,
  validateJob,
} from "../../src/flow/job/validate.js";

const DATA_ROOT = join("C:", "camflow-test");

function job(overrides: Partial<FlowJobInput> = {}): FlowJobInput {
  return {
    jobId: "A0123-r1-20261118T101500",
    sku: "A0123",
    round: 1,
    projectKey: "A0123",
    // Direct Canvas: these tests predate flow_mode and use numeric shot ids, which Agent batches refuse.
    defaults: { aspectRatio: "3:4", imagesPerShot: 1, model: "model-x", flowMode: FlowMode.DIRECT },
    shots: [
      { shotId: "1", promptText: "A product on a table.", referenceImages: ["01_analysis/reference/ref_1.jpg"] },
      { shotId: "2", promptText: "Close-up shot.", referenceImages: ["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.jpg"] },
    ],
    ...overrides,
  };
}

function shotAt(input: FlowJobInput, index: number): FlowShotInput {
  const shot = input.shots[index];
  if (!shot) throw new Error(`test setup: no shot at ${index}`);
  return shot;
}

const allExist = () => true;
const run = (input: FlowJobInput, fileExists: (path: string) => boolean = allExist) => validateJob(input, { dataRoot: DATA_ROOT, fileExists });

describe("validateJob", () => {
  it("accepts a clean job and resolves reference paths under the SKU folder", () => {
    const result = run(job());
    expect(result.jobIssues).toEqual([]);
    expect(result.shotIssues).toEqual({});
    expect(result.shots[0]?.referencePaths[0]).toBe(join(DATA_ROOT, "sku", "A0123", "01_analysis", "reference", "ref_1.jpg"));
    expect(result.outputDir).toBe(join(DATA_ROOT, "sku", "A0123", "02_images", "round_1"));
  });

  it("rejects the whole job when shotId repeats", () => {
    const input = job();
    input.shots[1] = { ...shotAt(input, 1), shotId: "1" };
    const { jobIssues } = run(input);
    expect(jobIssues.map((issue) => issue.code)).toContain("SHOT_ID_DUPLICATE");
  });

  it("rejects the whole job with no shots", () => {
    expect(run(job({ shots: [] })).jobIssues.map((issue) => issue.code)).toContain("JOB_EMPTY");
  });

  it("rejects an invalid SKU or round", () => {
    expect(run(job({ sku: "a-1" })).jobIssues.map((issue) => issue.code)).toContain("SKU_INVALID");
    expect(run(job({ round: 0 })).jobIssues.map((issue) => issue.code)).toContain("ROUND_INVALID");
  });

  it("rejects shot ids that are not safe file name parts", () => {
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), shotId: "../x" };
    expect(run(input).jobIssues.map((issue) => issue.code)).toContain("SHOT_ID_INVALID");
  });

  it(`rejects more than ${MAX_REFERENCE_IMAGES} reference images on one shot`, () => {
    const refs = Array.from({ length: MAX_REFERENCE_IMAGES + 1 }, (_, i) => `01_analysis/reference/r${i}.jpg`);
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), referenceImages: refs };
    const result = run(input);
    expect(result.shotIssues["1"]?.map((issue) => issue.code)).toContain("TOO_MANY_REFERENCES");
    expect(result.shotIssues["2"]).toBeUndefined();
  });

  it(`rejects a prompt longer than ${MAX_PROMPT_LENGTH} characters, and an empty one`, () => {
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), promptText: "x".repeat(MAX_PROMPT_LENGTH + 1) };
    input.shots[1] = { ...shotAt(input, 1), promptText: "   " };
    const result = run(input);
    expect(result.shotIssues["1"]?.map((issue) => issue.code)).toContain("PROMPT_TOO_LONG");
    expect(result.shotIssues["2"]?.map((issue) => issue.code)).toContain("PROMPT_EMPTY");
  });

  it("rejects a prompt that spans several lines", () => {
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), promptText: "line one\nline two" };
    expect(run(input).shotIssues["1"]?.map((issue) => issue.code)).toContain("PROMPT_MULTILINE");
  });

  it("rejects imagesPerShot outside 1-4", () => {
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), imagesPerShot: 5 };
    expect(run(input).shotIssues["1"]?.map((issue) => issue.code)).toContain("IMAGES_PER_SHOT_INVALID");
  });

  it("marks only the affected shot when a reference file is missing, before touching Flow", () => {
    const missing = join(DATA_ROOT, "sku", "A0123", "01_analysis", "reference", "ref_2.jpg");
    const result = run(job(), (path) => path !== missing);
    expect(result.jobIssues).toEqual([]);
    expect(result.shotIssues["1"]).toBeUndefined();
    const issue = result.shotIssues["2"]?.[0];
    expect(issue?.code).toBe("REFERENCE_MISSING");
    expect(issue?.message_vi).toContain("ref_2.jpg");
    expect(issue?.action_vi.length).toBeGreaterThan(0);
  });

  it("refuses reference paths that escape the SKU folder", () => {
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), referenceImages: ["../A0999/secret.jpg", "C:\\Windows\\win.ini", "\\\\server\\share\\x.jpg"] };
    const result = run(input);
    const codes = result.shotIssues["1"]?.map((issue) => issue.code) ?? [];
    expect(codes.filter((code) => code === "REFERENCE_PATH_INVALID")).toHaveLength(3);
  });

  it("refuses reference files that are not images", () => {
    const input = job();
    input.shots[0] = { ...shotAt(input, 0), referenceImages: ["01_analysis/brief.json"] };
    expect(run(input).shotIssues["1"]?.map((issue) => issue.code)).toContain("REFERENCE_NOT_IMAGE");
  });

  it("every issue explains the cause and the action in Vietnamese", () => {
    const input = job({ sku: "bad", round: 0, shots: [{ shotId: "1", promptText: "", referenceImages: ["x/../../y.jpg"] }] });
    const result = run(input);
    const all = [...result.jobIssues, ...Object.values(result.shotIssues).flat()];
    expect(all.length).toBeGreaterThan(0);
    for (const issue of all) {
      expect(issue.message_vi.length).toBeGreaterThan(10);
      expect(issue.action_vi.length).toBeGreaterThan(10);
    }
  });
});

/* ---------- flow_mode and Agent batches (FLW-3, FLW-7, Task 16) ---------- */

function agentJob(overrides: Partial<FlowJobInput["defaults"]> = {}, shots?: FlowShotInput[]): FlowJobInput {
  return {
    jobId: "A0123-r1-20261119T101500",
    sku: "A0123",
    round: 1,
    projectKey: "A0123",
    defaults: { aspectRatio: "9:16", imagesPerShot: 1, model: "Nano Banana 2.1", ...overrides },
    shots: shots ?? [
      { shotId: "S1", promptText: "A product on a wooden table.", referenceImages: ["01_analysis/reference/ref_1.jpg"] },
      { shotId: "S2", promptText: "Close-up of the product label.", referenceImages: ["01_analysis/reference/ref_1.jpg"] },
    ],
  };
}

const jobCodes = (input: FlowJobInput) => run(input).jobIssues.map((issue) => issue.code);

describe("validateJob: flow_mode", () => {
  it("accepts a fallback model, a non-empty text, and refuses anything else (FMS-2)", () => {
    expect(jobCodes(agentJob({ fallbackModel: "Nano Banana 3" }))).toEqual([]);
    for (const bad of ["", "   ", 3, null]) {
      expect(jobCodes(agentJob({ fallbackModel: bad as never }))).toContain("FALLBACK_MODEL_INVALID");
    }
  });

  it("defaults to agent mode, batch size 3 and the JSON prompt style", () => {
    expect(DEFAULT_FLOW_MODE).toBe(FlowMode.AGENT);
    expect(DEFAULT_AGENT_BATCH_SIZE).toBe(3);
    const input = agentJob();
    expect(flowModeOf(input)).toBe("agent");
    expect(agentBatchSizeOf(input)).toBe(3);
    expect(promptStyleOf(input)).toBe("json");
    const result = run(input);
    expect(result.jobIssues).toEqual([]);
    expect(result.shotIssues).toEqual({});
  });

  it("accepts flowMode direct and agent, agentBatchSize 1-5 and promptStyle text", () => {
    expect(jobCodes(agentJob({ flowMode: "direct" }))).toEqual([]);
    for (const size of [1, 2, 3, 4, 5]) expect(jobCodes(agentJob({ agentBatchSize: size }))).toEqual([]);
    expect(jobCodes(agentJob({ promptStyle: "text" }))).toEqual([]);
    expect(promptStyleOf(agentJob({ promptStyle: "text" }))).toBe("text");
  });

  it.each(["canvas", "", "AGENT", 1, null])("rejects flowMode %j with FLOW_MODE_INVALID", (value) => {
    const result = run(agentJob({ flowMode: value as never }));
    const issue = result.jobIssues.find((entry) => entry.code === "FLOW_MODE_INVALID");
    expect(issue?.message_vi).toContain("chế độ");
    expect(issue?.action_vi).toContain("settings.flow_mode");
  });

  it.each([0, 6, 2.5, "3", -1, Number.NaN])("rejects agentBatchSize %j with AGENT_BATCH_SIZE_INVALID", (value) => {
    const result = run(agentJob({ agentBatchSize: value as never }));
    const issue = result.jobIssues.find((entry) => entry.code === "AGENT_BATCH_SIZE_INVALID");
    expect(issue?.action_vi).toContain("settings.flow_agent_batch_size");
  });

  it("checks agentBatchSize even in direct mode (a bad setting is reported, not ignored)", () => {
    expect(jobCodes(agentJob({ flowMode: "direct", agentBatchSize: 9 }))).toContain("AGENT_BATCH_SIZE_INVALID");
  });

  it("rejects an unknown promptStyle with PROMPT_STYLE_INVALID", () => {
    expect(jobCodes(agentJob({ promptStyle: "yaml" as never }))).toContain("PROMPT_STYLE_INVALID");
  });
});

describe("validateJob: Agent mode needs", () => {
  it("one image per shot: imagesPerShot other than 1 rejects the whole job", () => {
    expect(jobCodes(agentJob({ imagesPerShot: 2 }))).toContain("AGENT_IMAGES_PER_SHOT_INVALID");
    const input = agentJob();
    input.shots[1] = { ...shotAt(input, 1), imagesPerShot: 4 };
    const issue = run(input).jobIssues.find((entry) => entry.code === "AGENT_IMAGES_PER_SHOT_INVALID");
    expect(issue?.message_vi).toContain("S2");
    expect(issue?.action_vi).toContain("1");
  });

  it("direct mode keeps 1-4 images per shot", () => {
    expect(jobCodes(agentJob({ flowMode: "direct", imagesPerShot: 2 }))).toEqual([]);
  });

  it("a model name (the batch header names it): missing or blank rejects the job", () => {
    expect(jobCodes(agentJob({ model: undefined }))).toContain("AGENT_MODEL_MISSING");
    expect(jobCodes(agentJob({ model: "  " }))).toContain("AGENT_MODEL_MISSING");
    expect(jobCodes(agentJob({ flowMode: "direct", model: undefined }))).toEqual([]);
  });

  it("shot ids usable as [SHOT_ID] keys: a numeric id errors that shot only", () => {
    const input = agentJob();
    input.shots[0] = { ...shotAt(input, 0), shotId: "2" };
    const result = run(input);
    expect(result.jobIssues).toEqual([]);
    expect(result.shotIssues["2"]?.map((issue) => issue.code)).toContain("AGENT_SHOT_ID_INVALID");
    expect(result.shotIssues.S2).toBeUndefined();
  });

  it("scene text without digits, brackets or @ (numbers never go into a prompt)", () => {
    const input = agentJob();
    input.shots[0] = { ...shotAt(input, 0), promptText: "Sale price 199k on a table." };
    expect(run(input).shotIssues.S1?.map((issue) => issue.code)).toContain("AGENT_SCENE_FORBIDDEN_CHARS");
  });

  it("a shot line within 480 characters including its [SHOT_ID] wrapper", () => {
    const input = agentJob();
    input.shots[0] = { ...shotAt(input, 0), promptText: "a".repeat(MAX_PROMPT_LENGTH - 10) };
    const codes = run(input).shotIssues.S1?.map((issue) => issue.code) ?? [];
    expect(codes).toContain("AGENT_SHOT_LINE_TOO_LONG");
    expect(codes).not.toContain("PROMPT_TOO_LONG");
  });

  it("at least one reference image per shot (the Agent clones the reference product)", () => {
    const input = agentJob();
    input.shots[1] = { ...shotAt(input, 1), referenceImages: [] };
    const issue = run(input).shotIssues.S2?.find((entry) => entry.code === "AGENT_REFERENCE_REQUIRED");
    expect(issue?.message_vi).toContain("S2");
  });

  it("an empty prompt is reported once (PROMPT_EMPTY), not twice", () => {
    const input = agentJob();
    input.shots[0] = { ...shotAt(input, 0), promptText: " " };
    expect(run(input).shotIssues.S1?.map((issue) => issue.code)).toEqual(["PROMPT_EMPTY"]);
  });
});

describe("validateJob on a versioned image set (IMG-3, amend 2026-12-02)", () => {
  const skuDir = join(DATA_ROOT, "sku", "A0123");

  it("set 1 gives exactly the old round folder", () => {
    const result = run(job({ set: 1 }));
    expect(result.jobIssues).toEqual([]);
    expect(result.outputDir).toBe(join(skuDir, "02_images", "round_1"));
    expect(result.outputDir).toBe(run(job()).outputDir);
    expect(result.skuDir).toBe(skuDir);
  });

  it("writes set 02 under 02_images/set_02/round_<n>, inside the SKU's images area", () => {
    const result = run(job({ set: 2, round: 3 }));
    expect(result.jobIssues).toEqual([]);
    expect(result.outputDir).toBe(join(skuDir, "02_images", "set_02", "round_3"));
    expect(result.outputDir?.startsWith(`${join(skuDir, "02_images")}${sep}`)).toBe(true);
  });

  it("rejects the whole job when set is not a whole number 1..99", () => {
    for (const set of [0, 100, 1.5, -2, "02" as unknown as number]) {
      const result = run(job({ set }));
      expect(result.jobIssues.map((issue) => issue.code)).toContain("SET_INVALID");
      expect(result.outputDir).toBeNull();
    }
  });

  it("still refuses references outside the SKU folder for a set 02 job", () => {
    const input = job({ set: 2 });
    input.shots[0] = { ...shotAt(input, 0), referenceImages: ["../B0001/00_source/a.jpg"] };
    const result = run(input);
    expect(result.shotIssues["1"]?.map((issue) => issue.code)).toContain("REFERENCE_PATH_INVALID");
  });
});
