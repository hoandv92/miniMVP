import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { mergeBrief } from "../src/logic/brief.js";
import { validateAi } from "../src/logic/ai-schemas/index.js";
import { validateBrief } from "../src/logic/ai-schemas/brief.js";

const SOURCE_FILES = ["Chính 1.jpg", "Chi tiết/ảnh 2.png", "主图/1.webp", "clip.mp4"];
const CATEGORIES = ["bag", "fashion", "home"];
const CTX = { source_files: SOURCE_FILES, categories: CATEGORIES };

function goodBrief(): Record<string, unknown> {
  return {
    name: "Túi đeo chéo da dáng hộp",
    category: "bag",
    colors: ["đen", "nâu"],
    sizes: ["nhỏ"],
    gender: "female",
    age_min: 18,
    age_max: 40,
    selling_points: ["Da mềm", "Khóa đôi chắc chắn", "Dây đeo chỉnh được"],
    material: "da PU",
    shape: "hộp",
    fragile_details: ["logo kim loại", "khóa đôi"],
    reference_images: ["Chính 1.jpg", "主图/1.webp"],
  };
}

const codes = (issues: { code: string }[]) => issues.map((issue) => issue.code);

describe("validateBrief", () => {
  it("accepts a complete brief", () => {
    expect(validateBrief(goodBrief(), CTX)).toEqual([]);
  });

  it("reports every missing field of the real Gemini fixture (it only has name, colors, gender)", () => {
    const envelope = JSON.parse(readFileSync(new URL("./fixtures/gemini/vision-json.json", import.meta.url), "utf8")) as { body: { candidates: { content: { parts: { text: string }[] } }[] } };
    const payload = JSON.parse(envelope.body.candidates[0]?.content.parts[0]?.text ?? "{}");
    const issues = validateBrief(payload, CTX);
    expect(codes(issues)).toEqual(expect.arrayContaining(["CATEGORY_INVALID", "AGE_INVALID", "SELLING_POINTS_INVALID", "REFERENCE_IMAGES_INVALID"]));
  });

  it("rejects money anywhere in the text fields", () => {
    for (const value of ["Giá chỉ 29$", "chỉ 5 USD", "giảm 20k", "100 đồng"]) {
      const brief = goodBrief();
      brief.selling_points = ["Da mềm", value, "Khóa chắc"];
      const issues = validateBrief(brief, CTX);
      expect(codes(issues)).toContain("MONEY_IN_TEXT");
      expect(issues.find((issue) => issue.code === "MONEY_IN_TEXT")?.path).toBe("selling_points[1]");
    }
    const ok = goodBrief();
    ok.selling_points = ["Dày 3mm", "Nặng 10kg", "Chống nước 100%"];
    expect(validateBrief(ok, CTX)).toEqual([]);
  });

  it("checks reference_images against the files that really exist in 00_source", () => {
    const missing = goodBrief();
    missing.reference_images = ["Chính 1.jpg", "khong-co.jpg"];
    expect(codes(validateBrief(missing, CTX))).toContain("REFERENCE_IMAGE_MISSING");
    const tooFew = goodBrief();
    tooFew.reference_images = ["Chính 1.jpg"];
    expect(codes(validateBrief(tooFew, CTX))).toContain("REFERENCE_IMAGES_INVALID");
    const tooMany = goodBrief();
    tooMany.reference_images = [...SOURCE_FILES];
    expect(codes(validateBrief(tooMany, CTX))).toContain("REFERENCE_IMAGES_INVALID");
    const duplicate = goodBrief();
    duplicate.reference_images = ["Chính 1.jpg", "Chính 1.jpg"];
    expect(codes(validateBrief(duplicate, CTX))).toContain("REFERENCE_IMAGES_INVALID");
  });

  it("does not read a real source file name as money (H0414: 描述图_04.jpeg_dd0c2f20_2K.png), but still checks the text fields", () => {
    const files = ["主图_01.jpg_ddb77beb_2K.png", "描述图_04.jpeg_dd0c2f20_2K.png"];
    const brief = goodBrief();
    brief.reference_images = files;
    expect(validateBrief(brief, { ...CTX, source_files: files })).toEqual([]);
    const priced = goodBrief();
    priced.name = "Túi da chỉ 250k";
    priced.reference_images = files;
    expect(codes(validateBrief(priced, { ...CTX, source_files: files }))).toContain("MONEY_IN_TEXT");
  });

  it("checks name length, gender, ages and the category list", () => {
    expect(codes(validateBrief({ ...goodBrief(), name: "x".repeat(61) }, CTX))).toContain("NAME_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), gender: "other" }, CTX))).toContain("GENDER_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), age_min: 40, age_max: 40 }, CTX))).toContain("AGE_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), age_min: 12 }, CTX))).toContain("AGE_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), age_max: 66 }, CTX))).toContain("AGE_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), category: "toys" }, CTX))).toContain("CATEGORY_UNKNOWN");
    expect(validateBrief({ ...goodBrief(), category: "toys" }, { source_files: SOURCE_FILES })).toEqual([]);
    expect(codes(validateBrief({ ...goodBrief(), selling_points: ["a", "b"] }, CTX))).toContain("SELLING_POINTS_INVALID");
    // INT-2 (amend 2026-12-12): up to 12 points, one visible feature with its benefit each; a longer list is refused.
    const points = (count: number) => Array.from({ length: count }, (_, index) => `Tính năng ${index + 1} kèm lợi ích`);
    expect(codes(validateBrief({ ...goodBrief(), selling_points: points(12) }, CTX))).not.toContain("SELLING_POINTS_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), selling_points: points(13) }, CTX))).toContain("SELLING_POINTS_INVALID");
    expect(codes(validateBrief({ ...goodBrief(), colors: [] }, CTX))).toContain("COLORS_INVALID");
  });

  it("rejects a payload that is not an object", () => {
    expect(codes(validateBrief("text", CTX))).toEqual(["PAYLOAD_NOT_OBJECT"]);
    expect(codes(validateBrief(null, CTX))).toEqual(["PAYLOAD_NOT_OBJECT"]);
  });

  it("every issue has a Vietnamese message and action", () => {
    for (const issue of validateBrief({}, CTX)) {
      expect(issue.message_vi).not.toBe("");
      expect(issue.action_vi).not.toBe("");
    }
  });
});

