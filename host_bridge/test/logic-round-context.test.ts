import { promptMaxChars } from "../src/logic/scale-anchor.js";
import { describe, expect, it } from "vitest";
import { buildRoundContext, matchRoundFiles, SCORING_MAX_IMAGE_BYTES } from "../src/logic/round-context.js";

const baseInput = () => ({
  sku: "A0123",
  round: 1,
  keep: [] as number[],
  recent_scene_window: 10,
  explore_ratio: 0.3,
  sku_row: { category: "bag", scene_ids: "[]" },
  brief: {
    reference_files: { value: ["01_analysis\\reference\\ref_1.jpg", "01_analysis/reference/ref_2.jpg"], source: "ai" },
    name: { value: "Túi", source: "user" },
    category: { value: "bag", source: "user" },
    fragile_details: { value: ["khóa", "", "quai"], source: "ai" },
    sell_price_usd: { value: 9, source: "user" },
    promo: { value: "giảm 10%", source: "user" },
    fanpages: { value: ["koko"], source: "user" },
  } as Record<string, unknown>,
  skus: [] as Record<string, unknown>[],
  scenes: [{ scene_id: "s1", categories: '["bag","all"]', uses: "2", wins: null, active: true }, { scene_id: "s2", categories: "all" }] as Record<string, unknown>[],
});

describe("buildRoundContext scale anchor (ANC-3, ANC-5, ANC-7, ANC-8)", () => {
  const withAnchor = () => ({ ...baseInput(), brief: { ...baseInput().brief, scale_anchor_file: { value: "01_analysis/reference/anchor.jpg", source: "ai" } } as Record<string, unknown> });

  it("an older brief has no anchor and keeps the anchor-free prompt limit", () => {
    const result = buildRoundContext(baseInput());
    expect(result).toMatchObject({ ok: true, context: { scale_anchor_file: null, prompt_max_chars: promptMaxChars(false), image_facts_text: "không có" } });
  });

  it("a brief with an anchor and the switch on carries the anchor and the shorter prompt limit", () => {
    for (const input of [withAnchor(), { ...withAnchor(), scale_anchor: "on" as const }]) {
      expect(buildRoundContext(input)).toMatchObject({ ok: true, context: { scale_anchor_file: "01_analysis/reference/anchor.jpg" } });
      const context = (buildRoundContext(input) as { context: { prompt_max_chars: number } }).context;
      expect(context.prompt_max_chars).toBe(promptMaxChars(true));
    }
  });

  it("names the reference copy of the anchor source photo, so it is not sent twice under two file names (H0395, ANC-3)", () => {
    const input = withAnchor();
    input.brief = {
      ...input.brief,
      reference_images: { value: ["main/05.jpg", "main/04.jpg"], source: "ai" },
      scale_anchor_image: { value: "main/05.jpg", source: "ai" },
    };
    expect(buildRoundContext(input)).toMatchObject({ ok: true, context: { anchor_duplicate_files: ["01_analysis/reference/ref_1.jpg"] } });
    expect(buildRoundContext({ ...input, scale_anchor: "off" as const })).toMatchObject({ ok: true, context: { anchor_duplicate_files: [] } });
  });

  it("no duplicate when the anchor source is not a reference, or the brief is older", () => {
    const input = withAnchor();
    input.brief = { ...input.brief, reference_images: { value: ["main/01.jpg", "main/02.jpg"], source: "ai" }, scale_anchor_image: { value: "main/05.jpg", source: "ai" } };
    expect(buildRoundContext(input)).toMatchObject({ ok: true, context: { anchor_duplicate_files: [] } });
    expect(buildRoundContext(withAnchor())).toMatchObject({ ok: true, context: { anchor_duplicate_files: [] } });
  });

  it("the switch off drops the anchor and restores the anchor-free limit", () => {
    expect(buildRoundContext({ ...withAnchor(), scale_anchor: "off" as const })).toMatchObject({ ok: true, context: { scale_anchor_file: null, prompt_max_chars: promptMaxChars(false) } });
  });

  it("image_facts_text lists the confirmed facts and ignores unconfirmed ones", () => {
    const facts = { value: ["Chiều dài 20cm", "Chiều cao 12.5cm"], source: "user" };
    expect(buildRoundContext({ ...baseInput(), brief: { ...baseInput().brief, image_facts: facts } })).toMatchObject({ ok: true, context: { image_facts_text: "Chiều dài 20cm; Chiều cao 12.5cm" } });
    expect(buildRoundContext({ ...baseInput(), brief: { ...baseInput().brief, image_facts: { ...facts, source: "ai" } } })).toMatchObject({ ok: true, context: { image_facts_text: "không có" } });
  });
});

