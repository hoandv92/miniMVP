import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_CHAT_NEEDLES,
  AgentChatErrorCode,
  AgentChatSignal,
  agentChatShotError,
  chatSignalSince,
  classifyAgentChatText,
} from "../../src/flow/agent/chat.js";
import { AgentPageWatch } from "../../src/flow/driver/agent-watch.js";
import { countTextOccurrences, listImageSources, PAGE_SCRIPTS, readBodyText } from "../../src/flow/driver/page-scripts.js";
import { FLOW_SELECTORS, FLOW_TEXT } from "../../src/flow/driver/selectors.js";

/*
 * Agent chat failures (FLW-1 amended 2026-11-19). Trial 2 (runbook "Thử Agent Mode"): the batch died with only
 * "Something went wrong. Please try again." in the Agent chat, no RPC error, no banner. That is a batch failure, not
 * an account flag; the unusual-activity sentence keeps tripping the breaker as today.
 */

const UNUSUAL = "We noticed some unusual activity on your account. Please try again later.";
const GENERIC = "Something went wrong. Please try again.";

describe("classifyAgentChatText", () => {
  it("reads the generic chat failure seen in trial 2", () => {
    expect(classifyAgentChatText(GENERIC)).toBe(AgentChatSignal.GENERIC_FAILURE);
  });

  it("reads other generic failures, ignoring case", () => {
    expect(classifyAgentChatText("an error occurred while generating")).toBe(AgentChatSignal.GENERIC_FAILURE);
    expect(classifyAgentChatText("An unexpected error occurred.")).toBe(AgentChatSignal.GENERIC_FAILURE);
    expect(classifyAgentChatText("SOMETHING WENT WRONG")).toBe(AgentChatSignal.GENERIC_FAILURE);
  });

  it("reads the unusual-activity sentence, and it wins over a generic failure in the same text", () => {
    expect(classifyAgentChatText(UNUSUAL)).toBe(AgentChatSignal.UNUSUAL_ACTIVITY);
    expect(classifyAgentChatText(`${GENERIC} ${UNUSUAL}`)).toBe(AgentChatSignal.UNUSUAL_ACTIVITY);
  });

  it("returns null for a normal Agent reply, empty text or garbage", () => {
    expect(classifyAgentChatText("I've generated 5 images for you.")).toBeNull();
    expect(classifyAgentChatText("")).toBeNull();
    expect(classifyAgentChatText(null as unknown as string)).toBeNull();
    expect(classifyAgentChatText(42 as unknown as string)).toBeNull();
  });

  it("takes every phrase from FLOW_TEXT (selectors.ts is the only place that knows Flow's text)", () => {
    expect(AGENT_CHAT_NEEDLES).toEqual([
      FLOW_TEXT.unusualActivity,
      FLOW_TEXT.agentChatSomethingWrong,
      FLOW_TEXT.agentChatErrorOccurred,
      FLOW_TEXT.agentChatUnexpectedError,
    ]);
  });
});

describe("chatSignalSince (only messages that appeared after the pre-Send baseline count)", () => {
  const zeros = AGENT_CHAT_NEEDLES.map(() => 0);
  const at = (index: number, value: number, base = zeros) => base.map((count, i) => (i === index ? value : count));

  it("a failure already on the page before Send is not this batch's failure", () => {
    expect(chatSignalSince(at(1, 1), at(1, 1))).toBeNull();
  });

  it("a new generic failure is a batch failure", () => {
    expect(chatSignalSince(at(1, 1), at(1, 2))).toBe(AgentChatSignal.GENERIC_FAILURE);
    expect(chatSignalSince(zeros, at(3, 1))).toBe(AgentChatSignal.GENERIC_FAILURE);
  });

  it("a new unusual-activity sentence wins over a new generic failure", () => {
    expect(chatSignalSince(zeros, at(0, 1, at(1, 1)))).toBe(AgentChatSignal.UNUSUAL_ACTIVITY);
  });

  it("fewer matches than the baseline (panel re-rendered) is not a signal", () => {
    expect(chatSignalSince(at(1, 3), at(1, 1))).toBeNull();
  });

  it("without a baseline or with malformed counts it never signals (no false batch failure)", () => {
    expect(chatSignalSince(null, at(1, 5))).toBeNull();
    expect(chatSignalSince(zeros, null)).toBeNull();
    expect(chatSignalSince(zeros, [1])).toBeNull();
    expect(chatSignalSince(zeros, ["x", 1, 1, 1] as unknown as number[])).toBeNull();
  });
});

