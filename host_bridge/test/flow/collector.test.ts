import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { rename as realRename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaimRegistry } from "../../src/flow/images/claims.js";
import {
  CollectStatus,
  type DownloadedImage,
  ImageCollector,
  type ImageCollectorOptions,
  MIN_IMAGE_BYTES,
  RejectReason,
  readImageSize,
} from "../../src/flow/images/collector.js";
import type { ImageRecord } from "../../src/flow/network/records.js";

/* ---------- synthetic image bytes (headers only, zero padded; no real images) ---------- */

const PADDED = 12_000;

function png(width: number, height: number, total = PADDED): Uint8Array {
  const bytes = Buffer.alloc(total);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  bytes.write("IHDR", 12, "latin1");
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** SOI, APP0 (JFIF), DHT (0xC4, must not be read as a frame header), SOF2, padding. */
function jpeg(width: number, height: number, total = PADDED): Uint8Array {
  const bytes = Buffer.alloc(total);
  let at = 0;
  const put = (...values: number[]) => {
    for (const value of values) bytes[at++] = value;
  };
  put(0xff, 0xd8);
  put(0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00);
  put(0xff, 0xc4, 0x00, 0x06, 0x00, 0x7f, 0x7f, 0x7f);
  put(0xff, 0xff); // fill byte before the next marker is legal
  put(0xc2, 0x00, 0x11, 0x08);
  bytes.writeUInt16BE(height, at);
  bytes.writeUInt16BE(width, at + 2);
  return bytes;
}

function webpVp8x(width: number, height: number, total = PADDED): Uint8Array {
  const bytes = Buffer.alloc(total);
  bytes.write("RIFF", 0, "latin1");
  bytes.writeUInt32LE(total - 8, 4);
  bytes.write("WEBP", 8, "latin1");
  bytes.write("VP8X", 12, "latin1");
  bytes.writeUInt32LE(10, 16);
  bytes.writeUIntLE(width - 1, 24, 3);
  bytes.writeUIntLE(height - 1, 27, 3);
  return bytes;
}

function webpVp8l(width: number, height: number, total = PADDED): Uint8Array {
  const bytes = Buffer.alloc(total);
  bytes.write("RIFF", 0, "latin1");
  bytes.writeUInt32LE(total - 8, 4);
  bytes.write("WEBP", 8, "latin1");
  bytes.write("VP8L", 12, "latin1");
  bytes.writeUInt32LE(total - 20, 16);
  bytes[20] = 0x2f;
  bytes.writeUInt32LE(((height - 1) << 14) | (width - 1), 21);
  return bytes;
}

function webpVp8(width: number, height: number, total = PADDED): Uint8Array {
  const bytes = Buffer.alloc(total);
  bytes.write("RIFF", 0, "latin1");
  bytes.writeUInt32LE(total - 8, 4);
  bytes.write("WEBP", 8, "latin1");
  bytes.write("VP8 ", 12, "latin1");
  bytes.writeUInt32LE(total - 20, 16);
  Buffer.from([0x9d, 0x01, 0x2a]).copy(bytes, 23);
  bytes.writeUInt16LE(width, 26);
  bytes.writeUInt16LE(height, 28);
  return bytes;
}

describe("readImageSize", () => {
  it("reads PNG, JPEG and the three WEBP variants", () => {
    expect(readImageSize(png(1024, 1536))).toEqual({ format: "png", width: 1024, height: 1536 });
    expect(readImageSize(jpeg(1536, 2048))).toEqual({ format: "jpeg", width: 1536, height: 2048 });
    expect(readImageSize(webpVp8x(2048, 1024))).toEqual({ format: "webp", width: 2048, height: 1024 });
    expect(readImageSize(webpVp8l(1200, 1600))).toEqual({ format: "webp", width: 1200, height: 1600 });
    expect(readImageSize(webpVp8(1024, 768))).toEqual({ format: "webp", width: 1024, height: 768 });
  });

  it("returns null for unknown, truncated or empty data", () => {
    expect(readImageSize(new Uint8Array(0))).toBeNull();
    expect(readImageSize(Buffer.from("<html>not an image</html>"))).toBeNull();
    expect(readImageSize(png(1024, 1024).subarray(0, 20))).toBeNull();
    expect(readImageSize(jpeg(1024, 1024).subarray(0, 30))).toBeNull();
    expect(readImageSize(webpVp8x(1024, 1024).subarray(0, 26))).toBeNull();
    // JPEG whose scan starts before any frame header.
    expect(readImageSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02, 0x00]))).toBeNull();
    // JPEG segment length pointing past the end.
    expect(readImageSize(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0x00]))).toBeNull();
  });
});

