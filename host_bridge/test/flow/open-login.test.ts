import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findChrome } from "../../src/flow/browser/chrome-path.js";
import { FlowSession, type FlowSessionDeps } from "../../src/flow/browser/session.js";
import type { RequestLogger } from "../../src/http/log.js";
import { createServer, type FlowLoginSession } from "../../src/server.js";

const SECRET = "s".repeat(40);
const SECRET_HEADER = "X-Bridge-Secret";
const ROUTE = "/flow/open-login";
const silentLogger: RequestLogger = { write: async () => undefined };

let server: Server | undefined;
let baseUrl: string;
let dataRoot: string;

async function start(flowSession?: FlowLoginSession): Promise<void> {
  server = createServer({ secret: SECRET, dataRoot, logger: silentLogger, flowSession });
  await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
}

class FakeLoginSession implements FlowLoginSession {
  calls = 0;
  async openLoginWindow(): Promise<void> {
    this.calls += 1;
  }
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-open-login-"));
});

afterEach(async () => {
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => server?.close((error) => (error ? reject(error) : resolve())));
  }
  server = undefined;
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("POST /flow/open-login", () => {
  it("requires the secret and does not touch Chrome without it", async () => {
    const session = new FakeLoginSession();
    await start(session);
    const response = await fetch(`${baseUrl}${ROUTE}`, { method: "POST" });
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("UNAUTHORIZED");
    expect(session.calls).toBe(0);
  });

  it("opens the login window and answers 200 with a Vietnamese message", async () => {
    const session = new FakeLoginSession();
    await start(session);
    const response = await fetch(`${baseUrl}${ROUTE}`, { method: "POST", headers: { [SECRET_HEADER]: SECRET } });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.message_vi).toMatch(/đăng nhập/i);
    expect(session.calls).toBe(1);
  });

  it("only accepts POST", async () => {
    const session = new FakeLoginSession();
    await start(session);
    const response = await fetch(`${baseUrl}${ROUTE}`, { headers: { [SECRET_HEADER]: SECRET } });
    expect(response.status).toBe(404);
    expect(session.calls).toBe(0);
  });

  it("returns a structured CHROME_NOT_FOUND error when Chrome is not installed", async () => {
    const deps: FlowSessionDeps = {
      connect: async () => {
        throw new Error("connect ECONNREFUSED");
      },
      spawnChrome: () => {
        throw new Error("must not spawn");
      },
      findChrome: () => findChrome({ LOCALAPPDATA: "C:\\nowhere" }, () => false),
      sleep: async () => undefined,
      listChromeProcesses: async () => [],
      killProcessTree: async () => undefined,
      closeChrome: async () => undefined,
      isCdpPortOpen: async () => false,
      isWindows: true,
    };
    await start(new FlowSession({ profileDir: "D:\\camflow\\flow\\chrome-profile", cdpPort: 9444, deps }));
    const response = await fetch(`${baseUrl}${ROUTE}`, { method: "POST", headers: { [SECRET_HEADER]: SECRET } });
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.error.code).toBe("CHROME_NOT_FOUND");
    expect(body.error.message_vi).toContain("chrome.exe");
    expect(body.error.action_vi.length).toBeGreaterThan(0);
  });

  it("returns a structured error, never a bare one, when the session fails unexpectedly", async () => {
    await start({
      openLoginWindow: async () => {
        throw new Error("Target page, context or browser has been closed");
      },
    });
    const response = await fetch(`${baseUrl}${ROUTE}`, { method: "POST", headers: { [SECRET_HEADER]: SECRET } });
    expect(response.status).toBe(500);
    const body = await response.json();
    expect(body.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(body)).not.toContain("Target page");
  });

  it("answers FLOW_UNAVAILABLE when the server was built without a Flow session", async () => {
    await start();
    const response = await fetch(`${baseUrl}${ROUTE}`, { method: "POST", headers: { [SECRET_HEADER]: SECRET } });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("FLOW_UNAVAILABLE");
  });
});
