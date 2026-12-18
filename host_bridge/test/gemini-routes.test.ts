import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGeminiKeyPool, GeminiError, GeminiErrorCode } from "../src/gemini/client.js";
import { BRIDGE_SECRET_HEADER } from "../src/http/auth.js";
import { createServer } from "../src/server.js";

const SECRET = "s".repeat(32);
const KEY_1 = `AIza${"X".repeat(35)}`;
const KEY_2 = `AIza${"Y".repeat(35)}`;

let dataRoot: string;
let closeServer: (() => Promise<void>) | undefined;

async function startTestServer(gemini?: ReturnType<typeof createGeminiKeyPool>): Promise<string> {
  const server = createServer({ secret: SECRET, dataRoot, gemini, logger: { write: async () => undefined } });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closeServer = () => new Promise<void>((resolve) => server.close(() => resolve()));
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

beforeEach(() => {
  dataRoot = mkdtempSync(join(tmpdir(), "camflow-gemini-route-"));
});

afterEach(async () => {
  if (closeServer) {
    await closeServer();
    closeServer = undefined;
  }
  rmSync(dataRoot, { recursive: true, force: true });
});

describe("gemini routes and /health", () => {
  it("reports gemini 0/0 on /health and returns 503 GEMINI_UNAVAILABLE when GEMINI_API_KEYS is unset", async () => {
    const baseUrl = await startTestServer(undefined);
    const health = await (await fetch(`${baseUrl}/health`)).json();
    expect(health.gemini).toEqual({ configured: 0, available: 0 });

    const res = await fetch(`${baseUrl}/gemini/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", [BRIDGE_SECRET_HEADER]: SECRET },
      body: JSON.stringify({ model: "gemini-3.8-flash", contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
    });
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error.code).toBe("GEMINI_UNAVAILABLE");
  });

  it("rotates keys via POST /gemini/generate, exposes pool counts on /health, and maps 429 exhaustion", async () => {
    let callCount = 0;
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      fetchImpl: async () => {
        callCount += 1;
        if (callCount === 1) {
          return new Response(
            JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "free_tier_requests limit: 20" } }),
            { status: 429, headers: { "content-type": "application/json" } },
          );
        }
        if (callCount === 2) {
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ text: '{"ok":1}' }] }, finishReason: "STOP" }],
              usageMetadata: { promptTokenCount: 10, totalTokenCount: 25 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new GeminiError(GeminiErrorCode.KeysExhausted, "Hết khóa", "Thêm khóa");
      },
    });

    const baseUrl = await startTestServer(pool);
    const okRes = await fetch(`${baseUrl}/gemini/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", [BRIDGE_SECRET_HEADER]: SECRET },
      body: JSON.stringify({
        sku: "GF393",
        model: "gemini-3.8-flash",
        contents: [{ role: "user", parts: [{ text: "analyze" }] }],
        generationConfig: { responseMimeType: "application/json" },
      }),
    });
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.key_index).toBe(2);
    expect(okBody.pool).toEqual({ configured: 2, available: 1 });
    expect(JSON.stringify(okBody)).not.toContain(KEY_1);
    expect(JSON.stringify(okBody)).not.toContain(KEY_2);

    const health = await (await fetch(`${baseUrl}/health`)).json();
    expect(health.gemini).toEqual({ configured: 2, available: 1 });

    // Rejects invalid model identifier shape with 400 BODY_INVALID.
    const badRes = await fetch(`${baseUrl}/gemini/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", [BRIDGE_SECRET_HEADER]: SECRET },
      body: JSON.stringify({ model: "../bad", contents: [{ parts: [{ text: "x" }] }] }),
    });
    expect(badRes.status).toBe(400);

    // fallback_models is passed through, names the answering model and is shape-checked (exp/gemini-model-fallback).
    expect(okBody.model).toBe("gemini-3.8-flash");
    const badFallback = await fetch(`${baseUrl}/gemini/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", [BRIDGE_SECRET_HEADER]: SECRET },
      body: JSON.stringify({ model: "gemini-3.8-flash", fallback_models: ["../bad"], contents: [{ parts: [{ text: "x" }] }] }),
    });
    expect(badFallback.status).toBe(400);

    // purpose is shape-checked (AI-2).
    const badPurpose = await fetch(`${baseUrl}/gemini/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", [BRIDGE_SECRET_HEADER]: SECRET },
      body: JSON.stringify({ model: "gemini-3.8-flash", purpose: "Not Valid!", contents: [{ parts: [{ text: "x" }] }] }),
    });
    expect(badPurpose.status).toBe(400);
  });

  it("passes a valid purpose to the relay and answers 200 (AI-2)", async () => {
    const pool = createGeminiKeyPool({
      keys: [KEY_1],
      fetchImpl: async () =>
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "{}" }] }, finishReason: "STOP" }], usageMetadata: {} }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const baseUrl = await startTestServer(pool);
    const res = await fetch(`${baseUrl}/gemini/generate`, {
      method: "POST",
      headers: { "content-type": "application/json", [BRIDGE_SECRET_HEADER]: SECRET },
      body: JSON.stringify({ model: "gemini-3.8-flash", purpose: "image_script", contents: [{ parts: [{ text: "x" }] }] }),
    });
    expect(res.status).toBe(200);
  });
});