/* ---------- collector harness ---------- */

const WORKFLOW = "00000000-0000-4000-8000-0000000000c1";

function uuid(prefix: string, n: number): string {
  return `${prefix}000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function record(n: number, overrides: Partial<ImageRecord> = {}): ImageRecord {
  return {
    mediaId: uuid("aa", n),
    workflowId: WORKFLOW,
    url: `https://flow-content.google/image/${uuid("bb", n)}?sig=x`,
    seed: 1000 + n,
    prompt: `prompt ${n}`,
    width: 1024,
    height: 1536,
    sourceRpcId: "ogiZ0b",
    ...overrides,
  };
}

/**
 * The URL the collector must download for `record(n)`: the signed `flow-content.google` URL exactly as the frame
 * delivered it (assumption 29, real run B3: appending `=s0` breaks the signature and Flow answers 403).
 */
function fullUrl(n: number): string {
  return `https://flow-content.google/image/${uuid("bb", n)}?sig=x`;
}

/** Fake time. `sleep` first lets settled downloads reach the write queue and real disk writes finish, then jumps. */
function fakeClock(idle: () => Promise<void> = async () => undefined) {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      await new Promise((resolve) => setImmediate(resolve));
      await idle();
      time += ms;
    },
    random: () => 0.5,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

let root: string;
let outputDir: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-collector-"));
  outputDir = join(root, "sku", "A0123", "02_images", "round_1");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function harness(overrides: Partial<ImageCollectorOptions> = {}, served: Record<string, DownloadedImage | Error> = {}) {
  let collectorRef: ImageCollector | null = null;
  const clock = fakeClock(() => collectorRef?.whenIdle() ?? Promise.resolve());
  const download = vi.fn(async (url: string): Promise<DownloadedImage> => {
    const entry = served[url];
    if (entry === undefined) throw new Error(`unexpected download ${url}`);
    if (entry instanceof Error) throw entry;
    return entry;
  });
  let submitted = true;
  const claims = overrides.claims ?? new ClaimRegistry();
  const collector = new ImageCollector({
    shotId: "S1",
    imagesPerShot: 1,
    outputDir,
    claims,
    isSubmitted: () => submitted,
    download,
    clock,
    ...overrides,
  });
  collectorRef = collector;
  return {
    collector,
    claims,
    download,
    clock,
    setSubmitted: (value: boolean) => {
      submitted = value;
    },
  };
}

const servedPng = (n: number, width = 1024, height = 1536): [string, DownloadedImage] => [
  fullUrl(n),
  { bytes: png(width, height), contentType: "image/png" },
];

function files(): string[] {
  try {
    return readdirSync(outputDir).sort();
  } catch {
    return [];
  }
}

