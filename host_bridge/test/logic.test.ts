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

  it("reads plain sentences: image numbers named after 'Ảnh' get the whole sentence as the note", () => {
    const result = parseFeedback("Ảnh 3, 5, 6 vẫn có người phía sau", 6);
    expect(result.errors).toEqual([]);
    expect(result.redo).toEqual([3, 5, 6]);
    expect(result.items.map((item) => item.note)).toEqual(Array(3).fill("Ảnh 3, 5, 6 vẫn có người phía sau"));
    expect(parseFeedback("ảnh 2 và 4 bị mờ", 6).redo).toEqual([2, 4]);
  });

  it("accepts the word 'Ảnh' or 'Hình' (and 'và') before the colon: the way Bắp Đại Ca typed the feedback of H0372", () => {
    const text = "Ảnh 1: Còn logo góc trái phía trên\nẢnh 2: Trang phục ko phù hợp thị trường Cambodia\nẢnh 3: Giống ảnh 2, tư thế ko phù hợp\nẢnh 4: Sai sản phẩm, ko có logo phía trên khoá";
    const result = parseFeedback(text, 6);
    expect(result.errors).toEqual([]);
    expect(result.redo).toEqual([1, 2, 3, 4]);
    expect(result.items.map((item) => [item.image_no, item.note])).toEqual([
      [1, "Còn logo góc trái phía trên"],
      [2, "Trang phục ko phù hợp thị trường Cambodia"],
      [3, "Giống ảnh 2, tư thế ko phù hợp"],
      [4, "Sai sản phẩm, ko có logo phía trên khoá"],
    ]);
    expect(parseFeedback("hình số 2 và 4: mờ", 6).redo).toEqual([2, 4]);
    expect(parseFeedback("ảnh 2, 5: lệch", 6).redo).toEqual([2, 5]);
    expect(parseFeedback("Ảnh2: lệch", 6).redo).toEqual([2]);
    expect(parseFeedback("ảnh hai: sai", 6).errors[0]?.code).toBe("IMAGE_NO_INVALID");
    expect(parseFeedback("ảnh 7: sai", 6).errors[0]?.code).toBe("IMAGE_NO_OUT_OF_RANGE");
  });

  it("a plain sentence with no image number applies to every image", () => {
    const result = parseFeedback("nền còn rối mắt", 6);
    expect(result.errors).toEqual([]);
    expect(result.redo).toEqual([1, 2, 3, 4, 5, 6]);
    expect(result.items).toHaveLength(6);
  });

  it("a plain sentence naming an image outside 1..image_count is refused", () => {
    expect(parseFeedback("ảnh 9 bị mờ", 6).errors[0]?.code).toBe("IMAGE_NO_OUT_OF_RANGE");
  });

  it("rejects a segment with an empty note or with a non-number", () => {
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
