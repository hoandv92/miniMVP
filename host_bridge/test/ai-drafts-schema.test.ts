import { describe, expect, it } from "vitest";
import { validateDrafts } from "../src/logic/ai-schemas/drafts.js";
import { KNOWN_SCHEMAS, validateAi } from "../src/logic/ai-schemas/index.js";

function draft(type: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type,
    text_vi: `Bạn đã từng mệt mỏi vì túi quá nặng? Chiếc túi này nhẹ và gọn.\nNhắn tin ngay nhé.`,
    opening_line: "Bạn đã từng mệt mỏi vì túi quá nặng?",
    ...overrides,
  };
}

const goodDrafts = () => ({ drafts: [draft("aida_curiosity"), draft("aida_pain"), draft("aida_result")] });
const codes = (payload: unknown, context = {}) => validateDrafts(payload, context).map((error) => error.code);

describe("validateDrafts", () => {
  it("accepts three drafts of three allowed types", () => {
    expect(validateDrafts(goodDrafts(), { allowed_types: ["aida_curiosity", "aida_pain", "aida_result"] })).toEqual([]);
  });

  it("is registered as the drafts schema of validate-ai", () => {
    expect(KNOWN_SCHEMAS).toContain("drafts");
    expect(validateAi("drafts", goodDrafts())).toEqual({ ok: true, errors: [] });
  });

  it("rejects a payload that is not an object or has no drafts list", () => {
    expect(codes("x")).toEqual(["PAYLOAD_NOT_OBJECT"]);
    expect(codes({})).toEqual(["DRAFTS_COUNT"]);
  });

  it("needs exactly three drafts", () => {
    expect(codes({ drafts: [draft("aida_curiosity"), draft("aida_pain")] })).toEqual(["DRAFTS_COUNT"]);
    const four = { drafts: [draft("aida_curiosity"), draft("aida_pain"), draft("aida_result"), draft("scarcity")] };
    expect(codes(four)).toEqual(["DRAFTS_COUNT"]);
  });

  it("needs three different types", () => {
    expect(codes({ drafts: [draft("aida_curiosity"), draft("aida_curiosity"), draft("aida_result")] })).toEqual(["DRAFT_TYPE_DUPLICATE"]);
  });

  it("rejects an unknown type such as a customer story", () => {
    const result = validateDrafts({ drafts: [draft("customer_story"), draft("aida_pain"), draft("aida_result")] });
    expect(result.map((error) => error.code)).toEqual(["DRAFT_TYPE_INVALID"]);
    expect(result[0]?.path).toBe("drafts[0].type");
  });

  it("rejects a type that was not picked for this round", () => {
    const context = { allowed_types: ["aida_curiosity", "aida_pain", "scarcity"] };
    expect(codes(goodDrafts(), context)).toEqual(["DRAFT_TYPE_NOT_ALLOWED"]);
  });

  it("rejects an empty text and a non-object draft", () => {
    const payload = { drafts: [draft("aida_curiosity", { text_vi: "  " }), "x", draft("aida_result")] };
    expect(codes(payload)).toEqual(expect.arrayContaining(["DRAFT_TEXT_INVALID", "DRAFT_INVALID"]));
  });

  it("accepts the whole first line or the first sentence as opening_line", () => {
    const firstLine = draft("aida_curiosity", { opening_line: "Bạn đã từng mệt mỏi vì túi quá nặng? Chiếc túi này nhẹ và gọn." });
    const noPunctuation = draft("aida_pain", { opening_line: "bạn đã từng mệt mỏi vì túi quá nặng" });
    expect(codes({ drafts: [firstLine, noPunctuation, draft("aida_result")] })).toEqual([]);
  });

  it("accepts an opening_line after leading blank lines and emoji", () => {
    const text = "\n\n🔥 Mùa đông ấm áp hơn! Áo len dày dặn.";
    expect(codes({ drafts: [draft("aida_curiosity", { text_vi: text, opening_line: "🔥 Mùa đông ấm áp hơn!" }), draft("aida_pain"), draft("aida_result")] })).toEqual([]);
  });

  it("rejects an opening_line that is not the start of the text", () => {
    const wrong = draft("aida_curiosity", { opening_line: "Chiếc túi này nhẹ và gọn." });
    const partial = draft("aida_pain", { opening_line: "Bạn đã từng mệt mỏi" });
    const empty = draft("aida_result", { opening_line: "" });
    const result = validateDrafts({ drafts: [wrong, partial, empty] });
    expect(result.map((error) => error.code)).toEqual(["OPENING_LINE_MISMATCH", "OPENING_LINE_MISMATCH", "OPENING_LINE_INVALID"]);
    expect(result[0]?.path).toBe("drafts[0].opening_line");
  });
});
