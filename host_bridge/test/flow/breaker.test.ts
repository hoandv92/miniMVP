import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BreakerState,
  BreakerTripKind,
  type BreakerTripInput,
  breakerFilePath,
  CircuitBreaker,
  FlowHealthState,
  MAX_RECORDED_LATER_TRIPS,
} from "../../src/flow/guard/breaker.js";
import { FlowGuardError, FlowGuardErrorCode } from "../../src/flow/guard/state-file.js";

const FIXED_NOW = new Date("2026-11-18T03:00:00.000Z");
const now = () => FIXED_NOW;
const noSleep = async () => undefined;

let root: string;
let file: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-breaker-"));
  file = breakerFilePath(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function loaded(): Promise<CircuitBreaker> {
  const breaker = new CircuitBreaker(file, { now, sleep: noSleep });
  await breaker.load();
  return breaker;
}

function tripInput(kind: BreakerTripInput["kind"], reason = "FLOW_TEST"): BreakerTripInput {
  return {
    kind,
    reason,
    message_vi: `Lý do thử ${kind}.`,
    action_vi: "Kiểm Chrome rồi chạy tiếp bằng /resume_flow.",
    raw: [3, null, ["RAW", kind]],
  };
}

function writeRaw(text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

describe("breaker file location", () => {
  it("lives at <dataRoot>/flow/breaker.json", () => {
    expect(breakerFilePath(root)).toBe(join(root, "flow", "breaker.json"));
  });
});

describe("CircuitBreaker: closed by default", () => {
  it("is closed with no file and reports idle for /health", async () => {
    const breaker = await loaded();
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.reason()).toBeNull();
    expect(breaker.snapshot()).toEqual({ state: FlowHealthState.IDLE, reason_vi: null, action_vi: null });
  });

  it("refuses use before load", () => {
    const breaker = new CircuitBreaker(file, { now, sleep: noSleep });
    expect(() => breaker.isOpen()).toThrow(FlowGuardError);
  });
});

describe("CircuitBreaker: trip", () => {
  it.each([[BreakerTripKind.UNUSUAL_ACTIVITY], [BreakerTripKind.QUOTA], [BreakerTripKind.AUTHENTICATION]])(
    "opens on %s and exposes the reason, persisted to disk",
    async (kind) => {
      const breaker = await loaded();

      const outcome = await breaker.trip(tripInput(kind));

      expect(outcome.opened).toBe(true);
      expect(breaker.isOpen()).toBe(true);
      expect(breaker.reason()).toEqual({ ...tripInput(kind), at: FIXED_NOW.toISOString() });
      expect(breaker.snapshot()).toEqual({
        state: FlowHealthState.PAUSED,
        reason_vi: `Lý do thử ${kind}.`,
        action_vi: "Kiểm Chrome rồi chạy tiếp bằng /resume_flow.",
      });
      const disk = JSON.parse(readFileSync(file, "utf8"));
      expect(disk.state).toBe(BreakerState.OPEN);
      expect(disk.trip.kind).toBe(kind);
      expect(disk.trip.raw).toEqual([3, null, ["RAW", kind]]);
    },
  );

  it("is open in memory immediately, before the disk write settles", async () => {
    const breaker = await loaded();
    const pending = breaker.trip(tripInput(BreakerTripKind.QUOTA));
    expect(breaker.isOpen()).toBe(true);
    await pending;
  });

  it("first trip wins: later trips are recorded but never replace the original reason", async () => {
    const breaker = await loaded();

    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "FIRST"));
    const second = await breaker.trip(tripInput(BreakerTripKind.UNUSUAL_ACTIVITY, "SECOND"));

    expect(second.opened).toBe(false);
    expect(breaker.reason()?.reason).toBe("FIRST");
    expect(breaker.laterTrips().map((trip) => trip.reason)).toEqual(["SECOND"]);
    const restarted = await loaded();
    expect(restarted.reason()?.reason).toBe("FIRST");
    expect(restarted.laterTrips().map((trip) => trip.reason)).toEqual(["SECOND"]);
  });

  it("concurrent trips: exactly one opens, the file holds the first", async () => {
    const breaker = await loaded();

    const outcomes = await Promise.all(
      ["A", "B", "C", "D"].map((reason) => breaker.trip(tripInput(BreakerTripKind.QUOTA, reason))),
    );

    expect(outcomes.filter((outcome) => outcome.opened)).toHaveLength(1);
    expect(JSON.parse(readFileSync(file, "utf8")).trip.reason).toBe("A");
    expect(breaker.laterTrips()).toHaveLength(3);
  });

  it("bounds the list of later trips", async () => {
    const breaker = await loaded();
    for (let index = 0; index < MAX_RECORDED_LATER_TRIPS + 5; index += 1) {
      await breaker.trip(tripInput(BreakerTripKind.QUOTA, `T${index}`));
    }
    expect(breaker.laterTrips()).toHaveLength(MAX_RECORDED_LATER_TRIPS);
    expect(breaker.reason()?.reason).toBe("T0");
  });

  it("stores a cyclic or non-JSON raw frame without crashing", async () => {
    const breaker = await loaded();
    const cyclic: unknown[] = [8, "RESOURCE_EXHAUSTED"];
    cyclic.push(cyclic);

    await breaker.trip({ ...tripInput(BreakerTripKind.QUOTA), raw: cyclic });

    const restarted = await loaded();
    expect(restarted.isOpen()).toBe(true);
    expect(JSON.stringify(restarted.reason()?.raw)).toContain("RESOURCE_EXHAUSTED");
  });

  it("notifies onTrip subscribers only when it opens; a throwing subscriber does not break it", async () => {
    const breaker = await loaded();
    const seen: string[] = [];
    breaker.onTrip(() => {
      throw new Error("subscriber bug");
    });
    breaker.onTrip((trip) => seen.push(trip.reason));

    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "FIRST"));
    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "SECOND"));

    expect(seen).toEqual(["FIRST"]);
    expect(breaker.isOpen()).toBe(true);
  });

  it("stays open in memory and reports a Vietnamese error when the write fails", async () => {
    const breaker = new CircuitBreaker(file, {
      now,
      sleep: noSleep,
      fs: {
        writeFile: async () => {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        },
      },
    });
    await breaker.load();

    const failure = await breaker.trip(tripInput(BreakerTripKind.QUOTA)).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FlowGuardError);
    expect((failure as FlowGuardError).code).toBe(FlowGuardErrorCode.WRITE_FAILED);
    expect(breaker.isOpen()).toBe(true);
  });
});

