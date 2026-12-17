import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_QUOTA_WAIT_MINUTES, QUOTA_FILE_NAME, QUOTA_SAFETY_MARGIN_MS, QuotaStore, quotaFilePath } from "../../src/flow/guard/quota.js";

const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const T0 = Date.parse("2026-12-17T08:00:00.000Z");
const MAIN = "Nano Banana 3";
const SMALL = "Nano Banana 2.1";

function setup(clock = { now: T0 }) {
  const dir = mkdtempSync(join(tmpdir(), "camflow-quota-"));
  const filePath = join(dir, "flow", QUOTA_FILE_NAME);
  const make = () => new QuotaStore(filePath, { now: () => new Date(clock.now) });
  return { dir, filePath, clock, make };
}

describe("QuotaStore (FMS-4)", () => {
  it("quotaFilePath lives beside breaker.json", () => {
    expect(quotaFilePath("D:\\camflow").replace(/\\/g, "/")).toBe("D:/camflow/flow/quota.json".replace(/\\/g, "/"));
  });

  it("starts empty: a missing file means no model is out of quota", async () => {
    const { make } = setup();
    const store = make();
    await store.load();
    expect(store.isExhausted(MAIN)).toBe(false);
    expect(store.warnings).toEqual([]);
  });

  it("marks a model out until now + hours + the safety margin, and the mark ends by itself", async () => {
    const { make, clock } = setup();
    const store = make();
    await store.load();
    const until = await store.markExhausted(MAIN, 19);
    expect(until.getTime()).toBe(T0 + 19 * HOUR_MS + QUOTA_SAFETY_MARGIN_MS);
    expect(store.isExhausted(MAIN)).toBe(true);
    expect(store.isExhausted(SMALL)).toBe(false);
    clock.now = until.getTime() - 1;
    expect(store.isExhausted(MAIN)).toBe(true);
    clock.now = until.getTime();
    expect(store.isExhausted(MAIN)).toBe(false);
  });

  it("without the hours it waits the default number of minutes", async () => {
    const { make } = setup();
    const store = make();
    await store.load();
    const until = await store.markExhausted(MAIN, null);
    expect(until.getTime()).toBe(T0 + DEFAULT_QUOTA_WAIT_MINUTES * MINUTE_MS + QUOTA_SAFETY_MARGIN_MS);
  });

  it("matches the model name in any case and spacing, and never shortens an existing wait", async () => {
    const { make } = setup();
    const store = make();
    await store.load();
    const long = await store.markExhausted(MAIN, 19);
    expect(store.isExhausted(" nano  banana 3 ")).toBe(true);
    const again = await store.markExhausted("NANO BANANA 3", 1);
    expect(again.getTime()).toBe(long.getTime());
  });

  it("a new store reads what an earlier one wrote (restart safe), as JSON with a schema version", async () => {
    const { make, filePath } = setup();
    const first = make();
    await first.load();
    await first.markExhausted(MAIN, 5);
    const second = make();
    await second.load();
    expect(second.isExhausted(MAIN)).toBe(true);
    expect(JSON.parse(readFileSync(filePath, "utf8"))).toMatchObject({ schemaVersion: 1 });
  });

  it("an expired mark is dropped on the next write", async () => {
    const { make, clock, filePath } = setup();
    const store = make();
    await store.load();
    await store.markExhausted(SMALL, 1);
    clock.now += 3 * HOUR_MS;
    await store.markExhausted(MAIN, 2);
    expect(Object.keys(JSON.parse(readFileSync(filePath, "utf8")).models)).toEqual([MAIN.toLowerCase()]);
  });

  it("a corrupt file is kept aside, nothing is blocked, and a warning says so", async () => {
    const { make, dir, filePath } = setup();
    const store = make();
    await store.load();
    await store.markExhausted(MAIN, 5);
    writeFileSync(filePath, "{ not json");
    const reopened = make();
    await reopened.load();
    expect(reopened.isExhausted(MAIN)).toBe(false);
    expect(reopened.warnings.map((w) => w.code)).toContain("FLOW_QUOTA_STATE_CORRUPT");
    expect(readdirSync(join(dir, "flow")).some((name) => name.includes(".corrupt-"))).toBe(true);
  });
});

describe("QuotaStore.chooseModel (FMS-4)", () => {
  async function storeWith(out: Record<string, number | null>) {
    const { make } = setup();
    const store = make();
    await store.load();
    for (const [model, hours] of Object.entries(out)) await store.markExhausted(model, hours);
    return store;
  }

  it("keeps the preferred model while it has quota", async () => {
    const store = await storeWith({});
    expect(store.chooseModel(MAIN, SMALL)).toEqual({ model: MAIN, reason: "preferred" });
  });

  it("takes the fallback while the preferred model is out", async () => {
    const store = await storeWith({ [MAIN]: 19 });
    expect(store.chooseModel(MAIN, SMALL)).toEqual({ model: SMALL, reason: "fallback_quota", preferred_until: new Date(T0 + 19 * HOUR_MS + QUOTA_SAFETY_MARGIN_MS).toISOString() });
  });

  it("with no fallback the preferred model is used even when out (the caller then fails with a clear message)", async () => {
    const store = await storeWith({ [MAIN]: 19 });
    expect(store.chooseModel(MAIN, undefined)).toMatchObject({ model: MAIN, reason: "all_exhausted" });
  });

  it("both out: says so and gives the earliest reset", async () => {
    const store = await storeWith({ [MAIN]: 19, [SMALL]: 3 });
    expect(store.chooseModel(MAIN, SMALL)).toEqual({ model: MAIN, reason: "all_exhausted", earliest_until: new Date(T0 + 3 * HOUR_MS + QUOTA_SAFETY_MARGIN_MS).toISOString() });
  });
});
