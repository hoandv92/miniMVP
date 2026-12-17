import { describe, expect, it } from "vitest";
import { checkIntakeInput, checkRoundInput, DEFAULT_SKU_PATTERN_SOURCE, sceneCategories } from "../src/logic/inputs.js";

const settings = (extra: Record<string, unknown> = {}) => ({
  telegram_chat_id: "77",
  gemini_model_text: "gemini-3.5-flash",
  gemini_model_vision: "gemini-3.5-flash",
  flow_model: "Nano Banana 2.1",
  ...extra,
});

describe("sceneCategories", () => {
  it("reads the categories column of the scenes CSV (quoted fields, BOM, semicolons), without `all`", () => {
    const csv = '﻿scene_id,description_vi,description_en,categories,active\r\nk1,"Bếp, nắng",Kitchen,kitchen;home_living,true\r\nk2,x,y,"bag;all",true\r\n\r\nk3,x,y,all,false\r\n';
    expect(sceneCategories(csv)).toEqual(["kitchen", "home_living", "bag"]);
  });
  it("an empty or header-only file has no categories", () => {
    expect(sceneCategories("")).toEqual([]);
    expect(sceneCategories("scene_id,description_vi,description_en,categories,active\n")).toEqual([]);
  });
});

describe("checkIntakeInput", () => {
  const base = () => ({
    sku: " gm300 ",
    retry: false,
    settings: settings(),
    sku_row_exists: false,
    fanpages_json_text: JSON.stringify({ _note: "x", koko: {}, lala: {} }),
    scenes_csv_text: "scene_id,description_vi,description_en,categories,active\nk1,a,b,kitchen,true\n",
  });

  it("reads a good input: upper-cased SKU, fanpage keys without notes, categories, chat and vision model", () => {
    expect(checkIntakeInput(base())).toEqual({
      ok: true,
      config: {
        sku: "GM300",
        is_retry: false,
        has_existing_row: false,
        reuse_existing_sku: false,
        sku_pattern: DEFAULT_SKU_PATTERN_SOURCE,
        chat_id: "77",
        vision_model: "gemini-3.5-flash",
        fanpage_keys: ["koko", "lala"],
        categories: ["kitchen"],
      },
    });
  });

  it("refuses a SKU that does not match the pattern, without a SKU tag (nothing to block yet)", () => {
    const result = checkIntakeInput({ ...base(), sku: "x" });
    expect(result).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining('SKU "X" không khớp mẫu') } });
    if (!result.ok) expect(result.error.message_vi).not.toContain("[sku=");
  });

  it("a SKU already in the table is refused unless it is a retry, and then it is reused; the refusal has no tag so no row is overwritten", () => {
    const refused = checkIntakeInput({ ...base(), sku_row_exists: true });
    expect(refused).toMatchObject({ ok: false, error: { message_vi: "SKU GM300 đã có trong bảng skus, không nhập lại." } });
    expect(checkIntakeInput({ ...base(), sku_row_exists: true, retry: true })).toMatchObject({ ok: true, config: { is_retry: true, has_existing_row: true, reuse_existing_sku: true } });
    expect(checkIntakeInput({ ...base(), sku_row_exists: false, retry: true })).toMatchObject({ config: { reuse_existing_sku: false } });
  });

  it("missing chat id or vision model are tagged errors; the pattern comes from settings", () => {
    expect(checkIntakeInput({ ...base(), settings: settings({ telegram_chat_id: " " }) })).toMatchObject({ error: { message_vi: expect.stringContaining("[sku=GM300] Thiếu settings.telegram_chat_id") } });
    expect(checkIntakeInput({ ...base(), settings: settings({ gemini_model_vision: "" }) })).toMatchObject({ error: { message_vi: expect.stringContaining("[sku=GM300] Thiếu settings.gemini_model_vision") } });
    expect(checkIntakeInput({ ...base(), sku: "gm300", settings: settings({ sku_pattern: "^Z" }) })).toMatchObject({ ok: false });
  });

  it("a fanpages file that is not JSON is a tagged error", () => {
    expect(checkIntakeInput({ ...base(), fanpages_json_text: "{oops" })).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("[sku=GM300]") } });
  });
});

