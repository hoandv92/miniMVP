import { describe, expect, it } from "vitest";
import { type PlannedShot, planAgentBatches } from "../../src/flow/agent/batches.js";
import { buildAgentBatchPrompt, MAX_AGENT_BATCH_CHARS, MAX_SHOT_LINE_CHARS, PromptStyle } from "../../src/flow/agent/prompt.js";

const MODEL = "Nano Banana 2.1";
const RATIO = "9:16";
const REFS = ["C:/camflow/sku/A0123/01_analysis/reference/ref_1.jpg"];
const OTHER_REFS = ["C:/camflow/sku/A0123/01_analysis/reference/ref_2.jpg"];
const LETTERS = "abcdefghijklmnopqrstuvwxyz";

function shot(index: number, overrides: Partial<PlannedShot> = {}): PlannedShot {
  return {
    shotId: `S${LETTERS[index] ?? "z"}`,
    promptText: `A bright product scene variant ${LETTERS[index] ?? "z"}.`,
    aspectRatio: RATIO,
    references: REFS,
    ...overrides,
  };
}

const shots = (count: number, overrides: Partial<PlannedShot> = {}) => Array.from({ length: count }, (_, index) => shot(index, overrides));
const ids = (batches: PlannedShot[][]) => batches.map((batch) => batch.map((entry) => entry.shotId));

describe("planAgentBatches", () => {
  it("splits a set of 6 into 3 + 3 with batch size 3 (amend 2026-11-19)", () => {
    const plan = planAgentBatches(shots(6), { batchSize: 3, model: MODEL });
    expect(ids(plan.batches)).toEqual([
      ["Sa", "Sb", "Sc"],
      ["Sd", "Se", "Sf"],
    ]);
    expect(plan.rejected).toEqual([]);
  });

  it("keeps shot order and puts the remainder in the last batch", () => {
    expect(ids(planAgentBatches(shots(5), { batchSize: 3, model: MODEL }).batches)).toEqual([
      ["Sa", "Sb", "Sc"],
      ["Sd", "Se"],
    ]);
    expect(planAgentBatches(shots(5), { batchSize: 5, model: MODEL }).batches).toHaveLength(1);
    expect(planAgentBatches(shots(4), { batchSize: 1, model: MODEL }).batches).toHaveLength(4);
  });

  it("no shots ⇒ no batch", () => {
    expect(planAgentBatches([], { batchSize: 3, model: MODEL })).toEqual({ batches: [], rejected: [] });
  });

  it(`splits further when a batch prompt would exceed ${MAX_AGENT_BATCH_CHARS} characters`, () => {
    const longModel = `Model ${"x".repeat(600)}`;
    // Each line close to the 480-character cap: 5 of them plus a long header do not fit in one Send.
    const scene = (index: number) => `${LETTERS[index]} ${"long scene words ".repeat(24)}`.slice(0, MAX_SHOT_LINE_CHARS - 60).trim();
    const input = Array.from({ length: 5 }, (_, index) => shot(index, { promptText: scene(index) }));
    expect(() => buildAgentBatchPrompt(input, { aspectRatio: RATIO, model: longModel })).toThrow();

    const plan = planAgentBatches(input, { batchSize: 5, model: longModel });

    expect(plan.rejected).toEqual([]);
    expect(plan.batches.length).toBeGreaterThan(1);
    expect(plan.batches.flat().map((entry) => entry.shotId)).toEqual(input.map((entry) => entry.shotId));
    for (const batch of plan.batches) {
      expect(batch.length).toBeLessThanOrEqual(5);
      expect(buildAgentBatchPrompt(batch, { aspectRatio: RATIO, model: longModel }).length).toBeLessThanOrEqual(MAX_AGENT_BATCH_CHARS);
    }
  });

  it("never mixes reference sets in one batch (every chip applies to every shot of a Send)", () => {
    const input = [shot(0), shot(1, { references: OTHER_REFS }), shot(2, { references: OTHER_REFS }), shot(3)];
    expect(ids(planAgentBatches(input, { batchSize: 5, model: MODEL }).batches)).toEqual([["Sa"], ["Sb", "Sc"], ["Sd"]]);
  });

  it("never mixes aspect ratios in one batch (one Settings per Send)", () => {
    const input = [shot(0), shot(1, { aspectRatio: "1:1" }), shot(2, { aspectRatio: "1:1" })];
    expect(ids(planAgentBatches(input, { batchSize: 5, model: MODEL }).batches)).toEqual([["Sa"], ["Sb", "Sc"]]);
  });

  it("a shot that cannot fit even alone is rejected with the prompt builder's Vietnamese error; the others still batch", () => {
    const hugeModel = `Model ${"y".repeat(2_400)}`;
    const long = shot(1, { promptText: "w".repeat(MAX_SHOT_LINE_CHARS - 70) });
    const plan = planAgentBatches([shot(0), long, shot(2)], { batchSize: 3, model: hugeModel, style: PromptStyle.JSON });
    expect(plan.rejected.map((entry) => entry.shotId)).toEqual(["Sb"]);
    expect(plan.rejected[0]?.error.code).toBe("AGENT_BATCH_TOO_LONG");
    expect(plan.rejected[0]?.error.message_vi.length).toBeGreaterThan(10);
    expect(plan.rejected[0]?.error.action_vi.length).toBeGreaterThan(10);
    expect(ids(plan.batches).flat()).toEqual(["Sa", "Sc"]);
  });

  it("honours the text prompt style when measuring", () => {
    const plan = planAgentBatches(shots(2), { batchSize: 3, model: MODEL, style: PromptStyle.TEXT });
    expect(ids(plan.batches)).toEqual([["Sa", "Sb"]]);
  });
});
