import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FilesErrorCode } from "../src/files/errors.js";
import { openSkuVideo } from "../src/files/videos.js";

async function readAll(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Buffer));
  return Buffer.concat(chunks);
}

describe("openSkuVideo (LCH-1, P5 Task 7)", () => {
  let root: string;
  const bytes = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "camflow-read-video-"));
    mkdirSync(join(root, "sku", "GF393", "video"), { recursive: true });
    mkdirSync(join(root, "sku", "GF393", "00_source", "deep"), { recursive: true });
    mkdirSync(join(root, "sku", "GF393", "03_content"), { recursive: true });
    writeFileSync(join(root, "sku", "GF393", "video", "clip.mp4"), bytes);
    writeFileSync(join(root, "sku", "GF393", "00_source", "raw.MOV"), bytes.subarray(0, 10));
    writeFileSync(join(root, "sku", "GF393", "00_source", "deep", "x.mp4"), bytes);
    writeFileSync(join(root, "sku", "GF393", "03_content", "a.mp4"), bytes);
    writeFileSync(join(root, "sku", "GF393", "video", "note.txt"), "x");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("streams the exact bytes of the whole file with its size and type", async () => {
    const video = await openSkuVideo(root, "GF393", "video/clip.mp4");
    expect(video).toMatchObject({ sku: "GF393", path: "video/clip.mp4", name: "clip.mp4", size: 1000, offset: 0, length: 1000, content_type: "video/mp4" });
    expect((await readAll(video.stream)).equals(bytes)).toBe(true);
  });

  it("streams the tail from an offset with the right length", async () => {
    const video = await openSkuVideo(root, "GF393", "video/clip.mp4", { offset: 600 });
    expect(video.length).toBe(400);
    const tail = await readAll(video.stream);
    expect(tail.length).toBe(400);
    expect(tail.equals(bytes.subarray(600))).toBe(true);
  });

  it("reads a .mov in 00_source", async () => {
    const video = await openSkuVideo(root, "GF393", "00_source/raw.MOV");
    expect(video).toMatchObject({ path: "00_source/raw.MOV", size: 10, content_type: "video/quicktime" });
    expect((await readAll(video.stream)).length).toBe(10);
  });

  it("refuses paths outside the two video folders, non-videos, missing files and bad offsets", async () => {
    const code = async (path: string, offset?: number) => {
      try {
        const video = await openSkuVideo(root, "GF393", path, { offset });
        await readAll(video.stream);
        return "ok";
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(await code("03_content/a.mp4")).toBe(FilesErrorCode.VideoPathInvalid);
    expect(await code("00_source/deep/x.mp4")).toBe(FilesErrorCode.VideoPathInvalid);
    expect(await code("video/note.txt")).toBe(FilesErrorCode.ExtensionNotAllowed);
    expect(await code("video/missing.mp4")).toBe(FilesErrorCode.SkuFileNotFound);
    expect(await code("video/clip.mp4", 1000)).toBe(FilesErrorCode.VideoOffsetInvalid);
    expect(await code("video/clip.mp4", -1)).toBe(FilesErrorCode.VideoOffsetInvalid);
    expect(await code("video/clip.mp4", 999)).toBe("ok");
    await expect(openSkuVideo(root, "GF393", "../../x.mp4")).rejects.toThrow();
  });
});