describe("buildRoundContext scenes of a partial redo (IMG-5)", () => {
  const prev = { scene_id: "cafe_table", shots: [{ shot_no: 1, scene_id: "cafe_table" }, { shot_no: 2, scene_id: "city_hotel_lobby" }, { shot_no: 5, scene_id: "resort_beach_cabana" }, { shot_no: 6 }] };
  const hintOf = (extra: Record<string, unknown>) => (buildRoundContext({ ...baseInput(), ...extra }) as { context: { redo_scene_hint: string } }).context.redo_scene_hint;

  it("names the previous scene of each redone shot and tells the AI to keep it unless the feedback asks for another place", () => {
    const hint = hintOf({ prev_script: prev, redo_shots: [2, 5] });
    expect(hint).toContain("shot 2: city_hotel_lobby");
    expect(hint).toContain("shot 5: resort_beach_cabana");
    expect(hint).not.toContain("cafe_table");
    expect(hint.toLowerCase()).toContain("unless the feedback");
  });

  it("falls back to the top scene_id for a shot of an older script without scene_id per shot", () => {
    expect(hintOf({ prev_script: prev, redo_shots: [6] })).toContain("shot 6: cafe_table");
  });

  it("is empty for a new set, a script without a scene, or no redone shot", () => {
    expect(hintOf({})).toBe("");
    expect(hintOf({ prev_script: prev, redo_shots: [] })).toBe("");
    expect(hintOf({ prev_script: { story_vi: "x" }, redo_shots: [1] })).toBe("");
    expect(hintOf({ prev_script: "not a script", redo_shots: [1] })).toBe("");
  });
});

describe("buildRoundContext", () => {
  it("never passes money fields to the AI: only the allowed brief keys survive", () => {
    const result = buildRoundContext(baseInput());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Object.keys(result.context.sanitized_brief).sort()).toEqual(["category", "fragile_details", "name"]);
      expect(JSON.stringify(result.context)).not.toMatch(/sell_price_usd|promo|fanpages|giảm/);
    }
  });

  it("the image script sees the confirmed image facts, never their source photo names nor unconfirmed facts (INT-5)", () => {
    const facts = { value: ["Nặng 560 g", "Loa kèn tháo rời"], source: "user" };
    const sources = { value: ["描述图_05.jpeg", "描述图_06.jpeg"], source: "user" };
    const confirmed = buildRoundContext({ ...baseInput(), brief: { ...baseInput().brief, image_facts: facts, image_fact_sources: sources } });
    expect(confirmed).toMatchObject({ ok: true, context: { sanitized_brief: { image_facts: ["Nặng 560 g", "Loa kèn tháo rời"] } } });
    expect(JSON.stringify(confirmed)).not.toMatch(/描述图|image_fact_sources/u);
    const unconfirmed = buildRoundContext({ ...baseInput(), brief: { ...baseInput().brief, image_facts: { ...facts, source: "ai" } } });
    expect(unconfirmed.ok && Object.keys(unconfirmed.context.sanitized_brief).sort()).toEqual(["category", "fragile_details", "name"]);
  });

  it("normalises reference paths to forward slashes and writes the fragile details text", () => {
    const result = buildRoundContext(baseInput());
    expect(result).toMatchObject({ ok: true, context: { reference_files: ["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.jpg"], fragile_details_text: "khóa, quai", category: "bag" } });
    const noFragile = buildRoundContext({ ...baseInput(), brief: { ...baseInput().brief, fragile_details: { value: [] } } });
    expect(noFragile).toMatchObject({ context: { fragile_details_text: "không có" } });
  });

  it("refuses a brief without reference files or a category, with a Vietnamese message", () => {
    const noRefs = baseInput();
    delete noRefs.brief.reference_files;
    expect(buildRoundContext(noRefs)).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("reference_files") } });
    const noCategory = { ...baseInput(), brief: { ...baseInput().brief, category: undefined }, sku_row: { category: "", scene_ids: "[]" } };
    expect(buildRoundContext(noCategory)).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("category") } });
  });

  it("falls back to the skus row category when the brief has none", () => {
    const input = { ...baseInput(), brief: { ...baseInput().brief, category: undefined }, sku_row: { category: " shoes ", scene_ids: "[]" } };
    expect(buildRoundContext(input)).toMatchObject({ ok: true, context: { category: "shoes" } });
  });

  it("recent scenes: the latest SKUs of the same category, newest first, capped by the window", () => {
    const skus = [
      { sku: "A0123", category: "bag", scene_ids: '["own"]', created_at: "2026-01-09T00:00:00Z" },
      { sku: "B1", category: "bag", scene_ids: '["s_old"]', created_at: "2026-01-01T00:00:00Z" },
      { sku: "B2", category: "bag", scene_ids: '["s_new"]', created_at: "2026-01-05T00:00:00Z" },
      { sku: "B3", category: "shoes", scene_ids: '["s_other"]', created_at: "2026-01-06T00:00:00Z" },
      { sku: "B4", category: "bag", scene_ids: "[]", created_at: "2026-01-07T00:00:00Z" },
    ];
    const result = buildRoundContext({ ...baseInput(), skus, recent_scene_window: 1 });
    expect(result).toMatchObject({ ok: true, context: { recent_scene_ids: ["s_new"] } });
    const wide = buildRoundContext({ ...baseInput(), skus, recent_scene_window: 10 });
    expect(wide).toMatchObject({ context: { recent_scene_ids: ["s_new", "s_old"] } });
  });

  it("a later round that redoes the whole set also avoids the scenes this SKU already used", () => {
    const skuRow = { category: "bag", scene_ids: '["own1","own2"]' };
    expect(buildRoundContext({ ...baseInput(), round: 2, keep: [], sku_row: skuRow })).toMatchObject({ context: { recent_scene_ids: ["own1", "own2"] } });
    expect(buildRoundContext({ ...baseInput(), round: 2, keep: [1, 3], sku_row: skuRow })).toMatchObject({ context: { recent_scene_ids: [] } });
    expect(buildRoundContext({ ...baseInput(), round: 1, keep: [], sku_row: skuRow })).toMatchObject({ context: { recent_scene_ids: [] } });
  });

  it("scenes are normalised for the picker and the pick body is built (seed per SKU and round)", () => {
    const result = buildRoundContext({ ...baseInput(), round: 2 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.context.scenes_for_pick[0]).toEqual({ scene_id: "s1", categories: '["bag","all"]', uses: 2, wins: 0, active: true, last_used_at: null });
      expect(result.context.pick_scenes_body).toMatchObject({ category: "bag", n: 5, explore_ratio: 0.3, seed: "A0123-r2" });
    }
  });

  it("stops when no scene is active", () => {
    const input = { ...baseInput(), scenes: [{ scene_id: "s1", categories: "all", active: false }] };
    expect(buildRoundContext(input)).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("bối cảnh") } });
  });
});

