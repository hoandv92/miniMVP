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
/** Rows of these SCH-1 tests are camp slots (ADS-1): the 0:05 queue with catch-up warnings now belongs to camps (SCH-2). */
const reserved = (slot_at: string, sku = "OLD1", fanpage = "golden_home"): ScheduleSlotRow => ({ slot_at, sku, fanpage, state: "reserved", kind: "ads" });
/** The 15-minute grid these tests were written for; the default is now 3 minutes (SCH-2). */
const S15 = { interval_min: 15 };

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
    expect(DEFAULT_INTERVAL_MIN).toBe(3);
    expect(SCHEDULE_TIMEZONE).toBe("Asia/Phnom_Penh");
    expect(LATE_GRACE_MIN).toBe(2);
  });
});

describe("planSlots next_day (SCH-1)", () => {
  it("gives 3 SKUs 0:05, 0:20 and 0:35 of the next day, each call seeing the slots reserved so far", () => {
    const slots: ScheduleSlotRow[] = [];
    const times: string[] = [];
    for (const sku of ["A001", "B002", "C003"]) {
      const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku, fanpages: ["golden_home"], now: EVENING, slots, settings: S15 }));
      for (const slot of result.slots) {
        slots.push({ sku: slot.sku, fanpage: slot.fanpage, slot_at: slot.slot_at, state: "reserved", kind: "ads" });
        times.push(slot.slot_at);
      }
    }
    expect(times).toEqual([at("00:05:00"), at("00:20:00"), at("00:35:00")]);
  });

  it("gives the same slot whatever offset `now` is written in", () => {
    const sameInstants = ["2026-11-26T22:00:00+07:00", "2026-11-26T15:00:00Z", "2026-11-26T17:00:00+02:00"];
    for (const now of sameInstants) {
      const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home"], now, slots: [], settings: S15 }));
      expect(result.slots[0]?.slot_at).toBe(at("00:05:00"));
    }
  });

  it("takes the next day of Phnom Penh, not of UTC", () => {
    // 18:00Z on 26/11 is already 1:00 on 27/11 in Phnom Penh.
    const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home"], now: "2026-11-26T18:00:00Z", slots: [], settings: S15 }));
    expect(result.slots[0]?.slot_at).toBe(at("00:05:00", "28"));
  });

  it("skips reserved and used slots of any SKU or fanpage and reuses a released one", () => {
    const slots: ScheduleSlotRow[] = [
      { slot_at: at("00:05:00"), sku: "X1", fanpage: "homehub", state: "used", kind: "ads" },
      { slot_at: "2026-11-26T17:20:00.000Z", sku: "X2", fanpage: "koko", state: "reserved", kind: "ads" },
      { slot_at: at("00:35:00"), sku: "X3", fanpage: "golden_home", state: "released", kind: "ads" },
    ];
    const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots, settings: S15 }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("00:35:00")]);
  });

  it("treats a dry_run slot as still reserved: taken for others, kept for its own SKU and fanpage", () => {
    const slots: ScheduleSlotRow[] = [{ slot_at: at("00:05:00"), sku: "A001", fanpage: "golden_home", state: "dry_run", used_at: at("00:05:00"), kind: "ads" }];
    const own = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots, settings: S15 }));
    expect(own.slots).toEqual([{ sku: "A001", fanpage: "golden_home", slot_at: at("00:05:00"), already_reserved: true, run_no: 1, post: 1, video_file: null }]);
    const other = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "B002", fanpages: ["koko"], now: EVENING, slots, settings: S15 }));
    expect(other.slots.map((slot) => slot.slot_at)).toEqual([at("00:20:00")]);
  });

  it("gives a SKU with 2 fanpages 2 consecutive slots", () => {
    const result = planOk(
      planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home", "homehub"], now: EVENING, slots: [reserved(at("00:05:00"))], settings: S15 }),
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
    const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home", "homehub"], now: EVENING, slots, settings: S15 }));
    expect(result.slots).toEqual([
      { sku: "A001", fanpage: "golden_home", slot_at: at("00:20:00"), already_reserved: true, run_no: 1, post: 1, video_file: null },
      { sku: "A001", fanpage: "homehub", slot_at: at("00:35:00"), already_reserved: false, run_no: 1, post: 1, video_file: null },
    ]);
  });

  it("plans a fanpage listed twice only once", () => {
    const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home", "golden_home"], now: EVENING, slots: [], settings: S15 }));
    expect(result.slots).toHaveLength(1);
  });

  it("follows start_time and interval_min from settings, numbers written as text too", () => {
    const settings = { start_time: "6:30", interval_min: "20", timezone: SCHEDULE_TIMEZONE };
    const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["a", "b"], now: EVENING, slots: [], settings }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("06:30:00"), at("06:50:00")]);
  });

  it("keeps 15 minutes from a slot that is off the grid", () => {
    // A row at 0:10 blocks both 0:05 and 0:20 (less than 15 minutes away).
    const result = planOk(planSlots({ mode: "next_day", kind: "ads", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots: [reserved(at("00:10:00"))], settings: S15 }));
    expect(result.slots[0]?.slot_at).toBe(at("00:35:00"));
  });
});

