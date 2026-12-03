import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { decideFlowPoll } from "../src/logic/flow-poll.js";
import { checkKhmer } from "../src/logic/khmer-check.js";
import { buildKhmerResults, CHECKS_FILE_PATH, checkKhmerInput, KHMER_SOURCE_FILES, khmerFanpageInputs, khmerSourceFiles, type KhmerFanpageResult } from "../src/logic/khmer-flow.js";
import { launchInputs } from "../src/logic/launch.js";
import { appendSku, fillTemplates } from "../src/logic/templates.js";
import { createServer } from "../src/server.js";

/** Versioned image sets and posts in the logic rules (TSK-1, IMG-3, TXT-3, amend 2026-12-02). */

const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const NOW = "2026-12-02T12:00:00.000Z";

describe("flow-poll names the round folder of the set", () => {
  const failed = (set?: number) =>
    decideFlowPoll({
      sku: "A0123",
      round: 2,
      job_id: "A0123-r2-1",
      shots_to_make: [1],
      poll_count: 1,
      ...(set === undefined ? {} : { set }),
      job: { status: "completed", manifest: { shots: [{ shotId: "S1", status: "error", files: [] }] } },
    });

  it("set 1 keeps the old folder, set 02 names set_02", () => {
    expect(failed(1)).toEqual(failed());
    expect(failed()).toMatchObject({ ok: false, error: { action_vi: expect.stringContaining("02_images/round_2/") } });
    expect(failed(2)).toMatchObject({ ok: false, error: { action_vi: expect.stringContaining("02_images/set_02/round_2/") } });
  });
});

const SETTINGS = { telegram_chat_id: "77", gemini_model_text: "gemini-text", sku_pattern: PATTERN };
const FANPAGES_JSON = JSON.stringify({ golden_home: { display_name: "Golden Home" }, homehub: { display_name: "HomeHub" }, post_02: { display_name: "Bad key" } });
const BRIEF = { sell_price_usd: { value: 29, source: "user" }, promo: { value: "", source: "user" } };
const khmerInput = (overrides: Record<string, unknown> = {}) => ({
  sku: "GF393",
  settings: SETTINGS,
  sku_row: { sku: "GF393", status: "translating", fanpages: '["golden_home"]' },
  brief: BRIEF,
  fanpages_json_text: FANPAGES_JSON,
  ...overrides,
});

