import { describe, expect, it } from "vitest";
import { adNames, adPlan, checkBudget } from "../src/logic/ads.js";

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

describe("adPlan (ADS-1, P6 Task 8)", () => {
  const plan = {
    sku: "H0382",
    page: { page_code: "STEELMAN", facebook_page_id: "1001", ad_account_id: "2002" },
    post_id: "122136280593468083",
    video_file: "video/01.mp4",
    now: "2026-12-03T10:00:00+07:00",
    brief: { age_min: 20, age_max: 45, gender: "male" },
    settings: { age_min_default: "18", age_max_default: "40", budget_vnd_default: "222222", budget_vnd_cap: "300000" },
    template_id: "777",
  };
  const ok = (result: ReturnType<typeof adPlan>) => {
    if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
    return result;
  };

  it("builds one camp, one ad set, one creative from the posted post and one ad, all ACTIVE, no start_time", () => {
    const out = ok(adPlan(plan));
    expect(out.ad_account).toBe("act_2002");
    expect(out.names).toMatchObject({ campaign: "H0382 | STEELMAN | Mess", adset: "H0382 | STEELMAN | 031226 | 01", message_template: "H0382" });
    expect(out.campaign).toEqual({
      name: "H0382 | STEELMAN | Mess",
      objective: "OUTCOME_ENGAGEMENT",
      buying_type: "AUCTION",
      status: "ACTIVE",
      special_ad_categories: [],
      is_adset_budget_sharing_enabled: false,
    });
    expect(out.adset).toEqual({
      name: "H0382 | STEELMAN | 031226 | 01",
      status: "ACTIVE",
      destination_type: "MESSENGER",
      optimization_goal: "CONVERSATIONS",
      billing_event: "IMPRESSIONS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      promoted_object: { page_id: "1001" },
      daily_budget: 222222,
      targeting: {
        geo_locations: { countries: ["KH"], location_types: ["home", "recent"] },
        age_min: 18,
        age_max: 40,
        brand_safety_content_filter_levels: ["FACEBOOK_RELAXED"],
        targeting_automation: { advantage_audience: 0 },
        publisher_platforms: ["facebook"],
        device_platforms: ["mobile"],
        facebook_positions: ["feed", "facebook_reels", "instream_video", "facebook_reels_overlay"],
      },
    });
    expect("start_time" in out.adset).toBe(false);
    expect(out.creative).toMatchObject({
      name: "H0382 | STEELMAN | 031226 | 01",
      object_story_id: "1001_122136280593468083",
      call_to_action: { type: "MESSAGE_PAGE", value: { app_destination: "MESSENGER" } },
      contextual_multi_ads: { enroll_status: "OPT_OUT" },
    });
    expect(out.ad).toEqual({ name: "H0382 | STEELMAN | 031226 | 01", status: "ACTIVE" });
  });

  it("greets in Khmer with the full name, asks exactly the SKU, never lets Meta AI write questions, and names the template", () => {
    const welcome = JSON.parse(ok(adPlan(plan)).creative.page_welcome_message);
    expect(welcome).toMatchObject({ type: "VISUAL_EDITOR", landing_screen_type: "welcome_message", media_type: "text", template_id: "777" });
    expect(welcome.text_format.message.text).toBe("សួស្តីបងៗ {{user_full_name}}!");
    expect(welcome.text_format.message.ice_breakers).toEqual([{ title: "H0382", response: null }]);
    expect(welcome.text_format.ai_generated_icebreaker_toggle_enabled).toBe(false);
    const female = JSON.parse(ok(adPlan({ ...plan, brief: { gender: "female" } })).creative.page_welcome_message);
    expect(female.text_format.message.text).toBe("សួស្តីបងស្រី {{user_full_name}}!");
    expect("template_id" in JSON.parse(ok(adPlan({ ...plan, template_id: null })).creative.page_welcome_message)).toBe(false);
  });

  it("builds the saved message template named SKU: the Khmer greeting and exactly one question, the SKU (M2, Task 10)", () => {
    expect(ok(adPlan(plan)).message_template).toEqual({
      name: "H0382",
      eligible_platforms: ["messenger"],
      welcome_message_flow: [{ message: { text: "សួស្តីបងៗ {{user_full_name}}!", quick_replies: [{ content_type: "text", title: "H0382", payload: "H0382" }] } }],
    });
    const female = ok(adPlan({ ...plan, brief: { gender: "female" } })).message_template;
    expect(female.welcome_message_flow[0]?.message.text).toBe("សួស្តីបងស្រី {{user_full_name}}!");
  });

  it("opts out of every video and general Advantage+ creative enhancement", () => {
    const features = ok(adPlan(plan)).creative.degrees_of_freedom_spec.creative_features_spec;
    expect(Object.keys(features).length).toBeGreaterThan(10);
    for (const value of Object.values(features)) expect(value).toEqual({ enroll_status: "OPT_OUT" });
    expect(features).toHaveProperty("video_auto_crop");
    expect(features).not.toHaveProperty("image_touchups");
  });

  it("targets the settings ages and every gender, never the brief: the brief is the product's user, guessed by AI (H0807 kids watch 13-14, Bắp Đại Ca 2026-12-04)", () => {
    for (const brief of [{}, { age_min: 13, age_max: 14, gender: "all" }, { age_min: 20, age_max: 45, gender: "male" }, { gender: "female" }]) {
      const targeting = ok(adPlan({ ...plan, brief })).adset.targeting;
      expect(targeting).toMatchObject({ age_min: 18, age_max: 40 });
      expect(targeting).not.toHaveProperty("genders");
    }
    expect(ok(adPlan({ ...plan, settings: { ...plan.settings, age_max_default: "45" } })).adset.targeting).toMatchObject({ age_min: 18, age_max: 45 });
  });

  it("targets ad_age_min, ad_age_max, ad_gender of product_info first, each falling back to the settings (INT-3)", () => {
    const both = ok(adPlan({ ...plan, brief: { age_min: 13, age_max: 14, ad_age_min: 25, ad_age_max: 35, ad_gender: "female" } })).adset.targeting;
    expect(both).toMatchObject({ age_min: 25, age_max: 35, genders: [2] });
    expect(ok(adPlan({ ...plan, brief: { ad_age_min: 30 } })).adset.targeting).toMatchObject({ age_min: 30, age_max: 40 });
    expect(ok(adPlan({ ...plan, brief: { ad_gender: "male" } })).adset.targeting).toMatchObject({ genders: [1] });
    expect(ok(adPlan({ ...plan, brief: { ad_gender: "all" } })).adset.targeting).not.toHaveProperty("genders");
    // ad_gender female also greets "bang srey"; a brief gender alone never targets.
    expect(ok(adPlan({ ...plan, brief: { ad_gender: "female" } })).message_template.welcome_message_flow[0]?.message.text).toBe("សួស្តីបងស្រី {{user_full_name}}!");
    expect(adPlan({ ...plan, brief: { ad_age_min: 41 } })).toMatchObject({ ok: false, error: { code: "ADS_AGE_INVALID" } });
    expect(adPlan({ ...plan, brief: { ad_gender: "robot" } })).toMatchObject({ ok: false, error: { code: "ADS_GENDER_INVALID" } });
  });

  it("accepts a post id already written as PAGEID_POSTID of the same page only", () => {
    expect(ok(adPlan({ ...plan, post_id: "1001_555" })).creative.object_story_id).toBe("1001_555");
    expect(adPlan({ ...plan, post_id: "9999_555" })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
    expect(adPlan({ ...plan, post_id: "" })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
    expect(adPlan({ ...plan, post_id: "abc" })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
  });

  it("plans with the video id only when the post id is not known yet: no story id, the lookup names that video (Q2, Task 11)", () => {
    const out = ok(adPlan({ ...plan, post_id: "", video_id: " 2202886183639873 " }));
    expect(out.creative.object_story_id).toBeNull();
    expect(out.post_lookup).toEqual({ video_id: "2202886183639873" });
    expect(ok(adPlan({ ...plan, post_id: undefined, video_id: "2202886183639873" })).post_lookup).toEqual({ video_id: "2202886183639873" });
    expect(ok(adPlan(plan)).post_lookup).toBeNull();
    // Every check still runs first, so an empty or exceeded cap stops before the lookup (a Meta call).
    expect(adPlan({ ...plan, post_id: "", video_id: "2202886183639873", settings: { ...plan.settings, budget_vnd_cap: "" } })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING" } });
    expect(adPlan({ ...plan, post_id: "", video_id: "2202886183639873", settings: { ...plan.settings, budget_vnd_cap: "100000" } })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_OVER_CAP" } });
  });

  it("a dry run of a post that was only dry-run plans on the DRY_RUN marker; a real run refuses it (P6 Task 12)", () => {
    const dry = ok(adPlan({ ...plan, post_id: "DRY_RUN", dry_run: true }));
    expect(dry.creative.object_story_id).toBe("1001_DRY_RUN");
    expect(dry.post_lookup).toBeNull();
    expect(adPlan({ ...plan, post_id: "DRY_RUN", dry_run: false })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
    expect(adPlan({ ...plan, post_id: "DRY_RUN" })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
    expect(adPlan({ ...plan, post_id: "", video_id: "DRY_RUN", dry_run: true })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
  });

  it("refuses a post id and a video id together, a video id that is not digits, and neither of them", () => {
    expect(adPlan({ ...plan, video_id: "2202886183639873" })).toMatchObject({ ok: false, error: { code: "ADS_POST_REF_AMBIGUOUS" } });
    for (const video_id of ["1001_2", "abc", " "]) expect(adPlan({ ...plan, post_id: "", video_id })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
    expect(adPlan({ ...plan, post_id: null, video_id: null })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_INVALID" } });
  });

  it("refuses a missing ad account or page id, an age outside 18-65 or reversed, and passes budget and name errors through", () => {
    expect(adPlan({ ...plan, page: { ...plan.page, ad_account_id: "" } })).toMatchObject({ ok: false, error: { code: "ADS_AD_ACCOUNT_MISSING" } });
    expect(adPlan({ ...plan, page: { ...plan.page, facebook_page_id: " " } })).toMatchObject({ ok: false, error: { code: "ADS_PAGE_ID_MISSING" } });
    expect(ok(adPlan({ ...plan, page: { ...plan.page, ad_account_id: "act_2002" } })).ad_account).toBe("act_2002");
    for (const ages of [{ age_min_default: "17" }, { age_max_default: "66" }, { age_min_default: "40", age_max_default: "30" }, { age_min_default: "x" }, { age_min_default: "" }]) {
      expect(adPlan({ ...plan, settings: { ...plan.settings, ...ages } })).toMatchObject({ ok: false, error: { code: "ADS_AGE_INVALID" } });
    }
    // An unknown brief gender only means the default greeting: it never targets.
    expect(ok(adPlan({ ...plan, brief: { gender: "robot" } })).message_template.welcome_message_flow[0]?.message.text).toBe("សួស្តីបងៗ {{user_full_name}}!");
    expect(adPlan({ ...plan, settings: { ...plan.settings, budget_vnd_cap: "" } })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING" } });
    expect(adPlan({ ...plan, video_file: "" })).toMatchObject({ ok: false, error: { code: "ADS_VIDEO_MISSING" } });
  });
});