describe("planSlots now (SCH-1)", () => {
  it("rounds up to the next 15-minute mark", () => {
    const result = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-27T10:07:00+07:00", slots: [], settings: S15 }));
    expect(result.slots[0]?.slot_at).toBe(at("10:15:00"));
  });

  it("counts a mark equal to now and rounds up a second after it", () => {
    const exact = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-27T03:15:00Z", slots: [], settings: S15 }));
    expect(exact.slots[0]?.slot_at).toBe(at("10:15:00"));
    const after = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-27T10:15:01+07:00", slots: [], settings: S15 }));
    expect(after.slots[0]?.slot_at).toBe(at("10:30:00"));
  });

  it("takes the earliest free marks after the camp queue", () => {
    const slots: ScheduleSlotRow[] = [reserved(at("10:15:00")), { ...reserved(at("10:30:00")), state: "used" }];
    const result = planOk(planSlots({ mode: "now", kind: "ads", sku: "A001", fanpages: ["golden_home", "homehub"], now: at("10:07:00"), slots, settings: S15 }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("10:45:00"), at("11:00:00")]);
    expect(result.message_vi).toContain("10:45 ngày 27/11");
  });

  it("always writes slot_at with the +07:00 offset", () => {
    const result = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: "2026-11-26T23:59:00Z", slots: [], settings: S15 }));
    expect(result.slots[0]?.slot_at).toBe("2026-11-27T07:00:00+07:00");
    expect(result.slots[0]?.slot_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/);
  });
});