describe("checkRoundInput", () => {
  const base = () => ({ sku: "a0123", round: 1, settings: settings(), sku_row_exists: true });

  it("reads settings.scale_anchor into the round config: off only when it says off, otherwise on", () => {
    for (const [raw, mode] of [[undefined, "on"], ["on", "on"], [" OFF ", "off"], ["maybe", "on"]] as const) {
      const result = checkRoundInput({ ...base(), settings: settings(raw === undefined ? {} : { scale_anchor: raw }) });
      expect(result).toMatchObject({ ok: true, config: { scale_anchor: mode } });
    }
  });

  it("reads defaults for a first round: every image, nothing kept, Flow and scene settings with their defaults", () => {
    expect(checkRoundInput(base())).toEqual({
      ok: true,
      config: {
        sku: "A0123",
        sku_pattern: DEFAULT_SKU_PATTERN_SOURCE,
        round: 1,
        has_prev_round: false,
        prev_round: 1,
        images_per_set: 6,
        shots_to_make: [1, 2, 3, 4, 5, 6],
        keep: [],
        feedback_text: "",
        text_model: "gemini-3.5-flash",
        vision_model: "gemini-3.5-flash",
        flow_mode: "agent",
        flow_model: "Nano Banana 2.1",
        flow_send_interval_ms: 6000,
        flow_project_switch_rest_ms: 60000,
        flow_restart_browser_on_project_switch: true,
        flow_agent_batch_size: 3,
        explore_ratio: 0.3,
        scale_anchor: "on",
        recent_scene_window: 10,
      },
    });
  });

  it("a redo round makes only the named images (unique, in range, sorted) and keeps the rest", () => {
    const result = checkRoundInput({ ...base(), round: 2, redo_images: [4, "2", 2, 9, 0], feedback: " nền rối " });
    expect(result).toMatchObject({ ok: true, config: { round: 2, has_prev_round: true, prev_round: 1, shots_to_make: [2, 4], keep: [1, 3, 5, 6], feedback_text: "nền rối" } });
    expect(checkRoundInput({ ...base(), round: 2, redo_images: [] })).toMatchObject({ config: { shots_to_make: [1, 2, 3, 4, 5, 6], keep: [] } });
    expect(checkRoundInput({ ...base(), round: 1, redo_images: [2] })).toMatchObject({ config: { keep: [] } });
    expect(checkRoundInput({ ...base(), round: 2, redo_images: [9, 0] })).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("redo_images") } });
  });

  it("refuses bad rounds, unknown SKU rows, missing models and a bad flow mode, each tagged", () => {
    expect(checkRoundInput({ ...base(), round: 21 })).toMatchObject({ error: { message_vi: expect.stringContaining("[sku=A0123] Số vòng ảnh") } });
    expect(checkRoundInput({ ...base(), round: "x" })).toMatchObject({ ok: false });
    expect(checkRoundInput({ ...base(), sku_row_exists: false })).toMatchObject({ error: { message_vi: expect.stringContaining("Không thấy SKU A0123") } });
    expect(checkRoundInput({ ...base(), settings: settings({ gemini_model_text: "" }) })).toMatchObject({ error: { message_vi: expect.stringContaining("settings.gemini_model_text") } });
    expect(checkRoundInput({ ...base(), settings: settings({ flow_mode: "turbo" }) })).toMatchObject({ error: { message_vi: expect.stringContaining('settings.flow_mode="turbo"') } });
  });

  it("agent mode needs a Flow model, direct mode does not", () => {
    expect(checkRoundInput({ ...base(), settings: settings({ flow_model: "" }) })).toMatchObject({ error: { message_vi: expect.stringContaining("settings.flow_model") } });
    expect(checkRoundInput({ ...base(), settings: settings({ flow_model: "", flow_mode: "direct" }) })).toMatchObject({ ok: true, config: { flow_mode: "direct", flow_model: "" } });
  });

  it("numeric and boolean settings fall back to their defaults when blank or not numbers", () => {
    const result = checkRoundInput({ ...base(), settings: settings({ flow_send_interval_ms: "abc", flow_project_switch_rest_ms: "0", flow_restart_browser_on_project_switch: "FALSE", flow_agent_batch_size: " ", explore_ratio: "0.5", recent_scene_window: "0" }) });
    expect(result).toMatchObject({ ok: true, config: { flow_send_interval_ms: 6000, flow_project_switch_rest_ms: 0, flow_restart_browser_on_project_switch: false, flow_agent_batch_size: 3, explore_ratio: 0.5, recent_scene_window: 1 } });
  });

  it("images_per_set outside 1..20 is refused", () => {
    expect(checkRoundInput({ ...base(), settings: settings({ images_per_set: 30 }) })).toMatchObject({ ok: false, error: { message_vi: expect.stringContaining("settings.images_per_set") } });
  });
});
