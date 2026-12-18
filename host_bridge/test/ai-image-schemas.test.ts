import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { validateAi } from "../src/logic/ai-schemas/index.js";
import { validateScores } from "../src/logic/ai-schemas/scores.js";
import { validateScript } from "../src/logic/ai-schemas/script.js";
import { promptMaxChars } from "../src/logic/scale-anchor.js";

const CANDIDATES = ["cafe_morning", "home_desk", "outdoor_park", "studio_minimal", "night_street"];
const SCRIPT_CTX = { candidate_scene_ids: CANDIDATES };

/** Distinct words so default shots never repeat a prompt (IMG-7); Agent prompts may not hold digits. */
const ANGLES = ["front view", "side view", "top view", "low angle", "close detail", "wide view", "back view", "diagonal view"];

function makeShot(shotNo: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    shot_no: shotNo,
    scene_id: "cafe_morning",
    purpose_vi: `Góc chụp số ${shotNo} làm rõ dáng sản phẩm`,
    prompt_en: `Clean lifestyle photo of the matte black bag on a wooden cafe table, ${ANGLES[(shotNo - 1) % ANGLES.length]}, soft morning window light, shallow depth of field`,
    aspect_ratio: "3:4",
    ...overrides,
  };
}

/** A full set uses three scenes (IMG-5); shot n gets the scene at its position. */
const SET_SCENES = ["cafe_morning", "cafe_morning", "home_desk", "home_desk", "outdoor_park", "outdoor_park"];

function goodScript(shotNumbers: readonly number[] = [1, 2, 3, 4, 5, 6]): Record<string, unknown> {
  return {
    scene_id: "cafe_morning",
    story_vi: "Nhân viên văn phòng mang túi đi làm buổi sáng, gọn nhẹ và lịch sự.",
    shots: shotNumbers.map((n) => makeShot(n, { scene_id: SET_SCENES[n - 1] ?? "cafe_morning" })),
  };
}

function makeScore(imageNo: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    image_no: imageNo,
    pass: true,
    issues: [],
    confidence: 0.92,
    ...overrides,
  };
}

function goodScores(imageNumbers: readonly number[] = [1, 2, 3, 4, 5, 6]): Record<string, unknown> {
  return {
    images: imageNumbers.map((n) => makeScore(n)),
  };
}

const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe("validateScript with a scale anchor (ANC-4)", () => {
  const person = "young slim Khmer woman, fair warm skin, chic outfit, alone holding the bag. Real-life setting, natural uncluttered background.";
  const filler = (length: number) => `${person} ${"calm light ".repeat(Math.ceil(length / 11))}`.slice(0, length).trimEnd();
  const one = (promptEn: string) => ({ scene_id: "cafe_morning", story_vi: "Nhân viên văn phòng mang túi.", shots: [makeShot(1, { prompt_en: promptEn })] });
  const CTX = { ...SCRIPT_CTX, expected_shots: [1] };

  it("a person prompt that fits alone but not with the anchor sentence is refused only when the anchor is on", () => {
    const prompt = filler(700); // fits the 850-character line alone (with the wrists sentence), not with the anchor sentence too
    expect(validateScript(one(prompt), CTX)).toEqual([]);
    expect(codes(validateScript(one(prompt), { ...CTX, scale_anchor: true }))).toContain("PROMPT_TOO_LONG");
    expect(validateScript(one(prompt), { ...CTX, scale_anchor: false })).toEqual([]);
  });

  it("the room promptMaxChars(true) promises is really enough, and a prompt without a person is not charged for the sentence", () => {
    expect(validateScript(one(filler(promptMaxChars(true))), { ...CTX, scale_anchor: true })).toEqual([]);
    const object = "Matte black bag on a wooden table, soft morning window light. Real-life setting, natural uncluttered background. ".repeat(3).slice(0, 330).trimEnd();
    expect(validateScript(one(object), { ...CTX, scale_anchor: true })).toEqual([]);
  });

  it("a person prompt of the full told length still fits without an anchor, with the wrists sentence reserved (ANC-12)", () => {
    expect(validateScript(one(filler(promptMaxChars(false))), CTX)).toEqual([]);
  });

  it("the digit rule is untouched with the anchor on", () => {
    expect(codes(validateScript(one(`${person} for 2 people`), { ...CTX, scale_anchor: true }))).toContain("PROMPT_AGENT_FORBIDDEN_CHARS");
  });

  it("validate-ai accepts scale_anchor in its context (ANC-4)", () => {
    const result = validateAi("script", one(filler(700)), { ...CTX, scale_anchor: true });
    expect(result.ok).toBe(false);
    expect(codes(result.ok ? [] : result.errors)).toContain("PROMPT_TOO_LONG");
  });
});

