import { describe, expect, it } from "vitest";
import { OPENING_HISTORY_DAYS, ROUND_OPENING_MAX_OVERLAP, checkRoundOpenings, checkOpening, normaliseOpening, openingOverlap } from "../src/logic/opening.js";

const NOW = "2026-11-25T12:00:00.000Z";
const DAY_MS = 24 * 60 * 60 * 1000;
const daysAgo = (days: number, extraMs = 0) => new Date(Date.parse(NOW) - days * DAY_MS - extraMs).toISOString();

describe("normaliseOpening", () => {
  it("lower-cases, strips punctuation and emoji, collapses whitespace and keeps diacritics", () => {
    expect(normaliseOpening("  🔥 Bạn ĐÃ từng,   mệt mỏi?! ")).toBe("bạn đã từng mệt mỏi");
    expect(normaliseOpening("Ban da tung")).not.toBe(normaliseOpening("Bạn đã từng"));
  });

  it("treats decomposed and composed Vietnamese, and bold letters, as the same text", () => {
    expect(normaliseOpening("Bạn".normalize("NFD"))).toBe("bạn");
    expect(normaliseOpening("𝐒𝐚𝐥𝐞 lớn")).toBe("sale lớn");
  });

  it("drops emoji variation selectors and keycaps, which Unicode files as marks (H0414: ✂️ = U+2702 U+FE0F)", () => {
    expect(normaliseOpening("✂️ Chiếc kéo dùng pin giúp cắt may nhẹ nhàng.")).toBe("chiếc kéo dùng pin giúp cắt may nhẹ nhàng");
    expect(normaliseOpening("❤️‍🔥 Ưu đãi")).toBe("ưu đãi");
    expect(normaliseOpening("1️⃣ Mẫu mới")).toBe("1 mẫu mới");
    expect(normaliseOpening("✂️ Chiếc kéo")).toBe(normaliseOpening("Chiếc kéo"));
  });

  it("keeps Khmer letters and their vowel signs", () => {
    expect(normaliseOpening("កាបូប ស្អាត!")).toBe("កាបូប ស្អាត");
  });
});

