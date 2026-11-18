import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { driverErrors } from "../../src/flow/driver/errors.js";
import { BreakerTripKind, breakerFilePath, CircuitBreaker } from "../../src/flow/guard/breaker.js";
import {
  ErrorGuard,
  FlowSignalKind,
  type GuardContext,
  GuardAction,
  type GuardDecision,
  GuardErrorCode,
  GuardReasonKind,
  isAuthenticationFailure,
  isGoogleLoginUrl,
  signalFromPageUrl,
  type TaintEvent,
} from "../../src/flow/guard/error-guard.js";
import { TaintReasonKind, TaintStore, taintFilePath } from "../../src/flow/guard/taint.js";
import type { Frame } from "../../src/flow/network/envelope.js";
import { classifyFrameError, RpcErrorKind, type RpcErrorResult } from "../../src/flow/network/errors.js";
import { RpcId } from "../../src/flow/network/records.js";
import { ShotStatus } from "../../src/flow/store/manifest.js";

const FIXED_NOW = new Date("2026-11-18T03:00:00.000Z");
const now = () => FIXED_NOW;
const noSleep = async () => undefined;

const PROJECT = "https://flow.google.com/project/abc-123";
const PROJECT_WITH_QUERY = `${PROJECT}?tab=1`;

let root: string;
let breaker: CircuitBreaker;
let taint: TaintStore;
let taintEvents: TaintEvent[];
let guard: ErrorGuard;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "camflow-guard-"));
  breaker = new CircuitBreaker(breakerFilePath(root), { now, sleep: noSleep });
  taint = new TaintStore(taintFilePath(root), { now, sleep: noSleep });
  await Promise.all([breaker.load(), taint.load()]);
  taintEvents = [];
  guard = new ErrorGuard({ breaker, taint, onTaint: (event) => taintEvents.push(event) });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function ctx(generationSubmitted: boolean, overrides: Partial<GuardContext> = {}): GuardContext {
  return { shotId: "S1", projectUrl: PROJECT_WITH_QUERY, projectKey: "P1", generationSubmitted, ...overrides };
}

function errorFrame(rpcid: string, code: number | null, reasons: string[], raw: unknown[] = [code, null, reasons]): Frame {
  return { rpcid, payload: null, payloadParsed: true, error: { code, reasons, raw } };
}

/** Real classifier output, so the guard is tested against what the observer will hand it. */
function classified(rpcid: string, code: number | null, reasons: string[], raw?: unknown[]): RpcErrorResult {
  const result = classifyFrameError(errorFrame(rpcid, code, reasons, raw), { generationSubmitted: true });
  if (result === null) {
    throw new Error("fixture did not classify");
  }
  return result;
}

const UNUSUAL = () => classified(RpcId.IMAGE_RESULT, 3, ["PUBLIC_ERROR_UNUSUAL_ACTIVITY"]);
const QUOTA = () => classified(RpcId.IMAGE_RESULT, 8, ["RESOURCE_EXHAUSTED"]);
const SAFETY = () => classified(RpcId.IMAGE_RESULT, 9, ["PUBLIC_ERROR_SAFETY_FILTER"]);
const GENERIC_FATAL = () => classified(RpcId.IMAGE_RESULT, 13, ["INTERNAL"]);
const GENERIC_NON_FATAL = () => classified("zzOther", 13, ["INTERNAL"]);
const AUTH_CODE = () => classified(RpcId.IMAGE_RESULT, 16, []);
const AUTH_REASON = () => classified("zzOther", 7, ["PUBLIC_ERROR_PERMISSION_DENIED"]);

function expectVietnamese(decision: GuardDecision): void {
  expect(decision.message_vi.trim().length).toBeGreaterThan(15);
  expect(decision.action_vi.trim().length).toBeGreaterThan(15);
  expect(decision.message_vi).not.toMatch(/^\s*(timeout|error)\s*$/i);
  // At least one Vietnamese-specific letter: never an English-only message.
  expect(`${decision.message_vi} ${decision.action_vi}`).toMatch(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i);
}