describe("khmer translation of a post", () => {
  it("post 1 reads exactly the old source files", () => {
    expect(khmerSourceFiles(1)).toEqual(KHMER_SOURCE_FILES);
    expect(checkKhmerInput(khmerInput({ post: 1 }))).toEqual(checkKhmerInput(khmerInput()));
  });

  it("post 02 reads its texts from 03_content/post_02", () => {
    // Task 8: post NN runs on its task state (task write NN running), not on skus.status.
    const res = checkKhmerInput(khmerInput({ post: 2, task_rows: [{ task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, status: "running" }] }));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.config.source_files).toEqual({
      post_vi: "03_content/post_02/post_vi.txt",
      intro_vi: "03_content/post_02/quick_reply_1_vi.txt",
      offer_vi: "03_content/post_02/quick_reply_2_vi.txt",
    });
  });

  it("refuses a post outside 1..99", () => {
    for (const post of [0, 100, 1.5, "2"]) {
      expect(checkKhmerInput(khmerInput({ post }))).toMatchObject({ ok: false, error: { code: "POST_INVALID" } });
    }
  });

  it("refuses a fanpage key that is a version folder name (it would land in another post's folder)", () => {
    const res = checkKhmerInput(khmerInput({ sku_row: { sku: "GF393", status: "translating", fanpages: '["golden_home","post_02"]' } }));
    expect(res).toMatchObject({ ok: false, error: { code: "FANPAGE_KEY_INVALID", message_vi: expect.stringContaining("post_02") } });
  });

  const translation = { post_km: "កាបូបតូច ស្អាត", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "តម្លៃ {PRICE} ទាក់ទងមក", promo_km: "" };
  const run = (fanpages: string[]): KhmerFanpageResult[] =>
    khmerFanpageInputs({ sku: "GF393", sku_pattern: PATTERN, translation, fanpages: fanpages.map((fanpage) => ({ fanpage })), price: 29, promo_vi: "", has_promo: false }).items.map((item) => {
      const fill = fillTemplates(item.fill_body);
      const append = appendSku(fill.filled.post_km ?? "", item.append_base.sku, { skuPattern: item.append_base.sku_pattern });
      const check = checkKhmer({ ...item.check_base, texts: { post_km: append.text, intro_km: fill.filled.intro_km ?? "", offer_km: fill.filled.offer_km ?? "", promo_km: item.promo_km } });
      return { fanpage: item.fanpage, fill, append, check };
    });

  it("post 1 writes exactly the old files", () => {
    const base = { sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: run(["golden_home"]) };
    expect(buildKhmerResults({ ...base, post: 1 })).toEqual(buildKhmerResults(base));
    expect(buildKhmerResults(base).files.at(-1)?.path).toBe(CHECKS_FILE_PATH);
  });

  it("post 02 writes its Khmer texts and checks.json inside 03_content/post_02 (one or several fanpages)", () => {
    const single = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: run(["golden_home"]), post: 2 });
    expect(single.ok).toBe(true);
    expect(single.files.map((file) => file.path)).toEqual([
      "03_content/post_02/post_km.txt",
      "03_content/post_02/quick_reply_1_km.txt",
      "03_content/post_02/quick_reply_2_km.txt",
      "03_content/post_02/checks.json",
    ]);
    expect(single.checks.fanpages[0]?.files[0]).toBe("03_content/post_02/post_km.txt");

    const several = buildKhmerResults({ sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home", "homehub"], results: run(["golden_home", "homehub"]), post: 2 });
    expect(several.files.map((file) => file.path)).toEqual([
      "03_content/post_02/golden_home/post_km.txt",
      "03_content/post_02/golden_home/quick_reply_1_km.txt",
      "03_content/post_02/golden_home/quick_reply_2_km.txt",
      "03_content/post_02/homehub/post_km.txt",
      "03_content/post_02/homehub/quick_reply_1_km.txt",
      "03_content/post_02/homehub/quick_reply_2_km.txt",
      "03_content/post_02/checks.json",
    ]);
  });
});

const FANPAGES = JSON.stringify({ steelman: { display_name: "SteelMan", facebook_page_id: "61594042516099", ad_account_id: "1" } });
const checksOf = (dir: string) => ({ ok: true, layout: "single", fanpages: [{ fanpage: "steelman", ok: true, errors: [], files: [`${dir}/post_km.txt`, `${dir}/quick_reply_1_km.txt`] }] });
const launchBase = {
  sku: "GF393",
  fanpage: "steelman",
  dry_run: true,
  fanpages_json_text: FANPAGES,
  videos: { video: [{ name: "clip.mp4", path: "video/clip.mp4", bytes: 5_000_000 }] },
  video_file: "video/clip.mp4",
};

describe("launch-inputs takes the Khmer post of the chosen post", () => {
  it("post 1 answers exactly like before", () => {
    const old = launchInputs({ ...launchBase, checks: checksOf("03_content") });
    expect(launchInputs({ ...launchBase, checks: checksOf("03_content"), post: 1 })).toEqual(old);
    expect(old).toMatchObject({ ok: true, post_path: "03_content/post_km.txt" });
  });

  it("post 02 uses 03_content/post_02/post_km.txt", () => {
    expect(launchInputs({ ...launchBase, checks: checksOf("03_content/post_02"), post: 2 })).toMatchObject({ ok: true, post_path: "03_content/post_02/post_km.txt" });
  });

  it("refuses checks of another post than the one asked for", () => {
    const wrong = launchInputs({ ...launchBase, checks: checksOf("03_content"), post: 2 });
    expect(wrong).toMatchObject({ ok: false, error: { code: "LAUNCH_CONTENT_NOT_READY", message_vi: expect.stringContaining("03_content/post_02/checks.json") } });
    expect(launchInputs({ ...launchBase, checks: checksOf("03_content/post_02") })).toMatchObject({ ok: false, error: { code: "LAUNCH_CONTENT_NOT_READY" } });
    expect(launchInputs({ ...launchBase, checks: checksOf("03_content/post_02"), post: 3 })).toMatchObject({ ok: false, error: { code: "LAUNCH_CONTENT_NOT_READY" } });
  });

  it("refuses a post outside 1..99", () => {
    expect(launchInputs({ ...launchBase, checks: checksOf("03_content"), post: 0 })).toMatchObject({ ok: false, error: { code: "POST_INVALID" } });
  });
});

