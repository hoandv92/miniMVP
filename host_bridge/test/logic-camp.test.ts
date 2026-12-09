import { describe, expect, it } from "vitest";
import { CampAction, DRY_RUN_POST_REF, campAfterPost, campFinish, campPostRef } from "../src/logic/camp.js";
import { launchTarget } from "../src/logic/launch.js";

// P6 Task 12 (ADS-1): launch_runner runs camp slots; the post of run 01 queues its camp.
const EXEC = "1301";
const settings = { telegram_chat_id: "77", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" };
const NOW = "2026-12-04T10:07:20+07:00";
const NEXT_MARK = "2026-12-04T10:09:00+07:00";
const TOMORROW = "2026-12-05T00:05:00+07:00";
const adsTask = (run: number, status: string, input: Record<string, unknown> = { fanpage: "steelman", post_run: 1 }) => ({
  task_id: `GF393-ads-${String(run).padStart(2, "0")}`,
  sku: "GF393",
  type: "ads",
  run_no: run,
  status,
  input: JSON.stringify(input),
  updated_at: "2026-12-04T09:00:00+07:00",
});
const campSlot = (over: Record<string, unknown> = {}) => ({
  id: 31,
  slot_at: NEXT_MARK,
  sku: "GF393",
  fanpage: "steelman",
  state: "reserved" as const,
  used_at: null,
  kind: "ads",
  run_no: 1,
  post: 1,
  video_file: "video/clip.mp4",
  ...over,
});
const postSlot = (over: Record<string, unknown> = {}) => ({ id: 11, slot_at: NEXT_MARK, sku: "H013", fanpage: "koko", state: "reserved" as const, used_at: null, ...over });
const skus = [
  { sku: "GF393", status: "launching", video_file: "video/clip.mp4" },
  { sku: "H013", status: "scheduled", video_file: "video/h.mp4" },
];

function runOk(result: ReturnType<typeof launchTarget>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  if (!result.run) throw new Error(`expected a run, got ${result.reason}`);
  return result;
}

describe("launchTarget picks camp slots of running ads tasks (ADS-1, P6 Task 12)", () => {
  const at = "2026-12-04T10:09:20+07:00";

  it("a due camp slot of a running ads task is the target: kind ads, its task, its video, the row to mark", () => {
    const out = runOk(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot()], skus, tasks: [adsTask(1, "running")] }));
    expect(out.target).toMatchObject({ kind: "ads", sku: "GF393", fanpage: "steelman", slot_id: 31, slot_state: "reserved", run_no: 1, task_id: "GF393-ads-01", video_file: "video/clip.mp4", late: false, warning_vi: null });
    expect(out.lock_value.startsWith(`${EXEC}|`)).toBe(true);
  });

  it("a post target says kind post", () => {
    const out = runOk(launchTarget({ now: at, execution_id: EXEC, settings, slots: [postSlot()], skus }));
    expect(out.target).toMatchObject({ kind: "post", sku: "H013", task_id: null });
  });

  it("skips a camp slot whose ads task is queued, waiting, blocked, done, cancelled or missing, and without tasks at all", () => {
    for (const status of ["queued", "waiting", "blocked", "done", "cancelled"]) {
      expect(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot()], skus, tasks: [adsTask(1, status)] }), status).toMatchObject({ ok: true, run: false, reason: "idle" });
    }
    expect(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot()], skus, tasks: [adsTask(2, "running")] })).toMatchObject({ run: false, reason: "idle" });
    expect(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot()], skus })).toMatchObject({ run: false, reason: "idle" });
  });

  it("the ads lane does not follow skus.status: a camp runs while the SKU row is blocked", () => {
    const blocked = [{ sku: "GF393", status: "blocked", video_file: "" }];
    expect(runOk(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot()], skus: blocked, tasks: [adsTask(1, "running")] })).target).toMatchObject({ kind: "ads", slot_id: 31 });
  });

  it("a post slot and a camp slot due together run one after the other: the post first, the camp at the next run", () => {
    const tasks = [adsTask(1, "running")];
    const first = runOk(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot(), postSlot()], skus, tasks }));
    expect(first.target).toMatchObject({ kind: "post", slot_id: 11 });
    const posted = postSlot({ state: "dry_run", used_at: NEXT_MARK });
    const second = runOk(launchTarget({ now: "2026-12-04T10:13:10+07:00", execution_id: "1302", settings, slots: [campSlot(), posted], skus, tasks }));
    expect(second.target).toMatchObject({ kind: "ads", slot_id: 31 });
    // The lock is shared: while the post run holds it, the camp waits (never in parallel).
    const lock = `${EXEC}|2026-12-04T11:14:20+07:00`;
    expect(launchTarget({ now: "2026-12-04T10:10:10+07:00", execution_id: "1302", settings: { ...settings, launch_lock: lock }, slots: [campSlot(), posted], skus, tasks })).toMatchObject({ run: false, reason: "locked" });
  });

  it("a camp slot run late (machine off) carries the catch-up warning", () => {
    const out = runOk(launchTarget({ now: "2026-12-05T08:00:10+07:00", execution_id: EXEC, settings, slots: [campSlot({ slot_at: TOMORROW })], skus, tasks: [adsTask(1, "running")] }));
    expect(out.target).toMatchObject({ kind: "ads", late: true, late_minutes: 475 });
    expect(out.target.warning_vi).toContain("475 phút");
  });

  it("dry run off: a dry-run camp slot of a running ads task is due again", () => {
    const real = { ...settings, meta_dry_run: "false" };
    const out = runOk(launchTarget({ now: at, execution_id: EXEC, settings: real, slots: [campSlot({ state: "dry_run", used_at: NEXT_MARK })], skus, tasks: [adsTask(1, "running")] }));
    expect(out.target).toMatchObject({ kind: "ads", slot_state: "dry_run" });
    expect(launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot({ state: "dry_run", used_at: NEXT_MARK })], skus, tasks: [adsTask(1, "running")] })).toMatchObject({ run: false });
  });

  it("a camp slot without a video blocks its ads task (the ad set name needs the video), never the SKU", () => {
    const out = launchTarget({ now: at, execution_id: EXEC, settings, slots: [campSlot({ video_file: "" })], skus, tasks: [adsTask(1, "running")] });
    expect(out).toMatchObject({ ok: false, sku: "GF393", task_id: "GF393-ads-01", error: { code: "LAUNCH_CAMP_VIDEO_MISSING" } });
  });
});

