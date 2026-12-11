import { describe, expect, it } from "vitest";
import { planIntakeVideos, VideoSkipReason, videoIntakeNote } from "../src/logic/video-intake.js";

describe("planIntakeVideos (VIN-2)", () => {
  it("takes SKU_NN.mp4, any case, NN of two or more digits", () => {
    const plan = planIntakeVideos("GF393", ["GF393_01.mp4", "GF393_12.MP4", "gf393_03.mp4", "GF393_100.mp4"]);
    expect(plan.move).toEqual(["GF393_01.mp4", "gf393_03.mp4", "GF393_12.MP4", "GF393_100.mp4"]);
    expect(plan.skip).toEqual([]);
  });

  it("orders by the number, not by the text", () => {
    expect(planIntakeVideos("GF393", ["GF393_10.mp4", "GF393_02.mp4", "GF393_01.mp4"]).move).toEqual(["GF393_01.mp4", "GF393_02.mp4", "GF393_10.mp4"]);
  });

  it("skips a video whose name does not follow SKU_NN, with the reason", () => {
    const names = ["GF393_1.mp4", "GF393-01.mp4", "GF393_01_final.mp4", "H0422_01.mp4", "GF393_a1.mp4"];
    const plan = planIntakeVideos("GF393", names);
    expect(plan.move).toEqual([]);
    expect(plan.skip).toEqual(names.map((file) => ({ file, reason: VideoSkipReason.BadName })));
  });

  it("accepts only .mp4: a right-named .mov is skipped as NotMp4", () => {
    const plan = planIntakeVideos("GF393", ["GF393_01.mov", "GF393_02.avi", "GF393_03.mkv"]);
    expect(plan.move).toEqual([]);
    expect(plan.skip).toEqual([
      { file: "GF393_01.mov", reason: VideoSkipReason.NotMp4 },
      { file: "GF393_02.avi", reason: VideoSkipReason.NotMp4 },
      { file: "GF393_03.mkv", reason: VideoSkipReason.NotMp4 },
    ]);
  });

  it("ignores files that are not videos at all", () => {
    const plan = planIntakeVideos("GF393", ["GF393_01.jpg", "product_info.txt", "GF393_01.mp4.txt", "readme"]);
    expect(plan).toEqual({ move: [], skip: [] });
  });

  it("treats the SKU as text, never as a pattern", () => {
    expect(planIntakeVideos("A.1", ["AX1_01.mp4", "A.1_01.mp4"]).move).toEqual(["A.1_01.mp4"]);
  });
});

describe("videoIntakeNote (VIN-9)", () => {
  it("is null when nothing was moved or skipped", () => {
    expect(videoIntakeNote([], [])).toBeNull();
  });

  it("names the number moved and each skipped file with its reason", () => {
    const note = videoIntakeNote(["GF393_01.mp4", "GF393_02.mp4"], [{ file: "GF393_1.mp4", reason: VideoSkipReason.BadName }]);
    expect(note).toContain("Đã chuyển 2 video");
    expect(note).toContain("GF393_1.mp4");
    expect(note).toContain("sai tên");
  });

  it("explains each skip reason, and the failure code of a move that failed", () => {
    const note = videoIntakeNote(
      [],
      [
        { file: "a.mov", reason: VideoSkipReason.NotMp4 },
        { file: "GF393_01.mp4", reason: VideoSkipReason.AlreadyInVideo },
        { file: "GF393_02.mp4", reason: VideoSkipReason.MoveFailed, detail: "EBUSY" },
      ],
    );
    expect(note).toContain("chỉ nhận .mp4");
    expect(note).toContain("đã có trong video");
    expect(note).toContain("EBUSY");
    expect(note).not.toContain("Đã chuyển");
  });
});