describe("CircuitBreaker: never closes by itself", () => {
  it("stays open across a restart (new instance on the same file)", async () => {
    const first = await loaded();
    await first.trip(tripInput(BreakerTripKind.UNUSUAL_ACTIVITY, "ORIGINAL"));

    const restarted = await loaded();

    expect(restarted.isOpen()).toBe(true);
    expect(restarted.reason()?.reason).toBe("ORIGINAL");
    expect(restarted.snapshot().state).toBe(FlowHealthState.PAUSED);
  });

  it("has no timer or auto-close API: only resume() closes it", async () => {
    const breaker = await loaded();
    await breaker.trip(tripInput(BreakerTripKind.QUOTA));
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(breaker));
    for (const forbidden of ["close", "reset", "autoClose", "halfOpen", "tryClose"]) {
      expect(methods).not.toContain(forbidden);
    }
    expect(breaker.isOpen()).toBe(true);
  });

  it("resume() closes it, persists closed, and returns what was open", async () => {
    const breaker = await loaded();
    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "FIRST"));
    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "SECOND"));

    const resumed = await breaker.resume();

    expect(resumed?.trip.reason).toBe("FIRST");
    expect(resumed?.laterTrips.map((trip) => trip.reason)).toEqual(["SECOND"]);
    expect(breaker.isOpen()).toBe(false);
    expect(breaker.snapshot()).toEqual({ state: FlowHealthState.IDLE, reason_vi: null, action_vi: null });
    const restarted = await loaded();
    expect(restarted.isOpen()).toBe(false);
  });

  it("resume() on a closed breaker returns null", async () => {
    const breaker = await loaded();
    expect(await breaker.resume()).toBeNull();
  });

  it("stays open when resume() cannot persist the closed state", async () => {
    let failWrites = false;
    const breaker = new CircuitBreaker(file, {
      now,
      sleep: noSleep,
      fs: {
        writeFile: async (path, data, options) => {
          if (failWrites) {
            throw Object.assign(new Error("locked"), { code: "EBUSY" });
          }
          const { writeFile } = await import("node:fs/promises");
          await writeFile(path, data, options);
        },
      },
    });
    await breaker.load();
    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "FIRST"));
    failWrites = true;

    const failure = await breaker.resume().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FlowGuardError);
    expect(breaker.isOpen()).toBe(true);
    expect(breaker.reason()?.reason).toBe("FIRST");
  });

  it("a trip after resume opens it again with the new reason", async () => {
    const breaker = await loaded();
    await breaker.trip(tripInput(BreakerTripKind.QUOTA, "FIRST"));
    await breaker.resume();

    const again = await breaker.trip(tripInput(BreakerTripKind.AUTHENTICATION, "AGAIN"));

    expect(again.opened).toBe(true);
    expect(breaker.reason()?.reason).toBe("AGAIN");
    expect(breaker.laterTrips()).toEqual([]);
  });
});

describe("CircuitBreaker: corrupt state file fails safe (open)", () => {
  it.each([
    ["broken JSON", '{"state": "closed", '],
    ["wrong shape", JSON.stringify({ state: "half-open" })],
    ["open without a reason", JSON.stringify({ schemaVersion: 1, state: "open", trip: null, laterTrips: [] })],
  ])("%s ⇒ open with a Vietnamese reason and a kept copy", async (_label, text) => {
    writeRaw(text);

    const breaker = await loaded();

    expect(breaker.isOpen()).toBe(true);
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.STATE_UNREADABLE);
    expect(breaker.snapshot().state).toBe(FlowHealthState.PAUSED);
    expect(breaker.snapshot().reason_vi).toMatch(/cầu dao/);
    expect(breaker.snapshot().action_vi).toMatch(/\/resume_flow/);
    const copies = readdirSync(dirname(file)).filter((name) => name.startsWith("breaker.json.corrupt-"));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(dirname(file), copies[0] as string), "utf8")).toBe(text);
    expect(breaker.warnings()).toHaveLength(1);
  });

  it("stays open across a restart after the corrupt file was seen, until resume()", async () => {
    writeRaw("garbage");
    await loaded();

    const restarted = await loaded();
    expect(restarted.isOpen()).toBe(true);
    expect(restarted.reason()?.kind).toBe(BreakerTripKind.STATE_UNREADABLE);

    await restarted.resume();
    expect((await loaded()).isOpen()).toBe(false);
  });

  it("an unreadable file (locked) ⇒ open, never closed", async () => {
    writeRaw(JSON.stringify({ schemaVersion: 1, state: "closed", trip: null, laterTrips: [] }));
    const breaker = new CircuitBreaker(file, {
      now,
      sleep: noSleep,
      fs: {
        readFile: async () => {
          throw Object.assign(new Error("locked"), { code: "EBUSY" });
        },
      },
    });

    await breaker.load();

    expect(breaker.isOpen()).toBe(true);
    expect(breaker.reason()?.kind).toBe(BreakerTripKind.STATE_UNREADABLE);
  });
});
