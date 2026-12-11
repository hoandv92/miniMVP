import { describe, expect, it } from "vitest";
import { figuresOf, figuresOfFacts, stripFigures } from "../src/logic/image-figures.js";

describe("figuresOf (INT-5, whole figures of an image fact)", () => {
  it.each([
    ["Dung tích 1L", ["1 l"]],
    ["Dung tích sản phẩm là 1 L.", ["1 l"]],
    ["Bluetooth 5.4", ["bluetooth 5.4"]],
    ["Pin 18650", ["pin 18650"]],
    ["Nặng 560 g", ["560 g"]],
    ["Nặng 560g", ["560 g"]],
    ["FM 87~108 MHz", ["87~108 mhz"]],
    ["SW 7.8~16.2MHz", ["7.8~16.2 mhz"]],
    ["Kích thước 14,5 x 10,5 x 22 cm", ["14.5x10.5x22 cm"]],
    ["Kích thước sản phẩm là 160*125*150mm.", ["160x125x150 mm"]],
    ["Kích thước 22×11×10,5 cm", ["22x11x10.5 cm"]],
  ])("reads %s", (fact, expected) => {
    expect(figuresOf(fact)).toEqual(expected);
  });

  it("reads several figures of one sentence, each once, and folds full-width and Khmer digits", () => {
    expect(figuresOf("Pin 18650, sạc 5 V, nặng 560 g, sạc 5 V")).toEqual(["pin 18650", "5 v", "560 g"]);
    expect(figuresOf("Dung tích １Ｌ")).toEqual(["1 l"]);
    expect(figuresOf("Dung tích ១L")).toEqual(["1 l"]);
  });

  it("a letter right after the number is a word, not a unit ('1 lần', '5 hộp', '3 mới')", () => {
    expect(figuresOf("Dùng 1 lần, 5 hộp, 3 mới")).toEqual(["1 lần", "5 hộp", "3 mới"]);
  });

  it("a sentence without a number has no figure", () => {
    expect(figuresOf("Chất liệu nhựa ABS, cổng TYPE-C")).toEqual([]);
  });

  it("collects the figures of a list of facts without duplicates", () => {
    expect(figuresOfFacts(["Dung tích 1L", "Bluetooth 5.4", "Dung tích 1 l"])).toEqual(["1 l", "bluetooth 5.4"]);
  });
});

