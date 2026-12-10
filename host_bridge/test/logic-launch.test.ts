import { describe, expect, it } from "vitest";
import {
  FailureOutcome,
  GRAPH_API_BASE,
  LAUNCH_LOCK_LEASE_MIN,
  LaunchStep,
  MAX_STATUS_UNREADABLE_POLLS,
  MAX_TRANSFER_CALLS,
  MAX_UPLOAD_ATTEMPTS,
  MetaStep,
  RESUME_PROBE_BYTES,
  SubStage,
  VIDEO_CHUNK_MAX_BYTES,
  VIDEO_PROCESSING_MAX_MIN,
  launchFinish,
  launchInputs,
  launchTarget,
  metaReply,
  postIdFromPermalink,
  planLaunch,
} from "../src/logic/launch.js";

const NOW = "2026-11-28T00:05:20+07:00";
const EXEC = "1201";
const baseSettings = { telegram_chat_id: "77", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" };
const slot = (sku: string, fanpage: string, slot_at: string, state: "reserved" | "used" | "dry_run" = "reserved", id: unknown = undefined, used_at: string | null = null) => ({
  id,
  slot_at,
  sku,
  fanpage,
  state,
  used_at,
});
const sku = (code: string, status = "scheduled", video_file = "video/clip.mp4") => ({ sku: code, status, video_file });

function targetOk(result: ReturnType<typeof launchTarget>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  if (!result.run) throw new Error(`expected a run, got ${result.reason}`);
  return result;
}

describe("launchTarget (SCH-1, P5 Task 8)", () => {
  const slots = [slot("GF393", "steelman", "2026-11-28T00:05:00+07:00", "reserved", 11), slot("H013", "koko", "2026-11-28T00:20:00+07:00", "reserved", 12)];
  const skus = [sku("GF393"), sku("H013")];

  it("picks the due slot, defaults to a dry run and takes the lock for the lease", () => {
    const out = targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: baseSettings, slots, skus }));
    expect(out.dry_run).toBe(true);
    expect(out.target).toMatchObject({ sku: "GF393", fanpage: "steelman", slot_id: 11, slot_at: "2026-11-28T00:05:00+07:00", run_at: "2026-11-28T00:05:00+07:00", late: false, video_file: "video/clip.mp4", sku_status: "scheduled" });
    const [owner, until] = out.lock_value.split("|");
    expect(owner).toBe(EXEC);
    expect(Date.parse(until as string) - Date.parse(NOW)).toBe(LAUNCH_LOCK_LEASE_MIN * 60_000);
    expect(out.chat_id).toBe("77");
    expect(out.next_slot_at).toBe("2026-11-28T00:20:00+07:00");
  });

  it("does nothing while launch_paused is true, even with a due slot", () => {
    const out = launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_paused: "true" }, slots, skus });
    expect(out).toMatchObject({ ok: true, run: false, reason: "paused" });
  });

  it("waits while another run holds a live lock; its own, expired or unreadable locks do not stop it", () => {
    const live = `999|2026-11-28T00:30:00+07:00`;
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_lock: live }, slots, skus })).toMatchObject({ ok: true, run: false, reason: "locked" });
    expect(targetOk(launchTarget({ now: NOW, execution_id: "999", settings: { ...baseSettings, launch_lock: live }, slots, skus })).target.sku).toBe("GF393");
    expect(targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_lock: "999|2026-11-28T00:01:00+07:00" }, slots, skus })).run).toBe(true);
    expect(targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_lock: "garbage" }, slots, skus })).run).toBe(true);
    expect(targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_lock: "" }, slots, skus })).run).toBe(true);
  });

  it("answers idle with the next slot when nothing is due", () => {
    const out = launchTarget({ now: "2026-11-27T23:00:00+07:00", execution_id: EXEC, settings: baseSettings, slots, skus });
    expect(out).toMatchObject({ ok: true, run: false, reason: "idle", next_slot_at: "2026-11-28T00:05:00+07:00" });
  });

  it("skips slots of a blocked or unknown SKU so the queue keeps moving", () => {
    const out = targetOk(launchTarget({ now: "2026-11-28T00:21:00+07:00", execution_id: EXEC, settings: baseSettings, slots: [...slots, slot("ZZZ1", "koko", "2026-11-28T00:05:00+07:00")], skus: [sku("GF393", "blocked"), sku("H013", "launching")] }));
    expect(out.target).toMatchObject({ sku: "H013", fanpage: "koko", slot_id: 12, sku_status: "launching" });
  });

  it("keeps catch-up spacing from used slots; a post slot is never late (SCH-2)", () => {
    const used = slot("OLD1", "koko", "2026-11-27T23:50:00+07:00", "used", 9, "2026-11-28T00:00:00+07:00");
    const out = targetOk(launchTarget({ now: "2026-11-28T00:40:10+07:00", execution_id: EXEC, settings: baseSettings, slots: [used, ...slots], skus }));
    expect(out.target).toMatchObject({ sku: "GF393", run_at: "2026-11-28T00:40:00+07:00", late: false, late_minutes: 35, warning_vi: null });
  });

  it("a real run no longer needs meta_app_id (chunked upload on the Page); unreadable switches are refused", () => {
    const real = targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, meta_dry_run: " FALSE " }, slots, skus }));
    expect(real.dry_run).toBe(false);
    expect("app_id" in real).toBe(false);
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, meta_dry_run: "maybe" }, slots, skus })).toMatchObject({ ok: false, error: { code: "LAUNCH_SETTING_INVALID" } });
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_paused: "1" }, slots, skus })).toMatchObject({ ok: false, error: { code: "LAUNCH_SETTING_INVALID" } });
  });

  it("refuses a run without a chat to tell, and blocks a due SKU without a video file", () => {
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" }, slots, skus })).toMatchObject({ ok: false, sku: null, error: { code: "LAUNCH_CHAT_ID_MISSING" } });
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: baseSettings, slots, skus: [sku("GF393", "scheduled", ""), sku("H013")] })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_VIDEO_FILE_MISSING" } });
  });

  it("dry run: a slot already dry-run is not picked again; the queue moves on with the usual spacing", () => {
    const dry = slot("GF393", "steelman", "2026-11-28T00:05:00+07:00", "dry_run", 11, "2026-11-28T00:05:00+07:00");
    const h013 = slot("H013", "koko", "2026-11-28T00:20:00+07:00", "reserved", 12);
    expect(launchTarget({ now: "2026-11-28T00:06:00+07:00", execution_id: EXEC, settings: baseSettings, slots: [dry, h013], skus })).toMatchObject({ ok: true, run: false, reason: "idle", next_slot_at: "2026-11-28T00:20:00+07:00" });
    expect(launchTarget({ now: "2026-11-28T03:00:00+07:00", execution_id: EXEC, settings: baseSettings, slots: [dry], skus })).toMatchObject({ ok: true, run: false, reason: "idle", next_slot_at: null });
    const next = targetOk(launchTarget({ now: "2026-11-28T00:20:05+07:00", execution_id: EXEC, settings: baseSettings, slots: [dry, h013], skus }));
    expect(next.target).toMatchObject({ sku: "H013", slot_id: 12, slot_state: "reserved" });
  });

  it("real run: a dry_run slot is due again as a reserved one (a post slot has no catch-up warning, SCH-2)", () => {
    const dry = slot("GF393", "steelman", "2026-11-28T00:05:00+07:00", "dry_run", 11, "2026-11-28T00:05:00+07:00");
    const real = { ...baseSettings, meta_dry_run: "false" };
    const out = targetOk(launchTarget({ now: "2026-11-28T09:00:10+07:00", execution_id: EXEC, settings: real, slots: [dry], skus }));
    expect(out.dry_run).toBe(false);
    expect(out.target).toMatchObject({ sku: "GF393", fanpage: "steelman", slot_id: 11, slot_state: "dry_run", run_at: "2026-11-28T09:00:00+07:00", late: false, warning_vi: null, sku_status: "scheduled" });
    const blocked = launchTarget({ now: "2026-11-28T09:00:10+07:00", execution_id: EXEC, settings: real, slots: [dry], skus: [sku("GF393", "blocked")] });
    expect(blocked).toMatchObject({ ok: true, run: false, reason: "idle" });
  });

  it("passes schedule errors through", () => {
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, interval_min: "0" }, slots, skus })).toMatchObject({ ok: false, error: { code: "SCHEDULE_INTERVAL_INVALID" } });
  });
});