describe("campAfterPost: the post of run 01 opens task ads and reserves its camp slot (ADS-1)", () => {
  const base = { sku: "GF393", fanpage: "steelman", run_no: 1, dry_run: false, now: NOW, schedule_mode: "now", post_id: "6159_122", video_file: "video/clip.mp4", settings, slots: [] as ReturnType<typeof campSlot>[], tasks: [] as ReturnType<typeof adsTask>[] };

  it("Camp chạy ngay: task ads 01 running and the earliest free camp slot, with the post and the video", () => {
    const out = campAfterPost(base);
    expect(out).toMatchObject({ ok: true, action: CampAction.Open, task_id: "GF393-ads-01", run_no: 1, camp_schedule: "now", release_slot_ids: [] });
    if (!out.ok) throw new Error("expected ok");
    expect(out.slot).toEqual({ sku: "GF393", fanpage: "steelman", kind: "ads", slot_at: NEXT_MARK, state: "reserved", run_no: 1, post: 1, video_file: "video/clip.mp4" });
    expect(out.changes).toEqual([{ type: "ads", run_no: 1, status: "running", step: "scheduled", input: { fanpage: "steelman", post_run: 1, post_id: "6159_122", video: "video/clip.mp4", camp_schedule: "now" } }]);
    expect(out.notice_vi).toContain("Camp chạy ngay");
  });

  it("the camp queue is its own: post slots do not take a camp slot, camp slots of other SKUs do", () => {
    const slots = [{ ...postSlot(), slot_at: NEXT_MARK }, campSlot({ sku: "H013", fanpage: "koko", id: 40 })];
    const out = campAfterPost({ ...base, slots });
    expect(out).toMatchObject({ ok: true, slot: { slot_at: "2026-12-04T10:12:00+07:00" } });
  });

  it("Camp 0:05 ngày mai: 0:05 of the next calendar day, also when chosen after midnight", () => {
    expect(campAfterPost({ ...base, schedule_mode: "tomorrow" })).toMatchObject({ ok: true, camp_schedule: "tomorrow", slot: { slot_at: TOMORROW } });
    expect(campAfterPost({ ...base, schedule_mode: "tomorrow", now: "2026-12-05T00:30:00+07:00" })).toMatchObject({ ok: true, slot: { slot_at: "2026-12-06T00:05:00+07:00" } });
  });

  it("no usable choice (blank, the old post value next_day, anything else) never spends at once: 0:05 tomorrow with a warning", () => {
    for (const mode of [null, "", "next_day", "later"]) {
      const out = campAfterPost({ ...base, schedule_mode: mode });
      expect(out, String(mode)).toMatchObject({ ok: true, action: CampAction.Open, camp_schedule: "tomorrow", slot: { slot_at: TOMORROW } });
      if (!out.ok) throw new Error("expected ok");
      expect(out.notice_vi).toContain("⚠️");
      expect(out.notice_vi).toContain("Camp 0:05 ngày mai");
    }
  });

  it("each fanpage of run 01 gets its own ads task: the next fanpage takes the next run and queues behind the running one", () => {
    const out = campAfterPost({ ...base, fanpage: "koko", tasks: [adsTask(1, "running")], slots: [campSlot()] });
    expect(out).toMatchObject({ ok: true, action: CampAction.Open, task_id: "GF393-ads-02", run_no: 2, slot: { fanpage: "koko", run_no: 2, slot_at: "2026-12-04T10:12:00+07:00" } });
    if (!out.ok) throw new Error("expected ok");
    expect(out.changes[0]).toMatchObject({ type: "ads", run_no: 2, status: "queued", input: { fanpage: "koko", post_run: 1 } });
    expect(out.notice_vi).toContain("xếp hàng");
  });

  it("a post run NN >= 02 never opens a camp (ADS-2: only /ads does)", () => {
    for (const run_no of [2, 7]) {
      expect(campAfterPost({ ...base, run_no })).toEqual({ ok: true, action: CampAction.None, task_id: null, run_no: null, changes: [], slot: null, release_slot_ids: [], camp_schedule: null, notice_vi: null });
    }
  });

  it("a dry-run post opens the camp too (a dry-run camp later), without a post id", () => {
    const out = campAfterPost({ ...base, dry_run: true, post_id: null });
    expect(out).toMatchObject({ ok: true, action: CampAction.Open, task_id: "GF393-ads-01", slot: { run_no: 1 } });
    if (!out.ok) throw new Error("expected ok");
    expect(out.changes[0]?.input).toEqual({ fanpage: "steelman", post_run: 1, post_id: "", video: "video/clip.mp4", camp_schedule: "now" });
  });

  it("the fanpage already has the ads task of run 01: a second dry run or a repeat changes nothing", () => {
    const tasks = [adsTask(1, "running", { fanpage: "steelman", post_run: 1, post_id: "" })];
    expect(campAfterPost({ ...base, dry_run: true, post_id: null, tasks, slots: [campSlot()] })).toMatchObject({ ok: true, action: CampAction.None, changes: [], slot: null });
    const realDone = [adsTask(1, "done", { fanpage: "steelman", post_run: 1, post_id: "6159_122" })];
    expect(campAfterPost({ ...base, tasks: realDone, slots: [campSlot({ state: "used", used_at: NEXT_MARK })] })).toMatchObject({ ok: true, action: CampAction.None, slot: null });
  });

  it("a cancelled ads task of run 01 is never reopened", () => {
    expect(campAfterPost({ ...base, tasks: [adsTask(1, "cancelled")], slots: [campSlot({ state: "dry_run" })] })).toMatchObject({ ok: true, action: CampAction.None, changes: [] });
  });

  it("the real post after a dry run reopens the same ads task: the dry-run slot is released and a new slot follows the choice", () => {
    const tasks = [adsTask(1, "done", { fanpage: "steelman", post_run: 1, post_id: "", video: "video/clip.mp4", camp_schedule: "tomorrow" })];
    const dry = campSlot({ id: 31, slot_at: "2026-12-04T00:05:00+07:00", state: "dry_run", used_at: "2026-12-04T00:05:00+07:00" });
    const out = campAfterPost({ ...base, schedule_mode: "tomorrow", tasks, slots: [dry] });
    expect(out).toMatchObject({ ok: true, action: CampAction.Reopen, task_id: "GF393-ads-01", run_no: 1, release_slot_ids: [31], slot: { run_no: 1, slot_at: TOMORROW } });
    if (!out.ok) throw new Error("expected ok");
    expect(out.changes).toEqual([{ type: "ads", run_no: 1, status: "running", step: "scheduled", input: { fanpage: "steelman", post_run: 1, post_id: "6159_122", video: "video/clip.mp4", camp_schedule: "tomorrow" } }]);
  });

  it("reopening while another ads task of the SKU runs queues it", () => {
    const tasks = [adsTask(1, "done"), adsTask(2, "running", { fanpage: "koko", post_id: "6159_9" })];
    expect(campAfterPost({ ...base, tasks, slots: [campSlot({ state: "dry_run" })] })).toMatchObject({ ok: true, action: CampAction.Reopen, changes: [{ run_no: 1, status: "queued" }] });
  });

  it("a blocked ads task (its camp found no real post) is reopened and keeps its reserved slot", () => {
    const out = campAfterPost({ ...base, tasks: [adsTask(1, "blocked")], slots: [campSlot()] });
    expect(out).toMatchObject({ ok: true, action: CampAction.Reopen, slot: null, release_slot_ids: [], changes: [{ status: "running", input: { post_id: "6159_122" } }] });
  });

  it("the real post while the camp still waits: only the post id is added, the slot and the status stay", () => {
    const tasks = [adsTask(2, "queued", { fanpage: "steelman", post_run: 1, post_id: "", camp_schedule: "now" })];
    const out = campAfterPost({ ...base, tasks, slots: [campSlot({ run_no: 2 })] });
    expect(out).toMatchObject({ ok: true, action: CampAction.Update, task_id: "GF393-ads-02", slot: null, release_slot_ids: [], changes: [{ type: "ads", run_no: 2, status: "queued", input: { post_id: "6159_122", camp_schedule: "now" } }] });
  });

  it("an /ads task on the same fanpage (no post_run) is not run 01's", () => {
    const tasks = [adsTask(1, "running", { fanpage: "steelman", post_id: "6159_1" })];
    expect(campAfterPost({ ...base, tasks, slots: [campSlot()] })).toMatchObject({ ok: true, action: CampAction.Open, task_id: "GF393-ads-02", changes: [{ status: "queued" }] });
  });

  it("refuses what it cannot decide: a real post without id, no video, a bad SKU, a bad setting", () => {
    expect(campAfterPost({ ...base, post_id: "" })).toMatchObject({ ok: false, sku: "GF393", error: { code: "CAMP_POST_ID_MISSING" } });
    expect(campAfterPost({ ...base, video_file: "" })).toMatchObject({ ok: false, error: { code: "CAMP_VIDEO_MISSING" } });
    expect(campAfterPost({ ...base, sku: "bad sku" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(campAfterPost({ ...base, settings: { ...settings, interval_min: "0" } })).toMatchObject({ ok: false, error: { code: "SCHEDULE_INTERVAL_INVALID" } });
  });
});

describe("campPostRef: the post the camp slot advertises comes from post_history (ADS-1)", () => {
  const history = [
    { sku: "GF393", fanpage: "steelman", post_id: "61594042516099_122" },
    { sku: "GF393", fanpage: "steelman", post_id: "2202886183639873" },
  ];
  const base = { sku: "GF393", fanpage: "steelman", run_no: 1, dry_run: false, history, tasks: [adsTask(1, "running", { fanpage: "steelman", post_run: 1, post_id: "61594042516099_122" })] };

  it("a post id with `_` goes as post_id, a digits-only id (Reel, video) as video_id", () => {
    expect(campPostRef(base)).toEqual({ ok: true, task_id: "GF393-ads-01", post_id: "61594042516099_122", video_id: null });
    const reel = [adsTask(1, "running", { fanpage: "steelman", post_run: 1, post_id: "2202886183639873" })];
    expect(campPostRef({ ...base, tasks: reel })).toEqual({ ok: true, task_id: "GF393-ads-01", post_id: null, video_id: "2202886183639873" });
  });

  it("real run: no post id, or one post_history does not hold for that fanpage, blocks the ads task (no other post is picked)", () => {
    const none = [adsTask(1, "running", { fanpage: "steelman", post_run: 1, post_id: "" })];
    expect(campPostRef({ ...base, tasks: none })).toMatchObject({ ok: false, sku: "GF393", task_id: "GF393-ads-01", error: { code: "CAMP_POST_MISSING", action_vi: expect.stringContaining("tự mở lại") } });
    // A /ads task (no post_run) on a dry-run post is never reopened: only a new /ads on a real post helps.
    const fromAds = [adsTask(1, "running", { fanpage: "steelman", post_id: "" })];
    const adsOut = campPostRef({ ...base, tasks: fromAds });
    expect(adsOut).toMatchObject({ ok: false, error: { code: "CAMP_POST_MISSING", action_vi: expect.stringContaining("/ads GF393") } });
    expect(adsOut.ok ? "" : adsOut.error.action_vi).not.toContain("tự mở lại");
    expect(campPostRef({ ...base, history: [] })).toMatchObject({ ok: false, task_id: "GF393-ads-01", error: { code: "CAMP_POST_NOT_IN_HISTORY" } });
    expect(campPostRef({ ...base, history: [{ ...history[0], fanpage: "koko" }] })).toMatchObject({ ok: false, error: { code: "CAMP_POST_NOT_IN_HISTORY" } });
    const odd = [adsTask(1, "running", { fanpage: "steelman", post_run: 1, post_id: "abc" })];
    expect(campPostRef({ ...base, tasks: odd, history: [{ ...history[0], post_id: "abc" }] })).toMatchObject({ ok: false, error: { code: "CAMP_POST_ID_INVALID" } });
  });

  it("dry run without a real post: the dry-run marker, so the camp is only written to the dry-run file", () => {
    const none = [adsTask(1, "running", { fanpage: "steelman", post_run: 1, post_id: "" })];
    expect(campPostRef({ ...base, dry_run: true, tasks: none })).toEqual({ ok: true, task_id: "GF393-ads-01", post_id: DRY_RUN_POST_REF, video_id: null });
    expect(campPostRef({ ...base, dry_run: true })).toMatchObject({ ok: true, post_id: "61594042516099_122" });
  });

  it("no ads task for the slot: refused", () => {
    expect(campPostRef({ ...base, tasks: [] })).toMatchObject({ ok: false, task_id: "GF393-ads-01", error: { code: "CAMP_TASK_MISSING" } });
  });
});

describe("campFinish: the camp slot after meta_ads (ADS-1)", () => {
  const target = { slot_at: TOMORROW, run_at: TOMORROW, late: false, late_minutes: 0 };

  it("a real camp uses the slot, a dry-run camp marks it dry_run (due again once dry run is off); used_at = run_at", () => {
    expect(campFinish({ sku: "GF393", fanpage: "steelman", run_no: 1, dry_run: false, target })).toEqual({ ok: true, slot: { state: "used", used_at: TOMORROW }, notice_vi: null });
    expect(campFinish({ sku: "GF393", fanpage: "steelman", run_no: 1, dry_run: true, target })).toEqual({ ok: true, slot: { state: "dry_run", used_at: TOMORROW }, notice_vi: null });
  });

  it("a late camp tells Bắp Đại Ca it ran late", () => {
    const out = campFinish({ sku: "GF393", fanpage: "steelman", run_no: 2, dry_run: false, target: { ...target, run_at: "2026-12-05T08:00:00+07:00", late: true, late_minutes: 475 } });
    expect(out).toMatchObject({ ok: true, slot: { state: "used", used_at: "2026-12-05T08:00:00+07:00" } });
    if (!out.ok) throw new Error("expected ok");
    expect(out.notice_vi).toContain("⚠️");
    expect(out.notice_vi).toContain("475 phút");
    expect(out.notice_vi).toContain("quảng cáo 02");
  });
});

describe("launchTarget names the row of a slot whose slot_at carries milliseconds (diagnose 2026-12-09)", () => {
  // schedule_slots ids 8 (H027) and 11 (H0414): slot_at written with milliseconds stayed `reserved` after the camp ran,
  // because the target slot_at lost them and no row matched, so launch_runner updated `id = null`.
  it("returns the slot id when slot_at has milliseconds", () => {
    const slot = campSlot({ slot_at: "2026-12-04T03:08:51.435Z" });
    const out = runOk(launchTarget({ now: "2026-12-04T10:09:20+07:00", execution_id: EXEC, settings, slots: [slot], skus, tasks: [adsTask(1, "running")] }));
    expect(out.target).toMatchObject({ kind: "ads", sku: "GF393", slot_id: 31 });
  });
});

describe("launchTarget refuses a due slot it cannot match to a row (diagnose 2026-12-09)", () => {
  it("camp slot: unmatched row stops with a tagged error instead of running and marking nothing", () => {
    const out = launchTarget({ now: "2026-12-04T10:09:20+07:00", execution_id: EXEC, settings, slots: [campSlot({ id: null })], skus, tasks: [adsTask(1, "running")] });
    expect(out.ok).toBe(false);
  });
});
