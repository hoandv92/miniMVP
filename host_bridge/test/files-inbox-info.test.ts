import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FilesError } from "../src/files/errors.js";
import { readInboxProductInfo, writeInboxProductInfo } from "../src/files/inbox-info.js";

/** INT-3: the /intake dialog reads and writes inbox\<sku>\product_info.txt only, before the folder moves. */
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "inbox-info-"));
});

describe("readInboxProductInfo", () => {
  it("tells whether the inbox folder and the sku folder exist, and gives the file text without a BOM", async () => {
    expect(await readInboxProductInfo(root, "H0414")).toEqual({ sku: "H0414", inbox_exists: false, sku_exists: false, text: null });
    await mkdir(join(root, "inbox", "H0414"), { recursive: true });
    expect(await readInboxProductInfo(root, "H0414")).toEqual({ sku: "H0414", inbox_exists: true, sku_exists: false, text: null });
    await writeFile(join(root, "inbox", "H0414", "product_info.txt"), "﻿fanpages: koko\n");
    await mkdir(join(root, "sku", "H0414"), { recursive: true });
    expect(await readInboxProductInfo(root, "H0414")).toEqual({ sku: "H0414", inbox_exists: true, sku_exists: true, text: "fanpages: koko\n" });
  });

  it("refuses a bad SKU", async () => {
    await expect(readInboxProductInfo(root, "../x")).rejects.toThrow();
  });
});

describe("writeInboxProductInfo", () => {
  it("writes only inbox\\<sku>\\product_info.txt, atomically, no temp file left", async () => {
    await mkdir(join(root, "inbox", "H0414"), { recursive: true });
    const out = await writeInboxProductInfo(root, "H0414", "fanpages: koko\nsell_price_usd: 11\n");
    expect(out).toMatchObject({ sku: "H0414", path: "product_info.txt" });
    expect(await readFile(join(root, "inbox", "H0414", "product_info.txt"), "utf8")).toBe("fanpages: koko\nsell_price_usd: 11\n");
    expect(await readdir(join(root, "inbox", "H0414"))).toEqual(["product_info.txt"]);
  });

  it("refuses when the inbox folder is gone (nothing is created)", async () => {
    await expect(writeInboxProductInfo(root, "H0414", "x")).rejects.toBeInstanceOf(FilesError);
    await expect(readdir(join(root, "inbox"))).rejects.toThrow();
  });
});
