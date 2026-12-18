import { describe, expect, it } from "vitest";
import { buildAgentBatchPrompt as buildTrialPrompt } from "../../scripts/flow-agent-core.js";
import {
  AgentPromptError,
  AgentPromptErrorCode,
  buildAgentBatchPrompt,
  MAX_AGENT_BATCH_CHARS,
  MAX_AGENT_BATCH_SHOTS,
  MAX_AGENT_REFERENCE_CHIPS,
  MAX_SHOT_LINE_CHARS,
  modelIdOf,
  PromptStyle,
} from "../../src/flow/agent/prompt.js";

/*
 * Production batch prompt (Flow spec 8.2/8.3, amended FLW-3): the format that ran 20/20 in the Agent JSON trial
 * (docs/runbook/flow-trial.md), moved out of scripts/flow-agent-core.ts.
 */

const OPTIONS = { aspectRatio: "9:16", model: "Nano Banana 2.1" };
const shots = [
  { shotId: "AG01", promptText: "the product standing on a pale oak table by a sunny window" },
  { shotId: "AG02", promptText: "the product on smooth grey concrete under soft studio light" },
  { shotId: "AG03", promptText: "the product among fresh green leaves on a white marble slab" },
];

function promptError(run: () => unknown): AgentPromptError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AgentPromptError);
    const typed = error as AgentPromptError;
    expect(typed.message_vi.length).toBeGreaterThan(10);
    expect(typed.action_vi.length).toBeGreaterThan(10);
    return typed;
  }
  throw new Error("expected an AgentPromptError");
}

describe("limits (spec 8.3)", () => {
  it("are the values the trial ran with", () => {
    expect(MAX_AGENT_BATCH_SHOTS).toBe(5);
    expect(MAX_SHOT_LINE_CHARS).toBe(850); // raised 2026-12-18 after the length trial (lines up to 1,870 characters went through)
    expect(MAX_AGENT_BATCH_CHARS).toBe(2800);
    expect(MAX_AGENT_REFERENCE_CHIPS).toBe(10);
  });
});

describe("buildAgentBatchPrompt, JSON style (default)", () => {
  it("writes the header and one [SHOT_ID] line per shot with a one-key JSON scene", () => {
    const lines = buildAgentBatchPrompt(shots, OPTIONS).split("\n");
    expect(lines).toEqual([
      "Generate 3 separate 9:16 images (1 image per shot, 1x, nano-banana-2.1), STRICT 1:1 CLONE of ref product, VERBATIM JSON [SHOT_ID]:",
      `1. [SHOT_ID: AG01] Shot #1 (1x): {"Scene:":"${shots[0]?.promptText}"}`,
      `2. [SHOT_ID: AG02] Shot #2 (1x): {"Scene:":"${shots[1]?.promptText}"}`,
      `3. [SHOT_ID: AG03] Shot #3 (1x): {"Scene:":"${shots[2]?.promptText}"}`,
    ]);
  });

  it("defaults to JSON and trims the scene text", () => {
    expect(buildAgentBatchPrompt(shots, { ...OPTIONS, style: PromptStyle.JSON })).toBe(buildAgentBatchPrompt(shots, OPTIONS));
    const padded = buildAgentBatchPrompt([{ shotId: "AG01", promptText: "  a calm scene  " }], OPTIONS);
    expect(padded.split("\n")[1]).toBe('1. [SHOT_ID: AG01] Shot #1 (1x): {"Scene:":"a calm scene"}');
  });

  it("never mentions a face or a person", () => {
    expect(buildAgentBatchPrompt(shots, OPTIONS)).not.toMatch(/face|person/i);
  });

  it("derives the model id like the older tool", () => {
    expect(modelIdOf(" Nano  Banana 2.1 ")).toBe("nano-banana-2.1");
  });
});

