import { describe, expect, it } from "vitest";
import { contentHash, hashedReferenceName, HASH_LENGTH } from "../../src/flow/images/ref-names.js";

describe("contentHash", () => {
  it("is stable for the same bytes and differs for different bytes", () => {
    const a = Buffer.from("same image bytes");
    expect(contentHash(a)).toBe(contentHash(Buffer.from("same image bytes")));
    expect(contentHash(a)).not.toBe(contentHash(Buffer.from("other image bytes")));
  });

  it(`is ${HASH_LENGTH} lowercase hex characters`, () => {
    expect(contentHash(Buffer.from("x"))).toMatch(new RegExp(`^[0-9a-f]{${HASH_LENGTH}}$`));
  });
});

describe("hashedReferenceName", () => {
  const bytes = Buffer.from("pixels-v1");

  it("keeps the stem and extension and inserts the hash", () => {
    expect(hashedReferenceName("ref_1.jpg", bytes)).toBe(`ref_1-${contentHash(bytes)}.jpg`);
  });

  it("gives the same name for the same content and a different name when the content changes", () => {
    const first = hashedReferenceName("ref_1.jpg", bytes);
    expect(hashedReferenceName("ref_1.jpg", Buffer.from("pixels-v1"))).toBe(first);
    expect(hashedReferenceName("ref_1.jpg", Buffer.from("pixels-v2"))).not.toBe(first);
  });

  it("drops any directory part and unsafe characters, lowercases the extension", () => {
    const name = hashedReferenceName("01_analysis/reference/My Ref (1).JPG", bytes);
    expect(name).toBe(`My_Ref_1-${contentHash(bytes)}.jpg`);
    expect(name).not.toMatch(/[\\/ ()]/);
  });

  it("handles names without an extension", () => {
    expect(hashedReferenceName("ref", bytes)).toBe(`ref-${contentHash(bytes)}`);
  });

  it("falls back to a neutral stem when nothing safe is left", () => {
    expect(hashedReferenceName("???.png", bytes)).toBe(`ref-${contentHash(bytes)}.png`);
  });
});
