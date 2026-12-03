import { describe, expect, it } from "vitest";
import { AdStepDecision, decideAdStep } from "../src/logic/ads.js";
import { DRY_RUN_EXTERNAL_ID, OutboundAction, OutboundState, type OutboundRow } from "../src/logic/outbound.js";

/**
 * ADS-1 (P6 Task 9): the camp steps reuse what Meta already has by EXACT name before creating it (Bắp Đại Ca, 2026-12-03).
 * Keys: SKU:fanpage:message_template, SKU:fanpage:campaign, SKU:fanpage:adset:NN, SKU:fanpage:ad:NN (NN = the ads task run).
 */
const CAMP = "H0382 | STEELMAN | Mess";
const ADSET = "H0382 | STEELMAN | 031226 | 01";
const camp = { sku: "h0382", fanpage: "steelman", action: OutboundAction.Campaign, name: CAMP, dry_run: false, rows: [] as OutboundRow[] };
const adset = { sku: "H0382", fanpage: "steelman", action: OutboundAction.Adset, run: 2, name: ADSET, dry_run: false, rows: [] as OutboundRow[] };
const row = (key: string, state: string, extra: Partial<OutboundRow> = {}): OutboundRow => ({ idempotency_key: key, sku: "H0382", fanpage: "steelman", state, ...extra });

