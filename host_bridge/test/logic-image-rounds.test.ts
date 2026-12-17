import { describe, expect, it } from "vitest";
import { DEFAULT_MAX_IMAGE_ROUNDS, EXPECTED_IMAGE_LONG_SIDE_PX, FULL_REDO_FEEDBACK, IMAGE_ROUND_REMINDER_FROM, nextRound, resolveImageSettings, restoreRound, roundNote } from "../src/logic/image-rounds.js";

describe("resolveImageSettings", () => {
  it("fills the defaults when the settings are empty", () => {
    expect(resolveImageSettings({})).toEqual({ ok: true, settings: { images_per_set: 6, max_image_rounds: 10, quick_reply_images: 6, start_round: 1, scale_anchor: "on" } });
  });

  it("reads settings.scale_anchor: on and off in any case, anything else is on with a warning (ANC-8)", () => {
    for (const [raw, mode] of [["on", "on"], [" OFF ", "off"], ["Off", "off"], [undefined, "on"], ["", "on"]] as const) {
      const result = resolveImageSettings({ scale_anchor: raw });
      expect(result).toMatchObject({ ok: true, settings: { scale_anchor: mode } });
      expect(result).not.toHaveProperty("warnings_vi");
    }
    for (const raw of ["maybe", "0", 1, true]) {
      const result = resolveImageSettings({ scale_anchor: raw });
      expect(result).toMatchObject({ ok: true, settings: { scale_anchor: "on" } });
      expect((result as { warnings_vi: string[] }).warnings_vi[0]).toMatch(/scale_anchor/);
    }
    expect(resolveImageSettings({ images_per_set: "", max_image_rounds: null })).toMatchObject({ ok: true, settings: { images_per_set: 6, max_image_rounds: 10 } });
  });

  it("reads numbers and numeric strings from the settings table", () => {
    expect(resolveImageSettings({ images_per_set: "4", max_image_rounds: 2, quick_reply_images: "3", start_round: 2 })).toEqual({
      ok: true,
      settings: { images_per_set: 4, max_image_rounds: 2, quick_reply_images: 3, start_round: 2, scale_anchor: "on" },
    });
  });

  it("refuses a setting that is not a whole number inside 1..20, naming it", () => {
    for (const bad of [0, 21, 2.5, "abc", -1]) {
      const result = resolveImageSettings({ max_image_rounds: bad });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("SETTING_INVALID");
        expect(result.error.message_vi).toContain("max_image_rounds");
      }
    }
    expect(resolveImageSettings({ images_per_set: 99 })).toMatchObject({ ok: false });
    expect(resolveImageSettings({ quick_reply_images: 0 })).toMatchObject({ ok: false });
  });

  it("start_round is at least 1 and never above max_image_rounds", () => {
    expect(resolveImageSettings({ max_image_rounds: 3, start_round: 9 })).toMatchObject({ settings: { start_round: 3 } });
    expect(resolveImageSettings({ start_round: 0 })).toMatchObject({ settings: { start_round: 1 } });
    expect(resolveImageSettings({ start_round: "x" })).toMatchObject({ settings: { start_round: 1 } });
    expect(resolveImageSettings({ start_round: 2.9 })).toMatchObject({ settings: { start_round: 2 } });
  });
});

describe("nextRound", () => {
  const items = [
    { image_no: 2, note: "tay méo" },
    { image_no: 4, note: "sai màu nắp" },
  ];

  it("a feedback round redoes the named images and carries the notes", () => {
    expect(nextRound({ round: 1, max_image_rounds: 3, images_per_set: 6, redo: [2, 4], items })).toEqual({
      has_more: true,
      next: { round: 2, redo_images: [2, 4], feedback_text: "Ảnh 2: tay méo; Ảnh 4: sai màu nắp" },
    });
  });

  it("a full redo redoes every image with the fixed instruction", () => {
    expect(nextRound({ round: 2, max_image_rounds: 3, images_per_set: 4, full_redo: true })).toEqual({
      has_more: true,
      next: { round: 3, redo_images: [1, 2, 3, 4], feedback_text: FULL_REDO_FEEDBACK },
    });
  });

  it("the last round has no next round", () => {
    expect(nextRound({ round: 3, max_image_rounds: 3, images_per_set: 6, full_redo: true }).has_more).toBe(false);
    expect(nextRound({ round: 4, max_image_rounds: 3, images_per_set: 6, redo: [1], items: [{ image_no: 1, note: "x" }] }).has_more).toBe(false);
  });
});

