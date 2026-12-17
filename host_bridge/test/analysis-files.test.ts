import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_MAX_SOURCE_IMAGES, DEFAULT_MAX_SOURCE_INLINE_BYTES, copySkuReferences, readSkuImages, readSkuJson, readSkuText, readSopFile } from "../src/files/analysis.js";
import { FilesError, FilesErrorCode } from "../src/files/errors.js";
import { intakeSku } from "../src/files/intake.js";
import { PathGuardError } from "../src/files/paths.js";
import { writeSkuJson, writeSkuText } from "../src/files/write.js";

let root: string;
let sopRoot: string;

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected rejection");
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "camflow-analysis-"));
  sopRoot = join(root, "sop");
  mkdirSync(join(sopRoot, "prompts"), { recursive: true });
  writeFileSync(join(sopRoot, "prompts", "analyze_product.md"), "\uFEFFHello {{categories}}");
  writeFileSync(join(sopRoot, "fanpages.json"), '{"koko":{"page_code":"KK"}}');
  writeFileSync(join(sopRoot, "scenes_seed.csv"), "scene_id,categories\ns1,kitchen\n");

  const inbox = join(root, "inbox", "A0123");
  mkdirSync(join(inbox, "Chi tiết"), { recursive: true });
  mkdirSync(join(inbox, "主图"), { recursive: true });
  writeFileSync(join(inbox, "tiny-icon.png"), Buffer.alloc(500, 1));
  writeFileSync(join(inbox, "Chi tiết", "ảnh 1.jpg"), Buffer.alloc(8_000, 2));
  writeFileSync(join(inbox, "主图", "2.webp"), Buffer.alloc(12_000, 3));
  writeFileSync(join(inbox, "huge.jpg"), Buffer.alloc(30_000, 4));
  writeFileSync(join(inbox, "clip.mp4"), Buffer.alloc(50_000, 5));
  writeFileSync(join(inbox, "product_info.txt"), "fanpages: koko\nsell_price_usd: 11\n");
  await intakeSku(root, "A0123");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("readSopFile", () => {
  it("reads markdown, json and csv inside sopRoot and strips BOM", async () => {
    const prompt = await readSopFile(sopRoot, "prompts/analyze_product.md");
    expect(prompt).toEqual({ path: "prompts/analyze_product.md", text: "Hello {{categories}}" });
    expect((await readSopFile(sopRoot, "fanpages.json")).text).toContain("koko");
    expect((await readSopFile(sopRoot, "scenes_seed.csv")).text).toContain("kitchen");
  });

  it("rejects traversal, disallowed extensions and missing files", async () => {
    expect(await failureOf(readSopFile(sopRoot, "../secret.md"))).toBeInstanceOf(PathGuardError);
    expect(((await failureOf(readSopFile(sopRoot, "prompts/run.exe"))) as FilesError).code).toBe(FilesErrorCode.ExtensionNotAllowed);
    expect(((await failureOf(readSopFile(sopRoot, "prompts/missing.md"))) as FilesError).code).toBe(FilesErrorCode.SopNotFound);
  });
});

describe("readSkuJson", () => {
  it("reads back written JSON and rejects missing, non-json or corrupt files", async () => {
    await writeSkuJson(root, "A0123", "01_analysis/brief.json", { name: { value: "Túi", source: "ai" } });
    const res = await readSkuJson(root, "A0123", "01_analysis/brief.json");
    expect(res).toEqual({ sku: "A0123", path: "01_analysis/brief.json", content: { name: { value: "Túi", source: "ai" } } });
    expect(((await failureOf(readSkuJson(root, "A0123", "01_analysis/nope.json"))) as FilesError).code).toBe(FilesErrorCode.SkuFileNotFound);
    expect(((await failureOf(readSkuJson(root, "A0123", "00_source/product_info.txt"))) as FilesError).code).toBe(FilesErrorCode.ExtensionNotAllowed);
    writeFileSync(join(root, "sku", "A0123", "01_analysis", "bad.json"), "{not-json");
    expect(((await failureOf(readSkuJson(root, "A0123", "01_analysis/bad.json"))) as FilesError).code).toBe(FilesErrorCode.JsonCorrupt);
  });
});

