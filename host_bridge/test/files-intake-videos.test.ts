import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type IntakeFs, intakeSku } from "../src/files/intake.js";
import { moveIntakeVideos } from "../src/files/intake-videos.js";
import { listSkuVideos } from "../src/files/videos.js";
import { pickVideo } from "../src/logic/video.js";
import { VideoSkipReason } from "../src/logic/video-intake.js";

let root: string;

const sha = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

function seed(sku: string, files: Record<string, string>): void {
  const dir = join(root, "inbox", sku);
  mkdirSync(dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-vin-"));
  mkdirSync(join(root, "inbox"), { recursive: true });
  mkdirSync(join(root, "sku"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("intakeSku moves SKU_NN videos (VIN-1, VIN-3, VIN-5)", () => {
  it("moves right-named mp4 files into video\\ with unchanged content and leaves everything else alone", async () => {
    seed("T0101", {
      "T0101_01.mp4": "one",
      "T0101_02.mp4": "two!",
      "Chính 1.jpg": "img",
      "product_info.txt": "fanpages: k\n",
      "extra/T0101_03.mp4": "nested",
    });
    const before = sha(join(root, "inbox", "T0101", "T0101_01.mp4"));
    const result = await intakeSku(root, "T0101");
    const source = join(root, "sku", "T0101", "00_source");
    const video = join(root, "sku", "T0101", "video");
    expect(result.videos_moved).toEqual(["T0101_01.mp4", "T0101_02.mp4"]);
    expect(result.videos_skipped).toEqual([]);
    expect(sha(join(video, "T0101_01.mp4"))).toBe(before);
    expect(readFileSync(join(video, "T0101_02.mp4"), "utf8")).toBe("two!");
    expect(existsSync(join(source, "T0101_01.mp4"))).toBe(false);
    expect(existsSync(join(source, "T0101_02.mp4"))).toBe(false);
    expect(existsSync(join(source, "Chính 1.jpg"))).toBe(true);
    expect(existsSync(join(source, "product_info.txt"))).toBe(true);
    expect(existsSync(join(source, "extra", "T0101_03.mp4"))).toBe(true);
    expect(result.source_files.map((file) => file.path)).toEqual(["Chính 1.jpg", "extra/T0101_03.mp4", "product_info.txt"]);
    expect(result.videos_note_vi).toContain("Đã chuyển 2 video");
  });

  it("leaves a wrong-named or .mov video in 00_source and reports it", async () => {
    seed("T0102", { "T0102_1.mp4": "a", "T0102_01.mov": "b", "clip.mp4": "c", "T0102_05.mp4": "d" });
    const result = await intakeSku(root, "T0102");
    expect(result.videos_moved).toEqual(["T0102_05.mp4"]);
    expect(result.videos_skipped).toEqual([
      { file: "T0102_01.mov", reason: VideoSkipReason.NotMp4 },
      { file: "T0102_1.mp4", reason: VideoSkipReason.BadName },
      { file: "clip.mp4", reason: VideoSkipReason.BadName },
    ]);
    for (const name of ["T0102_1.mp4", "T0102_01.mov", "clip.mp4"]) {
      expect(existsSync(join(root, "sku", "T0102", "00_source", name))).toBe(true);
    }
    expect(result.videos_note_vi).toContain("bỏ qua 3");
  });

  it("answers empty lists and a null note when the SKU has no video", async () => {
    seed("T0103", { "a.jpg": "x" });
    const result = await intakeSku(root, "T0103");
    expect(result.videos_moved).toEqual([]);
    expect(result.videos_skipped).toEqual([]);
    expect(result.videos_note_vi).toBeNull();
  });
});

describe("moveIntakeVideos", () => {
  const realRename: IntakeFs = { rename: (from, to) => rename(from, to), cp: async () => undefined };

  function folders(): { source: string; video: string } {
    const source = join(root, "src");
    const video = join(root, "video");
    mkdirSync(source, { recursive: true });
    mkdirSync(video, { recursive: true });
    return { source, video };
  }

  it("never overwrites a file already in video\\ (VIN-4)", async () => {
    const { source, video } = folders();
    writeFileSync(join(source, "T0104_01.mp4"), "new");
    writeFileSync(join(video, "T0104_01.mp4"), "old");
    writeFileSync(join(source, "T0104_02.mp4"), "two");
    const result = await moveIntakeVideos("T0104", source, video, realRename);
    expect(result.moved).toEqual(["T0104_02.mp4"]);
    expect(result.skipped).toEqual([{ file: "T0104_01.mp4", reason: VideoSkipReason.AlreadyInVideo }]);
    expect(readFileSync(join(video, "T0104_01.mp4"), "utf8")).toBe("old");
    expect(readFileSync(join(source, "T0104_01.mp4"), "utf8")).toBe("new");
  });

  it("keeps going when one file is locked and names it with the error code (VIN-7)", async () => {
    const { source, video } = folders();
    writeFileSync(join(source, "T0105_01.mp4"), "one");
    writeFileSync(join(source, "T0105_02.mp4"), "two");
    writeFileSync(join(source, "T0105_03.mp4"), "three");
    const locked: IntakeFs = {
      rename: async (from, to) => {
        if (from.endsWith("T0105_02.mp4")) {
          throw Object.assign(new Error("busy"), { code: "EBUSY" });
        }
        await rename(from, to);
      },
      cp: async () => undefined,
    };
    const result = await moveIntakeVideos("T0105", source, video, locked);
    expect(result.moved).toEqual(["T0105_01.mp4", "T0105_03.mp4"]);
    expect(result.skipped).toEqual([{ file: "T0105_02.mp4", reason: VideoSkipReason.MoveFailed, detail: "EBUSY" }]);
    expect(existsSync(join(source, "T0105_02.mp4"))).toBe(true);
    expect(existsSync(join(video, "T0105_02.mp4"))).toBe(false);
  });
});

describe("moveIntakeVideos never throws once the SKU is taken in (VIN-7)", () => {
  const ops: IntakeFs = { rename: (from, to) => rename(from, to), cp: async () => undefined };

  it("reports an unreadable 00_source instead of throwing", async () => {
    const result = await moveIntakeVideos("T0107", join(root, "missing"), join(root, "video"), ops);
    expect(result.moved).toEqual([]);
    expect(result.skipped).toEqual([{ file: "00_source", reason: VideoSkipReason.MoveFailed, detail: "ENOENT" }]);
  });

  it("reports a target that cannot even be checked as a failed move of that file only", async () => {
    const source = join(root, "src");
    mkdirSync(source, { recursive: true });
    writeFileSync(join(source, "T0108_01.mp4"), "one");
    writeFileSync(join(root, "not-a-folder"), "x");
    const result = await moveIntakeVideos("T0108", source, join(root, "not-a-folder"), ops);
    expect(result.moved).toEqual([]);
    expect(result.skipped).toEqual([{ file: "T0108_01.mp4", reason: VideoSkipReason.MoveFailed, detail: expect.any(String) }]);
    expect(existsSync(join(source, "T0108_01.mp4"))).toBe(true);
  });
});

describe("intake then pick (VIN-6)", () => {
  it("a SKU_NN video taken in at intake is the one video the SKU posts with", async () => {
    seed("T0106", { "T0106_01.mp4": "clip-bytes", "product_info.txt": "fanpages: k\n" });
    await intakeSku(root, "T0106");
    const listed = await listSkuVideos(root, "T0106");
    expect(listed.video).toEqual([{ name: "T0106_01.mp4", path: "video/T0106_01.mp4", bytes: "clip-bytes".length }]);
    expect(listed.source).toEqual([]);
    const picked = pickVideo(listed);
    expect(picked.decision).toBe("use");
    expect(picked.file?.path).toBe("video/T0106_01.mp4");
  });
});
