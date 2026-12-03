import { describe, expect, it } from "vitest";
import { LaunchStep, launchFinish, launchInputs, launchTarget, planLaunch } from "../src/logic/launch.js";

/** LCH-2 (amend 2026-12-02): launch_runner posts the run, post and video its slot belongs to. */
const NOW = "2026-12-03T00:20:10+07:00";
const settings = { telegram_chat_id: "77" };
const REEL_ID = "2202886183639873";
const skus = [{ sku: "GF393", status: "launching", video_file: "video/GF393_04.mp4" }];
const run01Used = { id: 1, slot_at: "2026-11-28T00:05:00+07:00", sku: "GF393", fanpage: "steelman", state: "used" as const, used_at: "2026-11-28T00:05:00+07:00" };
const run02 = { id: 2, slot_at: "2026-12-03T00:20:00+07:00", sku: "GF393", fanpage: "steelman", state: "reserved" as const, used_at: null, run_no: 2, post: 1, video_file: "video/GF393_05.mp4" };
const postTask = (run: number, status: string) => ({ task_id: `GF393-post-${String(run).padStart(2, "0")}`, sku: "GF393", type: "post", run_no: run, status });

function targetOk(result: ReturnType<typeof launchTarget>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  if (!result.run) throw new Error(`expected a run, got ${result.reason}`);
  return result;
}

describe("launchTarget with post runs", () => {
  it("hands over the run, post and video of the slot", () => {
    const out = targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [run01Used, run02], skus, tasks: [postTask(1, "done"), postTask(2, "running")] }));
    expect(out.target).toMatchObject({ sku: "GF393", fanpage: "steelman", slot_id: 2, run_no: 2, post: 1, video_file: "video/GF393_05.mp4" });
  });

  it("names the run's task (errors block it, not the SKU) and the checks.json of the slot's post (Task 10)", () => {
    const tasks = [postTask(2, "running")];
    expect(targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [run02], skus, tasks })).target).toMatchObject({ task_id: "GF393-post-02", checks_path: "03_content/checks.json" });
    const post02 = { ...run02, post: 2 };
    expect(targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [post02], skus, tasks })).target).toMatchObject({ post: 2, checks_path: "03_content/post_02/checks.json" });
    const old = { ...run02, run_no: undefined, post: undefined, video_file: undefined, id: 3 };
    expect(targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [old], skus })).target).toMatchObject({ run_no: 1, task_id: null, checks_path: "03_content/checks.json" });
  });

  it("a P5 slot is run 01, post 01, with skus.video_file", () => {
    const old = { ...run02, run_no: undefined, post: undefined, video_file: undefined, id: 3 };
    const out = targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [old], skus }));
    expect(out.target).toMatchObject({ slot_id: 3, run_no: 1, post: 1, video_file: "video/GF393_04.mp4" });
  });

  it("a run NN slot follows its post task, not skus.status: a blocked SKU does not hold it, a blocked task does", () => {
    const blockedSku = [{ ...skus[0], status: "blocked" }];
    expect(targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [run02], skus: blockedSku, tasks: [postTask(2, "running")] })).target.run_no).toBe(2);
    for (const status of ["blocked", "queued", "waiting", "done", "cancelled"]) {
      expect(launchTarget({ now: NOW, execution_id: "9", settings, slots: [run02], skus, tasks: [postTask(2, status)] })).toMatchObject({ ok: true, run: false, reason: "idle" });
    }
    expect(launchTarget({ now: NOW, execution_id: "9", settings, slots: [run02], skus, tasks: [] })).toMatchObject({ ok: true, run: false, reason: "idle" });
  });

  it("without task rows (launch_runner before Task 10) a run NN slot follows skus.status like run 01", () => {
    expect(targetOk(launchTarget({ now: NOW, execution_id: "9", settings, slots: [run02], skus })).target.run_no).toBe(2);
  });

  it("a run NN slot needs its own video", () => {
    const noVideo = { ...run02, video_file: null };
    expect(launchTarget({ now: NOW, execution_id: "9", settings, slots: [noVideo], skus, tasks: [postTask(2, "running")] })).toMatchObject({ ok: false, sku: "GF393", task_id: "GF393-post-02", error: { code: "LAUNCH_VIDEO_FILE_MISSING" } });
    // Run 01 has no task tag: its errors keep blocking the SKU, as before.
    const run01NoVideo = launchTarget({ now: NOW, execution_id: "9", settings, slots: [{ ...run02, run_no: null, video_file: null }], skus: [{ ...skus[0], video_file: "" }] });
    expect(run01NoVideo).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_VIDEO_FILE_MISSING" } });
    expect(run01NoVideo).not.toHaveProperty("task_id");
  });

  it("refuses a slot with a garbage run", () => {
    expect(launchTarget({ now: NOW, execution_id: "9", settings, slots: [{ ...run02, run_no: "x" }], skus })).toMatchObject({ ok: false, error: { code: "SCHEDULE_SLOT_RUN_INVALID" } });
  });
});

