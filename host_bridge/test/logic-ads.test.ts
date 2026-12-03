import { describe, expect, it } from "vitest";
import { adNames, checkBudget } from "../src/logic/ads.js";

/** ADS-1, AD-1 (P6 Task 7): names of the camp, ad set, ad and message template; the daily budget under the cap. */
const base = { sku: "h0382", page_code: "STEELMAN", now: "2026-12-03T10:00:00+07:00", video_file: "video/01.mp4" };

describe("adNames (AD-1)", () => {
  it("names the camp SKU | PAGE | Mess and the ad set and ad SKU | PAGE | DDMMYY | video stem; the template is the SKU", () => {
    expect(adNames(base)).toEqual({
      ok: true,
      campaign: "H0382 | STEELMAN | Mess",
      adset: "H0382 | STEELMAN | 031226 | 01",
      ad: "H0382 | STEELMAN | 031226 | 01",
      message_template: "H0382",
    });
  });

  it("takes DDMMYY in +07:00: 17:30 UTC on 2/12 is already 3/12 in Phnom Penh", () => {
    expect(adNames({ ...base, now: "2026-12-02T17:30:00Z" })).toMatchObject({ adset: "H0382 | STEELMAN | 031226 | 01" });
    expect(adNames({ ...base, now: "2026-12-02T16:59:00Z" })).toMatchObject({ adset: "H0382 | STEELMAN | 021226 | 01" });
  });

  it("keeps only the file name without its extension, whatever the folder or case", () => {
    expect(adNames({ ...base, video_file: "video\\GF393_05.MOV" })).toMatchObject({ ad: "H0382 | STEELMAN | 031226 | GF393_05" });
    expect(adNames({ ...base, video_file: "clip.final.mp4" })).toMatchObject({ ad: "H0382 | STEELMAN | 031226 | clip.final" });
  });

  it("refuses a missing page code, a missing video, a bad SKU or time, and a '|' that would break the name", () => {
    expect(adNames({ ...base, page_code: " " })).toMatchObject({ ok: false, error: { code: "ADS_PAGE_CODE_MISSING" } });
    expect(adNames({ ...base, page_code: "A|B" })).toMatchObject({ ok: false, error: { code: "ADS_NAME_PART_INVALID" } });
    expect(adNames({ ...base, video_file: "" })).toMatchObject({ ok: false, error: { code: "ADS_VIDEO_MISSING" } });
    expect(adNames({ ...base, video_file: "video/.mp4" })).toMatchObject({ ok: false, error: { code: "ADS_VIDEO_MISSING" } });
    expect(adNames({ ...base, video_file: "video/a|b.mp4" })).toMatchObject({ ok: false, error: { code: "ADS_NAME_PART_INVALID" } });
    expect(adNames({ ...base, sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(adNames({ ...base, now: "hôm nay" })).toMatchObject({ ok: false, error: { code: "ADS_TIME_INVALID" } });
  });
});

describe("checkBudget (ADS-1)", () => {
  it("passes a whole VND budget at or under the cap, as is (VND has no minor unit, no factor)", () => {
    expect(checkBudget({ budget_vnd: "222222", cap_vnd: "300000" })).toEqual({ ok: true, budget_vnd: 222222, cap_vnd: 300000 });
    expect(checkBudget({ budget_vnd: 300000, cap_vnd: 300000 })).toEqual({ ok: true, budget_vnd: 300000, cap_vnd: 300000 });
  });

  it("refuses a budget over the cap, an empty cap and numbers that are not whole positive VND", () => {
    expect(checkBudget({ budget_vnd: 300001, cap_vnd: 300000 })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_OVER_CAP" } });
    expect(checkBudget({ budget_vnd: 222222, cap_vnd: "" })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING" } });
    expect(checkBudget({ budget_vnd: 222222, cap_vnd: null })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING" } });
    for (const budget_vnd of ["", "abc", 0, -5, 1.5, "222.222", "1e6"]) {
      expect(checkBudget({ budget_vnd, cap_vnd: 300000 })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_INVALID" } });
    }
    expect(checkBudget({ budget_vnd: 1000, cap_vnd: "x" })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_INVALID" } });
    const over = checkBudget({ budget_vnd: 300001, cap_vnd: 300000 });
    expect(over.ok === false && over.error.message_vi).toMatch(/300\.001/);
  });
});