describe("launchTarget: camp slots without a running ads task never run and never space posts (ADS-1, P6 Task 6, 12)", () => {
  const skus = [sku("GF393"), sku("H013")];
  const camp = (row: ReturnType<typeof slot>) => ({ ...row, kind: "ads" });

  it("never picks a due camp slot without its running ads task and gives the next post slot, not that camp slot", () => {
    const slots = [camp(slot("H013", "koko", "2026-11-28T00:05:00+07:00", "reserved", 21)), camp(slot("H013", "koko", "2026-11-28T00:08:00+07:00", "reserved", 22)), slot("GF393", "steelman", "2026-11-28T00:20:00+07:00", "reserved", 11)];
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: baseSettings, slots, skus })).toMatchObject({ ok: true, run: false, reason: "idle", next_slot_at: "2026-11-28T00:20:00+07:00" });
  });

  it("a camp that just ran does not push the post back", () => {
    const ran = camp(slot("H013", "koko", "2026-11-28T00:04:00+07:00", "used", 21, "2026-11-28T00:04:00+07:00"));
    const out = targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: baseSettings, slots: [ran, slot("GF393", "steelman", "2026-11-28T00:05:00+07:00", "reserved", 11)], skus }));
    expect(out.target).toMatchObject({ sku: "GF393", slot_id: 11, run_at: "2026-11-28T00:05:00+07:00" });
  });

  it("marks the post row, not a camp row of the same SKU, fanpage, time and run", () => {
    const at = "2026-11-28T00:05:00+07:00";
    const out = targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: baseSettings, slots: [camp(slot("GF393", "steelman", at, "reserved", 31)), slot("GF393", "steelman", at, "reserved", 11)], skus }));
    expect(out.target).toMatchObject({ sku: "GF393", slot_id: 11, slot_state: "reserved" });
  });
});

const FANPAGES = JSON.stringify({
  _note: "x",
  steelman: { display_name: "SteelMan", page_code: "SM", facebook_page_id: "61594042516099", ad_account_id: "959066086510101" },
  koko: { display_name: "Koko", page_code: "KK", facebook_page_id: "", ad_account_id: "" },
});
const checksSingle = { sku: "GF393", ok: true, layout: "single", fanpages: [{ fanpage: "steelman", ok: true, errors: [], files: ["03_content/post_km.txt", "03_content/quick_reply_1_km.txt", "03_content/quick_reply_2_km.txt"] }] };
const checksMulti = {
  sku: "GF393",
  ok: true,
  layout: "per_fanpage",
  fanpages: [
    { fanpage: "steelman", ok: true, errors: [], files: ["03_content/steelman/post_km.txt", "03_content/steelman/quick_reply_1_km.txt"] },
    { fanpage: "koko", ok: true, errors: [], files: ["03_content/koko/post_km.txt"] },
  ],
};
const videos = { video: [{ name: "clip.mp4", path: "video/clip.mp4", bytes: 5_000_000 }], source: [{ name: "raw.mov", path: "00_source/raw.mov", bytes: 9_000 }] };
const inputsBase = { sku: "GF393", fanpage: "steelman", dry_run: true, fanpages_json_text: FANPAGES, checks: checksSingle as unknown, videos, video_file: "video/clip.mp4" };