const FANPAGES = JSON.stringify({ steelman: { display_name: "SteelMan", facebook_page_id: "61594042516099", ad_account_id: "1" } });
const videos = { video: [{ name: "GF393_05.mp4", path: "video/GF393_05.mp4", bytes: 5_000_000 }], source: [] };

describe("launchInputs of post NN", () => {
  it("returns the Vietnamese post of the chosen post for post_history (post 01: 03_content/post_vi.txt)", () => {
    const checks02 = { ok: true, fanpages: [{ fanpage: "steelman", ok: true, files: ["03_content/post_02/post_km.txt"] }] };
    const out = launchInputs({ sku: "GF393", fanpage: "steelman", dry_run: true, fanpages_json_text: FANPAGES, checks: checks02, post: 2, videos, video_file: "video/GF393_05.mp4" });
    expect(out).toMatchObject({ ok: true, post_path: "03_content/post_02/post_km.txt", post_vi_path: "03_content/post_02/post_vi.txt" });
    const checks01 = { ok: true, fanpages: [{ fanpage: "steelman", ok: true, files: ["03_content/post_km.txt"] }] };
    expect(launchInputs({ sku: "GF393", fanpage: "steelman", dry_run: true, fanpages_json_text: FANPAGES, checks: checks01, videos, video_file: "video/GF393_05.mp4" })).toMatchObject({ ok: true, post_vi_path: "03_content/post_vi.txt" });
  });
});

const POST_KM = "សួស្តី\n\n(GF393)";
const target = { slot_at: "2026-12-03T00:20:00+07:00", run_at: "2026-12-03T00:20:00+07:00", late: false, late_minutes: 0, warning_vi: null };
const inputs = { page_id: "61594042516099", page_name: "SteelMan", post_path: "03_content/post_km.txt", video: { name: "GF393_05.mp4", path: "video/GF393_05.mp4", bytes: 5_000_000, file_type: "video/mp4" } };
const planBase = { sku: "GF393", fanpage: "steelman", dry_run: false, now: NOW, rows: [] as Record<string, unknown>[], post_km: POST_KM, target, inputs };
/** GF393's P5 rows: the real Reel, then a dry run of run 01. */
const p5Rows = [
  { id: 1, idempotency_key: "GF393:steelman:video_upload", state: "done", external_id: `${REEL_ID}:4417`, created_at: "2026-11-27T10:00:00+07:00", updated_at: "2026-11-27T10:00:00+07:00" },
  { id: 2, idempotency_key: "GF393:steelman:post", state: "done", external_id: REEL_ID, created_at: "2026-11-27T10:05:00+07:00", updated_at: "2026-11-27T10:05:00+07:00" },
];

function planOk(result: ReturnType<typeof planLaunch>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result;
}

