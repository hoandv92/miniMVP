import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_PROMPT_LENGTH, MAX_REFERENCE_IMAGES, type FlowJobInput, type FlowShotInput, validateJob } from "../../src/flow/job/validate.js";

const DATA_ROOT = join("C:", "camflow-test");

function job(overrides: Partial<FlowJobInput> = {}): FlowJobInput {
  return {
    jobId: "A0123-r1-20261118T101500",
    sku: "A0123",
    round: 1,
    projectKey: "A0123",
    defaults: { aspectRatio: "3:4", imagesPerShot: 1, model: "model-x" },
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