describe("launchInputs (LCH-1)", () => {
  it("finds the page id, the Khmer post of the fanpage and the video", () => {
    expect(launchInputs(inputsBase)).toEqual({
      ok: true,
      page_id: "61594042516099",
      ad_account_id: "959066086510101",
      page_name: "SteelMan",
      post_path: "03_content/post_km.txt",
      post_vi_path: "03_content/post_vi.txt",
      video: { name: "clip.mp4", path: "video/clip.mp4", bytes: 5_000_000, file_type: "video/mp4" },
      warnings_vi: [],
    });
    expect(launchInputs({ ...inputsBase, checks: checksMulti })).toMatchObject({ ok: true, post_path: "03_content/steelman/post_km.txt" });
  });

  it("blocks when the Khmer check did not pass for the fanpage", () => {
    for (const checks of [null, { ...checksSingle, ok: false }, { ...checksMulti, fanpages: [checksMulti.fanpages[1]] }, "x"]) {
      expect(launchInputs({ ...inputsBase, checks })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_CONTENT_NOT_READY" } });
    }
  });

  it("blocks without a readable fanpages.json or a page id", () => {
    expect(launchInputs({ ...inputsBase, fanpages_json_text: null })).toMatchObject({ ok: false, error: { code: "LAUNCH_FANPAGES_UNREADABLE" } });
    expect(launchInputs({ ...inputsBase, fanpages_json_text: "{" })).toMatchObject({ ok: false, error: { code: "LAUNCH_FANPAGES_UNREADABLE" } });
    expect(launchInputs({ ...inputsBase, fanpage: "koko", checks: checksMulti })).toMatchObject({ ok: false, error: { code: "LAUNCH_PAGE_ID_MISSING" } });
    expect(launchInputs({ ...inputsBase, fanpage: "golden_home" })).toMatchObject({ ok: false, error: { code: "LAUNCH_PAGE_ID_MISSING" } });
  });

  it("checks the video is still there and inside Meta's limits", () => {
    expect(launchInputs({ ...inputsBase, videos: null })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_NOT_FOUND" } });
    expect(launchInputs({ ...inputsBase, video_file: "video/gone.mp4" })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_NOT_FOUND" } });
    const tiny = { video: [{ name: "clip.mp4", path: "video/clip.mp4", bytes: 10 }], source: [] };
    expect(launchInputs({ ...inputsBase, videos: tiny })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_SIZE_INVALID" } });
    const huge = { video: [{ name: "clip.mp4", path: "video/clip.mp4", bytes: 3 * 1024 ** 3 }], source: [] };
    expect(launchInputs({ ...inputsBase, videos: huge })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_SIZE_INVALID" } });
  });

  it("a .mov only passes a dry run, with a warning (.mov not checked with Meta yet)", () => {
    const dry = launchInputs({ ...inputsBase, video_file: "00_source/raw.mov" });
    expect(dry).toMatchObject({ ok: true, video: { file_type: "video/quicktime" } });
    expect(dry.ok && dry.warnings_vi[0]).toMatch(/\.mov/);
    expect(launchInputs({ ...inputsBase, dry_run: false, video_file: "00_source/raw.mov" })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_TYPE_UNSUPPORTED" } });
  });
});

const POST_KM = "សួស្តី ✨ កាបូប\nល្អណាស់\n\n(GF393)";
const target = { slot_at: "2026-11-28T00:05:00+07:00", run_at: "2026-11-28T00:05:00+07:00", late: false, late_minutes: 0, warning_vi: null };
const inputs = { page_id: "61594042516099", page_name: "SteelMan", post_path: "03_content/post_km.txt", video: { name: "clip.mp4", path: "video/clip.mp4", bytes: 5_000_000, file_type: "video/mp4" } };
const planBase = { sku: "GF393", fanpage: "steelman", dry_run: true, now: NOW, rows: [] as Record<string, unknown>[], post_km: POST_KM, target, inputs, warnings_vi: [] as string[] };
const row = (action: string, state: string, external_id: string | null, at = "2026-11-28T00:05:30+07:00", id = 1) => ({ id, idempotency_key: `GF393:steelman:${action}`, state, external_id, created_at: at, updated_at: at });

function planOk(result: ReturnType<typeof planLaunch>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result;
}

const SESSION = "9001:4417";
const LEGACY_HANDLE = "4:R0YzOTNfMDMubXA0:dmlkZW8vbXA0:ARa-0Kml";

describe("planLaunch (LCH-1, dedupe rules of data_tables.md)", () => {
  it("dry run: writes both steps done with DRY_RUN and the chunked requests a real run would send", () => {
    const out = planOk(planLaunch(planBase));
    expect(out.next).toBe(LaunchStep.Dry);
    // No row yet: the rows are written under the run key (LCH-2, run 01 by default).
    expect(out.keys).toEqual({ video_upload: "GF393:steelman:video_upload:01", post: "GF393:steelman:post:01" });
    expect(out.records_now.map((r) => [r.idempotency_key, r.state, r.external_id])).toEqual([
      ["GF393:steelman:video_upload:01", "done", "DRY_RUN"],
      ["GF393:steelman:post:01", "done", "DRY_RUN"],
    ]);
    const file = out.dry_run_file;
    expect(file?.path).toBe("04_launch/dry_run_20261128_000520.json");
    const content = file?.content as Record<string, unknown>;
    expect(content).toMatchObject({ dry_run: true, sku: "GF393", fanpage: "steelman", page_id: "61594042516099", slot_at: target.slot_at, run_at: target.run_at, post_text: POST_KM, video: { path: "video/clip.mp4", bytes: 5_000_000, file_type: "video/mp4" } });
    const steps = content.steps as { action: string; requests: { method: string; url: string; form?: Record<string, unknown> }[]; chunks?: Record<string, unknown> }[];
    const phases = steps.flatMap((step) => step.requests.map((r) => r.form?.upload_phase).filter(Boolean));
    expect(phases).toEqual(["start", "transfer", "finish"]);
    const upload = steps.find((step) => step.action === "video_upload");
    expect(upload?.requests.find((r) => r.form?.upload_phase === "start")).toMatchObject({ method: "POST", url: `${GRAPH_API_BASE}/61594042516099/videos`, form: { upload_phase: "start", file_size: 5_000_000 } });
    expect(upload?.chunks).toMatchObject({ max_chunk_bytes: VIDEO_CHUNK_MAX_BYTES, count_estimate: 1 });
    const finish = steps.find((step) => step.action === "post")?.requests.find((r) => r.form?.upload_phase === "finish");
    expect(finish?.form).toMatchObject({ description: POST_KM, published: "true" });
    const text = JSON.stringify(content);
    const post = steps.find((step) => step.action === "post");
    const reads = post?.requests.filter((r) => r.method === "GET") as { url: string; via?: string }[];
    expect(reads.map((r) => r.via)).toEqual(["meta_page_post", "meta_page_post", "meta_page_post"]);
    expect(reads.map((r) => r.url)).toEqual([`${GRAPH_API_BASE}/<VIDEO_ID>`, `${GRAPH_API_BASE}/61594042516099/feed`, `${GRAPH_API_BASE}/<VIDEO_ID>`]);
    expect(text).not.toContain("/uploads");
    expect(text).not.toContain("graph-video");
    expect(text).not.toMatch(/EAA[A-Za-z0-9]{10,}|access_token=/);
  });

  it("dry run counts the chunks of a big video at Meta's documented 50 MiB example", () => {
    const big = { ...inputs, video: { ...inputs.video, bytes: 300 * 1024 * 1024 } };
    const out = planOk(planLaunch({ ...planBase, inputs: big }));
    const content = out.dry_run_file?.content as { steps: { action: string; chunks?: Record<string, unknown> }[] } | undefined;
    const steps = content?.steps ?? [];
    expect(steps.find((step) => step.action === "video_upload")?.chunks).toMatchObject({ count_estimate: 6 });
  });

  it("dry run a second time skips both steps but still writes the file", () => {
    const out = planOk(planLaunch({ ...planBase, rows: [row("video_upload", "done", "DRY_RUN"), row("post", "done", "DRY_RUN")] }));
    expect(out.records_now).toEqual([]);
    expect(out.decisions.video_upload.decision).toBe("skip");
    expect(out.dry_run_file).not.toBeNull();
  });

  it("real run without rows: open a session first, each started record written just before its call", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false }));
    expect(out.next).toBe(LaunchStep.Upload);
    expect(out.records.video_upload).toMatchObject({ state: "started", external_id: "" });
    expect(out.records.post).toMatchObject({ state: "started", external_id: "" });
    expect(out.records_now).toEqual([]);
    expect(out.upload).toEqual({ path: "video/clip.mp4", file_size: 5_000_000 });
    expect(out.upload_session).toBeNull();
    expect(out.transfer).toBeNull();
    expect(out.dry_run_file).toBeNull();
  });

  it("real run ignores DRY_RUN rows (turning the dry run off creates everything once)", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", "DRY_RUN"), row("post", "done", "DRY_RUN")] }));
    expect(out.next).toBe(LaunchStep.Upload);
  });

  it("an open session is resumed, never started again: the first transfer probes from 0 and Meta answers where it stands", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", SESSION)] }));
    expect(out).toMatchObject({ next: LaunchStep.Resume, upload_session: { video_id: "9001", upload_session_id: "4417" }, records: { video_upload: null, post: { state: "started" } } });
    expect(out.transfer).toEqual({ start_offset: 0, end_offset: RESUME_PROBE_BYTES, attempt: 1, calls: 0, resume: true });
    const small = planOk(planLaunch({ ...planBase, dry_run: false, inputs: { ...inputs, video: { ...inputs.video, bytes: 2048 } }, rows: [row("video_upload", "done", SESSION)] }));
    expect(small.transfer).toMatchObject({ start_offset: 0, end_offset: 2048 });
    // A started row whose start answer was written but the done write was lost is repaired, then resumed.
    const lost = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "started", SESSION)] }));
    expect(lost.next).toBe(LaunchStep.Resume);
    expect(lost.records_now).toMatchObject([{ action: "video_upload", state: "done", external_id: SESSION }]);
  });

  it("a start that got no answer opens a new session (nothing was published) and says so", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "started", "")] }));
    expect(out).toMatchObject({ next: LaunchStep.Upload, records: { video_upload: null } });
    expect(out.warnings_vi.join(" ")).toMatch(/phiên mới/);
  });

  it("refuses a done upload row that does not hold video_id:upload_session_id (old resumable handle) instead of guessing", () => {
    const out = planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", LEGACY_HANDLE)] });
    expect(out).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_UPLOAD_ID_INVALID" } });
    expect(!out.ok && out.error.action_vi).toMatch(/failed/);
    // A finished post does not need the session: it only waits for the video.
    expect(planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", LEGACY_HANDLE), row("post", "done", "9001")] })).next).toBe(LaunchStep.CheckVideo);
  });

  it("a finish stopped half way is looked up on the feed by the video id first, in a window around its start", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", SESSION), row("post", "started", null, "2026-11-28T00:06:00+07:00")] }));
    expect(out).toMatchObject({ next: LaunchStep.LookupPost, after_lookup_miss: LaunchStep.Post, upload_session: { video_id: "9001", upload_session_id: "4417" }, records: { post: null } });
    expect(out.lookup).toEqual({
      since: "2026-11-28T00:01:00+07:00",
      until: "2026-11-28T00:10:20+07:00",
      since_unix: Date.parse("2026-11-28T00:01:00+07:00") / 1000,
      until_unix: Date.parse("2026-11-28T00:10:20+07:00") / 1000,
      video_id: "9001",
    });
    const noUpload = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("post", "started", null)] }));
    expect(noUpload).toMatchObject({ after_lookup_miss: LaunchStep.Upload, lookup: { video_id: null } });
  });

  it("a finished post only waits for the video and the post id", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", SESSION), row("post", "done", "9001")] }));
    expect(out).toMatchObject({ next: LaunchStep.CheckVideo, post_video_id: "9001", post_started_at: "2026-11-28T00:05:30+07:00" });
  });

  it("refuses an empty post or one without its (SKU) line", () => {
    expect(planLaunch({ ...planBase, post_km: "  " })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_POST_EMPTY" } });
    expect(planLaunch({ ...planBase, post_km: "សួស្តី" })).toMatchObject({ ok: false, error: { code: "LAUNCH_POST_SKU_MISSING" } });
  });

  it("passes dedupe errors through with the SKU", () => {
    expect(planLaunch({ ...planBase, rows: [row("post", "weird", null)] })).toMatchObject({ ok: false, sku: "GF393", error: { code: "OUTBOUND_STATE_INVALID" } });
  });
});

