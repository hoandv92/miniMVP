import { describe, expect, it } from "vitest";
import { extractAssetToken, extractImageKey, normalizeImageUrl } from "../../src/flow/images/url.js";

const UUID = "0b9f2c1e-4d3a-4f6b-8a7c-1e2d3c4b5a69";
const TOKEN = "AbCdEf_123-xyz";

describe("normalizeImageUrl", () => {
  const cases: Array<[string, string, string]> = [
    ["width suffix", "https://lh3.googleusercontent.com/abc=w512-h768", "https://lh3.googleusercontent.com/abc=s0"],
    ["size suffix", "https://lh3.googleusercontent.com/abc=s512", "https://lh3.googleusercontent.com/abc=s0"],
    ["size with flags", "https://lh3.googleusercontent.com/abc=s1024-c", "https://lh3.googleusercontent.com/abc=s0"],
    ["already s0", "https://lh3.googleusercontent.com/abc=s0", "https://lh3.googleusercontent.com/abc=s0"],
    ["ggpht host", "https://lh3.ggpht.com/abc=w200", "https://lh3.ggpht.com/abc=s0"],
    // Signed URLs from Flow's own frames are already full size; rewriting them breaks the signature (real run B3: 403).
    ["flow-content host stays untouched", "https://flow-content.google/image/abc?sig=x&exp=1", "https://flow-content.google/image/abc?sig=x&exp=1"],
    ["flow-content host with a size suffix stays untouched", "https://flow-content.google/image/abc=s256?sig=x", "https://flow-content.google/image/abc=s256?sig=x"],
    ["bare asb token", `https://flow.google.com/asb/${TOKEN}`, `https://flow.google.com/asb/${TOKEN}=s0`],
    ["bare asb token with query", `https://flow.google.com/asb/${TOKEN}?foo=1&bar=2`, `https://flow.google.com/asb/${TOKEN}=s0?foo=1&bar=2`],
    ["suffix before query", "https://lh3.googleusercontent.com/abc=w300?authuser=0", "https://lh3.googleusercontent.com/abc=s0?authuser=0"],
    ["asb with suffix", `https://flow.google.com/asb/${TOKEN}=w400`, `https://flow.google.com/asb/${TOKEN}=s0`],
  ];

  for (const [name, input, expected] of cases) {
    it(`handles ${name}`, () => {
      expect(normalizeImageUrl(input)).toBe(expected);
    });
  }

  it("is idempotent", () => {
    for (const [, input] of cases) {
      const once = normalizeImageUrl(input);
      expect(normalizeImageUrl(once)).toBe(once);
    }
  });

  it("leaves non-image hosts untouched", () => {
    const url = "https://example.com/pic=w200";
    expect(normalizeImageUrl(url)).toBe(url);
  });

  it("returns garbage unchanged without throwing", () => {
    expect(normalizeImageUrl("")).toBe("");
    expect(normalizeImageUrl("not a url")).toBe("not a url");
  });
});

describe("extractImageKey", () => {
  it("extracts the uuid from /image/<uuid> paths", () => {
    expect(extractImageKey(`https://flow.google.com/image/${UUID}=s0?x=1`)).toBe(UUID);
    expect(extractImageKey(`https://flow.google.com/image/${UUID.toUpperCase()}`)).toBe(UUID);
  });

  it("extracts asb tokens with suffix and query stripped", () => {
    expect(extractImageKey(`https://flow.google.com/asb/${TOKEN}=s0`)).toBe(`asb:${TOKEN}`);
    expect(extractImageKey(`https://flow.google.com/asb/${TOKEN}=w400?authuser=0`)).toBe(`asb:${TOKEN}`);
    expect(extractImageKey(`https://flow.google.com/asb/${TOKEN}`)).toBe(`asb:${TOKEN}`);
  });

  it("gives the same key for different sizes of one image", () => {
    expect(extractImageKey(`https://flow.google.com/asb/${TOKEN}=w100`)).toBe(extractImageKey(`https://flow.google.com/asb/${TOKEN}=s0`));
  });

  it("returns null when there is no key", () => {
    expect(extractImageKey("https://example.com/x.png")).toBeNull();
    expect(extractImageKey("")).toBeNull();
  });
});

describe("extractAssetToken (chip identity, B2)", () => {
  it("takes the path part after /asb/ up to = or ?", () => {
    expect(extractAssetToken(`https://flow.google.com/asb/${TOKEN}=s512-rw`)).toBe(TOKEN);
    expect(extractAssetToken(`https://flow.google.com/asb/${TOKEN}?authuser=0`)).toBe(TOKEN);
    expect(extractAssetToken(`https://flow.google.com/asb/${TOKEN}`)).toBe(TOKEN);
    expect(extractAssetToken(`/asb/${TOKEN}=s512-rw`)).toBe(TOKEN);
  });

  it("gives the same token for the chip src and the as29s URL of one asset", () => {
    expect(extractAssetToken(`https://flow.google.com/asb/${TOKEN}=s512-rw`)).toBe(extractAssetToken(`https://lh3.googleusercontent.com/asb/${TOKEN}=s0`));
  });

  it("returns null when the src carries no /asb/ token", () => {
    expect(extractAssetToken("https://example.com/x.png")).toBeNull();
    expect(extractAssetToken(`https://flow.google.com/image/${UUID}`)).toBeNull();
    expect(extractAssetToken("https://flow.google.com/asb/=s512")).toBeNull();
    expect(extractAssetToken("")).toBeNull();
    expect(extractAssetToken(null)).toBeNull();
    expect(extractAssetToken(undefined)).toBeNull();
  });
});
