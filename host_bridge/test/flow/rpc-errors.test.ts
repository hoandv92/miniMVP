import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Frame, parseEnvelope } from "../../src/flow/network/envelope.js";
import {
  classifyEnvelopeErrors,
  classifyFrameError,
  RpcErrorKind,
  type RpcErrorResult,
} from "../../src/flow/network/errors.js";
import { RpcId } from "../../src/flow/network/records.js";

function fixture(name: string): string {
  return readFileSync(fileURLToPath(new URL(`../fixtures/batchexecute/${name}`, import.meta.url)), "utf8");
}

function errorFrame(rpcid: string, code: number | null, reasons: string[], raw: unknown[] = [code, null, reasons]): Frame {
  return { rpcid, payload: null, payloadParsed: true, error: { code, reasons, raw } };
}

const AFTER_SEND = { generationSubmitted: true } as const;
const BEFORE_SEND = { generationSubmitted: false } as const;
/** An rpcid that is neither the image result nor the agent chat one. */
const OTHER_RPC = "zzOther";

function kindOf(frame: Frame): string | undefined {
  return classifyFrameError(frame, AFTER_SEND)?.kind;
}

function expectVietnameseGuidance(result: RpcErrorResult | null): void {
  expect(result?.message_vi.length).toBeGreaterThan(10);
  expect(result?.action_vi.length).toBeGreaterThan(10);
}

describe("classifyFrameError: unusual activity", () => {
  it("classifies the unusual-activity fixture as fatal after Send", () => {
    const [frame] = parseEnvelope(fixture("error-unusual-activity.txt"));

    const result = classifyFrameError(frame as Frame, AFTER_SEND);

    expect(result).toMatchObject({ kind: RpcErrorKind.UNUSUAL_ACTIVITY, fatal: true, code: 3, rpcid: RpcId.IMAGE_RESULT });
    expect(result?.message_vi).toContain("hoạt động bất thường");
    expect(result?.action_vi).toContain("/resume_flow");
  });

  it.each([
    ["PUBLIC_ERROR_UNUSUAL_ACTIVITY"],
    ["UNUSUAL_ACTIVITY_DETECTED"],
    ["PUBLIC_ERROR_BOT_DETECTED"],
    ["ABUSE"],
    ["RECAPTCHA_REQUIRED"],
  ])("matches reason code %s", (reason) => {
    expect(kindOf(errorFrame(OTHER_RPC, 9, [reason]))).toBe(RpcErrorKind.UNUSUAL_ACTIVITY);
  });

  it("matches the sentence case-insensitively inside reasons", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 9, ["WE NOTICED SOME UNUSUAL ACTIVITY on this account"]))).toBe(
      RpcErrorKind.UNUSUAL_ACTIVITY,
    );
  });

  it("matches the sentence when it sits only in the raw block outside ErrorInfo", () => {
    const raw = [9, "We noticed some unusual activity. Please try again later."];

    expect(kindOf(errorFrame(OTHER_RPC, 9, [], raw))).toBe(RpcErrorKind.UNUSUAL_ACTIVITY);
  });

  it("treats a bare code 3 as unusual activity (heuristic)", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 3, []))).toBe(RpcErrorKind.UNUSUAL_ACTIVITY);
  });

  it("does not match tokens that merely contain BOT or ABUSE as part of a word", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 9, ["ROBOTICS_DISABLED", "NONABUSED"]))).toBe(RpcErrorKind.GENERIC);
  });
});

describe("classifyFrameError: safety", () => {
  it.each([["PUBLIC_ERROR_SAFETY_FILTER"], ["SAFETY_BLOCKED"], ["POLICY_VIOLATION"], ["UNSAFE_CONTENT"], ["RAI_FILTERED"]])(
    "matches reason code %s",
    (reason) => {
      const result = classifyFrameError(errorFrame(OTHER_RPC, 9, [reason]), AFTER_SEND);

      expect(result).toMatchObject({ kind: RpcErrorKind.SAFETY, fatal: true });
      expect(result?.message_vi).toContain("bộ lọc an toàn");
    },
  );

  it("wins over the generic code-3 rule", () => {
    expect(kindOf(errorFrame(RpcId.IMAGE_RESULT, 3, ["RAI_FILTERED"]))).toBe(RpcErrorKind.SAFETY);
  });
});