describe("ErrorGuard: decision table for classified RPC errors after Send", () => {
  it.each([
    ["unusual_activity", UNUSUAL, GuardAction.TRIP, GuardReasonKind.UNUSUAL_ACTIVITY, ShotStatus.PENDING],
    ["quota", QUOTA, GuardAction.TRIP, GuardReasonKind.QUOTA, ShotStatus.PENDING],
    ["auth by code 16", AUTH_CODE, GuardAction.TRIP, GuardReasonKind.AUTHENTICATION, ShotStatus.PENDING],
    ["auth by reason", AUTH_REASON, GuardAction.TRIP, GuardReasonKind.AUTHENTICATION, ShotStatus.PENDING],
    ["safety", SAFETY, GuardAction.FAIL_SHOT, GuardReasonKind.SAFETY, ShotStatus.ERROR],
    ["generic fatal", GENERIC_FATAL, GuardAction.FAIL_SHOT, GuardReasonKind.GENERIC, ShotStatus.ERROR],
    ["generic non-fatal", GENERIC_NON_FATAL, GuardAction.IGNORE, GuardReasonKind.GENERIC, null],
  ] as const)("%s ⇒ %s", async (_label, make, action, reasonKind, shotStatus) => {
    const error = make();

    const decision = await guard.handle(error, ctx(true));

    expect(decision).toMatchObject({ action, reasonKind, shotStatus, shotId: "S1" });
    expect(decision.raw).toBe(error.raw);
    expectVietnamese(decision);
    expect(breaker.isOpen()).toBe(action === GuardAction.TRIP);
  });

  it("keeps the classifier's Vietnamese messages for the three spec kinds", async () => {
    const error = SAFETY();
    const decision = await guard.handle(error, ctx(true));
    expect(decision.message_vi).toBe(error.message_vi);
    expect(decision.action_vi).toBe(error.action_vi);
    expect(decision.code).toBe(GuardErrorCode.SAFETY);
  });

  it("a trip never marks the shot error: it goes back to pending (spec 10.2)", async () => {
    for (const make of [UNUSUAL, QUOTA, AUTH_CODE]) {
      const decision = await guard.handle(make(), ctx(true));
      expect(decision.shotStatus).toBe(ShotStatus.PENDING);
    }
  });
});

describe("ErrorGuard: RPC errors before Send are ignored (spec 5.5)", () => {
  it.each([
    ["unusual", UNUSUAL],
    ["quota", QUOTA],
    ["safety", SAFETY],
    ["auth", AUTH_CODE],
    ["generic fatal", GENERIC_FATAL],
  ])("%s before Send ⇒ ignore, no side effect", async (_label, make) => {
    const decision = await guard.handle(make(), ctx(false));

    expect(decision.action).toBe(GuardAction.IGNORE);
    expect(decision.reasonKind).toBe(GuardReasonKind.BEFORE_SEND);
    expect(decision.shotStatus).toBeNull();
    expectVietnamese(decision);
    expect(breaker.isOpen()).toBe(false);
    expect(taint.list()).toEqual([]);
  });
});