describe("validateScript repeated prompts (IMG-7)", () => {
  const withPrompts = (prompts: readonly string[]) => ({
    ...goodScript(),
    shots: prompts.map((prompt, i) => makeShot(i + 1, { scene_id: SET_SCENES[i], prompt_en: prompt })),
  });
  const six = ["a red bag front", "a red bag side", "a red bag top", "a red bag low", "a red bag close", "a red bag wide"];

  it("accepts six different prompts", () => {
    expect(validateScript(withPrompts(six), SCRIPT_CTX)).toEqual([]);
  });

  it("refuses two identical prompts and names the shots", () => {
    const found = validateScript(withPrompts([six[0]!, six[1]!, six[0]!, ...six.slice(3)]), SCRIPT_CTX).filter((i) => i.code === "PROMPT_DUPLICATE");
    expect(found).toHaveLength(1);
    expect(found[0]?.message_vi).toContain("1");
    expect(found[0]?.message_vi).toContain("3");
  });

  it("refuses prompts that differ only by case or whitespace", () => {
    expect(codes(validateScript(withPrompts([six[0]!, "  A RED   bag side ", six[2]!, six[3]!, six[4]!, "a red bag   SIDE"]), SCRIPT_CTX))).toContain("PROMPT_DUPLICATE");
  });

  it("a partial redo of two different shots is valid, of two identical shots is not", () => {
    const partial = (a: string, b: string) => ({ ...goodScript([2, 4]), shots: [makeShot(2, { prompt_en: a }), makeShot(4, { prompt_en: b })] });
    expect(validateScript(partial("one view", "other view"), { ...SCRIPT_CTX, expected_shots: [2, 4] })).toEqual([]);
    expect(codes(validateScript(partial("same view", "same view"), { ...SCRIPT_CTX, expected_shots: [2, 4] }))).toContain("PROMPT_DUPLICATE");
  });
});

describe("validateScript scenes per set (IMG-5)", () => {
  const withScenes = (scenes: readonly string[], prompts: readonly string[] = []) => ({
    ...goodScript(),
    shots: scenes.map((scene, i) => makeShot(i + 1, { scene_id: scene, ...(prompts[i] ? { prompt_en: prompts[i] } : {}) })),
  });
  const PERSON = "young slim Khmer woman, alone, wearing a light blue blouse, the bag sits at hip height";

  it("accepts two or three scenes in a full set", () => {
    expect(validateScript(withScenes(["cafe_morning", "cafe_morning", "cafe_morning", "home_desk", "home_desk", "home_desk"]), SCRIPT_CTX)).toEqual([]);
    expect(validateScript(goodScript(), SCRIPT_CTX)).toEqual([]);
  });

  it("refuses a full set with one scene, or with four", () => {
    expect(codes(validateScript(withScenes(Array(6).fill("cafe_morning")), SCRIPT_CTX))).toContain("SCENES_PER_SET_INVALID");
    expect(codes(validateScript(withScenes(["cafe_morning", "home_desk", "outdoor_park", "studio_minimal", "cafe_morning", "home_desk"]), SCRIPT_CTX))).toContain("SCENES_PER_SET_INVALID");
  });

  it("refuses a shot without scene_id, or with a scene that is not a candidate", () => {
    const missing = goodScript() as { shots: Record<string, unknown>[] };
    delete missing.shots[2]?.scene_id;
    expect(codes(validateScript(missing, SCRIPT_CTX))).toContain("SHOT_SCENE_ID_INVALID");
    const unknown = withScenes(["cafe_morning", "cafe_morning", "beach_sunset", "home_desk", "home_desk", "home_desk"]);
    expect(codes(validateScript(unknown, SCRIPT_CTX))).toContain("SCENE_ID_NOT_CANDIDATE");
  });

  it("refuses person shots that all sit in one scene", () => {
    const prompts = [undefined, PERSON, PERSON, undefined, PERSON, undefined].map((p, i) => `${p ?? "Clean photo of the bag on a table"}, ${ANGLES[i]}`);
    const oneScene = withScenes(["cafe_morning", "cafe_morning", "cafe_morning", "home_desk", "cafe_morning", "home_desk"], prompts);
    expect(codes(validateScript(oneScene, SCRIPT_CTX))).toContain("PERSON_SHOTS_ONE_SCENE");
    const spread = withScenes(["cafe_morning", "cafe_morning", "home_desk", "home_desk", "cafe_morning", "home_desk"], prompts);
    expect(validateScript(spread, SCRIPT_CTX)).toEqual([]);
  });

  it("the top scene_id must be one of the shots' scenes", () => {
    const stray = { ...goodScript(), scene_id: "night_street" };
    expect(codes(validateScript(stray, SCRIPT_CTX))).toContain("SCENE_ID_NOT_IN_SHOTS");
  });

  it("the workflow always sends expected_shots: a list of every shot of the set is still a full set, a shorter one a partial redo", () => {
    const oneScene = withScenes(Array(6).fill("cafe_morning"));
    const all = { ...SCRIPT_CTX, expected_shots: [1, 2, 3, 4, 5, 6], images_per_set: 6 };
    expect(codes(validateScript(oneScene, all))).toContain("SCENES_PER_SET_INVALID");
    expect(validateScript(goodScript(), all)).toEqual([]);
    expect(codes(validateScript(withScenes(Array(6).fill("cafe_morning")), { ...SCRIPT_CTX, expected_shots: [1, 2, 3, 4, 5, 6] }))).toContain("SCENES_PER_SET_INVALID"); // images_per_set defaults to 6
    const partial = { ...goodScript([2, 4]), shots: [makeShot(2, { scene_id: "home_desk" }), makeShot(4, { scene_id: "home_desk" })], scene_id: "home_desk" };
    expect(validateScript(partial, { ...SCRIPT_CTX, expected_shots: [2, 4], images_per_set: 6 })).toEqual([]);
  });

  it("a partial redo may use one scene", () => {
    expect(validateScript(goodScript([2, 4]), { ...SCRIPT_CTX, expected_shots: [2, 4] })).toEqual([]);
    const one = { ...goodScript([2, 4]), shots: [makeShot(2, { scene_id: "home_desk" }), makeShot(4, { scene_id: "home_desk" })], scene_id: "home_desk" };
    expect(validateScript(one, { ...SCRIPT_CTX, expected_shots: [2, 4] })).toEqual([]);
  });
});