describe("restoreRound", () => {
  it("round 1 or a missing file restores nothing", () => {
    expect(restoreRound({ start_round: 1, images_per_set: 6, feedback: { redo_images: [2] } })).toEqual({ redo_images: null, feedback_text: "" });
    expect(restoreRound({ start_round: 2, images_per_set: 6, feedback: null })).toEqual({ redo_images: null, feedback_text: "" });
  });

  it("restores the redo list (cleaned to the set) and the notes from the previous feedback file", () => {
    expect(
      restoreRound({
        start_round: 2,
        images_per_set: 6,
        feedback: { redo_images: [2, "4", 9, 0, 2.5], items: [{ image_no: 2, note: "tay méo" }] },
      }),
    ).toEqual({ redo_images: [2, 4], feedback_text: "Ảnh 2: tay méo" });
  });

  it("falls back to the full-redo instruction, then to the raw text", () => {
    expect(restoreRound({ start_round: 3, images_per_set: 6, feedback: { choice: "redo", redo_images: [1, 2, 3, 4, 5, 6] } })).toEqual({
      redo_images: [1, 2, 3, 4, 5, 6],
      feedback_text: FULL_REDO_FEEDBACK,
    });
    expect(restoreRound({ start_round: 2, images_per_set: 6, feedback: { raw_text: "  nền rối  " } })).toEqual({ redo_images: null, feedback_text: "nền rối" });
  });
});

describe("open review rounds (IMG-4, amend 2026-12-02)", () => {
  it("the default safety cap is 10 rounds, so feedback at round 3 starts round 4", () => {
    expect(DEFAULT_MAX_IMAGE_ROUNDS).toBe(10);
    const settings = resolveImageSettings({});
    expect(settings.ok && settings.settings.max_image_rounds).toBe(10);
    expect(nextRound({ round: 3, max_image_rounds: 10, images_per_set: 6, redo: [3, 4], items: [] }).has_more).toBe(true);
    expect(nextRound({ round: 10, max_image_rounds: 10, images_per_set: 6, redo: [1], items: [] }).has_more).toBe(false);
  });

  it("reminds from round 3 and says when the round is the last one under the cap", () => {
    expect(roundNote({ round: 1, max_image_rounds: 10 })).toEqual({ note_vi: null });
    expect(roundNote({ round: 2, max_image_rounds: 10 })).toEqual({ note_vi: null });
    expect(roundNote({ round: IMAGE_ROUND_REMINDER_FROM, max_image_rounds: 10 }).note_vi).toMatch(/Đã 3 vòng/);
    expect(roundNote({ round: 4, max_image_rounds: 10 }).note_vi).toMatch(/Làm lại cả bộ|Lấy prompt/);
    expect(roundNote({ round: 10, max_image_rounds: 10 }).note_vi).toMatch(/vòng cuối.*max_image_rounds/);
  });

  it("warns about images under 2048 px (NOUP-3) and stays silent when every image is full size or no sizes are sent", () => {
    const full = [{ index: 1, width: 2048, height: 2048 }, { index: 2, width: EXPECTED_IMAGE_LONG_SIDE_PX, height: 2048 }];
    expect(roundNote({ round: 1, max_image_rounds: 10, images: full })).toEqual({ note_vi: null });
    expect(roundNote({ round: 1, max_image_rounds: 10, images: [] })).toEqual({ note_vi: null });
    const small = roundNote({ round: 1, max_image_rounds: 10, images: [{ index: 2, width: 1024, height: 1024 }, { index: 5, width: 1024, height: 1024 }, { index: 6, width: 2048, height: 2048 }] }).note_vi;
    expect(small).toContain("Ảnh 2, 5");
    expect(small).toContain("1024×1024");
    expect(small).toContain("flow_model");
    expect(small).not.toContain("6");
  });

  it("puts the size warning before the round reminder on the same note", () => {
    const note = roundNote({ round: 3, max_image_rounds: 10, images: [{ index: 1, width: 1024, height: 1024 }] }).note_vi ?? "";
    expect(note.indexOf("Ảnh 1")).toBeLessThan(note.indexOf("Đã 3 vòng"));
  });

  describe("watermark flags (WMK-7)", () => {
    const flags = (watermarks: { index: number; outcome: string; reason?: string }[]) => roundNote({ round: 1, max_image_rounds: 10, watermarks }).note_vi;

    it("stays silent when every image was cleaned, clean, or no result is sent", () => {
      expect(flags([{ index: 1, outcome: "removed" }, { index: 2, outcome: "clean" }])).toBeNull();
      expect(flags([])).toBeNull();
      expect(roundNote({ round: 1, max_image_rounds: 10 })).toEqual({ note_vi: null });
    });

    it("names each image still marked or unsure and why", () => {
      const note = flags([
        { index: 1, outcome: "removed" },
        { index: 2, outcome: "uncertain" },
        { index: 3, outcome: "ai_pill_detected" },
        { index: 4, outcome: "unsupported_size" },
        { index: 5, outcome: "uncertain" },
        { index: 6, outcome: "unsupported_format" },
      ]) ?? "";
      expect(note).toContain("ảnh 2, 5 chưa xoá được dấu");
      expect(note).toContain("ảnh 3 có viên AI");
      expect(note).toContain("ảnh 4 kích thước chưa hỗ trợ");
      expect(note).toContain("ảnh 6 định dạng chưa hỗ trợ");
      expect(note).not.toContain("1");
    });

    it("says the switch is off instead of claiming the mark could not be removed", () => {
      const note = flags([{ index: 2, outcome: "uncertain", reason: "disabled" }]) ?? "";
      expect(note).toContain("ảnh 2 chưa xoá (công tắc xoá dấu đang tắt)");
      expect(note).not.toContain("chưa xoá được dấu");
    });

    it("comes after the size warning and before the round reminder", () => {
      const note = roundNote({ round: 3, max_image_rounds: 10, images: [{ index: 1, width: 1024, height: 1024 }], watermarks: [{ index: 2, outcome: "uncertain" }] }).note_vi ?? "";
      expect(note.indexOf("chỉ 1024")).toBeLessThan(note.indexOf("chưa xoá được dấu"));
      expect(note.indexOf("chưa xoá được dấu")).toBeLessThan(note.indexOf("Đã 3 vòng"));
    });
  });
});

