import { describe, expect, it } from "vitest";
import { PROMPT_MESSAGE_MAX, latestPrompts, promptMessages } from "../src/logic/prompts.js";

const script = (round: number, shots: number[]) => ({
  round,
  script: { scene_id: "s", story_vi: "x", shots: shots.map((shot_no) => ({ shot_no, purpose_vi: `Ảnh ${shot_no} v${round}`, prompt_en: `prompt ${shot_no} round ${round}` })) },
});

describe("latestPrompts (IMG-4)", () => {
  it("keeps, for each image, the prompt of the latest round that made it", () => {
    const prompts = latestPrompts([script(1, [1, 2, 3, 4, 5, 6]), script(3, [3, 4]), script(2, [1, 2, 3, 4])]);
    expect(prompts.map((p) => [p.image_no, p.round])).toEqual([
      [1, 2],
      [2, 2],
      [3, 3],
      [4, 3],
      [5, 1],
      [6, 1],
    ]);
    expect(prompts[2]?.prompt_en).toBe("prompt 3 round 3");
  });

  it("ignores broken scripts and shots without a prompt", () => {
    expect(latestPrompts([{ round: 1, script: null }, { round: 2, script: { shots: [{ shot_no: 1 }] } }])).toEqual([]);
  });
});

describe("promptMessages (IMG-4)", () => {
  const prompts = latestPrompts([script(1, [1, 2, 3, 4, 5, 6]), script(2, [3])]);

  it("one image: a single message with its round and purpose", () => {
    const result = promptMessages({ sku: "H0372", prompts, image_no: 3 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.messages).toHaveLength(1);
    expect(result.messages[0]).toMatch(/H0372 · Ảnh 3 \(vòng 2\)/);
    expect(result.messages[0]).toContain("prompt 3 round 2");
  });

  it("the whole set; long text is split into messages under the Telegram limit, never inside a prompt", () => {
    const long = latestPrompts([{ round: 1, script: { shots: [1, 2, 3, 4, 5, 6].map((shot_no) => ({ shot_no, purpose_vi: "p", prompt_en: "x".repeat(1500) })) } }]);
    const result = promptMessages({ sku: "H0372", prompts: long, image_no: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.messages.length).toBeGreaterThan(1);
    for (const message of result.messages) expect(message.length).toBeLessThanOrEqual(PROMPT_MESSAGE_MAX);
    expect(result.messages.join("\n").match(/x{1500}/g)).toHaveLength(6);
  });

  it("an image without a prompt, or no prompt at all, is a clear answer", () => {
    expect(promptMessages({ sku: "H0372", prompts, image_no: 9 })).toMatchObject({ ok: false, message_vi: expect.stringMatching(/Ảnh 9/) });
    expect(promptMessages({ sku: "H0372", prompts: [], image_no: null })).toMatchObject({ ok: false, message_vi: expect.stringMatching(/chưa có prompt/) });
  });
});