describe("validateScript", () => {
  it("accepts a valid 6-shot script and a partial redo script", () => {
    expect(validateScript(goodScript(), SCRIPT_CTX)).toEqual([]);
    expect(validateScript(goodScript([2, 4]), { ...SCRIPT_CTX, expected_shots: [2, 4] })).toEqual([]);
  });

  it("rejects prompts whose wrapped Agent JSON line exceeds the line cap", () => {
    const rawTooLong = goodScript([1]);
    rawTooLong.shots = [makeShot(1, { prompt_en: "a".repeat(851) })];
    expect(codes(validateScript(rawTooLong, { ...SCRIPT_CTX, expected_shots: [1] }))).toContain("PROMPT_TOO_LONG");

    // 820 chars raw is under 850, but wrapped as `1. [SHOT_ID: S1] Shot #1 (1x): {"Scene:":"..."}` exceeds 850.
    const wrappedTooLong = goodScript([1]);
    wrappedTooLong.shots = [makeShot(1, { prompt_en: "a".repeat(820) })];
    expect(codes(validateScript(wrappedTooLong, { ...SCRIPT_CTX, expected_shots: [1] }))).toContain("PROMPT_TOO_LONG");

    // Same 820-char prompt is accepted in direct mode.
    expect(validateScript(wrappedTooLong, { ...SCRIPT_CTX, expected_shots: [1], flow_mode: "direct" })).toEqual([]);
  });

  it("rejects multiline prompts, @ mentions, and agent forbidden chars (digits or brackets)", () => {
    const multiline = goodScript([1]);
    multiline.shots = [makeShot(1, { prompt_en: "First line\nSecond line" })];
    expect(codes(validateScript(multiline, { ...SCRIPT_CTX, expected_shots: [1] }))).toContain("PROMPT_MULTILINE");

    const withAt = goodScript([1]);
    withAt.shots = [makeShot(1, { prompt_en: "Product held by @model in bright studio" })];
    expect(codes(validateScript(withAt, { ...SCRIPT_CTX, expected_shots: [1] }))).toContain("PROMPT_FORBIDDEN_AT");

    for (const badPrompt of ["Close up with 2 straps visible", "Bag [front view] on marble desk"]) {
      const withAgentChars = goodScript([1]);
      withAgentChars.shots = [makeShot(1, { prompt_en: badPrompt })];
      expect(codes(validateScript(withAgentChars, { ...SCRIPT_CTX, expected_shots: [1] }))).toContain("PROMPT_AGENT_FORBIDDEN_CHARS");
      expect(validateScript(withAgentChars, { ...SCRIPT_CTX, expected_shots: [1], flow_mode: "direct" })).toEqual([]);
    }
  });

  it("accepts a shot without aspect_ratio: the Flow ratio comes from settings.image_aspect_ratio (IMG-2, FLW-9)", () => {
    const noRatio = goodScript([1, 2]);
    noRatio.shots = [1, 2].map((n) => {
      const { aspect_ratio: _dropped, ...shot } = makeShot(n);
      return shot;
    });
    expect(validateScript(noRatio, { ...SCRIPT_CTX, expected_shots: [1, 2] })).toEqual([]);
  });

  it("checks scene_id against candidate_scene_ids, shot numbers, aspect_ratio, and money in Vietnamese text", () => {
    const badScene = goodScript();
    badScene.scene_id = "beach_sunset";
    expect(codes(validateScript(badScene, SCRIPT_CTX))).toContain("SCENE_ID_NOT_CANDIDATE");

    const missingShot = goodScript([1, 2, 3, 4, 5]);
    expect(codes(validateScript(missingShot, SCRIPT_CTX))).toContain("SHOTS_MISMATCH");

    const duplicateShot = goodScript([1, 2, 3, 4, 5, 5]);
    expect(codes(validateScript(duplicateShot, SCRIPT_CTX))).toContain("SHOTS_MISMATCH");

    const wrongRedoShot = goodScript([2, 3]);
    expect(codes(validateScript(wrongRedoShot, { ...SCRIPT_CTX, expected_shots: [2, 4] }))).toContain("SHOTS_MISMATCH");

    const badRatio = goodScript([1]);
    badRatio.shots = [makeShot(1, { aspect_ratio: "2:3" })];
    expect(codes(validateScript(badRatio, { ...SCRIPT_CTX, expected_shots: [1] }))).toContain("ASPECT_RATIO_INVALID");

    const moneyStory = goodScript([1]);
    moneyStory.story_vi = "Túi đẹp giá chỉ 29$ cho dân văn phòng.";
    const storyIssues = validateScript(moneyStory, { ...SCRIPT_CTX, expected_shots: [1] });
    expect(codes(storyIssues)).toContain("MONEY_IN_TEXT");
    expect(storyIssues.find((issue) => issue.code === "MONEY_IN_TEXT")?.path).toBe("story_vi");

    const moneyPurpose = goodScript([1]);
    moneyPurpose.shots = [makeShot(1, { purpose_vi: "Ảnh ưu đãi 50k" })];
    const purposeIssues = validateScript(moneyPurpose, { ...SCRIPT_CTX, expected_shots: [1] });
    expect(codes(purposeIssues)).toContain("MONEY_IN_TEXT");
    expect(purposeIssues.find((issue) => issue.code === "MONEY_IN_TEXT")?.path).toBe("shots[0].purpose_vi");
  });

  it("reports missing fields when validating the real Gemini text-json fixture as script", () => {
    const envelope = JSON.parse(readFileSync(new URL("./fixtures/gemini/text-json.json", import.meta.url), "utf8")) as {
      body: { candidates: { content: { parts: { text: string }[] } }[] };
    };
    const payload = JSON.parse(envelope.body.candidates[0]?.content.parts[0]?.text ?? "{}");
    const result = validateAi("script", payload, SCRIPT_CTX);
    expect(result.ok).toBe(false);
    expect(codes(result.errors)).toEqual(expect.arrayContaining(["SCENE_ID_INVALID", "STORY_INVALID", "SHOTS_MISMATCH"]));
  });

  it("gives every issue non-empty Vietnamese message_vi and action_vi", () => {
    for (const issue of validateScript({}, SCRIPT_CTX)) {
      expect(issue.message_vi).not.toBe("");
      expect(issue.action_vi).not.toBe("");
    }
  });
});