describe("roundNote names the Flow model behind the images (FMS-7)", () => {
  const MAIN = "Nano Banana 3";
  const SMALL = "Nano Banana 2.1";
  const note = (input: Record<string, unknown>) => roundNote({ round: 1, max_image_rounds: 10, ...input } as never).note_vi;
  const img = (index: number, side: number, extra: Record<string, unknown> = {}) => ({ index, width: side, height: side, ...extra });

  it("images made on the fallback model say so and why, with the model that ran out", () => {
    const text = note({ main_model: MAIN, preferred_model: MAIN, images: [img(1, 1024, { model: SMALL, model_reason: "fallback_quota" }), img(2, 1024, { model: SMALL, model_reason: "fallback_quota" }), img(3, 2048, { model: MAIN, model_reason: "preferred" })] });
    expect(text).toMatch(/Ảnh 1, 2 tạo bằng Nano Banana 2\.1 vì Nano Banana 3 hết hạn mức/);
    expect(text).not.toMatch(/chỉ 1024/);
    expect(text).not.toMatch(/Ảnh 3 tạo bằng/);
  });

  it("a size-sensitive SKU on its small model gets one info line and no 2048 warning", () => {
    const text = note({ main_model: MAIN, preferred_model: SMALL, size_sensitive: true, images: [img(1, 1024, { model: SMALL, model_reason: "preferred" }), img(2, 1024, { model: SMALL, model_reason: "preferred" })] });
    expect(text).toMatch(/Hàng nhạy cảm cỡ[^\n]*Ảnh 1, 2[^\n]*Nano Banana 2\.1|Hàng nhạy cảm cỡ[^\n]*ảnh 1, 2[^\n]*Nano Banana 2\.1/i);
    expect(text).not.toMatch(/chỉ 1024/);
  });

  it("a small image from the main model is still the old warning", () => {
    const text = note({ main_model: MAIN, preferred_model: MAIN, images: [img(1, 1024, { model: MAIN, model_reason: "preferred" })] });
    expect(text).toMatch(/Ảnh 1 chỉ 1024×1024 \(cần 2048\)/);
  });

  it("older jobs without model fields behave as before", () => {
    expect(note({ images: [img(1, 1024)] })).toMatch(/Ảnh 1 chỉ 1024×1024 \(cần 2048\)/);
    expect(note({ images: [img(1, 2048)] })).toBeNull();
  });

  it("a fallback line without the name of the model that ran out still reads well", () => {
    expect(note({ images: [img(1, 1024, { model: SMALL, model_reason: "fallback_quota" })] })).toMatch(/Ảnh 1 tạo bằng Nano Banana 2\.1 vì model chính hết hạn mức/);
  });
});
