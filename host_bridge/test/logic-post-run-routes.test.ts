import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

/** LCH-2 routes: /post choices and the run-aware launch bodies (old bodies keep working). */
const SECRET = "r".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };
const NOW = "2026-12-03T10:00:00+07:00";
const FANPAGES = JSON.stringify({ steelman: { display_name: "SteelMan", facebook_page_id: "61594042516099", ad_account_id: "1" } });
const checks = { ok: true, fanpages: [{ fanpage: "steelman", ok: true, files: ["03_content/post_km.txt"] }] };
const videos = { sku: "GF393", video: [{ name: "GF393_05.mp4", path: "video/GF393_05.mp4", bytes: 5_000_000 }], source: [] };

describe("post run routes (LCH-2)", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    server = createServer({ secret: SECRET, dataRoot: "unused", logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: AUTH, body: JSON.stringify(body) });
  const json = async (path: string, body: unknown) => (await post(path, body)).json();

  it("post-run-start, post-run-choices and post-run-check answer 200 and refuse bad bodies", async () => {
    const start = { sku: "gf393", fanpage: "steelman", sku_row: { sku: "GF393", fanpages: '["steelman"]' }, task_rows: [], fanpages_json_text: FANPAGES, now: NOW };
    expect(await json("/logic/post-run-start", start)).toMatchObject({ ok: true, post_run: 2, fanpages: ["steelman"] });
    expect((await post("/logic/post-run-start", { ...start, now: "x" })).status).toBe(400);
    // Task 10: /retry SKU post NN at the choice asks run NN again; a run that is not a number is a bad body.
    const blocked = [{ task_id: "GF393-post-02", sku: "GF393", type: "post", run_no: 2, status: "blocked" }];
    expect(await json("/logic/post-run-start", { ...start, task_rows: blocked, post_run: 2 })).toMatchObject({ ok: true, post_run: 2, change: { status: "waiting", step: "post_choice" } });
    expect((await post("/logic/post-run-start", { ...start, post_run: "02" })).status).toBe(400);

    const choices = { sku: "GF393", fanpages: ["steelman"], posts: [{ post: 1, checks, post_vi: "Mở đầu" }], videos };
    expect(await json("/logic/post-run-choices", choices)).toMatchObject({ ok: true, post_buttons: [{ choice: "p1" }], video_buttons: [{ choice: "v1" }] });
    expect((await post("/logic/post-run-choices", { ...choices, fanpages: [] })).status).toBe(400);

    const check = { sku: "GF393", post_run: 2, post: 1, video_file: "video/GF393_05.mp4", fanpages: ["steelman"], mode: "now", checks, post_vi: "Mở đầu", videos, dry_run: "true", history: [{ fanpage: "steelman", opening_line: "Mở đầu", posted_at: "2026-11-27T10:05:00+07:00" }], now: NOW, task_rows: [] };
    const out = await json("/logic/post-run-check", check);
    expect(out).toMatchObject({ ok: true, slot: { run_no: 2, post: 1, video_file: "video/GF393_05.mp4" }, warnings_vi: [expect.stringMatching(/steelman/)] });
    expect((await post("/logic/post-run-check", { ...check, dry_run: "yes" })).status).toBe(400);
  });

  it("decide-outbound, plan-slots and launch routes take the run; bodies without it are run 01", async () => {
    expect(await json("/logic/decide-outbound", { sku: "GF393", fanpage: "steelman", action: "post", run: 2, rows: [], dry_run: false })).toMatchObject({ key: "GF393:steelman:post:02" });
    const slots = [{ slot_at: "2026-12-04T00:05:00+07:00", sku: "GF393", fanpage: "steelman", state: "reserved", run_no: null, post: "", video_file: null }];
    expect(await json("/logic/plan-slots", { mode: "next_day", sku: "GF393", fanpages: ["steelman"], now: NOW, slots, run_no: 2, post: 1, video_file: "video/GF393_05.mp4" })).toMatchObject({
      ok: true,
      slots: [{ already_reserved: false, run_no: 2, video_file: "video/GF393_05.mp4" }],
    });
    const target = { now: "2026-12-04T00:05:10+07:00", execution_id: "1", settings: { telegram_chat_id: "77" }, slots: [{ id: 5, ...slots[0], run_no: 2, video_file: "video/GF393_05.mp4" }], skus: [{ sku: "GF393", status: "launching", video_file: "video/GF393_04.mp4" }], tasks: [{ task_id: "GF393-post-02", sku: "GF393", type: "post", run_no: 2, status: "running" }] };
    expect(await json("/logic/launch-target", target)).toMatchObject({ ok: true, run: true, target: { slot_id: 5, run_no: 2, video_file: "video/GF393_05.mp4", task_id: "GF393-post-02", checks_path: "03_content/checks.json" } });
    const inputs = { page_id: "61594042516099", page_name: "SteelMan", post_path: "03_content/post_km.txt", video: { name: "GF393_05.mp4", path: "video/GF393_05.mp4", bytes: 5_000_000, file_type: "video/mp4" } };
    const plan = { sku: "GF393", fanpage: "steelman", dry_run: true, now: NOW, rows: [], post_km: "សួស្តី\n\n(GF393)", target: { slot_at: NOW, run_at: NOW, late: false, late_minutes: 0 }, inputs, run_no: 2, post: 1 };
    expect(await json("/logic/launch-plan", plan)).toMatchObject({ ok: true, keys: { post: "GF393:steelman:post:02" }, dry_run_file: { path: "04_launch/dry_run_20261203_100000_run_02.json" } });
    const finish = { sku: "GF393", fanpage: "steelman", dry_run: false, now: NOW, target: { slot_at: NOW, run_at: NOW, late: false, late_minutes: 0, sku_status: "launching", slots: [{ sku: "GF393", fanpage: "steelman", slot_at: NOW, state: "reserved", run_no: 2 }] }, post_id: "9002", history: [], run_no: 2, post: 1 };
    expect(await json("/logic/launch-finish", finish)).toMatchObject({ ok: true, run_no: 2, update_sku: false, post_done: true });
    expect((await post("/logic/launch-finish", { ...finish, run_no: 0 })).status).toBe(400);
  });
});