describe("validateBrief image facts and analysis images (INT-2, INT-5)", () => {
  const facts = ["Nặng 560 g", "Pin lithium 18650", "FM 87~108 MHz, AM 510~1730 MHz", "Kích thước 14,5 x 10,5 x 22 cm", "Bluetooth 5.4"];
  const withFacts = (extra: Record<string, unknown> = {}) => ({ ...goodBrief(), image_facts: facts, image_fact_sources: ["Chính 1.jpg", "主图/1.webp", "Chính 1.jpg", "主图/1.webp", "Chính 1.jpg"], ...extra });

  it("accepts a brief without image facts (a SKU analysed before this amend) and one with valid facts", () => {
    expect(validateBrief(goodBrief(), CTX)).toEqual([]);
    expect(validateBrief(withFacts(), CTX)).toEqual([]);
    expect(validateBrief(withFacts({ image_facts: [], image_fact_sources: [] }), CTX)).toEqual([]);
  });

  it("does not read the source file names of the facts as money or numbers", () => {
    const names = ["Chi tiết/ảnh 2.png"];
    expect(validateBrief(withFacts({ image_facts: ["Nặng 560 g"], image_fact_sources: names }), CTX)).toEqual([]);
  });

  it.each([
    ["a price", "Giá chỉ 29$"],
    ["an amount", "Chỉ 250k"],
    ["a percent", "Giảm 20%"],
    ["a link", "Xem tại https://shop.example.com"],
    ["a domain", "Mua tại shop.com"],
    ["a phone number", "Gọi 0912345678"],
    ["a warranty", "Bảo hành 12 tháng"],
    ["a return policy", "Đổi trả trong 7 ngày"],
    ["a delivery promise", "Giao hàng trong 2 ngày"],
    ["a promotion", "Khuyến mãi hôm nay"],
  ])("rejects %s in an image fact", (_label, text) => {
    const issues = validateBrief(withFacts({ image_facts: ["Nặng 560 g", text], image_fact_sources: ["Chính 1.jpg", "Chính 1.jpg"] }), CTX);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.some((i) => i.path === "image_facts[1]")).toBe(true);
  });

  it("rejects approximations: 'khoảng', 'tương đương', 'xấp xỉ'", () => {
    for (const text of ["Nặng khoảng 560 g", "Tương đương nửa ký", "Xấp xỉ 22 cm"]) {
      const issues = validateBrief(withFacts({ image_facts: [text], image_fact_sources: ["Chính 1.jpg"] }), CTX);
      expect(codes(issues)).toContain("IMAGE_FACT_APPROXIMATE");
    }
  });

  it("checks the shape of image facts and their sources", () => {
    expect(codes(validateBrief(withFacts({ image_facts: "Nặng 560 g" }), CTX))).toContain("IMAGE_FACT_INVALID");
    expect(codes(validateBrief(withFacts({ image_facts: ["", "ok"] }), CTX))).toContain("IMAGE_FACT_INVALID");
    expect(codes(validateBrief(withFacts({ image_facts: ["x".repeat(121)], image_fact_sources: ["Chính 1.jpg"] }), CTX))).toContain("IMAGE_FACT_INVALID");
    expect(codes(validateBrief(withFacts({ image_facts: Array.from({ length: 21 }, (_v, i) => `Mục ${i}`), image_fact_sources: undefined }), CTX))).toContain("IMAGE_FACT_INVALID");
    expect(codes(validateBrief(withFacts({ image_fact_sources: ["Chính 1.jpg"] }), CTX))).toContain("IMAGE_FACT_INVALID");
    expect(codes(validateBrief(withFacts({ image_facts: ["Nặng 560 g"], image_fact_sources: ["không-có.jpg"] }), CTX))).toContain("IMAGE_FACT_INVALID");
  });

  it("allows image facts without sources (after the operator retyped them)", () => {
    const { image_fact_sources: _sources, ...brief } = withFacts();
    expect(validateBrief(brief, CTX)).toEqual([]);
  });

  it("checks analysis_images: 2-6 different real files that include every reference image", () => {
    expect(validateBrief(withFacts({ analysis_images: ["Chính 1.jpg", "主图/1.webp", "Chi tiết/ảnh 2.png"] }), CTX)).toEqual([]);
    for (const bad of [["Chính 1.jpg"], ["Chính 1.jpg", "Chính 1.jpg", "主图/1.webp"], ["Chính 1.jpg", "Chi tiết/ảnh 2.png"], ["Chính 1.jpg", "主图/1.webp", "ghost.jpg"], "x"]) {
      expect(codes(validateBrief(withFacts({ analysis_images: bad }), CTX))).toContain("ANALYSIS_IMAGES_INVALID");
    }
    expect(codes(validateBrief(withFacts({ analysis_images: ["Chính 1.jpg", "主图/1.webp", "Chi tiết/ảnh 2.png", "clip.mp4", "a", "b", "c"] }), CTX))).toContain("ANALYSIS_IMAGES_INVALID");
  });
});