const ok200 = (body: unknown) => ({ statusCode: 200, body });
const metaError = (statusCode: number, code: number, message = "Invalid parameter") => ({ statusCode, body: { error: { message, type: "OAuthException", code, fbtrace_id: "x" } } });
const transport = { error: { message: "socket hang up" } };

describe("metaReply (Meta answers of each step)", () => {
  const SIZE = 5_000_000;
  const range = (start_offset: number, end_offset: number) => ({ start_offset, end_offset });
  const transfer = (relay: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    metaReply({ step: MetaStep.UploadTransfer, relay, now: NOW, file_size: SIZE, range: range(0, 1_048_576), attempt: 1, calls: 0, resume: false, ...extra });
  const offsetError = (start_offset: unknown, end_offset: unknown) => ({
    statusCode: 400,
    body: { error: { code: 6001, error_subcode: 1363037, message: "There was a problem uploading your video", error_data: { start_offset, end_offset } } },
  });

  it("start: reads the session, the video id and the first range Meta wants (offsets come as strings)", () => {
    const out = metaReply({ step: MetaStep.UploadStart, relay: ok200({ upload_session_id: "4417", video_id: "9001", start_offset: "0", end_offset: "1048576" }), now: NOW, file_size: SIZE });
    expect(out).toEqual({ ok: true, session: { video_id: "9001", upload_session_id: "4417" }, external_id: "9001:4417", range: range(0, 1_048_576) });
    for (const body of [
      { video_id: "9001", start_offset: "0", end_offset: "1" },
      { upload_session_id: "4417", video_id: "x", start_offset: "0", end_offset: "1" },
      { upload_session_id: "4417", video_id: "9001", start_offset: "0", end_offset: String(SIZE + 1) },
      { upload_session_id: "4417", video_id: "9001", start_offset: "5", end_offset: "1048576" },
    ]) {
      expect(metaReply({ step: MetaStep.UploadStart, relay: ok200(body), now: NOW, file_size: SIZE })).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["video_upload"] });
    }
    const tooBig = { upload_session_id: "4417", video_id: "9001", start_offset: "0", end_offset: String(VIDEO_CHUNK_MAX_BYTES + 1) };
    expect(metaReply({ step: MetaStep.UploadStart, relay: ok200(tooBig), now: NOW, file_size: 3 * VIDEO_CHUNK_MAX_BYTES })).toMatchObject({ ok: false, error: { code: "META_UPLOAD_CHUNK_TOO_LARGE" } });
  });

  it("start: a refusal, a lost answer or a missing Page token fails the upload row only (nothing is published before finish)", () => {
    for (const relay of [metaError(400, 100), transport, { statusCode: 500, body: {} }]) {
      expect(metaReply({ step: MetaStep.UploadStart, relay, now: NOW, file_size: SIZE })).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["video_upload"] });
    }
    const noToken = metaReply({ step: MetaStep.UploadStart, stage: SubStage.PageToken, relay: metaError(400, 190, "Error validating access token"), now: NOW, file_size: SIZE });
    expect(noToken).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["video_upload"], error: { code: "META_PAGE_TOKEN_FAILED" } });
    expect(!noToken.ok && noToken.error.action_vi).toMatch(/meta_system_user/);
  });

  it("transfer: follows Meta's next range and finishes when start = end = file size", () => {
    expect(transfer(ok200({ start_offset: "1048576", end_offset: "2097152" }))).toEqual({ ok: true, complete: false, next: range(1_048_576, 2_097_152), attempt: 1, calls: 1, resume: false });
    expect(transfer(ok200({ start_offset: String(SIZE), end_offset: String(SIZE) }), { range: range(4_194_304, SIZE), calls: 4 })).toEqual({ ok: true, complete: true, calls: 5 });
  });

  it("transfer: refuses a reply that does not advance, leaves the file, or is wider than one chunk", () => {
    const stalled = transfer(ok200({ start_offset: "0", end_offset: "1048576" }));
    expect(stalled).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [], error: { code: "META_UPLOAD_STALLED" } });
    expect(transfer(ok200({ start_offset: "2097152", end_offset: "1048576" }))).toMatchObject({ ok: false, error: { code: "META_UPLOAD_RANGE_INVALID" } });
    expect(transfer(ok200({ start_offset: "2097152", end_offset: String(SIZE + 1) }))).toMatchObject({ ok: false, error: { code: "META_UPLOAD_RANGE_INVALID" } });
    expect(transfer(ok200({ start_offset: "2097152", end_offset: "2097152" }))).toMatchObject({ ok: false, error: { code: "META_UPLOAD_RANGE_INVALID" } });
    expect(transfer(ok200({}))).toMatchObject({ ok: false, error: { code: "META_UPLOAD_RANGE_INVALID" } });
    const wide = metaReply({
      step: MetaStep.UploadTransfer,
      relay: ok200({ start_offset: "1048576", end_offset: String(1_048_576 + VIDEO_CHUNK_MAX_BYTES + 1) }),
      now: NOW,
      file_size: 3 * VIDEO_CHUNK_MAX_BYTES,
      range: range(0, 1_048_576),
      attempt: 1,
      calls: 0,
      resume: false,
    });
    expect(wide).toMatchObject({ ok: false, error: { code: "META_UPLOAD_CHUNK_TOO_LARGE" } });
  });

  it("transfer: a transient error resends the same chunk a bounded number of times, then stops keeping the session", () => {
    expect(transfer(transport)).toEqual({ ok: true, complete: false, next: range(0, 1_048_576), attempt: 2, calls: 1, resume: false });
    expect(transfer({ statusCode: 400, body: { error: { code: 6001, error_subcode: 1363019, message: "problem" } } })).toMatchObject({ ok: true, next: range(0, 1_048_576), attempt: 2 });
    expect(transfer({ statusCode: 400, body: { error: { code: 100, is_transient: true, message: "x" } } })).toMatchObject({ ok: true, attempt: 2 });
    const spent = transfer(transport, { attempt: MAX_UPLOAD_ATTEMPTS });
    expect(spent).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [], error: { code: "META_UPLOAD_FAILED" } });
    expect(!spent.ok && spent.error.action_vi).toMatch(/nối tiếp/);
    expect(transfer(metaError(400, 100))).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [] });
  });

  it("transfer: Meta's 1363037 error_data gives the range it expects; the run moves there (bounded)", () => {
    expect(transfer(offsetError("3145728", "4194304"))).toEqual({ ok: true, complete: false, next: range(3_145_728, 4_194_304), attempt: 2, calls: 1, resume: false });
    expect(transfer(offsetError(String(SIZE), String(SIZE)))).toEqual({ ok: true, complete: true, calls: 1 });
    expect(transfer(offsetError("3145728", "4194304"), { attempt: MAX_UPLOAD_ATTEMPTS })).toMatchObject({ ok: false, error: { code: "META_UPLOAD_FAILED" } });
    expect(transfer(offsetError("9", "x"))).toMatchObject({ ok: false });
  });

  it("transfer: the resume probe that Meta cannot place means the old session is gone; the next /retry opens a new one", () => {
    const resumed = { resume: true, range: range(0, RESUME_PROBE_BYTES) };
    expect(transfer(offsetError("2097152", "3145728"), resumed)).toEqual({ ok: true, complete: false, next: range(2_097_152, 3_145_728), attempt: 2, calls: 1, resume: false });
    expect(transfer(ok200({ start_offset: String(RESUME_PROBE_BYTES), end_offset: "2097152" }), resumed)).toMatchObject({ ok: true, resume: false, attempt: 1 });
    expect(transfer(transport, resumed)).toMatchObject({ ok: true, resume: true, attempt: 2 });
    const gone = transfer({ statusCode: 400, body: { error: { code: 6001, error_subcode: 1363045, message: "x" } } }, resumed);
    expect(gone).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["video_upload"], error: { code: "META_UPLOAD_SESSION_LOST" } });
    expect(!gone.ok && gone.error.message_vi).toMatch(/phiên mới/);
  });

  it("transfer: stops after the call bound even while advancing", () => {
    expect(transfer(ok200({ start_offset: "1048576", end_offset: "2097152" }), { calls: MAX_TRANSFER_CALLS - 1 })).toMatchObject({ ok: false, error: { code: "META_UPLOAD_TOO_MANY_CALLS" } });
  });

  it("transfer: a chunk that could not be read or a missing Page token keeps the session for the next run", () => {
    for (const stage of [SubStage.VideoRead, SubStage.PageToken, SubStage.Input]) {
      expect(transfer({ statusCode: 404, body: null }, { stage })).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [] });
    }
  });

  it("finish: success publishes the post with the video id of the session", () => {
    expect(metaReply({ step: MetaStep.UploadFinish, relay: ok200({ success: true }), now: NOW, video_id: "9001" })).toEqual({ ok: true, video_id: "9001" });
  });

  it("finish: refused by Meta fails both rows (new session next time); an unclear answer keeps the post for the lookup", () => {
    const refused = metaReply({ step: MetaStep.UploadFinish, relay: metaError(400, 100, "Invalid upload session"), now: NOW, video_id: "9001" });
    expect(refused).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["post", "video_upload"], error: { code: "META_POST_FAILED" } });
    expect(!refused.ok && refused.error.message_vi).toMatch(/\(#100\) Invalid upload session/);
    for (const relay of [transport, { statusCode: 500, body: {} }, ok200({}), ok200({ success: false })]) {
      expect(metaReply({ step: MetaStep.UploadFinish, relay, now: NOW, video_id: "9001" })).toMatchObject({ ok: false, outcome: FailureOutcome.Unknown, fail_actions: [], error: { code: "META_POST_UNCLEAR" } });
    }
  });

  it("finish: a refusal of a finish sent again after a lookup miss is unclear (the post may be up), never a new session", () => {
    const again = metaReply({ step: MetaStep.UploadFinish, relay: metaError(400, 6001, "expired"), now: NOW, video_id: "9001", resent: true });
    expect(again).toMatchObject({ ok: false, outcome: FailureOutcome.Unknown, fail_actions: [] });
    expect(!again.ok && again.error.action_vi).toMatch(/9001/);
  });

  it("finish: no Page token or a bad request means finish was not sent: only the post row fails", () => {
    expect(metaReply({ step: MetaStep.UploadFinish, stage: SubStage.PageToken, relay: metaError(400, 190), now: NOW, video_id: "9001" })).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["post"] });
    const bad = metaReply({ step: MetaStep.UploadFinish, stage: SubStage.Input, relay: { statusCode: null, body: null, error: { message: "meta_page_post nhận sai op" } }, now: NOW, video_id: "9001" });
    expect(bad).toMatchObject({ ok: false, fail_actions: ["post"] });
  });

  it("names the credential to fix when the token is refused", () => {
    const out = metaReply({ step: MetaStep.UploadFinish, relay: metaError(401, 190, "Error validating access token"), now: NOW, video_id: "9001" });
    expect(!out.ok && out.error.action_vi).toMatch(/meta_system_user/);
  });

  it("waits for the video to be ready, within a bounded time", () => {
    const started = "2026-11-28T00:06:00+07:00";
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "ready" } }), now: NOW, started_at: started })).toEqual({ ok: true, ready: true, video_status: "ready" });
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "processing", processing_progress: 40 } }), now: "2026-11-28T00:10:00+07:00", started_at: started })).toEqual({ ok: true, ready: false, video_status: "processing" });
    const late = `2026-11-28T00:${String(6 + VIDEO_PROCESSING_MAX_MIN + 1).padStart(2, "0")}:00+07:00`;
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "processing" } }), now: late, started_at: started })).toMatchObject({ ok: false, outcome: FailureOutcome.None, error: { code: "META_VIDEO_TIMEOUT" } });
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "error" } }), now: NOW, started_at: started })).toMatchObject({ ok: false, outcome: FailureOutcome.None, error: { code: "META_VIDEO_FAILED" } });
    const refused = metaReply({ step: MetaStep.VideoStatus, relay: metaError(403, 10, "Permission denied"), now: NOW, started_at: started });
    expect(refused).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [], error: { code: "META_VIDEO_STATUS_UNREADABLE" } });
  });

  // GF393, 2026-11-27: right after a successful finish, GET /<VIDEO_ID>?fields=status (System User token) answered this on every try.
  const notReadable = { statusCode: 400, body: { error: { code: 100, error_subcode: 33, type: "GraphMethodException", message: "Unsupported get request. Object with ID '2202886183639873' does not exist" } } };

  it("status: #100/33 or a lost answer right after finish is 'not readable yet' for a bounded number of polls", () => {
    const started = "2026-11-28T00:06:00+07:00";
    for (const relay of [notReadable, transport, { statusCode: 503, body: {} }]) {
      expect(metaReply({ step: MetaStep.VideoStatus, relay, now: NOW, started_at: started, attempt: 1 })).toEqual({ ok: true, ready: false, video_status: "unreadable" });
    }
    expect(metaReply({ step: MetaStep.VideoStatus, relay: notReadable, now: NOW, started_at: started, attempt: MAX_STATUS_UNREADABLE_POLLS - 1 })).toEqual({ ok: true, ready: false, video_status: "unreadable" });
  });

  it("status: still unreadable after the bound, the run goes on to find the post (finish succeeded) with a loud warning, never blocks on it", () => {
    const out = metaReply({ step: MetaStep.VideoStatus, relay: notReadable, now: NOW, started_at: "2026-11-28T00:06:00+07:00", attempt: MAX_STATUS_UNREADABLE_POLLS });
    expect(out).toMatchObject({ ok: true, ready: false, video_status: "unreadable", proceed: true });
    expect("warning_vi" in out && out.warning_vi).toMatch(/trạng thái xử lý chưa đọc được, kiểm trang/);
    expect("warning_vi" in out && out.warning_vi).toMatch(/#100\/33/);
    // Only the fallback answer carries the warning; a readable status never does.
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "ready" } }), now: NOW, attempt: MAX_STATUS_UNREADABLE_POLLS + 3 })).toEqual({ ok: true, ready: true, video_status: "ready" });
  });

  it("status: no Page token in meta_page_post stops without touching the rows (the post is up)", () => {
    const out = metaReply({ step: MetaStep.VideoStatus, stage: SubStage.PageToken, relay: metaError(400, 190, "Error validating access token"), now: NOW, attempt: 1 });
    expect(out).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [], error: { code: "META_PAGE_TOKEN_FAILED" } });
  });

  const feed = (items: unknown[]) => ok200({ data: items });
  const window = { since: "2026-11-28T00:01:00+07:00", until: "2026-11-28T00:10:20+07:00" };

  it("lookup: finds the post by its text and time, or by the video id", () => {
    const hit = { id: "6159_111", message: POST_KM.replace(/\n/g, "\r\n"), created_time: "2026-11-27T17:06:10+0000", object_id: "9001", is_published: true };
    expect(metaReply({ step: MetaStep.Feed, purpose: "lookup", relay: feed([{ id: "6159_000", message: "other", created_time: "2026-11-27T17:06:00+0000" }, hit]), now: NOW, message: POST_KM, ...window })).toEqual({
      ok: true,
      found: true,
      post_id: "6159_111",
      video_id: "9001",
      posted_at: "2026-11-28T00:06:10+07:00",
      post_kind: "post",
      next: LaunchStep.CheckVideo,
    });
    const outside = { ...hit, created_time: "2026-11-27T16:00:00+0000" };
    expect(metaReply({ step: MetaStep.Feed, purpose: "lookup", relay: feed([outside]), now: NOW, message: POST_KM, ...window })).toEqual({ ok: true, found: false, next: "miss" });
    const byVideo = { id: "6159_222", message: "edited", created_time: 1795799170, object_id: "9001" };
    expect(metaReply({ step: MetaStep.Feed, purpose: "lookup", relay: feed([byVideo]), now: NOW, message: POST_KM, video_id: "9001", ...window })).toMatchObject({ found: true, post_id: "6159_222" });
    const noVideo = { ...hit, object_id: undefined };
    expect(metaReply({ step: MetaStep.Feed, purpose: "lookup", relay: feed([noVideo]), now: NOW, message: POST_KM, ...window })).toMatchObject({ found: true, video_id: null, next: "finish" });
    expect(metaReply({ step: MetaStep.Feed, purpose: "lookup", relay: transport, now: NOW, message: POST_KM, ...window })).toMatchObject({ ok: false, outcome: FailureOutcome.Unknown });
  });

  it("confirm (LCH-3): a post not on /feed hands over to the video read at once, in every round (a Reel is never on /feed)", () => {
    const started = "2026-11-28T00:06:00+07:00";
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: feed([]), now: NOW, message: POST_KM, video_id: "9001", started_at: started, ...window })).toEqual({ ok: true, found: false, next: "video" });
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: transport, now: NOW, message: POST_KM, video_id: "9001", started_at: started, ...window })).toEqual({ ok: true, found: false, next: "video" });
    const late = "2026-11-28T00:30:00+07:00";
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: feed([]), now: late, message: POST_KM, video_id: "9001", started_at: started, ...window })).toEqual({ ok: true, found: false, next: "video" });
    const hit = { id: "6159_111", message: "x", created_time: "2026-11-27T17:06:10+0000", object_id: "9001" };
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: feed([hit]), now: NOW, message: POST_KM, video_id: "9001", started_at: started, ...window })).toMatchObject({ found: true, post_id: "6159_111", next: "finish" });
  });
});

