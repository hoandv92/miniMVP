import { describe, expect, it } from "vitest";
import { BOT_COMMANDS } from "../src/logic/bot-commands.js";
import { routeCommand, type RouteCommandInput } from "../src/logic/commands.js";
import { decodeMenuCallback, MenuAction } from "../src/logic/menu.js";
import { CANCEL_CONFIRM_TOKEN, CancelRefusal } from "../src/logic/task-cancel.js";

const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const NOW = "2026-12-17T03:00:00.000Z"; // 10:00 +07:00
const LOCK_LIVE = "8123|2026-12-17T10:40:00+07:00";
const LOCK_EXPIRED = "8100|2026-12-17T09:00:00+07:00";

const task = (fields: Record<string, unknown>) => ({ created_at: "2026-12-15T01:00:00Z", updated_at: "2026-12-16T01:00:00Z", ...fields });
const slot = (fields: Record<string, unknown>): Record<string, unknown> => ({ fanpage: "khmall", kind: "", run_no: "", post: "", used_at: null, ...fields });

/** H0316-images-01: waiting at images_review, its review approval long gone (expired); the SKU still at images_review. */
const H0316 = {
  sku_row: { sku: "H0316", status: "images_review", status_before_block: "" },
  task_rows: [task({ task_id: "H0316-images-01", sku: "H0316", type: "images", run_no: 1, status: "waiting", step: "images_review", round: 2 })],
  approval_rows: [{ approval_id: "img0316a", sku: "H0316", stage: "images", state: "expired", created_at: "2026-12-10T01:00:00Z", resume_url: "x" }],
};
/** H0807-post-01: running at scheduled with only dry-run slots (dry run on); the SKU scheduled. */
const H0807 = {
  sku_row: { sku: "H0807", status: "scheduled", status_before_block: "" },
  task_rows: [task({ task_id: "H0807-post-01", sku: "H0807", type: "post", run_no: 1, status: "running", step: "scheduled" })],
  slot_rows: [
    slot({ id: 41, sku: "H0807", slot_at: "2026-12-16T00:05:00+07:00", state: "dry_run", used_at: "2026-12-16T00:05:00+07:00" }),
    slot({ id: 42, sku: "H0807", fanpage: "khshop", slot_at: "2026-12-16T00:08:00+07:00", state: "dry_run", used_at: "2026-12-16T00:08:00+07:00" }),
  ],
  meta_dry_run: "true",
};

const cancel = (arg: string, extra: Partial<RouteCommandInput> = {}) =>
  routeCommand({ command: "cancel", arg, sku_pattern: PATTERN, now: NOW, sku_row: null, task_rows: [], approval_rows: [], slot_rows: [], launch_lock: "", ...extra });
const confirmed = (arg: string, extra: Partial<RouteCommandInput> = {}) => cancel(`${arg} ${CANCEL_CONFIRM_TOKEN}`, extra);

describe("/cancel asks first (KQT-8)", () => {
  it("without confirm writes nothing: the question with Huỷ hẳn and Quay lại menu buttons", () => {
    const route = cancel("h0316 images 1", H0316);
    expect(route.kind).toBe("messages");
    const [message] = route.messages as { text: string; buttons: { text: string; callback_data: string }[][] }[];
    expect(message?.text.split("\n")[0]).toBe("Chắc chắn huỷ bộ ảnh 01 của H0316?");
    expect(message?.buttons).toEqual([
      [
        { text: "Huỷ hẳn", callback_data: "m:cxly:images:H0316:01" },
        { text: "Quay lại", callback_data: "m:cxln" },
      ],
    ]);
    expect(decodeMenuCallback("m:cxly:images:H0316:01")).toEqual({ action: MenuAction.CANCEL_YES, args: ["images", "H0316", "01"] });
    expect(decodeMenuCallback("m:cxln")).toEqual({ action: MenuAction.CANCEL_NO, args: [] });
    expect(route).not.toHaveProperty("changes");
  });

  it("the confirm token is the word 'confirm', and it is the only word accepted after NN", () => {
    expect(CANCEL_CONFIRM_TOKEN).toBe("confirm");
    expect(cancel("H0316 images 01 yes", H0316)).toMatchObject({ kind: "reply", command: "cancel_refused", reason: CancelRefusal.BadSyntax });
  });
});

