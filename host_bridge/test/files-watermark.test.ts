import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodePng } from "../src/files/png.js";
import { PathGuardError } from "../src/files/paths.js";
import { approveRound } from "../src/files/rounds.js";
import { cleanRoundWatermarks, ORIGINAL_DIR_NAME, WATERMARK_LOG_PREFIX } from "../src/files/watermark.js";
import { WatermarkOutcome } from "../src/logic/watermark-detect.js";
import type { RawImage } from "../src/logic/watermark.js";
import { loadSparkleMask, type SparkleMask } from "../src/logic/watermark-mask.js";
import { background, flat, noisy, stamp, stampPill } from "./watermark-images.js";

const SKU = "T0301";
const ROUND_DIR = "02_images/round_1";
const SIZE = 1024;
const MAX_ERROR = 2;
const SLOW_TEST_MS = 60_000;
const MID_GREY = [128, 128, 128] as const;

let root: string;

function sha(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function skuPath(rel: string): string {
  return join(root, "sku", SKU, ...rel.split("/"));
}

/** Writes a PNG of the given pixels into the SKU folder and returns its bytes. */
function put(rel: string, image: RawImage): Uint8Array {
  const bytes = encodePng({ width: image.width, height: image.height, channels: image.channels === 4 ? 4 : 3, data: image.data });
  mkdirSync(join(skuPath(rel), ".."), { recursive: true });
  writeFileSync(skuPath(rel), bytes);
  return bytes;
}

const NOW = () => new Date("2026-12-12T03:00:00Z");

async function clean(files: string[], enabled = true) {
  return cleanRoundWatermarks(root, SKU, files, { enabled, now: NOW });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-wmk-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("cleanRoundWatermarks (WMK-5, WMK-9, WMK-10, WMK-12)", () => {
  const mask = loadSparkleMask(SIZE) as SparkleMask;
  const wood = background(SIZE, 3);

  it(
    "removes the sparkle, keeps the original byte for byte and reports it",
    async () => {
      const original = put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      const { images } = await clean([`${ROUND_DIR}/image_S1.png`]);

      expect(images).toHaveLength(1);
      expect(images[0]).toMatchObject({ file: `${ROUND_DIR}/image_S1.png`, width: SIZE, height: SIZE, kind: "sparkle", outcome: WatermarkOutcome.Removed });
      expect(images[0]?.ms).toBeGreaterThanOrEqual(0);

      const kept = readFileSync(skuPath(`${ROUND_DIR}/${ORIGINAL_DIR_NAME}/image_S1.png`));
      expect(sha(kept)).toBe(sha(original));
      expect(sha(readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`)))).not.toBe(sha(original));
    },
    SLOW_TEST_MS,
  );

  it(
    "leaves a clean image alone, with no original folder",
    async () => {
      const bytes = put(`${ROUND_DIR}/image_S1.png`, wood);
      const { images } = await clean([`${ROUND_DIR}/image_S1.png`]);
      expect(images[0]?.outcome).toBe(WatermarkOutcome.Clean);
      expect(sha(readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`)))).toBe(sha(bytes));
      expect(existsSync(skuPath(`${ROUND_DIR}/${ORIGINAL_DIR_NAME}`))).toBe(false);
    },
    SLOW_TEST_MS,
  );

  it(
    "keeps the file untouched and flags the cases it is not sure about",
    async () => {
      const half = put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask, { strength: 0.5 }));
      const pill = put(`${ROUND_DIR}/image_S2.png`, stampPill(flat(SIZE, SIZE, MID_GREY)));
      const small = put(`${ROUND_DIR}/image_S3.png`, flat(512, 512, MID_GREY));
      const { images } = await clean([`${ROUND_DIR}/image_S1.png`, `${ROUND_DIR}/image_S2.png`, `${ROUND_DIR}/image_S3.png`]);
      expect(images.map((image) => image.outcome)).toEqual([WatermarkOutcome.Uncertain, WatermarkOutcome.AiPillDetected, WatermarkOutcome.UnsupportedSize]);
      for (const [name, bytes] of [["image_S1.png", half], ["image_S2.png", pill], ["image_S3.png", small]] as const) {
        expect(sha(readFileSync(skuPath(`${ROUND_DIR}/${name}`)))).toBe(sha(bytes));
      }
      expect(existsSync(skuPath(`${ROUND_DIR}/${ORIGINAL_DIR_NAME}`))).toBe(false);
    },
    SLOW_TEST_MS,
  );

  it("keeps a file that is not a readable PNG and says so", async () => {
    mkdirSync(join(skuPath(ROUND_DIR)), { recursive: true });
    writeFileSync(skuPath(`${ROUND_DIR}/image_S1.png`), "not a png");
    const { images } = await clean([`${ROUND_DIR}/image_S1.png`, `${ROUND_DIR}/image_S9.png`]);
    expect(images.map((image) => image.outcome)).toEqual([WatermarkOutcome.UnsupportedFormat, WatermarkOutcome.UnsupportedFormat]);
    expect(readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`), "utf8")).toBe("not a png");
  });

  it(
    "does nothing when switched off, but still says which mark it saw",
    async () => {
      const bytes = put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      const { images } = await clean([`${ROUND_DIR}/image_S1.png`], false);
      expect(images[0]).toMatchObject({ kind: "sparkle", outcome: WatermarkOutcome.Uncertain, reason: "disabled" });
      expect(sha(readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`)))).toBe(sha(bytes));
      expect(existsSync(skuPath(`${ROUND_DIR}/${ORIGINAL_DIR_NAME}`))).toBe(false);
    },
    SLOW_TEST_MS,
  );

  it(
    "does not change an image it already cleaned, nor overwrite the original",
    async () => {
      const original = put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      await clean([`${ROUND_DIR}/image_S1.png`]);
      const cleaned = readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`));
      const { images } = await clean([`${ROUND_DIR}/image_S1.png`]);
      expect(images[0]?.outcome).toBe(WatermarkOutcome.Clean);
      expect(sha(readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`)))).toBe(sha(cleaned));
      expect(sha(readFileSync(skuPath(`${ROUND_DIR}/${ORIGINAL_DIR_NAME}/image_S1.png`)))).toBe(sha(original));
    },
    SLOW_TEST_MS,
  );

  it(
    "keeps the original of the image it just changed when the round is run again with a new image of the same name",
    async () => {
      put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      await clean([`${ROUND_DIR}/image_S1.png`]);
      // /retry: the collector writes a freshly generated image over the cleaned one, with the mark again.
      const regenerated = put(`${ROUND_DIR}/image_S1.png`, stamp(noisy(SIZE, MID_GREY, 20, 7), mask));
      const { images } = await clean([`${ROUND_DIR}/image_S1.png`]);
      expect(images[0]?.outcome).toBe(WatermarkOutcome.Removed);
      expect(sha(readFileSync(skuPath(`${ROUND_DIR}/${ORIGINAL_DIR_NAME}/image_S1.png`)))).toBe(sha(regenerated));
    },
    SLOW_TEST_MS,
  );

  it("says the size is not supported from the PNG header alone, without decoding the pixels", async () => {
    // A valid IHDR of 896x1200 followed by garbage: decoding would fail as "unreadable"; the header already says the size is not supported.
    const head = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
    head.writeUInt32BE(13, 8);
    head.write("IHDR", 12, "ascii");
    head.writeUInt32BE(896, 16);
    head.writeUInt32BE(1200, 20);
    head[24] = 8;
    head[25] = 2;
    mkdirSync(join(skuPath(ROUND_DIR)), { recursive: true });
    writeFileSync(skuPath(`${ROUND_DIR}/image_S1.png`), head);
    const { images } = await clean([`${ROUND_DIR}/image_S1.png`]);
    expect(images[0]).toMatchObject({ width: 896, height: 1200, outcome: WatermarkOutcome.UnsupportedSize });
    expect(readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`)).equals(head)).toBe(true);
  });

  it("refuses a path outside the SKU folder", async () => {
    await expect(clean(["../../etc/passwd"])).rejects.toBeInstanceOf(PathGuardError);
  });

  it(
    "writes one log line per image with name, size, mark, result and time, and no pixels",
    async () => {
      put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      put(`${ROUND_DIR}/image_S2.png`, wood);
      await clean([`${ROUND_DIR}/image_S1.png`, `${ROUND_DIR}/image_S2.png`]);
      const logDir = join(root, "logs");
      const logFile = readdirSync(logDir).find((name) => name.startsWith(WATERMARK_LOG_PREFIX));
      expect(logFile).toBeDefined();
      const lines = readFileSync(join(logDir, logFile ?? ""), "utf8").trim().split("\n").map((line) => JSON.parse(line));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toMatchObject({ sku: SKU, file: `${ROUND_DIR}/image_S1.png`, width: SIZE, height: SIZE, kind: "sparkle", outcome: "removed" });
      expect(typeof lines[0].ms).toBe("number");
      expect(Object.keys(lines[0]).sort()).toEqual(["file", "height", "kind", "ms", "outcome", "reason", "sku", "ts", "width"].filter((key) => key in lines[0]).sort());
    },
    SLOW_TEST_MS,
  );

  it(
    "keeps the original folder out of the approved set",
    async () => {
      put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      await clean([`${ROUND_DIR}/image_S1.png`]);
      await approveRound(root, SKU, { round: 1, imagesPerSet: 1 });
      expect(readdirSync(skuPath("02_images/approved"))).toEqual(["image_1.png"]);
    },
    SLOW_TEST_MS,
  );

  it(
    "gets the background back inside the patch",
    async () => {
      put(`${ROUND_DIR}/image_S1.png`, stamp(wood, mask));
      await clean([`${ROUND_DIR}/image_S1.png`]);
      const bytes = readFileSync(skuPath(`${ROUND_DIR}/image_S1.png`));
      const { decodePng } = await import("../src/files/png.js");
      const cleaned = decodePng(bytes);
      let worst = 0;
      for (let y = 0; y < mask.patch; y++) {
        for (let x = 0; x < mask.patch; x++) {
          const at = ((mask.y + y) * SIZE + (mask.x + x)) * 3;
          for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs((cleaned.data[at + c] ?? 0) - (wood.data[at + c] ?? 0)));
        }
      }
      expect(worst).toBeLessThanOrEqual(MAX_ERROR);
    },
    SLOW_TEST_MS,
  );
});
