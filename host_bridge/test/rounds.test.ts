import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FilesError, FilesErrorCode } from "../src/files/errors.js";
import { intakeSku } from "../src/files/intake.js";
import { approveRound, prepareRound } from "../src/files/rounds.js";

let root: string;

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected rejection");
}

function seedRound1(sku: string, prefix = "image_S"): void {
  const r1 = join(root, "sku", sku, "02_images", "round_1");
  mkdirSync(r1, { recursive: true });
  const exts = [".jpg", ".png", ".webp", ".jpg", ".jpg", ".png"];
  for (let i = 1; i <= 6; i++) {
    writeFileSync(join(r1, `${prefix}${i}${exts[i - 1]}`), `img-${i}`);
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "camflow-rounds-"));
  const inbox = join(root, "inbox", "A0123");
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, "1.jpg"), Buffer.alloc(6_000, 1));
  writeFileSync(join(inbox, "2.jpg"), Buffer.alloc(6_000, 2));
  await intakeSku(root, "A0123");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("prepareRound", () => {
  it("creates round_1 cleanly with empty keep list", async () => {
    const res = await prepareRound(root, "A0123", { round: 1, keep: [] });
    expect(res).toEqual({ sku: "A0123", round: 1, files: [] });
    expect(existsSync(join(root, "sku", "A0123", "02_images", "round_1"))).toBe(true);
  });

  it("copies kept images from round_1 (Agent Mode image_S<k>.*) into round_2 preserving shot filenames", async () => {
    seedRound1("A0123", "image_S");
    const res = await prepareRound(root, "A0123", { round: 2, keep: [1, 3, 5, 6] });
    expect(res.files).toEqual([
      "02_images/round_2/image_S1.jpg",
      "02_images/round_2/image_S3.webp",
      "02_images/round_2/image_S5.jpg",
      "02_images/round_2/image_S6.png",
    ]);
    expect(readdirSync(join(root, "sku", "A0123", "02_images", "round_2")).sort()).toEqual([
      "image_S1.jpg",
      "image_S3.webp",
      "image_S5.jpg",
      "image_S6.png",
    ]);
    expect(readFileSync(join(root, "sku", "A0123", "02_images", "round_2", "image_S3.webp"), "utf8")).toBe("img-3");
  });

  it("rejects missing previous round, missing kept image, or out-of-range keep numbers", async () => {
    expect(((await failureOf(prepareRound(root, "A0123", { round: 2, keep: [1] }))) as FilesError).code).toBe(FilesErrorCode.RoundNotFound);
    seedRound1("A0123", "image_");
    rmSync(join(root, "sku", "A0123", "02_images", "round_1", "image_4.jpg"));
    expect(((await failureOf(prepareRound(root, "A0123", { round: 2, keep: [1, 4] }))) as FilesError).code).toBe(FilesErrorCode.RoundIncomplete);
    expect(((await failureOf(prepareRound(root, "A0123", { round: 2, keep: [7] }))) as FilesError).code).toBe(FilesErrorCode.RoundInvalid);
  });
});

describe("approveRound", () => {
  it("copies all 6 round images to 02_images/approved/image_1..6.<ext> in order, replacing old approved atomically", async () => {
    seedRound1("A0123", "image_S");
    const oldApproved = join(root, "sku", "A0123", "02_images", "approved");
    mkdirSync(oldApproved, { recursive: true });
    writeFileSync(join(oldApproved, "stale.jpg"), "old");

    const res = await approveRound(root, "A0123", { round: 1 });
    expect(res.files).toEqual([
      "02_images/approved/image_1.jpg",
      "02_images/approved/image_2.png",
      "02_images/approved/image_3.webp",
      "02_images/approved/image_4.jpg",
      "02_images/approved/image_5.jpg",
      "02_images/approved/image_6.png",
    ]);
    expect(readdirSync(oldApproved).sort()).toEqual([
      "image_1.jpg",
      "image_2.png",
      "image_3.webp",
      "image_4.jpg",
      "image_5.jpg",
      "image_6.png",
    ]);
    expect(readFileSync(join(oldApproved, "image_2.png"), "utf8")).toBe("img-2");
  });

  it("leaves existing approved folder untouched if the target round does not exist or is missing an image", async () => {
    seedRound1("A0123", "image_");
    await approveRound(root, "A0123", { round: 1 });
    expect(((await failureOf(approveRound(root, "A0123", { round: 2 }))) as FilesError).code).toBe(FilesErrorCode.RoundNotFound);

    const r2 = join(root, "sku", "A0123", "02_images", "round_2");
    mkdirSync(r2, { recursive: true });
    writeFileSync(join(r2, "image_1.jpg"), "partial");
    expect(((await failureOf(approveRound(root, "A0123", { round: 2 }))) as FilesError).code).toBe(FilesErrorCode.RoundIncomplete);
    // Old approved set is still intact!
    expect(readFileSync(join(root, "sku", "A0123", "02_images", "approved", "image_1.jpg"), "utf8")).toBe("img-1");
    expect(readdirSync(join(root, "sku", "A0123", "02_images", "approved"))).toHaveLength(6);
  });
});