describe("ErrorGuard: side effects", () => {
  it("unusual activity taints the Project (canonical URL) and asks to forget its chips", async () => {
    const decision = await guard.handle(UNUSUAL(), ctx(true));

    expect(decision.taintedProjectUrl).toBe(PROJECT);
    expect(taint.isTainted(PROJECT)).toBe(true);
    expect(taint.list()[0]?.reason_kind).toBe(TaintReasonKind.UNUSUAL_ACTIVITY);
    expect(taintEvents).toEqual([{ projectUrl: PROJECT, projectId: "abc-123", projectKey: "P1" }]);
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.UNUSUAL_ACTIVITY);
  });

  it.each([
    ["quota", QUOTA],
    ["auth", AUTH_CODE],
    ["safety", SAFETY],
    ["generic fatal", GENERIC_FATAL],
  ])("%s never taints the Project", async (_label, make) => {
    const decision = await guard.handle(make(), ctx(true));
    expect(decision.taintedProjectUrl).toBeNull();
    expect(taint.list()).toEqual([]);
    expect(taintEvents).toEqual([]);
  });

  it("safety does not trip the breaker", async () => {
    await guard.handle(SAFETY(), ctx(true));
    expect(breaker.isOpen()).toBe(false);
  });

  it("the tainted Project stays tainted after a restart", async () => {
    await guard.handle(UNUSUAL(), ctx(true));
    const restarted = new TaintStore(taintFilePath(root), { now, sleep: noSleep });
    await restarted.load();
    expect(restarted.isTainted(`${PROJECT}/`)).toBe(true);
  });

  it("unusual activity without a Project URL still trips and warns in Vietnamese", async () => {
    const decision = await guard.handle(UNUSUAL(), ctx(true, { projectUrl: null }));

    expect(decision.action).toBe(GuardAction.TRIP);
    expect(decision.taintedProjectUrl).toBeNull();
    expect(decision.warnings_vi.join(" ")).toMatch(/sổ đen/);
    expect(breaker.isOpen()).toBe(true);
  });

  it("a second trip while open keeps the first reason and still returns the shot to pending", async () => {
    await guard.handle(QUOTA(), ctx(true));
    const second = await guard.handle(UNUSUAL(), ctx(true, { shotId: "S2" }));

    expect(second).toMatchObject({ action: GuardAction.TRIP, shotStatus: ShotStatus.PENDING, breakerOpened: false });
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.QUOTA);
    expect(taint.isTainted(PROJECT)).toBe(true);
  });

  it("returns the trip decision even when persisting the breaker fails", async () => {
    const failing = new CircuitBreaker(breakerFilePath(root), {
      now,
      sleep: noSleep,
      fs: {
        writeFile: async () => {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        },
      },
    });
    await failing.load();
    const failingGuard = new ErrorGuard({ breaker: failing, taint });

    const decision = await failingGuard.handle(QUOTA(), ctx(true));

    expect(decision.action).toBe(GuardAction.TRIP);
    expect(failing.isOpen()).toBe(true);
    expect(decision.warnings_vi.join(" ")).toMatch(/cầu dao/);
  });
});

describe("ErrorGuard: never matches free-text substrings (trap B7)", () => {
  it("'429' and 'quota' inside a free-text reason do not trip", async () => {
    const error = classified(RpcId.IMAGE_RESULT, 13, ["Upstream said HTTP 429 quota exceeded, retry later"], [
      13,
      "HTTP 429 Too Many Requests: quota",
    ]);
    expect(error.kind).toBe(RpcErrorKind.GENERIC);

    const decision = await guard.handle(error, ctx(true));

    expect(decision.action).toBe(GuardAction.FAIL_SHOT);
    expect(decision.reasonKind).toBe(GuardReasonKind.GENERIC);
    expect(breaker.isOpen()).toBe(false);
  });

  it("'UNAUTHENTICATED' inside a sentence is not an authentication failure", async () => {
    const error = classified(RpcId.IMAGE_RESULT, 13, ["The user looked UNAUTHENTICATED in logs"]);
    expect(isAuthenticationFailure(error)).toBe(false);

    const decision = await guard.handle(error, ctx(true));

    expect(decision.action).toBe(GuardAction.FAIL_SHOT);
    expect(breaker.isOpen()).toBe(false);
  });

  it("a hand-made result with a misleading message_vi is judged by kind only", async () => {
    const error: RpcErrorResult = { ...GENERIC_FATAL(), message_vi: "Hết hạn mức 429 quota RATE_LIMIT" };
    const decision = await guard.handle(error, ctx(true));
    expect(decision.action).toBe(GuardAction.FAIL_SHOT);
  });
});

describe("isAuthenticationFailure", () => {
  it.each([
    [16, [], true],
    [null, ["UNAUTHENTICATED"], true],
    [null, ["PUBLIC_ERROR_UNAUTHENTICATED"], true],
    [null, ["PERMISSION_DENIED"], true],
    [7, [], false],
    [13, ["NOT_UNAUTHENTICATEDX"], false],
    [13, ["unauthenticated"], false],
  ] as const)("code %s reasons %j ⇒ %s", (code, reasons, expected) => {
    expect(isAuthenticationFailure(classified("zzOther", code, [...reasons]))).toBe(expected);
  });
});

