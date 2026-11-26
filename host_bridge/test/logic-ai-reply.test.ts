import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildRetryPrompt, parseAiReply } from "../src/logic/ai-reply.js";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/gemini/${name}`, import.meta.url), "utf8")) as { body: unknown; httpStatus?: number };
const ok = (text: string, extra: Record<string, unknown> = {}) => ({
  statusCode: 200,
  body: { candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 2, totalTokenCount: 17 }, key_index: 2, pool: { configured: 3, available: 3 }, ...extra },
});
const base = { sku: "A0123", step: "image_script", try_num: 1 };

describe("parseAiReply", () => {
  it("parses JSON text and reports usage, key index and finish reason", () => {
    expect(parseAiReply({ ...base, relay: ok('{"scene_id":"s1"}') })).toEqual({
      ok: true,
      payload: { scene_id: "s1" },
      finish_reason: "STOP",
      usage: { key_index: 2, model: null, pool: { configured: 3, available: 3 }, prompt_tokens: 10, candidate_tokens: 5, thought_tokens: 2, total_tokens: 17 },
    });
  });

  it("passes on the model that answered (a fallback model shows up here), null when the relay names none", () => {
    const relay = ok('{"a":1}');
    const withModel = { ...relay, body: { ...relay.body, model: "gemini-3.5-flash-lite" } };
    const result = parseAiReply({ ...base, relay: withModel });
    expect(result.ok && result.usage.model).toBe("gemini-3.5-flash-lite");
    const plain = parseAiReply({ ...base, relay });
    expect(plain.ok && plain.usage.model).toBeNull();
  });

  it("text that is not JSON is returned as text, so the schema check can name the problem", () => {
    expect(parseAiReply({ ...base, relay: ok("not json") })).toMatchObject({ ok: true, payload: "not json" });
  });

  it("skips thinking parts and reads the first real text part", () => {
    const relay = { statusCode: 200, body: { candidates: [{ content: { parts: [{ thought: true, text: "hmm" }, { text: '{"a":1}' }] } }] } };
    expect(parseAiReply({ ...base, relay })).toMatchObject({ ok: true, payload: { a: 1 } });
  });

  it("an empty answer is a null payload with the reason, unless the caller wants an error", () => {
    const relay = { statusCode: 200, body: { candidates: [{ content: { parts: [] }, finishReason: "MAX_TOKENS" }] } };
    expect(parseAiReply({ ...base, relay })).toMatchObject({ ok: true, payload: null, finish_reason: "MAX_TOKENS" });
    expect(parseAiReply({ ...base, relay, reject_empty: true })).toMatchObject({ ok: false, error: { code: "GEMINI_EMPTY_REPLY", message_vi: expect.stringContaining("MAX_TOKENS") } });
    expect(parseAiReply({ ...base, relay: { statusCode: 200, body: { promptFeedback: { blockReason: "SAFETY" } } }, reject_empty: true })).toMatchObject({ error: { message_vi: expect.stringContaining("SAFETY") } });
  });

  it("an error from the relay keeps its Vietnamese message, with a default action naming /retry", () => {
    const relay = { statusCode: 429, body: { error: { code: "GEMINI_KEYS_EXHAUSTED", message_vi: 'Hết "khóa".', action_vi: "Thêm khóa." } } };
    expect(parseAiReply({ ...base, relay })).toEqual({ ok: false, error: { code: "GEMINI_KEYS_EXHAUSTED", message_vi: "Hết 'khóa'.", action_vi: "Thêm khóa." } });
    const noAction = { statusCode: 400, body: { error: { code: "GEMINI_BAD_REQUEST", message_vi: "Sai." } } };
    expect(parseAiReply({ ...base, relay: noAction })).toMatchObject({ error: { action_vi: "Gõ /retry A0123 sau khi kiểm tra." } });
  });

  it("a failed call with no relay message becomes GEMINI_RELAY_FAILED naming the step and the try", () => {
    const result = parseAiReply({ ...base, try_num: 2, relay: { statusCode: 502, body: null, error: { message: "ECONNREFUSED" } } });
    expect(result).toMatchObject({ ok: false, error: { code: "GEMINI_RELAY_FAILED", message_vi: expect.stringContaining("image_script (lần 2): ECONNREFUSED") } });
    expect(parseAiReply({ ...base, relay: { statusCode: 502 } })).toMatchObject({ error: { message_vi: expect.stringContaining("HTTP 502") } });
  });

  it("reads the recorded relay-shaped Gemini answers of the contract check", () => {
    const text = fixture("text-json.json");
    const reply = parseAiReply({ ...base, relay: { statusCode: 200, body: text.body } });
    expect(reply.ok).toBe(true);
  });
});

describe("buildRetryPrompt", () => {
  it("adds the validation errors as '- path [code]: message' lines after the intro", () => {
    const prompt = buildRetryPrompt({
      prompt_base: "BASE",
      intro: "Sửa các lỗi sau:",
      errors: [
        { path: "shots[0].prompt_en", code: "PROMPT_TOO_LONG", message_vi: "Quá dài." },
        { code: "X", message_vi: "Không có path." },
      ],
    });
    expect(prompt).toBe("BASE\n\nSửa các lỗi sau:\n- shots[0].prompt_en [PROMPT_TOO_LONG]: Quá dài.\n- root [X]: Không có path.");
  });

  it("when the previous answer had no text, the finish reason is told to the model", () => {
    const withReason = buildRetryPrompt({ prompt_base: "B", intro: "I:", previous_finish_reason: "MAX_TOKENS", errors: [{ code: "X", message_vi: "m" }] });
    expect(withReason).toBe("B\n\nI:\n(Previous response had no text; reason: MAX_TOKENS)\n- root [X]: m");
    expect(buildRetryPrompt({ prompt_base: "B", intro: "I:", previous_finish_reason: null, errors: [] })).toBe("B\n\nI:\n");
  });

  it("a note about the previous answer goes between the intro and the errors", () => {
    expect(buildRetryPrompt({ prompt_base: "B", intro: "I:", note: "\n(Previous response had no text; reason: STOP)", errors: [] })).toBe("B\n\nI:\n(Previous response had no text; reason: STOP)\n");
  });
});