describe("logic routes with set / post", () => {
  const SECRET = "w".repeat(40);
  const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
  const silentLogger: RequestLogger = { write: async () => undefined };
  let server: Server;
  let base: string;
  beforeEach(async () => {
    server = createServer({ secret: SECRET, dataRoot: "unused", logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: AUTH, body: JSON.stringify(body) });

  it("version-paths answers the folders of a set and a post (defaults 01)", async () => {
    expect(await (await post("/logic/version-paths", {})).json()).toEqual({ set: 1, post: 1, images_dir: "02_images", approved_dir: "02_images/approved", content_dir: "03_content" });
    expect(await (await post("/logic/version-paths", { set: 2, post: 3 })).json()).toEqual({
      set: 2,
      post: 3,
      images_dir: "02_images/set_02",
      approved_dir: "02_images/set_02/approved",
      content_dir: "03_content/post_03",
    });
    for (const body of [{ set: 0 }, { post: 100 }, { set: 1.5 }, { set: "2" }, { other: 1 }]) {
      expect((await post("/logic/version-paths", body)).status).toBe(400);
    }
  });

  it("check-khmer-input, khmer-results, launch-inputs and flow-poll-decision take the optional set / post", async () => {
    // Task 8: post NN runs on its task state (task write NN running).
    const task_rows = [{ task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, status: "running" }];
    const input = (await (await post("/logic/check-khmer-input", { ...khmerInput(), post: 2, task_rows })).json()) as { config: { source_files: { post_vi: string } } };
    expect(input.config.source_files.post_vi).toBe("03_content/post_02/post_vi.txt");
    const results = (await (await post("/logic/khmer-results", { sku: "GF393", now: NOW, price: 29, expected_fanpages: ["golden_home"], results: run1(), post: 2 })).json()) as { files: { path: string }[] };
    expect(results.files.at(-1)?.path).toBe("03_content/post_02/checks.json");
    const launch = await (await post("/logic/launch-inputs", { ...launchBase, checks: checksOf("03_content/post_02"), post: 2 })).json();
    expect(launch).toMatchObject({ ok: true, post_path: "03_content/post_02/post_km.txt" });
    const poll = await (
      await post("/logic/flow-poll-decision", { sku: "A0123", round: 1, set: 2, job_id: "j", shots_to_make: [1], poll_count: 1, job: { status: "completed", manifest: { shots: [] } } })
    ).json();
    expect(poll).toMatchObject({ ok: false, error: { action_vi: expect.stringContaining("02_images/set_02/round_1/") } });
    for (const [path, body] of [
      ["/logic/check-khmer-input", { ...khmerInput(), post: 0 }],
      ["/logic/khmer-results", { sku: "GF393", now: NOW, price: 29, expected_fanpages: [], results: [], post: 100 }],
      ["/logic/launch-inputs", { ...launchBase, checks: null, post: "2" }],
      ["/logic/flow-poll-decision", { sku: "A0123", round: 1, set: 0, job_id: "j", shots_to_make: [1], poll_count: 1, job: {} }],
    ] as const) {
      expect((await post(path, body)).status).toBe(400);
    }
  });
});

function run1(): KhmerFanpageResult[] {
  const translation = { post_km: "កាបូបតូច ស្អាត", intro_km: "សួស្តី", offer_km: "តម្លៃ {PRICE}", promo_km: "" };
  return khmerFanpageInputs({ sku: "GF393", sku_pattern: PATTERN, translation, fanpages: [{ fanpage: "golden_home" }], price: 29, promo_vi: "", has_promo: false }).items.map((item) => {
    const fill = fillTemplates(item.fill_body);
    const append = appendSku(fill.filled.post_km ?? "", item.append_base.sku, { skuPattern: item.append_base.sku_pattern });
    const check = checkKhmer({ ...item.check_base, texts: { post_km: append.text, intro_km: fill.filled.intro_km ?? "", offer_km: fill.filled.offer_km ?? "", promo_km: item.promo_km } });
    return { fanpage: item.fanpage, fill, append, check };
  });
}
