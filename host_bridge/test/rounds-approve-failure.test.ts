import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

import { FilesError } from "../src/files/errors.js";
import { approveRound } from "../src/files/rounds.js";

const SKU = "T0001";
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-approve-"));
  control.calls = 0;
  control.failOnCall = 0;
  const images = join(root, "sku", SKU, "02_images");
  mkdirSync(join(images, "round_1"), { recursive: true });
  mkdirSync(join(images, "approved"), { recursive: true });
  writeFileSync(join(images, "approved", "image_1.jpg"), "old-1");
  for (let k = 1; k <= 6; k += 1) writeFileSync(join(images, "round_1", `image_S${k}.jpg`), `new-${k}`);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("approveRound when swapping the folders fails", () => {
  it("puts the previous approved folder back when the second rename fails", async () => {
    control.failOnCall = 2; // 1st rename: approved -> backup; 2nd: staging -> approved
    await expect(approveRound(root, SKU, { round: 1 })).rejects.toBeInstanceOf(FilesError);
    const approved = join(root, "sku", SKU, "02_images", "approved");
    expect(existsSync(approved)).toBe(true);
    expect(readFileSync(join(approved, "image_1.jpg"), "utf8")).toBe("old-1");
    const leftovers = readdirSync(join(root, "sku", SKU, "02_images")).filter((name) => name.startsWith(".approved-"));
    expect(leftovers).toEqual([]);
  });
});