describe("/cancel confirm on a task without an open review (real data, KQT-8, spec 5)", () => {
  it("H0316-images-01 waiting, review expired: closes the task and stops the main flow at images_review", () => {
    const route = confirmed("H0316 images 01", H0316);
    expect(route).toMatchObject({
      kind: "cancel_task",
      sku: "H0316",
      task_id: "H0316-images-01",
      type: "images",
      run_no: 1,
      changes: [{ type: "images", run_no: 1, status: "cancelled", step: "images_review", last_error: expect.stringContaining("/cancel") }],
      release_slot_ids: [],
      close_approval_ids: [],
      sku_update: { expect_status: "images_review", status: "cancelled", last_error: expect.stringContaining("/images H0316") },
    });
    expect(route.text_vi).toMatch(/^🛑 Đã huỷ bộ ảnh 01 của H0316/);
    expect(route.text_vi).toContain("Luồng chính");
  });

  it("H0807-post-01 running with only dry-run slots: nothing to release, the SKU stops at scheduled, even with the lock held", () => {
    const route = confirmed("H0807 post 01", { ...H0807, launch_lock: LOCK_LIVE });
    expect(route).toMatchObject({
      kind: "cancel_task",
      changes: [{ type: "post", run_no: 1, status: "cancelled", step: "scheduled" }],
      release_slot_ids: [],
      sku_update: { expect_status: "scheduled", status: "cancelled" },
    });
    expect(route.text_vi).not.toMatch(/đã đăng/);
  });
});

describe("/cancel confirm with an open review of exactly that task takes the Huỷ hẳn path (KQT-9)", () => {
  const review = (stage: string, state = "waiting", extra: Record<string, unknown> = {}) => ({
    approval_id: `ap${stage.replace(/_/g, "").slice(0, 10)}`,
    sku: "A0123",
    stage,
    state,
    created_at: "2026-12-16T05:00:00Z",
    resume_url: "http://n8n.local:5678/webhook-waiting/991?signature=abc",
    telegram_message_id: 7001,
    ...extra,
  });
  const rows = [
    task({ task_id: "A0123-images-01", sku: "A0123", type: "images", run_no: 1, status: "waiting", step: "images_review" }),
    task({ task_id: "A0123-write-02", sku: "A0123", type: "write", run_no: 2, status: "waiting", step: "content_review" }),
    task({ task_id: "A0123-post-03", sku: "A0123", type: "post", run_no: 3, status: "waiting", step: "post_choice" }),
  ];
  const base = { sku_row: { sku: "A0123", status: "images_review" }, task_rows: rows };

  it("a waiting set 01 review → cancel_approval with its id, stage, local resume url and message", () => {
    const route = confirmed("A0123 images 01", { ...base, approval_rows: [review("content_post_02"), review("images")] });
    expect(route).toEqual({
      kind: "cancel_approval",
      sku: "A0123",
      approval_id: "apimages",
      stage: "images",
      resume_url: "http://localhost:5678/webhook-waiting/991?signature=abc",
      message_id: 7001,
      type: "images",
      run_no: 1,
      release_slot_ids: [],
    });
  });

  it("a review waiting for a typed answer (awaiting_text) is still open", () => {
    const route = confirmed("A0123 write 02", { ...base, approval_rows: [review("content_post_02", "awaiting_text:fb:123")] });
    expect(route).toMatchObject({ kind: "cancel_approval", approval_id: "apcontentpos", stage: "content_post_02" });
  });

  it("a review of another run, an answered or expired one, does not count", () => {
    const approval_rows = [review("images_set_02"), review("images", "answered"), review("images", "expired")];
    expect(confirmed("A0123 images 01", { ...base, approval_rows })).toMatchObject({ kind: "cancel_task" });
  });

  it("the post choice of run 03 also releases a slot the run already holds", () => {
    const slot_rows = [slot({ id: 9, sku: "A0123", run_no: 3, slot_at: "2026-12-18T00:05:00+07:00", state: "reserved" })];
    const route = confirmed("A0123 post 03", { ...base, approval_rows: [review("post_run_03")], slot_rows });
    expect(route).toMatchObject({ kind: "cancel_approval", stage: "post_run_03", release_slot_ids: [9] });
  });

  it("the newest open review wins when several are open for the task", () => {
    const approval_rows = [review("images", "waiting", { approval_id: "old1", created_at: "2026-12-15T00:00:00Z" }), review("images", "waiting", { approval_id: "new1" })];
    expect(confirmed("A0123 images 01", { ...base, approval_rows })).toMatchObject({ approval_id: "new1" });
  });
});

