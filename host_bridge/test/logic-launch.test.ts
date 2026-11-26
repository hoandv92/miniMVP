import { describe, expect, it } from "vitest";
import {
  FailureOutcome,
  GRAPH_API_BASE,
  LAUNCH_LOCK_LEASE_MIN,
  LaunchStep,
  MAX_UPLOAD_ATTEMPTS,
  MetaStep,
  VIDEO_PROCESSING_MAX_MIN,
  launchFinish,
  launchInputs,
  launchTarget,
  metaReply,
  planLaunch,
} from "../src/logic/launch.js";

const NOW = "2026-11-28T00:05:20+07:00";
const EXEC = "1201";
const baseSettings = { telegram_chat_id: "77", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" };
const slot = (sku: string, fanpage: string, slot_at: string, state: "reserved" | "used" = "reserved", id: unknown = undefined, used_at: string | null = null) => ({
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

  it("keeps catch-up spacing from used slots and passes the late warning", () => {
    const used = slot("OLD1", "koko", "2026-11-27T23:50:00+07:00", "used", 9, "2026-11-28T00:00:00+07:00");
    const out = targetOk(launchTarget({ now: "2026-11-28T00:40:10+07:00", execution_id: EXEC, settings: baseSettings, slots: [used, ...slots], skus }));
    expect(out.target).toMatchObject({ sku: "GF393", run_at: "2026-11-28T00:40:00+07:00", late: true, late_minutes: 35 });
    expect(out.target.warning_vi).toMatch(/Đăng bù SKU GF393/);
  });

  it("needs meta_app_id for a real run and refuses unreadable switches", () => {
    const real = launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, meta_dry_run: "false" }, slots, skus });
    expect(real).toMatchObject({ ok: false, sku: null, error: { code: "META_APP_ID_MISSING" } });
    const withApp = targetOk(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, meta_dry_run: " FALSE ", meta_app_id: "1686855126287905" }, slots, skus }));
    expect(withApp).toMatchObject({ dry_run: false, app_id: "1686855126287905" });
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, meta_dry_run: "maybe" }, slots, skus })).toMatchObject({ ok: false, error: { code: "LAUNCH_SETTING_INVALID" } });
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, launch_paused: "1" }, slots, skus })).toMatchObject({ ok: false, error: { code: "LAUNCH_SETTING_INVALID" } });
  });

  it("refuses a run without a chat to tell, and blocks a due SKU without a video file", () => {
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" }, slots, skus })).toMatchObject({ ok: false, sku: null, error: { code: "LAUNCH_CHAT_ID_MISSING" } });
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: baseSettings, slots, skus: [sku("GF393", "scheduled", ""), sku("H013")] })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_VIDEO_FILE_MISSING" } });
  });

  it("passes schedule errors through", () => {
    expect(launchTarget({ now: NOW, execution_id: EXEC, settings: { ...baseSettings, interval_min: "0" }, slots, skus })).toMatchObject({ ok: false, error: { code: "SCHEDULE_INTERVAL_INVALID" } });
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

  it("a .mov only passes a dry run, with a warning (Resumable Upload lists video/mp4 only)", () => {
    const dry = launchInputs({ ...inputsBase, video_file: "00_source/raw.mov" });
    expect(dry).toMatchObject({ ok: true, video: { file_type: "video/quicktime" } });
    expect(dry.ok && dry.warnings_vi[0]).toMatch(/\.mov/);
    expect(launchInputs({ ...inputsBase, dry_run: false, video_file: "00_source/raw.mov" })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_TYPE_UNSUPPORTED" } });
  });
});

const POST_KM = "សួស្តី ✨ កាបូប\nល្អណាស់\n\n(GF393)";
const target = { slot_at: "2026-11-28T00:05:00+07:00", run_at: "2026-11-28T00:05:00+07:00", late: false, late_minutes: 0, warning_vi: null };
const inputs = { page_id: "61594042516099", page_name: "SteelMan", post_path: "03_content/post_km.txt", video: { name: "clip.mp4", path: "video/clip.mp4", bytes: 5_000_000, file_type: "video/mp4" } };
const planBase = { sku: "GF393", fanpage: "steelman", dry_run: true, now: NOW, app_id: "1686855126287905", rows: [] as Record<string, unknown>[], post_km: POST_KM, target, inputs, warnings_vi: [] as string[] };
const row = (action: string, state: string, external_id: string | null, at = "2026-11-28T00:05:30+07:00", id = 1) => ({ id, idempotency_key: `GF393:steelman:${action}`, state, external_id, created_at: at, updated_at: at });

function planOk(result: ReturnType<typeof planLaunch>) {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}`);
  return result;
}

describe("planLaunch (LCH-1, dedupe rules of data_tables.md)", () => {
  it("dry run: writes both steps done with DRY_RUN and the parameters a real run would send", () => {
    const out = planOk(planLaunch(planBase));
    expect(out.next).toBe(LaunchStep.Dry);
    expect(out.keys).toEqual({ video_upload: "GF393:steelman:video_upload", post: "GF393:steelman:post" });
    expect(out.records_now.map((r) => [r.idempotency_key, r.state, r.external_id])).toEqual([
      ["GF393:steelman:video_upload", "done", "DRY_RUN"],
      ["GF393:steelman:post", "done", "DRY_RUN"],
    ]);
    const file = out.dry_run_file;
    expect(file?.path).toBe("04_launch/dry_run_20261128_000520.json");
    const content = file?.content as Record<string, unknown>;
    expect(content).toMatchObject({ dry_run: true, sku: "GF393", fanpage: "steelman", page_id: "61594042516099", slot_at: target.slot_at, run_at: target.run_at, post_text: POST_KM, video: { path: "video/clip.mp4", bytes: 5_000_000, file_type: "video/mp4" } });
    const text = JSON.stringify(content);
    expect(text).toContain(`${GRAPH_API_BASE}/1686855126287905/uploads`);
    expect(text).toContain(`${GRAPH_API_BASE}/61594042516099/videos`);
    expect(text).not.toMatch(/EAA[A-Za-z0-9]{10,}|access_token=/);
  });

  it("dry run a second time skips both steps but still writes the file", () => {
    const out = planOk(planLaunch({ ...planBase, rows: [row("video_upload", "done", "DRY_RUN"), row("post", "done", "DRY_RUN")] }));
    expect(out.records_now).toEqual([]);
    expect(out.decisions.video_upload.decision).toBe("skip");
    expect(out.dry_run_file).not.toBeNull();
  });

  it("real run without rows: upload first, each started record written just before its call", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false }));
    expect(out.next).toBe(LaunchStep.Upload);
    expect(out.records.video_upload).toMatchObject({ state: "started", external_id: "" });
    expect(out.records.post).toMatchObject({ state: "started", external_id: "" });
    expect(out.records_now).toEqual([]);
    expect(out.upload).toEqual({ file_name: "clip.mp4", file_length: 5_000_000, file_type: "video/mp4" });
    expect(out.dry_run_file).toBeNull();
  });

  it("real run ignores DRY_RUN rows (turning the dry run off creates everything once)", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", "DRY_RUN"), row("post", "done", "DRY_RUN")] }));
    expect(out.next).toBe(LaunchStep.Upload);
  });

  it("an uploaded video goes straight to the post with its handle; a stopped upload starts a new session", () => {
    const done = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", "h:abc")] }));
    expect(done).toMatchObject({ next: LaunchStep.Post, upload_handle: "h:abc", records: { video_upload: null, post: { state: "started" } } });
    const stopped = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "started", "")] }));
    expect(stopped).toMatchObject({ next: LaunchStep.Upload, records: { video_upload: null } });
  });

  it("a post stopped half way is looked up on the feed first, in a window around its start", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", "h:abc"), row("post", "started", null, "2026-11-28T00:06:00+07:00")] }));
    expect(out).toMatchObject({ next: LaunchStep.LookupPost, after_lookup_miss: LaunchStep.Post, upload_handle: "h:abc", records: { post: null } });
    expect(out.lookup).toEqual({ since: "2026-11-28T00:01:00+07:00", until: "2026-11-28T00:10:20+07:00", since_unix: Date.parse("2026-11-28T00:01:00+07:00") / 1000, until_unix: Date.parse("2026-11-28T00:10:20+07:00") / 1000 });
    const noUpload = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("post", "started", null)] }));
    expect(noUpload.after_lookup_miss).toBe(LaunchStep.Upload);
  });

  it("a finished post only waits for the video and the post id", () => {
    const out = planOk(planLaunch({ ...planBase, dry_run: false, rows: [row("video_upload", "done", "h:abc"), row("post", "done", "9001")] }));
    expect(out).toMatchObject({ next: LaunchStep.CheckVideo, post_video_id: "9001", post_started_at: "2026-11-28T00:05:30+07:00" });
  });

  it("refuses an empty post or one without its (SKU) line, and a real upload without meta_app_id", () => {
    expect(planLaunch({ ...planBase, post_km: "  " })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_POST_EMPTY" } });
    expect(planLaunch({ ...planBase, post_km: "សួស្តី" })).toMatchObject({ ok: false, error: { code: "LAUNCH_POST_SKU_MISSING" } });
    expect(planLaunch({ ...planBase, dry_run: false, app_id: null })).toMatchObject({ ok: false, error: { code: "META_APP_ID_MISSING" } });
  });

  it("passes dedupe errors through with the SKU", () => {
    expect(planLaunch({ ...planBase, rows: [row("post", "weird", null)] })).toMatchObject({ ok: false, sku: "GF393", error: { code: "OUTBOUND_STATE_INVALID" } });
  });
});

const ok200 = (body: unknown) => ({ statusCode: 200, body });
const metaError = (statusCode: number, code: number, message = "Invalid parameter") => ({ statusCode, body: { error: { message, type: "OAuthException", code, fbtrace_id: "x" } } });
const transport = { error: { message: "socket hang up" } };

describe("metaReply (Meta answers of each step)", () => {
  it("reads the upload session, the file handle and the resume offset", () => {
    expect(metaReply({ step: MetaStep.UploadSession, relay: ok200({ id: "upload:MTph?sig=AR" }), now: NOW })).toEqual({ ok: true, session_id: "upload:MTph?sig=AR" });
    expect(metaReply({ step: MetaStep.UploadSession, relay: ok200({ id: "123" }), now: NOW })).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["video_upload"] });
    expect(metaReply({ step: MetaStep.UploadFile, relay: ok200({ h: "2:c2FtcGxl" }), now: NOW, attempt: 1 })).toEqual({ ok: true, done: true, handle: "2:c2FtcGxl" });
    expect(metaReply({ step: MetaStep.UploadOffset, relay: ok200({ id: "upload:x", file_offset: 4096 }), now: NOW, file_length: 5_000_000 })).toEqual({ ok: true, file_offset: 4096 });
    expect(metaReply({ step: MetaStep.UploadOffset, relay: ok200({ file_offset: 5_000_000 }), now: NOW, file_length: 5_000_000 })).toMatchObject({ ok: false, error: { code: "META_UPLOAD_HANDLE_LOST" } });
  });

  it("resumes a broken upload a bounded number of times", () => {
    expect(metaReply({ step: MetaStep.UploadFile, relay: transport, now: NOW, attempt: 1 })).toEqual({ ok: true, done: false, retry: true });
    expect(metaReply({ step: MetaStep.UploadFile, relay: { statusCode: 503, body: {} }, now: NOW, attempt: MAX_UPLOAD_ATTEMPTS - 1 })).toEqual({ ok: true, done: false, retry: true });
    expect(metaReply({ step: MetaStep.UploadFile, relay: transport, now: NOW, attempt: MAX_UPLOAD_ATTEMPTS })).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["video_upload"] });
    expect(metaReply({ step: MetaStep.UploadFile, relay: metaError(400, 100), now: NOW, attempt: 1 })).toMatchObject({ ok: false, outcome: FailureOutcome.Failed });
  });

  it("a post refused by Meta fails both steps; an unclear answer keeps it for the lookup", () => {
    expect(metaReply({ step: MetaStep.Post, relay: ok200({ id: "9001" }), now: NOW })).toEqual({ ok: true, video_id: "9001" });
    const refused = metaReply({ step: MetaStep.Post, relay: metaError(400, 100, "Invalid upload handle"), now: NOW });
    expect(refused).toMatchObject({ ok: false, outcome: FailureOutcome.Failed, fail_actions: ["post", "video_upload"] });
    expect(!refused.ok && refused.error.message_vi).toMatch(/\(#100\) Invalid upload handle/);
    for (const relay of [transport, { statusCode: 500, body: {} }, ok200({})]) {
      expect(metaReply({ step: MetaStep.Post, relay, now: NOW })).toMatchObject({ ok: false, outcome: FailureOutcome.Unknown, fail_actions: [] });
    }
  });

  it("names the credential to fix when the token is refused", () => {
    const out = metaReply({ step: MetaStep.Post, relay: metaError(401, 190, "Error validating access token"), now: NOW });
    expect(!out.ok && out.error.action_vi).toMatch(/meta_system_user/);
  });

  it("waits for the video to be ready, within a bounded time", () => {
    const started = "2026-11-28T00:06:00+07:00";
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "ready" } }), now: NOW, started_at: started })).toEqual({ ok: true, ready: true, video_status: "ready" });
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "processing", processing_progress: 40 } }), now: "2026-11-28T00:10:00+07:00", started_at: started })).toEqual({ ok: true, ready: false, video_status: "processing" });
    const late = `2026-11-28T00:${String(6 + VIDEO_PROCESSING_MAX_MIN + 1).padStart(2, "0")}:00+07:00`;
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "processing" } }), now: late, started_at: started })).toMatchObject({ ok: false, outcome: FailureOutcome.None, error: { code: "META_VIDEO_TIMEOUT" } });
    expect(metaReply({ step: MetaStep.VideoStatus, relay: ok200({ status: { video_status: "error" } }), now: NOW, started_at: started })).toMatchObject({ ok: false, outcome: FailureOutcome.None, error: { code: "META_VIDEO_FAILED" } });
    expect(metaReply({ step: MetaStep.VideoStatus, relay: transport, now: NOW, started_at: started })).toMatchObject({ ok: false, outcome: FailureOutcome.None });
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

  it("confirm: waits for the new post to show on the feed, then gives up without touching the rows", () => {
    const started = "2026-11-28T00:06:00+07:00";
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: feed([]), now: NOW, message: POST_KM, video_id: "9001", started_at: started, ...window })).toEqual({ ok: true, found: false, next: "wait" });
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: transport, now: NOW, message: POST_KM, video_id: "9001", started_at: started, ...window })).toEqual({ ok: true, found: false, next: "wait" });
    const late = "2026-11-28T00:30:00+07:00";
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: feed([]), now: late, message: POST_KM, video_id: "9001", started_at: started, ...window })).toMatchObject({ ok: false, outcome: FailureOutcome.None, error: { code: "META_POST_NOT_FOUND" } });
    const hit = { id: "6159_111", message: "x", created_time: "2026-11-27T17:06:10+0000", object_id: "9001" };
    expect(metaReply({ step: MetaStep.Feed, purpose: "confirm", relay: feed([hit]), now: NOW, message: POST_KM, video_id: "9001", started_at: started, ...window })).toMatchObject({ found: true, post_id: "6159_111", next: "finish" });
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
  it("dry run: slot used at run_at, SKU launching, no post_history row, a notice that says it was a dry run", () => {
    const out = launchFinish(finishBase);
    expect(out).toMatchObject({ ok: true, history_row: null, slot: { state: "used", used_at: target.run_at }, sku_status: "launching" });
    expect(out.ok && out.notice_vi).toMatch(/CHẠY THỬ/);
    expect(out.ok && out.notice_vi).toMatch(/dry_run_20261128_000520\.json/);
    expect(out.ok && out.notice_vi).toMatch(/không gửi gì lên Meta/);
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

  it("a real finish needs the post id", () => {
    expect(launchFinish({ ...finishBase, dry_run: false, dry_run_path: null })).toMatchObject({ ok: false, sku: "GF393", error: { code: "LAUNCH_POST_ID_MISSING" } });
  });
});