describe("agentChatShotError", () => {
  it("names the shot and the chat failure, says nothing was re-sent and what to do, in Vietnamese", () => {
    const error = agentChatShotError("AG02");
    expect(error.code).toBe(AgentChatErrorCode.CHAT_FAILURE);
    expect(error.message_vi).toContain("AG02");
    expect(error.message_vi).toContain("Something went wrong");
    expect(error.action_vi).toContain("Không tự gửi lại");
  });
});

/* ---------- page scripts (fake DOM on globalThis) ---------- */

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("countTextOccurrences", () => {
  it("counts every needle in the visible text, case-insensitive, without overlapping", () => {
    vi.stubGlobal("document", { body: { innerText: "Something went wrong. SOMETHING WENT WRONG. ok" } });
    expect(countTextOccurrences({ needles: ["something went wrong", "missing", ""] })).toEqual([2, 0, 0]);
  });

  it("counts nothing when the page has no body", () => {
    vi.stubGlobal("document", { body: null });
    expect(countTextOccurrences({ needles: ["a"] })).toEqual([0]);
  });
});

describe("listImageSources", () => {
  it("returns the non-empty src of every matched image", () => {
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) => (selector === FLOW_SELECTORS.anyImage ? [{ src: "https://example.invalid/asb/a=s512" }, { src: "" }, {}] : []),
    });
    expect(listImageSources(FLOW_SELECTORS.anyImage)).toEqual(["https://example.invalid/asb/a=s512"]);
  });
});

/* ---------- AgentPageWatch ---------- */

class FakeWatchPage {
  bodyText = "";
  images: string[] = [];
  failEvaluate = false;
  readonly calls: string[] = [];

  async evaluate<R, A>(script: (arg: A) => R, arg: A): Promise<R> {
    const name = Object.entries(PAGE_SCRIPTS).find(([, fn]) => fn === (script as unknown))?.[0] ?? "unknown";
    this.calls.push(name);
    if (this.failEvaluate) throw new Error("Execution context was destroyed");
    if (script === (countTextOccurrences as unknown)) {
      const { needles } = arg as unknown as { needles: string[] };
      const text = this.bodyText.toLowerCase();
      return needles.map((needle) => text.split(needle.toLowerCase()).length - 1) as R;
    }
    if (script === (readBodyText as unknown)) {
      return this.bodyText as R;
    }
    if (script === (listImageSources as unknown)) {
      expect(arg).toBe(FLOW_SELECTORS.anyImage);
      return [...this.images] as R;
    }
    throw new Error(`unexpected script ${name}`);
  }
}

function watchOn(page: FakeWatchPage): AgentPageWatch {
  return new AgentPageWatch(async () => page);
}

const QUOTA_NOTICE = "You requested 3 images, but you have 0 Nano Banana 3 images left for this 24-hour window (resets in about 19 hours).";

