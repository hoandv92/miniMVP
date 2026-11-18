import { describe, expect, it } from "vitest";
import { isBlankUrl, isFlowProjectUrl, isFlowUrl, pickFallbackTab, pickTab } from "../../src/flow/browser/tabs.js";

const HOME = "https://flow.google.com/";
const PROJECT_A = "https://flow.google.com/project/aaa";
const PROJECT_B = "https://flow.google.com/project/bbb?x=1";
const OTHER = "https://www.google.com/search?q=flow";
const LOGIN = "https://accounts.google.com/signin";

const noTaint = () => false;
const taintSet = (...urls: string[]) => (url: string) => urls.includes(url);

describe("isFlowUrl / isFlowProjectUrl", () => {
  it("accepts https flow.google.com pages", () => {
    expect(isFlowUrl(HOME)).toBe(true);
    expect(isFlowUrl(PROJECT_A)).toBe(true);
  });

  it("rejects look-alike hosts, other schemes and garbage", () => {
    expect(isFlowUrl("https://flow.google.com.evil.test/project/a")).toBe(false);
    expect(isFlowUrl("https://notflow.google.com/")).toBe(false);
    expect(isFlowUrl("http://flow.google.com/")).toBe(false);
    expect(isFlowUrl("about:blank")).toBe(false);
    expect(isFlowUrl("not a url")).toBe(false);
    expect(isFlowUrl(OTHER)).toBe(false);
  });

  it("recognises project pages only with a project id", () => {
    expect(isFlowProjectUrl(PROJECT_A)).toBe(true);
    expect(isFlowProjectUrl(PROJECT_B)).toBe(true);
    expect(isFlowProjectUrl(HOME)).toBe(false);
    expect(isFlowProjectUrl("https://flow.google.com/project/")).toBe(false);
    expect(isFlowProjectUrl("https://evil.test/project/aaa")).toBe(false);
  });
});

describe("pickTab", () => {
  it("prefers a non-tainted project tab over any other Flow tab", () => {
    expect(pickTab([OTHER, HOME, PROJECT_A], noTaint)).toBe(2);
  });

  it("falls back to any Flow tab when no project tab exists", () => {
    expect(pickTab([OTHER, HOME], noTaint)).toBe(1);
  });

  it("returns null when no Flow tab exists (caller opens one)", () => {
    expect(pickTab([OTHER, "about:blank", LOGIN], noTaint)).toBeNull();
    expect(pickTab([], noTaint)).toBeNull();
  });

  it("never picks a tainted project, even as the generic Flow fallback", () => {
    expect(pickTab([PROJECT_A, PROJECT_B], taintSet(PROJECT_A))).toBe(1);
    expect(pickTab([PROJECT_A, HOME], taintSet(PROJECT_A))).toBe(1);
    expect(pickTab([PROJECT_A], taintSet(PROJECT_A))).toBeNull();
  });

  it("never picks a tainted URL of any kind", () => {
    expect(pickTab([HOME], taintSet(HOME))).toBeNull();
  });

  it("picks the first eligible tab deterministically", () => {
    expect(pickTab([PROJECT_A, PROJECT_B], noTaint)).toBe(0);
  });
});

describe("pickFallbackTab", () => {
  it("reuses a (tainted) Flow tab before a blank one so only one Flow tab ever exists", () => {
    expect(pickFallbackTab(["about:blank", PROJECT_A])).toBe(1);
  });

  it("reuses a blank tab when no Flow tab exists", () => {
    expect(pickFallbackTab([OTHER, "chrome://newtab/"])).toBe(1);
  });

  it("returns null when only unrelated tabs exist", () => {
    expect(pickFallbackTab([OTHER, LOGIN])).toBeNull();
  });
});

describe("isBlankUrl", () => {
  it("covers new-tab, blank and error pages", () => {
    for (const url of ["", "about:blank", "chrome://newtab/", "chrome://new-tab-page/", "chrome-error://chromewebdata/"]) {
      expect(isBlankUrl(url)).toBe(true);
    }
    expect(isBlankUrl(HOME)).toBe(false);
  });
});