describe("planSlots refuses bad input", () => {
  const base = { mode: "next_day" as const, kind: "ads" as const, sku: "A001", fanpages: ["golden_home"], now: EVENING, slots: [] };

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
    expect(planSlots({ ...base, now: "hôm nay", settings: S15 })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
    expect(planSlots({ ...base, slots: [reserved("xx")], settings: S15 })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
    expect(planSlots({ ...base, fanpages: [], settings: S15 })).toMatchObject({ ok: false, error: { code: "SCHEDULE_FANPAGES_EMPTY" } });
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
    const result = dueOk(dueSlots({ now: at("00:05:00"), slots: [first], settings: S15 }));
    expect(result.due).toEqual([
      { sku: "A001", fanpage: "golden_home", kind: "ads", slot_at: at("00:05:00"), run_at: at("00:05:00"), late_minutes: 0, late: false, warning_vi: null, run_no: 1, post: 1, video_file: null },
    ]);
    expect(result.next_slot_at).toBeNull();
  });

  it("runs only the first missed slot now, late, and keeps 15 minutes for the next", () => {
    const result = dueOk(dueSlots({ now: at("01:00:00"), slots: [third, first, second], settings: S15 }));
    expect(result.due).toHaveLength(1);
    expect(result.due[0]).toMatchObject({ sku: "A001", slot_at: at("00:05:00"), run_at: at("01:00:00"), late_minutes: 55, late: true });
    expect(result.due[0]?.warning_vi).toContain("55 phút");
    expect(result.next_slot_at).toBe(at("01:15:00"));
  });

  it("runs the second missed slot 15 minutes after the latest post", () => {
    const slots: ScheduleSlotRow[] = [{ ...first, state: "used", used_at: at("01:00:00") }, second, third];
    expect(dueOk(dueSlots({ now: at("01:14:00"), slots, settings: S15 })).due).toEqual([]);
    const result = dueOk(dueSlots({ now: at("01:15:00"), slots, settings: S15 }));
    expect(result.due).toHaveLength(1);
    expect(result.due[0]).toMatchObject({ sku: "B002", run_at: at("01:15:00"), late_minutes: 55, late: true });
    expect(result.next_slot_at).toBe(at("01:30:00"));
  });

  it("does not drift when the post ran some seconds after the minute tick", () => {
    const slots: ScheduleSlotRow[] = [{ ...first, state: "used", used_at: at("00:05:40") }, second];
    const result = dueOk(dueSlots({ now: at("00:20:30"), slots, settings: S15 }));
    expect(result.due[0]).toMatchObject({ sku: "B002", run_at: at("00:20:00"), late_minutes: 0, late: false, warning_vi: null });
  });

  it("measures spacing from slot_at when a used row has no used_at", () => {
    const slots: ScheduleSlotRow[] = [{ ...reserved(at("00:50:00"), "A001"), state: "used" }, reserved(at("00:35:00"), "B002")];
    const result = dueOk(dueSlots({ now: at("01:00:00"), slots, settings: S15 }));
    expect(result.due).toEqual([]);
    expect(result.next_slot_at).toBe(at("01:05:00"));
  });

  it("is not late within the grace minutes", () => {
    expect(dueOk(dueSlots({ now: at("00:07:59"), slots: [first], settings: S15 })).due[0]).toMatchObject({ late_minutes: 2, late: false });
    expect(dueOk(dueSlots({ now: at("00:08:00"), slots: [first], settings: S15 })).due[0]).toMatchObject({ late_minutes: 3, late: true });
  });

  it("orders slots of the same time by sku then fanpage", () => {
    const slots = [reserved(at("00:05:00"), "B002", "a"), reserved(at("00:05:00"), "A001", "z"), reserved(at("00:05:00"), "A001", "b")];
    const result = dueOk(dueSlots({ now: at("00:05:00"), slots, settings: S15 }));
    expect(result.due.map((slot) => `${slot.sku}/${slot.fanpage}`)).toEqual(["A001/b"]);
    expect(result.next_slot_at).toBe(at("00:20:00"));
  });

  it("ignores released slots and gives the next future slot", () => {
    const slots: ScheduleSlotRow[] = [{ ...first, state: "released" }, second];
    const result = dueOk(dueSlots({ now: at("00:10:00"), slots, settings: S15 }));
    expect(result.due).toEqual([]);
    expect(result.next_slot_at).toBe(at("00:20:00"));
  });

  it("while dry run is on, a dry_run slot is never due again but keeps the spacing from its used_at", () => {
    const dry: ScheduleSlotRow = { ...first, state: "dry_run", used_at: at("00:05:00") };
    const alone = dueOk(dueSlots({ now: at("00:30:00"), slots: [dry], settings: S15 }));
    expect(alone).toEqual({ ok: true, due: [], next_slot_at: null });
    expect(dueOk(dueSlots({ now: at("00:30:00"), slots: [dry], settings: S15, dry_run: true })).due).toEqual([]);
    const near: ScheduleSlotRow = reserved(at("00:10:00"), "B002");
    const waiting = dueOk(dueSlots({ now: at("00:12:00"), slots: [dry, near], settings: S15 }));
    expect(waiting).toEqual({ ok: true, due: [], next_slot_at: at("00:20:00") });
    expect(dueOk(dueSlots({ now: at("00:20:00"), slots: [dry, near], settings: S15 })).due[0]).toMatchObject({ sku: "B002", run_at: at("00:20:00"), late_minutes: 10, late: true });
  });

  it("once dry run is off, a dry_run slot is due again like a reserved one, late when its time has passed", () => {
    const dry: ScheduleSlotRow = { ...first, state: "dry_run", used_at: at("00:05:00") };
    const result = dueOk(dueSlots({ now: at("00:40:00"), slots: [dry, second], settings: S15, dry_run: false }));
    expect(result.due).toEqual([
      { sku: "A001", fanpage: "golden_home", kind: "ads", slot_at: at("00:05:00"), run_at: at("00:40:00"), late_minutes: 35, late: true, warning_vi: expect.stringContaining("35 phút"), run_no: 1, post: 1, video_file: null },
    ]);
    expect(result.next_slot_at).toBe(at("00:55:00"));
    const onTime = dueOk(dueSlots({ now: at("00:05:30"), slots: [dry], settings: S15, dry_run: false }));
    expect(onTime.due[0]).toMatchObject({ sku: "A001", run_at: at("00:05:00"), late: false });
  });

  it("refuses an unreadable now, a bad used_at or bad settings", () => {
    expect(dueSlots({ now: "x", slots: [], settings: S15 })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
    expect(dueSlots({ now: at("00:05:00"), slots: [], settings: { interval_min: -1 } })).toMatchObject({ ok: false, error: { code: "SCHEDULE_INTERVAL_INVALID" } });
    const badUsed: ScheduleSlotRow[] = [{ ...first, state: "used", used_at: "x" }];
    expect(dueSlots({ now: at("00:05:00"), slots: badUsed, settings: S15 })).toMatchObject({ ok: false, error: { code: "SCHEDULE_TIME_INVALID" } });
  });
});

describe("post slots (SCH-2, amend 2026-12-03)", () => {
  const post = (slot_at: string, sku = "A001", fanpage = "golden_home"): ScheduleSlotRow => ({ slot_at, sku, fanpage, state: "reserved" });

  it("refuses next day for a post: a post always goes out now", () => {
    expect(planSlots({ mode: "next_day", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots: [], settings: {} })).toMatchObject({
      ok: false,
      error: { code: "SCHEDULE_POST_NEXT_DAY_REMOVED" },
    });
    expect(planSlots({ mode: "next_day", kind: "post", sku: "A001", fanpages: ["golden_home"], now: EVENING, slots: [], settings: {} })).toMatchObject({ ok: false });
  });

  it("takes the earliest free slot, 3 minutes apart by default, one per fanpage", () => {
    const result = planOk(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home", "homehub"], now: at("10:07:00"), slots: [post(at("10:09:00"), "OLD1")], settings: {} }));
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("10:12:00"), at("10:15:00")]);
  });

  it("is never late: a post run that took longer only pushes the next post back", () => {
    const slots: ScheduleSlotRow[] = [{ ...post(at("10:00:00"), "A001"), state: "used", used_at: at("10:00:00") }, post(at("10:03:00"), "B002"), post(at("10:06:00"), "C003")];
    const result = dueOk(dueSlots({ now: at("10:20:00"), slots, settings: {} }));
    expect(result.due).toHaveLength(1);
    expect(result.due[0]).toMatchObject({ sku: "B002", run_at: at("10:20:00"), late: false, warning_vi: null });
    expect(result.next_slot_at).toBe(at("10:23:00"));
  });

  it("refuses an unknown slot kind instead of guessing", () => {
    expect(dueSlots({ now: at("10:20:00"), slots: [{ ...post(at("10:00:00")), kind: "story" }], settings: {} })).toMatchObject({ ok: false, error: { code: "SCHEDULE_SLOT_KIND_INVALID" } });
  });
});