describe("ImageCollector: what it accepts", () => {
  it("collects one image after Send, downloading the signed URL as delivered and saving image_<shotId>.<real ext>", async () => {
    const { collector, download } = harness({}, Object.fromEntries([servedPng(1)]));
    collector.accept([record(1)]);
    const result = await collector.wait();
    expect(download).toHaveBeenCalledWith(fullUrl(1));
    expect(result.status).toBe(CollectStatus.COMPLETE);
    expect(result.error).toBeUndefined();
    expect(result.images).toEqual([
      expect.objectContaining({ fileName: "image_S1.png", flowMediaId: uuid("aa", 1), seed: 1001, prompt: "prompt 1", width: 1024, height: 1536 }),
    ]);
    expect(result.images[0]?.absolutePath).toBe(join(outputDir, "image_S1.png"));
    expect(files()).toEqual(["image_S1.png"]);
  });

  it("ignores records before Send and does not claim them", async () => {
    const { collector, download, claims, setSubmitted } = harness({}, Object.fromEntries([servedPng(1)]));
    setSubmitted(false);
    collector.accept([record(1)]);
    expect(download).not.toHaveBeenCalled();
    expect(collector.rejections).toEqual([expect.objectContaining({ reason: RejectReason.BEFORE_SEND, mediaId: uuid("aa", 1) })]);
    expect(claims.tryClaim({ mediaId: uuid("aa", 1) })).toBe(true);
  });

  it("excludes history, uploads and images visible before Send (FR-05)", async () => {
    const served = Object.fromEntries([servedPng(1), servedPng(2), servedPng(3), servedPng(4)]);
    const { collector, download } = harness(
      {
        exclusions: () => ({ mediaIds: [uuid("aa", 1), uuid("aa", 2)], imageKeys: [uuid("bb", 3)] }),
      },
      served,
    );
    collector.accept([record(1), record(2), record(3), record(4)]);
    const result = await collector.wait();
    expect(download.mock.calls.map(([url]) => url)).toEqual([fullUrl(4)]);
    expect(result.images.map((image) => image.flowMediaId)).toEqual([uuid("aa", 4)]);
    expect(collector.rejections.filter((entry) => entry.reason === RejectReason.CLAIMED_OR_EXCLUDED)).toHaveLength(3);
  });

  it("picks up exclusions learned after the collector was created", async () => {
    const excluded: string[] = [];
    const { collector, download } = harness({ exclusions: () => ({ mediaIds: excluded }) }, Object.fromEntries([servedPng(1), servedPng(2)]));
    excluded.push(uuid("aa", 1));
    collector.accept([record(1), record(2)]);
    await collector.wait();
    expect(download.mock.calls.map(([url]) => url)).toEqual([fullUrl(2)]);
  });

  it("takes the same image only once", async () => {
    const { collector, download } = harness({ imagesPerShot: 2 }, Object.fromEntries([servedPng(1), servedPng(2)]));
    collector.accept([record(1)]);
    collector.accept([record(1), { ...record(1), mediaId: uuid("aa", 9) }]);
    collector.accept([record(2)]);
    const result = await collector.wait();
    expect(download).toHaveBeenCalledTimes(2);
    expect(result.images.map((image) => image.flowMediaId).sort()).toEqual([uuid("aa", 1), uuid("aa", 2)]);
  });

  it("drops thumbnail records (long side <= 512) without claiming them", () => {
    const { collector, download, claims } = harness();
    collector.accept([record(1, { width: 382, height: 512 })]);
    expect(download).not.toHaveBeenCalled();
    expect(collector.rejections[0]?.reason).toBe(RejectReason.THUMBNAIL_RECORD);
    expect(claims.tryClaim({ mediaId: uuid("aa", 1) })).toBe(true);
  });

  it("keeps a record whose network size is unknown and checks the real bytes", async () => {
    const { collector } = harness({}, Object.fromEntries([servedPng(1)]));
    collector.accept([record(1, { width: null, height: null })]);
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.COMPLETE);
  });

  it("never takes more images than requested and leaves the extra ones unclaimed", async () => {
    const { collector, download, claims } = harness({}, Object.fromEntries([servedPng(1), servedPng(2)]));
    collector.accept([record(1), record(2)]);
    await collector.wait();
    expect(download).toHaveBeenCalledTimes(1);
    expect(claims.tryClaim({ mediaId: uuid("aa", 2) })).toBe(true);
  });
});