describe("buildAgentBatchPrompt, text style (optional)", () => {
  it("writes numbered sentences with their [SHOT_ID] and no JSON", () => {
    const lines = buildAgentBatchPrompt(shots, { ...OPTIONS, style: PromptStyle.TEXT }).split("\n");
    expect(lines[0]).toBe(
      "Generate 3 separate 9:16 images (1 image per shot, 1x, nano-banana-2.1), STRICT 1:1 CLONE of ref product, one image per numbered line, keep each [SHOT_ID]:",
    );
    expect(lines[2]).toBe(`2. [SHOT_ID: AG02] ${shots[1]?.promptText}`);
    expect(lines.join("\n")).not.toMatch(/JSON|\{/);
  });
});

describe("buildAgentBatchPrompt refuses instead of cutting (typed Vietnamese errors)", () => {
  it("refuses an empty batch and more than five shots", () => {
    const six = Array.from({ length: 6 }, (_, index) => ({ shotId: `S${index}`, promptText: "a plain product shot" }));
    expect(promptError(() => buildAgentBatchPrompt([], OPTIONS)).code).toBe(AgentPromptErrorCode.BatchSize);
    expect(promptError(() => buildAgentBatchPrompt(six, OPTIONS)).code).toBe(AgentPromptErrorCode.BatchSize);
  });

  it("refuses digits, square brackets, @ and line breaks in the scene text, naming the shot", () => {
    for (const promptText of ["two for 99k", "a [tag] here", "a ] alone", "ask @shop", "line one\nline two", "carriage\rreturn"]) {
      const error = promptError(() => buildAgentBatchPrompt([{ shotId: "S1", promptText }], OPTIONS));
      expect(error.code).toBe(AgentPromptErrorCode.SceneForbiddenChars);
      expect(error.message_vi).toContain("S1");
    }
  });

  it("refuses an empty scene", () => {
    expect(promptError(() => buildAgentBatchPrompt([{ shotId: "S1", promptText: "   " }], OPTIONS)).code).toBe(
      AgentPromptErrorCode.SceneEmpty,
    );
  });

  it("refuses an invalid or duplicated shot id (the [SHOT_ID] is the mapping key)", () => {
    for (const shotId of ["", "1abc", "has space", "x".repeat(33), "a]b"]) {
      expect(promptError(() => buildAgentBatchPrompt([{ shotId, promptText: "a scene" }], OPTIONS)).code).toBe(
        AgentPromptErrorCode.ShotIdInvalid,
      );
    }
    const duplicated = [
      { shotId: "AG01", promptText: "a scene" },
      { shotId: "AG01", promptText: "another scene" },
    ];
    expect(promptError(() => buildAgentBatchPrompt(duplicated, OPTIONS)).code).toBe(AgentPromptErrorCode.ShotIdDuplicate);
  });

  it("accepts a line of exactly the cap and refuses one more character", () => {
    const prefix = '1. [SHOT_ID: S1] Shot #1 (1x): {"Scene:":""}'.length;
    const exact = buildAgentBatchPrompt([{ shotId: "S1", promptText: "b".repeat(MAX_SHOT_LINE_CHARS - prefix) }], OPTIONS);
    expect(exact.split("\n")[1]?.length).toBe(MAX_SHOT_LINE_CHARS);
    const error = promptError(() =>
      buildAgentBatchPrompt([{ shotId: "S1", promptText: "b".repeat(MAX_SHOT_LINE_CHARS - prefix + 1) }], OPTIONS),
    );
    expect(error.code).toBe(AgentPromptErrorCode.ShotLineTooLong);
    expect(error.message_vi).toContain(String(MAX_SHOT_LINE_CHARS));
  });

  it("counts the JSON escaping of quotes in the line length", () => {
    const prefix = '1. [SHOT_ID: S1] Shot #1 (1x): {"Scene:":""}'.length;
    // Each quote becomes \" in JSON: the raw text fits, the encoded line does not.
    const quoted = `"${"b".repeat(MAX_SHOT_LINE_CHARS - prefix - 2)}"`;
    expect(promptError(() => buildAgentBatchPrompt([{ shotId: "S1", promptText: quoted }], OPTIONS)).code).toBe(
      AgentPromptErrorCode.ShotLineTooLong,
    );
  });

  it("refuses a batch over 2,800 characters", () => {
    const prefix = '1. [SHOT_ID: S1] Shot #1 (1x): {"Scene:":""}'.length;
    const text = "b".repeat(MAX_SHOT_LINE_CHARS - prefix);
    const three = Array.from({ length: 3 }, (_, index) => ({ shotId: `S${index + 1}`, promptText: text }));
    expect(buildAgentBatchPrompt(three, OPTIONS).length).toBeLessThanOrEqual(MAX_AGENT_BATCH_CHARS);
    const five = Array.from({ length: 5 }, (_, index) => ({ shotId: `S${index + 1}`, promptText: text }));
    const error = promptError(() => buildAgentBatchPrompt(five, OPTIONS));
    expect(error.code).toBe(AgentPromptErrorCode.BatchTooLong);
    expect(error.message_vi).toContain(String(MAX_AGENT_BATCH_CHARS));
  });

  it("refuses an empty aspect ratio or model", () => {
    expect(promptError(() => buildAgentBatchPrompt(shots, { ...OPTIONS, aspectRatio: " " })).code).toBe(AgentPromptErrorCode.HeaderInvalid);
    expect(promptError(() => buildAgentBatchPrompt(shots, { ...OPTIONS, model: "" })).code).toBe(AgentPromptErrorCode.HeaderInvalid);
  });
});

describe("the trial script uses the production builder", () => {
  it("produces the same prompt text in both styles", () => {
    expect(buildTrialPrompt(shots, OPTIONS)).toBe(buildAgentBatchPrompt(shots, OPTIONS));
    const text = { ...OPTIONS, style: PromptStyle.TEXT };
    expect(buildTrialPrompt(shots, text)).toBe(buildAgentBatchPrompt(shots, text));
  });
});

describe("length experiment override (trial only)", () => {
  const long = [{ shotId: "AG01", promptText: "x".repeat(MAX_SHOT_LINE_CHARS) }];

  it("production defaults still refuse a line over the cap", () => {
    expect(() => buildAgentBatchPrompt(long, OPTIONS)).toThrow(AgentPromptError);
  });

  it("maxLineChars and maxBatchChars raise the caps for one call only", () => {
    expect(buildAgentBatchPrompt(long, { ...OPTIONS, maxLineChars: 2000, maxBatchChars: 3200 })).toContain("x".repeat(MAX_SHOT_LINE_CHARS));
    expect(() => buildAgentBatchPrompt(long, OPTIONS)).toThrow(AgentPromptError);
  });

  it("still refuses a line over the raised cap", () => {
    expect(() => buildAgentBatchPrompt(long, { ...OPTIONS, maxLineChars: 600, maxBatchChars: 3200 })).toThrow(AgentPromptError);
  });
});

