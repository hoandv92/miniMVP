import { describe, expect, it } from "vitest";
import { countQuotaNotices, parseQuotaNotice } from "../../src/flow/guard/quota-notice.js";

/** The sentence Flow showed on 2026-12-17 when Nano Banana 3 ran out (page text, whitespace as the browser gives it). */
const REAL =
  "spark You requested 3 images, but you have 0 Nano Banana 3 images left for this 24-hour window (resets in about 19 hours). You can wait for the reset, upgrade to raise your limit, or switch to another model below. right_panel_open Use side panel Switch to Nano Banana 2.1";

describe("countQuotaNotices (FMS-5: only a notice that appeared after the pre-Send baseline counts)", () => {
  it("counts every notice of the named model", () => {
    expect(countQuotaNotices(REAL, "Nano Banana 3")).toBe(1);
    expect(countQuotaNotices(`${REAL} ... ${REAL}`, "Nano Banana 3")).toBe(2);
    expect(countQuotaNotices(REAL, "Nano Banana 2.1")).toBe(0);
    expect(countQuotaNotices("", "Nano Banana 3")).toBe(0);
    expect(countQuotaNotices(REAL, "")).toBe(0);
  });
});

describe("parseQuotaNotice (FMS-3)", () => {
  it("reads the real sentence: the model is out and resets in 19 hours", () => {
    expect(parseQuotaNotice(REAL, "Nano Banana 3")).toEqual({ exhausted: true, resets_in_hours: 19 });
  });

  it("without the reset part the model is still out, the hours are unknown", () => {
    expect(parseQuotaNotice("You requested 3 images, but you have 0 Nano Banana 3 images left for this window.", "Nano Banana 3")).toEqual({ exhausted: true, resets_in_hours: null });
  });

  it("reads one hour, wrapped lines, extra spaces and any case", () => {
    expect(parseQuotaNotice("YOU HAVE 0   nano banana 2.1\nimages left (resets in about 1 hour)", "Nano Banana 2.1")).toEqual({ exhausted: true, resets_in_hours: 1 });
  });

  it("is about another model: nothing is out for this one", () => {
    expect(parseQuotaNotice(REAL, "Nano Banana 2.1")).toEqual({ exhausted: false });
    expect(parseQuotaNotice(REAL, "Nano Banana 2")).toEqual({ exhausted: false });
  });

  it("images left (not zero) or no sentence at all is not a quota problem", () => {
    expect(parseQuotaNotice("you have 2 Nano Banana 3 images left (resets in about 5 hours)", "Nano Banana 3")).toEqual({ exhausted: false });
    expect(parseQuotaNotice("you have 10 Nano Banana 3 images left", "Nano Banana 3")).toEqual({ exhausted: false });
    expect(parseQuotaNotice("Introducing Nano Banana 3 ... What's next?", "Nano Banana 3")).toEqual({ exhausted: false });
    expect(parseQuotaNotice("", "Nano Banana 3")).toEqual({ exhausted: false });
  });

  it("a model name with regex characters is matched literally", () => {
    expect(parseQuotaNotice("you have 0 Nano Banana 2.1 images left", "Nano Banana 2.1")).toEqual({ exhausted: true, resets_in_hours: null });
    expect(parseQuotaNotice("you have 0 Nano Banana 2x1 images left", "Nano Banana 2.1")).toEqual({ exhausted: false });
  });

  it("an empty model name never matches", () => {
    expect(parseQuotaNotice(REAL, "")).toEqual({ exhausted: false });
  });
});
