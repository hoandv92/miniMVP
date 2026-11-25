import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { cp, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FilesError, FilesErrorCode } from "../src/files/errors.js";
import { type IntakeFs, intakeSku, SKU_SUBFOLDERS } from "../src/files/intake.js";
import { PathGuardError } from "../src/files/paths.js";
import { listTempFiles, writeSkuJson, writeSkuText } from "../src/files/write.js";

let root: string;

function seedInbox(sku: string): string {
  const dir = join(root, "inbox", sku);
  mkdirSync(join(dir, "Chi tiết"), { recursive: true });
  mkdirSync(join(dir, "主图"), { recursive: true });
  writeFileSync(join(dir, "Chính 1.jpg"), "aaaa");
  writeFileSync(join(dir, "Chi tiết", "ảnh 2.png"), "bb");
  writeFileSync(join(dir, "主图", "1.webp"), "c");
  writeFileSync(join(dir, "clip.mp4"), "dddddd");
  writeFileSync(join(dir, "notes.zip"), "z");
  writeFileSync(join(dir, "product_info.txt"), "\uFEFFfanpages: koko\nsell_price_usd: 9\n");
  return dir;
}

async function failureOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-files-"));
  mkdirSync(join(root, "inbox"), { recursive: true });
  mkdirSync(join(root, "sku"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("intakeSku", () => {
  it("moves the whole tree (nested, non-ASCII names) to 00_source, creates the sub-folders and lists the files", async () => {
    seedInbox("T0001");
    const result = await intakeSku(root, "T0001");
    expect(existsSync(join(root, "inbox", "T0001"))).toBe(false);
    for (const folder of SKU_SUBFOLDERS) {
      expect(statSync(join(root, "sku", "T0001", folder)).isDirectory()).toBe(true);
    }
    expect(result.sku).toBe("T0001");
    expect(result.source_files).toEqual([
      { path: "Chi tiết/ảnh 2.png", kind: "image", bytes: 2 },
      { path: "Chính 1.jpg", kind: "image", bytes: 4 },
      { path: "clip.mp4", kind: "video", bytes: 6 },
      { path: "notes.zip", kind: "other", bytes: 1 },
      { path: "product_info.txt", kind: "other", bytes: expect.any(Number) },
      { path: "主图/1.webp", kind: "image", bytes: 1 },
    ]);
    expect(result.product_info_text).toBe("fanpages: koko\nsell_price_usd: 9\n");
  });

  it("returns product_info_text null when the file is missing", async () => {
    const dir = seedInbox("T0002");
    rmSync(join(dir, "product_info.txt"));
    expect((await intakeSku(root, "T0002")).product_info_text).toBeNull();
  });

  it("refuses an invalid SKU, a missing inbox folder and an existing SKU, leaving the inbox untouched", async () => {
    expect(await failureOf(intakeSku(root, "a1"))).toBeInstanceOf(PathGuardError);
    const missing = (await failureOf(intakeSku(root, "T0003"))) as FilesError;
    expect(missing.code).toBe(FilesErrorCode.InboxNotFound);
    expect(missing.message_vi).toContain("T0003");
    seedInbox("T0004");
    mkdirSync(join(root, "sku", "T0004"));
    const exists = (await failureOf(intakeSku(root, "T0004"))) as FilesError;
    expect(exists.code).toBe(FilesErrorCode.SkuExists);
    expect(existsSync(join(root, "inbox", "T0004", "Chính 1.jpg"))).toBe(true);
  });

  it("copies, verifies and only then deletes the source when the rename crosses drives (EXDEV)", async () => {
    seedInbox("T0005");
    const fs: IntakeFs = {
      rename: async () => {
        throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      },
      cp: (from, to) => cp(from, to, { recursive: true }),
    };
    const result = await intakeSku(root, "T0005", { fs });
    expect(existsSync(join(root, "inbox", "T0005"))).toBe(false);
    expect(result.source_files).toHaveLength(6);
    expect(readFileSync(join(root, "sku", "T0005", "00_source", "Chính 1.jpg"), "utf8")).toBe("aaaa");
  });

  it("keeps the inbox folder and removes the partial copy when the cross-drive copy is incomplete", async () => {
    seedInbox("T0006");
    const fs: IntakeFs = {
      rename: async () => {
        throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
      },
      cp: async (from, to) => {
        await cp(from, to, { recursive: true });
        rmSync(join(to, "clip.mp4"));
      },
    };
    const error = (await failureOf(intakeSku(root, "T0006", { fs }))) as FilesError;
    expect(error.code).toBe(FilesErrorCode.CopyMismatch);
    expect(existsSync(join(root, "inbox", "T0006", "clip.mp4"))).toBe(true);
    expect(existsSync(join(root, "sku", "T0006"))).toBe(false);
  });

  it("leaves the inbox folder intact and no half-built SKU when the rename fails for another reason", async () => {
    seedInbox("T0007");
    const fs: IntakeFs = {
      rename: async () => {
        throw Object.assign(new Error("locked"), { code: "EBUSY" });
      },
      cp: (from, to) => cp(from, to, { recursive: true }),
    };
    const error = (await failureOf(intakeSku(root, "T0007", { fs }))) as FilesError;
    expect(error.code).toBe(FilesErrorCode.IntakeFailed);
    expect(error.message_vi).toContain("EBUSY");
    expect(existsSync(join(root, "inbox", "T0007", "Chính 1.jpg"))).toBe(true);
    expect(existsSync(join(root, "sku", "T0007"))).toBe(false);
  });

  it("does the real rename in the same drive", async () => {
    seedInbox("T0008");
    await intakeSku(root, "T0008", { fs: { rename: (from, to) => rename(from, to), cp: (from, to) => cp(from, to, { recursive: true }) } });
    expect(readdirSync(join(root, "sku", "T0008", "00_source"))).toContain("clip.mp4");
  });
});

describe("writeSku*", () => {
  beforeEach(async () => {
    seedInbox("W0001");
    await intakeSku(root, "W0001");
  });

  it("writes pretty JSON atomically, creates parent folders and overwrites an existing file", async () => {
    const first = await writeSkuJson(root, "W0001", "01_analysis/brief.json", { name: "áo", n: 1 });
    expect(first).toEqual({ sku: "W0001", path: "01_analysis/brief.json", bytes: expect.any(Number) });
    const target = join(root, "sku", "W0001", "01_analysis", "brief.json");
    expect(readFileSync(target, "utf8")).toBe('{\n  "name": "áo",\n  "n": 1\n}\n');
    await writeSkuJson(root, "W0001", "01_analysis\\brief.json", { name: "mới" });
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ name: "mới" });
    expect(await listTempFiles(join(root, "sku", "W0001", "01_analysis"))).toEqual([]);
  });

  it("writes text and markdown", async () => {
    await writeSkuText(root, "W0001", "03_content/post_vi.txt", "xin chào");
    await writeSkuText(root, "W0001", "03_content/notes.md", "# ghi chú");
    expect(readFileSync(join(root, "sku", "W0001", "03_content", "post_vi.txt"), "utf8")).toBe("xin chào");
  });

  it("refuses other extensions, writes into 00_source, escaping paths, bad SKUs and unknown SKUs", async () => {
    expect(((await failureOf(writeSkuText(root, "W0001", "03_content/run.exe", "x"))) as FilesError).code).toBe(FilesErrorCode.ExtensionNotAllowed);
    expect(((await failureOf(writeSkuText(root, "W0001", "00_source/product_info.txt", "x"))) as FilesError).code).toBe(FilesErrorCode.WriteForbidden);
    expect(((await failureOf(writeSkuText(root, "W0001", "00_source\\sub\\a.txt", "x"))) as FilesError).code).toBe(FilesErrorCode.WriteForbidden);
    // Windows treats folder names case-insensitively, so other spellings reach the same source folder.
    expect(((await failureOf(writeSkuText(root, "W0001", "00_SOURCE/product_info.txt", "x"))) as FilesError).code).toBe(FilesErrorCode.WriteForbidden);
    expect(await failureOf(writeSkuText(root, "W0001", "01_analysis/../00_Source/a.txt", "x"))).toBeInstanceOf(PathGuardError); // "..": refused by the path guard
    expect(await failureOf(writeSkuText(root, "W0001", "../other/a.txt", "x"))).toBeInstanceOf(PathGuardError);
    expect(await failureOf(writeSkuText(root, "bad", "a.txt", "x"))).toBeInstanceOf(PathGuardError);
    expect(((await failureOf(writeSkuText(root, "N0001", "a.txt", "x"))) as FilesError).code).toBe(FilesErrorCode.SkuNotFound);
    expect(existsSync(join(root, "sku", "N0001"))).toBe(false);
    expect(readFileSync(join(root, "sku", "W0001", "00_source", "product_info.txt"), "utf8")).toContain("fanpages");
  });
});
