import { describe, expect, it } from "vitest";
import { containsMoney } from "../src/logic/product-info.js";

// H0372 round 8 (2026-12-03): "người bạn đồng hành" was refused as money; "đồng", "đô", "đ" are ordinary Vietnamese words.
describe("containsMoney: ambiguous Vietnamese words are money only next to a number", () => {
  it("does not flag ordinary words", () => {
    for (const text of ["người bạn đồng hành hoàn hảo", "thủ đô Phnom Penh", "đồng hồ đeo tay", "đồng ý nhận hàng", "cánh đồng lúa", "đô thị sầm uất", "màu đen sang trọng"]) {
      expect(containsMoney(text), text).toBe(false);
    }
  });

  it("still flags amounts, symbols and unambiguous currency words", () => {
    for (const text of ["100 đồng", "250.000đ", "250.000 đ", "5 đô", "chỉ 5 USD", "giảm 20k", "Giá chỉ 29$", "Chỉ vài đô la.", "Thanh toán USD.", "giá ₫", "riel", "4.5 dollars"]) {
      expect(containsMoney(text), text).toBe(true);
    }
  });
});
