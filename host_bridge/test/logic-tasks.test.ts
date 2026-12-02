import { describe, expect, it } from "vitest";
import { TaskStatus, TaskType, nextQueuedTask, nextRunNo, pickRetryTask, startTask, summarizeTasks, taskId, type TaskRow } from "../src/logic/tasks.js";

const NOW = "2026-12-02T10:00:00+07:00";
const task = (overrides: Partial<TaskRow> = {}): TaskRow => ({
  task_id: "GF393-images-01",
  sku: "GF393",
  type: "images",
  run_no: 1,
  status: "done",
  step: "",
  round: 0,
  input: "{}",
  last_error: "",
  status_before_block: "",
  created_at: "2026-12-01T08:00:00+07:00",
  updated_at: "2026-12-01T09:00:00+07:00",
  ...overrides,
});

describe("taskId", () => {
  it("is <SKU>-<type>-<NN> with a two-digit run", () => {
    expect(taskId("gf393", TaskType.Images, 2)).toBe("GF393-images-02");
    expect(taskId("GF393", TaskType.Post, 12)).toBe("GF393-post-12");
  });
});

describe("nextRunNo (TSK-1)", () => {
  it("a new SKU starts at run 01", () => {
    expect(nextRunNo({ sku: "gf393", type: "images", rows: [] })).toEqual({ ok: true, sku: "GF393", type: "images", run_no: 1, task_id: "GF393-images-01" });
  });
  it("an old SKU without task rows counts its existing set or post as run 01", () => {
    expect(nextRunNo({ sku: "GF393", type: "write", rows: [], has_legacy: true })).toMatchObject({ ok: true, run_no: 2, task_id: "GF393-write-02" });
  });
  it("counts per (sku, type) from the highest run, whatever the status", () => {
    const rows = [
      task({ run_no: 1 }),
      task({ task_id: "GF393-images-03", run_no: 3, status: "cancelled" }),
      task({ task_id: "GF393-write-05", type: "write", run_no: 5 }),
      task({ task_id: "AB123-images-07", sku: "AB123", run_no: 7 }),
    ];
    expect(nextRunNo({ sku: "GF393", type: "images", rows })).toMatchObject({ run_no: 4 });
    expect(nextRunNo({ sku: "GF393", type: "post", rows })).toMatchObject({ run_no: 1 });
    expect(nextRunNo({ sku: "GF393", type: "post", rows, has_legacy: true })).toMatchObject({ run_no: 2 });
  });
  it("rows already past the legacy run win over has_legacy, and the SKU match ignores case", () => {
    expect(nextRunNo({ sku: "GF393", type: "images", rows: [task({ sku: "gf393", run_no: 2, task_id: "GF393-images-02" })], has_legacy: true })).toMatchObject({ run_no: 3 });
  });
  it("reads the run from the task id when run_no is missing or text, and ignores rows with no readable run", () => {
    const rows = [task({ run_no: null, task_id: "GF393-images-04" }), task({ run_no: "06", task_id: "x" }), task({ run_no: "abc", task_id: "broken" })];
    expect(nextRunNo({ sku: "GF393", type: "images", rows })).toMatchObject({ run_no: 7 });
  });
  it("refuses a bad SKU, an unknown type, the reserved ads type and run 100", () => {
    expect(nextRunNo({ sku: "x", type: "images", rows: [] })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(nextRunNo({ sku: "GF393", type: "video", rows: [] })).toMatchObject({ ok: false, error: { code: "TASK_TYPE_INVALID" } });
    expect(nextRunNo({ sku: "GF393", type: "ads", rows: [] })).toMatchObject({ ok: false, error: { code: "TASK_TYPE_RESERVED" } });
    expect(nextRunNo({ sku: "GF393", type: "images", rows: [task({ run_no: 99, task_id: "GF393-images-99" })] })).toMatchObject({ ok: false, error: { code: "TASK_RUN_LIMIT" } });
  });
  it("uses the caller's sku_pattern and refuses a pattern that does not compile", () => {
    expect(nextRunNo({ sku: "ab-1", type: "images", rows: [], sku_pattern: "^[A-Z]{2}-[0-9]$" })).toMatchObject({ ok: true, task_id: "AB-1-images-01" });
    expect(nextRunNo({ sku: "GF393", type: "images", rows: [], sku_pattern: "([" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_PATTERN_INVALID" } });
  });
});

describe("startTask (TSK-1)", () => {
  it("a free lane starts the task running and returns the full row to insert", () => {
    const result = startTask({ sku: "gf393", type: "images", rows: [], has_legacy: true, input: { set: 2, idea: "bãi biển" }, now: NOW });
    expect(result).toEqual({
      ok: true,
      queued: false,
      ahead: [],
      task: {
        task_id: "GF393-images-02",
        sku: "GF393",
        type: "images",
        run_no: 2,
        status: "running",
        step: "",
        round: 0,
        input: JSON.stringify({ set: 2, idea: "bãi biển" }),
        last_error: "",
        status_before_block: "",
        created_at: NOW,
        updated_at: NOW,
      },
      message_vi: "Bắt đầu bộ ảnh 02 của GF393.",
    });
  });
  it("the same type already queued, running or waiting on the SKU puts the new task in the queue", () => {
    for (const status of [TaskStatus.Queued, TaskStatus.Running, TaskStatus.Waiting]) {
      const result = startTask({ sku: "GF393", type: "images", rows: [task({ status })], now: NOW });
      expect(result).toMatchObject({ ok: true, queued: true, ahead: ["GF393-images-01"], task: { task_id: "GF393-images-02", status: "queued" } });
      expect(result.ok && result.message_vi).toBe("Bộ ảnh 02 của GF393 xếp hàng sau: bộ ảnh 01.");
    }
  });
  it("a different type, another SKU, a finished, blocked or cancelled task does not hold the lane", () => {
    const rows = [
      task({ status: "running", type: "write", task_id: "GF393-write-01" }),
      task({ status: "running", sku: "AB123", task_id: "AB123-images-01" }),
      task({ status: "blocked", task_id: "GF393-images-01" }),
      task({ status: "cancelled", run_no: 2, task_id: "GF393-images-02" }),
    ];
    expect(startTask({ sku: "GF393", type: "images", rows, now: NOW })).toMatchObject({ ok: true, queued: false, task: { run_no: 3, status: "running" } });
  });
  it("an empty input is stored as {} and errors are passed through", () => {
    expect(startTask({ sku: "GF393", type: "post", rows: [], now: NOW })).toMatchObject({ task: { input: "{}" } });
    expect(startTask({ sku: "GF393", type: "ads", rows: [], now: NOW })).toMatchObject({ ok: false, error: { code: "TASK_TYPE_RESERVED" } });
  });
  it("duplicate rows of one task (no unique constraint) count once", () => {
    const rows = [task({ status: "running", updated_at: "2026-12-01T09:00:00+07:00" }), task({ status: "done", updated_at: "2026-12-01T10:00:00+07:00" })];
    expect(startTask({ sku: "GF393", type: "images", rows, now: NOW })).toMatchObject({ queued: false, task: { run_no: 2 } });
  });
});

describe("nextQueuedTask (TSK-1)", () => {
  it("starts the oldest queued task of the lane (lowest run, then created_at)", () => {
    const rows = [
      task({ status: "done" }),
      task({ task_id: "GF393-images-03", run_no: 3, status: "queued", created_at: "2026-12-02T08:00:00+07:00" }),
      task({ task_id: "GF393-images-02", run_no: 2, status: "queued", created_at: "2026-12-02T09:00:00+07:00" }),
      task({ task_id: "GF393-write-02", type: "write", run_no: 2, status: "queued" }),
    ];
    const result = nextQueuedTask({ sku: "gf393", type: "images", rows, now: NOW });
    expect(result).toMatchObject({ ok: true, reason: "start", start: { task: { task_id: "GF393-images-02" }, update: { status: "running", updated_at: NOW } } });
  });
  it("starts nothing while the lane still has a running or waiting task", () => {
    const rows = [task({ status: "waiting" }), task({ task_id: "GF393-images-02", run_no: 2, status: "queued" })];
    expect(nextQueuedTask({ sku: "GF393", type: "images", rows, now: NOW })).toEqual({ ok: true, reason: "lane_busy", start: null });
  });
  it("a blocked task does not hold the lane; an empty lane starts nothing", () => {
    const rows = [task({ status: "blocked" }), task({ task_id: "GF393-images-02", run_no: 2, status: "queued" })];
    expect(nextQueuedTask({ sku: "GF393", type: "images", rows, now: NOW })).toMatchObject({ reason: "start", start: { task: { task_id: "GF393-images-02" } } });
    expect(nextQueuedTask({ sku: "GF393", type: "images", rows: [task()], now: NOW })).toEqual({ ok: true, reason: "empty", start: null });
  });
  it("refuses an unknown type", () => {
    expect(nextQueuedTask({ sku: "GF393", type: "nope", rows: [], now: NOW })).toMatchObject({ ok: false, error: { code: "TASK_TYPE_INVALID" } });
  });
});

describe("summarizeTasks (TSK-1, /status)", () => {
  it("lists one line per task in type order, with status, round and the last error, and how to retry a blocked one", () => {
    const rows = [
      task({ task_id: "GF393-post-01", type: "post", run_no: 1, status: "blocked", last_error: "Meta trả lỗi 500 ở bước đăng bài." }),
      task({ task_id: "GF393-write-01", type: "write", run_no: 1, status: "done" }),
      task({ task_id: "GF393-images-02", run_no: 2, status: "waiting", round: 4 }),
    ];
    const result = summarizeTasks({ sku: "gf393", rows, sku_row: { sku: "GF393", status: "launching" } });
    expect(result.has_tasks).toBe(true);
    expect(result.counts).toEqual({ waiting: 1, done: 1, blocked: 1 });
    expect(result.text_vi).toBe(
      [
        "GF393: 3 task (1 chờ Bắp Đại Ca, 1 kẹt, 1 xong)",
        "• Bộ ảnh 02: chờ Bắp Đại Ca (vòng 4)",
        "• Bài 01: xong",
        "• Lượt đăng 01: kẹt. Lỗi: Meta trả lỗi 500 ở bước đăng bài. Gõ /retry GF393 post",
        "Luồng chính: launching",
      ].join("\n"),
    );
  });
  it("keeps every unfinished task and the latest finished one per type; older finished runs become a count", () => {
    const rows = [1, 2, 3, 4].map((run) => task({ task_id: `GF393-images-0${run}`, run_no: run, status: run === 4 ? "queued" : run === 2 ? "cancelled" : "done" }));
    const lines = summarizeTasks({ sku: "GF393", rows }).text_vi.split("\n");
    expect(lines).toEqual(["GF393: 4 task (1 đang xếp hàng, 2 xong, 1 đã hủy)", "• Bộ ảnh 03: xong", "• Bộ ảnh 04: đang xếp hàng", "• Bộ ảnh: 2 lượt cũ hơn đã xong hoặc hủy"]);
  });
  it("names the run in the retry hint when one type has several blocked tasks, and cuts a long error", () => {
    const rows = [task({ status: "blocked", last_error: "a".repeat(500) }), task({ task_id: "GF393-images-02", run_no: 2, status: "blocked", last_error: "" })];
    const lines = summarizeTasks({ sku: "GF393", rows }).text_vi.split("\n");
    expect(lines[1]).toMatch(/^• Bộ ảnh 01: kẹt\. Lỗi: a{299}… Gõ \/retry GF393 images 01$/);
    expect(lines[2]).toBe("• Bộ ảnh 02: kẹt. Gõ /retry GF393 images 02");
  });
  it("without task rows falls back to the legacy skus status (with the blocked step and error)", () => {
    expect(summarizeTasks({ sku: "H0372", rows: [], sku_row: { sku: "H0372", status: "blocked", status_before_block: "images_review", last_error: "Hết vòng." } })).toEqual({
      sku: "H0372",
      has_tasks: false,
      counts: {},
      text_vi: "H0372: chưa có task nào.\nLuồng chính: blocked (dừng ở images_review). Lỗi: Hết vòng.",
    });
    expect(summarizeTasks({ sku: "H0372", rows: [] }).text_vi).toBe("H0372: chưa có task nào.");
  });
  it("shows unknown statuses and types as they are, after the known types", () => {
    const rows = [task({ task_id: "GF393-ads-01", type: "ads", status: "weird" }), task({ status: "running" })];
    const lines = summarizeTasks({ sku: "GF393", rows }).text_vi.split("\n");
    expect(lines.slice(1)).toEqual(["• Bộ ảnh 01: đang chạy", "• ads 01: không rõ (weird)"]);
  });
});

describe("pickRetryTask (TSK-1, /retry)", () => {
  it("exactly one blocked task is picked, with the status to restore and the round to start from", () => {
    const rows = [task({ status: "blocked", step: "images_review", round: 3, status_before_block: "waiting", input: '{"set":1}' }), task({ task_id: "GF393-write-01", type: "write", status: "running" })];
    expect(pickRetryTask({ sku: "gf393", rows })).toEqual({
      kind: "task",
      task: rows[0],
      restore_status: "running",
      start_round: 3,
    });
  });
  it("queues the retried task when its lane is busy, and gives no round to a post", () => {
    const rows = [task({ status: "blocked" }), task({ task_id: "GF393-images-02", run_no: 2, status: "running" }), task({ task_id: "GF393-post-01", type: "post", status: "done" })];
    expect(pickRetryTask({ sku: "GF393", rows })).toMatchObject({ kind: "task", restore_status: "queued", start_round: 1 });
    const post = [task({ task_id: "GF393-post-01", type: "post", status: "blocked" })];
    expect(pickRetryTask({ sku: "GF393", rows: post })).toMatchObject({ kind: "task", restore_status: "running", start_round: null });
  });
  it("several blocked tasks: asks which, by type, or by run when one type has several", () => {
    const rows = [
      task({ task_id: "GF393-post-01", type: "post", status: "blocked" }),
      task({ status: "blocked" }),
      task({ task_id: "GF393-images-02", run_no: 2, status: "blocked" }),
    ];
    expect(pickRetryTask({ sku: "GF393", rows })).toEqual({ kind: "choose", choices: ["/retry GF393 images 01", "/retry GF393 images 02", "/retry GF393 post"] });
    expect(pickRetryTask({ sku: "GF393", type: "post", rows })).toMatchObject({ kind: "task", task: { task_id: "GF393-post-01" } });
    expect(pickRetryTask({ sku: "GF393", type: "images", rows })).toEqual({ kind: "choose", choices: ["/retry GF393 images 01", "/retry GF393 images 02"] });
    expect(pickRetryTask({ sku: "GF393", type: "images", run_no: 2, rows })).toMatchObject({ kind: "task", task: { task_id: "GF393-images-02" } });
  });
  it("nothing blocked (for that type or run) is none", () => {
    expect(pickRetryTask({ sku: "GF393", rows: [task({ status: "running" })] })).toEqual({ kind: "none" });
    expect(pickRetryTask({ sku: "GF393", type: "write", rows: [task({ status: "blocked" })] })).toEqual({ kind: "none" });
    expect(pickRetryTask({ sku: "GF393", rows: [task({ status: "blocked", sku: "AB123" })] })).toEqual({ kind: "none" });
  });
});