describe("ErrorGuard: DOM and session signals", () => {
  it.each([[true], [false]])("unusual-activity banner trips and taints (generationSubmitted=%s)", async (submitted) => {
    const decision = await guard.handle({ signal: FlowSignalKind.UNUSUAL_ACTIVITY_BANNER }, ctx(submitted));

    expect(decision).toMatchObject({
      action: GuardAction.TRIP,
      reasonKind: GuardReasonKind.UNUSUAL_ACTIVITY,
      shotStatus: ShotStatus.PENDING,
      taintedProjectUrl: PROJECT,
      code: GuardErrorCode.UNUSUAL_ACTIVITY,
    });
    expect(taint.list()[0]?.reason_kind).toBe(TaintReasonKind.UNUSUAL_ACTIVITY_BANNER);
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.UNUSUAL_ACTIVITY);
    expectVietnamese(decision);
  });

  it.each([[true], [false]])("session expired trips without taint (generationSubmitted=%s)", async (submitted) => {
    const decision = await guard.handle(
      { signal: FlowSignalKind.SESSION_EXPIRED, url: "https://accounts.google.com/v3/signin/identifier?x=1" },
      ctx(submitted),
    );

    expect(decision).toMatchObject({
      action: GuardAction.TRIP,
      reasonKind: GuardReasonKind.AUTHENTICATION,
      shotStatus: ShotStatus.PENDING,
      taintedProjectUrl: null,
      code: GuardErrorCode.AUTHENTICATION,
    });
    expect(decision.action_vi).toMatch(/\/login_flow/);
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.AUTHENTICATION);
    expect(taint.list()).toEqual([]);
  });

  it("detects the Google login page conservatively", () => {
    expect(isGoogleLoginUrl("https://accounts.google.com/v3/signin/identifier?continue=x")).toBe(true);
    expect(isGoogleLoginUrl("https://accounts.google.com/ServiceLogin")).toBe(true);
    expect(isGoogleLoginUrl("https://flow.google.com/project/abc?next=accounts.google.com")).toBe(false);
    expect(isGoogleLoginUrl("https://accounts.google.com.evil.example/")).toBe(false);
    expect(isGoogleLoginUrl("http://accounts.google.com/")).toBe(false);
    expect(isGoogleLoginUrl("not a url")).toBe(false);
    expect(signalFromPageUrl("https://accounts.google.com/signin")).toEqual({
      signal: FlowSignalKind.SESSION_EXPIRED,
      url: "https://accounts.google.com/signin",
    });
    expect(signalFromPageUrl(PROJECT)).toBeNull();
  });
});

describe("ErrorGuard: driver and unexpected errors", () => {
  it.each([[true], [false]])("a driver error fails the shot with its own Vietnamese guidance (submitted=%s)", async (submitted) => {
    const error = driverErrors.sendButtonDisabled();

    const decision = await guard.handle(error, ctx(submitted));

    expect(decision).toMatchObject({
      action: GuardAction.FAIL_SHOT,
      reasonKind: GuardReasonKind.DRIVER,
      shotStatus: ShotStatus.ERROR,
      code: error.code,
      message_vi: error.message_vi,
      action_vi: error.action_vi,
    });
    expect(breaker.isOpen()).toBe(false);
  });

  it.each([
    ["Error('Timeout')", new Error("Timeout")],
    ["a string", "Timeout"],
    ["null", null],
    ["a plain object", { weird: true }],
  ])("%s fails the shot with a Vietnamese explanation, never a bare 'Timeout'", async (_label, error) => {
    const decision = await guard.handle(error, ctx(true));

    expect(decision.action).toBe(GuardAction.FAIL_SHOT);
    expect(decision.reasonKind).toBe(GuardReasonKind.UNEXPECTED);
    expect(decision.code).toBe(GuardErrorCode.UNEXPECTED);
    expect(decision.message_vi).not.toBe("Timeout");
    expectVietnamese(decision);
    expect(breaker.isOpen()).toBe(false);
  });

  it("keeps the unexpected error itself as raw for the logs", async () => {
    const error = new Error("boom");
    const decision = await guard.handle(error, ctx(true));
    expect(decision.raw).toBe(error);
  });
});

describe("ErrorGuard: counters", () => {
  it("counts trips and newly tainted Projects", async () => {
    await guard.handle(UNUSUAL(), ctx(true));
    await guard.handle(UNUSUAL(), ctx(true));
    await guard.handle(QUOTA(), ctx(true));
    await guard.handle(SAFETY(), ctx(true));
    await guard.handle(
      { signal: FlowSignalKind.UNUSUAL_ACTIVITY_BANNER },
      ctx(true, { projectUrl: "https://flow.google.com/project/other" }),
    );

    expect(guard.counters()).toEqual({ trips: 4, taintedProjects: 2, failedShots: 1, ignored: 0 });
  });
});