describe("readSkuText", () => {
  it("reads back a written .txt or .md without BOM and rejects missing or other extensions (P4 Task 11)", async () => {
    await writeSkuText(root, "A0123", "03_content/post_vi.txt", "﻿Bài viết {PRICE}\n");
    expect(await readSkuText(root, "A0123", "03_content\\post_vi.txt")).toEqual({ sku: "A0123", path: "03_content/post_vi.txt", text: "Bài viết {PRICE}\n" });
    expect((await readSkuText(root, "A0123", "00_source/product_info.txt")).text).toContain("sell_price_usd");
    expect(((await failureOf(readSkuText(root, "A0123", "03_content/nope.txt"))) as FilesError).code).toBe(FilesErrorCode.SkuFileNotFound);
    expect(((await failureOf(readSkuText(root, "A0123", "01_analysis/brief.json"))) as FilesError).code).toBe(FilesErrorCode.ExtensionNotAllowed);
    expect(await failureOf(readSkuText(root, "A0123", "../x.txt"))).toBeInstanceOf(PathGuardError);
  });
});

describe("readSkuImages", () => {
  it("picks largest source images >= 5KB within maxTotalBytes budget, skipping videos and tiny icons", async () => {
    const res = await readSkuImages(root, "A0123", { pickSource: true, maxCount: 8, maxTotalBytes: 25_000 });
    expect(res.images.map((i) => i.path)).toEqual(["主图/2.webp", "Chi tiết/ảnh 1.jpg"]);
    expect(res.source_files).toEqual(["Chi tiết/ảnh 1.jpg", "huge.jpg", "tiny-icon.png", "主图/2.webp"]);
    expect(res.product_info_text).toBe("fanpages: koko\nsell_price_usd: 11\n");
    expect(res.images[0]?.mime_type).toBe("image/webp");
    expect(res.images[1]?.mime_type).toBe("image/jpeg");
    expect(Buffer.from(res.images[0]?.data_base64 ?? "", "base64").length).toBe(12_000);
  });

  it("deduplicates identical source files, deprioritizes SKU-label/cover/copy files, and leaves them out while 2 or more normal photos exist", async () => {
    const inbox = join(root, "inbox", "H018");
    mkdirSync(join(inbox, "Chính"), { recursive: true });
    mkdirSync(join(inbox, "Chi tiết"), { recursive: true });
    mkdirSync(join(inbox, "Mã SKU"), { recursive: true });
    const sharedPhoto = Buffer.alloc(40_000, 11);
    writeFileSync(join(inbox, "Chính", "Chính_06.jpg"), sharedPhoto);
    // Byte-identical copy inside Mã SKU folder (reproduces real H018 layout):
    writeFileSync(join(inbox, "Mã SKU", "Mã SKU_01.jpg"), sharedPhoto);
    writeFileSync(join(inbox, "Mã SKU", "Mã SKU_02.jpg"), Buffer.alloc(50_000, 12));
    writeFileSync(join(inbox, "H018_01-Cover.jpg"), Buffer.alloc(48_000, 13));
    writeFileSync(join(inbox, "Screenshot 2026-10-03.png"), Buffer.alloc(47_000, 14));
    writeFileSync(join(inbox, "1 (2).png"), Buffer.alloc(46_000, 15));
    for (let idx = 1; idx <= 5; idx += 1) {
      writeFileSync(join(inbox, "Chi tiết", `ct_${idx}.jpg`), Buffer.alloc(20_000 + idx * 1_000, 20 + idx));
    }
    writeFileSync(join(inbox, "product_info.txt"), "\uFEFFfanpages: koko\nsell_price_usd: 11\n");
    await intakeSku(root, "H018");

    const res = await readSkuImages(root, "H018", { pickSource: true });
    expect(res.images).toHaveLength(6);
    const chosen = res.images.map((i) => i.path);
    expect(chosen[0]).toBe("Chính/Chính_06.jpg");
    expect(chosen).not.toContain("Mã SKU/Mã SKU_01.jpg");
    expect(chosen).not.toContain("Mã SKU/Mã SKU_02.jpg");
    expect(chosen).not.toContain("H018_01-Cover.jpg");
    expect(chosen).not.toContain("Screenshot 2026-10-03.png");
    expect(chosen).not.toContain("1 (2).png");
    expect(res.product_info_text).toBe("fanpages: koko\nsell_price_usd: 11\n");
  });

  it("reads up to 14 photos within 14 MB by default (INT-4)", async () => {
    const inbox = join(root, "inbox", "D0014");
    mkdirSync(inbox, { recursive: true });
    for (let idx = 1; idx <= 16; idx += 1) {
      writeFileSync(join(inbox, `p${String(idx).padStart(2, "0")}.jpg`), Buffer.alloc(6_000 + idx * 100, idx));
    }
    await intakeSku(root, "D0014");
    const res = await readSkuImages(root, "D0014", { pickSource: true });
    expect(res.images).toHaveLength(14);
    expect(DEFAULT_MAX_SOURCE_IMAGES).toBe(14);
    expect(DEFAULT_MAX_SOURCE_INLINE_BYTES).toBe(14_000_000);
  });

  it("leaves png files out while 2 or more jpg/jpeg/webp photos exist, and uses them only to reach 2 photos (INT-4)", async () => {
    const inbox = join(root, "inbox", "E0001");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "flow_2K.png"), Buffer.alloc(40_000, 41));
    writeFileSync(join(inbox, "flow2_2K.png"), Buffer.alloc(39_000, 42));
    writeFileSync(join(inbox, "a.jpg"), Buffer.alloc(8_000, 43));
    writeFileSync(join(inbox, "b.webp"), Buffer.alloc(7_000, 44));
    await intakeSku(root, "E0001");
    expect((await readSkuImages(root, "E0001", { pickSource: true })).images.map((i) => i.path)).toEqual(["a.jpg", "b.webp"]);

    const one = join(root, "inbox", "E0002");
    mkdirSync(one, { recursive: true });
    writeFileSync(join(one, "flow_2K.png"), Buffer.alloc(40_000, 51));
    writeFileSync(join(one, "a.jpg"), Buffer.alloc(8_000, 52));
    await intakeSku(root, "E0002");
    expect((await readSkuImages(root, "E0002", { pickSource: true })).images.map((i) => i.path).sort()).toEqual(["a.jpg", "flow_2K.png"]);

    const onlyPng = join(root, "inbox", "E0003");
    mkdirSync(onlyPng, { recursive: true });
    writeFileSync(join(onlyPng, "x.png"), Buffer.alloc(9_000, 61));
    writeFileSync(join(onlyPng, "y.png"), Buffer.alloc(8_000, 62));
    await intakeSku(root, "E0003");
    expect((await readSkuImages(root, "E0003", { pickSource: true })).images).toHaveLength(2);
  });

  it("falls back to smaller distinct product images when one oversized image leaves room for <2 images", async () => {
    const inbox = join(root, "inbox", "C0009");
    mkdirSync(inbox, { recursive: true });
    writeFileSync(join(inbox, "giant.png"), Buffer.alloc(24_000, 31));
    writeFileSync(join(inbox, "mid1.jpg"), Buffer.alloc(10_000, 32));
    writeFileSync(join(inbox, "mid2.jpg"), Buffer.alloc(9_000, 33));
    await intakeSku(root, "C0009");

    const res = await readSkuImages(root, "C0009", { pickSource: true, maxTotalBytes: 25_000 });
    expect(res.images.map((i) => i.path)).toEqual(["mid1.jpg", "mid2.jpg"]);
  });

  it("reads explicit SKU-relative image paths and refuses <2 source images", async () => {
    const explicit = await readSkuImages(root, "A0123", { paths: ["00_source/Chi tiết/ảnh 1.jpg"] });
    expect(explicit.images).toHaveLength(1);
    expect(explicit.images[0]?.sku_path).toBe("00_source/Chi tiết/ảnh 1.jpg");

    const inbox2 = join(root, "inbox", "B0001");
    mkdirSync(inbox2, { recursive: true });
    writeFileSync(join(inbox2, "only1.jpg"), Buffer.alloc(6_000, 1));
    await intakeSku(root, "B0001");
    expect(((await failureOf(readSkuImages(root, "B0001", { pickSource: true }))) as FilesError).code).toBe(FilesErrorCode.SourceImagesInsufficient);
  });
});

