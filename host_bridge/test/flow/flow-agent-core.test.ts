import { describe, expect, it } from "vitest";
import {
  AgentTrialError,
  batchReferences,
  buildAgentBatchPrompt,
  containsUnusualActivity,
  countPattern,
  isTurnComplete,
  MappedBy,
  MAX_AGENT_BATCH_CHARS,
  MAX_SHOT_LINE_CHARS,
  mapImagesToShots,
  modelIdOf,
  parseAgentTrialSpec,
  pastedMatches,
  similarityScore,
} from "../../scripts/flow-agent-core.js";
import { AGENT_PAGE_SCRIPTS } from "../../scripts/flow-agent-page.js";
import { FLOW_PATTERNS } from "../../src/flow/driver/selectors.js";

const OPTIONS = { aspectRatio: "9:16", model: "Nano Banana 2.1" };
const shots = [
  { shotId: "AG01", promptText: "the product standing on a pale oak table by a sunny window" },
  { shotId: "AG02", promptText: "the product on smooth grey concrete under soft studio light" },
  { shotId: "AG03", promptText: "the product among fresh green leaves on a white marble slab" },
];

describe("buildAgentBatchPrompt (spec 8.2 format, older tool header)", () => {
  it("writes the header and one [SHOT_ID] line per shot", () => {
    const prompt = buildAgentBatchPrompt(shots, OPTIONS);
    const lines = prompt.split("\n");
    expect(lines[0]).toBe(
      "Generate 3 separate 9:16 images (1 image per shot, 1x, nano-banana-2.1), STRICT 1:1 CLONE of ref product, VERBATIM JSON [SHOT_ID]:",
    );
    expect(lines[1]).toBe(`1. [SHOT_ID: AG01] Shot #1 (1x): {"Scene:":"${shots[0]?.promptText}"}`);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toMatch(/^3\. \[SHOT_ID: AG03\] Shot #3 \(1x\): /);
  });

  it("never mentions a face or a person in the header", () => {
    expect(buildAgentBatchPrompt(shots, OPTIONS)).not.toMatch(/face|person|model's/i);
  });

  it("refuses more than five shots, an empty batch, and prompts with digits, brackets or @", () => {
    const six = Array.from({ length: 6 }, (_, index) => ({ shotId: `S${index}`, promptText: "a plain product shot" }));
    expect(() => buildAgentBatchPrompt(six, OPTIONS)).toThrow(AgentTrialError);
    expect(() => buildAgentBatchPrompt([], OPTIONS)).toThrow(AgentTrialError);
    expect(() => buildAgentBatchPrompt([{ shotId: "S1", promptText: "two for 99k" }], OPTIONS)).toThrow(/chữ số/);
    expect(() => buildAgentBatchPrompt([{ shotId: "S1", promptText: "a [tag] here" }], OPTIONS)).toThrow(AgentTrialError);
    expect(() => buildAgentBatchPrompt([{ shotId: "S1", promptText: "ask @shop" }], OPTIONS)).toThrow(AgentTrialError);
  });

  it("refuses a shot line over 480 characters instead of cutting it", () => {
    const long = "a ".repeat(240);
    expect(() => buildAgentBatchPrompt([{ shotId: "S1", promptText: long }], OPTIONS)).toThrow(String(MAX_SHOT_LINE_CHARS));
  });

  it("keeps a full five-shot batch of maximum-length lines under the 2,800 limit", () => {
    // Each line at most 480 → 5 × 480 + header ≈ 2,530 < 2,800, so the per-line cap guards the batch cap.
    const prefix = '1. [SHOT_ID: S1] Shot #1 (1x): {"Scene:":""}'.length;
    const text = "b".repeat(MAX_SHOT_LINE_CHARS - prefix);
    const five = Array.from({ length: 5 }, (_, index) => ({ shotId: `S${index + 1}`, promptText: text }));
    const prompt = buildAgentBatchPrompt(five, OPTIONS);
    expect(prompt.length).toBeLessThanOrEqual(MAX_AGENT_BATCH_CHARS);
    for (const line of prompt.split("\n").slice(1)) expect(line.length).toBeLessThanOrEqual(MAX_SHOT_LINE_CHARS);
  });

  it("derives the model id like the older tool", () => {
    expect(modelIdOf("Nano Banana 2.1")).toBe("nano-banana-2.1");
  });
});

describe("similarityScore (older tool, whole-word bare id)", () => {
  const shot = shots[0] ?? { shotId: "AG01", promptText: "" };

  it("scores the [SHOT_ID] tag and the bare id as a whole word", () => {
    expect(similarityScore(shot, "1. [SHOT_ID: AG01] Shot #1 ...")).toBe(1000);
    expect(similarityScore(shot, "Scene for ag01: product on oak")).toBe(1000);
  });

  it("does not take an id that is only part of a longer id", () => {
    expect(similarityScore({ shotId: "AG1", promptText: "zzzz" }, "shot AG10 on concrete")).toBeLessThan(1000);
  });

  it("scores containment 500 and otherwise the share of shared long tokens", () => {
    expect(similarityScore(shot, `Photo: ${shot.promptText}, high detail`)).toBe(500);
    const partial = similarityScore(shot, "product standing near a window");
    expect(partial).toBeGreaterThan(0.35);
    expect(partial).toBeLessThan(1);
    expect(similarityScore(shot, "")).toBe(0);
  });
});

describe("mapImagesToShots (spec 8.4 step 9)", () => {
  it("maps by [SHOT_ID] whatever the arrival order", () => {
    const result = mapImagesToShots(shots, [
      { key: "m3", prompt: "[SHOT_ID: AG03] leaves" },
      { key: "m1", prompt: "[SHOT_ID: AG01] oak" },
    ]);
    expect(result.assignments.map((a) => [a.shotId, a.candidate.key, a.mappedBy])).toEqual([
      ["AG01", "m1", MappedBy.SHOT_ID],
      ["AG03", "m3", MappedBy.SHOT_ID],
    ]);
  });

  it("maps by prompt similarity at or above 0.35, else FIFO into the free shots", () => {
    const result = mapImagesToShots(shots, [
      { key: "x", prompt: null },
      { key: "y", prompt: "smooth grey concrete with soft studio light" },
      { key: "z", prompt: "unrelated words entirely" },
    ]);
    const byShot = Object.fromEntries(result.assignments.map((a) => [a.shotId, [a.candidate.key, a.mappedBy]]));
    expect(byShot.AG02).toEqual(["y", MappedBy.SIMILARITY]);
    expect(byShot.AG01).toEqual(["x", MappedBy.FIFO]);
    expect(byShot.AG03).toEqual(["z", MappedBy.FIFO]);
    expect(result.unassigned).toEqual([]);
  });

  it("dedupes by key and gives each shot at most one image; extras stay unassigned", () => {
    const result = mapImagesToShots(shots.slice(0, 1), [
      { key: "a", prompt: "[SHOT_ID: AG01]" },
      { key: "a", prompt: "[SHOT_ID: AG01] duplicate" },
      { key: "b", prompt: "[SHOT_ID: AG01] second" },
    ]);
    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0]?.candidate.key).toBe("a");
    expect(result.unassigned.map((c) => c.key)).toEqual(["b"]);
  });
});

