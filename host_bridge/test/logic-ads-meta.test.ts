import { describe, expect, it } from "vitest";
import { adDryRunFile, adMetaReply, MAX_LOOKUP_PAGES, POST_CHECK_MAX_ATTEMPTS, POST_CHECK_WAIT_SECONDS } from "../src/logic/ads-meta.js";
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

  it("refuses a bad run, time, SKU or step", () => {
    expect(adDryRunFile({ ...input, run: 0 })).toMatchObject({ ok: false, error: { code: "ADS_STEP_RUN_MISSING" } });
    expect(adDryRunFile({ ...input, now: "x" })).toMatchObject({ ok: false, error: { code: "ADS_TIME_INVALID" } });
    expect(adDryRunFile({ ...input, sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(adDryRunFile({ ...input, steps: [{ ...templateStep, action: "post" }] })).toMatchObject({ ok: false, error: { code: "ADS_STEP_ACTION_INVALID" } });
    expect(adDryRunFile({ ...input, plan: {} as never })).toMatchObject({ ok: false, error: { code: "ADS_PLAN_INVALID" } });
  });
});
