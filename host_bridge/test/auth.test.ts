import * as crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BRIDGE_SECRET_HEADER, isAuthorized, isPublicRoute, secretsMatch } from "../src/http/auth.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const SECRET = "k".repeat(40);

function fakeRequest(headers: Record<string, string | string[] | undefined>): IncomingMessage {
  return { headers } as unknown as IncomingMessage;
}

beforeEach(() => {
  vi.mocked(crypto.timingSafeEqual).mockClear();
});

describe("secretsMatch", () => {
  it("accepts the exact secret", () => {
    expect(secretsMatch(SECRET, SECRET)).toBe(true);
  });

  it("rejects a wrong secret of the same length", () => {
    expect(secretsMatch("x".repeat(40), SECRET)).toBe(false);
  });

  it("rejects missing, empty, shorter and longer values without throwing", () => {
    expect(secretsMatch(undefined, SECRET)).toBe(false);
    expect(secretsMatch("", SECRET)).toBe(false);
    expect(secretsMatch(SECRET.slice(0, 10), SECRET)).toBe(false);
    expect(secretsMatch(`${SECRET}extra`, SECRET)).toBe(false);
  });

  it("compares with crypto.timingSafeEqual on equal-length buffers even when lengths differ", () => {
    secretsMatch("short", SECRET);
    secretsMatch(undefined, SECRET);
    const calls = vi.mocked(crypto.timingSafeEqual).mock.calls;
    expect(calls.length).toBe(2);
    for (const [a, b] of calls) {
      expect((a as Buffer).length).toBe((b as Buffer).length);
    }
  });
});

describe("isPublicRoute", () => {
  it("only GET /health is public", () => {
    expect(isPublicRoute("GET", "/health")).toBe(true);
    expect(isPublicRoute("POST", "/health")).toBe(false);
    expect(isPublicRoute("GET", "/health/")).toBe(false);
    expect(isPublicRoute("GET", "/files/intake")).toBe(false);
    expect(isPublicRoute(undefined, "/health")).toBe(false);
  });
});

describe("isAuthorized", () => {
  it("reads the X-Bridge-Secret header (case-insensitive via node lowercasing)", () => {
    expect(BRIDGE_SECRET_HEADER).toBe("X-Bridge-Secret");
    expect(isAuthorized(fakeRequest({ "x-bridge-secret": SECRET }), SECRET)).toBe(true);
  });

  it("rejects a missing header", () => {
    expect(isAuthorized(fakeRequest({}), SECRET)).toBe(false);
  });

  it("rejects a repeated header delivered as an array", () => {
    expect(isAuthorized(fakeRequest({ "x-bridge-secret": [SECRET, SECRET] }), SECRET)).toBe(false);
  });
});
