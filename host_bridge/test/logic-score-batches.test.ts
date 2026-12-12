import { describe, expect, it } from "vitest";
import { SCORING_MAX_IMAGE_BYTES } from "../src/logic/round-context.js";
import { planScoringBatches, SCORING_BATCH_SIZE } from "../src/logic/score-batches.js";

const MB = 1_000_000;
const images = (count: number, bytes: number) => Array.from({ length: count }, (_, i) => ({ index: i + 1, bytes }));

describe("planScoringBatches (NOUP-10, NOUP-11)", () => {
  it("takes 3 images per batch, in order", () => {
    expect(SCORING_BATCH_SIZE).toBe(3);
    expect(planScoringBatches({ reference_bytes: 1 * MB, images: images(6, 5.5 * MB) })).toEqual({ ok: true, batches: [[1, 2, 3], [4, 5, 6]] });
  });

  it("keeps two batches of 3 for small 1024 images, never one batch of 6", () => {
    expect(planScoringBatches({ reference_bytes: 1 * MB, images: images(6, 1.4 * MB) })).toEqual({ ok: true, batches: [[1, 2, 3], [4, 5, 6]] });
  });

  it("gives a batch fewer images when 3 images plus the references go over the budget", () => {
    const plan = planScoringBatches({ reference_bytes: 4 * MB, images: images(6, 5.5 * MB) });
    expect(plan).toEqual({ ok: true, batches: [[1, 2], [3, 4], [5, 6]] });
  });

  it("recomputes the batch size from each batch's own images, and keeps every index exactly once", () => {
    const mixed = [{ index: 1, bytes: 1 * MB }, { index: 2, bytes: 1 * MB }, { index: 3, bytes: 1 * MB }, { index: 4, bytes: 9 * MB }, { index: 5, bytes: 9 * MB }, { index: 6, bytes: 1 * MB }];
    const plan = planScoringBatches({ reference_bytes: 1 * MB, images: mixed });
    expect(plan).toEqual({ ok: true, batches: [[1, 2, 3], [4], [5, 6]] });
    if (plan.ok) {
      expect(plan.batches.flat()).toEqual([1, 2, 3, 4, 5, 6]);
      for (const batch of plan.batches) {
        const total = 1 * MB + batch.reduce((sum, no) => sum + (mixed.find((m) => m.index === no)?.bytes ?? 0), 0);
        expect(total).toBeLessThanOrEqual(SCORING_MAX_IMAGE_BYTES);
      }
    }
  });

  it("says which image cannot fit even alone, and what to do", () => {
    const plan = planScoringBatches({ reference_bytes: 10 * MB, images: [{ index: 1, bytes: 1 * MB }, { index: 2, bytes: 12 * MB }] });
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.error.code).toBe("SCORING_IMAGE_TOO_BIG");
      expect(plan.error.message_vi).toContain("Ảnh 2");
      expect(plan.error.action_vi).toMatch(/ảnh tham chiếu/);
      expect(plan.error.action_vi).toContain("01_analysis/reference");
      // A backslash path in a plain string once turned \r into a carriage return, so the message must hold no control character.
      expect([...`${plan.error.message_vi}${plan.error.action_vi}`].filter((char) => char.charCodeAt(0) < 32)).toEqual([]);
    }
  });

  it("refuses an empty list of images", () => {
    const plan = planScoringBatches({ reference_bytes: 0, images: [] });
    expect(plan.ok).toBe(false);
  });

  it("refuses a round with an image whose size cannot be read instead of guessing", () => {
    const plan = planScoringBatches({ reference_bytes: 1 * MB, images: [{ index: 1, bytes: null }, { index: 2, bytes: 1 * MB }] });
    expect(plan.ok).toBe(false);
  });
  it("refuses a round that lists the same image number twice", () => {
    const plan = planScoringBatches({ reference_bytes: 1 * MB, images: [{ index: 1, bytes: 1 * MB }, { index: 1, bytes: 1 * MB }] });
    expect(plan.ok).toBe(false);
    if (!plan.ok) expect(plan.error.code).toBe("SCORING_DUPLICATE_INDEX");
  });
});