describe("ImageCollector: download checks", () => {
  it(`rejects a download under ${MIN_IMAGE_BYTES} bytes and keeps its claim`, async () => {
    const { collector, claims } = harness({}, { [fullUrl(1)]: { bytes: png(1024, 1536, MIN_IMAGE_BYTES - 1), contentType: "image/png" } });
    collector.accept([record(1)]);
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.NONE);
    expect(collector.rejections).toEqual([expect.objectContaining({ reason: RejectReason.TOO_FEW_BYTES })]);
    expect(files()).toEqual([]);
    expect(claims.tryClaim({ mediaId: uuid("aa", 1) })).toBe(false);
  });

  it("refuses an image in the wrong ratio and says so in the timeout error (FLW-9)", async () => {
    const { collector, clock } = harness({ aspectRatio: "1:1" }, Object.fromEntries([servedPng(1, 1376, 768)]));
    collector.accept([record(1)]);
    await collector.whenIdle();
    clock.advance(60 * 60 * 1000);
    const result = await collector.wait();
    expect(collector.rejections).toEqual([expect.objectContaining({ reason: RejectReason.WRONG_ASPECT, width: 1376, height: 768 })]);
    expect(result.error?.message_vi).toContain("ra 16:9, cần 1:1");
  });

  it("rejects an image whose real long side is under 1024 px even if the record claimed more", async () => {
    const { collector } = harness({}, Object.fromEntries([servedPng(1, 1000, 750)]));
    collector.accept([record(1)]);
    await collector.wait();
    expect(collector.rejections).toEqual([expect.objectContaining({ reason: RejectReason.TOO_FEW_PIXELS, width: 1000, height: 750 })]);
    expect(files()).toEqual([]);
  });

  it("rejects bytes that are not a known image format", async () => {
    const { collector } = harness({}, { [fullUrl(1)]: { bytes: Buffer.alloc(PADDED, 0x41), contentType: "image/jpeg" } });
    collector.accept([record(1)]);
    await collector.wait();
    expect(collector.rejections[0]?.reason).toBe(RejectReason.UNKNOWN_FORMAT);
  });

  it("saves a PNG served at a .jpg URL as .png (extension from the bytes, not the URL)", async () => {
    const jpgUrl = "https://lh3.googleusercontent.com/synthetic/photo.jpg=w512";
    const { collector, download } = harness(
      {},
      { "https://lh3.googleusercontent.com/synthetic/photo.jpg=s0": { bytes: png(1024, 1024), contentType: "image/jpeg" } },
    );
    collector.accept([record(1, { url: jpgUrl })]);
    const result = await collector.wait();
    expect(download).toHaveBeenCalledWith("https://lh3.googleusercontent.com/synthetic/photo.jpg=s0");
    expect(result.images[0]?.fileName).toBe("image_S1.png");
  });

  it("saves JPEG as .jpg and WEBP as .webp", async () => {
    const { collector } = harness(
      { imagesPerShot: 2 },
      {
        [fullUrl(1)]: { bytes: jpeg(1024, 1536), contentType: "image/jpeg" },
        [fullUrl(2)]: { bytes: webpVp8x(1536, 1024), contentType: "image/webp" },
      },
    );
    collector.accept([record(1)]);
    await new Promise((resolve) => setImmediate(resolve));
    collector.accept([record(2)]);
    const result = await collector.wait();
    expect(result.images.map((image) => image.fileName)).toEqual(["image_S1_1of2.jpg", "image_S1_2of2.webp"]);
    expect(files()).toEqual(["image_S1_1of2.jpg", "image_S1_2of2.webp"]);
  });

  it("frees the slot when a download fails, so the next new image can fill it", async () => {
    const { collector } = harness({}, { [fullUrl(1)]: new Error("socket hang up"), [fullUrl(2)]: servedPng(2)[1] });
    collector.accept([record(1)]);
    await new Promise((resolve) => setImmediate(resolve));
    collector.accept([record(2)]);
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.COMPLETE);
    expect(result.images[0]?.flowMediaId).toBe(uuid("aa", 2));
    expect(collector.rejections[0]?.reason).toBe(RejectReason.DOWNLOAD_FAILED);
  });
});

describe("ImageCollector: two scenes in one Project (FR-06)", () => {
  it("never lets two collectors sharing a ClaimRegistry take the same image", async () => {
    const claims = new ClaimRegistry();
    const served = Object.fromEntries([servedPng(1), servedPng(2), servedPng(3)]);
    const first = harness({ claims, shotId: "S1", imagesPerShot: 2 }, served);
    const second = harness({ claims, shotId: "S2", imagesPerShot: 2 }, served);
    const batch = [record(1), record(2), record(3)];
    // Both see the same network records, interleaved.
    second.collector.accept(batch.slice(0, 1));
    first.collector.accept(batch);
    second.collector.accept(batch);
    const [a, b] = await Promise.all([first.collector.wait(), second.collector.wait()]);
    const taken = [...a.images, ...b.images].map((image) => image.flowMediaId);
    expect(new Set(taken).size).toBe(taken.length);
    expect(a.images.map((image) => image.flowMediaId)).toEqual([uuid("aa", 2), uuid("aa", 3)]);
    expect(b.images.map((image) => image.flowMediaId)).toEqual([uuid("aa", 1)]);
  });
});