describe("metaReply feed read through meta_page_post (Page token)", () => {
  const window = { since: "2026-11-28T00:01:00+07:00", until: "2026-11-28T00:10:20+07:00" };
  it("a lookup that meta_page_post could not make is unclear (the post may exist); a confirm reads the video next", () => {
    const relay = { statusCode: 400, body: { error: { code: 190, message: "bad token" } } };
    expect(metaReply({ step: MetaStep.Feed, purpose: "lookup", stage: SubStage.PageToken, relay, now: NOW, message: POST_KM, ...window })).toMatchObject({ ok: false, outcome: FailureOutcome.Unknown, fail_actions: [] });
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", stage: SubStage.PageToken, relay, now: NOW, message: POST_KM, video_id: "9001", started_at: "2026-11-28T00:06:00+07:00", ...window })).toEqual({ ok: true, found: false, next: "video" });
  });
});

// GF393, 2026-11-27: the 1080x1920, 35 s video went live as a Reel, https://www.facebook.com/reel/2202886183639873, and was not on /feed.
const REEL_ID = "2202886183639873";
const PAGE = "61594042516099";

describe("postIdFromPermalink", () => {
  it("reads a Reel, a page post or a story permalink only when it clearly names the page and numeric ids", () => {
    expect(postIdFromPermalink(`https://www.facebook.com/reel/${REEL_ID}`, PAGE, REEL_ID)).toEqual({ kind: "reel", post_id: REEL_ID });
    expect(postIdFromPermalink(`/reel/${REEL_ID}/`, PAGE, REEL_ID)).toEqual({ kind: "reel", post_id: REEL_ID });
    expect(postIdFromPermalink(`https://www.facebook.com/${PAGE}/posts/122100000000000001/`, PAGE, REEL_ID)).toEqual({ kind: "post", post_id: `${PAGE}_122100000000000001` });
    expect(postIdFromPermalink(`https://www.facebook.com/permalink.php?story_fbid=1221&id=${PAGE}`, PAGE, REEL_ID)).toEqual({ kind: "post", post_id: `${PAGE}_1221` });
    for (const url of [
      `/${PAGE}/videos/${REEL_ID}/`,
      `https://www.facebook.com/reel/1234`,
      `https://www.facebook.com/SteelMan/posts/pfbid02abc`,
      `https://www.facebook.com/999/posts/1221`,
      `https://www.facebook.com/permalink.php?story_fbid=1221&id=999`,
      "",
      "not a url",
    ]) {
      expect(postIdFromPermalink(url, PAGE, REEL_ID)).toBeNull();
    }
  });
});

