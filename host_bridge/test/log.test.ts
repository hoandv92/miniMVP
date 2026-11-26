import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequestLogger, LOG_TIMEZONE, logDate, logFilePath, type RequestLogEntry } from "../src/http/log.js";

const SECRET = "q".repeat(40);

let dataRoot: string;

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-log-"));
});

afterEach(() => {
  rmSync(dataRoot, { recursive: true, force: true });
});

function entry(overrides: Partial<RequestLogEntry> = {}): RequestLogEntry {
  return {
    method: "POST",
    path: "/files/intake",
    sku: "A0123",
    status: 200,
    duration_ms: 12,
    ...overrides,
  };
}

function readLines(path: string): Array<Record<string, unknown>> {
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("logDate", () => {
  it("uses the project timezone Asia/Phnom_Penh", () => {
    expect(LOG_TIMEZONE).toBe("Asia/Phnom_Penh");
    // 18:30 UTC is already 01:30 the next day in Phnom Penh (UTC+7).
    expect(logDate(new Date("2026-11-18T18:30:00Z"))).toBe("2026-11-19");
    expect(logDate(new Date("2026-11-18T16:59:59Z"))).toBe("2026-11-18");
  });

  it("zero-pads month and day", () => {
    expect(logDate(new Date("2026-01-05T03:00:00Z"))).toBe("2026-01-05");
  });
});

describe("logFilePath", () => {
  it("builds logs\\host_bridge-YYYY-MM-DD.jsonl under the data root", () => {
    expect(logFilePath(dataRoot, new Date("2026-11-18T18:30:00Z"))).toBe(
      join(dataRoot, "logs", "host_bridge-2026-11-19.jsonl"),
    );
  });
});

describe("createRequestLogger", () => {
  it("creates the logs folder and appends one JSON line per request", async () => {
    const now = new Date("2026-11-18T03:00:00Z");
    const logger = createRequestLogger({ dataRoot, secret: SECRET, now: () => now });
    await logger.write(entry());
    await logger.write(entry({ path: "/health", sku: null, status: 200, method: "GET" }));

    const file = join(dataRoot, "logs", "host_bridge-2026-11-18.jsonl");
    const lines = readLines(file);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({
      ts: "2026-11-18T03:00:00.000Z",
      method: "POST",
      path: "/files/intake",
      sku: "A0123",
      status: 200,
      duration_ms: 12,
    });
    expect(lines[1]?.sku).toBeNull();
  });

  it("rolls over to a new file when the Phnom Penh date changes", async () => {
    let now = new Date("2026-11-18T16:59:00Z");
    const logger = createRequestLogger({ dataRoot, secret: SECRET, now: () => now });
    await logger.write(entry());
    now = new Date("2026-11-18T17:01:00Z");
    await logger.write(entry());
    expect(existsSync(join(dataRoot, "logs", "host_bridge-2026-11-18.jsonl"))).toBe(true);
    expect(existsSync(join(dataRoot, "logs", "host_bridge-2026-11-19.jsonl"))).toBe(true);
  });

  it("never writes the secret, even if it appears in the path (raw or URL-encoded)", async () => {
    const secret = "abc/def+ghi=jkl".padEnd(40, "z");
    const logger = createRequestLogger({ dataRoot, secret, now: () => new Date("2026-11-18T03:00:00Z") });
    await logger.write(entry({ path: `/files/${secret}` }));
    await logger.write(entry({ path: `/files/${encodeURIComponent(secret)}` }));
    const content = readFileSync(join(dataRoot, "logs", "host_bridge-2026-11-18.jsonl"), "utf8");
    expect(content).not.toContain(secret);
    expect(content).not.toContain(encodeURIComponent(secret));
    expect(content).toContain("[REDACTED]");
  });

  it("swallows write failures and reports them through onError", async () => {
    // A file where the logs folder should be makes mkdir fail.
    writeFileSync(join(dataRoot, "logs"), "not a folder");
    const onError = vi.fn();
    const logger = createRequestLogger({ dataRoot, secret: SECRET, onError });
    await expect(logger.write(entry())).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("does not crash when onError itself throws", async () => {
    writeFileSync(join(dataRoot, "logs"), "not a folder");
    const logger = createRequestLogger({
      dataRoot,
      secret: SECRET,
      onError: () => {
        throw new Error("boom");
      },
    });
    await expect(logger.write(entry())).resolves.toBeUndefined();
  });

  it("writes the Gemini model that answered when the entry has one, and leaves it out otherwise", async () => {
    const logger = createRequestLogger({ dataRoot, secret: SECRET, now: () => new Date("2026-11-26T02:00:00Z") });
    await logger.write(entry({ path: "/gemini/generate", model: "gemini-3.8-flash" }));
    await logger.write(entry());
    const [withModel, without] = readLines(logFilePath(dataRoot, new Date("2026-11-26T02:00:00Z")));
    expect(withModel?.model).toBe("gemini-3.8-flash");
    expect(without).not.toHaveProperty("model");
  });

  it("writes the Gemini attempt summary when the entry has one", async () => {
    const logger = createRequestLogger({ dataRoot, secret: SECRET, now: () => new Date("2026-11-26T03:00:00Z") });
    await logger.write(entry({ path: "/gemini/generate", attempts: "gemini-3.5-flash k1 503 1.2s; gemini-3.8-flash k2 200 9.8s" }));
    const [line] = readLines(logFilePath(dataRoot, new Date("2026-11-26T03:00:00Z")));
    expect(line?.attempts).toBe("gemini-3.5-flash k1 503 1.2s; gemini-3.8-flash k2 200 9.8s");
  });
});