describe("classifyFrameError: quota", () => {
  it("classifies the quota fixture (code 8) as fatal after Send", () => {
    const [frame] = parseEnvelope(fixture("error-quota.txt"));

    const result = classifyFrameError(frame as Frame, AFTER_SEND);

    expect(result).toMatchObject({ kind: RpcErrorKind.QUOTA, fatal: true, code: 8 });
    expect(result?.message_vi).toContain("hạn mức");
  });

  it.each([["RESOURCE_EXHAUSTED"], ["QUOTA_EXCEEDED"], ["INSUFFICIENT_CREDIT"], ["RATE_LIMIT_EXCEEDED"]])(
    "matches reason code %s",
    (reason) => {
      expect(kindOf(errorFrame(OTHER_RPC, 9, [reason]))).toBe(RpcErrorKind.QUOTA);
    },
  );

  it("matches code 8 without any reason", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 8, []))).toBe(RpcErrorKind.QUOTA);
  });

  it("wins over the generic code-3 rule", () => {
    expect(kindOf(errorFrame(RpcId.IMAGE_RESULT, 3, ["RESOURCE_EXHAUSTED"]))).toBe(RpcErrorKind.QUOTA);
  });
});

describe("classifyFrameError: precedence", () => {
  it("explicit unusual-activity signals beat safety and quota", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 8, ["PUBLIC_ERROR_UNUSUAL_ACTIVITY", "RESOURCE_EXHAUSTED"]))).toBe(
      RpcErrorKind.UNUSUAL_ACTIVITY,
    );
    expect(kindOf(errorFrame(OTHER_RPC, 9, ["RECAPTCHA_REQUIRED", "SAFETY_BLOCKED"]))).toBe(RpcErrorKind.UNUSUAL_ACTIVITY);
  });

  it("safety beats quota", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 8, ["SAFETY_BLOCKED"]))).toBe(RpcErrorKind.SAFETY);
  });
});

describe("classifyFrameError: no loose substring matching (bẫy B7)", () => {
  it("a '429' or the word quota inside a free-text message trips nothing", () => {
    const raw = [9, "Upstream said 429 while checking quota and rate limit for request 4290 (safety policy note)"];
    const frame = errorFrame(OTHER_RPC, 9, ["Upstream said 429 quota exhausted unsafe bot abuse"], raw);

    const result = classifyFrameError(frame, AFTER_SEND);

    expect(result?.kind).toBe(RpcErrorKind.GENERIC);
    expect(result?.fatal).toBe(false);
  });

  it("an error code of 429 is not quota", () => {
    expect(kindOf(errorFrame(OTHER_RPC, 429, []))).toBe(RpcErrorKind.GENERIC);
  });
});

describe("classifyFrameError: fatal rule", () => {
  it("ignores every error before Send", () => {
    const fixtures = ["error-unusual-activity.txt", "error-quota.txt"];
    for (const name of fixtures) {
      const [frame] = parseEnvelope(fixture(name));
      expect(classifyFrameError(frame as Frame, BEFORE_SEND)).toBeNull();
    }
    expect(classifyFrameError(errorFrame(RpcId.IMAGE_RESULT, 13, []), BEFORE_SEND)).toBeNull();
  });

  it.each([[RpcId.IMAGE_RESULT], [RpcId.AGENT_CHAT_ERROR]])("an unclassified error on %s is fatal generic after Send", (rpcid) => {
    const result = classifyFrameError(errorFrame(rpcid, 13, ["SOMETHING_ELSE"]), AFTER_SEND);

    expect(result).toMatchObject({ kind: RpcErrorKind.GENERIC, fatal: true, code: 13, rpcid });
    expect(result?.message_vi).toContain(rpcid);
    expectVietnameseGuidance(result);
  });

  it("an unclassified error on another rpcid is reported as non-fatal", () => {
    expect(classifyFrameError(errorFrame(OTHER_RPC, 13, []), AFTER_SEND)).toMatchObject({
      kind: RpcErrorKind.GENERIC,
      fatal: false,
    });
  });

  it("ignores as29s NOT_FOUND (code 5) as baseline noise, also after Send", () => {
    const [frame] = parseEnvelope(fixture("multi-line.txt"));

    expect(frame?.rpcid).toBe(RpcId.PROJECT_MEDIA);
    expect(classifyFrameError(frame as Frame, AFTER_SEND)).toBeNull();
  });

  it("does not ignore code 5 on other rpcids", () => {
    expect(classifyFrameError(errorFrame(RpcId.IMAGE_RESULT, 5, []), AFTER_SEND)?.fatal).toBe(true);
  });

  it("returns null for frames without an error", () => {
    const [frame] = parseEnvelope(fixture("image-result.txt"));

    expect(classifyFrameError(frame as Frame, AFTER_SEND)).toBeNull();
  });

  it("every kind carries Vietnamese cause and action", () => {
    for (const frame of [
      errorFrame(OTHER_RPC, 3, []),
      errorFrame(OTHER_RPC, 9, ["SAFETY_BLOCKED"]),
      errorFrame(OTHER_RPC, 8, []),
      errorFrame(OTHER_RPC, 13, []),
    ]) {
      expectVietnameseGuidance(classifyFrameError(frame, AFTER_SEND));
    }
  });
});