describe("spec, references and text checks", () => {
  const batch = {
    sku: "H0358",
    round: 6,
    shots: [
      { shotId: "AG01", promptText: "p one", referenceImages: ["r/a.jpg", "r/b.jpg"] },
      { shotId: "AG02", promptText: "p two", referenceImages: ["r/b.jpg", "r/c.jpg"] },
    ],
  };

  it("parses a two-batch spec with defaults and rejects a third batch or duplicate ids", () => {
    const spec = parseAgentTrialSpec({ batches: [batch] });
    expect(spec.aspectRatio).toBe("9:16");
    expect(spec.model).toBe("Nano Banana 2.1");
    expect(() => parseAgentTrialSpec({ batches: [batch, { ...batch, shots: [] }] })).toThrow(AgentTrialError);
    expect(() => parseAgentTrialSpec({ batches: [batch, batch, batch] })).toThrow(AgentTrialError);
    expect(() => parseAgentTrialSpec({ batches: [batch, { ...batch, sku: "H0359" }] })).toThrow(/trùng/);
  });

  it("accepts an optional Flow Project URL to reuse and rejects any other URL", () => {
    const url = "https://flow.google.com/project/e40b5e78-f7c7-4416-813f-4b40dde0c872";
    expect(parseAgentTrialSpec({ batches: [{ ...batch, projectUrl: url }] }).batches[0]?.projectUrl).toBe(url);
    expect(() => parseAgentTrialSpec({ batches: [{ ...batch, projectUrl: "https://example.com/project/x" }] })).toThrow(AgentTrialError);
  });

  it("unions references in first-seen order", () => {
    expect(batchReferences(parseAgentTrialSpec({ batches: [batch] }).batches[0] ?? batch)).toEqual(["r/a.jpg", "r/b.jpg", "r/c.jpg"]);
  });

  it("spots unusual activity by reason code or sentence in any body", () => {
    expect(containsUnusualActivity('[7,null,[["type.googleapis.com/google.rpc.ErrorInfo",["PUBLIC_ERROR_UNUSUAL_ACTIVITY"]]]]')).toBe(true);
    expect(containsUnusualActivity("We noticed some unusual activity on your account")).toBe(true);
    expect(containsUnusualActivity('[["wrb.fr","ogiZ0b","[]"]]')).toBe(false);
  });

  it("counts completion sentences with the appendix A pattern", () => {
    const text = "I have generated 5 images for you.\nI've generated the requested image set\nI generated nothing";
    expect(countPattern(text, FLOW_PATTERNS.agentCompletion)).toBe(2);
  });

  it("accepts the pasted prompt split into paragraphs and refuses a doubled or partial paste", () => {
    const prompt = buildAgentBatchPrompt(shots, OPTIONS);
    expect(pastedMatches(` ${prompt.split("\n").join("\n\n")}`, prompt)).toBe(true);
    expect(pastedMatches(`${prompt}${prompt}`, prompt)).toBe(false);
    expect(pastedMatches(prompt.slice(0, 50), prompt)).toBe(false);
    expect(pastedMatches(null, prompt)).toBe(false);
  });

  it("agent page scripts are self-contained single arrow functions (tsx keepNames)", () => {
    for (const [name, script] of Object.entries(AGENT_PAGE_SCRIPTS)) {
      const source = script.toString();
      expect(source.match(/=>/g)?.length, name).toBe(1);
      expect(source, name).not.toMatch(/\bfunction\b|__name/);
    }
  });

  it("calls the turn complete on finished StreamChat or a new completion sentence", () => {
    expect(isTurnComplete({ streamCompleted: 1, streamPending: 0, completionCount: 0, completionBaseline: 0 })).toBe(true);
    expect(isTurnComplete({ streamCompleted: 1, streamPending: 1, completionCount: 0, completionBaseline: 0 })).toBe(false);
    expect(isTurnComplete({ streamCompleted: 0, streamPending: 0, completionCount: 2, completionBaseline: 1 })).toBe(true);
    expect(isTurnComplete({ streamCompleted: 0, streamPending: 0, completionCount: 1, completionBaseline: 1 })).toBe(false);
  });
});