describe("ImageCollector: waiting", () => {
  it("times out after 90 s with no image and explains it in Vietnamese", async () => {
    const { collector } = harness();
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.NONE);
    expect(result.durationMs).toBeGreaterThanOrEqual(90_000);
    expect(result.error).toEqual({
      code: "FLOW_IMAGES_TIMEOUT",
      message_vi: expect.stringContaining("90 giây"),
      action_vi: expect.stringContaining("Chrome"),
    });
  });

  it("reports a partial result when fewer images than requested arrived", async () => {
    const { collector } = harness({ imagesPerShot: 2 }, Object.fromEntries([servedPng(1)]));
    collector.accept([record(1)]);
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.PARTIAL);
    expect(result.images).toHaveLength(1);
    expect(result.error?.code).toBe("FLOW_IMAGES_INCOMPLETE");
    expect(result.error?.message_vi).toContain("1/2");
  });

  it("mentions rejected small images in the timeout message", async () => {
    const { collector } = harness({}, Object.fromEntries([servedPng(1, 800, 600)]));
    collector.accept([record(1)]);
    const result = await collector.wait();
    expect(result.error?.message_vi).toContain("1.024");
  });

  it("returns early once enough images are saved", async () => {
    const { collector, clock } = harness({}, Object.fromEntries([servedPng(1)]));
    const waiting = collector.wait();
    collector.accept([record(1)]);
    const result = await waiting;
    expect(result.status).toBe(CollectStatus.COMPLETE);
    expect(clock.now()).toBeLessThan(5_000);
  });

  it("stops on abort and ignores records afterwards", async () => {
    const { collector, download } = harness({}, Object.fromEntries([servedPng(1)]));
    const controller = new AbortController();
    const waiting = collector.wait({ signal: controller.signal });
    controller.abort();
    const result = await waiting;
    expect(result.status).toBe(CollectStatus.ABORTED);
    collector.accept([record(1)]);
    expect(download).not.toHaveBeenCalled();
  });

  it("does not write an image whose download finishes after the wait ended", async () => {
    let release: (image: DownloadedImage) => void = () => undefined;
    const { collector } = harness({
      download: () =>
        new Promise<DownloadedImage>((resolve) => {
          release = resolve;
        }),
    });
    collector.accept([record(1)]);
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.NONE);
    release(servedPng(1)[1]);
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(files()).toEqual([]);
  });

  it("returns the same result to repeated wait calls", async () => {
    const { collector } = harness({}, Object.fromEntries([servedPng(1)]));
    collector.accept([record(1)]);
    const [a, b] = await Promise.all([collector.wait(), collector.wait()]);
    expect(a).toBe(b);
  });
});

describe("ImageCollector: files on disk", () => {
  it("writes atomically: temp file then rename, nothing left behind", async () => {
    const renames: Array<[string, string]> = [];
    const { collector } = harness(
      {
        fs: {
          rename: async (from: string, to: string) => {
            renames.push([from, to]);
            expect(readdirSync(outputDir)).not.toContain("image_S1.png");
            await realRename(from, to);
          },
        },
      },
      Object.fromEntries([servedPng(1)]),
    );
    collector.accept([record(1)]);
    await collector.wait();
    expect(renames).toHaveLength(1);
    expect(renames[0]?.[1]).toBe(join(outputDir, "image_S1.png"));
    expect(renames[0]?.[0]).not.toBe(renames[0]?.[1]);
    expect(files()).toEqual(["image_S1.png"]);
    expect(readFileSync(join(outputDir, "image_S1.png")).subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  });

  it("leaves no partial file when the rename fails, and frees the slot", async () => {
    const { collector } = harness(
      {
        fs: {
          rename: async () => {
            throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          },
        },
      },
      Object.fromEntries([servedPng(1)]),
    );
    collector.accept([record(1)]);
    const result = await collector.wait();
    expect(result.status).toBe(CollectStatus.NONE);
    expect(collector.rejections[0]?.reason).toBe(RejectReason.WRITE_FAILED);
    expect(files()).toEqual([]);
  });

  it("refuses a shotId or output dir that could escape the round folder", () => {
    const base = { imagesPerShot: 1, claims: new ClaimRegistry(), isSubmitted: () => true, download: async () => servedPng(1)[1] };
    expect(() => new ImageCollector({ ...base, shotId: "../evil", outputDir })).toThrow(RangeError);
    expect(() => new ImageCollector({ ...base, shotId: "a/b", outputDir })).toThrow(RangeError);
    expect(() => new ImageCollector({ ...base, shotId: "S1", outputDir: "relative/dir" })).toThrow(RangeError);
    expect(() => new ImageCollector({ ...base, shotId: "S1", outputDir, imagesPerShot: 5 })).toThrow(RangeError);
    expect(() => new ImageCollector({ ...base, shotId: "S1", outputDir, imagesPerShot: 0 })).toThrow(RangeError);
  });
});
