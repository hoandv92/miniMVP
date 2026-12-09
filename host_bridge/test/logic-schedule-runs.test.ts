import { describe, expect, it } from "vitest";
import { type ScheduleSlotRow, dueSlots, planSlots, slotRunOf } from "../src/logic/schedule.js";

/** LCH-2, SCH-1: a slot carries the post run, the post and the video it posts; rows without them are run 01, post 01. */
const EVENING = "2026-11-26T22:00:00+07:00";
const at = (time: string, day = "27") => `2026-11-${day}T${time}+07:00`;

describe("slotRunOf", () => {
  it("reads run_no, post and video_file, with the P5 defaults for rows without them", () => {
    expect(slotRunOf({ slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "reserved" })).toEqual({ ok: true, run_no: 1, post: 1, video_file: null });
    expect(slotRunOf({ slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "reserved", run_no: null, post: "", video_file: "  " })).toEqual({ ok: true, run_no: 1, post: 1, video_file: null });
    expect(slotRunOf({ slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "reserved", run_no: 2, post: "3", video_file: "video/b.mp4" })).toEqual({ ok: true, run_no: 2, post: 3, video_file: "video/b.mp4" });
  });

  it("refuses a run or post that is set but not 1..99 instead of posting the wrong content", () => {
    for (const run_no of [0, 100, 1.5, "x", -1]) {
      expect(slotRunOf({ slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "reserved", run_no })).toMatchObject({ ok: false, error: { code: "SCHEDULE_SLOT_RUN_INVALID" } });
    }
    expect(slotRunOf({ slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "reserved", post: 0 })).toMatchObject({ ok: false, error: { code: "SCHEDULE_SLOT_RUN_INVALID" } });
  });
});

describe("planSlots with a post run (LCH-2)", () => {
  /** A camp slot (ADS-1): the 0:05 next-day queue is the camp queue (SCH-2). */
  const run01: ScheduleSlotRow = { slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "reserved", kind: "ads" };

  it("a new run on a fanpage gets its own slot even while run 01 still holds one there; the shared queue keeps 15 minutes", () => {
    const result = planSlots({ mode: "next_day", kind: "ads", sku: "GF393", fanpages: ["steelman"], now: EVENING, slots: [run01], settings: { interval_min: 15 }, run_no: 2, post: 1, video_file: "video/new.mp4" });
    expect(result).toMatchObject({ ok: true, slots: [{ sku: "GF393", fanpage: "steelman", slot_at: at("00:20:00"), already_reserved: false, run_no: 2, post: 1, video_file: "video/new.mp4" }] });
  });

  it("the same run keeps its reserved slot (a retry never reserves twice)", () => {
    const run02: ScheduleSlotRow = { ...run01, slot_at: at("00:20:00"), run_no: 2, post: 1, video_file: "video/new.mp4" };
    const result = planSlots({ mode: "now", kind: "ads", sku: "GF393", fanpages: ["steelman"], now: EVENING, slots: [run01, run02], settings: { interval_min: 15 }, run_no: 2, post: 1, video_file: "video/new.mp4" });
    expect(result).toMatchObject({ ok: true, slots: [{ slot_at: at("00:20:00"), already_reserved: true, run_no: 2 }] });
  });

  it("without a run the plan is run 01 as before (video_watch), post 01, video unknown", () => {
    const result = planSlots({ mode: "next_day", kind: "ads", sku: "GF393", fanpages: ["steelman"], now: EVENING, slots: [run01], settings: { interval_min: 15 } });
    expect(result).toMatchObject({ ok: true, slots: [{ slot_at: at("00:05:00"), already_reserved: true, run_no: 1, post: 1, video_file: null }] });
  });

  it("refuses a bad run on a slot row", () => {
    const bad: ScheduleSlotRow = { ...run01, run_no: "abc" };
    expect(planSlots({ mode: "next_day", kind: "ads", sku: "GF393", fanpages: ["steelman"], now: EVENING, slots: [bad], settings: { interval_min: 15 } })).toMatchObject({ ok: false, error: { code: "SCHEDULE_SLOT_RUN_INVALID" } });
  });
});

describe("dueSlots carries the run of the slot", () => {
  it("returns run_no, post and video_file of each due slot (defaults for P5 rows)", () => {
    const old: ScheduleSlotRow = { slot_at: at("00:05:00"), sku: "GF393", fanpage: "steelman", state: "used", used_at: at("00:05:00") };
    const next: ScheduleSlotRow = { slot_at: at("00:20:00"), sku: "GF393", fanpage: "steelman", state: "reserved", run_no: 2, post: 2, video_file: "video/b.mp4" };
    const result = dueSlots({ now: at("00:20:10"), slots: [old, next], settings: { interval_min: 15 } });
    expect(result).toMatchObject({ ok: true, due: [{ sku: "GF393", fanpage: "steelman", run_no: 2, post: 2, video_file: "video/b.mp4", late: false }] });
    const legacy = dueSlots({ now: at("00:05:10"), slots: [{ ...old, state: "reserved", used_at: null }], settings: { interval_min: 15 } });
    expect(legacy).toMatchObject({ ok: true, due: [{ run_no: 1, post: 1, video_file: null }] });
  });
});
