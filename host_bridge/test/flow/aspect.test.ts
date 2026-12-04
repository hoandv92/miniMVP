import { describe, expect, it } from "vitest";
import { ASPECT_TOLERANCE, aspectMismatch, describeAspect, parseAspectRatio } from "../../src/flow/images/aspect.js";

/** FLW-9 (amend 2026-12-04): every collected Flow image must have the job's aspect ratio. */
describe("parseAspectRatio", () => {
  it("reads W:H with positive whole numbers only", () => {
    expect(parseAspectRatio("1:1")).toBe(1);
    expect(parseAspectRatio(" 3:4 ")).toBe(0.75);
    expect(parseAspectRatio("16:9")).toBeCloseTo(16 / 9);
    for (const bad of ["", "3x4", "0:1", "1:0", "-1:1", "1.5:1", "abc", "3:4:5"]) expect(parseAspectRatio(bad)).toBeNull();
  });
});

describe("describeAspect", () => {
  it("names the nearest Flow ratio, or gives the pixel size", () => {
    expect(describeAspect(1024, 1024)).toBe("1:1");
    expect(describeAspect(1376, 768)).toBe("16:9");
    expect(describeAspect(768, 1376)).toBe("9:16");
    expect(describeAspect(896, 1200)).toBe("3:4");
    expect(describeAspect(1000, 1700)).toBe("1000×1700");
  });
});

describe("aspectMismatch", () => {
  it("accepts an image within the tolerance and names the wrong one", () => {
    expect(ASPECT_TOLERANCE).toBe(0.02);
    expect(aspectMismatch(1024, 1024, "1:1")).toBeNull();
    expect(aspectMismatch(1024, 1010, "1:1")).toBeNull();
    expect(aspectMismatch(1376, 768, "1:1")).toEqual({ actual: "16:9", expected: "1:1" });
    expect(aspectMismatch(1024, 1024, "3:4")).toEqual({ actual: "1:1", expected: "3:4" });
  });
});