describe("matchRoundFiles", () => {
  const files = { sku: "A0123", round: 2, images_per_set: 3, reference_files: ["01_analysis/reference/ref_1.jpg"] };

  it("takes new images from the Flow result and kept images from the previous round, in image order", () => {
    const result = matchRoundFiles({
      ...files,
      generated_by_shot: { "2": "02_images\\round_2\\image_S2.jpg" },
      kept_files: ["02_images/round_2/image_S1.png", "02_images/round_2/image_3.jpg"],
    });
    expect(result).toEqual({
      ok: true,
      ordered_round_files: ["02_images/round_2/image_S1.png", "02_images/round_2/image_S2.jpg", "02_images/round_2/image_3.jpg"],
      all_image_paths: ["01_analysis/reference/ref_1.jpg", "02_images/round_2/image_S1.png", "02_images/round_2/image_S2.jpg", "02_images/round_2/image_3.jpg"],
      max_total_bytes: SCORING_MAX_IMAGE_BYTES,
    });
  });

  it("does not mistake image_S10 for image_S1", () => {
    const result = matchRoundFiles({ ...files, images_per_set: 1, generated_by_shot: {}, kept_files: ["02_images/round_2/image_S10.jpg", "02_images/round_2/image_S1.jpg"] });
    expect(result).toMatchObject({ ok: true, ordered_round_files: ["02_images/round_2/image_S1.jpg"] });
  });

  it("names the missing image number", () => {
    expect(matchRoundFiles({ ...files, generated_by_shot: { "1": "a.jpg" }, kept_files: [] })).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("số 2") } });
  });
});

describe("buildRoundContext product colours for the scorer", () => {
  it("product_colors_text lists every colour of the brief so the scorer accepts each variant", () => {
    const input = baseInput();
    const result = buildRoundContext({ ...input, brief: { ...input.brief, colors: { value: ["đen", "trắng", "hồng"], source: "ai" } } });
    expect(result).toMatchObject({ ok: true, context: { product_colors_text: "đen, trắng, hồng" } });
  });

  it("says the colours are not listed when the brief has none", () => {
    const input = baseInput();
    const brief = { ...input.brief } as Record<string, unknown>;
    delete brief.colors;
    expect(buildRoundContext({ ...input, brief })).toMatchObject({ ok: true, context: { product_colors_text: "not listed" } });
  });
});