describe("validateAi dispatch", () => {
  it("validates schema brief and refuses unknown schemas", () => {
    expect(validateAi("brief", goodBrief(), CTX)).toEqual({ ok: true, errors: [] });
    const bad = validateAi("brief", {}, CTX);
    expect(bad.ok).toBe(false);
    expect(bad.errors.length).toBeGreaterThan(0);
    const unknown = validateAi("nope", {}, CTX);
    expect(unknown.ok).toBe(false);
    expect(unknown.errors[0]?.code).toBe("SCHEMA_UNKNOWN");
  });
});

describe("mergeBrief", () => {
  const productInfo = { fanpages: ["koko"], sell_price_usd: 29, promo: "Giảm 30%", colors: "xanh" };

  it("applies product_info over user_edits over the AI and records a source for every item", () => {
    const result = mergeBrief({
      product_info: productInfo,
      ai_suggestion: goodBrief(),
      user_edits: { colors: "đen, bạc", sizes: "S, M", gender: "nam", age_min: "20", name: "Túi mới" },
      ...CTX,
    });
    expect(result.errors).toEqual([]);
    expect(result.brief.colors).toEqual({ value: ["xanh"], source: "user" });
    expect(result.brief.sizes).toEqual({ value: ["S", "M"], source: "user" });
    expect(result.brief.gender).toEqual({ value: "male", source: "user" });
    expect(result.brief.age_min).toEqual({ value: 20, source: "user" });
    expect(result.brief.name).toEqual({ value: "Túi mới", source: "user" });
    expect(result.brief.category).toEqual({ value: "bag", source: "ai" });
    expect(result.brief.material).toEqual({ value: "da PU", source: "ai" });
    expect(result.brief.fanpages).toEqual({ value: ["koko"], source: "user" });
    expect(result.brief.sell_price_usd).toEqual({ value: 29, source: "user" });
    expect(result.brief.promo).toEqual({ value: "Giảm 30%", source: "user" });
  });

  it("copies the ad targeting facts of product_info, apart from the product user's age and gender (INT-3)", () => {
    const result = mergeBrief({ product_info: { ...productInfo, ad_age_min: 25, ad_age_max: 40, ad_gender: "female" }, ai_suggestion: goodBrief(), user_edits: { age_min: "20" }, ...CTX });
    expect(result.errors).toEqual([]);
    expect(result.brief.ad_age_min).toEqual({ value: 25, source: "user" });
    expect(result.brief.ad_age_max).toEqual({ value: 40, source: "user" });
    expect(result.brief.ad_gender).toEqual({ value: "female", source: "user" });
    expect(result.brief.age_min).toEqual({ value: 20, source: "user" });
  });

  it("works with only the AI suggestion", () => {
    const result = mergeBrief({ ai_suggestion: goodBrief(), ...CTX });
    expect(result.errors).toEqual([]);
    expect(Object.values(result.brief).every((item) => item.source === "ai")).toBe(true);
  });

  it("rejects unknown edit keys and values that do not fit, returning no brief", () => {
    const unknown = mergeBrief({ ai_suggestion: goodBrief(), user_edits: { price: "5" }, ...CTX });
    expect(codes(unknown.errors)).toContain("EDIT_FIELD_UNKNOWN");
    expect(unknown.brief).toEqual({});
    expect(codes(mergeBrief({ ai_suggestion: goodBrief(), user_edits: { gender: "xyz" }, ...CTX }).errors)).toContain("GENDER_INVALID");
    expect(codes(mergeBrief({ ai_suggestion: goodBrief(), user_edits: { age_min: "abc" }, ...CTX }).errors)).toContain("AGE_INVALID");
    expect(codes(mergeBrief({ ai_suggestion: goodBrief(), user_edits: { age_min: "50" }, ...CTX }).errors)).toContain("AGE_INVALID");
  });

  it("refuses to let reference_images be edited by text and keeps the AI choice", () => {
    expect(codes(mergeBrief({ ai_suggestion: goodBrief(), user_edits: { reference_images: "a.jpg" }, ...CTX }).errors)).toContain("EDIT_FIELD_UNKNOWN");
  });

  it("re-validates the merged result (money in an edit is refused)", () => {
    const result = mergeBrief({ ai_suggestion: goodBrief(), user_edits: { selling_points: "Da mềm, Giá 5$, Khóa chắc" }, ...CTX });
    expect(codes(result.errors)).toContain("MONEY_IN_TEXT");
    expect(result.brief).toEqual({});
  });
  it("edits selling points and fragile details with a pipe, so a comma inside a point stays (INT-2, amend 2026-12-12)", () => {
    const edit = (user_edits: Record<string, string>) => mergeBrief({ ai_suggestion: goodBrief(), user_edits, ...CTX });
    const piped = edit({ selling_points: "Ngăn chính rộng, đựng vừa điện thoại lớn | Dây đeo bản rộng có khóa điều chỉnh | Quai kéo bọc da" });
    expect(piped.errors).toEqual([]);
    expect(piped.brief.selling_points?.value).toEqual(["Ngăn chính rộng, đựng vừa điện thoại lớn", "Dây đeo bản rộng có khóa điều chỉnh", "Quai kéo bọc da"]);
    expect(piped.brief.selling_points?.source).toBe("user");
    // Without a pipe the old split (comma, semicolon, new line) still works, and colours keep it too.
    expect(edit({ selling_points: "Da mềm, Khóa chắc, Dây đeo chỉnh được" }).brief.selling_points?.value).toEqual(["Da mềm", "Khóa chắc", "Dây đeo chỉnh được"]);
    expect(edit({ colors: "đen, bạc" }).brief.colors?.value).toEqual(["đen", "bạc"]);
    expect(edit({ fragile_details: "Logo kim loại, mặt trước | Khóa gài ở nắp" }).brief.fragile_details?.value).toEqual(["Logo kim loại, mặt trước", "Khóa gài ở nắp"]);
  });
  it("keeps image facts as AI suggestions until the operator confirms or edits them (INT-5)", () => {
    const ai = { ...goodBrief(), image_facts: ["Nặng 560 g", "Kích thước 14,5 x 10,5 x 22 cm"], image_fact_sources: ["Chính 1.jpg", "主图/1.webp"], analysis_images: ["Chính 1.jpg", "主图/1.webp", "Chi tiết/ảnh 2.png"] };
    const plain = mergeBrief({ ai_suggestion: ai, ...CTX });
    expect(plain.errors).toEqual([]);
    expect(plain.brief.image_facts).toEqual({ value: ["Nặng 560 g", "Kích thước 14,5 x 10,5 x 22 cm"], source: "ai" });
    expect(plain.brief.image_fact_sources?.source).toBe("ai");
    expect(plain.brief.analysis_images?.source).toBe("ai");

    const confirmed = mergeBrief({ ai_suggestion: ai, confirm_image_facts: true, ...CTX });
    expect(confirmed.errors).toEqual([]);
    expect(confirmed.brief.image_facts).toEqual({ value: ["Nặng 560 g", "Kích thước 14,5 x 10,5 x 22 cm"], source: "user" });
    expect(confirmed.brief.image_fact_sources).toEqual({ value: ["Chính 1.jpg", "主图/1.webp"], source: "ai" });
    expect(confirmed.brief.name?.source).toBe("ai");
    expect(confirmed.brief.selling_points?.source).toBe("ai");
  });

  it("reads an edited image_facts split by ; or new lines (not by commas) as the operator's, and drops the photo names", () => {
    const ai = { ...goodBrief(), image_facts: ["Nặng 560 g"], image_fact_sources: ["Chính 1.jpg"] };
    const result = mergeBrief({ ai_suggestion: ai, user_edits: { image_facts: "Nặng 560 g; Kích thước 14,5 x 10,5 cm"+String.fromCharCode(10)+"Pin 18650" }, ...CTX });
    expect(result.errors).toEqual([]);
    expect(result.brief.image_facts).toEqual({ value: ["Nặng 560 g", "Kích thước 14,5 x 10,5 cm", "Pin 18650"], source: "user" });
    expect(result.brief.image_fact_sources).toBeUndefined();
    const cleared = mergeBrief({ ai_suggestion: ai, user_edits: { image_facts: "" }, ...CTX });
    expect(cleared.brief.image_facts).toEqual({ value: [], source: "user" });
  });

  it("still refuses a price, a percent or an approximation typed into image_facts", () => {
    for (const text of ["Giá 5$", "Giảm 20%", "Nặng khoảng 560 g"]) {
      const result = mergeBrief({ ai_suggestion: goodBrief(), user_edits: { image_facts: text }, ...CTX });
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.brief).toEqual({});
    }
  });

  it("without image facts the confirmation flag changes nothing, and product_info image_facts win over edits", () => {
    const none = mergeBrief({ ai_suggestion: goodBrief(), confirm_image_facts: true, ...CTX });
    expect(none.brief.image_facts).toBeUndefined();
    const info = mergeBrief({ product_info: { image_facts: ["Nặng 600 g"] }, ai_suggestion: { ...goodBrief(), image_facts: ["Nặng 560 g"] }, user_edits: { image_facts: "Nặng 1 kg" }, ...CTX });
    expect(info.brief.image_facts).toEqual({ value: ["Nặng 600 g"], source: "user" });
  });
});