function ok(result: ReturnType<typeof decideAdStep>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message_vi}`);
  return result;
}
function code(result: ReturnType<typeof decideAdStep>) {
  return result.ok ? "ok" : result.error.code;
}

describe("decideAdStep: campaign by exact name", () => {
  it("asks for a name lookup before creating a camp that has no row yet, keyed SKU:fanpage:campaign", () => {
    expect(ok(decideAdStep(camp))).toEqual({
      ok: true,
      action: OutboundAction.Campaign,
      key: "H0382:steelman:campaign",
      run: null,
      name: CAMP,
      decision: AdStepDecision.Lookup,
      external_id: null,
      row: null,
      record: null,
      dry_run: false,
      message_vi: expect.any(String),
    });
  });

  it("reuses the one usable camp with exactly that name and writes done with its id", () => {
    const found = [
      { id: "c1", name: CAMP, effective_status: "PAUSED" },
      { id: "c2", name: "H0382 | GOLDEN | Mess", effective_status: "ACTIVE" },
    ];
    expect(ok(decideAdStep({ ...camp, found }))).toMatchObject({
      decision: AdStepDecision.Reuse,
      external_id: "c1",
      row: null,
      record: { idempotency_key: "H0382:steelman:campaign", sku: "H0382", fanpage: "steelman", action: "campaign", state: OutboundState.Done, external_id: "c1" },
    });
  });

  it("never matches by prefix or by a name with extra spaces: those camps are not ours, so it creates", () => {
    const found = [
      { id: "p1", name: `${CAMP} 2`, effective_status: "ACTIVE" },
      { id: "p2", name: "H0382 | STEELMAN", effective_status: "ACTIVE" },
      { id: "p3", name: ` ${CAMP} `, effective_status: "ACTIVE" },
      { id: "p4", name: CAMP.toLowerCase(), effective_status: "ACTIVE" },
    ];
    expect(ok(decideAdStep({ ...camp, found }))).toMatchObject({
      decision: AdStepDecision.Create,
      external_id: null,
      record: { idempotency_key: "H0382:steelman:campaign", state: OutboundState.Started, external_id: "" },
    });
    expect(ok(decideAdStep({ ...camp, found: [] }))).toMatchObject({ decision: AdStepDecision.Create });
  });

  it("stops and names the ids when several usable camps carry the same exact name", () => {
    const found = [
      { id: "c1", name: CAMP, effective_status: "ACTIVE" },
      { id: "c2", name: CAMP, effective_status: "PAUSED" },
    ];
    const result = decideAdStep({ ...camp, found });
    expect(code(result)).toBe("ADS_LOOKUP_NAME_DUPLICATE");
    expect(!result.ok && result.error.message_vi).toMatch(/c1.*c2/);
    expect(!result.ok && result.error.message_vi).toContain(CAMP);
  });

  it("stops (never creates a namesake) when the only camps with that name are archived or deleted (Q6)", () => {
    expect(code(decideAdStep({ ...camp, found: [{ id: "a1", name: CAMP, effective_status: "ARCHIVED" }] }))).toBe("ADS_CAMPAIGN_ARCHIVED");
    expect(code(decideAdStep({ ...camp, found: [{ id: "d1", name: CAMP, effective_status: "deleted" }] }))).toBe("ADS_CAMPAIGN_ARCHIVED");
    // One usable camp next to an archived namesake: the usable one is reused.
    const found = [
      { id: "a1", name: CAMP, effective_status: "ARCHIVED" },
      { id: "c1", name: CAMP, effective_status: "ACTIVE" },
    ];
    expect(ok(decideAdStep({ ...camp, found }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "c1" });
  });

  it("counts a camp listed twice (overlapping pages) once", () => {
    const found = [
      { id: "c1", name: CAMP, effective_status: "ACTIVE" },
      { id: "c1", name: CAMP, effective_status: "ACTIVE" },
    ];
    expect(ok(decideAdStep({ ...camp, found }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "c1" });
  });

  it("skips a camp already done without looking Meta up, and repairs a started row that has an id", () => {
    const done = row("H0382:steelman:campaign", "done", { id: 4, external_id: "c9" });
    expect(ok(decideAdStep({ ...camp, rows: [done] }))).toMatchObject({ decision: AdStepDecision.Skip, external_id: "c9", row: done, record: null });
    const startedWithId = row("H0382:steelman:campaign", "started", { external_id: "c9" });
    expect(ok(decideAdStep({ ...camp, rows: [startedWithId] }))).toMatchObject({ decision: AdStepDecision.Skip, record: { state: OutboundState.Done, external_id: "c9" } });
  });

  it("looks up by name first when a started row has no id (crash between Meta and the write), then fills that row", () => {
    const started = row("H0382:steelman:campaign", "started", { id: 5, external_id: "" });
    expect(ok(decideAdStep({ ...camp, rows: [started] }))).toMatchObject({ decision: AdStepDecision.Lookup, row: started, record: null });
    expect(ok(decideAdStep({ ...camp, rows: [started], found: [{ id: "c1", name: CAMP, effective_status: "ACTIVE" }] }))).toMatchObject({
      decision: AdStepDecision.Reuse,
      row: started,
      record: { idempotency_key: "H0382:steelman:campaign", state: OutboundState.Done, external_id: "c1" },
    });
    expect(ok(decideAdStep({ ...camp, rows: [started], found: [] }))).toMatchObject({ decision: AdStepDecision.Create, row: started, record: { state: OutboundState.Started } });
  });

  it("looks up again after a failed attempt (the camp may exist anyway) and ignores DRY_RUN rows on a real run", () => {
    expect(ok(decideAdStep({ ...camp, rows: [row("H0382:steelman:campaign", "failed")] }))).toMatchObject({ decision: AdStepDecision.Lookup });
    expect(ok(decideAdStep({ ...camp, rows: [row("H0382:steelman:campaign", "done", { external_id: DRY_RUN_EXTERNAL_ID })] }))).toMatchObject({ decision: AdStepDecision.Lookup, row: null });
  });
});

describe("decideAdStep: message template named SKU", () => {
  const template = { sku: "H0382", fanpage: "steelman", action: OutboundAction.MessageTemplate, dry_run: false, rows: [] as OutboundRow[] };

  it("is keyed SKU:fanpage:message_template, named the SKU, and looked up before it is created", () => {
    expect(ok(decideAdStep(template))).toMatchObject({ key: "H0382:steelman:message_template", name: "H0382", decision: AdStepDecision.Lookup });
  });

  it("reuses the page's template named exactly the SKU, never one of another SKU", () => {
    const found = [
      { id: "t0", name: "H0381" },
      { id: "t1", name: "H0382" },
      { id: "t2", name: "H03821" },
    ];
    expect(ok(decideAdStep({ ...template, found }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "t1", record: { state: OutboundState.Done, external_id: "t1" } });
    expect(ok(decideAdStep({ ...template, found: [{ id: "t0", name: "H0381" }] }))).toMatchObject({ decision: AdStepDecision.Create });
  });

  it("stops when the page holds several templates named the SKU", () => {
    expect(code(decideAdStep({ ...template, found: [{ id: "t1", name: "H0382" }, { id: "t2", name: "H0382" }] }))).toBe("ADS_LOOKUP_NAME_DUPLICATE");
  });

  it("refuses a template name other than the SKU", () => {
    expect(code(decideAdStep({ ...template, name: "H0383" }))).toBe("ADS_STEP_NAME_INVALID");
    expect(ok(decideAdStep({ ...template, name: "H0382" })).name).toBe("H0382");
  });
});

describe("decideAdStep: ad set and ad of one ads run", () => {
  it("keys the run SKU:fanpage:adset:NN and creates without a lookup when the run has no row", () => {
    expect(ok(decideAdStep(adset))).toMatchObject({
      key: "H0382:steelman:adset:02",
      run: 2,
      decision: AdStepDecision.Create,
      record: { idempotency_key: "H0382:steelman:adset:02", state: OutboundState.Started, external_id: "" },
    });
    expect(ok(decideAdStep({ ...adset, action: OutboundAction.Ad, run: 11 }))).toMatchObject({ key: "H0382:steelman:ad:11", decision: AdStepDecision.Create });
  });

  it("looks up by name before creating again after a failed attempt: Meta may have created it anyway (Bắp Đại Ca 2026-12-03, 2a)", () => {
    const failed = row("H0382:steelman:adset:02", "failed", { id: 7 });
    expect(ok(decideAdStep({ ...adset, rows: [failed] }))).toMatchObject({ decision: AdStepDecision.Lookup, row: failed, record: null });
    const hit = [{ id: "s2", name: ADSET, effective_status: "ACTIVE" }];
    expect(ok(decideAdStep({ ...adset, rows: [failed], found: hit }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "s2", row: failed, record: { state: OutboundState.Done, external_id: "s2" } });
    expect(ok(decideAdStep({ ...adset, rows: [failed], found: [] }))).toMatchObject({ decision: AdStepDecision.Create, row: failed, record: { state: OutboundState.Started } });
  });

  it("ignores an archived or deleted ad set or ad of the same name and creates a new one (Bắp Đại Ca 2026-12-03, 1a)", () => {
    const started = row("H0382:steelman:adset:02", "started", { external_id: "" });
    const gone = [{ id: "g1", name: ADSET, effective_status: "ARCHIVED" }, { id: "g2", name: ADSET, effective_status: "deleted" }];
    expect(ok(decideAdStep({ ...adset, rows: [started], found: gone }))).toMatchObject({ decision: AdStepDecision.Create, record: { state: OutboundState.Started } });
    const withLive = [...gone, { id: "s2", name: ADSET, effective_status: "PAUSED" }];
    expect(ok(decideAdStep({ ...adset, rows: [started], found: withLive }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "s2" });
    const adRow = row("H0382:steelman:ad:02", "failed");
    expect(ok(decideAdStep({ ...adset, action: OutboundAction.Ad, rows: [adRow], found: gone }))).toMatchObject({ decision: AdStepDecision.Create });
  });

  it("does not look up for a run without a crash even if the same name exists for another run", () => {
    const found = [{ id: "s1", name: ADSET, effective_status: "ACTIVE" }];
    expect(ok(decideAdStep({ ...adset, found }))).toMatchObject({ decision: AdStepDecision.Create, external_id: null });
  });

  it("skips a run already done", () => {
    const done = row("H0382:steelman:adset:02", "done", { external_id: "s2" });
    expect(ok(decideAdStep({ ...adset, rows: [done] }))).toMatchObject({ decision: AdStepDecision.Skip, external_id: "s2" });
  });

  describe("started without an id: lookup by name ignoring ids recorded for other runs", () => {
    const started = row("H0382:steelman:adset:02", "started", { id: 9, external_id: "" });
    const run1 = row("H0382:steelman:adset:01", "done", { external_id: "s1" });
    const run3 = row("H0382:steelman:adset:03", "started", { external_id: "s3" });

    it("asks for the lookup first", () => {
      expect(ok(decideAdStep({ ...adset, rows: [run1, started] }))).toMatchObject({ decision: AdStepDecision.Lookup, row: started, record: null });
    });

    it("reuses the one same-name ad set that no other run owns", () => {
      const found = [
        { id: "s1", name: ADSET, effective_status: "ACTIVE" },
        { id: "s3", name: ADSET, effective_status: "ACTIVE" },
        { id: "s2", name: ADSET, effective_status: "ACTIVE" },
      ];
      expect(ok(decideAdStep({ ...adset, rows: [run1, run3, started], found }))).toMatchObject({
        decision: AdStepDecision.Reuse,
        external_id: "s2",
        row: started,
        record: { idempotency_key: "H0382:steelman:adset:02", state: OutboundState.Done, external_id: "s2" },
      });
    });

    it("creates when every same-name ad set belongs to another run (two /ads of the same post on the same day)", () => {
      const found = [{ id: "s1", name: ADSET, effective_status: "ACTIVE" }];
      expect(ok(decideAdStep({ ...adset, rows: [run1, started], found }))).toMatchObject({ decision: AdStepDecision.Create, row: started, record: { state: OutboundState.Started } });
    });

    it("does not exclude an id that another run only failed with, nor a DRY_RUN id", () => {
      const failedOther = row("H0382:steelman:adset:01", "failed", { external_id: "s1" });
      const dryOther = row("H0382:steelman:adset:03", "done", { external_id: DRY_RUN_EXTERNAL_ID });
      const found = [{ id: "s1", name: ADSET, effective_status: "ACTIVE" }];
      expect(ok(decideAdStep({ ...adset, rows: [failedOther, dryOther, started], found }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "s1" });
    });

    it("stops when more than one same-name ad set is left after excluding other runs", () => {
      const found = [
        { id: "s1", name: ADSET, effective_status: "ACTIVE" },
        { id: "s2", name: ADSET, effective_status: "ACTIVE" },
        { id: "s4", name: ADSET, effective_status: "PAUSED" },
      ];
      expect(code(decideAdStep({ ...adset, rows: [run1, started], found }))).toBe("ADS_LOOKUP_NAME_DUPLICATE");
    });

    it("applies the same rule to the ad of the run", () => {
      const startedAd = row("H0382:steelman:ad:02", "started", { external_id: null });
      const run1Ad = row("H0382:steelman:ad:01", "done", { external_id: "a1" });
      const found = [
        { id: "a1", name: ADSET, effective_status: "ACTIVE" },
        { id: "a2", name: ADSET, effective_status: "PENDING_REVIEW" },
      ];
      expect(ok(decideAdStep({ ...adset, action: OutboundAction.Ad, rows: [run1Ad, startedAd], found }))).toMatchObject({ decision: AdStepDecision.Reuse, external_id: "a2", key: "H0382:steelman:ad:02" });
    });
  });
});

describe("decideAdStep: dry run never looks Meta up", () => {
  it("answers dry_run with a done DRY_RUN record for every step, no lookup", () => {
    for (const input of [{ ...camp, dry_run: true }, { ...adset, dry_run: true }]) {
      const result = ok(decideAdStep(input));
      expect(result).toMatchObject({ decision: AdStepDecision.DryRun, external_id: DRY_RUN_EXTERNAL_ID, dry_run: true, record: { state: OutboundState.Done, external_id: DRY_RUN_EXTERNAL_ID } });
    }
  });

  it("skips the second dry run", () => {
    const dry = row("H0382:steelman:campaign", "done", { external_id: DRY_RUN_EXTERNAL_ID });
    expect(ok(decideAdStep({ ...camp, dry_run: true, rows: [dry] }))).toMatchObject({ decision: AdStepDecision.Skip, external_id: DRY_RUN_EXTERNAL_ID });
  });

  it("leaves a real started row alone: the DRY_RUN row is inserted, never written over it", () => {
    const started = row("H0382:steelman:adset:02", "started", { id: 9, external_id: "" });
    expect(ok(decideAdStep({ ...adset, dry_run: true, rows: [started] }))).toMatchObject({
      decision: AdStepDecision.DryRun,
      row: null,
      record: { idempotency_key: "H0382:steelman:adset:02", state: OutboundState.Done, external_id: DRY_RUN_EXTERNAL_ID },
    });
  });

  it("refuses a lookup result on a dry run (Meta must not be called)", () => {
    expect(code(decideAdStep({ ...camp, dry_run: true, found: [] }))).toBe("ADS_LOOKUP_IN_DRY_RUN");
  });
});

describe("decideAdStep: bad input", () => {
  it("refuses actions that are not camp steps", () => {
    expect(code(decideAdStep({ ...camp, action: OutboundAction.Post }))).toBe("ADS_STEP_ACTION_INVALID");
    expect(code(decideAdStep({ ...camp, action: "boost" }))).toBe("ADS_STEP_ACTION_INVALID");
  });

  it("needs the ads run for an ad set or ad, and refuses one for the camp and template (shared by every run)", () => {
    expect(code(decideAdStep({ ...adset, run: null }))).toBe("ADS_STEP_RUN_MISSING");
    expect(code(decideAdStep({ ...camp, run: 2 }))).toBe("ADS_STEP_RUN_UNSUPPORTED");
    expect(code(decideAdStep({ ...adset, run: 100 }))).toBe("OUTBOUND_SEQ_INVALID");
  });

  it("refuses a camp, ad set or ad name that is missing or not of this SKU", () => {
    expect(code(decideAdStep({ ...camp, name: "" }))).toBe("ADS_STEP_NAME_INVALID");
    expect(code(decideAdStep({ ...camp, name: null }))).toBe("ADS_STEP_NAME_INVALID");
    expect(code(decideAdStep({ ...camp, name: "H0383 | STEELMAN | Mess" }))).toBe("ADS_STEP_NAME_INVALID");
    expect(code(decideAdStep({ ...camp, name: "H0382 | STEELMAN | 031226 | 01" }))).toBe("ADS_STEP_NAME_INVALID");
    expect(code(decideAdStep({ ...adset, name: "H0383 | STEELMAN | 031226 | 01" }))).toBe("ADS_STEP_NAME_INVALID");
    expect(code(decideAdStep({ ...adset, name: CAMP }))).toBe("ADS_STEP_NAME_INVALID");
    // A video file named "Mess" still gives a valid ad set name (four parts), not a camp name.
    expect(ok(decideAdStep({ ...adset, name: "H0382 | STEELMAN | 031226 | Mess" })).name).toBe("H0382 | STEELMAN | 031226 | Mess");
  });

  it("passes the dedupe errors through (bad fanpage, unknown state)", () => {
    expect(code(decideAdStep({ ...camp, fanpage: "Steel Man" }))).toBe("OUTBOUND_FANPAGE_INVALID");
    expect(code(decideAdStep({ ...camp, rows: [row("H0382:steelman:campaign", "pending")] }))).toBe("OUTBOUND_STATE_INVALID");
  });
});