describe("/cancel confirm releases the run's reserved slots, only them (KQT-9)", () => {
  const rows = [task({ task_id: "A0123-post-02", sku: "A0123", type: "post", run_no: 2, status: "running", step: "scheduled" })];
  const slot_rows = [
    slot({ id: 1, sku: "A0123", run_no: 2, slot_at: "2026-12-17T12:05:00+07:00", state: "reserved" }),
    slot({ id: 2, sku: "A0123", run_no: "02", fanpage: "khshop", slot_at: "2026-12-17T12:08:00+07:00", state: "reserved" }),
    slot({ id: 3, sku: "A0123", run_no: 2, slot_at: "2026-12-17T09:05:00+07:00", state: "used" }),
    slot({ id: 4, sku: "A0123", run_no: 3, slot_at: "2026-12-17T12:11:00+07:00", state: "reserved" }),
    slot({ id: 5, sku: "A0123", run_no: 2, kind: "ads", slot_at: "2026-12-17T12:05:00+07:00", state: "reserved" }),
    slot({ id: 6, sku: "B0456", run_no: 2, slot_at: "2026-12-17T12:05:00+07:00", state: "reserved" }),
    slot({ id: 7, sku: "A0123", run_no: 2, slot_at: "2026-12-17T12:14:00+07:00", state: "released" }),
  ];

  it("post 02: slots 1 and 2 are released; the used slot means a post is already up and stays", () => {
    const route = confirmed("A0123 post 02", { sku_row: { sku: "A0123", status: "live" }, task_rows: rows, slot_rows });
    expect(route).toMatchObject({ kind: "cancel_task", release_slot_ids: [1, 2], sku_update: null });
    expect(route.text_vi).toMatch(/Nhả 2 ô giờ/);
    expect(route.text_vi).toMatch(/[Bb]ài đã đăng.*giữ nguyên/);
  });

  it("an ads run releases its camp slot and says the camps already made stay", () => {
    const adsRows = [task({ task_id: "A0123-ads-02", sku: "A0123", type: "ads", run_no: 2, status: "blocked", step: "adset", status_before_block: "running" })];
    const route = confirmed("A0123 ads 02", { sku_row: { sku: "A0123", status: "live" }, task_rows: adsRows, slot_rows });
    expect(route).toMatchObject({ kind: "cancel_task", release_slot_ids: [5], changes: [{ type: "ads", run_no: 2, status: "cancelled", step: "adset" }] });
    expect(route.text_vi).toMatch(/Meta.*giữ nguyên/);
  });

  it("a scheduled post or camp that has not gone out says nothing about posts or camps left", () => {
    const route = confirmed("A0123 post 02", { sku_row: { sku: "A0123", status: "live" }, task_rows: rows, slot_rows: slot_rows.filter((row) => row.id !== 3) });
    expect(route.text_vi).not.toMatch(/giữ nguyên/);
  });
});

describe("posting for real cannot be cancelled (KQT-10)", () => {
  const rows = [task({ task_id: "A0123-post-02", sku: "A0123", type: "post", run_no: 2, status: "running", step: "scheduled" })];
  const due = slot({ id: 1, sku: "A0123", run_no: 2, slot_at: "2026-12-17T09:59:00+07:00", state: "reserved" });
  const later = slot({ id: 2, sku: "A0123", run_no: 2, slot_at: "2026-12-17T10:30:00+07:00", state: "reserved" });
  const base = { sku_row: { sku: "A0123", status: "live" }, task_rows: rows };

  it("a live lock and a due reserved slot of the run → refused, before and after confirm", () => {
    for (const route of [cancel("A0123 post 02", { ...base, slot_rows: [due], launch_lock: LOCK_LIVE }), confirmed("A0123 post 02", { ...base, slot_rows: [due], launch_lock: LOCK_LIVE })]) {
      expect(route).toMatchObject({ kind: "reply", command: "cancel_refused", reason: CancelRefusal.Posting });
      expect(route.text_vi).toMatch(/đang đăng.*chờ xong rồi huỷ/);
    }
  });

  it("the lock alone, a due slot alone, an expired lock or a slot not yet due do not refuse", () => {
    expect(confirmed("A0123 post 02", { ...base, slot_rows: [later], launch_lock: LOCK_LIVE })).toMatchObject({ kind: "cancel_task" });
    expect(confirmed("A0123 post 02", { ...base, slot_rows: [due], launch_lock: "" })).toMatchObject({ kind: "cancel_task" });
    expect(confirmed("A0123 post 02", { ...base, slot_rows: [due], launch_lock: LOCK_EXPIRED })).toMatchObject({ kind: "cancel_task" });
  });

  it("a due dry-run slot counts once dry run is off (launch_runner posts it for real)", () => {
    const dry = { ...due, state: "dry_run" };
    expect(confirmed("A0123 post 02", { ...base, slot_rows: [dry], launch_lock: LOCK_LIVE, meta_dry_run: "false" })).toMatchObject({ reason: CancelRefusal.Posting });
    expect(confirmed("A0123 post 02", { ...base, slot_rows: [dry], launch_lock: LOCK_LIVE, meta_dry_run: "true" })).toMatchObject({ kind: "cancel_task" });
  });

  it("an ads run with its camp slot due under a live lock is refused too; an images task never is", () => {
    const adsRows = [task({ task_id: "A0123-ads-01", sku: "A0123", type: "ads", run_no: 1, status: "running", step: "scheduled" })];
    const camp = { ...due, run_no: 1, kind: "ads" };
    expect(confirmed("A0123 ads 01", { ...base, task_rows: adsRows, slot_rows: [camp], launch_lock: LOCK_LIVE })).toMatchObject({ reason: CancelRefusal.Posting });
    const images = [task({ task_id: "A0123-images-02", sku: "A0123", type: "images", run_no: 2, status: "running", step: "images" })];
    expect(confirmed("A0123 images 02", { ...base, task_rows: images, slot_rows: [due], launch_lock: LOCK_LIVE })).toMatchObject({ kind: "cancel_task" });
  });
});

