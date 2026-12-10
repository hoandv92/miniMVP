import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestLogEntry, RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

const SECRET = "t".repeat(40);
const SECRET_HEADER = "X-Bridge-Secret";

let server: Server;
let baseUrl: string;
let dataRoot: string;
let logged: RequestLogEntry[];

async function start(logger?: RequestLogger): Promise<void> {
  server = createServer({ secret: SECRET, dataRoot, logger });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}

const capturingLogger: RequestLogger = {
  write: async (entry) => {
    logged.push(entry);
  },
};

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-server-"));
  logged = [];
});

afterEach(async () => {
  if (server.listening) {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("GET /health", () => {
  it("returns ok with version and flow state without a secret", async () => {
    await start(capturingLogger);
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    expect(body).toEqual({
      ok: true,
      version: expect.stringMatching(/^\d+\.\d+\.\d+$/),
      flow: { state: "idle", reason_vi: null },
      gemini: { configured: 0, available: 0 },
      telegram_inbox: { running: false, last_ok_at: null, last_error_code: null, consecutive_failures: 0, n8n_reachable: null },
    });
  });

  it("reports the telegram inbox loop status (TGL-8)", async () => {
    const status = { running: true, last_ok_at: "2026-12-10T10:00:00.000Z", last_error_code: "N8N_FORWARD_HTTP", consecutive_failures: 2, n8n_reachable: false };
    server = createServer({ secret: SECRET, dataRoot, logger: capturingLogger, telegramInbox: { status: () => status } });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const body = await (await fetch(`${baseUrl}/health`)).json();
    expect(body.telegram_inbox).toEqual(status);
  });
});

describe("authentication", () => {
  it("returns 401 with a Vietnamese message for /files/* without the header", async () => {
    await start(capturingLogger);
    const response = await fetch(`${baseUrl}/files/intake`, { method: "POST", body: '{"sku":"A0123"}' });
    expect(response.status).toBe(401);
    const body = await response.json();
    expect(body.error.code).toBe("UNAUTHORIZED");
    expect(body.error.message_vi).toContain(SECRET_HEADER);
    expect(typeof body.error.action_vi).toBe("string");
  });

  it("returns 401 for a wrong secret", async () => {
    await start(capturingLogger);
    const response = await fetch(`${baseUrl}/files/intake`, {
      method: "POST",
      headers: { [SECRET_HEADER]: "w".repeat(40) },
    });
    expect(response.status).toBe(401);
  });

  it("checks the secret before routing, so unknown routes also get 401", async () => {
    await start(capturingLogger);
    const response = await fetch(`${baseUrl}/nope`);
    expect(response.status).toBe(401);
  });

  it("treats POST /health as protected", async () => {
    await start(capturingLogger);
    const response = await fetch(`${baseUrl}/health`, { method: "POST" });
    expect(response.status).toBe(401);
  });

  it("lets an authorized request reach routing (structured 404)", async () => {
    await start(capturingLogger);
    const response = await fetch(`${baseUrl}/nope`, { headers: { [SECRET_HEADER]: SECRET } });
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error.code).toBe("NOT_FOUND");
    expect(typeof body.error.message_vi).toBe("string");
    expect(typeof body.error.action_vi).toBe("string");
  });

  it("writes nothing to the data root on 401 except the request log", async () => {
    await start();
    await fetch(`${baseUrl}/files/intake`, { method: "POST", headers: { [SECRET_HEADER]: "w".repeat(40) } });
    await vi.waitFor(() => expect(readdirSync(join(dataRoot, "logs")).length).toBe(1));
    expect(readdirSync(dataRoot)).toEqual(["logs"]);
  });
});

describe("request log", () => {
  it("logs method, path without query, status and duration for each request", async () => {
    await start(capturingLogger);
    await fetch(`${baseUrl}/health?token=${SECRET}`);
    await fetch(`${baseUrl}/files/intake`, { method: "POST" });
    await vi.waitFor(() => expect(logged).toHaveLength(2));
    expect(logged[0]).toMatchObject({ method: "GET", path: "/health", sku: null, status: 200 });
    expect(logged[1]).toMatchObject({ method: "POST", path: "/files/intake", status: 401 });
    for (const line of logged) {
      expect(line.duration_ms).toBeGreaterThanOrEqual(0);
      expect(JSON.stringify(line)).not.toContain(SECRET);
    }
  });

  it("writes a real JSONL file that never contains the provided header value", async () => {
    await start();
    const wrong = "v".repeat(40);
    await fetch(`${baseUrl}/files/intake`, { method: "POST", headers: { [SECRET_HEADER]: wrong } });
    await fetch(`${baseUrl}/files/intake`, { method: "POST", headers: { [SECRET_HEADER]: SECRET } });
    const logsDir = join(dataRoot, "logs");
    await vi.waitFor(() => {
      const [file] = readdirSync(logsDir);
      expect(file).toMatch(/^host_bridge-\d{4}-\d{2}-\d{2}\.jsonl$/);
      expect(readFileSync(join(logsDir, file as string), "utf8").trim().split("\n")).toHaveLength(2);
    });
    const [file] = readdirSync(logsDir);
    const content = readFileSync(join(logsDir, file as string), "utf8");
    expect(content).not.toContain(wrong);
    expect(content).not.toContain(SECRET);
  });

  it("keeps serving when the logger fails", async () => {
    await start({ write: () => Promise.reject(new Error("disk full")) });
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    const again = await fetch(`${baseUrl}/health`);
    expect(again.status).toBe(200);
  });
});
