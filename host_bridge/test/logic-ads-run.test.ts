import { describe, expect, it } from "vitest";
import { adsChoices, adsStart } from "../src/logic/ads-run.js";
import type { ScheduleSlotRow } from "../src/logic/schedule.js";
import type { TaskRow } from "../src/logic/tasks.js";

/** ADS-2 (P6 Task 13): /ads SKU lists the posted posts, then one ads task NN for the chosen post and camp schedule. */
const NOW = "2026-12-03T15:00:00+07:00";
const history = [
  { sku: "GF393", fanpage: "steelman", post_id: "1001_500", posted_at: "2026-12-01T00:06:00+07:00", opening_line: "a" },
  { sku: "GF393", fanpage: "koko", post_id: "2202886183639873", posted_at: "2026-12-02T10:01:00+07:00", opening_line: "b" },
  { sku: "H013", fanpage: "steelman", post_id: "1001_900", posted_at: "2026-12-02T11:00:00+07:00", opening_line: "c" },
];
const used = (slot_at: string, fanpage: string, used_at: string, extra: Partial<ScheduleSlotRow> = {}): ScheduleSlotRow => ({ slot_at, sku: "GF393", fanpage, state: "used", used_at, ...extra });
const slots: ScheduleSlotRow[] = [
  // run 01 on steelman (P5 row: video = skus.video_file)
  used("2026-12-01T00:05:00+07:00", "steelman", "2026-12-01T00:05:00+07:00"),
  // run 02 on koko with its own video
  used("2026-12-02T10:00:00+07:00", "koko", "2026-12-02T10:00:00+07:00", { run_no: 2, post: 2, video_file: "video/GF393_05.mp4" }),
  // a camp slot never names the video of a post
  used("2026-12-02T10:03:00+07:00", "koko", "2026-12-02T10:03:00+07:00", { kind: "ads", run_no: 1, video_file: "video/other.mp4" }),
];
const base = { sku: "gf393", history, slots, sku_video_file: "video/GF393_01.mp4", dry_run: false };

function choicesOk(result: ReturnType<typeof adsChoices>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result;
}

