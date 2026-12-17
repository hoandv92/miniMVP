import { describe, expect, it } from "vitest";
import { DEFAULT_SMALL_FLOW_MODEL, pickFlowModels } from "../src/logic/flow-models.js";

const MAIN = "Nano Banana 3";
const SMALL = "Nano Banana 2.1";
const settings = (extra: Record<string, unknown> = {}) => ({ flow_model: MAIN, flow_model_small: SMALL, ...extra });
const sensitive = (value: boolean | undefined) => (value === undefined ? {} : { size_sensitive: { value, source: "ai" } });

describe("pickFlowModels (FMS-2)", () => {
  it("a size-sensitive SKU starts on the small-product model and falls back to the main one", () => {
    expect(pickFlowModels({ settings: settings(), brief: sensitive(true) })).toEqual({ ok: true, model: SMALL, fallback_model: MAIN });
  });

  it("any other SKU starts on the main model and falls back to the small-product one", () => {
    expect(pickFlowModels({ settings: settings(), brief: sensitive(false) })).toEqual({ ok: true, model: MAIN, fallback_model: SMALL });
  });

  it("an older brief without the flag counts as not sensitive; a bare boolean value works too", () => {
    expect(pickFlowModels({ settings: settings(), brief: {} })).toMatchObject({ ok: true, model: MAIN });
    expect(pickFlowModels({ settings: settings(), brief: { size_sensitive: true } })).toMatchObject({ ok: true, model: SMALL });
  });

  it("without settings.flow_model_small the default small model is used", () => {
    expect(DEFAULT_SMALL_FLOW_MODEL).toBe("Nano Banana 2.1");
    expect(pickFlowModels({ settings: { flow_model: MAIN }, brief: sensitive(true) })).toEqual({ ok: true, model: DEFAULT_SMALL_FLOW_MODEL, fallback_model: MAIN });
  });

  it("two equal models (any case or spacing) leave a single model and no fallback", () => {
    expect(pickFlowModels({ settings: settings({ flow_model_small: " nano banana 3 " }), brief: sensitive(true) })).toEqual({ ok: true, model: MAIN });
    expect(pickFlowModels({ settings: settings({ flow_model_small: MAIN }), brief: sensitive(false) })).toEqual({ ok: true, model: MAIN });
  });

  it("a missing main model is an error in Vietnamese that names the setting", () => {
    const result = pickFlowModels({ settings: { flow_model_small: SMALL }, brief: sensitive(false) });
    expect(result).toMatchObject({ ok: false, error: { code: "FLOW_MODEL_MISSING" } });
    expect((result as { error: { message_vi: string } }).error.message_vi).toMatch(/settings\.flow_model/);
  });
});