describe("metaReply video_node: the video itself when /feed does not show the post", () => {
  const read = (relay: Record<string, unknown>, extra: Record<string, unknown> = {}) => metaReply({ step: MetaStep.VideoNode, relay, now: NOW, page_id: PAGE, video_id: REEL_ID, status_readable: true, ...extra });

  it("a Reel permalink: the Reel's id is the video id, a legitimate post id", () => {
    const out = read(ok200({ id: REEL_ID, created_time: "2026-11-27T04:12:30+0000", permalink_url: `/reel/${REEL_ID}/` }));
    expect(out).toEqual({ ok: true, found: true, post_id: REEL_ID, video_id: REEL_ID, posted_at: "2026-11-27T11:12:30+07:00", post_kind: "reel", warning_vi: null });
  });

  it("a page-post permalink gives the real post id", () => {
    expect(read(ok200({ id: REEL_ID, permalink_url: `https://www.facebook.com/${PAGE}/posts/1221` }))).toMatchObject({ found: true, post_id: `${PAGE}_1221`, post_kind: "post", warning_vi: null });
  });

  it("no usable permalink, or the field read fails while the status was readable: done with the video id and a loud warning", () => {
    for (const relay of [ok200({ id: REEL_ID, permalink_url: `/${PAGE}/videos/${REEL_ID}/` }), ok200({ id: REEL_ID }), { statusCode: 400, body: { error: { code: 100, message: "(#100) Tried accessing nonexisting field (permalink_url)" } } }]) {
      const out = read(relay);
      expect(out).toMatchObject({ ok: true, found: true, post_id: REEL_ID, video_id: REEL_ID, post_kind: "video" });
      expect("warning_vi" in out && out.warning_vi).toMatch(/mã video/);
      expect("warning_vi" in out && out.warning_vi).toMatch(/P6/);
    }
  });

  // LCH-3: while the video is young the read waits instead of settling for the video id; only after the deadline is it the old end.
  const STARTED = "2026-11-28T00:06:00+07:00";
  const SOON = "2026-11-28T00:07:00+07:00";
  const LATE = "2026-11-28T00:30:00+07:00";

  it("LCH-3: a Reel permalink read one minute after the post ends the wait at once", () => {
    const out = read(ok200({ id: REEL_ID, created_time: "2026-11-27T04:12:30+0000", permalink_url: `/reel/${REEL_ID}/` }), { started_at: STARTED, now: SOON });
    expect(out).toMatchObject({ ok: true, found: true, post_id: REEL_ID, post_kind: "reel", warning_vi: null });
  });

  it("LCH-3: no usable permalink yet, or the field is unreadable, before the deadline: keep waiting; after it: the old end with the loud warning", () => {
    for (const relay of [ok200({ id: REEL_ID }), ok200({ id: REEL_ID, permalink_url: `/${PAGE}/videos/${REEL_ID}/` }), { statusCode: 400, body: { error: { code: 100, message: "(#100) Tried accessing nonexisting field (permalink_url)" } } }]) {
      expect(read(relay, { started_at: STARTED, now: SOON })).toEqual({ ok: true, found: false, next: "wait" });
      expect(read(relay, { started_at: STARTED, now: LATE })).toMatchObject({ ok: true, found: true, post_id: REEL_ID, post_kind: "video" });
    }
  });

  it("LCH-3: a video that cannot be read yet waits before the deadline and fails with META_POST_NOT_FOUND after it", () => {
    const notReadable = { statusCode: 400, body: { error: { code: 100, error_subcode: 33, message: "does not exist" } } };
    expect(read(notReadable, { status_readable: false, started_at: STARTED, now: SOON })).toEqual({ ok: true, found: false, next: "wait" });
    expect(read(notReadable, { status_readable: false, started_at: STARTED, now: LATE })).toMatchObject({ ok: false, error: { code: "META_POST_NOT_FOUND" } });
  });

  it("the video cannot be read at all (status unreadable too, or another video answers): META_POST_NOT_FOUND, rows untouched", () => {
    const notReadable = { statusCode: 400, body: { error: { code: 100, error_subcode: 33, message: "does not exist" } } };
    expect(read(notReadable, { status_readable: false })).toMatchObject({ ok: false, outcome: FailureOutcome.None, fail_actions: [], error: { code: "META_POST_NOT_FOUND" } });
    expect(read(ok200({ id: "1234" }), { status_readable: false })).toMatchObject({ ok: false, error: { code: "META_POST_NOT_FOUND" } });
    expect(read(notReadable, { stage: SubStage.PageToken, status_readable: false })).toMatchObject({ ok: false, outcome: FailureOutcome.None });
  });
});

