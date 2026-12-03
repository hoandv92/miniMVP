import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FilesError, FilesErrorCode } from "../src/files/errors.js";
import { intakeSku } from "../src/files/intake.js";
import { PathGuardError } from "../src/files/paths.js";
import { approveRound, checkApprovedImages, prepareRound, readRoundScripts } from "../src/files/rounds.js";

/** Versioned image sets (IMG-3, amend 2026-12-02): set 01 = 02_images\, set NN >= 02 = 02_images\set_NN\. */
let root: string;
const SKU = "A0123";
const skuPath = (...parts: string[]) => join(root, "sku", SKU, ...parts);

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected rejection");
}

function seedRound(dirParts: string[], content: string): void {
  const dir = skuPath(...dirParts);
  mkdirSync(dir, { recursive: true });
  for (let i = 1; i <= 6; i++) {
    writeFileSync(join(dir, `image_S${i}.jpg`), `${content}-${i}`);
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "camflow-sets-"));
  const inbox = join(root, "inbox", SKU);
  mkdirSync(inbox, { recursive: true });
  writeFileSync(join(inbox, "1.jpg"), Buffer.alloc(6_000, 1));
  writeFileSync(join(inbox, "2.jpg"), Buffer.alloc(6_000, 2));
  await intakeSku(root, SKU);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("image set 01 keeps the old paths (regression)", () => {
  it("set: 1 gives exactly the paths of a call without set", async () => {
    seedRound(["02_images", "round_1"], "s1");
    const withSet = await prepareRound(root, SKU, { round: 2, keep: [2], set: 1 });
    expect(withSet.files).toEqual(["02_images/round_2/image_S2.jpg"]);
    const approved = await approveRound(root, SKU, { round: 1, set: 1 });
    expect(approved.files[0]).toBe("02_images/approved/image_1.jpg");
    expect((await checkApprovedImages(root, SKU, { set: 1 })).files[0]).toBe("02_images/approved/image_1.jpg");
  });

  it("set 01 never reads or lists the rounds of set_02", async () => {
    mkdirSync(skuPath("02_images", "round_1"), { recursive: true });
    writeFileSync(skuPath("02_images", "round_1", "script.json"), JSON.stringify({ set: 1 }));
    mkdirSync(skuPath("02_images", "set_02", "round_1"), { recursive: true });
    writeFileSync(skuPath("02_images", "set_02", "round_1", "script.json"), JSON.stringify({ set: 2 }));
    expect(await readRoundScripts(root, SKU)).toEqual([{ round: 1, script: { set: 1 } }]);
    expect(await readRoundScripts(root, SKU, { set: 2 })).toEqual([{ round: 1, script: { set: 2 } }]);
    expect(await readRoundScripts(root, SKU, { set: 3 })).toEqual([]);
  });
});

describe("image set 02 lives in 02_images/set_02", () => {
  it("prepares rounds inside set_02 and keeps images from set_02's previous round only", async () => {
    seedRound(["02_images", "round_1"], "set1");
    const first = await prepareRound(root, SKU, { round: 1, set: 2 });
    expect(first).toEqual({ sku: SKU, round: 1, files: [] });
    expect(existsSync(skuPath("02_images", "set_02", "round_1"))).toBe(true);

    // set_02 has no round_1 images yet: keeping from it must fail even though set 01 has a round_1.
    expect(((await failureOf(prepareRound(root, SKU, { round: 2, keep: [1], set: 2 }))) as FilesError).code).toBe(FilesErrorCode.RoundIncomplete);

    seedRound(["02_images", "set_02", "round_1"], "set2");
    const second = await prepareRound(root, SKU, { round: 2, keep: [1, 3], set: 2 });
    expect(second.files).toEqual(["02_images/set_02/round_2/image_S1.jpg", "02_images/set_02/round_2/image_S3.jpg"]);
    expect(readFileSync(skuPath("02_images", "set_02", "round_2", "image_S1.jpg"), "utf8")).toBe("set2-1");
    expect(existsSync(skuPath("02_images", "round_2"))).toBe(false);
  });

  it("approving set 02 writes set_02/approved and never touches the approved folder of set 01", async () => {
    seedRound(["02_images", "round_1"], "set1");
    await approveRound(root, SKU, { round: 1 });
    const before = readdirSync(skuPath("02_images", "approved")).sort();

    seedRound(["02_images", "set_02", "round_1"], "set2");
    const res = await approveRound(root, SKU, { round: 1, set: 2 });
    expect(res.files).toEqual([1, 2, 3, 4, 5, 6].map((k) => `02_images/set_02/approved/image_${k}.jpg`));
    expect(res.approved_names).toEqual([1, 2, 3, 4, 5, 6].map((k) => `image_${k}.jpg`));
    expect(readFileSync(skuPath("02_images", "set_02", "approved", "image_1.jpg"), "utf8")).toBe("set2-1");

    expect(readdirSync(skuPath("02_images", "approved")).sort()).toEqual(before);
    expect(readFileSync(skuPath("02_images", "approved", "image_1.jpg"), "utf8")).toBe("set1-1");
    // No staging or backup folder is left in either set.
    expect(readdirSync(skuPath("02_images")).filter((name) => name.startsWith("."))).toEqual([]);
    expect(readdirSync(skuPath("02_images", "set_02")).filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("check-approved of set 02 looks only at set_02/approved", async () => {
    seedRound(["02_images", "round_1"], "set1");
    await approveRound(root, SKU, { round: 1 });
    expect(await checkApprovedImages(root, SKU, { set: 2 })).toEqual({ sku: SKU, ready: false, files: [], approved_names: [] });
    seedRound(["02_images", "set_02", "round_3"], "set2");
    await approveRound(root, SKU, { round: 3, set: 2 });
    const ready = await checkApprovedImages(root, SKU, { set: 2 });
    expect(ready.ready).toBe(true);
    expect(ready.files[0]).toBe("02_images/set_02/approved/image_1.jpg");
  });

  it("refuses a set outside 1..99 before touching the disk", async () => {
    for (const set of [0, 100, 1.5]) {
      expect(await failureOf(prepareRound(root, SKU, { round: 1, set }))).toBeInstanceOf(PathGuardError);
      expect(await failureOf(approveRound(root, SKU, { round: 1, set }))).toBeInstanceOf(PathGuardError);
      expect(await failureOf(checkApprovedImages(root, SKU, { set }))).toBeInstanceOf(PathGuardError);
      expect(await failureOf(readRoundScripts(root, SKU, { set }))).toBeInstanceOf(PathGuardError);
    }
    expect(readdirSync(skuPath("02_images"))).toEqual([]);
  });
});