describe("copySkuReferences", () => {
  it("copies 2-3 source images to 01_analysis/reference/ref_N.<ext> atomically and replaces old references", async () => {
    writeFileSync(join(root, "sku", "A0123", "01_analysis", "reference-stale.txt"), "ok");
    mkdirSync(join(root, "sku", "A0123", "01_analysis", "reference"), { recursive: true });
    writeFileSync(join(root, "sku", "A0123", "01_analysis", "reference", "old.jpg"), "stale");

    const copied = await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"]);
    expect(copied.files).toEqual(["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.webp"]);
    const refDir = join(root, "sku", "A0123", "01_analysis", "reference");
    expect(readdirSync(refDir).sort()).toEqual(["ref_1.jpg", "ref_2.webp"]);
    expect(readFileSync(join(refDir, "ref_1.jpg")).length).toBe(8_000);
  });

  it("rejects missing source files or non-image extensions without destroying existing references", async () => {
    await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"]);
    expect(((await failureOf(copySkuReferences(root, "A0123", ["missing.jpg", "主图/2.webp"]))) as FilesError).code).toBe(FilesErrorCode.SkuFileNotFound);
    expect(((await failureOf(copySkuReferences(root, "A0123", ["clip.mp4", "主图/2.webp"]))) as FilesError).code).toBe(FilesErrorCode.ExtensionNotAllowed);
    expect(existsSync(join(root, "sku", "A0123", "01_analysis", "reference", "ref_1.jpg"))).toBe(true);
  });

  it("copies the scale anchor as anchor.<ext> beside the references and answers its path (ANC-2)", async () => {
    const copied = await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"], { anchorFile: "主图/2.webp" });
    expect(copied.files).toEqual(["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.webp"]);
    expect(copied.anchor_file).toBe("01_analysis/reference/anchor.webp");
    const refDir = join(root, "sku", "A0123", "01_analysis", "reference");
    expect(readdirSync(refDir).sort()).toEqual(["anchor.webp", "ref_1.jpg", "ref_2.webp"]);
  });

  it("answers anchor_file null and writes no anchor file when none is given or it is empty", async () => {
    for (const options of [{}, { anchorFile: "" }, { anchorFile: null }]) {
      const copied = await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"], options);
      expect(copied.anchor_file).toBeNull();
      expect(readdirSync(join(root, "sku", "A0123", "01_analysis", "reference")).sort()).toEqual(["ref_1.jpg", "ref_2.webp"]);
    }
  });

  it("a stale anchor of an earlier run does not survive a run without one", async () => {
    await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"], { anchorFile: "主图/2.webp" });
    await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"]);
    expect(readdirSync(join(root, "sku", "A0123", "01_analysis", "reference")).sort()).toEqual(["ref_1.jpg", "ref_2.webp"]);
  });

  it("refuses a missing or non-image anchor and keeps the existing references", async () => {
    await copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"]);
    const missing = (await failureOf(copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"], { anchorFile: "missing.jpg" }))) as FilesError;
    expect(missing.code).toBe(FilesErrorCode.SkuFileNotFound);
    const video = (await failureOf(copySkuReferences(root, "A0123", ["Chi tiết/ảnh 1.jpg", "主图/2.webp"], { anchorFile: "clip.mp4" }))) as FilesError;
    expect(video.code).toBe(FilesErrorCode.ExtensionNotAllowed);
    expect(readdirSync(join(root, "sku", "A0123", "01_analysis", "reference")).sort()).toEqual(["ref_1.jpg", "ref_2.webp"]);
  });
});