describe("adsChoices (ADS-2)", () => {
  it("lists the SKU's real posts newest first with fanpage, time and video, and asks the camp schedule next", () => {
    const out = choicesOk(adsChoices(base));
    expect(out.posts).toEqual([
      { choice: "a1", fanpage: "koko", post_id: "2202886183639873", video_file: "video/GF393_05.mp4", posted_at: "2026-12-02T10:01:00+07:00", dry_run: false, label: "koko · 10:01 ngày 2/12 · GF393_05" },
      { choice: "a2", fanpage: "steelman", post_id: "1001_500", video_file: "video/GF393_01.mp4", posted_at: "2026-12-01T00:06:00+07:00", dry_run: false, label: "steelman · 0:06 ngày 1/12 · GF393_01" },
    ]);
    expect(out.post_buttons).toEqual([
      { label: "koko · 10:01 ngày 2/12 · GF393_05", choice: "a1" },
      { label: "steelman · 0:06 ngày 1/12 · GF393_01", choice: "a2" },
    ]);
    expect(out.camp_buttons).toEqual([
      { label: "Camp chạy ngay", choice: "now" },
      { label: "Camp 0:05 ngày mai", choice: "next" },
    ]);
    expect(out.text_vi).toMatch(/Quảng cáo bài đã đăng · SKU GF393/);
    // P6 Task 14: the approvals stage of both questions (no task exists yet; Huỷ closes only the dialogue).
    expect(out.stage).toBe("ads_choice");
  });

  it("adds the dry-run post slots, marked chạy thử, only while dry run is on", () => {
    const dry = [...slots, { slot_at: "2026-12-03T14:00:00+07:00", sku: "GF393", fanpage: "steelman", state: "dry_run" as const, used_at: "2026-12-03T14:00:00+07:00", run_no: 3, video_file: "video/GF393_07.mp4" }];
    const on = choicesOk(adsChoices({ ...base, slots: dry, dry_run: true }));
    expect(on.posts[0]).toMatchObject({ choice: "a1", fanpage: "steelman", post_id: "", dry_run: true, video_file: "video/GF393_07.mp4", label: "steelman · 14:00 ngày 3/12 · GF393_07 · chạy thử" });
    expect(choicesOk(adsChoices({ ...base, slots: dry })).posts.some((post) => post.dry_run)).toBe(false);
  });

  it("never offers a post whose video it cannot tell, and says why", () => {
    const out = choicesOk(adsChoices({ ...base, sku_video_file: "" }));
    expect(out.posts.map((post) => post.fanpage)).toEqual(["koko"]);
    expect(out.text_vi).toMatch(/steelman.*không biết video/);
  });

  it("keeps the 9 newest posts as buttons", () => {
    const many = Array.from({ length: 11 }, (_, index) => ({ sku: "GF393", fanpage: "steelman", post_id: `1001_${index + 1}`, posted_at: `2026-11-${String(index + 10)}T09:00:00+07:00` }));
    const manySlots = many.map((row) => used(row.posted_at, "steelman", row.posted_at));
    const out = choicesOk(adsChoices({ ...base, history: many, slots: manySlots }));
    expect(out.post_buttons).toHaveLength(9);
    expect(out.posts[0]?.post_id).toBe("1001_11");
    expect(out.text_vi).toMatch(/9 bài mới nhất trong 11/);
  });

  it("refuses a SKU without any posted post and a bad SKU", () => {
    expect(adsChoices({ ...base, sku: "H018" })).toMatchObject({ ok: false, error: { code: "ADS_NO_POSTS" } });
    expect(adsChoices({ ...base, sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
  });
});

describe("adsStart (ADS-2)", () => {
  const posts = choicesOk(adsChoices(base)).posts;
  const start = { sku: "GF393", posts, choice: "a2", camp_choice: "next", tasks: [] as TaskRow[], slots: [] as ScheduleSlotRow[], now: NOW, dry_run: false };

  it("opens task ads NN for the chosen post with its fanpage, post id, video and camp schedule; the SKU row is untouched", () => {
    expect(adsStart(start)).toMatchObject({
      ok: true,
      camp_schedule: "tomorrow",
      plan_mode: "next_day",
      fanpage: "steelman",
      task: { task_id: "GF393-ads-01", type: "ads", status: "running", input: JSON.stringify({ fanpage: "steelman", post_id: "1001_500", video: "video/GF393_01.mp4", camp_schedule: "tomorrow" }) },
    });
    expect(adsStart({ ...start, camp_choice: "now" })).toMatchObject({ camp_schedule: "now", plan_mode: "now" });
  });

  it("queues behind a running ads task of the SKU", () => {
    const running = { task_id: "GF393-ads-01", sku: "GF393", type: "ads", run_no: 1, status: "running", step: "", round: 0, input: "{}", last_error: "", status_before_block: "", created_at: NOW, updated_at: NOW };
    expect(adsStart({ ...start, tasks: [running] })).toMatchObject({ ok: true, task: { task_id: "GF393-ads-02", status: "queued" } });
  });

  it("refuses an unknown or expired post choice, a bad camp choice, and a dry-run post once dry run is off", () => {
    expect(adsStart({ ...start, choice: "a9" })).toMatchObject({ ok: false, error: { code: "ADS_CHOICE_INVALID" } });
    expect(adsStart({ ...start, choice: "expired" })).toMatchObject({ ok: false, error: { code: "ADS_CHOICE_INVALID" } });
    expect(adsStart({ ...start, camp_choice: "later" })).toMatchObject({ ok: false, error: { code: "CAMP_SCHEDULE_INVALID" } });
    const dryPosts = [{ ...posts[0]!, post_id: "", dry_run: true }];
    expect(adsStart({ ...start, posts: dryPosts, choice: "a1" })).toMatchObject({ ok: false, error: { code: "ADS_POST_DRY_ONLY" } });
    expect(adsStart({ ...start, posts: dryPosts, choice: "a1", dry_run: true })).toMatchObject({ ok: true, task: { input: expect.stringContaining('"post_id":""') } });
  });
});

describe("adsStart: the camp slot and the task_track change of the new ads task (ADS-2, P6 Task 14)", () => {
  const posts = choicesOk(adsChoices(base)).posts;
  const start = { sku: "GF393", posts, choice: "a2", camp_choice: "now", tasks: [] as TaskRow[], slots: [] as ScheduleSlotRow[], now: NOW, dry_run: false };
  const camp = (extra: Partial<ScheduleSlotRow> & { id?: unknown }): ScheduleSlotRow & { id?: unknown } => ({
    slot_at: "2026-12-03T15:00:00+07:00",
    sku: "H013",
    fanpage: "steelman",
    state: "reserved",
    kind: "ads",
    run_no: 1,
    post: 1,
    video_file: "video/H013_01.mp4",
    ...extra,
  });
  function startOk(result: ReturnType<typeof adsStart>) {
    if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
    return result;
  }

  it("Camp chạy ngay: the earliest free camp slot, 3 minutes from the other camps; post slots never take it", () => {
    const out = startOk(adsStart({ ...start, slots: [camp({}), { slot_at: "2026-12-03T15:03:00+07:00", sku: "H013", fanpage: "koko", state: "reserved" }] }));
    expect(out.slot).toEqual({ sku: "GF393", fanpage: "steelman", kind: "ads", slot_at: "2026-12-03T15:03:00+07:00", state: "reserved", run_no: 1, post: 1, video_file: "video/GF393_01.mp4" });
    expect(out.release_slot_ids).toEqual([]);
    expect(out.message_vi).toMatch(/Camp chạy ngay: ô camp 15:03 ngày 3\/12/);
  });

  it("Camp 0:05 ngày mai: from 0:05 of the next calendar day, even when chosen after midnight", () => {
    const out = startOk(adsStart({ ...start, camp_choice: "next" }));
    expect(out.slot).toMatchObject({ slot_at: "2026-12-04T00:05:00+07:00", run_no: 1 });
    const night = startOk(adsStart({ ...start, camp_choice: "next", now: "2026-12-04T00:30:00+07:00" }));
    expect(night.slot).toMatchObject({ slot_at: "2026-12-05T00:05:00+07:00" });
  });

  it("the task waits for its slot at step scheduled; task_track gets the row as a change (input as an object)", () => {
    const out = startOk(adsStart(start));
    expect(out.task).toMatchObject({ task_id: "GF393-ads-01", status: "running", step: "scheduled" });
    expect(out.changes).toEqual([
      { type: "ads", run_no: 1, status: "running", step: "scheduled", input: { fanpage: "steelman", post_id: "1001_500", video: "video/GF393_01.mp4", camp_schedule: "now" } },
    ]);
  });

  it("a queued task still reserves its slot (it runs late, with the catch-up warning, once its lane frees) and says it waits", () => {
    const running = { task_id: "GF393-ads-01", sku: "GF393", type: "ads", run_no: 1, status: "running", step: "scheduled", round: 0, input: "{}", last_error: "", status_before_block: "", created_at: NOW, updated_at: NOW };
    const out = startOk(adsStart({ ...start, tasks: [running] }));
    expect(out).toMatchObject({ queued: true, slot: { run_no: 2 }, changes: [{ run_no: 2, status: "queued", step: "scheduled" }] });
    expect(out.message_vi).toMatch(/xếp hàng sau: quảng cáo 01/);
  });

  it("releases the camp slots a failed earlier /ads left for this run (no task row holds it) and plans afresh", () => {
    const orphanOther = camp({ id: 7, sku: "GF393", fanpage: "koko", run_no: 1, video_file: "video/GF393_05.mp4" });
    const orphanSame = camp({ id: 8, sku: "GF393", fanpage: "steelman", run_no: 1, slot_at: "2026-12-03T18:00:00+07:00", video_file: "video/GF393_09.mp4" });
    const kept = [camp({ id: 9, sku: "GF393", fanpage: "koko", run_no: 2 }), camp({ id: 10, sku: "GF393", run_no: 1, state: "released" }), { ...camp({ id: 11, sku: "GF393", run_no: 1 }), kind: null }];
    const out = startOk(adsStart({ ...start, slots: [orphanOther, orphanSame, ...kept] }));
    expect(out.release_slot_ids).toEqual([7, 8]);
    // The orphans no longer hold their time: the new slot is the earliest, with this post's own video.
    expect(out.slot).toMatchObject({ slot_at: "2026-12-03T15:03:00+07:00", fanpage: "steelman", video_file: "video/GF393_01.mp4" });
  });

  it("a refused schedule setting opens nothing", () => {
    expect(adsStart({ ...start, settings: { interval_min: "0" } })).toMatchObject({ ok: false, error: { code: expect.stringMatching(/^SCHEDULE_/) } });
  });
});
