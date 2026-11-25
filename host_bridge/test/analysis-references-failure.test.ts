import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const control = vi.hoisted(() => ({ failOnCall: 0, calls: 0 }));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      control.calls += 1;
      if (control.calls === control.failOnCall) {
        throw Object.assign(new Error("simulated"), { code: "EPERM" });
      }
      return actual.rename(from, to);
    },
  };
});

import { copySkuReferences } from "../src/files/analysis.js";
import { FilesError } from "../src/files/errors.js";

const SKU = "T0001";
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-refs-"));
  control.calls = 0;
  control.failOnCall = 0;
  const sku = join(root, "sku", SKU);
  mkdirSync(join(sku, "00_source"), { recursive: true });
  mkdirSync(join(sku, "01_analysis", "reference"), { recursive: true });
  writeFileSync(join(sku, "00_source", "a.jpg"), "src-a");
  writeFileSync(join(sku, "00_source", "b.jpg"), "src-b");
  writeFileSync(join(sku, "01_analysis", "reference", "ref_1.jpg"), "old-ref");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("copySkuReferences when swapping the folders fails", () => {
  it("puts the previous reference folder back when the second rename fails", async () => {
    control.failOnCall = 2; // 1st rename: reference -> backup; 2nd: staging -> reference
    await expect(copySkuReferences(root, SKU, ["a.jpg", "b.jpg"])).rejects.toBeInstanceOf(FilesError);
    const analysis = join(root, "sku", SKU, "01_analysis");
    expect(existsSync(join(analysis, "reference"))).toBe(true);
    expect(readFileSync(join(analysis, "reference", "ref_1.jpg"), "utf8")).toBe("old-ref");
    expect(readdirSync(analysis).filter((name) => name.startsWith(".reference-"))).toEqual([]);
  });
});
