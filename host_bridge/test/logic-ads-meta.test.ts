import { describe, expect, it } from "vitest";
import { adDryRunFile, adMetaReply, adsFinish, MAX_LOOKUP_PAGES, POST_CHECK_MAX_ATTEMPTS, POST_CHECK_WAIT_SECONDS } from "../src/logic/ads-meta.js";
import { adPlan } from "../src/logic/ads.js";

/** meta_ads (ADS-1, P6 Task 10): the Meta replies of the camp steps, read here; the workflow only relays them. */
const ok = (body: Record<string, unknown>) => ({ statusCode: 200, body });
const metaError = (code: number, message: string, subcode: number | null = null) => ({ statusCode: 400, body: { error: { code, error_subcode: subcode, type: "OAuthException", message } } });

describe("adMetaReply post_check (M4: the same post, wait then block)", () => {
  const check = (attempt: number, relay: unknown, stage = "meta") => adMetaReply({ op: "post_check", attempt, stage, relay: relay as never });

  it("goes on when the post is there and eligible for promotion", () => {
    expect(check(1, ok({ id: "1001_77", is_eligible_for_promotion: true }))).toEqual({ ok: true, op: "post_check", next: "go", attempt: 1, message_vi: "Bài 1001_77 còn trên trang và quảng cáo được." });
    expect(check(3, ok({ id: "1001_77", is_eligible_for_promotion: true, promotable_id: "1001_77" }))).toMatchObject({ next: "go" });
  });

  it("waits and checks the same post again while it is not eligible, gone for now, or unreadable", () => {
    for (const relay of [ok({ id: "1001_77", is_eligible_for_promotion: false }), metaError(100, "Object does not exist", 33), { statusCode: null, body: null, error: { message: "ECONNRESET" } }, ok({ id: "1001_77" })]) {
      const out = check(1, relay);
      expect(out).toMatchObject({ ok: true, next: "wait", attempt: 2, wait_seconds: POST_CHECK_WAIT_SECONDS });
    }
    expect(check(1, { statusCode: 400, body: { error: { code: 190, message: "bad token" } } }, "page_token")).toMatchObject({ next: "wait" });
  });

  it("blocks after the last attempt with the last reason, and never names another post", () => {
    const out = check(POST_CHECK_MAX_ATTEMPTS, ok({ id: "1001_77", is_eligible_for_promotion: false }));
    expect(out).toMatchObject({ ok: false, error: { code: "ADS_POST_NOT_PROMOTABLE" } });
    expect(out.ok === false && out.error.message_vi).toMatch(/chưa quảng cáo được/);
    expect(out.ok === false && out.error.action_vi).toMatch(/không tự chọn bài khác/);
    const gone = check(POST_CHECK_MAX_ATTEMPTS, metaError(100, "Unsupported get request", 33));
    expect(gone.ok === false && gone.error.message_vi).toMatch(/#100\/33: Unsupported get request/);
  });

  it("blocks at once when Meta promotes the post through another id, or when the sub-workflow refused the request", () => {
    expect(check(1, ok({ id: "1001_77", is_eligible_for_promotion: true, promotable_id: "1001_88" }))).toMatchObject({ ok: false, error: { code: "ADS_POST_PROMOTABLE_ID" } });
    expect(check(1, { statusCode: null, body: null, error: { message: "meta_page_post nhận thiếu hoặc sai post_id" } }, "input")).toMatchObject({ ok: false, error: { code: "ADS_META_INPUT" } });
    expect(adMetaReply({ op: "post_check", attempt: 0, stage: "meta", relay: null })).toMatchObject({ ok: false, error: { code: "ADS_META_REPLY_INVALID" } });
  });
});

describe("adMetaReply list (A1, M2: every page, then the exact-name lookup)", () => {
  const list = (relay: unknown, page = 0, found: unknown[] = [], stage = "meta") => adMetaReply({ op: "list", action: "campaign", page, found: found as never, stage, relay: relay as never });

  it("adds the items of this page to the ones read before and asks for the next page while Meta has one", () => {
    const first = list(ok({ data: [{ id: "c1", name: "A | B | Mess", effective_status: "ACTIVE", objective: "x" }, { name: "no id" }, "junk"], paging: { after: "QVFI", has_next: true } }));
    expect(first).toEqual({ ok: true, op: "list", next: "more", page: 1, after: "QVFI", found: [{ id: "c1", name: "A | B | Mess", effective_status: "ACTIVE" }] });
    const last = list(ok({ data: [{ id: "c2", name: "x" }] }), 1, [{ id: "c1", name: "A | B | Mess", effective_status: "ACTIVE" }]);
    expect(last).toEqual({ ok: true, op: "list", next: "done", page: 2, after: null, found: [{ id: "c1", name: "A | B | Mess", effective_status: "ACTIVE" }, { id: "c2", name: "x", effective_status: null }] });
    expect(list(ok({ data: [], paging: { after: "", has_next: true } }))).toMatchObject({ next: "done", after: null });
  });

  it("stops on an unreadable list or one longer than the page limit; nothing is created", () => {
    expect(list(metaError(200, "Permissions error"))).toMatchObject({ ok: false, error: { code: "ADS_LOOKUP_FAILED" } });
    expect(list({ statusCode: 200, body: null })).toMatchObject({ ok: false, error: { code: "ADS_LOOKUP_FAILED" } });
    expect(list(metaError(190, "x"), 0, [], "page_token")).toMatchObject({ ok: false, error: { code: "ADS_LOOKUP_FAILED" } });
    expect(list(ok({ data: [{ id: "c" }], paging: { after: "Q", has_next: true } }), MAX_LOOKUP_PAGES - 1)).toMatchObject({ ok: false, error: { code: "ADS_LOOKUP_TOO_MANY_PAGES" } });
  });
});

describe("adMetaReply create (write done with the id Meta gave)", () => {
  const create = (relay: unknown, stage = "meta", action = "campaign") => adMetaReply({ op: "create", action, stage, relay: relay as never });

  it("reads the id of a camp and the flow_id of a message template", () => {
    expect(create(ok({ id: "120200" }))).toEqual({ ok: true, op: "create", external_id: "120200" });
    expect(create(ok({ flow_id: "555" }), "meta", "message_template")).toEqual({ ok: true, op: "create", external_id: "555" });
  });

  it("tells a refusal from an unclear answer; /retry looks the name up before creating again", () => {
    const refused = create(metaError(100, "Invalid parameter", 1885183));
    expect(refused).toMatchObject({ ok: false, error: { code: "ADS_CREATE_REFUSED" } });
    expect(refused.ok === false && refused.error.message_vi).toMatch(/#100\/1885183: Invalid parameter/);
    for (const relay of [{ statusCode: null, body: null, error: { message: "timeout" } }, ok({ success: true })]) {
      const unclear = create(relay);
      expect(unclear).toMatchObject({ ok: false, error: { code: "ADS_CREATE_UNCLEAR" } });
      expect(unclear.ok === false && unclear.error.action_vi).toMatch(/tra tên/);
    }
    expect(create(metaError(190, "x"), "page_token", "message_template")).toMatchObject({ ok: false, error: { code: "ADS_PAGE_TOKEN_FAILED" } });
    expect(create({ statusCode: null, body: null, error: { message: "bad" } }, "input")).toMatchObject({ ok: false, error: { code: "ADS_META_INPUT" } });
  });

  it("refuses an unknown op", () => {
    expect(adMetaReply({ op: "delete" as never, stage: "meta", relay: ok({}) })).toMatchObject({ ok: false, error: { code: "ADS_META_OP_INVALID" } });
  });
});

describe("adMetaReply post_id (Q2: the post id of a video, read on the video; never guessed)", () => {
  const read = (relay: unknown, stage = "meta", page_id: string | null = "1001", video_id: string | null = "220") => adMetaReply({ op: "post_id", page_id, video_id, stage, relay: relay as never });

  it("takes the post id Meta gives for the video, bare or as PAGEID_POSTID of the same page", () => {
    expect(read(ok({ id: "220", post_id: "122136280593468083" }))).toEqual({ ok: true, op: "post_id", post_id: "1001_122136280593468083", source: "post_id", message_vi: "Video 220 thuộc bài 1001_122136280593468083 (trường post_id của video)." });
    expect(read(ok({ id: "220", post_id: "1001_555" }))).toMatchObject({ ok: true, post_id: "1001_555", source: "post_id" });
  });

  it("falls back on a permalink that names the post of this page; a Reel permalink is not a post id", () => {
    expect(read(ok({ id: "220", permalink_url: "https://www.facebook.com/1001/posts/777/" }))).toMatchObject({ ok: true, post_id: "1001_777", source: "permalink" });
    expect(read(ok({ id: "220", permalink_url: "/permalink.php?story_fbid=888&id=1001" }))).toMatchObject({ ok: true, post_id: "1001_888", source: "permalink" });
    const reel = read(ok({ id: "220", permalink_url: "/reel/220/" }));
    expect(reel).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_NOT_FOUND" } });
    expect(reel.ok === false && reel.error.message_vi).toMatch(/Reel/);
    expect(reel.ok === false && reel.error.action_vi).toMatch(/không đoán/);
    expect(read(ok({ id: "220" }))).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_NOT_FOUND" } });
    expect(read(ok({ id: "220", post_id: "abc" }))).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_NOT_FOUND" } });
  });

  it("never uses the video id as the post id, nor a post of another page", () => {
    for (const post_id of ["220", "1001_220"]) expect(read(ok({ id: "220", post_id }))).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_IS_VIDEO" } });
    expect(read(ok({ id: "220", post_id: "9999_555" }))).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_OTHER_PAGE" } });
  });

  it("stops on a refused or lost read (the field may not exist): nothing was created, /retry reads again", () => {
    const refused = read(metaError(100, "Tried accessing nonexisting field (post_id)"));
    expect(refused).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_LOOKUP_FAILED" } });
    expect(refused.ok === false && refused.error.message_vi).toMatch(/#100: Tried accessing nonexisting field \(post_id\)/);
    expect(read({ statusCode: null, body: null, error: { message: "timeout" } })).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_LOOKUP_FAILED" } });
    expect(read(metaError(190, "x"), "page_token")).toMatchObject({ ok: false, error: { code: "ADS_POST_ID_LOOKUP_FAILED" } });
    expect(read({ statusCode: null, body: null, error: { message: "sai video_id" } }, "input")).toMatchObject({ ok: false, error: { code: "ADS_META_INPUT" } });
    for (const [page, video] of [["", "220"], ["1001", "x"], [null, null]]) expect(read(ok({ post_id: "5" }), "meta", page, video)).toMatchObject({ ok: false, error: { code: "ADS_META_REPLY_INVALID" } });
  });
});

describe("adsFinish (ADS-1, Task 11: task ads done, SKU live on run 01, the notice)", () => {
  const names = { campaign: "H0382 | STEELMAN | Mess", adset: "H0382 | STEELMAN | 031226 | 01", ad: "H0382 | STEELMAN | 031226 | 01", message_template: "H0382" };
  const ids = { message_template: "55", campaign: "120200", adset: "120300", ad: "120400" };
  const base = { sku: "h0382", fanpage: "steelman", run: 1, dry_run: false, now: "2026-12-03T03:04:05Z", names, budget_vnd: 222222, ids, sku_row: { status: "launching", launched_at: null } };
  const done = (input: Parameters<typeof adsFinish>[0]) => {
    const out = adsFinish(input);
    if (!out.ok) throw new Error(out.error.code);
    return out;
  };

  it("closes task ads NN, puts the SKU live with launched_at on run 01 and tells the camp id, the ad set name and the budget", () => {
    const out = done(base);
    expect(out.task_change).toEqual({ type: "ads", run_no: 1, status: "done", step: "ad", last_error: "" });
    expect(out).toMatchObject({ update_sku: true, sku_status_before: "launching", sku_status: "live", launched_at: "2026-12-03T10:04:05+07:00" });
    expect(out.notice_vi.split("\n")[0]).toBe("✅ Đã tạo quảng cáo SKU H0382 trên steelman (lượt quảng cáo 01).");
    expect(out.notice_vi).toContain("Camp: H0382 | STEELMAN | Mess (mã 120200)");
    expect(out.notice_vi).toContain("Nhóm quảng cáo: H0382 | STEELMAN | 031226 | 01 (mã 120300)");
    expect(out.notice_vi).toContain("Quảng cáo: mã 120400");
    expect(out.notice_vi).toContain("Ngân sách: 222.222 ₫ mỗi ngày");
    expect(out.notice_vi).toContain("SKU H0382: live.");
    expect(done({ ...base, sku_row: { status: "scheduled", launched_at: "" } })).toMatchObject({ update_sku: true, sku_status: "live" });
  });

  it("keeps the first launched_at, never writes a SKU already live, and never takes a blocked, cancelled or judged SKU", () => {
    expect(done({ ...base, sku_row: { status: "launching", launched_at: "2026-12-01T00:05:00+07:00" } }).launched_at).toBe("2026-12-01T00:05:00+07:00");
    const live = done({ ...base, sku_row: { status: "live", launched_at: "2026-12-01T00:05:00+07:00" } });
    expect(live).toMatchObject({ update_sku: false, sku_status: "live" });
    for (const status of ["blocked", "cancelled", "win", "failed", "ready"]) {
      const out = done({ ...base, sku_row: { status, launched_at: null } });
      expect(out).toMatchObject({ update_sku: false, sku_status: status });
      expect(out.notice_vi).toContain(`⚠️ SKU H0382 đang ở ${status} nên không chuyển sang live`);
    }
    expect(done({ ...base, sku_row: null })).toMatchObject({ update_sku: false });
  });

  it("any real camp puts the SKU live, not only ads 01: the second fanpage's camp may run first (Bắp Đại Ca 2026-12-03)", () => {
    const out = done({ ...base, run: 2 });
    expect(out).toMatchObject({ update_sku: true, sku_status: "live", task_change: { run_no: 2, status: "done" } });
    expect(out.notice_vi).toContain("SKU H0382: live.");
    expect(done({ ...base, run: 3, sku_row: { status: "live", launched_at: "2026-12-02T09:00:00+07:00" } })).toMatchObject({ update_sku: false, sku_status: "live" });
  });

  it("a dry run starts with 🧪 CHẠY THỬ, names the file, closes the task and leaves the SKU as it is", () => {
    const dry = done({ ...base, dry_run: true, ids: { message_template: "DRY_RUN", campaign: "DRY_RUN", adset: "DRY_RUN", ad: "DRY_RUN" }, dry_run_path: "04_launch/dry_run_20261203_100405_ads_01.json" });
    expect(dry.notice_vi.startsWith("🧪 CHẠY THỬ")).toBe(true);
    expect(dry.notice_vi).toContain("H0382 | STEELMAN | Mess");
    expect(dry.notice_vi).toContain("H0382 | STEELMAN | 031226 | 01");
    expect(dry.notice_vi).toContain("222.222 ₫");
    expect(dry.notice_vi).toContain("04_launch/dry_run_20261203_100405_ads_01.json");
    expect(dry).toMatchObject({ update_sku: false, sku_status: "launching", task_change: { status: "done" } });
    expect(adsFinish({ ...base, dry_run: true, dry_run_path: "" })).toMatchObject({ ok: false, error: { code: "ADS_DRY_RUN_PATH_MISSING" } });
  });

  it("refuses a real run without the camp, ad set or ad id, and a bad SKU, run, time, budget or name", () => {
    for (const missing of ["campaign", "adset", "ad"]) {
      expect(adsFinish({ ...base, ids: { ...ids, [missing]: "" } })).toMatchObject({ ok: false, error: { code: "ADS_FINISH_IDS_MISSING" } });
      expect(adsFinish({ ...base, ids: { ...ids, [missing]: "DRY_RUN" } })).toMatchObject({ ok: false, error: { code: "ADS_FINISH_IDS_MISSING" } });
    }
    expect(adsFinish({ ...base, sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(adsFinish({ ...base, run: 0 })).toMatchObject({ ok: false, error: { code: "ADS_STEP_RUN_MISSING" } });
    expect(adsFinish({ ...base, now: "x" })).toMatchObject({ ok: false, error: { code: "ADS_TIME_INVALID" } });
    expect(adsFinish({ ...base, budget_vnd: 0 })).toMatchObject({ ok: false, error: { code: "ADS_BUDGET_INVALID" } });
    expect(adsFinish({ ...base, names: { ...names, adset: "" } })).toMatchObject({ ok: false, error: { code: "ADS_FINISH_NAMES_MISSING" } });
  });
});

describe("adDryRunFile (dry run: what a real run would send, nothing sent)", () => {
  const planResult = adPlan({
    sku: "H0382",
    page: { page_code: "STEELMAN", facebook_page_id: "1001", ad_account_id: "2002" },
    post_id: "122136280593468083",
    video_file: "video/01.mp4",
    now: "2026-12-03T10:00:00+07:00",
    settings: { age_min_default: "18", age_max_default: "40", budget_vnd_default: "222222", budget_vnd_cap: "300000" },
  });
  if (!planResult.ok) throw new Error("plan");
  const templateStep = { action: "message_template", key: "H0382:steelman:message_template", decision: "dry_run", name: "H0382", external_id: "DRY_RUN" };
  const steps = [
    templateStep,
    { action: "campaign", key: "H0382:steelman:campaign", decision: "skip", name: "H0382 | STEELMAN | Mess", external_id: "DRY_RUN" },
  ];
  const input = { sku: "h0382", fanpage: "steelman", run: 2, now: "2026-12-03T03:04:05Z", plan: planResult, steps };

  it("names the file 04_launch/dry_run_<YYYYMMDD_HHmmss>_ads_NN.json in +07:00", () => {
    const out = adDryRunFile(input);
    if (!out.ok) throw new Error(out.error.code);
    expect(out.path).toBe("04_launch/dry_run_20261203_100405_ads_02.json");
  });

  it("holds the template, the camp with their names, the requests a real run would send and the whole plan", () => {
    const out = adDryRunFile(input);
    if (!out.ok) throw new Error(out.error.code);
    const content = out.content as { steps: { action: string; name: string; request: unknown }[]; created_at: string; plan: unknown };
    expect(content).toMatchObject({ dry_run: true, sku: "H0382", fanpage: "steelman", run_no: 2, ad_account: "act_2002", page_id: "1001", object_story_id: "1001_122136280593468083", budget_vnd: 222222 });
    expect(content.created_at).toBe("2026-12-03T10:04:05+07:00");
    expect(content.steps.map((s) => s.action)).toEqual(["message_template", "campaign"]);
    expect(content.steps[0]).toMatchObject({ key: "H0382:steelman:message_template", decision: "dry_run", name: "H0382", request: { method: "POST", url: "https://graph.facebook.com/v27.0/1001/welcome_message_flows", body: planResult.message_template } });
    expect(content.steps[1]).toMatchObject({ name: "H0382 | STEELMAN | Mess", request: { method: "POST", url: "https://graph.facebook.com/v27.0/act_2002/campaigns", body: planResult.campaign } });
    expect(content.plan).toMatchObject({ campaign: planResult.campaign, adset: planResult.adset, creative: planResult.creative, ad: planResult.ad, message_template: planResult.message_template });
    expect(JSON.stringify(content)).not.toMatch(/access_token|OAuth /);
  });

  it("holds the ad set, the creative and the ad a real run would send, with the ids of the steps before (Task 11)", () => {
    const all = [
      templateStep,
      { action: "campaign", key: "H0382:steelman:campaign", decision: "skip", name: "H0382 | STEELMAN | Mess", external_id: "120200" },
      { action: "adset", key: "H0382:steelman:adset:02", decision: "dry_run", name: "H0382 | STEELMAN | 031226 | 01", external_id: "DRY_RUN" },
      { action: "ad", key: "H0382:steelman:ad:02", decision: "dry_run", name: "H0382 | STEELMAN | 031226 | 01", external_id: "DRY_RUN" },
    ];
    const out = adDryRunFile({ ...input, steps: all });
    if (!out.ok) throw new Error(out.error.code);
    const content = out.content as { steps: Record<string, unknown>[]; post_lookup: unknown };
    expect(content.steps.map((s) => s.action)).toEqual(["message_template", "campaign", "adset", "ad"]);
    expect(content.steps[2]).toMatchObject({ request: { method: "POST", url: "https://graph.facebook.com/v27.0/act_2002/adsets", body: { ...planResult.adset, campaign_id: "120200" } } });
    expect(content.steps[2]?.lookup_vi).toMatch(/\/<campaign_id>\/adsets/);
    expect(content.steps[3]).toMatchObject({
      creative_request: { method: "POST", url: "https://graph.facebook.com/v27.0/act_2002/adcreatives", body: planResult.creative },
      request: { method: "POST", url: "https://graph.facebook.com/v27.0/act_2002/ads", body: { ...planResult.ad, adset_id: "DRY_RUN", creative: { creative_id: "DRY_RUN" } } },
    });
    expect(content.steps[3]?.lookup_vi).toMatch(/\/<adset_id>\/ads/);
    expect(content.post_lookup).toBeNull();
  });

  it("records the post id lookup a real run would make when only the video id is known (never calls Meta)", () => {
    const videoPlan = adPlan({
      sku: "H0382",
      page: { page_code: "STEELMAN", facebook_page_id: "1001", ad_account_id: "2002" },
      video_id: "2202886183639873",
      video_file: "video/01.mp4",
      now: "2026-12-03T10:00:00+07:00",
      settings: { age_min_default: "18", age_max_default: "40", budget_vnd_default: "222222", budget_vnd_cap: "300000" },
    });
    if (!videoPlan.ok) throw new Error("plan");
    const out = adDryRunFile({ ...input, plan: videoPlan });
    if (!out.ok) throw new Error(out.error.code);
    const content = out.content as { object_story_id: unknown; post_lookup: { video_id: string; request: unknown; note_vi: string } };
    expect(content.object_story_id).toBeNull();
    expect(content.post_lookup).toMatchObject({ video_id: "2202886183639873", request: { method: "GET", url: "https://graph.facebook.com/v27.0/2202886183639873", query: { fields: "id,post_id,permalink_url" } } });
    expect(content.post_lookup.note_vi).toMatch(/chưa kiểm/);
  });

  it("refuses a bad run, time, SKU or step", () => {
    expect(adDryRunFile({ ...input, run: 0 })).toMatchObject({ ok: false, error: { code: "ADS_STEP_RUN_MISSING" } });
    expect(adDryRunFile({ ...input, now: "x" })).toMatchObject({ ok: false, error: { code: "ADS_TIME_INVALID" } });
    expect(adDryRunFile({ ...input, sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(adDryRunFile({ ...input, steps: [{ ...templateStep, action: "post" }] })).toMatchObject({ ok: false, error: { code: "ADS_STEP_ACTION_INVALID" } });
    expect(adDryRunFile({ ...input, plan: {} as never })).toMatchObject({ ok: false, error: { code: "ADS_PLAN_INVALID" } });
  });
});