describe("planLaunch per post run", () => {
  it("run 01 of GF393 still reads the P5 rows: the Reel is done, nothing is posted again", () => {
    const out = planOk(planLaunch({ ...planBase, rows: p5Rows }));
    expect(out).toMatchObject({ next: LaunchStep.CheckVideo, post_video_id: REEL_ID, keys: { video_upload: "GF393:steelman:video_upload", post: "GF393:steelman:post" } });
  });

  it("run 02 on the same fanpage is a new post with its own keys", () => {
    const out = planOk(planLaunch({ ...planBase, rows: p5Rows, run_no: 2, post: 1 }));
    expect(out).toMatchObject({ next: LaunchStep.Upload, keys: { video_upload: "GF393:steelman:video_upload:02", post: "GF393:steelman:post:02" } });
    expect(out.records.post).toMatchObject({ idempotency_key: "GF393:steelman:post:02", state: "started" });
  });

  it("a retry of run 02 after its post is done only waits for the video", () => {
    const rows = [...p5Rows, { id: 3, idempotency_key: "GF393:steelman:video_upload:02", state: "done", external_id: "9002:5000" }, { id: 4, idempotency_key: "GF393:steelman:post:02", state: "done", external_id: "9002" }];
    expect(planOk(planLaunch({ ...planBase, rows, run_no: 2 }))).toMatchObject({ next: LaunchStep.CheckVideo, post_video_id: "9002" });
  });

  it("dry run of run 02 writes its own rows and its own file; DRY_RUN rows of run 02 do not block run 03 or a real run 02", () => {
    const dry = planOk(planLaunch({ ...planBase, dry_run: true, rows: p5Rows, run_no: 2, post: 2 }));
    expect(dry.records_now.map((r) => [r.idempotency_key, r.external_id])).toEqual([
      ["GF393:steelman:video_upload:02", "DRY_RUN"],
      ["GF393:steelman:post:02", "DRY_RUN"],
    ]);
    expect(dry.dry_run_file?.path).toBe("04_launch/dry_run_20261203_002010_run_02.json");
    expect(dry.dry_run_file?.content).toMatchObject({ run_no: 2, post: 2 });
    const dryRows = dry.records_now.map((r, i) => ({ id: 10 + i, ...r }));
    expect(planOk(planLaunch({ ...planBase, dry_run: true, rows: [...p5Rows, ...dryRows], run_no: 3 })).records_now).toHaveLength(2);
    expect(planOk(planLaunch({ ...planBase, rows: [...p5Rows, ...dryRows], run_no: 2 })).next).toBe(LaunchStep.Upload);
    // Run 01 keeps its file name; its content names the run too.
    const dry01 = planOk(planLaunch({ ...planBase, dry_run: true }));
    expect(dry01.dry_run_file?.path).toBe("04_launch/dry_run_20261203_002010.json");
    expect(dry01.dry_run_file?.content).toMatchObject({ run_no: 1, post: 1 });
  });
});

const finishTarget = { ...target, sku_status: "launching", slots: [] as Record<string, unknown>[] };
const finishBase = { sku: "GF393", fanpage: "steelman", page_name: "SteelMan", dry_run: false, now: NOW, target: finishTarget, post_id: "9002", video_id: "9002", post_vi: "Mở đầu mới\nThân bài", history: [] as { post_id: string }[], post_kind: "reel" as const };

