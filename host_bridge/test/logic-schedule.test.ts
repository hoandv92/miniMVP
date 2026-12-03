import { describe, expect, it } from "vitest";
import {
  DEFAULT_INTERVAL_MIN,
  DEFAULT_START_TIME,
  LATE_GRACE_MIN,
  SCHEDULE_TIMEZONE,
  type ScheduleSlotRow,
  dueSlots,
  planSlots,
} from "../src/logic/schedule.js";

/** 22:00 on 26/11 in Phnom Penh. */
const EVENING = "2026-11-26T22:00:00+07:00";
const at = (time: string, day = "27") => `2026-11-${day}T${time}+07:00`;
const reserved = (slot_at: string, sku = "OLD1", fanpage = "golden_home"): ScheduleSlotRow => ({ slot_at, sku, fanpage, state: "reserved" });

function planOk(result: ReturnType<typeof planSlots>) {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.error.code}`);
  }
  return result;
}

function dueOk(result: ReturnType<typeof dueSlots>) {
  if (!result.ok) {
    throw new Error(`expected ok, got ${result.error.code}`);
  }
  return result;
}

describe("schedule constants", () => {
  it("matches the settings defaults of the contract", () => {
    expect(DEFAULT_START_TIME).toBe("00:05");
    expect(DEFAULT_INTERVAL_MIN).toBe(15);
    expect(SCHEDULE_TIMEZONE).toBe("Asia/Phnom_Penh");
    expect(LATE_GRACE_MIN).toBe(2);
  });
});

describe("planSlots next_day (SCH-1)", () => {
  it("gives 3 SKUs 0:05, 0:20 and 0:35 of the next day, each call seeing the slots reserved so far", () => {
    const slots: ScheduleSlotRow[] = [];
    const times: string[] = [];
    for (const sku of ["A001", "B002", "C003"]) {
      const result = planOk(planSlots({ mode: "next_day", sku, fanpages: ["golden_home"], now: EVENING, slots, settings: {} }));
      for (const slot of result.slots) {
        slots.push({ sku: slot.sku, fanpage: slot.fanpage, slot_at: slot.slot_at, state: "reserved" });
        times.push(slot.slot_at);
      }
    }
    expect(times).toEqual([at("00:05:00"), at("00:20:00"), at("00:35:00")]);
  });

  it("gives the same slot whatever offset `now` is written in", () => {
    const sameInstants = ["2026-11-26T22:00:00+07:00", "2026-11-26T15:00:00Z", "2026-11-26T17:00:00+02:00"];
    for (const now of sameInstants) {
      const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home"], now, slots: [], settings: {} }));
      expect(result.slots[0]?.slot_at).toBe(at("00:05:00"));
    }
  });

  it("takes the next day of Phnom Penh, not of UTC", () => {
    // 18:00Z on 26/11 is already 1:00 on 27/11 in Phnom Penh.
    const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home"], now: "2026-11-26T18:00:00Z", slots: [], settings: {} }));
    expect(result.slots[0]?.slot_at).toBe(at("00:05:00", "28"));
  });

  it("skips reserved and used slots of any SKU or fanpage and reuses a released one", () => {
    const slots: ScheduleSlotRow[] = [
      { slot_at: at("00:05:00"), sku: "X1", fanpage: "homehub", state: "used" },
      { slot_at: "2026-11-26T17:20:00.000Z", sku: "X2", fanpage: "koko", state: "reserved" },
      { slot_at: at("00:35:00"), sku: "X3", fanpage: "golden_home", state: "released" },
    ];
    const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots, settings: {} }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("00:35:00")]);
  });

  it("treats a dry_run slot as still reserved: taken for others, kept for its own SKU and fanpage", () => {
    const slots: ScheduleSlotRow[] = [{ slot_at: at("00:05:00"), sku: "A001", fanpage: "golden_home", state: "dry_run", used_at: at("00:05:00") }];
    const own = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots, settings: {} }));
    expect(own.slots).toEqual([{ sku: "A001", fanpage: "golden_home", slot_at: at("00:05:00"), already_reserved: true, run_no: 1, post: 1, video_file: null }]);
    const other = planOk(planSlots({ mode: "next_day", sku: "B002", fanpages: ["koko"], now: EVENING, slots, settings: {} }));
    expect(other.slots.map((slot) => slot.slot_at)).toEqual([at("00:20:00")]);
  });

  it("gives a SKU with 2 fanpages 2 consecutive slots", () => {
    const result = planOk(
      planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home", "homehub"], now: EVENING, slots: [reserved(at("00:05:00"))], settings: {} }),
    );
    expect(result.slots).toEqual([
      { sku: "A001", fanpage: "golden_home", slot_at: at("00:20:00"), already_reserved: false, run_no: 1, post: 1, video_file: null },
      { sku: "A001", fanpage: "homehub", slot_at: at("00:35:00"), already_reserved: false, run_no: 1, post: 1, video_file: null },
    ]);
    expect(result.message_vi).toContain("0:20 ngày 27/11");
    expect(result.message_vi).toContain("0:35 ngày 27/11");
  });

  it("returns the reserved slot of the same SKU and fanpage instead of a new one", () => {
    const slots = [reserved(at("00:05:00"), "OTHER"), reserved(at("00:20:00"), "A001", "golden_home")];
    const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home", "homehub"], now: EVENING, slots, settings: {} }));
    expect(result.slots).toEqual([
      { sku: "A001", fanpage: "golden_home", slot_at: at("00:20:00"), already_reserved: true, run_no: 1, post: 1, video_file: null },
      { sku: "A001", fanpage: "homehub", slot_at: at("00:35:00"), already_reserved: false, run_no: 1, post: 1, video_file: null },
    ]);
  });

  it("plans a fanpage listed twice only once", () => {
    const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home", "golden_home"], now: EVENING, slots: [], settings: {} }));
    expect(result.slots).toHaveLength(1);
  });

  it("follows start_time and interval_min from settings, numbers written as text too", () => {
    const settings = { start_time: "6:30", interval_min: "20", timezone: SCHEDULE_TIMEZONE };
    const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["a", "b"], now: EVENING, slots: [], settings }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("06:30:00"), at("06:50:00")]);
  });

  it("keeps 15 minutes from a slot that is off the grid", () => {
    // A row at 0:10 blocks both 0:05 and 0:20 (less than 15 minutes away).
    const result = planOk(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots: [reserved(at("00:10:00"))], settings: {} }));
    expect(result.slots[0]?.slot_at).toBe(at("00:35:00"));
  });
});

describe("planSlots now (SCH-1)", () => {
  it("rounds up to the next 15-minute mark", () => {
    const result = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-27T10:07:00+07:00", slots: [], settings: {} }));
    expect(result.slots[0]?.slot_at).toBe(at("10:15:00"));
  });

  it("counts a mark equal to now and rounds up a second after it", () => {
    const exact = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-27T03:15:00Z", slots: [], settings: {} }));
    expect(exact.slots[0]?.slot_at).toBe(at("10:15:00"));
    const after = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-27T10:15:01+07:00", slots: [], settings: {} }));
    expect(after.slots[0]?.slot_at).toBe(at("10:30:00"));
  });

  it("takes the earliest free marks after the shared queue", () => {
    const slots: ScheduleSlotRow[] = [reserved(at("10:15:00")), { ...reserved(at("10:30:00")), state: "used" }];
    const result = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home", "homehub"], now: at("10:07:00"), slots, settings: {} }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("10:45:00"), at("11:00:00")]);
    expect(result.message_vi).toContain("10:45 ngày 27/11");
  });

  it("always writes slot_at with the +07:00 offset", () => {
    const result = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-26T23:59:00Z", slots: [], settings: {} }));
    expect(result.slots[0]?.slot_at).toBe("2026-11-27T07:00:00+07:00");
    expect(result.slots[0]?.slot_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/);
  });
});

describe("planSlots refuses bad input", () => {
  const base = { mode: "next_day" as const, sku: "A001", fanpages: ["golden_home"], now: EVENING, slots: [] };

  it.each([
    [{ start_time: "25:00" }, "SCHEDULE_START_TIME_INVALID"],
    [{ start_time: "0h05" }, "SCHEDULE_START_TIME_INVALID"],
    [{ interval_min: 0 }, "SCHEDULE_INTERVAL_INVALID"],
    [{ interval_min: 121 }, "SCHEDULE_INTERVAL_INVALID"],
    [{ interval_min: "15.5" }, "SCHEDULE_INTERVAL_INVALID"],
    [{ timezone: "Asia/Ho_Chi_Minh" }, "SCHEDULE_TIMEZONE_UNSUPPORTED"],
  ])("settings %j gives %s", (settings, code) => {
    const result = planSlots({ ...base, settings });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe(code);
      expect(result.error.message_vi).not.toBe("");
      expect(result.error.action_vi).not.toBe("");
    }
  });

  it("refuses an unreadable now, an unreadable slot row and no fanpage", () => {
    expect(planSlots({ ...base, now: "hôm nay", settings: {} })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
    expect(planSlots({ ...base, slots: [reserved("xx")], settings: {} })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
    expect(planSlots({ ...base, fanpages: [], settings: {} })).toMatchObject({ ok: false, error: { code: "SCHEDULE_FANPAGES_EMPTY" } });
  });

  it("uses the defaults when a setting is empty", () => {
    const result = planOk(planSlots({ ...base, settings: { start_time: "", interval_min: null, timezone: "" } }));
    expect(result.slots[0]?.slot_at).toBe(at("00:05:00"));
  });
});

describe("dueSlots (SCH-1 catch-up)", () => {
  const first = reserved(at("00:05:00"), "A001");
  const second = reserved(at("00:20:00"), "B002");
  const third = reserved(at("00:35:00"), "C003");

  it("runs a slot exactly at now, on time", () => {
    const result = dueOk(dueSlots({ now: at("00:05:00"), slots: [first], settings: {} }));
    expect(result.due).toEqual([
      { sku: "A001", fanpage: "golden_home", slot_at: at("00:05:00"), run_at: at("00:05:00"), late_minutes: 0, late: false, warning_vi: null, run_no: 1, post: 1, video_file: null },
    ]);
    expect(result.next_slot_at).toBeNull();
  });

  it("runs only the first missed slot now, late, and keeps 15 minutes for the next", () => {
    const result = dueOk(dueSlots({ now: at("01:00:00"), slots: [third, first, second], settings: {} }));
    expect(result.due).toHaveLength(1);
    expect(result.due[0]).toMatchObject({ sku: "A001", slot_at: at("00:05:00"), run_at: at("01:00:00"), late_minutes: 55, late: true });
    expect(result.due[0]?.warning_vi).toContain("55 phút");
    expect(result.next_slot_at).toBe(at("01:15:00"));
  });

  it("runs the second missed slot 15 minutes after the latest post", () => {
    const slots: ScheduleSlotRow[] = [{ ...first, state: "used", used_at: at("01:00:00") }, second, third];
    expect(dueOk(dueSlots({ now: at("01:14:00"), slots, settings: {} })).due).toEqual([]);
    const result = dueOk(dueSlots({ now: at("01:15:00"), slots, settings: {} }));
    expect(result.due).toHaveLength(1);
    expect(result.due[0]).toMatchObject({ sku: "B002", run_at: at("01:15:00"), late_minutes: 55, late: true });
    expect(result.next_slot_at).toBe(at("01:30:00"));
  });

  it("does not drift when the post ran some seconds after the minute tick", () => {
    const slots: ScheduleSlotRow[] = [{ ...first, state: "used", used_at: at("00:05:40") }, second];
    const result = dueOk(dueSlots({ now: at("00:20:30"), slots, settings: {} }));
    expect(result.due[0]).toMatchObject({ sku: "B002", run_at: at("00:20:00"), late_minutes: 0, late: false, warning_vi: null });
  });

  it("measures spacing from slot_at when a used row has no used_at", () => {
    const slots: ScheduleSlotRow[] = [{ ...reserved(at("00:50:00"), "A001"), state: "used" }, reserved(at("00:35:00"), "B002")];
    const result = dueOk(dueSlots({ now: at("01:00:00"), slots, settings: {} }));
    expect(result.due).toEqual([]);
    expect(result.next_slot_at).toBe(at("01:05:00"));
  });

  it("is not late within the grace minutes", () => {
    expect(dueOk(dueSlots({ now: at("00:07:59"), slots: [first], settings: {} })).due[0]).toMatchObject({ late_minutes: 2, late: false });
    expect(dueOk(dueSlots({ now: at("00:08:00"), slots: [first], settings: {} })).due[0]).toMatchObject({ late_minutes: 3, late: true });
  });

  it("orders slots of the same time by sku then fanpage", () => {
    const slots = [reserved(at("00:05:00"), "B002", "a"), reserved(at("00:05:00"), "A001", "z"), reserved(at("00:05:00"), "A001", "b")];
    const result = dueOk(dueSlots({ now: at("00:05:00"), slots, settings: {} }));
    expect(result.due.map((slot) => `${slot.sku}/${slot.fanpage}`)).toEqual(["A001/b"]);
    expect(result.next_slot_at).toBe(at("00:20:00"));
  });

  it("ignores released slots and gives the next future slot", () => {
    const slots: ScheduleSlotRow[] = [{ ...first, state: "released" }, second];
    const result = dueOk(dueSlots({ now: at("00:10:00"), slots, settings: {} }));
    expect(result.due).toEqual([]);
    expect(result.next_slot_at).toBe(at("00:20:00"));
  });

  it("while dry run is on, a dry_run slot is never due again but keeps the spacing from its used_at", () => {
    const dry: ScheduleSlotRow = { ...first, state: "dry_run", used_at: at("00:05:00") };
    const alone = dueOk(dueSlots({ now: at("00:30:00"), slots: [dry], settings: {} }));
    expect(alone).toEqual({ ok: true, due: [], next_slot_at: null });
    expect(dueOk(dueSlots({ now: at("00:30:00"), slots: [dry], settings: {}, dry_run: true })).due).toEqual([]);
    const near: ScheduleSlotRow = reserved(at("00:10:00"), "B002");
    const waiting = dueOk(dueSlots({ now: at("00:12:00"), slots: [dry, near], settings: {} }));
    expect(waiting).toEqual({ ok: true, due: [], next_slot_at: at("00:20:00") });
    expect(dueOk(dueSlots({ now: at("00:20:00"), slots: [dry, near], settings: {} })).due[0]).toMatchObject({ sku: "B002", run_at: at("00:20:00"), late_minutes: 10, late: true });
  });

  it("once dry run is off, a dry_run slot is due again like a reserved one, late when its time has passed", () => {
    const dry: ScheduleSlotRow = { ...first, state: "dry_run", used_at: at("00:05:00") };
    const result = dueOk(dueSlots({ now: at("00:40:00"), slots: [dry, second], settings: {}, dry_run: false }));
    expect(result.due).toEqual([
      { sku: "A001", fanpage: "golden_home", slot_at: at("00:05:00"), run_at: at("00:40:00"), late_minutes: 35, late: true, warning_vi: expect.stringContaining("35 phút"), run_no: 1, post: 1, video_file: null },
    ]);
    expect(result.next_slot_at).toBe(at("00:55:00"));
    const onTime = dueOk(dueSlots({ now: at("00:05:30"), slots: [dry], settings: {}, dry_run: false }));
    expect(onTime.due[0]).toMatchObject({ sku: "A001", run_at: at("00:05:00"), late: false });
  });

  it("refuses an unreadable now, a bad used_at or bad settings", () => {
    expect(dueSlots({ now: "x", slots: [], settings: {} })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
    expect(dueSlots({ now: at("00:05:00"), slots: [], settings: { interval_min: -1 } })).toMatchObject({ ok: false, error: { code: "SCHEDULE_INTERVAL_INVALID" } });
    const badUsed: ScheduleSlotRow[] = [{ ...first, state: "used", used_at: "x" }];
    expect(dueSlots({ now: at("00:05:00"), slots: badUsed, settings: {} })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
  });
});
