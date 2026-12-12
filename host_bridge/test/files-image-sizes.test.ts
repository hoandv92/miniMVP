import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSkuImageSizes } from "../src/files/image-sizes.js";
import { PathGuardError } from "../src/files/paths.js";

let root: string;

/** A PNG signature plus an IHDR chunk with the given size: enough for the size reader. */
function pngOf(width: number, height: number): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "ascii");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  head[24] = 8;
  head[25] = 2;
  return head;
}

function put(rel: string, content: Buffer | string): void {
  const target = join(root, "sku", "T0201", ...rel.split("/"));
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-sizes-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readSkuImageSizes (NOUP-3)", () => {
  it("answers the pixel size of each image in the order asked, numbered from 1", async () => {
    put("02_images/round_1/image_S1.png", pngOf(2048, 2048));
    put("02_images/round_1/image_S2.png", pngOf(1024, 1024));
    const result = await readSkuImageSizes(root, "T0201", ["02_images/round_1/image_S1.png", "02_images/round_1/image_S2.png"]);
    expect(result).toEqual({
      sku: "T0201",
      images: [
        { index: 1, file: "02_images/round_1/image_S1.png", width: 2048, height: 2048, bytes: 33 },
        { index: 2, file: "02_images/round_1/image_S2.png", width: 1024, height: 1024, bytes: 33 },
      ],
    });
  });

  it("gives null sizes, not an error, for a missing file or a file that is not an image", async () => {
    put("02_images/round_1/notes.txt", "hello");
    const result = await readSkuImageSizes(root, "T0201", ["02_images/round_1/missing.png", "02_images/round_1/notes.txt"]);
    expect(result.images).toEqual([
      { index: 1, file: "02_images/round_1/missing.png", width: null, height: null, bytes: null },
      { index: 2, file: "02_images/round_1/notes.txt", width: null, height: null, bytes: 5 },
    ]);
  });

  it("refuses a path outside the SKU folder and a wrong SKU", async () => {
    await expect(readSkuImageSizes(root, "T0201", ["../T0202/x.png"])).rejects.toBeInstanceOf(PathGuardError);
    await expect(readSkuImageSizes(root, "a1", ["x.png"])).rejects.toBeInstanceOf(PathGuardError);
  });
});
