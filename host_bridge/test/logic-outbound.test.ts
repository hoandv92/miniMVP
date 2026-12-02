import { describe, expect, it } from "vitest";
import {
  DRY_RUN_EXTERNAL_ID,
  OutboundAction,
  OutboundDecision,
  OutboundState,
  type OutboundRow,
  decideOutbound,
  outboundKey,
} from "../src/logic/outbound.js";

const KEY = "GF393:golden_home:post";
/** With no row, a post is written under its run key (LCH-2: run 01 by default). */
const RUN_KEY = "GF393:golden_home:post:01";
const base = { sku: "GF393", fanpage: "golden_home", action: OutboundAction.Post } as const;
const row = (state: string, extra: Partial<OutboundRow> = {}): OutboundRow => ({ idempotency_key: KEY, sku: "GF393", fanpage: "golden_home", action: "post", state, ...extra });

function keyOk(result: ReturnType<typeof outboundKey>) {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.error.code}`);
  }
  return result;
}

function decideOk(result: ReturnType<typeof decideOutbound>) {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.error.code}`);
  }
  return result;
}

describe("outboundKey", () => {
  it("builds SKU:fanpage:action with an upper-case SKU and a lower-case fanpage", () => {
    expect(keyOk(outboundKey({ sku: " gf393 ", fanpage: " Golden_Home ", action: "video_upload" })).key).toBe("GF393:golden_home:video_upload");
  });

  it("pads the sequence to two digits", () => {
    expect(keyOk(outboundKey({ sku: "A0123", fanpage: "golden_home", action: "adset", seq: 2 })).key).toBe("A0123:golden_home:adset:02");
    expect(keyOk(outboundKey({ sku: "A0123", fanpage: "golden_home", action: "adset", seq: 12 })).key).toBe("A0123:golden_home:adset:12");
    expect(keyOk(outboundKey({ sku: "A0123", fanpage: "golden_home", action: "adset", seq: null })).key).toBe("A0123:golden_home:adset");
  });

  it("refuses a bad SKU, fanpage, action or sequence with a Vietnamese issue", () => {
    const code = (input: Parameters<typeof outboundKey>[0]) => {
      const result = outboundKey(input);
      if (result.ok) {
        throw new Error("expected a failure");
      }
      expect(result.error.message_vi).not.toBe("");
      expect(result.error.action_vi).not.toBe("");
      return result.error.code;
    };
    expect(code({ ...base, sku: "" })).toBe("OUTBOUND_SKU_INVALID");
    expect(code({ ...base, sku: "GF:393" })).toBe("OUTBOUND_SKU_INVALID");
    expect(code({ ...base, fanpage: "golden home" })).toBe("OUTBOUND_FANPAGE_INVALID");
    expect(code({ ...base, fanpage: "golden:home" })).toBe("OUTBOUND_FANPAGE_INVALID");
    expect(code({ ...base, fanpage: "" })).toBe("OUTBOUND_FANPAGE_INVALID");
    expect(code({ ...base, action: "delete_page" })).toBe("OUTBOUND_ACTION_INVALID");
    expect(code({ ...base, action: "POST" })).toBe("OUTBOUND_ACTION_INVALID");
    expect(code({ ...base, seq: 0 })).toBe("OUTBOUND_SEQ_INVALID");
    expect(code({ ...base, seq: 100 })).toBe("OUTBOUND_SEQ_INVALID");
    expect(code({ ...base, seq: 1.5 })).toBe("OUTBOUND_SEQ_INVALID");
  });

  it("follows settings.sku_pattern and refuses a pattern that does not compile", () => {
    expect(keyOk(outboundKey({ ...base, sku: "ab-12", sku_pattern: "^[A-Z]{2}-\\d{2}$" })).key).toBe("AB-12:golden_home:post");
    const bad = outboundKey({ ...base, sku_pattern: "([" });
    expect(bad.ok).toBe(false);
    expect(bad.ok ? "" : bad.error.code).toBe("OUTBOUND_SKU_PATTERN_INVALID");
    const colon = outboundKey({ ...base, sku: "AB:12", sku_pattern: "^.+$" });
    expect(colon.ok ? "" : colon.error.code).toBe("OUTBOUND_SKU_INVALID");
  });
});

