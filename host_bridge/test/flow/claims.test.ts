import { describe, expect, it } from "vitest";
import { ClaimRegistry } from "../../src/flow/images/claims.js";

describe("ClaimRegistry", () => {
  it("accepts an image once, then refuses the same image", () => {
    const registry = new ClaimRegistry();
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k1" })).toBe(true);
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k1" })).toBe(false);
  });

  it("refuses when only the mediaId repeats", () => {
    const registry = new ClaimRegistry();
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k1" })).toBe(true);
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k2" })).toBe(false);
  });

  it("refuses when only the image key repeats", () => {
    const registry = new ClaimRegistry();
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k1" })).toBe(true);
    expect(registry.tryClaim({ mediaId: "m2", imageKey: "k1" })).toBe(false);
  });

  it("refuses everything excluded before Send, and does not claim it", () => {
    const registry = new ClaimRegistry();
    registry.exclude({ mediaIds: ["old-1"], imageKeys: ["old-key"] });
    expect(registry.tryClaim({ mediaId: "old-1", imageKey: "fresh" })).toBe(false);
    expect(registry.tryClaim({ mediaId: "fresh", imageKey: "old-key" })).toBe(false);
    expect(registry.tryClaim({ mediaId: "fresh", imageKey: "fresh-key" })).toBe(true);
  });

  it("does not leave a half claim behind when a claim is refused", () => {
    const registry = new ClaimRegistry();
    registry.tryClaim({ mediaId: "m1", imageKey: "k1" });
    expect(registry.tryClaim({ mediaId: "m2", imageKey: "k1" })).toBe(false);
    // m2 must still be free because the refused attempt claimed nothing.
    expect(registry.tryClaim({ mediaId: "m2", imageKey: "k2" })).toBe(true);
  });

  it("accepts records with only one of the identifiers", () => {
    const registry = new ClaimRegistry();
    expect(registry.tryClaim({ mediaId: "m1" })).toBe(true);
    expect(registry.tryClaim({ mediaId: "m1" })).toBe(false);
    expect(registry.tryClaim({ imageKey: "k9" })).toBe(true);
    expect(registry.tryClaim({ imageKey: "k9" })).toBe(false);
  });

  it("refuses a record with no identifier at all", () => {
    expect(new ClaimRegistry().tryClaim({})).toBe(false);
  });

  it("is shared across scenes and jobs using the same registry", () => {
    const registry = new ClaimRegistry();
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k1" })).toBe(true);
    // A second scene or job running in the same Project must not take it.
    expect(registry.tryClaim({ mediaId: "m1", imageKey: "k1" })).toBe(false);
  });
});
