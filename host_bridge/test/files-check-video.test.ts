import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSkuVideo } from "../src/files/videos.js";

/** One MP4 box: 4-byte big-endian size + 4-char type + payload. */
function box(type: string, payload: Buffer = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + payload.length, 0);
  header.write(type, 4, "ascii");
  return Buffer.concat([header, payload]);
}
const ftyp = () => box("ftyp", Buffer.from("isom0000isomavc1", "ascii"));
const moov = () => box("moov", box("mvhd", Buffer.alloc(100)));
const mdat = () => box("mdat", Buffer.alloc(64, 7));

describe("checkSkuVideo (LCH-1, P6 Task 15)", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "camflow-check-video-"));
    mkdirSync(join(root, "sku", "GF393", "video"), { recursive: true });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  const put = (name: string, bytes: Buffer) => {
    writeFileSync(join(root, "sku", "GF393", "video", name), bytes);
    return `video/${name}`;
  };

  it("accepts a valid mp4 (ftyp, moov, mdat)", async () => {
    const path = put("ok.mp4", Buffer.concat([ftyp(), moov(), mdat()]));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: true, path: "video/ok.mp4", checked: true });
  });

  it("refuses an mp4 with no moov box, naming the file and the action", async () => {
    const path = put("GF393_03.mp4", Buffer.concat([ftyp(), mdat()]));
    const result = await checkSkuVideo(root, "GF393", path);
    expect(result).toMatchObject({ ok: false, reason: "MOOV_MISSING", checked: true });
    expect(result.message_vi).toContain("GF393_03.mp4");
    expect(result.message_vi).toContain("thiếu moov");
    expect(result.action_vi).toContain("Xuất lại video");
  });

  it("refuses a truncated last box (declared size runs past the end of the file)", async () => {
    const whole = Buffer.concat([ftyp(), moov()]);
    const path = put("cut.mp4", whole.subarray(0, whole.length - 10));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: false, reason: "BOX_TRUNCATED" });
  });

  it("refuses a file that ends in a partial box header", async () => {
    const path = put("half.mp4", Buffer.concat([ftyp(), moov(), Buffer.from([0, 0, 0])]));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: false, reason: "BOX_TRUNCATED" });
  });

  it("accepts a size-0 last box, which runs to the end of the file", async () => {
    const last = Buffer.concat([Buffer.alloc(4), Buffer.from("mdat", "ascii"), Buffer.alloc(50, 1)]);
    const path = put("size0.mp4", Buffer.concat([ftyp(), moov(), last]));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: true });
  });

  it("walks a 64-bit largesize box (size field 1, real size in the next 8 bytes)", async () => {
    const payload = Buffer.alloc(40, 3);
    const large = Buffer.alloc(16);
    large.writeUInt32BE(1, 0);
    large.write("free", 4, "ascii");
    large.writeBigUInt64BE(BigInt(16 + payload.length), 8);
    const path = put("large.mp4", Buffer.concat([ftyp(), large, payload, moov()]));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: true });
  });

  it("refuses a non-mp4 file (wrong header) without reading it whole", async () => {
    const path = put("fake.mp4", Buffer.from("this is not a video file at all, just some text"));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: false });
  });

  it("refuses a box whose size is smaller than its own header", async () => {
    const bad = Buffer.alloc(8);
    bad.writeUInt32BE(4, 0);
    bad.write("ftyp", 4, "ascii");
    const path = put("small.mp4", Buffer.concat([bad, moov()]));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: false, reason: "BOX_INVALID" });
  });

  it("does not check .mov (kept as before: only the mp4 rule applies to .mp4)", async () => {
    const path = put("clip.mov", Buffer.from("not an mp4"));
    await expect(checkSkuVideo(root, "GF393", path)).resolves.toMatchObject({ ok: true, checked: false });
  });
});