describe("main flow update only for run 01 while the SKU is at that task's step", () => {
  const images01 = task({ task_id: "A0123-images-01", sku: "A0123", type: "images", run_no: 1, status: "running", step: "images" });
  const images02 = task({ task_id: "A0123-images-02", sku: "A0123", type: "images", run_no: 2, status: "running", step: "images" });

  it("run 01 with the SKU at a step of another type (moved on) → no sku_update", () => {
    expect(confirmed("A0123 images 01", { sku_row: { sku: "A0123", status: "content_review" }, task_rows: [images01] })).toMatchObject({ sku_update: null });
  });

  it("run 02 never touches the SKU", () => {
    expect(confirmed("A0123 images 02", { sku_row: { sku: "A0123", status: "images" }, task_rows: [images02] })).toMatchObject({ sku_update: null });
  });

  it("a blocked SKU stuck at the task's step stops too (expect blocked), so /retry does not restart a cancelled task", () => {
    const blocked = { ...images01, status: "blocked", step: "images", status_before_block: "running" };
    const route = confirmed("A0123 images 01", { sku_row: { sku: "A0123", status: "blocked", status_before_block: "images" }, task_rows: [blocked] });
    expect(route).toMatchObject({ sku_update: { expect_status: "blocked", status: "cancelled" } });
    const other = confirmed("A0123 images 01", { sku_row: { sku: "A0123", status: "blocked", status_before_block: "translating" }, task_rows: [blocked] });
    expect(other).toMatchObject({ sku_update: null });
  });

  it("a cancelled running image task says the work in flight finishes without a new review", () => {
    expect(confirmed("A0123 images 02", { sku_row: { sku: "A0123", status: "live" }, task_rows: [images02] }).text_vi).toMatch(/không tạo lượt duyệt/);
  });
});

describe("post 01 waiting at the video or schedule question closes that question (spec 2.4)", () => {
  it("its open schedule / video_choice approvals are listed to close; other stages are not", () => {
    const rows = [task({ task_id: "A0123-post-01", sku: "A0123", type: "post", run_no: 1, status: "waiting", step: "ready" })];
    const approval_rows = [
      { approval_id: "sch1", sku: "A0123", stage: "schedule", state: "waiting" },
      { approval_id: "vid1", sku: "A0123", stage: "video_choice", state: "answered" },
      { approval_id: "inf1", sku: "A0123", stage: "info", state: "waiting" },
    ];
    const route = confirmed("A0123 post 01", { sku_row: { sku: "A0123", status: "ready" }, task_rows: rows, approval_rows });
    expect(route).toMatchObject({ kind: "cancel_task", close_approval_ids: ["sch1"], sku_update: { expect_status: "ready" } });
  });
});