describe("checkOpening", () => {
  const history = [
    { fanpage: "golden_home", opening_line: "Bạn đã từng mệt mỏi vì túi quá nặng?", posted_at: daysAgo(10) },
    { fanpage: "other_page", opening_line: "Mùa đông này mặc gì cho ấm?", posted_at: daysAgo(1) },
  ];

  it("exports the 60-day default window", () => {
    expect(OPENING_HISTORY_DAYS).toBe(60);
  });

  it("reports a duplicate after normalisation for the same fanpage", () => {
    const result = checkOpening("BẠN ĐÃ TỪNG mệt mỏi vì túi quá nặng!!!", history, { fanpage: "golden_home", now: NOW });
    expect(result.duplicate).toBe(true);
    expect(result.match).toEqual(history[0]);
    expect(result.errors.map((error) => error.code)).toEqual(["OPENING_DUPLICATE"]);
    expect(result.errors[0]?.message_vi).toContain("golden_home");
    expect(result.errors[0]?.action_vi).not.toBe("");
  });

  it("does not count an opening used by another fanpage", () => {
    const result = checkOpening("Mùa đông này mặc gì cho ấm?", history, { fanpage: "golden_home", now: NOW });
    expect(result).toEqual({ duplicate: false, match: null, errors: [] });
  });

  it("counts day 60 and ignores day 61", () => {
    const line = "Câu mở đầu cũ";
    const at60 = [{ fanpage: "golden_home", opening_line: line, posted_at: daysAgo(60) }];
    const at61 = [{ fanpage: "golden_home", opening_line: line, posted_at: daysAgo(61) }];
    const justOver60 = [{ fanpage: "golden_home", opening_line: line, posted_at: daysAgo(60, 1) }];
    expect(checkOpening(line, at60, { fanpage: "golden_home", now: NOW }).duplicate).toBe(true);
    expect(checkOpening(line, at61, { fanpage: "golden_home", now: NOW }).duplicate).toBe(false);
    expect(checkOpening(line, justOver60, { fanpage: "golden_home", now: NOW }).duplicate).toBe(false);
  });

  it("honours a custom window in days", () => {
    const items = [{ fanpage: "golden_home", opening_line: "Câu cũ", posted_at: daysAgo(20) }];
    expect(checkOpening("Câu cũ", items, { fanpage: "golden_home", now: NOW, days: 14 }).duplicate).toBe(false);
    expect(checkOpening("Câu cũ", items, { fanpage: "golden_home", now: NOW, days: 30 }).duplicate).toBe(true);
  });

  it("counts a post scheduled in the future", () => {
    const items = [{ fanpage: "golden_home", opening_line: "Câu đã lên lịch", posted_at: "2026-11-26T00:05:00+07:00" }];
    expect(checkOpening("Câu đã lên lịch", items, { fanpage: "golden_home", now: NOW }).duplicate).toBe(true);
  });

  it("counts a history row whose date cannot be read, to stay on the safe side", () => {
    const items = [{ fanpage: "golden_home", opening_line: "Câu cũ", posted_at: "not a date" }];
    expect(checkOpening("Câu cũ", items, { fanpage: "golden_home", now: NOW }).duplicate).toBe(true);
  });

  it("matches the fanpage key regardless of case and surrounding spaces", () => {
    const items = [{ fanpage: " Golden_Home ", opening_line: "Câu cũ", posted_at: daysAgo(1) }];
    expect(checkOpening("Câu cũ", items, { fanpage: "golden_home", now: NOW }).duplicate).toBe(true);
  });

  it("does not treat a longer or shorter sentence as a duplicate", () => {
    expect(checkOpening("Bạn đã từng mệt mỏi", history, { fanpage: "golden_home", now: NOW }).duplicate).toBe(false);
  });

  it("rejects an opening with no letters", () => {
    const result = checkOpening(" 🔥!! ", [{ fanpage: "golden_home", opening_line: "✨", posted_at: daysAgo(1) }], { fanpage: "golden_home", now: NOW });
    expect(result.duplicate).toBe(false);
    expect(result.errors.map((error) => error.code)).toEqual(["OPENING_EMPTY"]);
  });
});

describe("openings inside one round (TXT-1, amend 2026-11-26)", () => {
  const A = "Chiếc túi khiến bộ đồ ngày thường trông có gu hẳn.";
  const B = "Chiếc túi khiến bộ đồ ngày thường bỗng gọn gàng và có gu hơn hẳn.";
  const C = "Chiếc túi đeo chéo tôn trọn phong cách nam tính.";

  it("measures the shared words of two openings", () => {
    expect(ROUND_OPENING_MAX_OVERLAP).toBe(0.6);
    expect(openingOverlap(A, B)).toBeGreaterThanOrEqual(0.6);
    expect(openingOverlap(A, C)).toBeLessThan(0.3);
    expect(openingOverlap("🎒 Túi ĐẸP!", "túi đẹp")).toBe(1);
    expect(openingOverlap("", "")).toBe(0);
  });

  it("blocks only the later of two similar openings and names the earlier one", () => {
    const issues = checkRoundOpenings([A, B, C]);
    expect(issues.get(0)).toBeUndefined();
    expect(issues.get(2)).toBeUndefined();
    const second = issues.get(1) ?? [];
    expect(second.map((issue) => issue.code)).toEqual(["OPENING_SIMILAR_IN_ROUND"]);
    expect(second[0]?.message_vi).toContain("Bài 1");
    expect(second[0]?.message_vi).toContain(A);
    expect(second[0]?.action_vi).not.toBe("");
  });

  it("lets three different openings through", () => {
    expect(checkRoundOpenings([A, C, "Vai mỏi vì túi to?"]).size).toBe(0);
  });
});