describe("AgentPageWatch quota notice (FMS-5)", () => {
  it("reports a notice of the batch's model that appeared after the baseline, with the hours to reset", async () => {
    const page = new FakeWatchPage();
    const watch = watchOn(page);
    await watch.captureBaseline("Nano Banana 3");
    expect(await watch.checkQuota("Nano Banana 3")).toBeNull();
    page.bodyText = `spark ${QUOTA_NOTICE} Switch to Nano Banana 2.1`;
    expect(await watch.checkQuota("Nano Banana 3")).toEqual({ exhausted: true, resets_in_hours: 19 });
  });

  it("ignores a notice that was already on the page before Send (an old message of this Project) and notices of another model", async () => {
    const page = new FakeWatchPage();
    page.bodyText = QUOTA_NOTICE;
    const watch = watchOn(page);
    await watch.captureBaseline("Nano Banana 3");
    expect(await watch.checkQuota("Nano Banana 3")).toBeNull();
    page.bodyText = `${QUOTA_NOTICE} ${QUOTA_NOTICE}`;
    expect(await watch.checkQuota("Nano Banana 3")).toEqual({ exhausted: true, resets_in_hours: 19 });
    expect(await watch.checkQuota("Nano Banana 2.1")).toBeNull();
  });

  it("never signals before a baseline, and a failing page read is no signal", async () => {
    const page = new FakeWatchPage();
    page.bodyText = QUOTA_NOTICE;
    const watch = watchOn(page);
    expect(await watch.checkQuota("Nano Banana 3")).toBeNull();
    await watch.captureBaseline("Nano Banana 3");
    page.failEvaluate = true;
    await expect(watch.checkQuota("Nano Banana 3")).resolves.toBeNull();
  });
});

describe("AgentPageWatch", () => {
  it("captures the image keys on the page before Send (asb token and /image/ uuid), skipping unknown URLs", async () => {
    const page = new FakeWatchPage();
    page.images = [
      "https://flow.google.com/asb/TOKEN_A=s512-rw",
      "https://flow-content.google/image/00000000-0000-4000-8000-0000000000aa?sig=x",
      "data:image/png;base64,AAAA",
    ];
    const watch = watchOn(page);
    await watch.captureBaseline();
    expect(watch.baselineImageKeys()).toEqual(["asb:TOKEN_A", "00000000-0000-4000-8000-0000000000aa"]);
  });

  it("reports only chat failures that appeared after the baseline", async () => {
    const page = new FakeWatchPage();
    page.bodyText = `old turn: ${GENERIC}`;
    const watch = watchOn(page);
    await watch.captureBaseline();
    expect(await watch.checkChat()).toBeNull();
    page.bodyText += ` new turn: ${GENERIC}`;
    expect(await watch.checkChat()).toBe(AgentChatSignal.GENERIC_FAILURE);
  });

  it("reports a new unusual-activity sentence as unusual activity", async () => {
    const page = new FakeWatchPage();
    const watch = watchOn(page);
    await watch.captureBaseline();
    page.bodyText = UNUSUAL;
    expect(await watch.checkChat()).toBe(AgentChatSignal.UNUSUAL_ACTIVITY);
  });

  it("never signals before a baseline was captured", async () => {
    const page = new FakeWatchPage();
    page.bodyText = GENERIC;
    expect(await watchOn(page).checkChat()).toBeNull();
  });

  it("a failing page read during the wait is no signal and never throws", async () => {
    const page = new FakeWatchPage();
    const watch = watchOn(page);
    await watch.captureBaseline();
    page.failEvaluate = true;
    await expect(watch.checkChat()).resolves.toBeNull();
  });

  it("a failing page read for the baseline throws, so the batch stops BEFORE Send", async () => {
    const page = new FakeWatchPage();
    page.failEvaluate = true;
    await expect(watchOn(page).captureBaseline()).rejects.toThrow();
  });

  it("a new baseline replaces the old one (next batch)", async () => {
    const page = new FakeWatchPage();
    const watch = watchOn(page);
    await watch.captureBaseline();
    page.bodyText = GENERIC;
    page.images = ["https://flow.google.com/asb/TOKEN_B"];
    await watch.captureBaseline();
    expect(await watch.checkChat()).toBeNull();
    expect(watch.baselineImageKeys()).toEqual(["asb:TOKEN_B"]);
  });
});