describe("scale_anchor_image (ANC-1)", () => {
  it("is optional: an older brief without it stays valid", () => {
    expect(validateBrief(goodBrief(), CTX)).toEqual([]);
  });

  it("accepts an empty value and a real source file", () => {
    for (const value of ["", "Chi tiết/ảnh 2.png", "主图/1.webp"]) {
      const brief = { ...goodBrief(), scale_anchor_image: value };
      expect(validateBrief(brief, CTX)).toEqual([]);
    }
  });

  it("rejects a file that is not in 00_source, a non-text value and a video", () => {
    for (const value of ["khong-co.jpg", 42, "clip.mp4"]) {
      const issues = validateBrief({ ...goodBrief(), scale_anchor_image: value }, CTX);
      expect(codes(issues)).toContain("SCALE_ANCHOR_INVALID");
      expect(issues.find((issue) => issue.code === "SCALE_ANCHOR_INVALID")?.path).toBe("scale_anchor_image");
    }
  });

  it("does not read the file name as money (a '_2K' name is a file, not a price)", () => {
    const brief = { ...goodBrief(), scale_anchor_image: "Chính 1.jpg" };
    expect(codes(validateBrief(brief, { ...CTX, source_files: [...SOURCE_FILES, "ảnh_2K.jpg"] }))).not.toContain("MONEY_IN_TEXT");
    const named = { ...goodBrief(), scale_anchor_image: "ảnh_2K.jpg" };
    expect(validateBrief(named, { ...CTX, source_files: [...SOURCE_FILES, "ảnh_2K.jpg"] })).toEqual([]);
  });

  it("is an AI-only field: mergeBrief keeps the AI's choice as an item and never lets an edit set it", () => {
    const base = { ai_suggestion: { ...goodBrief(), scale_anchor_image: "主图/1.webp" }, user_edits: {}, product_info: {} };
    const merged = mergeBrief(base as never);
    expect((merged.brief as Record<string, unknown>).scale_anchor_image).toEqual({ value: "主图/1.webp", source: "ai" });
    const edited = mergeBrief({ ...base, user_edits: { scale_anchor_image: "khac.jpg" } } as never);
    expect(codes(edited.errors)).toContain("EDIT_FIELD_UNKNOWN");
  });
});