describe("refusals: done, cancelled, unknown task, bad syntax", () => {
  const rows = [
    task({ task_id: "A0123-images-01", sku: "A0123", type: "images", run_no: 1, status: "done", step: "images_review" }),
    task({ task_id: "A0123-write-01", sku: "A0123", type: "write", run_no: 1, status: "cancelled", step: "content_review" }),
    task({ task_id: "A0123-write-02", sku: "A0123", type: "write", run_no: 2, status: "waiting", step: "content_review" }),
    task({ task_id: "A0123-post-02", sku: "A0123", type: "post", run_no: 2, status: "queued", step: "" }),
  ];
  const base = { sku_row: { sku: "A0123", status: "live" }, task_rows: rows };

  it("a done task answers its status and changes nothing", () => {
    for (const route of [cancel("A0123 images 01", base), confirmed("A0123 images 01", base)]) {
      expect(route).toMatchObject({ kind: "reply", command: "cancel_refused", reason: CancelRefusal.Done, text_vi: expect.stringMatching(/Bộ ảnh 01 của A0123 đã xong/) });
    }
  });

  it("a cancelled task with nothing left answers it is already cancelled", () => {
    expect(confirmed("A0123 write 01", base)).toMatchObject({ reason: CancelRefusal.Cancelled, text_vi: expect.stringMatching(/Bài 01 của A0123 đã huỷ/) });
  });

  it("an unknown run or type answers the usage and the SKU's unfinished tasks as commands", () => {
    for (const arg of ["A0123 write 05", "A0123 video 01", "A0123 write", "A0123 write 100", "A0123 write 00"]) {
      const route = confirmed(arg, base);
      expect(route).toMatchObject({ kind: "reply", command: "cancel_refused" });
      expect(route.text_vi).toContain("Dùng: /cancel A0123 <images|write|post|ads> <NN>");
      expect(route.text_vi).toContain("/cancel A0123 write 02 (chờ Bắp Đại Ca)");
      expect(route.text_vi).toContain("/cancel A0123 post 02 (đang xếp hàng)");
      expect(route.text_vi).not.toContain("images 01");
    }
    expect(confirmed("A0123 write 05", base)).toMatchObject({ reason: CancelRefusal.UnknownTask });
  });

  it("a SKU without unfinished tasks says so", () => {
    expect(confirmed("B0456 images 01", { sku_row: null, task_rows: rows }).text_vi).toMatch(/B0456 không có task nào chưa xong/);
  });

  it("a bad SKU or nothing at all answers the usage only", () => {
    for (const arg of ["", "x", "a-1 images 01"]) {
      expect(cancel(arg)).toMatchObject({ kind: "reply", command: "cancel_refused", reason: CancelRefusal.BadSyntax, text_vi: expect.stringMatching(/^Dùng: \/cancel/) });
    }
  });
});

describe("idempotency: /cancel confirm again finishes what is left (spec 5)", () => {
  const cancelled = task({ task_id: "A0123-post-02", sku: "A0123", type: "post", run_no: 2, status: "cancelled", step: "scheduled" });
  const reserved = slot({ id: 11, sku: "A0123", run_no: 2, slot_at: "2026-12-18T00:05:00+07:00", state: "reserved" });

  it("a cancelled task whose slot is still reserved → cancel_task releasing it", () => {
    const route = confirmed("A0123 post 02", { sku_row: { sku: "A0123", status: "live" }, task_rows: [cancelled], slot_rows: [reserved] });
    expect(route).toMatchObject({ kind: "cancel_task", release_slot_ids: [11], changes: [{ status: "cancelled" }] });
  });

  it("a cancelled task whose review is still open → the Huỷ hẳn path", () => {
    const write = task({ task_id: "A0123-write-02", sku: "A0123", type: "write", run_no: 2, status: "cancelled", step: "content_review" });
    const approval_rows = [{ approval_id: "cp02", sku: "A0123", stage: "content_post_02", state: "waiting", resume_url: "http://n8n.local:5678/webhook-waiting/5?signature=z" }];
    expect(confirmed("A0123 write 02", { sku_row: { sku: "A0123", status: "live" }, task_rows: [write], approval_rows })).toMatchObject({ kind: "cancel_approval", approval_id: "cp02" });
  });

  it("a cancelled run 01 whose SKU row was not stopped yet → cancel_task with the sku_update", () => {
    const images = task({ task_id: "A0123-images-01", sku: "A0123", type: "images", run_no: 1, status: "cancelled", step: "images_review" });
    expect(confirmed("A0123 images 01", { sku_row: { sku: "A0123", status: "images_review" }, task_rows: [images] })).toMatchObject({
      kind: "cancel_task",
      sku_update: { expect_status: "images_review" },
    });
  });

  it("without confirm a cancelled task with leftovers asks again", () => {
    expect(cancel("A0123 post 02", { sku_row: null, task_rows: [cancelled], slot_rows: [reserved] })).toMatchObject({ kind: "messages" });
  });
});

describe("bot command suggestions", () => {
  it("/cancel is suggested last", () => {
    expect(BOT_COMMANDS.at(-1)).toMatchObject({ command: "cancel", description: expect.stringContaining("/cancel SKU") });
  });
});
