import { afterEach, describe, expect, it, vi } from "vitest";
import { readAssetCard, readPromptChipImages } from "../../src/flow/driver/page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT } from "../../src/flow/driver/selectors.js";
import { extractAssetToken } from "../../src/flow/images/url.js";

/*
 * The page scripts run inside Flow through page.evaluate; here they run against a tiny fake DOM stubbed on
 * globalThis. Only the members the scripts use are modelled.
 */

const S = FLOW_SELECTORS;
const FILE = "ref_a-0123456789ab.jpg";
const OTHER = "ref_b-ba9876543210.png";

interface FakeElement {
  textContent: string | null;
  getBoundingClientRect(): { width: number; height: number };
  matches(selector: string): boolean;
  querySelector(selector: string): FakeElement | null;
  src?: string;
}

function element(options: { text?: string; size?: number; active?: boolean; image?: FakeElement | null; src?: string } = {}): FakeElement {
  const size = options.size ?? 50;
  return {
    textContent: options.text ?? "",
    getBoundingClientRect: () => ({ width: size, height: size }),
    matches: (selector) => selector === S.activeAssetCard && options.active === true,
    querySelector: (selector) => (selector === S.promptChipImage ? (options.image ?? null) : null),
    src: options.src,
  };
}

function stubDocument(bySelector: Record<string, FakeElement[]>): void {
  vi.stubGlobal("document", {
    querySelectorAll: (selector: string) => bySelector[selector] ?? [],
  });
}

const cardArgs = (fileName: string) => ({
  selector: S.assetCard,
  activeSelector: S.activeAssetCard,
  fileName,
  uploadingText: FLOW_TEXT.uploading,
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readAssetCard (B2: name and Uploading read from one card text)", () => {
  it("a card showing the file name and Uploading counts as uploading (the B2 trap)", () => {
    stubDocument({ [S.assetCard]: [element({ text: `Uploading${FILE}Image`, active: true })] });
    expect(readAssetCard(cardArgs(FILE))).toEqual({ matches: 1, uploading: 1, active: true });
  });

  it("a card with only the file name is ready", () => {
    stubDocument({ [S.assetCard]: [element({ text: `${FILE}Image` })] });
    expect(readAssetCard(cardArgs(FILE))).toEqual({ matches: 1, uploading: 0, active: false });
  });

  it("ignores other files, hidden cards and an absent library", () => {
    stubDocument({ [S.assetCard]: [element({ text: `Uploading${OTHER}` }), element({ text: `Uploading${FILE}`, size: 0 })] });
    expect(readAssetCard(cardArgs(FILE))).toEqual({ matches: 0, uploading: 0, active: false });
    stubDocument({});
    expect(readAssetCard(cardArgs(FILE))).toEqual({ matches: 0, uploading: 0, active: false });
  });

  it("a file name containing the label is not mistaken for an uploading card", () => {
    const tricky = "Uploading_shot-0123456789ab.jpg";
    stubDocument({ [S.assetCard]: [element({ text: `${tricky}Image` })] });
    expect(readAssetCard(cardArgs(tricky)).uploading).toBe(0);
    // Label text split around the name must not join into a false "Uploading" either.
    const split = "ing.jpg";
    stubDocument({ [S.assetCard]: [element({ text: `Upload${split}` })] });
    expect(readAssetCard(cardArgs(split)).uploading).toBe(0);
  });

  it("two cards with the same name (duplicate upload): still uploading while any of them is", () => {
    stubDocument({ [S.assetCard]: [element({ text: FILE }), element({ text: `Uploading ${FILE}` })] });
    expect(readAssetCard(cardArgs(FILE))).toEqual({ matches: 2, uploading: 1, active: false });
  });
});

describe("readPromptChipImages (chip identity, B2)", () => {
  const TOKEN_A = "PLACEHOLDER_token-A";
  const TOKEN_B = "PLACEHOLDER_token-B";

  it("returns the image src of each visible chip in order; extractAssetToken turns it into the asset token", () => {
    stubDocument({
      [S.promptChip]: [
        element({ image: element({ src: `https://flow.google.com/asb/${TOKEN_A}=s512-rw` }) }),
        element({ size: 0, image: element({ src: "https://flow.google.com/asb/HIDDEN=s512-rw" }) }),
        element({ image: element({ src: `https://flow.google.com/asb/${TOKEN_B}=s512-rw` }) }),
      ],
    });

    const sources = readPromptChipImages({ selector: S.promptChip, imageSelector: S.promptChipImage });

    expect(sources).toHaveLength(2);
    expect(sources.map(extractAssetToken)).toEqual([TOKEN_A, TOKEN_B]);
  });

  it("gives null for a chip without an image or with an empty src", () => {
    stubDocument({ [S.promptChip]: [element({ image: null }), element({ image: element({ src: "" }) })] });
    expect(readPromptChipImages({ selector: S.promptChip, imageSelector: S.promptChipImage })).toEqual([null, null]);
  });
});