describe("launchFinish of a post run", () => {
  it("run NN leaves the SKU's main status alone and names the run in the notice", () => {
    const out = launchFinish({ ...finishBase, run_no: 2, post: 1, target: { ...finishTarget, sku_status: "blocked" } });
    expect(out).toMatchObject({ ok: true, run_no: 2, sku_status: "blocked", update_sku: false, slot: { state: "used" }, history_row: { post_id: "9002", opening_line: "Mở đầu mới" } });
    expect(out.ok && out.notice_vi).toMatch(/lượt đăng 02 · bài 01/);
    const run01 = launchFinish({ ...finishBase });
    expect(run01).toMatchObject({ ok: true, run_no: 1, sku_status: "launching", update_sku: true });
  });

  it("post_done counts only the slots of the same run (P5 slots are run 01)", () => {
    const thisRun = { sku: "GF393", fanpage: "steelman", slot_at: target.slot_at, state: "reserved", run_no: 2 };
    const p5Koko = { sku: "GF393", fanpage: "koko", slot_at: "2026-12-03T00:35:00+07:00", state: "reserved" };
    const slots = [thisRun, p5Koko];
    expect(launchFinish({ ...finishBase, run_no: 2, target: { ...finishTarget, slots } })).toMatchObject({ ok: true, post_done: true });
    expect(launchFinish({ ...finishBase, target: { ...finishTarget, slots: [p5Koko, { ...thisRun, fanpage: "x" }] } })).toMatchObject({ ok: true, post_done: false });
    const both02 = [thisRun, { ...p5Koko, run_no: 2 }];
    expect(launchFinish({ ...finishBase, run_no: 2, target: { ...finishTarget, slots: both02 } })).toMatchObject({ ok: true, post_done: false });
  });

  // Task 10 (changed from Task 9's "never ends the task"): a /post run that stayed running for ever in dry run would hold the
  // post lane of the SKU, and every later /post would wait behind it. The run ends once each of its slots has been dry-run.
  it("a dry run of run NN keeps the SKU status and ends the run's task when every slot of the run has been dry-run", () => {
    const dryPath = "04_launch/dry_run_20261203_002010_run_02.json";
    const thisSlot = { sku: "GF393", fanpage: "steelman", slot_at: target.slot_at, state: "reserved", run_no: 2 };
    const out = launchFinish({ ...finishBase, dry_run: true, run_no: 2, dry_run_path: dryPath, target: { ...finishTarget, slots: [thisSlot] } });
    expect(out).toMatchObject({ ok: true, post_done: true, update_sku: false, slot: { state: "dry_run" } });
    expect(out.ok && out.notice_vi).toMatch(/lượt đăng 02/);
    expect(out.ok && out.notice_vi).toMatch(/\/post GF393/);
    // Another slot of the run still reserved: not yet; one already dry-run: done; a slot of run 01 does not count.
    const koko = { ...thisSlot, fanpage: "koko", slot_at: "2026-12-03T00:35:00+07:00" };
    expect(launchFinish({ ...finishBase, dry_run: true, run_no: 2, dry_run_path: dryPath, target: { ...finishTarget, slots: [thisSlot, koko] } })).toMatchObject({ ok: true, post_done: false });
    expect(launchFinish({ ...finishBase, dry_run: true, run_no: 2, dry_run_path: dryPath, target: { ...finishTarget, slots: [thisSlot, { ...koko, state: "dry_run" }] } })).toMatchObject({ ok: true, post_done: true });
    expect(launchFinish({ ...finishBase, dry_run: true, run_no: 2, dry_run_path: dryPath, target: { ...finishTarget, slots: [thisSlot, { ...koko, run_no: null }] } })).toMatchObject({ ok: true, post_done: true });
    // Unknown slots (an old body without them): not known, not done.
    expect(launchFinish({ ...finishBase, dry_run: true, run_no: 2, dry_run_path: dryPath, target: { ...finishTarget, slots: undefined } })).toMatchObject({ ok: true, post_done: false });
  });

  it("a dry run of run 01 (default flow) ends its task once no slot is reserved and keeps its notice", () => {
    const out = launchFinish({ ...finishBase, dry_run: true, dry_run_path: "04_launch/dry_run_20261203_002010.json", target: { ...finishTarget, slots: [] } });
    expect(out).toMatchObject({ ok: true, run_no: 1, post_done: true, update_sku: true, sku_status: "launching" });
    expect(out.ok && out.notice_vi).toMatch(/SKU GF393 vẫn ở launching/);
  });
});