describe("stripFigures", () => {
  it("removes a whole allowed figure and leaves every other number, so a loose digit stays a stray number", () => {
    const allowed = ["1 l"];
    expect(stripFigures("Ca dung tích 1L rất tiện", allowed)).not.toMatch(/1/u);
    expect(stripFigures("Nhấn nhẹ 1 nút, dung tích 1L", allowed)).toMatch(/1 nút/u);
    expect(stripFigures("Nhấn nhẹ 1 nút, dung tích 1L", allowed)).not.toMatch(/1L/u);
  });

  it("does not take a digit out of a bigger figure: 22cm is not the size 14,5 x 10,5 x 22 cm", () => {
    const allowed = figuresOf("Kích thước 14,5 x 10,5 x 22 cm");
    expect(stripFigures("Cao 22cm", allowed)).toMatch(/22/u);
    expect(stripFigures("Kích thước 14.5 x 10.5 x 22 cm", allowed)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Kích thước 14,5x10,5x22CM", allowed)).not.toMatch(/\p{N}/u);
  });

  it("5.4 does not cover a longer number or another unit", () => {
    const allowed = figuresOf("Bluetooth 5.4");
    expect(stripFigures("Bluetooth 5.4 ổn định", allowed)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Bảo hành 5 ngày", allowed)).toMatch(/5/u);
    expect(stripFigures("Rộng 15.45 cm", allowed)).toMatch(/15/u);
    expect(stripFigures("Nặng 5.4 g", allowed)).toMatch(/5/u);
  });

  it("a figure with a unit needs that unit in the text; case and a space before the unit do not matter", () => {
    const allowed = figuresOf("Dung tích 1L");
    for (const text of ["1L", "1 l", "1l", "1 L", "１Ｌ"]) {
      expect(stripFigures(text, allowed)).not.toMatch(/\p{N}/u);
    }
    expect(stripFigures("1 ml", allowed)).toMatch(/1/u);
  });

  it("ranges read the same with ~ or a dash, decimals with a dot or a comma", () => {
    const allowed = figuresOf("FM 87~108 MHz");
    expect(stripFigures("FM 87–108MHz", allowed)).not.toMatch(/\p{N}/u);
    expect(stripFigures("FM 87-108 mhz", allowed)).not.toMatch(/\p{N}/u);
    expect(stripFigures("FM 87~109 MHz", allowed)).toMatch(/\p{N}/u);
  });

  it("an empty list of figures changes nothing but the digit normalisation", () => {
    expect(stripFigures("Pin ១៨៦៥០", [])).toBe("Pin 18650");
  });
});

describe("figures glued to letters stay whole (review 2026-12-11, INT-5)", () => {
  it.each([
    ["Chống nước IPX7", ["ipx7"]],
    ["Âm lượng 85dB", ["85 db"]],
    ["Pin 50Wh", ["50 wh"]],
    ["Chịu nhiệt 50°C", ["50 °c"]],
    ["Cổng USB3 và màn hình 3D", ["usb3", "3d"]],
    ["Màn 6.5inch", ["6.5 inch"]],
  ])("reads %s", (fact, expected) => {
    expect(figuresOf(fact)).toEqual(expected);
  });

  it("a digit taken out of a glued figure is stray: '7 ngày' next to IPX7, '85 ngày' next to 85dB", () => {
    const waterproof = figuresOf("Chống nước IPX7");
    expect(stripFigures("Chống nước IPX7", waterproof)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Chống nước ipx7, bảo hành 7 ngày", waterproof)).toMatch(/7 ngày/u);
    const sound = figuresOf("Âm lượng 85dB");
    expect(stripFigures("Âm lượng 85 dB", sound)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Giao 85 ngày", sound)).toMatch(/85/u);
    const heat = figuresOf("Chịu nhiệt 50°C");
    expect(stripFigures("Chịu nhiệt 50°C", heat)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Giao 50 ngày", heat)).toMatch(/50/u);
  });

  it("letters in front of a number are never a figure of their own: 'IPX7' gives no '7'", () => {
    expect(figuresOf("Chống nước IPX7")).not.toContain("7");
    expect(stripFigures("Mã H0421", figuresOf("Dung tích 1L"))).toMatch(/0421/u);
  });

  it("a glued unit that is not in the list keeps the whole token, never the bare number", () => {
    expect(figuresOf("Độ sáng 85abc")).toEqual(["85abc"]);
    expect(stripFigures("Giao 85 ngày", figuresOf("Độ sáng 85abc"))).toMatch(/85/u);
  });
});

describe("a bare number goes with the word beside it (INT-5, amend 2026-12-11, số trần)", () => {
  it.each([
    ["Bộ gồm 3 món", ["3 món"]],
    ["Có 2 chế độ khuấy", ["2 chế"]],
    ["Bluetooth 5.4", ["bluetooth 5.4"]],
    ["Pin lithium 18650", ["lithium 18650"]],
    ["Dải 87~108", ["dải 87~108"]],
    ["Bộ gồm 3, kèm dây", ["gồm 3"]],
    ["Số 7", ["số 7"]],
  ])("reads %s", (fact, expected) => {
    expect(figuresOf(fact)).toEqual(expected);
  });

  it("a number with a unit or glued to letters is not paired", () => {
    expect(figuresOf("Dung tích 1L ổn")).toEqual(["1 l"]);
    expect(figuresOf("Chống nước IPX7 tốt")).toEqual(["ipx7"]);
  });

  it("the number stands only with its own word: '3 ngày' and '3 tháng' next to '3 món' are stray", () => {
    const set = figuresOf("Bộ gồm 3 món");
    expect(stripFigures("Bộ gồm 3 món tiện", set)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Giao hàng trong 3 ngày", set)).toMatch(/3/u);
    expect(stripFigures("Bảo hành 3 tháng", set)).toMatch(/3/u);
    expect(stripFigures("Giao hàng trong 3 ngày, bảo hành 3 tháng", set).match(/3/gu)).toHaveLength(2);
  });

  it("the word may stand before the number when the fact puts it there: 'Bluetooth 5.4 ổn định' passes, 'Kết nối 5.4' does not", () => {
    const set = figuresOf("Bluetooth 5.4");
    expect(stripFigures("Bluetooth 5.4 ổn định", set)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Dùng Bluetooth 5.4.", set)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Kết nối 5.4 ổn định", set)).toMatch(/5/u);
    expect(stripFigures("Pin 18650 dùng lâu", figuresOf("Pin lithium 18650"))).toMatch(/18650/u);
    expect(stripFigures("Pin lithium 18650 dùng lâu", figuresOf("Pin lithium 18650"))).not.toMatch(/\p{N}/u);
  });

  it("case does not matter, and punctuation between the number and the next word stops the pairing", () => {
    expect(stripFigures("BỘ GỒM 3 MÓN", figuresOf("Bộ gồm 3 món"))).not.toMatch(/\p{N}/u);
    expect(figuresOf("Chọn 3, món nhỏ")).toEqual(["chọn 3"]);
  });

  it("the unpaired form is for the Khmer texts, whose words are not the Vietnamese ones", () => {
    expect(figuresOf("Bộ gồm 3 món, Bluetooth 5.4, dung tích 1L", false)).toEqual(["3", "5.4", "1 l"]);
    expect(stripFigures("ថ្ម 18650 ចំណុះ 1L", figuresOf("Pin lithium 18650, dung tích 1L", false), false)).not.toMatch(/\p{N}/u);
    expect(stripFigures("ថ្ម 18651", figuresOf("Pin lithium 18650", false), false)).toMatch(/18651/u);
  });
});

describe("review 2026-12-11 (round three): Khmer glued digits, decimal tokens, colons", () => {
  it("Khmer letters are a boundary, not a glued word: a number written right against Khmer text is still the figure", () => {
    const allowed = ["18650", "560 g", "1 l", "3"];
    for (const text of ["ថ្ម18650", "ថ្មលីចូម18650", "18650ដែល", "មាន3មុខ", "ទម្ងន់560g", "ចំណុះ1Lល្អ"]) {
      expect(stripFigures(text, allowed, false)).not.toMatch(/\p{N}/u);
    }
    expect(stripFigures("ថ្ម18651", allowed, false)).toMatch(/18651/u);
  });

  it("a decimal stays inside a glued token: 'V5.4' and 'USB3.0' are whole, the '4' and the '0' never stand alone", () => {
    expect(figuresOf("Bluetooth V5.4")).toEqual(["v5.4"]);
    expect(figuresOf("Cổng USB3.0 và Type-C")).toEqual(["usb3.0"]);
    expect(stripFigures("Bluetooth V5.4 ổn định", figuresOf("Bluetooth V5.4"))).not.toMatch(/\p{N}/u);
    expect(stripFigures("Giao 4 ngày", figuresOf("Bluetooth V5.4"))).toMatch(/4/u);
    expect(stripFigures("USB3.0 nhanh", figuresOf("Cổng USB3.0"))).not.toMatch(/\p{N}/u);
  });

  it("a colon between the word and a bare number does not break the pairing: 'Pin: 18650' reads like 'Pin 18650'", () => {
    expect(figuresOf("Pin: 18650")).toEqual(["pin 18650"]);
    expect(figuresOf("Bluetooth：5.4")).toEqual(["bluetooth 5.4"]);
    expect(figuresOf("Số món: 3")).toEqual(["món 3"]);
    expect(stripFigures("Pin 18650 bền", figuresOf("Pin: 18650"))).not.toMatch(/\p{N}/u);
  });

  it("a bare number of a colon fact stays with its word: 'Giao hàng: 3.' and 'Bảo hành (3)' are stray next to 'Số món: 3'", () => {
    const set = figuresOf("Số món: 3");
    expect(stripFigures("Số món: 3.", set)).not.toMatch(/\p{N}/u);
    expect(stripFigures("Giao hàng: 3.", set)).toMatch(/3/u);
    expect(stripFigures("Bảo hành (3)", set)).toMatch(/3/u);
  });
});
