import { describe, expect, it } from "vitest";
import { checkPostRun, postRunChoices, startPostRun } from "../src/logic/post-run.js";

/** LCH-2, TSK-1 (amend 2026-12-02): `/post SKU [fanpage]` — which post, which video, which fanpage(s), now or next day. */
const NOW = "2026-12-03T10:00:00+07:00";
const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const FANPAGES = JSON.stringify({
  _note: "x",
  steelman: { display_name: "SteelMan", facebook_page_id: "61594042516099", ad_account_id: "1" },
  koko: { display_name: "Koko", facebook_page_id: "61594042516100", ad_account_id: "2" },
  nopage: { display_name: "No id", facebook_page_id: "", ad_account_id: "" },
});
const skuRow = { sku: "GF393", status: "launching", fanpages: '["steelman","koko"]' };
const task = (type: string, run: number, status: string) => ({ task_id: `GF393-${type}-${String(run).padStart(2, "0")}`, sku: "GF393", type, run_no: run, status });
const startBase = { sku: "gf393", sku_row: skuRow, task_rows: [task("post", 1, "done"), task("write", 1, "done"), task("write", 2, "done"), task("write", 3, "running")], fanpages_json_text: FANPAGES, now: NOW, sku_pattern: PATTERN };

describe("startPostRun", () => {
  it("opens post run 02 (run 01 is the default flow's), on every fanpage of the SKU, and lists the posts that can be posted", () => {
    const out = startPostRun(startBase);
    expect(out).toMatchObject({ ok: true, sku: "GF393", post_run: 2, task_id: "GF393-post-02", fanpages: ["steelman", "koko"], queued: false });
    expect(out.ok && out.candidates).toEqual([
      { post: 1, post_no: "01", checks_path: "03_content/checks.json", post_vi_path: "03_content/post_vi.txt" },
      { post: 2, post_no: "02", checks_path: "03_content/post_02/checks.json", post_vi_path: "03_content/post_02/post_vi.txt" },
    ]);
  });

  it("a SKU without any task row still starts at run 02 (its P5 post is run 01)", () => {
    expect(startPostRun({ ...startBase, task_rows: [] })).toMatchObject({ ok: true, post_run: 2 });
  });

  it("takes one fanpage of the SKU when given, and refuses one that is not the SKU's", () => {
    expect(startPostRun({ ...startBase, fanpage: " SteelMan " })).toMatchObject({ ok: true, fanpages: ["steelman"] });
    expect(startPostRun({ ...startBase, fanpage: "golden_home" })).toMatchObject({ ok: false, error: { code: "POST_FANPAGE_NOT_OF_SKU" } });
  });

  it("a post run waiting for its choices does not hold the post lane (KQT-6)", () => {
    expect(checkPostRun({ ...checkBase, task_rows: [task("post", 3, "waiting")] })).toMatchObject({ ok: true, queued: false });
  });

  it("queues behind a post run of the SKU that is queued or running", () => {
    const out = startPostRun({ ...startBase, task_rows: [task("post", 1, "running")] });
    expect(out).toMatchObject({ ok: true, post_run: 2, queued: true, ahead: ["GF393-post-01"] });
  });

  it("refuses a missing SKU, a SKU without fanpages, unreadable fanpages.json or a fanpage without page id", () => {
    expect(startPostRun({ ...startBase, sku_row: null })).toMatchObject({ ok: false, error: { code: "SKU_NOT_FOUND" } });
    expect(startPostRun({ ...startBase, sku_row: { ...skuRow, fanpages: "[]" } })).toMatchObject({ ok: false, error: { code: "POST_FANPAGES_EMPTY" } });
    expect(startPostRun({ ...startBase, sku_row: { ...skuRow, fanpages: "not json" } })).toMatchObject({ ok: false, error: { code: "POST_FANPAGES_EMPTY" } });
    expect(startPostRun({ ...startBase, fanpages_json_text: "{" })).toMatchObject({ ok: false, error: { code: "POST_FANPAGES_UNREADABLE" } });
    expect(startPostRun({ ...startBase, sku_row: { ...skuRow, fanpages: '["nopage"]' } })).toMatchObject({ ok: false, error: { code: "POST_PAGE_ID_MISSING" } });
    expect(startPostRun({ ...startBase, sku: "bad sku" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
  });

  it("every refusal says what to do in Vietnamese", () => {
    const out = startPostRun({ ...startBase, fanpage: "golden_home" });
    expect(!out.ok && out.error.message_vi).toMatch(/golden_home/);
    expect(!out.ok && out.error.action_vi).toMatch(/steelman/);
  });
});

const checks01 = {
  ok: true,
  layout: "per_fanpage",
  fanpages: [
    { fanpage: "steelman", ok: true, files: ["03_content/steelman/post_km.txt"] },
    { fanpage: "koko", ok: true, files: ["03_content/koko/post_km.txt"] },
  ],
};
const checks02 = { ok: true, layout: "single", fanpages: [{ fanpage: "steelman", ok: true, files: ["03_content/post_02/post_km.txt"] }, { fanpage: "koko", ok: true, files: ["03_content/post_02/post_km.txt"] }] };
const videos = {
  video: [
    { name: "GF393_04.mp4", path: "video/GF393_04.mp4", bytes: 69_000_000 },
    { name: "GF393_05.mov", path: "video/GF393_05.mov", bytes: 9_000_000 },
    { name: "tiny.mp4", path: "video/tiny.mp4", bytes: 10 },
  ],
  source: [{ name: "raw.mp4", path: "00_source/raw.mp4", bytes: 9_000_000 }],
};

describe("postRunChoices", () => {
  it("lists ready posts with a short label, the videos of video/ and the two modes", () => {
    const out = postRunChoices({
      sku: "GF393",
      fanpages: ["steelman", "koko"],
      posts: [
        { post: 1, checks: checks01, post_vi: "🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm vội vàng.\nThân" },
        { post: 2, checks: checks02, post_vi: "Quà tặng\nThân" },
        { post: 3, checks: { ...checks02, ok: false }, post_vi: null },
      ],
      videos,
    });
    if (!out.ok) throw new Error(out.error.code);
    expect(out.post_buttons).toEqual([
      { label: expect.stringMatching(/^Bài 01 · Túi đeo chéo/), choice: "p1" },
      { label: "Bài 02 · Quà tặng", choice: "p2" },
    ]);
    expect(out.post_buttons.every((button) => button.label.length <= 40)).toBe(true);
    expect(out.posts.find((p) => p.post === 3)).toMatchObject({ ready: false, reason_vi: expect.stringMatching(/chưa/) });
    expect(out.videos.map((v) => v.path)).toEqual(["video/GF393_04.mp4", "video/GF393_05.mov", "video/tiny.mp4"]);
    expect(out.video_buttons.map((b) => b.choice)).toEqual(["v1", "v2", "v3"]);
    // SCH-2: a post run always posts now; there is no schedule question any more.
    expect(out).not.toHaveProperty("mode_buttons");
    expect(out.text_vi).toMatch(/GF393/);
  });

  it("a post not translated for one of the chosen fanpages is not ready", () => {
    const onlySteelman = { ...checks02, fanpages: [checks02.fanpages[0]] };
    const out = postRunChoices({ sku: "GF393", fanpages: ["steelman", "koko"], posts: [{ post: 1, checks: checks01 }, { post: 2, checks: onlySteelman }], videos });
    expect(out.ok && out.posts.find((p) => p.post === 2)).toMatchObject({ ready: false, reason_vi: expect.stringMatching(/koko/) });
  });

  it("refuses when no post is ready or video/ has no video (00_source is not offered)", () => {
    expect(postRunChoices({ sku: "GF393", fanpages: ["steelman"], posts: [{ post: 1, checks: null }], videos })).toMatchObject({ ok: false, error: { code: "POST_NONE_READY" } });
    expect(postRunChoices({ sku: "GF393", fanpages: ["steelman"], posts: [{ post: 1, checks: checks01 }], videos: { video: [], source: videos.source } })).toMatchObject({ ok: false, error: { code: "POST_VIDEO_NONE" } });
    expect(postRunChoices({ sku: "GF393", fanpages: ["steelman"], posts: [{ post: 1, checks: checks01 }], videos: null })).toMatchObject({ ok: false, error: { code: "POST_VIDEO_NONE" } });
  });
});

const history = [
  { fanpage: "steelman", sku: "GF393", opening_line: "🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm vội vàng.", post_id: "2202886183639873", posted_at: "2026-11-27T10:05:00+07:00" },
  { fanpage: "koko", sku: "X1", opening_line: "Khác", post_id: "1", posted_at: "2026-11-27T10:05:00+07:00" },
];
const checkBase = {
  sku: "GF393",
  post_run: 2,
  post: 1,
  video_file: "video/GF393_04.mp4",
  fanpages: ["steelman", "koko"],
  mode: "now",
  checks: checks01 as unknown,
  post_vi: "🎒 Túi đeo chéo gọn nhẹ cho buổi sáng đi làm vội vàng.\nThân",
  videos,
  dry_run: false,
  history,
  now: NOW,
  task_rows: [task("post", 1, "done")],
  sku_pattern: PATTERN,
};

describe("checkPostRun", () => {
  it("accepts post 01 again with another video and builds the run's task input and slot columns", () => {
    const out = checkPostRun(checkBase);
    expect(out).toMatchObject({
      ok: true,
      sku: "GF393",
      post_run: 2,
      task_id: "GF393-post-02",
      queued: false,
      mode: "now",
      change: { type: "post", run_no: 2, status: "running", step: "scheduled", input: { post_run: 2, post: 1, video: "video/GF393_04.mp4", fanpages: "steelman,koko", mode: "now" } },
      slot: { run_no: 2, post: 1, video_file: "video/GF393_04.mp4" },
      post_dir: "03_content",
      post_vi_path: "03_content/post_vi.txt",
    });
    expect(out.ok && out.message_vi).toMatch(/lượt đăng 02/);
  });

  it("an opening line already used on the fanpage within 60 days is a warning, never a block", () => {
    const out = checkPostRun(checkBase);
    expect(out.ok).toBe(true);
    expect(out.ok && out.warnings_vi).toHaveLength(1);
    expect(out.ok && out.warnings_vi[0]).toMatch(/steelman/);
    expect(out.ok && out.warnings_vi[0]).toMatch(/cảnh báo/);
    const old = [{ ...history[0], posted_at: "2026-09-01T10:00:00+07:00" }];
    expect(checkPostRun({ ...checkBase, history: old })).toMatchObject({ ok: true, warnings_vi: [] });
    expect(checkPostRun({ ...checkBase, history: old, days: 120 })).toMatchObject({ ok: true, warnings_vi: [expect.stringMatching(/steelman/)] });
  });

  it("a missing Vietnamese post is a warning (no opening line to compare), not a block", () => {
    expect(checkPostRun({ ...checkBase, post_vi: null })).toMatchObject({ ok: true, warnings_vi: [expect.stringMatching(/post_vi/)] });
  });

  it("post NN reads its own folder and always posts now (SCH-2)", () => {
    const { mode: _mode, ...noMode } = checkBase;
    const out = checkPostRun({ ...noMode, post: 2, checks: checks02, post_vi: "Quà tặng" });
    expect(out).toMatchObject({ ok: true, mode: "now", post_dir: "03_content/post_02", post_vi_path: "03_content/post_02/post_vi.txt", change: { input: { mode: "now" } } });
  });

  it("refuses a post that is not translated or whose checks.json did not pass, naming the post", () => {
    for (const checks of [null, { ...checks01, ok: false }, { ...checks01, fanpages: [checks01.fanpages[0]] }]) {
      const out = checkPostRun({ ...checkBase, checks });
      expect(out).toMatchObject({ ok: false, error: { code: "POST_NOT_READY" } });
      expect(!out.ok && out.error.message_vi).toMatch(/Bài 01/);
    }
    // checks.json of post 01 must point inside 03_content, not inside a post_NN folder.
    expect(checkPostRun({ ...checkBase, post: 1, checks: checks02 })).toMatchObject({ ok: false, error: { code: "POST_NOT_READY" } });
  });

  it("checks the video: in video/, inside Meta's limits, .mov only in a dry run (with a warning)", () => {
    expect(checkPostRun({ ...checkBase, video_file: "00_source/raw.mp4" })).toMatchObject({ ok: false, error: { code: "POST_VIDEO_NOT_IN_FOLDER" } });
    expect(checkPostRun({ ...checkBase, video_file: "video/gone.mp4" })).toMatchObject({ ok: false, error: { code: "POST_VIDEO_NOT_IN_FOLDER" } });
    expect(checkPostRun({ ...checkBase, video_file: "video/tiny.mp4" })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_SIZE_INVALID" } });
    expect(checkPostRun({ ...checkBase, video_file: "video/GF393_05.mov" })).toMatchObject({ ok: false, error: { code: "LAUNCH_VIDEO_TYPE_UNSUPPORTED" } });
    const dry = checkPostRun({ ...checkBase, video_file: "video/GF393_05.mov", dry_run: true });
    expect(dry.ok && dry.warnings_vi.join(" ")).toMatch(/\.mov/);
  });

  it("refuses a bad mode, a bad post, a run below 02 and a run already used", () => {
    expect(checkPostRun({ ...checkBase, mode: "later" })).toMatchObject({ ok: false, error: { code: "POST_MODE_INVALID" } });
    // The old "next day" button (a question sent before SCH-2) is refused with a clear message, not silently posted now.
    expect(checkPostRun({ ...checkBase, mode: "next" })).toMatchObject({ ok: false, error: { code: "POST_NEXT_DAY_REMOVED" } });
    expect(checkPostRun({ ...checkBase, post: 0 })).toMatchObject({ ok: false, error: { code: "POST_INVALID" } });
    expect(checkPostRun({ ...checkBase, post_run: 1 })).toMatchObject({ ok: false, error: { code: "POST_RUN_INVALID" } });
    expect(checkPostRun({ ...checkBase, post_run: 100 })).toMatchObject({ ok: false, error: { code: "POST_RUN_INVALID" } });
    for (const status of ["done", "blocked", "cancelled"]) {
      expect(checkPostRun({ ...checkBase, task_rows: [task("post", 2, status)] })).toMatchObject({ ok: false, error: { code: "POST_RUN_TAKEN" } });
    }
    // The run's own row written at /post time (waiting for the choices) is fine.
    expect(checkPostRun({ ...checkBase, task_rows: [task("post", 2, "waiting")] })).toMatchObject({ ok: true, queued: false });
  });

  it("queues when another post run of the SKU still runs", () => {
    expect(checkPostRun({ ...checkBase, task_rows: [task("post", 1, "running")] })).toMatchObject({ ok: true, queued: true, change: { status: "queued" } });
  });

  it("refuses an empty fanpage list", () => {
    expect(checkPostRun({ ...checkBase, fanpages: [] })).toMatchObject({ ok: false, error: { code: "POST_FANPAGES_EMPTY" } });
  });
});

describe("startPostRun: the run's own task row, and /retry at the choice (LCH-2, Task 10)", () => {
  it("returns the waiting row that keeps run NN while Bắp Đại Ca chooses (step post_choice)", () => {
    expect(startPostRun(startBase)).toMatchObject({
      ok: true,
      change: { type: "post", run_no: 2, status: "waiting", step: "post_choice", input: { post_run: 2, fanpages: "steelman,koko" } },
    });
    expect(startPostRun({ ...startBase, fanpage: "koko" })).toMatchObject({ ok: true, change: { input: { post_run: 2, fanpages: "koko" } } });
  });

  it("with post_run asks the same run again instead of opening a new one; the lane leaves the run itself out", () => {
    const rows = [task("post", 1, "done"), task("post", 2, "running"), task("write", 2, "done")];
    const out = startPostRun({ ...startBase, task_rows: rows, post_run: 2 });
    expect(out).toMatchObject({ ok: true, post_run: 2, task_id: "GF393-post-02", queued: false, ahead: [], change: { run_no: 2, status: "waiting", step: "post_choice" } });
    expect(out.ok && out.message_vi).toMatch(/lượt đăng 02/);
    expect(out.ok && out.candidates.map((c) => c.post)).toEqual([1, 2]);
    const busy = startPostRun({ ...startBase, task_rows: [...rows, task("post", 3, "running")], post_run: 2 });
    expect(busy).toMatchObject({ ok: true, post_run: 2, queued: true, ahead: ["GF393-post-03"] });
    for (const status of ["blocked", "queued", "waiting"]) {
      expect(startPostRun({ ...startBase, task_rows: [task("post", 2, status)], post_run: 2 })).toMatchObject({ ok: true, post_run: 2 });
    }
  });

  it("refuses a retried run that is not a /post run, does not exist or is finished", () => {
    expect(startPostRun({ ...startBase, post_run: 1 })).toMatchObject({ ok: false, error: { code: "POST_RUN_INVALID" } });
    expect(startPostRun({ ...startBase, post_run: 100 })).toMatchObject({ ok: false, error: { code: "POST_RUN_INVALID" } });
    expect(startPostRun({ ...startBase, post_run: 4 })).toMatchObject({ ok: false, error: { code: "POST_RUN_NOT_FOUND" } });
    for (const status of ["done", "cancelled"]) {
      expect(startPostRun({ ...startBase, task_rows: [task("post", 2, status)], post_run: 2 })).toMatchObject({ ok: false, error: { code: "POST_RUN_TAKEN" } });
    }
  });
});

describe("postRunChoices: at most 9 posts (request_approval takes 1-9 buttons)", () => {
  const checksOf = (post: number) => ({
    ok: true,
    fanpages: ["steelman", "koko"].map((fanpage) => ({ fanpage, ok: true, files: [post === 1 ? `03_content/${fanpage}/post_km.txt` : `03_content/post_${String(post).padStart(2, "0")}/post_km.txt`] })),
  });

  it("keeps the 9 latest ready posts and says the older ones are left out", () => {
    const posts = Array.from({ length: 11 }, (_, index) => ({ post: index + 1, checks: checksOf(index + 1) }));
    const out = postRunChoices({ sku: "GF393", fanpages: ["steelman", "koko"], posts, videos });
    if (!out.ok) throw new Error(out.error.code);
    expect(out.post_buttons.map((button) => button.choice)).toEqual(["p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10", "p11"]);
    expect(out.text_vi).toMatch(/9 bài mới nhất/);
    const few = postRunChoices({ sku: "GF393", fanpages: ["steelman", "koko"], posts: posts.slice(0, 9), videos });
    expect(few.ok && few.post_buttons).toHaveLength(9);
    expect(few.ok && few.text_vi).not.toMatch(/mới nhất/);
  });
});