describe("metaReply feed lookup also reads the Page's Reels and videos (a Reel is not on /feed)", () => {
  const window = { since: "2026-11-28T00:01:00+07:00", until: "2026-11-28T00:10:20+07:00" };
  const base = { step: MetaStep.Feed, purpose: "lookup" as const, now: NOW, message: POST_KM, ...window };
  const empty = ok200({ data: [] });

  it("a Reel listed with the session's video id, or with post_km and a time in the window, is the post", () => {
    const byId = metaReply({ ...base, video_id: REEL_ID, relay: empty, reels_relay: ok200({ data: [{ id: REEL_ID, updated_time: "2026-11-27T17:07:00+0000" }] }) });
    expect(byId).toEqual({ ok: true, found: true, post_id: REEL_ID, video_id: REEL_ID, posted_at: "2026-11-28T00:07:00+07:00", post_kind: "reel", next: LaunchStep.CheckVideo });
    const byText = metaReply({ ...base, video_id: null, relay: empty, reels_relay: ok200({ data: [{ id: REEL_ID, description: POST_KM, updated_time: "2026-11-27T17:07:00+0000" }] }) });
    expect(byText).toMatchObject({ found: true, post_id: REEL_ID, post_kind: "reel" });
    const old = metaReply({ ...base, video_id: null, relay: empty, reels_relay: ok200({ data: [{ id: REEL_ID, description: POST_KM, updated_time: "2026-11-27T10:00:00+0000" }] }) });
    expect(old).toEqual({ ok: true, found: false, next: "miss" });
  });

  it("a Page video counts only with post_km as its description (finish sets it; an unfinished video has none)", () => {
    const video = (description: string) => ({ id: REEL_ID, description, updated_time: "2026-11-27T17:07:00+0000" });
    expect(metaReply({ ...base, video_id: REEL_ID, relay: empty, videos_relay: ok200({ data: [video(POST_KM)] }) })).toMatchObject({ found: true, post_id: REEL_ID, post_kind: "video" });
    expect(metaReply({ ...base, video_id: REEL_ID, relay: empty, videos_relay: ok200({ data: [video("")] }) })).toEqual({ ok: true, found: false, next: "miss" });
  });

  it("the feed hit wins; an unreadable Reels or videos list is ignored; nothing readable at all stays unclear", () => {
    const hit = { id: "6159_111", message: POST_KM, created_time: "2026-11-27T17:06:10+0000", object_id: REEL_ID };
    expect(metaReply({ ...base, video_id: REEL_ID, relay: ok200({ data: [hit] }), reels_relay: ok200({ data: [{ id: REEL_ID }] }) })).toMatchObject({ post_id: "6159_111", post_kind: "post" });
    expect(metaReply({ ...base, video_id: REEL_ID, relay: empty, reels_relay: transport, videos_relay: transport })).toEqual({ ok: true, found: false, next: "miss" });
    expect(metaReply({ ...base, video_id: REEL_ID, relay: transport, reels_relay: ok200({ data: [{ id: REEL_ID, updated_time: "2026-11-27T17:07:00+0000" }] }) })).toMatchObject({ found: true, post_kind: "reel" });
    expect(metaReply({ ...base, video_id: REEL_ID, relay: transport, reels_relay: transport })).toMatchObject({ ok: false, outcome: FailureOutcome.Unknown });
  });
});

const finishBase = {
  sku: "GF393",
  fanpage: "steelman",
  page_name: "SteelMan",
  dry_run: true,
  now: NOW,
  target,
  post_id: null as string | null,
  video_id: null as string | null,
  posted_at: null as string | null,
  post_vi: "\n  Túi đeo chéo gọn nhẹ ✨  \nDòng hai",
  history: [] as { post_id?: string | null }[],
  dry_run_path: "04_launch/dry_run_20261128_000520.json" as string | null,
  warnings_vi: [] as string[],
};