describe("decideOutbound", () => {
  it("creates when no row has the key, and the caller writes started first", () => {
    const result = decideOk(decideOutbound({ ...base, rows: [], dry_run: false }));
    expect(result).toMatchObject({ key: RUN_KEY, decision: OutboundDecision.Create, external_id: null, row: null, dry_run: false });
    expect(result.record).toEqual({ idempotency_key: RUN_KEY, sku: "GF393", fanpage: "golden_home", action: "post", state: OutboundState.Started, external_id: "" });
    expect(result.message_vi).toContain(RUN_KEY);
  });

  it("ignores rows of another key", () => {
    const other = { ...row("done", { external_id: "123" }), idempotency_key: "GF393:homehub:post" };
    expect(decideOk(decideOutbound({ ...base, rows: [other], dry_run: false })).decision).toBe(OutboundDecision.Create);
  });

  it("skips a done row and hands back its external_id", () => {
    const done = row("done", { external_id: "post_111" });
    const result = decideOk(decideOutbound({ ...base, rows: [done], dry_run: false }));
    expect(result).toMatchObject({ decision: OutboundDecision.Skip, external_id: "post_111", row: done, record: null });
  });

  it("looks up outside first when a started row has no external_id", () => {
    for (const external_id of [undefined, null, "", "  "]) {
      const started = row("started", { external_id });
      const result = decideOk(decideOutbound({ ...base, rows: [started], dry_run: false }));
      expect(result).toMatchObject({ decision: OutboundDecision.Lookup, external_id: null, row: started, record: null });
    }
  });

  it("skips a started row that already has an external_id and asks to mark it done", () => {
    const started = row("started", { external_id: "post_222" });
    const result = decideOk(decideOutbound({ ...base, rows: [started], dry_run: false }));
    expect(result).toMatchObject({ decision: OutboundDecision.Skip, external_id: "post_222", row: started });
    expect(result.record).toEqual({ idempotency_key: KEY, sku: "GF393", fanpage: "golden_home", action: "post", state: OutboundState.Done, external_id: "post_222" });
  });

  it("creates again after a failed row", () => {
    const failed = row("failed");
    const result = decideOk(decideOutbound({ ...base, rows: [failed], dry_run: false }));
    expect(result).toMatchObject({ decision: OutboundDecision.Create, row: failed, record: { state: OutboundState.Started, external_id: "" } });
  });

  it("refuses a row of the key with an unknown state instead of guessing", () => {
    const result = decideOutbound({ ...base, rows: [row("posted")], dry_run: false });
    expect(result.ok ? "" : result.error.code).toBe("OUTBOUND_STATE_INVALID");
  });

  it("passes a bad input through as an issue", () => {
    const result = decideOutbound({ ...base, action: "boost", rows: [], dry_run: false });
    expect(result.ok ? "" : result.error.code).toBe("OUTBOUND_ACTION_INVALID");
  });

  describe("several rows with the key", () => {
    it("uses the latest updated_at", () => {
      const rows = [row("started", { updated_at: "2026-11-27T00:06:00+07:00" }), row("failed", { updated_at: "2026-11-27T00:05:30+07:00" })];
      expect(decideOk(decideOutbound({ ...base, rows, dry_run: false })).decision).toBe(OutboundDecision.Lookup);
      const reversed = [row("started", { updated_at: "2026-11-27T00:05:00+07:00" }), row("failed", { updated_at: "2026-11-26T17:10:00Z" })];
      expect(decideOk(decideOutbound({ ...base, rows: reversed, dry_run: false })).decision).toBe(OutboundDecision.Create);
    });

    it("falls back to created_at, then to the later row of the list", () => {
      const byCreated = [row("failed", { created_at: "2026-11-27T00:09:00+07:00" }), row("started", { created_at: "2026-11-27T00:05:00+07:00" })];
      expect(decideOk(decideOutbound({ ...base, rows: byCreated, dry_run: false })).decision).toBe(OutboundDecision.Create);
      const noTimes = [row("failed"), row("started", { updated_at: "not a date" })];
      expect(decideOk(decideOutbound({ ...base, rows: noTimes, dry_run: false })).decision).toBe(OutboundDecision.Lookup);
    });

    it("a done row wins over any later row: the object already exists outside", () => {
      const done = row("done", { external_id: "post_333", updated_at: "2026-11-27T00:06:00+07:00" });
      const rows = [done, row("failed", { updated_at: "2026-11-27T00:30:00+07:00" }), row("started", { updated_at: "2026-11-27T00:31:00+07:00" })];
      expect(decideOk(decideOutbound({ ...base, rows, dry_run: false }))).toMatchObject({ decision: OutboundDecision.Skip, external_id: "post_333", row: done });
    });

    it("takes the latest of several done rows", () => {
      const older = row("done", { external_id: "post_old", updated_at: "2026-11-27T00:06:00+07:00" });
      const newer = row("done", { external_id: "post_new", updated_at: "2026-11-27T00:07:00+07:00" });
      expect(decideOk(decideOutbound({ ...base, rows: [newer, older], dry_run: false })).external_id).toBe("post_new");
    });
  });

  describe("dry run", () => {
    it("creates with external_id DRY_RUN and writes the done record directly (nothing goes outside)", () => {
      const result = decideOk(decideOutbound({ ...base, rows: [], dry_run: true }));
      expect(result).toMatchObject({ decision: OutboundDecision.Create, external_id: DRY_RUN_EXTERNAL_ID, dry_run: true });
      expect(result.record).toEqual({ idempotency_key: RUN_KEY, sku: "GF393", fanpage: "golden_home", action: "post", state: OutboundState.Done, external_id: DRY_RUN_EXTERNAL_ID });
    });

    it("runs once: a second dry run skips the DRY_RUN row", () => {
      const done = row("done", { external_id: DRY_RUN_EXTERNAL_ID });
      expect(decideOk(decideOutbound({ ...base, rows: [done], dry_run: true }))).toMatchObject({ decision: OutboundDecision.Skip, external_id: DRY_RUN_EXTERNAL_ID, record: null });
    });

    it("a real run ignores DRY_RUN rows and creates for real", () => {
      const rows = [row("done", { external_id: DRY_RUN_EXTERNAL_ID }), row("started", { external_id: DRY_RUN_EXTERNAL_ID })];
      const result = decideOk(decideOutbound({ ...base, rows, dry_run: false }));
      expect(result).toMatchObject({ decision: OutboundDecision.Create, external_id: null, row: null, record: { state: OutboundState.Started, external_id: "" } });
    });

    it("still skips a real done row and still looks up a real interrupted row", () => {
      expect(decideOk(decideOutbound({ ...base, rows: [row("done", { external_id: "post_444" })], dry_run: true }))).toMatchObject({ decision: OutboundDecision.Skip, external_id: "post_444" });
      expect(decideOk(decideOutbound({ ...base, rows: [row("started")], dry_run: true })).decision).toBe(OutboundDecision.Lookup);
    });
  });
});
