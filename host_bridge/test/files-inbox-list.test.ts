import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { listInboxSkus } from "../src/files/inbox-list.js";
import { pendingInboxSkus } from "../src/logic/menu-sku.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "inbox-list-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const folder = (...parts: string[]) => mkdirSync(join(root, ...parts), { recursive: true });

describe("listInboxSkus", () => {
  it("lists direct sub-folders that match the SKU pattern, upper case and sorted", async () => {
    folder("inbox", "h0422");
    folder("inbox", "GF393", "NESTED01");
    folder("inbox", "_watermark_ref");
    folder("inbox", "bad name");
    writeFileSync(join(root, "inbox", "H0001"), "a file, not a folder");
    expect(await listInboxSkus(root)).toEqual(["GF393", "H0422"]);
  });

  it("uses the settings pattern and is empty without an inbox", async () => {
    expect(await listInboxSkus(root)).toEqual([]);
    folder("inbox", "H0422");
    expect(await listInboxSkus(root, /^GF[0-9]+$/)).toEqual([]);
  });
});

describe("pendingInboxSkus", () => {
  it("drops SKUs that already have a skus row", () => {
    expect(pendingInboxSkus(["GF393", "H0422"], [{ sku: "h0422" }])).toEqual(["GF393"]);
  });
});
