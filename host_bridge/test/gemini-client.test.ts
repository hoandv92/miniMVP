import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { callTimeoutFor, createGeminiKeyPool, GeminiError, GeminiErrorCode, hasInlineImage, summariseAttempts } from "../src/gemini/client.js";

const KEY_1 = `AIza${"1".repeat(35)}`;
const KEY_2 = `AIza${"2".repeat(35)}`;
const KEY_3 = `AIza${"3".repeat(35)}`;
const ALL_KEYS = [KEY_1, KEY_2, KEY_3] as const;

function assertNoKeyLeaked(value: unknown): void {
  const serialized = JSON.stringify(value) ?? "";
  for (const key of ALL_KEYS) {
    expect(serialized).not.toContain(key);
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const SAMPLE_REQ = {
  model: "gemini-3.8-flash",
  contents: [{ role: "user", parts: [{ text: "hello" }] }],
  generationConfig: { responseMimeType: "application/json" },
};

describe("createGeminiKeyPool", () => {
  it("stops trying further keys once the total time budget is used (n8n gives up at 240 s)", async () => {
    let nowMs = 1_000_000;
    const attempts: string[] = [];
    const keys = Array.from({ length: 5 }, (_, i) => `AIza${String(i + 1).repeat(35)}`);
    const pool = createGeminiKeyPool({
      keys,
      now: () => nowMs,
      totalTimeoutMs: 200_000,
      fetchImpl: async (_, init) => {
        attempts.push(new Headers(init?.headers).get("x-goog-api-key") ?? "");
        nowMs += 70_000; // each slow key costs 70 s, then answers 503
        return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "overloaded" } });
      },
    });
    await expect(pool.generate(SAMPLE_REQ)).rejects.toMatchObject({ code: GeminiErrorCode.Upstream });
    expect(attempts).toHaveLength(3); // 70 + 70 + 70 = 210 s >= 200 s: no 4th key
  });

  it("keeps a per-day quota key out for the daily cooldown even when Google quotes a short retry delay", async () => {
    let nowMs = 1_000_000;
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      now: () => nowMs,
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        if (key === KEY_1) {
          return jsonResponse(429, {
            error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier, limit: 20. Please retry in 18s." },
          });
        }
        return jsonResponse(200, { candidates: [], usageMetadata: {} });
      },
    });
    await pool.generate(SAMPLE_REQ);
    nowMs += 5 * 60_000;
    expect(pool.status()).toEqual({ configured: 2, available: 1 });
    nowMs += 6 * 3_600_000;
    expect(pool.status()).toEqual({ configured: 2, available: 2 });
  });

  it("treats a per-minute free-tier 429 as a short pause, not a daily quota (real fixture shape)", async () => {
    let nowMs = 1_000_000;
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      now: () => nowMs,
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        if (key === KEY_1) {
          return jsonResponse(429, {
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message:
                "Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 5, model: gemini-3.5-flash. GenerateRequestsPerMinutePerProjectPerModel-FreeTier requests per minute limit exceeded on Free Tier.",
            },
          });
        }
        return jsonResponse(200, { candidates: [], usageMetadata: {} });
      },
    });
    await pool.generate(SAMPLE_REQ);
    expect(pool.status()).toEqual({ configured: 2, available: 1 });
    nowMs += 61_000;
    expect(pool.status()).toEqual({ configured: 2, available: 2 });
  });

  it("quarantines a key Google rejects with 400 API_KEY_INVALID and moves to the next key (recorded fixture)", async () => {
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/gemini/error-invalid-key-400.json", import.meta.url), "utf8")) as { httpStatus: number; body: unknown };
    const attempts: string[] = [];
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        attempts.push(key);
        return key === KEY_1 ? jsonResponse(fixture.httpStatus, fixture.body) : jsonResponse(200, { candidates: [], usageMetadata: {} });
      },
    });
    const res = await pool.generate(SAMPLE_REQ);
    expect(res.key_index).toBe(2);
    expect(attempts).toEqual([KEY_1, KEY_2]);
    expect(pool.status()).toEqual({ configured: 2, available: 1 });
    await pool.generate(SAMPLE_REQ);
    expect(attempts).toEqual([KEY_1, KEY_2, KEY_2]); // the bad key is not tried again
  });

  it("a 400 that is not about the key still stops at once", async () => {
    const attempts: string[] = [];
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      fetchImpl: async (_, init) => {
        attempts.push(new Headers(init?.headers).get("x-goog-api-key") ?? "");
        return jsonResponse(400, { error: { code: 400, status: "INVALID_ARGUMENT", message: "Invalid JSON payload received.", details: [{ reason: "BAD_PAYLOAD" }] } });
      },
    });
    await expect(pool.generate(SAMPLE_REQ)).rejects.toMatchObject({ code: GeminiErrorCode.BadRequest });
    expect(attempts).toHaveLength(1);
  });

  it("rotates round-robin across healthy keys and sends key via x-goog-api-key header, never in URL", async () => {
    const seenKeys: string[] = [];
    const seenUrls: string[] = [];
    const pool = createGeminiKeyPool({
      keys: ALL_KEYS,
      fetchImpl: async (input, init) => {
        const url = String(input);
        seenUrls.push(url);
        const headers = new Headers(init?.headers);
        seenKeys.push(headers.get("x-goog-api-key") ?? "");
        return jsonResponse(200, {
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] }, finishReason: "STOP" }],
          usageMetadata: { totalTokenCount: 42 },
        });
      },
    });

    expect(pool.status()).toEqual({ configured: 3, available: 3 });
    const r1 = await pool.generate(SAMPLE_REQ);
    const r2 = await pool.generate(SAMPLE_REQ);
    const r3 = await pool.generate(SAMPLE_REQ);
    const r4 = await pool.generate(SAMPLE_REQ);

    expect([r1.key_index, r2.key_index, r3.key_index, r4.key_index]).toEqual([1, 2, 3, 1]);
    expect(seenKeys).toEqual([KEY_1, KEY_2, KEY_3, KEY_1]);
    for (const url of seenUrls) {
      assertNoKeyLeaked(url);
      expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
    }
    assertNoKeyLeaked([r1, r2, r3, r4]);
  });

  it("quarantines daily-quota 429 and transient 503 keys and succeeds on the next healthy key in the same call", async () => {
    let nowMs = 1_000_000;
    const attempts: string[] = [];
    const pool = createGeminiKeyPool({
      keys: ALL_KEYS,
      now: () => nowMs,
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        attempts.push(key);
        if (key === KEY_1) {
          return jsonResponse(429, {
            error: {
              code: 429,
              status: "RESOURCE_EXHAUSTED",
              message: "Quota exceeded for metric: generate_content_free_tier_requests, limit: 20. Please retry in 2h0m0s.",
            },
          });
        }
        if (key === KEY_2) {
          return jsonResponse(503, {
            error: { code: 503, status: "UNAVAILABLE", message: "The model is overloaded." },
          });
        }
        return jsonResponse(200, {
          candidates: [{ content: { parts: [{ text: '{"scene_id":"s1"}' }] } }],
          usageMetadata: { totalTokenCount: 100 },
        });
      },
    });

    const res = await pool.generate(SAMPLE_REQ);
    expect(attempts).toEqual([KEY_1, KEY_2, KEY_3]);
    expect(res.key_index).toBe(3);
    expect(res.pool).toEqual({ configured: 3, available: 1 });

    // After 61 seconds, KEY_2 (503 -> 60s cooldown) recovers while KEY_1 (2h daily cooldown) stays quarantined.
    nowMs += 61_000;
    expect(pool.status()).toEqual({ configured: 3, available: 2 });

    // After 2 hours, KEY_1 also recovers.
    nowMs += 2 * 3_600_000;
    expect(pool.status()).toEqual({ configured: 3, available: 3 });
  });

  it("stops immediately on 404 bad model or 400 invalid argument without burning other keys", async () => {
    let calls = 0;
    const pool = createGeminiKeyPool({
      keys: ALL_KEYS,
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse(404, { error: { code: 404, status: "NOT_FOUND", message: "models/bad-model is not found" } });
      },
    });

    let caught: unknown;
    try {
      await pool.generate({ ...SAMPLE_REQ, model: "bad-model" });
    } catch (error) {
      caught = error;
    }
    expect(calls).toBe(1);
    expect(caught).toBeInstanceOf(GeminiError);
    expect((caught as GeminiError).code).toBe(GeminiErrorCode.ModelNotFound);
    expect(pool.status()).toEqual({ configured: 3, available: 3 });
    assertNoKeyLeaked(caught);
  });

  it("throws 429 GEMINI_KEYS_EXHAUSTED with Vietnamese guidance and zero key leaks when all keys are exhausted", async () => {
    const nowMs = 5_000_000;
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      now: () => nowMs,
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        if (key === KEY_1) {
          throw new Error(`network failure mentioning ${KEY_1}`);
        }
        return jsonResponse(429, {
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: `Quota exceeded (${KEY_2}) free_tier_requests limit: 20. Please retry in 30m0s.`,
          },
        });
      },
    });

    let caught: unknown;
    try {
      await pool.generate(SAMPLE_REQ);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(GeminiError);
    const err = caught as GeminiError;
    expect(err.code).toBe(GeminiErrorCode.KeysExhausted);
    expect(err.message_vi).toContain("2");
    expect(err.action_vi).toContain("GEMINI_API_KEYS");
    assertNoKeyLeaked({ message: err.message, message_vi: err.message_vi, action_vi: err.action_vi, stack: err.stack });
  });

  it("reports Google overload (503 on every key) as GEMINI_OVERLOADED, not as exhausted quota, and does not tell to add keys", async () => {
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2, KEY_3],
      now: () => 5_000_000,
      fetchImpl: async () => jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "This model is currently experiencing high demand." } }),
    });
    const caught = (await pool.generate(SAMPLE_REQ).catch((error: unknown) => error)) as GeminiError;
    expect(caught).toBeInstanceOf(GeminiError);
    expect(caught.code).toBe(GeminiErrorCode.Overloaded);
    expect(caught.message_vi).toContain("quá tải");
    expect(caught.action_vi).not.toContain("Thêm khóa");
    expect(caught.action_vi).toContain("/retry");
    expect(caught.message_vi).toContain("cả 3 khóa");
  });

  it("counts only the overloaded keys in the overload message, not a key Google rejected for good", async () => {
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2, KEY_3],
      now: () => 5_000_000,
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        if (key === KEY_1) return jsonResponse(403, { error: { code: 403, status: "PERMISSION_DENIED", message: "denied" } });
        return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "high demand" } });
      },
    });
    const caught = (await pool.generate(SAMPLE_REQ).catch((error: unknown) => error)) as GeminiError;
    expect(caught.code).toBe(GeminiErrorCode.Overloaded);
    expect(caught.message_vi).toContain("2 khóa");
    expect(caught.message_vi).not.toContain("cả 3 khóa");
  });

  it("still reports exhausted quota when the keys failed with 429, even if one key also saw a 503", async () => {
    const pool = createGeminiKeyPool({
      keys: [KEY_1, KEY_2],
      now: () => 5_000_000,
      fetchImpl: async (_, init) => {
        const key = new Headers(init?.headers).get("x-goog-api-key") ?? "";
        if (key === KEY_1) return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "high demand" } });
        return jsonResponse(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded. Please retry in 30m0s." } });
      },
    });
    const caught = (await pool.generate(SAMPLE_REQ).catch((error: unknown) => error)) as GeminiError;
    expect(caught.code).toBe(GeminiErrorCode.KeysExhausted);
  });

  describe("model fallback (exp/gemini-model-fallback)", () => {
    const OK_BODY = { candidates: [{ content: { parts: [{ text: "ok" }] } }], usageMetadata: {} };
    const modelOf = (url: string | URL | Request) => String(url).split("/").pop()?.split(":")[0] ?? "";

    it("leaves an overloaded model after two 503 and answers from the next model", async () => {
      const seen: string[] = [];
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2, KEY_3],
        now: () => 5_000_000,
        fallbackModels: ["gemini-b", "gemini-c"],
        fetchImpl: async (url) => {
          const model = modelOf(url);
          seen.push(model);
          if (model === "gemini-3.8-flash") return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "high demand" } });
          return jsonResponse(200, OK_BODY);
        },
      });
      const res = await pool.generate(SAMPLE_REQ);
      expect(res.model).toBe("gemini-b");
      expect(seen).toEqual(["gemini-3.8-flash", "gemini-3.8-flash", "gemini-b"]);
    });

    it("skips a paused model on the next call for two minutes, then tries it again", async () => {
      let nowMs = 5_000_000;
      const seen: string[] = [];
      let primaryUp = false;
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2, KEY_3],
        now: () => nowMs,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url) => {
          const model = modelOf(url);
          seen.push(model);
          if (model === "gemini-3.8-flash" && !primaryUp) return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "busy" } });
          return jsonResponse(200, OK_BODY);
        },
      });
      await pool.generate(SAMPLE_REQ);
      seen.length = 0;
      nowMs += 30_000;
      expect((await pool.generate(SAMPLE_REQ)).model).toBe("gemini-b");
      expect(seen).toEqual(["gemini-b"]);
      seen.length = 0;
      primaryUp = true;
      nowMs += 3 * 60_000;
      expect((await pool.generate(SAMPLE_REQ)).model).toBe("gemini-3.8-flash");
    });

    it("keeps a daily quota per key and per model: the same key still serves another model", async () => {
      const calls: string[] = [];
      const pool = createGeminiKeyPool({
        keys: [KEY_1],
        now: () => 5_000_000,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url) => {
          const model = modelOf(url);
          calls.push(model);
          if (model === "gemini-3.8-flash") {
            return jsonResponse(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded: GenerateRequestsPerDayPerProjectPerModel-FreeTier" } });
          }
          return jsonResponse(200, OK_BODY);
        },
      });
      const first = await pool.generate(SAMPLE_REQ);
      expect(first.model).toBe("gemini-b");
      calls.length = 0;
      expect((await pool.generate(SAMPLE_REQ)).model).toBe("gemini-b");
      expect(calls).toEqual(["gemini-b"]);
    });

    it("moves on after two calls that get no answer in time", async () => {
      const seen: string[] = [];
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2, KEY_3],
        now: () => 5_000_000,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url) => {
          const model = modelOf(url);
          seen.push(model);
          if (model === "gemini-3.8-flash") throw new DOMException("timeout", "TimeoutError");
          return jsonResponse(200, OK_BODY);
        },
      });
      expect((await pool.generate(SAMPLE_REQ)).model).toBe("gemini-b");
      expect(seen).toEqual(["gemini-3.8-flash", "gemini-3.8-flash", "gemini-b"]);
    });

    it("skips an unknown fallback model (404) and uses the next one", async () => {
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2],
        now: () => 5_000_000,
        fallbackModels: ["gemini-gone", "gemini-c"],
        fetchImpl: async (url) => {
          const model = modelOf(url);
          if (model === "gemini-3.8-flash") return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "busy" } });
          if (model === "gemini-gone") return jsonResponse(404, { error: { code: 404, status: "NOT_FOUND", message: "not found" } });
          return jsonResponse(200, OK_BODY);
        },
      });
      expect((await pool.generate(SAMPLE_REQ)).model).toBe("gemini-c");
    });

    describe("chain by purpose (AI-2)", () => {
      const settingsWith = () => ({
        fallback_models: ["gemini-general", "gemini-lite"],
        fallback_models_by_purpose: { image_script: ["gemini-b", "gemini-c"] },
        call_timeout_ms: 90_000,
        image_call_timeout_ms: 75_000,
        model_pause_ms: 120_000,
        model_overload_hits: 1,
      });
      const down = { error: { code: 503, status: "UNAVAILABLE", message: "busy" } };
      const run = async (extra: Record<string, unknown>) => {
        const seen: string[] = [];
        const pool = createGeminiKeyPool({
          keys: [KEY_1],
          now: () => 5_000_000,
          settings: settingsWith,
          fetchImpl: async (url) => {
            seen.push(modelOf(url));
            return jsonResponse(503, down);
          },
        });
        await pool.generate({ ...SAMPLE_REQ, ...extra }).catch(() => undefined);
        return [...new Set(seen)];
      };

      it("uses the chain of the purpose and never the general chain with lite", async () => {
        expect(await run({ purpose: "image_script" })).toEqual(["gemini-3.8-flash", "gemini-b", "gemini-c"]);
      });
      it("uses the general chain for an unknown or missing purpose", async () => {
        expect(await run({ purpose: "other" })).toEqual(["gemini-3.8-flash", "gemini-general", "gemini-lite"]);
        expect(await run({})).toEqual(["gemini-3.8-flash", "gemini-general", "gemini-lite"]);
      });
      it("lets an explicit fallbackModels win over the purpose", async () => {
        expect(await run({ purpose: "image_script", fallbackModels: ["gemini-z"] })).toEqual(["gemini-3.8-flash", "gemini-z"]);
      });
    });

    it("lets a request override the chain; an empty chain means no fallback", async () => {
      const seen: string[] = [];
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2],
        now: () => 5_000_000,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url) => {
          seen.push(modelOf(url));
          return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "busy" } });
        },
      });
      const caught = (await pool.generate({ ...SAMPLE_REQ, fallbackModels: [] }).catch((error: unknown) => error)) as GeminiError;
      expect(caught.code).toBe(GeminiErrorCode.Overloaded);
      expect(seen.every((model) => model === "gemini-3.8-flash")).toBe(true);
    });

    it("names every model it tried when all of them are overloaded", async () => {
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2],
        now: () => 5_000_000,
        fallbackModels: ["gemini-b"],
        fetchImpl: async () => jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "busy" } }),
      });
      const caught = (await pool.generate(SAMPLE_REQ).catch((error: unknown) => error)) as GeminiError;
      expect(caught.code).toBe(GeminiErrorCode.Overloaded);
      expect(caught.message_vi).toContain("gemini-3.8-flash, gemini-b");
      assertNoKeyLeaked({ message_vi: caught.message_vi, action_vi: caught.action_vi });
    });
  });

  describe("attempt log (exp/gemini-model-fallback)", () => {
    it("lists every try with model, key number and outcome, on success", async () => {
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2, KEY_3],
        now: () => 5_000_000,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url) => {
          const model = String(url).split("/").pop()?.split(":")[0];
          if (model === "gemini-3.8-flash") return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "busy" } });
          return jsonResponse(200, { candidates: [], usageMetadata: {} });
        },
      });
      const res = await pool.generate(SAMPLE_REQ);
      expect(res.attempts.map(({ model, key_index, outcome }) => ({ model, key_index, outcome }))).toEqual([
        { model: "gemini-3.8-flash", key_index: 1, outcome: "503" },
        { model: "gemini-3.8-flash", key_index: 2, outcome: "503" },
        { model: "gemini-b", key_index: 3, outcome: "200" },
      ]);
      expect(res.attempts.every((attempt) => typeof attempt.ms === "number")).toBe(true);
      assertNoKeyLeaked(res.attempts);
    });

    it("carries the tries on the error too, timeouts included", async () => {
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2],
        now: () => 5_000_000,
        fetchImpl: async (_, init) => {
          const key = new Headers(init?.headers).get("x-goog-api-key");
          if (key === KEY_1) throw new DOMException("timeout", "TimeoutError");
          return jsonResponse(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded. Please retry in 30s." } });
        },
      });
      const caught = (await pool.generate(SAMPLE_REQ).catch((error: unknown) => error)) as GeminiError;
      expect(caught.attempts?.map((attempt) => attempt.outcome)).toEqual(["timeout", "429"]);
      expect(summariseAttempts(caught.attempts ?? [])).toMatch(/^gemini-3\.8-flash k1 timeout \d+(\.\d)?s; gemini-3\.8-flash k2 429 \d+(\.\d)?s$/u);
    });
  });

  describe("inspect follow-ups (2026-11-26)", () => {
    it("never lets one call wait past the whole-call budget", () => {
      expect(callTimeoutFor(45_000, 200_000, 0)).toBe(45_000);
      expect(callTimeoutFor(45_000, 200_000, 180_000)).toBe(20_000);
      expect(callTimeoutFor(180_000, 200_000, 199_000)).toBe(1_000);
      expect(callTimeoutFor(45_000, 200_000, 205_000)).toBe(1);
    });

    it("tells a call with inline images from a text call", () => {
      expect(hasInlineImage([{ parts: [{ inlineData: { mimeType: "image/png", data: "x" } }] }])).toBe(true);
      expect(hasInlineImage([{ parts: [{ text: "the word inlineData in a prompt" }] }])).toBe(false);
    });

    it("still tries the last model of the chain while it is paused", async () => {
      let nowMs = 5_000_000;
      const seen: string[] = [];
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2],
        now: () => nowMs,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url) => {
          const model = String(url).split("/").pop()?.split(":")[0] ?? "";
          seen.push(model);
          return jsonResponse(503, { error: { code: 503, status: "UNAVAILABLE", message: "busy" } });
        },
      });
      await pool.generate(SAMPLE_REQ).catch(() => undefined);
      seen.length = 0;
      nowMs += 61_000;
      await pool.generate(SAMPLE_REQ).catch(() => undefined);
      expect(seen).toContain("gemini-b");
      expect(seen).not.toContain("gemini-3.8-flash");
    });

    it("counts a key as resting in status() while any of its (key, model) pairs rests", async () => {
      let nowMs = 5_000_000;
      const pool = createGeminiKeyPool({
        keys: [KEY_1, KEY_2],
        now: () => nowMs,
        fallbackModels: ["gemini-b"],
        fetchImpl: async (url, init) => {
          const model = String(url).split("/").pop()?.split(":")[0] ?? "";
          const key = new Headers(init?.headers).get("x-goog-api-key");
          if (model === "gemini-3.8-flash" && key === KEY_1) {
            return jsonResponse(429, { error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded. Please retry in 2m0s." } });
          }
          return jsonResponse(200, { candidates: [], usageMetadata: {} });
        },
      });
      const res = await pool.generate(SAMPLE_REQ);
      expect(res.model).toBe("gemini-3.8-flash");
      expect(pool.status()).toEqual({ configured: 2, available: 1 });
      nowMs += 3 * 60_000;
      expect(pool.status()).toEqual({ configured: 2, available: 2 });
    });
  });
});

