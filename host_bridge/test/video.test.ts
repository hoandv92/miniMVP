import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FilesError, FilesErrorCode } from "../src/files/errors.js";
import { PathGuardError } from "../src/files/paths.js";
import { listSkuVideos } from "../src/files/videos.js";
import { VIDEO_CHOICE_MAX, type VideoFile, pickVideo } from "../src/logic/video.js";

const file = (name: string, folder: "video" | "00_source" = "video", bytes = 1_000): VideoFile => ({ name, path: `${folder}/${name}`, bytes });

describe("pickVideo (VID-1)", () => {
  it("uses the only video of video\\", () => {
    const result = pickVideo({ sku: "GF393", video: [file("a.mp4")], source: [file("b.mp4", "00_source")] });
    expect(result).toMatchObject({ decision: "use", file: { path: "video/a.mp4" } });
  });

  it("asks to choose when video\\ holds several videos, at most VIDEO_CHOICE_MAX buttons", () => {
    const many = Array.from({ length: 11 }, (_, i) => file(`v${i + 1}.mp4`));
    const result = pickVideo({ sku: "GF393", video: many, source: [] });
    expect(result.decision).toBe("ask");
    expect(result.choices).toHaveLength(VIDEO_CHOICE_MAX);
    expect(result.message_vi).toContain("11");
  });

  it("falls back to 00_source when it holds exactly one video", () => {
    expect(pickVideo({ sku: "GF393", video: [], source: [file("only.mov", "00_source")] })).toMatchObject({ decision: "use", file: { path: "00_source/only.mov" } });
  });

  it("asks to copy one file into video\\ when 00_source holds several videos", () => {
    const result = pickVideo({ sku: "GF393", video: [], source: [file("x.mp4", "00_source"), file("y.mp4", "00_source")] });
    expect(result.decision).toBe("wait");
    expect(result.message_vi).toContain("x.mp4");
    expect(result.message_vi).toContain("video");
    expect(result.message_vi).toContain("/video GF393");
  });

  it("waits with the three ways to add a video when there is none", () => {
    const result = pickVideo({ sku: "GF393", video: [], source: [] });
    expect(result.decision).toBe("wait");
    expect(result.message_vi).toContain("20 MB");
    expect(result.message_vi).toContain("GF393");
  });
});

describe("listSkuVideos (VID-1)", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "camflow-videos-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const put = (rel: string, bytes = 10) => {
    const target = join(root, "sku", "GF393", ...rel.split("/"));
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, Buffer.alloc(bytes));
  };

  it("lists .mp4 and .mov (any case) in video\\ and 00_source\\ only, with sizes, sorted by name", async () => {
    put("video/b.MP4", 30);
    put("video/a.mov", 20);
    put("video/notes.txt");
    put("00_source/c.mp4", 40);
    put("00_source/clip.avi");
    put("00_source/sub/d.mp4");
    put("02_images/e.mp4");
    const result = await listSkuVideos(root, "GF393");
    expect(result.video).toEqual([
      { name: "a.mov", path: "video/a.mov", bytes: 20 },
      { name: "b.MP4", path: "video/b.MP4", bytes: 30 },
    ]);
    expect(result.source).toEqual([{ name: "c.mp4", path: "00_source/c.mp4", bytes: 40 }]);
  });

  it("returns empty lists when the folders do not exist yet", async () => {
    mkdirSync(join(root, "sku", "GF393"), { recursive: true });
    expect(await listSkuVideos(root, "GF393")).toEqual({ sku: "GF393", video: [], source: [] });
  });

  it("refuses an unknown SKU and a bad SKU", async () => {
    const missing = await listSkuVideos(root, "GF394").catch((error: unknown) => error);
    expect(missing).toBeInstanceOf(FilesError);
    expect((missing as FilesError).code).toBe(FilesErrorCode.SkuNotFound);
    await expect(listSkuVideos(root, "../x")).rejects.toBeInstanceOf(PathGuardError);
  });
});