describe("size_sensitive (FMS-1)", () => {
  const merge = (aiExtra: Record<string, unknown>, userEdits: Record<string, string> = {}) =>
    mergeBrief({ ai_suggestion: { ...goodBrief(), ...aiExtra }, user_edits: userEdits, product_info: {}, ...CTX } as never);
  const item = (result: ReturnType<typeof mergeBrief>) => (result.brief as Record<string, unknown>).size_sensitive;

  it("is optional: a brief without it stays valid and carries no item", () => {
    expect(validateBrief(goodBrief(), CTX)).toEqual([]);
    expect(item(merge({}))).toBeUndefined();
  });

  it("accepts a boolean from the AI and keeps it as an AI item", () => {
    for (const value of [true, false]) {
      expect(validateBrief({ ...goodBrief(), size_sensitive: value }, CTX)).toEqual([]);
      expect(item(merge({ size_sensitive: value }))).toEqual({ value, source: "ai" });
    }
  });

  it("rejects an AI value that is not a boolean, naming the field", () => {
    for (const value of ["yes", 1, null, []]) {
      const issues = validateBrief({ ...goodBrief(), size_sensitive: value }, CTX);
      expect(codes(issues)).toContain("SIZE_SENSITIVE_INVALID");
      expect(issues.find((i) => i.code === "SIZE_SENSITIVE_INVALID")?.path).toBe("size_sensitive");
    }
  });

  it("an operator edit overrides the AI: yes/có/true → true, no/không/false → false, any case, source user", () => {
    for (const [word, value] of [["yes", true], ["Có", true], ["TRUE", true], ["no", false], ["không", false], [" False ", false]] as const) {
      const result = merge({ size_sensitive: !value }, { size_sensitive: word });
      expect(result.errors).toEqual([]);
      expect(item(result)).toEqual({ value, source: "user" });
    }
  });

  it("an edit that is not a yes/no word is an error in Vietnamese and writes no brief", () => {
    const result = merge({ size_sensitive: true }, { size_sensitive: "maybe" });
    expect(codes(result.errors)).toContain("SIZE_SENSITIVE_INVALID");
    expect(result.errors.find((i) => i.code === "SIZE_SENSITIVE_INVALID")?.message_vi).toMatch(/size_sensitive/);
    expect(result.brief).toEqual({});
  });

  it("an edit of an SKU whose AI brief lacked the flag still sets it", () => {
    expect(item(merge({}, { size_sensitive: "yes" }))).toEqual({ value: true, source: "user" });
  });
});