describe("camp queue apart from the post queue (ADS-1, P6 Task 6)", () => {
  const post = (slot_at: string, sku = "P001", fanpage = "golden_home", state: ScheduleSlotRow["state"] = "reserved"): ScheduleSlotRow => ({ slot_at, sku, fanpage, state });
  const camp = (slot_at: string, sku = "C001", fanpage = "golden_home", state: ScheduleSlotRow["state"] = "reserved"): ScheduleSlotRow => ({ slot_at, sku, fanpage, state, kind: "ads" });
  const plan = (input: Partial<Parameters<typeof planSlots>[0]>) =>
    planOk(planSlots({ mode: "now", kind: "ads", sku: "A001", fanpages: ["golden_home"], now: at("10:07:00"), slots: [], settings: {}, ...input }));

  it("camp now takes the earliest free camp slot: post slots neither take nor block it", () => {
    const result = plan({ fanpages: ["golden_home", "homehub"], slots: [post(at("10:09:00")), post(at("10:12:00"), "P002")] });
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("10:09:00"), at("10:12:00")]);
  });

  it("a post never waits for a camp slot", () => {
    const result = plan({ kind: "post", slots: [camp(at("10:09:00")), camp(at("10:12:00"), "C002", "homehub", "used")] });
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("10:09:00")]);
  });

  it("camp now keeps interval_min (3) from the previous camp slot", () => {
    const result = plan({ slots: [camp(at("10:08:00"), "C001", "koko", "used"), post(at("10:12:00"))] });
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("10:12:00")]);
  });

  it.each([
    ["at 0:30 after midnight", at("00:30:00")],
    ["exactly at midnight", at("00:00:00")],
    ["at 0:04, before today's 0:05", at("00:04:00")],
    ["at 23:59 the evening before", at("23:59:00", "26")],
  ])("camp 0:05 tomorrow chosen %s starts at 0:05 of the next calendar day", (_label, now) => {
    const day = now.startsWith("2026-11-26") ? "27" : "28";
    const result = plan({ mode: "next_day", now, fanpages: ["a", "b", "c"] });
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("00:05:00", day), at("00:08:00", day), at("00:11:00", day)]);
  });

  it("camp 0:05 tomorrow skips camp slots already reserved, not post slots", () => {
    const slots = [camp(at("00:05:00", "28")), post(at("00:08:00", "28")), camp(at("00:11:00", "28"), "C002", "koko", "dry_run")];
    const result = plan({ mode: "next_day", now: at("00:30:00"), slots });
    expect(result.slots.map((slot) => slot.slot_at)).toEqual([at("00:08:00", "28")]);
  });

  it("dedupes per (sku, fanpage, kind, run): a camp slot is not the post slot and two camp runs are two slots", () => {
    const campRun01 = camp(at("10:09:00"), "A001");
    const asPost = plan({ kind: "post", slots: [campRun01] });
    expect(asPost.slots[0]).toMatchObject({ already_reserved: false, slot_at: at("10:09:00") });
    const sameCamp = plan({ slots: [campRun01] });
    expect(sameCamp.slots[0]).toMatchObject({ already_reserved: true, slot_at: at("10:09:00"), run_no: 1 });
    const secondCamp = plan({ slots: [campRun01], run_no: 2 });
    expect(secondCamp.slots[0]).toMatchObject({ already_reserved: false, slot_at: at("10:12:00"), run_no: 2 });
    const postRun01 = post(at("10:09:00"), "A001");
    expect(plan({ slots: [postRun01] }).slots[0]).toMatchObject({ already_reserved: false, slot_at: at("10:09:00") });
  });

  it("refuses a slot row of an unknown kind instead of guessing its queue", () => {
    expect(planSlots({ mode: "now", sku: "A001", fanpages: ["golden_home"], now: at("10:07:00"), slots: [{ ...post(at("10:09:00")), kind: "story" }], settings: {} })).toMatchObject({
      ok: false,
      error: { code: "SCHEDULE_SLOT_KIND_INVALID" },
    });
    const released: ScheduleSlotRow = { ...post(at("10:09:00"), "P001", "golden_home", "released"), kind: "story" };
    expect(plan({ slots: [released] }).slots[0]?.slot_at).toBe(at("10:09:00"));
  });

  it("runs a due post and a due camp of the same minute, each with its own spacing, post first", () => {
    const result = dueOk(dueSlots({ now: at("10:00:20"), slots: [camp(at("10:00:00")), post(at("10:00:00"))], settings: {} }));
    expect(result.due.map((slot) => [slot.kind, slot.sku, slot.run_at, slot.late])).toEqual([
      ["post", "P001", at("10:00:00"), false],
      ["ads", "C001", at("10:00:00"), false],
    ]);
    expect(result.next_slot_at).toBeNull();
  });

  it("a recent run of one kind never delays the other kind", () => {
    const campRan: ScheduleSlotRow = { ...camp(at("09:59:00"), "C009", "golden_home", "used"), used_at: at("09:59:00") };
    const postRan: ScheduleSlotRow = { ...post(at("09:59:00"), "P009", "golden_home", "used"), used_at: at("09:59:30") };
    const postNow = dueOk(dueSlots({ now: at("10:00:00"), slots: [campRan, post(at("10:00:00"))], settings: {} }));
    expect(postNow).toEqual({ ok: true, due: [expect.objectContaining({ kind: "post", sku: "P001", run_at: at("10:00:00") })], next_slot_at: null });
    const campNow = dueOk(dueSlots({ now: at("10:00:00"), slots: [postRan, camp(at("10:00:00"))], settings: {} }));
    expect(campNow).toEqual({ ok: true, due: [expect.objectContaining({ kind: "ads", sku: "C001", run_at: at("10:00:00"), late: false })], next_slot_at: null });
    const both = dueOk(dueSlots({ now: at("10:00:00"), slots: [campRan, postRan, post(at("10:00:00")), camp(at("10:00:00"))], settings: {} }));
    expect(both).toEqual({ ok: true, due: [], next_slot_at: at("10:02:00") });
  });

  it("answers one queue when asked for a kind; next_slot_at is the next slot of that queue", () => {
    const slots = [post(at("10:10:00")), camp(at("10:05:00")), camp(at("10:20:00"), "C002")];
    expect(dueOk(dueSlots({ now: at("10:00:00"), slots, settings: {} })).next_slot_at).toBe(at("10:05:00"));
    expect(dueOk(dueSlots({ now: at("10:00:00"), slots, settings: {}, kind: "post" })).next_slot_at).toBe(at("10:10:00"));
    const camps = dueOk(dueSlots({ now: at("10:05:00"), slots, settings: {}, kind: "ads" }));
    expect(camps.due.map((slot) => slot.sku)).toEqual(["C001"]);
    expect(camps.next_slot_at).toBe(at("10:20:00"));
  });

  it("catches camps up 3 minutes apart after the machine was off, each with a late warning", () => {
    const slots = [camp(at("00:05:00"), "A001"), camp(at("00:08:00"), "B002"), camp(at("00:11:00"), "C003"), post(at("00:30:00"))];
    const first = dueOk(dueSlots({ now: at("01:00:10"), slots, settings: {}, kind: "ads" }));
    expect(first.due).toHaveLength(1);
    expect(first.due[0]).toMatchObject({ kind: "ads", sku: "A001", run_at: at("01:00:00"), late_minutes: 55, late: true });
    expect(first.due[0]?.warning_vi).toContain("55 phút");
    expect(first.next_slot_at).toBe(at("01:03:00"));
    const firstRan: ScheduleSlotRow = { ...camp(at("00:05:00"), "A001", "golden_home", "used"), used_at: at("01:00:10") };
    const ran: ScheduleSlotRow[] = [firstRan, ...slots.slice(1), { ...post(at("01:01:00"), "P002", "golden_home", "used"), used_at: at("01:01:00") }];
    expect(dueOk(dueSlots({ now: at("01:02:59"), slots: ran, settings: {}, kind: "ads" })).due).toEqual([]);
    const second = dueOk(dueSlots({ now: at("01:03:00"), slots: ran, settings: {}, kind: "ads" }));
    expect(second.due[0]).toMatchObject({ sku: "B002", run_at: at("01:03:00"), late_minutes: 55, late: true });
    expect(second.next_slot_at).toBe(at("01:06:00"));
  });

  it("refuses an unknown kind on a used row too: it would not know which queue to space", () => {
    expect(dueSlots({ now: at("10:00:00"), slots: [{ ...post(at("09:59:00"), "P001", "golden_home", "used"), kind: "story" }], settings: {} })).toMatchObject({
      ok: false,
      error: { code: "SCHEDULE_SLOT_KIND_INVALID" },
    });
  });
});
