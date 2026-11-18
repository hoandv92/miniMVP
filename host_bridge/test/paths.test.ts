import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DataArea,
  DEFAULT_SKU_PATTERN,
  isValidSku,
  PathErrorCode,
  PathGuardError,
  resolveSkuPath,
} from "../src/files/paths.js";

let dataRoot: string;

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-paths-"));
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

function expectPathError(fn: () => unknown, code: PathErrorCode): PathGuardError {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(PathGuardError);
    const guardError = error as PathGuardError;
    expect(guardError.code).toBe(code);
    expect(guardError.message_vi.length).toBeGreaterThan(0);
    expect(guardError.action_vi.length).toBeGreaterThan(0);
    return guardError;
  }
  return expect.unreachable("expected a PathGuardError");
}

describe("isValidSku", () => {
  it("accepts the default pattern", () => {
    expect(isValidSku("A0123")).toBe(true);
    expect(isValidSku("ABC")).toBe(true);
    expect(isValidSku(`A${"9".repeat(15)}`)).toBe(true);
  });

  it("rejects lowercase, too short, too long and traversal-like values", () => {
    for (const sku of ["a0123", "AB", `A${"9".repeat(16)}`, "0ABC", "A01-23", "..", "A0123\\..", ""]) {
      expect(isValidSku(sku), sku).toBe(false);
    }
  });

  it("rejects Windows device names even when they match the pattern", () => {
    for (const sku of ["NUL", "CON", "AUX", "PRN", "COM1", "LPT9"]) {
      expect(isValidSku(sku), sku).toBe(false);
    }
  });

  it("is not stateful with a global-flag pattern", () => {
    const pattern = /^[A-Z][A-Z0-9]{2,15}$/g;
    expect(isValidSku("A0123", pattern)).toBe(true);
    expect(isValidSku("A0123", pattern)).toBe(true);
  });

  it("accepts a caller-supplied pattern (settings.sku_pattern)", () => {
    const pattern = /^SKU-\d{4}$/;
    expect(isValidSku("SKU-0001", pattern)).toBe(true);
    expect(isValidSku("A0123", pattern)).toBe(false);
  });

  it("exposes the default pattern as a named constant", () => {
    expect(DEFAULT_SKU_PATTERN.source).toBe("^[A-Z][A-Z0-9]{2,15}$");
  });
});

describe("resolveSkuPath", () => {
  it("accepts a valid relative path inside sku\\A0123\\", () => {
    const resolved = resolveSkuPath(dataRoot, "A0123", "02_images/round_1/image_3.jpg");
    expect(resolved).toBe(join(dataRoot, "sku", "A0123", "02_images", "round_1", "image_3.jpg"));
  });

  it("accepts backslash separators", () => {
    const resolved = resolveSkuPath(dataRoot, "A0123", "02_images\\round_1\\image_3.jpg");
    expect(resolved).toBe(join(dataRoot, "sku", "A0123", "02_images", "round_1", "image_3.jpg"));
  });

  it("resolves inside inbox\\ when asked", () => {
    const resolved = resolveSkuPath(dataRoot, "A0123", "product_info.txt", { area: DataArea.Inbox });
    expect(resolved).toBe(join(dataRoot, "inbox", "A0123", "product_info.txt"));
  });

  it("returns the SKU folder itself for an empty relative path", () => {
    expect(resolveSkuPath(dataRoot, "A0123", "")).toBe(join(dataRoot, "sku", "A0123"));
  });

  it("allows Vietnamese file names and dots inside names", () => {
    const resolved = resolveSkuPath(dataRoot, "A0123", "00_source/ảnh gốc.v2.jpg");
    expect(resolved).toBe(join(dataRoot, "sku", "A0123", "00_source", "ảnh gốc.v2.jpg"));
  });

  it("rejects an invalid SKU with SKU_INVALID", () => {
    expectPathError(() => resolveSkuPath(dataRoot, "a0123", "x.json"), PathErrorCode.SkuInvalid);
    expectPathError(() => resolveSkuPath(dataRoot, "..", "x.json"), PathErrorCode.SkuInvalid);
  });

  it("uses a caller-supplied SKU pattern", () => {
    const pattern = /^SKU-\d{4}$/;
    expect(resolveSkuPath(dataRoot, "SKU-0001", "a.txt", { skuPattern: pattern })).toBe(
      join(dataRoot, "sku", "SKU-0001", "a.txt"),
    );
    expectPathError(() => resolveSkuPath(dataRoot, "A0123", "a.txt", { skuPattern: pattern }), PathErrorCode.SkuInvalid);
  });

  it("still contains a permissive custom pattern that would allow traversal", () => {
    const permissive = /^.+$/;
    expectPathError(
      () => resolveSkuPath(dataRoot, "..", "a.txt", { skuPattern: permissive }),
      PathErrorCode.PathInvalid,
    );
    expectPathError(
      () => resolveSkuPath(dataRoot, "A/../../x", "a.txt", { skuPattern: permissive }),
      PathErrorCode.PathInvalid,
    );
  });

  const invalidPaths: Array<[string, string]> = [
    ["parent traversal", "../B0001/secret.json"],
    ["nested traversal", "02_images/../../B0001/x.jpg"],
    ["backslash traversal", "..\\..\\x.txt"],
    ["traversal that returns inside", "02_images/../01_analysis/brief.json"],
    ["current-dir segment", "./brief.json"],
    ["drive letter", "C:\\Windows\\win.ini"],
    ["drive-relative", "C:brief.json"],
    ["UNC path", "\\\\server\\share\\x.txt"],
    ["device path", "\\\\?\\C:\\x.txt"],
    ["absolute POSIX path", "/etc/passwd"],
    ["leading backslash", "\\Windows\\win.ini"],
    ["empty segment", "02_images//image_1.jpg"],
    ["trailing separator", "02_images/"],
    ["NUL character", "brief\u0000.json"],
    ["control character", "brief\u001f.json"],
    ["less-than", "a<b.txt"],
    ["greater-than", "a>b.txt"],
    ["colon (alternate data stream)", "brief.json:evil"],
    ["double quote", 'a"b.txt'],
    ["pipe", "a|b.txt"],
    ["question mark", "a?.txt"],
    ["asterisk", "*.jpg"],
    ["trailing dot", "brief.json."],
    ["trailing space", "brief.json "],
    ["dot-space segment", ".. /x.txt"],
    ["triple dots", ".../x.txt"],
    ["reserved device name", "NUL"],
    ["reserved device name with extension", "02_images/con.txt"],
    ["reserved COM port", "com1.json"],
    ["too long", `${"a".repeat(300)}.txt`],
  ];

  for (const [label, rel] of invalidPaths) {
    it(`rejects ${label} with PATH_INVALID`, () => {
      expectPathError(() => resolveSkuPath(dataRoot, "A0123", rel), PathErrorCode.PathInvalid);
    });
  }

  it("does not echo raw control characters in the Vietnamese message", () => {
    const error = expectPathError(() => resolveSkuPath(dataRoot, "A0123", "a\u0000b"), PathErrorCode.PathInvalid);
    expect(error.message_vi).not.toContain("\u0000");
  });

  it("is not fooled by a sibling folder sharing the prefix (sku-evil)", () => {
    // A SKU whose resolved folder is a sibling of sku\ must be rejected even with a permissive pattern.
    const permissive = /^.+$/;
    expectPathError(
      () => resolveSkuPath(dataRoot, "../sku-evil", "a.txt", { skuPattern: permissive }),
      PathErrorCode.PathInvalid,
    );
  });
});
