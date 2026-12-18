import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createGeminiKeyPool } from "../src/gemini/client.js";
import { DEFAULT_GEMINI_SETTINGS, createGeminiSettingsSource, parseGeminiSettings } from "../src/gemini/settings.js";

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "camflow-gemini-settings-"));
  file = join(dir, "gemini.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const VALID = {
  _note: "cấu hình relay Gemini",
  fallback_models: ["gemini-3.8-flash", "gemini-3.5-flash-lite"],
  call_timeout_ms: 45_000,
  image_call_timeout_ms: 75_000,
  model_pause_ms: 120_000,
  model_overload_hits: 2,
};

const write = (value: unknown, mtime: number) => {
  writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
  utimesSync(file, mtime, mtime);
};

describe("parseGeminiSettings", () => {
  it("accepts the committed shape and ignores the _note", () => {
    expect(parseGeminiSettings(VALID)).toEqual({ ok: true, settings: { ...VALID, _note: undefined } });
  });

  it("accepts a chain by purpose and keeps it", () => {
    const withPurpose = { ...VALID, fallback_models_by_purpose: { image_script: ["gemini-3.8-flash", "gemini-3.6-flash"] } };
    const result = parseGeminiSettings(withPurpose);
    expect(result.ok && result.settings.fallback_models_by_purpose).toEqual({ image_script: ["gemini-3.8-flash", "gemini-3.6-flash"] });
  });

  it.each([
    ["a purpose chain above 5 models", { ...VALID, fallback_models_by_purpose: { image_script: ["a", "b", "c", "d", "e", "f"] } }],
    ["a bad model name in a purpose chain", { ...VALID, fallback_models_by_purpose: { image_script: ["../x"] } }],
    ["a bad purpose name", { ...VALID, fallback_models_by_purpose: { "Image Script": ["a"] } }],
  ])("rejects %s", (_name, value) => {
    expect(parseGeminiSettings(value).ok).toBe(false);
  });

  it.each([
    ["a zero timeout", { ...VALID, call_timeout_ms: 0 }],
    ["a timeout above the n8n budget", { ...VALID, call_timeout_ms: 250_000 }],
    ["more than 5 fallback models", { ...VALID, fallback_models: ["a", "b", "c", "d", "e", "f"] }],
    ["a bad model name", { ...VALID, fallback_models: ["../x"] }],
    ["zero overload hits", { ...VALID, model_overload_hits: 0 }],
    ["an unknown field", { ...VALID, extra: 1 }],
  ])("refuses %s", (_label, value) => {
    const result = parseGeminiSettings(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message_vi).toContain("sop/gemini.json");
  });
});

describe("createGeminiSettingsSource", () => {
  it("reads the file, then rereads it only when it changed", () => {
    write(VALID, 1_000);
    const errors: string[] = [];
    const source = createGeminiSettingsSource(file, { onError: (message) => errors.push(message) });
    expect(source.get().fallback_models).toEqual(["gemini-3.8-flash", "gemini-3.5-flash-lite"]);
    write({ ...VALID, fallback_models: ["gemini-3.5-flash-lite"] }, 2_000);
    expect(source.get().fallback_models).toEqual(["gemini-3.5-flash-lite"]);
    expect(errors).toEqual([]);
  });

  it("keeps the last good settings and reports once when the file turns bad", () => {
    write(VALID, 1_000);
    const errors: string[] = [];
    const source = createGeminiSettingsSource(file, { onError: (message) => errors.push(message) });
    source.get();
    write("{ not json", 2_000);
    expect(source.get().call_timeout_ms).toBe(45_000);
    expect(source.get().call_timeout_ms).toBe(45_000);
    expect(errors).toHaveLength(1);
  });

  it("reads a good file again even when it keeps the mtime of a bad read (file locked or half written)", () => {
    write("{ half", 3_000);
    const errors: string[] = [];
    const source = createGeminiSettingsSource(file, { onError: (message) => errors.push(message) });
    expect(source.get()).toEqual(DEFAULT_GEMINI_SETTINGS);
    write({ ...VALID, call_timeout_ms: 30_000 }, 3_000);
    expect(source.get().call_timeout_ms).toBe(30_000);
    expect(errors).toHaveLength(1);
  });

  it("says it keeps the last good settings when the file disappears later", () => {
    write(VALID, 1_000);
    const errors: string[] = [];
    const source = createGeminiSettingsSource(file, { onError: (message) => errors.push(message) });
    source.get();
    rmSync(file);
    expect(source.get().call_timeout_ms).toBe(45_000);
    expect(errors[0]).toContain("giữ cấu hình đọc được lần trước");
  });

  it("falls back to the named defaults when the file is missing", () => {
    const errors: string[] = [];
    const source = createGeminiSettingsSource(join(dir, "missing.json"), { onError: (message) => errors.push(message) });
    expect(source.get()).toEqual(DEFAULT_GEMINI_SETTINGS);
    expect(errors).toHaveLength(1);
  });
});

describe("committed sop/gemini.json and the relay", () => {
  it("the committed file is valid and matches the named defaults", () => {
    const committed = JSON.parse(readFileSync(new URL("../../sop/gemini.json", import.meta.url), "utf8"));
    expect(parseGeminiSettings(committed)).toEqual({ ok: true, settings: DEFAULT_GEMINI_SETTINGS });
  });

  it("the relay reads the live settings at every call: chain and overload hits", async () => {
    let live = { ...DEFAULT_GEMINI_SETTINGS, fallback_models: ["gemini-b"], model_overload_hits: 1 };
    const seen: string[] = [];
    const pool = createGeminiKeyPool({
      keys: [`AIza${"1".repeat(35)}`, `AIza${"2".repeat(35)}`],
      now: () => 5_000_000,
      settings: () => live,
      fetchImpl: async (url) => {
        const model = String(url).split("/").pop()?.split(":")[0] ?? "";
        seen.push(model);
        if (model === "gemini-a") return new Response(JSON.stringify({ error: { code: 503, status: "UNAVAILABLE", message: "busy" } }), { status: 503 });
        return new Response(JSON.stringify({ candidates: [], usageMetadata: {} }), { status: 200 });
      },
    });
    const request = { model: "gemini-a", contents: [{ parts: [{ text: "x" }] }] };
    expect((await pool.generate(request)).model).toBe("gemini-b");
    expect(seen).toEqual(["gemini-a", "gemini-b"]);
    live = { ...live, fallback_models: ["gemini-c"], model_pause_ms: 0 };
    seen.length = 0;
    expect((await pool.generate(request)).model).toBe("gemini-c");
  });
});
