import { describe, expect, it } from "vitest";
import { parseEdits } from "../src/logic/edits.js";
import { parseFeedback } from "../src/logic/feedback.js";

describe("parseFeedback", () => {
  it("splits '2,4: tay méo; 4: sai màu nắp' into 3 notes and redo [2,4]", () => {
    const result = parseFeedback("2,4: tay méo; 4: sai màu nắp", 6);
    expect(result.errors).toEqual([]);
    expect(result.items).toEqual([
      { image_no: 2, note: "tay méo" },
      { image_no: 4, note: "tay méo" },
      { image_no: 4, note: "sai màu nắp" },
    ]);
    expect(result.redo).toEqual([2, 4]);
  });

  it("accepts one segment per line and spaces between numbers", () => {
    const result = parseFeedback("1 3: bóng quá\n6: thiếu nắp", 6);
    expect(result.errors).toEqual([]);
    expect(result.redo).toEqual([1, 3, 6]);
  });

  it("rejects an image number outside 1..image_count and returns no items", () => {
    const result = parseFeedback("7: sai", 6);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.code).toBe("IMAGE_NO_OUT_OF_RANGE");
    expect(result.errors[0]?.message_vi).toContain("7");
    expect(result.errors[0]?.action_vi).not.toBe("");
    expect(result.items).toEqual([]);
    expect(result.redo).toEqual([]);
  });

  it("rejects a segment without a colon, with a note, or with a non-number", () => {
    expect(parseFeedback("tay méo", 6).errors[0]?.code).toBe("SEGMENT_FORMAT");
    expect(parseFeedback("2:", 6).errors[0]?.code).toBe("NOTE_EMPTY");
    expect(parseFeedback("hai: sai", 6).errors[0]?.code).toBe("IMAGE_NO_INVALID");
    expect(parseFeedback("0: sai", 6).errors[0]?.code).toBe("IMAGE_NO_OUT_OF_RANGE");
  });

  it("rejects empty text", () => {
    expect(parseFeedback("   ", 6).errors[0]?.code).toBe("FEEDBACK_EMPTY");
  });
});

describe("parseEdits", () => {
  it("turns key: value lines into edits", () => {
    const result = parseEdits("colors: đen, bạc\nsizes: S, M");
    expect(result.errors).toEqual([]);
    expect(result.edits).toEqual({ colors: "đen, bạc", sizes: "S, M" });
  });

  it("keeps everything after the first colon in the value", () => {
    expect(parseEdits("note: giờ 8:30").edits).toEqual({ note: "giờ 8:30" });
  });

  it.each(["sell_price_usd", "promo", "budget_vnd", "fanpages"])("refuses to edit %s through Telegram", (key) => {
    const result = parseEdits(`${key}: 10`);
    expect(result.edits).toEqual({});
    expect(result.errors[0]?.code).toBe("KEY_LOCKED");
    expect(result.errors[0]?.message_vi).toContain(key);
  });

  it("rejects lines without a colon, with an empty value or a bad key", () => {
    expect(parseEdits("colors đen").errors[0]?.code).toBe("LINE_FORMAT");
    expect(parseEdits("colors:").errors[0]?.code).toBe("VALUE_EMPTY");
    expect(parseEdits("Màu sắc: đen").errors[0]?.code).toBe("KEY_INVALID");
  });

  it("returns no edits when any line is wrong", () => {
    const result = parseEdits("colors: đen\npromo: 5");
    expect(result.edits).toEqual({});
    expect(result.errors).toHaveLength(1);
  });

  it("rejects empty text", () => {
    expect(parseEdits("").errors[0]?.code).toBe("EDITS_EMPTY");
  });
});