describe("validateScores", () => {
  it("accepts valid scores for 6 images and for expected_shots", () => {
    expect(validateScores(goodScores())).toEqual([]);
    expect(validateScores(goodScores([2, 4]), { expected_shots: [2, 4] })).toEqual([]);
  });

  it("rejects missing or duplicate image_no, bad confidence, non-boolean pass, and invalid issues", () => {
    expect(codes(validateScores(goodScores([1, 2, 3, 4, 5])))).toContain("IMAGES_MISMATCH");
    expect(codes(validateScores(goodScores([1, 2, 3, 4, 5, 5])))).toContain("IMAGES_MISMATCH");

    for (const badConfidence of [-0.1, 1.1, Number.NaN, "0.5"]) {
      const bad = goodScores([1]);
      bad.images = [makeScore(1, { confidence: badConfidence })];
      expect(codes(validateScores(bad, { expected_shots: [1] }))).toContain("CONFIDENCE_OUT_OF_RANGE");
    }

    const badPass = goodScores([1]);
    badPass.images = [makeScore(1, { pass: "yes" })];
    expect(codes(validateScores(badPass, { expected_shots: [1] }))).toContain("PASS_INVALID");

    const badIssues = goodScores([1]);
    badIssues.images = [makeScore(1, { issues: ["sai màu", 123] })];
    expect(codes(validateScores(badIssues, { expected_shots: [1] }))).toContain("ISSUES_INVALID");
  });

  it("dispatches script and scores through validateAi", () => {
    expect(validateAi("script", goodScript(), SCRIPT_CTX)).toEqual({ ok: true, errors: [] });
    expect(validateAi("scores", goodScores())).toEqual({ ok: true, errors: [] });
  });
});
