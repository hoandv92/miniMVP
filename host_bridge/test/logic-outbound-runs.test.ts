import { describe, expect, it } from "vitest";
import { DRY_RUN_EXTERNAL_ID, OutboundAction, OutboundDecision, OutboundState, type OutboundRow, decideOutbound } from "../src/logic/outbound.js";

/** LCH-2 (amend 2026-12-02): `video_upload` and `post` are keyed per post run `NN`; P5 rows without `NN` are run 01. */
const LEGACY_POST = "GF393:steelman:post";
const LEGACY_UPLOAD = "GF393:steelman:video_upload";
/** GF393's real Reel, posted by P5 (2026-11-27) under the key without a run. */
const REEL_ID = "2202886183639873";
const base = { sku: "GF393", fanpage: "steelman", action: OutboundAction.Post } as const;
const row = (key: string, state: string, extra: Partial<OutboundRow> = {}): OutboundRow => ({ idempotency_key: key, sku: "GF393", fanpage: "steelman", state, ...extra });

function ok(result: ReturnType<typeof decideOutbound>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result;
}

describe("decideOutbound per post run (LCH-2)", () => {
  it("keys a run as SKU:fanpage:action:NN; run 01 is the default", () => {
    expect(ok(decideOutbound({ ...base, rows: [], dry_run: false })).key).toBe("GF393:steelman:post:01");
    expect(ok(decideOutbound({ ...base, run: 2, rows: [], dry_run: false })).key).toBe("GF393:steelman:post:02");
    expect(ok(decideOutbound({ ...base, action: OutboundAction.VideoUpload, run: 12, rows: [], dry_run: false })).key).toBe("GF393:steelman:video_upload:12");
    expect(ok(decideOutbound({ ...base, run: 3, rows: [], dry_run: false }))).toMatchObject({ run: 3, record: { idempotency_key: "GF393:steelman:post:03", state: OutboundState.Started } });
  });

  it("reads a P5 row without NN as run 01: GF393's posted Reel stays done and is never posted again by run 01", () => {
    const reel = row(LEGACY_POST, "done", { external_id: REEL_ID });
    const result = ok(decideOutbound({ ...base, rows: [reel], dry_run: false }));
    expect(result).toMatchObject({ decision: OutboundDecision.Skip, external_id: REEL_ID, row: reel, record: null, run: 1 });
    // The run keeps writing under the key its rows already have, so the workflow's filters on the key still hit them.
    expect(result.key).toBe(LEGACY_POST);
    const upload = row(LEGACY_UPLOAD, "done", { external_id: `${REEL_ID}:4417` });
    expect(ok(decideOutbound({ ...base, action: OutboundAction.VideoUpload, run: 1, rows: [upload], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Skip, key: LEGACY_UPLOAD });
  });

  it("an explicit :01 row is run 01 too", () => {
    const done = row("GF393:steelman:post:01", "done", { external_id: "555" });
    expect(ok(decideOutbound({ ...base, run: 1, rows: [done], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Skip, key: "GF393:steelman:post:01" });
  });

  it("a new run on the same fanpage is created normally, not skipped because run 01 is done", () => {
    const rows = [row(LEGACY_POST, "done", { external_id: REEL_ID }), row("GF393:steelman:post:01", "done", { external_id: "555" })];
    const result = ok(decideOutbound({ ...base, run: 2, rows, dry_run: false }));
    expect(result).toMatchObject({ decision: OutboundDecision.Create, key: "GF393:steelman:post:02", row: null, record: { idempotency_key: "GF393:steelman:post:02", state: OutboundState.Started } });
  });

  it("a retry of the same run never creates a second post: done skips, started without id looks up first", () => {
    const done = row("GF393:steelman:post:02", "done", { external_id: "777" });
    expect(ok(decideOutbound({ ...base, run: 2, rows: [done], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Skip, external_id: "777" });
    const started = row("GF393:steelman:post:02", "started", { external_id: "" });
    expect(ok(decideOutbound({ ...base, run: 2, rows: [started], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Lookup, key: "GF393:steelman:post:02" });
    const withId = row("GF393:steelman:post:02", "started", { external_id: "778" });
    expect(ok(decideOutbound({ ...base, run: 2, rows: [withId], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Skip, record: { idempotency_key: "GF393:steelman:post:02", state: OutboundState.Done, external_id: "778" } });
  });

  it("a P5 row is never read as run 02, nor a run 02 row as run 01", () => {
    expect(ok(decideOutbound({ ...base, run: 2, rows: [row(LEGACY_POST, "started")], dry_run: false })).decision).toBe(OutboundDecision.Create);
    expect(ok(decideOutbound({ ...base, run: 1, rows: [row("GF393:steelman:post:02", "started")], dry_run: false })).decision).toBe(OutboundDecision.Create);
  });

  it("an interrupted P5 row keeps its key, so the lookup result and a failure mark that very row", () => {
    const started = row(LEGACY_POST, "started");
    expect(ok(decideOutbound({ ...base, rows: [started], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Lookup, key: LEGACY_POST });
    const failed = row(LEGACY_POST, "failed");
    expect(ok(decideOutbound({ ...base, rows: [failed], dry_run: false }))).toMatchObject({ decision: OutboundDecision.Create, record: { idempotency_key: LEGACY_POST, state: OutboundState.Started } });
  });

  it("dry run: DRY_RUN rows of run NN do not block run NN+1 nor a real run of NN", () => {
    const dry = [row("GF393:steelman:post:02", "done", { external_id: DRY_RUN_EXTERNAL_ID })];
    expect(ok(decideOutbound({ ...base, run: 2, rows: dry, dry_run: true })).decision).toBe(OutboundDecision.Skip);
    expect(ok(decideOutbound({ ...base, run: 3, rows: dry, dry_run: true }))).toMatchObject({ decision: OutboundDecision.Create, key: "GF393:steelman:post:03", external_id: DRY_RUN_EXTERNAL_ID });
    expect(ok(decideOutbound({ ...base, run: 2, rows: dry, dry_run: false }))).toMatchObject({ decision: OutboundDecision.Create, row: null, key: "GF393:steelman:post:02" });
    // P5 DRY_RUN rows (no NN) only ever count for a dry run of run 01.
    const legacyDry = [row(LEGACY_POST, "done", { external_id: DRY_RUN_EXTERNAL_ID })];
    expect(ok(decideOutbound({ ...base, rows: legacyDry, dry_run: false }))).toMatchObject({ decision: OutboundDecision.Create, key: "GF393:steelman:post:01" });
  });

  it("refuses a bad run, and a run on an action that is not per run", () => {
    for (const run of [0, 100, 1.5]) {
      expect(decideOutbound({ ...base, run, rows: [], dry_run: false })).toMatchObject({ ok: false, error: { code: "OUTBOUND_SEQ_INVALID" } });
    }
    expect(decideOutbound({ ...base, action: OutboundAction.Adset, run: 2, rows: [], dry_run: false })).toMatchObject({ ok: false, error: { code: "OUTBOUND_RUN_UNSUPPORTED" } });
    // Other actions keep their own `seq` and no run default.
    expect(ok(decideOutbound({ ...base, action: OutboundAction.Adset, seq: 2, rows: [], dry_run: false })).key).toBe("GF393:steelman:adset:02");
    expect(ok(decideOutbound({ ...base, action: OutboundAction.Campaign, rows: [], dry_run: false }))).toMatchObject({ key: "GF393:steelman:campaign", run: null });
  });
});