describe("classifyFrameError: raw block and robustness", () => {
  it("keeps the raw error block verbatim (same reference, unchanged content)", () => {
    const [frame] = parseEnvelope(fixture("error-unusual-activity.txt"));
    const snapshot = JSON.stringify(frame?.error?.raw);

    const result = classifyFrameError(frame as Frame, AFTER_SEND);

    expect(result?.raw).toBe(frame?.error?.raw);
    expect(JSON.stringify(result?.raw)).toBe(snapshot);
    expect(result?.reasons).toEqual(frame?.error?.reasons);
  });

  it("never throws on garbage frames or contexts", () => {
    const circular: unknown[] = [3];
    circular.push(circular);
    const garbage = [
      null,
      undefined,
      42,
      "x",
      {},
      { rpcid: RpcId.IMAGE_RESULT, error: null },
      { rpcid: RpcId.IMAGE_RESULT, error: { code: "3", reasons: "SAFETY", raw: "oops" } },
      { rpcid: 7, error: { code: 3, reasons: [null, 4, "SAFETY_BLOCKED"], raw: circular } },
    ] as unknown as Frame[];

    for (const frame of garbage) {
      expect(() => classifyFrameError(frame, AFTER_SEND)).not.toThrow();
      expect(() => classifyFrameError(frame, undefined as never)).not.toThrow();
    }
    expect(classifyFrameError(garbage[7] as Frame, AFTER_SEND)?.kind).toBe(RpcErrorKind.SAFETY);
    expect(classifyFrameError(garbage[6] as Frame, AFTER_SEND)).toMatchObject({ kind: RpcErrorKind.GENERIC, fatal: true });
  });

  it("treats a missing context as before Send", () => {
    const [frame] = parseEnvelope(fixture("error-unusual-activity.txt"));

    expect(classifyFrameError(frame as Frame, undefined as never)).toBeNull();
  });
});

describe("classifyEnvelopeErrors", () => {
  it("returns the first fatal error and all non-fatal ones", () => {
    const frames = [
      errorFrame(OTHER_RPC, 13, ["A"]),
      errorFrame(RpcId.PROJECT_MEDIA, 5, []),
      errorFrame(RpcId.IMAGE_RESULT, 8, []),
      errorFrame(OTHER_RPC, 14, ["B"]),
      errorFrame(RpcId.IMAGE_RESULT, 3, []),
    ];

    const { fatal, nonFatal } = classifyEnvelopeErrors(frames, AFTER_SEND);

    expect(fatal).toMatchObject({ kind: RpcErrorKind.QUOTA, fatal: true });
    expect(nonFatal.map((result) => result.code)).toEqual([13, 14]);
  });

  it("returns nothing before Send", () => {
    expect(classifyEnvelopeErrors(parseEnvelope(fixture("error-unusual-activity.txt")), BEFORE_SEND)).toEqual({
      fatal: null,
      nonFatal: [],
    });
  });

  it("finds the fatal error in a parsed fixture", () => {
    const { fatal } = classifyEnvelopeErrors(parseEnvelope(fixture("error-unusual-activity.txt")), AFTER_SEND);

    expect(fatal?.kind).toBe(RpcErrorKind.UNUSUAL_ACTIVITY);
  });

  it("never throws on garbage input", () => {
    expect(classifyEnvelopeErrors(null as unknown as Frame[], AFTER_SEND)).toEqual({ fatal: null, nonFatal: [] });
    expect(classifyEnvelopeErrors([null, 1] as unknown as Frame[], AFTER_SEND)).toEqual({ fatal: null, nonFatal: [] });
  });
});