describe("launchFinish (SCH-1, LCH-1)", () => {
  it("dry run: slot dry_run at run_at, the SKU keeps its status, no post_history row, a notice that says so", () => {
    const out = launchFinish({ ...finishBase, target: { ...target, sku_status: "scheduled" } });
    expect(out).toMatchObject({ ok: true, history_row: null, slot: { state: "dry_run", used_at: target.run_at }, sku_status: "scheduled" });
    expect(out.ok && out.notice_vi).toMatch(/CHẠY THỬ/);
    expect(out.ok && out.notice_vi).toMatch(/dry_run_20261128_000520\.json/);
    expect(out.ok && out.notice_vi).toMatch(/không gửi gì lên Meta/);
    expect(out.ok && out.notice_vi).toMatch(/SKU GF393 vẫn ở scheduled/);
    expect(out.ok && out.notice_vi).toMatch(/tắt chạy thử.*ô giờ này mở lại/);
    expect(out.ok && out.notice_vi).not.toMatch(/: launching\./);
  });

  it("dry run of the 2nd fanpage keeps launching; an unknown or blank status falls back to scheduled", () => {
    expect(launchFinish({ ...finishBase, target: { ...target, sku_status: "launching" } })).toMatchObject({ ok: true, slot: { state: "dry_run" }, sku_status: "launching" });
    expect(launchFinish({ ...finishBase, target: { ...target, sku_status: null } })).toMatchObject({ ok: true, sku_status: "scheduled" });
    expect(launchFinish(finishBase)).toMatchObject({ ok: true, sku_status: "scheduled" });
    expect(launchFinish({ ...finishBase, target: { ...target, sku_status: "blocked" } })).toMatchObject({ ok: true, sku_status: "scheduled" });
  });

  it("real run: slot used at run_at and SKU launching, whatever the status was", () => {
    const out = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111", target: { ...target, sku_status: "scheduled" } });
    expect(out).toMatchObject({ ok: true, slot: { state: "used", used_at: target.run_at }, sku_status: "launching" });
  });

  it("adds the late warning and other warnings to the notice", () => {
    const late = launchFinish({ ...finishBase, target: { ...target, late: true, late_minutes: 35, warning_vi: "Đăng bù SKU GF393 lên steelman: trễ 35 phút" }, warnings_vi: ["Video .mov"] });
    expect(late.ok && late.notice_vi).toMatch(/⚠️ Đăng bù SKU GF393/);
    expect(late.ok && late.notice_vi).toMatch(/Video \.mov/);
  });

  it("real run: saves post_history with the Vietnamese opening line and the post id, once", () => {
    const out = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111", video_id: "9001", posted_at: "2026-11-27T17:06:10+0000" });
    expect(out).toMatchObject({ ok: true, history_row: { fanpage: "steelman", sku: "GF393", opening_line: "Túi đeo chéo gọn nhẹ ✨", post_id: "6159_111", posted_at: "2026-11-28T00:06:10+07:00" } });
    expect(out.ok && out.notice_vi).toMatch(/Mã bài: 6159_111/);
    expect(out.ok && out.notice_vi).not.toMatch(/CHẠY THỬ/);
    const again = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111", history: [{ post_id: "6159_111" }] });
    expect(again).toMatchObject({ ok: true, history_row: null });
    const noTime = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111" });
    expect(noTime).toMatchObject({ history_row: { posted_at: "2026-11-28T00:05:20+07:00" } });
  });

  it("a Reel says so; a post id that is only the video id says so loudly; P6 is told which id the ad needs", () => {
    const reel = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: REEL_ID, video_id: REEL_ID, post_kind: "reel" });
    expect(reel).toMatchObject({ ok: true, history_row: { post_id: REEL_ID } });
    expect(reel.ok && reel.notice_vi).toMatch(/dạng Reel/);
    expect(reel.ok && reel.notice_vi).toMatch(new RegExp(`Mã Reel \\(= mã video\\): ${REEL_ID}`));
    expect(reel.ok && reel.notice_vi).toMatch(/P6.*object_story_id.*video_id/);
    expect(reel.ok && reel.notice_vi).not.toMatch(/chưa xác định/);
    const video = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: REEL_ID, video_id: REEL_ID, post_kind: "video" });
    expect(video).toMatchObject({ ok: true, history_row: { post_id: REEL_ID } });
    expect(video.ok && video.notice_vi).toMatch(/⚠️ post_history tạm ghi mã video/);
    const post = launchFinish({ ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111", video_id: "9001" });
    expect(post.ok && post.notice_vi).toMatch(/Mã bài: 6159_111 · mã video: 9001/);
    expect(post.ok && post.notice_vi).not.toMatch(/Reel|P6/);
  });

  it("post_done: a real post with no other slot of the SKU still reserved or dry run ends the post task (TSK-1, Task 5)", () => {
    const real = { ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111" };
    const slot = (fanpage: string, state: string, slot_at = target.slot_at) => ({ sku: "GF393", fanpage, slot_at, state });
    const thisSlot = slot("steelman", "reserved", "2026-11-27T17:05:00.000Z");
    const withSlots = (base: typeof real | typeof finishBase, slots: ReturnType<typeof slot>[]) => launchFinish({ ...base, target: { ...target, slots } });
    expect(withSlots(real, [thisSlot])).toMatchObject({ ok: true, post_done: true });
    expect(withSlots(real, [thisSlot, slot("koko", "used"), slot("golden", "released"), { ...slot("koko", "reserved"), sku: "AB123" }])).toMatchObject({ post_done: true });
    expect(withSlots(real, [thisSlot, slot("koko", "reserved", "2026-11-28T09:00:00+07:00")])).toMatchObject({ post_done: false });
    expect(withSlots(real, [thisSlot, slot("koko", "dry_run", "2026-11-28T09:00:00+07:00")])).toMatchObject({ post_done: false });
    expect(withSlots(real, [slot("steelman", "reserved", "2026-11-29T00:05:00+07:00")])).toMatchObject({ post_done: false });
    expect(launchFinish(real)).toMatchObject({ ok: true, post_done: false });
    expect(withSlots(finishBase, [thisSlot])).toMatchObject({ ok: true, post_done: true });
    // A dry run ends the task only when no slot of the SKU is still reserved; without slots it is not known.
    expect(withSlots(finishBase, [thisSlot, slot("koko", "reserved", "2026-11-28T09:00:00+07:00")])).toMatchObject({ post_done: false });
  });

  it("post_done ignores the camp slots of the SKU: a camp waiting for 0:05 tomorrow does not keep the post task open (ADS-1, P6 Task 6)", () => {
    const real = { ...finishBase, dry_run: false, dry_run_path: null, post_id: "6159_111" };
    const thisSlot = { sku: "GF393", fanpage: "steelman", slot_at: "2026-11-27T17:05:00.000Z", state: "reserved" };
    const campSlot = { sku: "GF393", fanpage: "steelman", slot_at: "2026-11-29T00:05:00+07:00", state: "reserved", kind: "ads" };
    expect(launchFinish({ ...real, target: { ...target, slots: [thisSlot, campSlot] } })).toMatchObject({ ok: true, post_done: true });
    expect(launchFinish({ ...real, target: { ...target, slots: [thisSlot, { ...campSlot, kind: "" }] } })).toMatchObject({ ok: true, post_done: false });
    expect(launchFinish({ ...real, target: { ...target, slots: [thisSlot, { ...campSlot, kind: "story" }] } })).toMatchObject({ ok: true, post_done: false });
  });

  it("a real finish needs the post id", () => {
    expect(launchFinish({ ...finishBase, dry_run: false, dry_run_path: null })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_POST_ID_MISSING" } });
  });
});
