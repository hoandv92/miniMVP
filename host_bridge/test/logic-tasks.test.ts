import { describe, expect, it } from "vitest";
import { TaskStatus, TaskType, defaultFlowChanges, nextQueuedTask, nextRunNo, pickRetryTask, startTask, summarizeTasks, taskId, trackTasks, type TaskRow } from "../src/logic/tasks.js";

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
  it("refuses a bad SKU, an unknown type and run 100; ads is a task type since P6 (ADS-1)", () => {
    expect(nextRunNo({ sku: "x", type: "images", rows: [] })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(nextRunNo({ sku: "GF393", type: "video", rows: [] })).toMatchObject({ ok: false, error: { code: "TASK_TYPE_INVALID" } });
    expect(nextRunNo({ sku: "GF393", type: "ads", rows: [] })).toMatchObject({ ok: true, task_id: "GF393-ads-01" });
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
  it("the same type already queued or running on the SKU puts the new task in the queue (KQT-7)", () => {
    const stateVi = { [TaskStatus.Queued]: "đang xếp hàng", [TaskStatus.Running]: "đang chạy" };
    for (const status of [TaskStatus.Queued, TaskStatus.Running]) {
      const result = startTask({ sku: "GF393", type: "images", rows: [task({ status })], now: NOW });
      expect(result).toMatchObject({ ok: true, queued: true, ahead: ["GF393-images-01"], task: { task_id: "GF393-images-02", status: "queued" } });
      // Names the task in front with its state and says why it waits and when it starts, so the operator knows what it is waiting for.
      expect(result.ok && result.message_vi).toBe(`Bộ ảnh 02 của GF393 xếp hàng sau: bộ ảnh 01 (${stateVi[status]}). Mỗi SKU chạy một bộ ảnh một lúc; bộ ảnh 02 tự chạy khi bộ ảnh trước xong.`);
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
  it("starts nothing while the lane still has a running task", () => {
    const rows = [task({ status: "running" }), task({ task_id: "GF393-images-02", run_no: 2, status: "queued" })];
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
        "Kết quả: 🧪 Đang test",
        "GF393: 3 task (1 chờ Bắp Đại Ca, 1 kẹt, 1 xong)",
        "• Bộ ảnh 02: chờ Bắp Đại Ca (vòng 4)",
        "• Bài 01: xong",
        "• Lượt đăng 01: kẹt. Lỗi: Meta trả lỗi 500 ở bước đăng bài. Gõ /retry GF393 post",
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
      text_vi: "Kết quả: 🧪 Đang test\nH0372: chưa có task nào.\nLuồng chính: blocked (dừng ở images_review). Lỗi: Hết vòng.",
    });
    expect(summarizeTasks({ sku: "H0372", rows: [] }).text_vi).toBe("H0372: chưa có task nào.");
  });
  it("shows a cancelled main flow as closed with its note, never as stuck (TSK-2)", () => {
    const note = "Bắp Đại Ca huỷ luồng chính ở bước images_review (TSK-2). Làm tiếp bằng /images H0372, /write H0372, /post H0372.";
    const rows = [task({ task_id: "H0372-images-01", sku: "H0372", status: "cancelled", step: "images_review", round: 2 })];
    const text = summarizeTasks({ sku: "H0372", rows, sku_row: { sku: "H0372", status: "cancelled", last_error: note } }).text_vi;
    expect(text.split("\n")).toEqual(["Kết quả: 🧪 Đang test", "H0372: 1 task (1 đã hủy)", "• Bộ ảnh 01: đã hủy"]);
    // Without task rows the cancelled main flow is all there is to say.
    expect(summarizeTasks({ sku: "H0372", rows: [], sku_row: { sku: "H0372", status: "cancelled", last_error: note } }).text_vi.split("\n").at(-1)).toBe(`Luồng chính: đã huỷ (đóng, không kẹt). ${note}`);
    expect(text).not.toMatch(/\/retry/);
  });
  it("shows unknown statuses and types as they are, after the known types", () => {
    const rows = [task({ task_id: "GF393-ads-01", type: "seo", status: "weird" }), task({ status: "running" })];
    const lines = summarizeTasks({ sku: "GF393", rows }).text_vi.split("\n");
    expect(lines.slice(1)).toEqual(["• Bộ ảnh 01: đang chạy", "• seo 01: không rõ (weird)"]);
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

describe("defaultFlowChanges (TSK-1, default flow after /intake)", () => {
  const sku = (overrides: Record<string, unknown> = {}) => ({ sku: "GF393", status: "images", status_before_block: "", image_round: 2, content_round: 1, video_file: null, last_error: "", ...overrides });
  it("maps each skus.status of the default flow to run 01 of its task", () => {
    expect(defaultFlowChanges(sku())).toEqual([{ type: "images", status: "running", step: "images", round: 2 }]);
    expect(defaultFlowChanges(sku({ status: "images_review" }))).toEqual([{ type: "images", status: "waiting", step: "images_review", round: 2 }]);
    expect(defaultFlowChanges(sku({ status: "content" }))).toEqual([
      { type: "images", status: "done", step: "images_review" },
      { type: "write", status: "running", step: "content", round: 1 },
    ]);
    expect(defaultFlowChanges(sku({ status: "content_review", content_round: "3" }))).toEqual([{ type: "write", status: "waiting", step: "content_review", round: 3 }]);
    expect(defaultFlowChanges(sku({ status: "translating" }))).toEqual([{ type: "write", status: "running", step: "translating", round: 1 }]);
    expect(defaultFlowChanges(sku({ status: "waiting_video" }))).toEqual([
      { type: "write", status: "done", step: "translating" },
      { type: "post", status: "waiting", step: "waiting_video" },
    ]);
    expect(defaultFlowChanges(sku({ status: "ready", video_file: "video/clip.mp4" }))).toEqual([{ type: "post", status: "waiting", step: "ready", input: { video: "video/clip.mp4" } }]);
    expect(defaultFlowChanges(sku({ status: "ready" }))).toEqual([{ type: "post", status: "waiting", step: "ready" }]);
    expect(defaultFlowChanges(sku({ status: "scheduled" }))).toEqual([{ type: "post", status: "running", step: "scheduled" }]);
    expect(defaultFlowChanges(sku({ status: "launching" }))).toEqual([{ type: "post", status: "running", step: "launching" }]);
  });
  it("a blocked SKU blocks the task of the step it stopped at, with the error", () => {
    expect(defaultFlowChanges(sku({ status: "blocked", status_before_block: "images_review", last_error: "Flow lỗi" }))).toEqual([
      { type: "images", status: "blocked", step: "images_review", last_error: "Flow lỗi" },
    ]);
    expect(defaultFlowChanges(sku({ status: "blocked", status_before_block: "translating" }))).toMatchObject([{ type: "write", step: "translating", last_error: "" }]);
    expect(defaultFlowChanges(sku({ status: "blocked", status_before_block: "scheduled" }))).toMatchObject([{ type: "post", status: "blocked" }]);
  });
  it("intake steps, unknown statuses and a block before any task belong to no task", () => {
    for (const status of ["intake", "analyzing", "info_review", "live", "win", "", "weird"]) {
      expect(defaultFlowChanges(sku({ status }))).toEqual([]);
    }
    expect(defaultFlowChanges(sku({ status: "blocked", status_before_block: "analyzing" }))).toEqual([]);
    expect(defaultFlowChanges(sku({ status: "blocked", status_before_block: "" }))).toEqual([]);
    expect(defaultFlowChanges(sku({ status: "images", image_round: null }))).toEqual([{ type: "images", status: "running", step: "images", round: 0 }]);
  });
});

describe("trackTasks (TSK-1, the default flow writes run 01)", () => {
  const skuRow = (overrides: Record<string, unknown> = {}) => ({ sku: "GF393", status: "images", status_before_block: "", image_round: 1, content_round: 0, last_error: "", id: 3, ...overrides });
  it("inserts run 01 the first time a step of its type is reached", () => {
    expect(trackTasks({ sku: "gf393", rows: [], now: NOW, sku_row: skuRow() })).toEqual({
      ok: true,
      sku: "GF393",
      writes: [
        {
          op: "insert",
          task_id: "GF393-images-01",
          row: {
            task_id: "GF393-images-01",
            sku: "GF393",
            type: "images",
            run_no: 1,
            status: "running",
            step: "images",
            round: 1,
            input: "{}",
            last_error: "",
            status_before_block: "",
            created_at: NOW,
            updated_at: NOW,
          },
        },
      ],
      starts: [],
    });
  });
  it("updates the existing row: status, step, round; progress clears the error, the rest is kept", () => {
    const existing = task({ status: "blocked", step: "images", round: 3, last_error: "lỗi cũ", status_before_block: "running", input: '{"set":1}', id: 9 });
    const out = trackTasks({ sku: "GF393", rows: [existing], now: NOW, sku_row: skuRow({ status: "images_review", image_round: 3 }) });
    expect(out).toEqual({
      ok: true,
      sku: "GF393",
      writes: [
        {
          op: "update",
          task_id: "GF393-images-01",
          row: { ...task(), status: "waiting", step: "images_review", round: 3, input: '{"set":1}', last_error: "", status_before_block: "running", updated_at: NOW },
        },
      ],
      starts: [],
    });
  });
  it("blocking keeps the status it had before and the error; blocking again keeps the first status_before_block", () => {
    const waiting = task({ status: "waiting", step: "images_review", round: 2 });
    const blockRow = skuRow({ status: "blocked", status_before_block: "images_review", last_error: "Hết hạn duyệt" });
    const first = trackTasks({ sku: "GF393", rows: [waiting], now: NOW, sku_row: blockRow });
    expect(first).toMatchObject({ ok: true, writes: [{ op: "update", row: { status: "blocked", step: "images_review", round: 2, status_before_block: "waiting", last_error: "Hết hạn duyệt" } }] });
    const again = trackTasks({ sku: "GF393", rows: [task({ status: "blocked", status_before_block: "waiting", last_error: "a" })], now: NOW, changes: [{ type: "images", status: "blocked", step: "images", last_error: "b" }] });
    expect(again).toMatchObject({ ok: true, writes: [{ row: { status: "blocked", status_before_block: "waiting", last_error: "b", step: "images" } }] });
  });
  it("an old SKU without a row is not given a blocked row (its skus row and the legacy /retry cover it)", () => {
    expect(trackTasks({ sku: "H0372", rows: [], now: NOW, sku_row: skuRow({ sku: "H0372", status: "blocked", status_before_block: "images", last_error: "x" }) })).toEqual({ ok: true, sku: "H0372", writes: [], starts: [] });
  });
  it("a cancelled task is never revived; intake steps write nothing", () => {
    expect(trackTasks({ sku: "GF393", rows: [task({ status: "cancelled" })], now: NOW, sku_row: skuRow() })).toEqual({ ok: true, sku: "GF393", writes: [], starts: [] });
    expect(trackTasks({ sku: "GF393", rows: [], now: NOW, sku_row: skuRow({ status: "analyzing" }) })).toEqual({ ok: true, sku: "GF393", writes: [], starts: [] });
  });
  it("KQT-11: a late change of a cancelled task (error_handler blocking it, a step its execution finished) writes nothing", () => {
    const cancelled = task({ task_id: "GF393-images-02", run_no: 2, status: "cancelled", step: "images" });
    for (const status of ["blocked", "running", "waiting", "done"]) {
      expect(trackTasks({ sku: "GF393", rows: [cancelled], now: NOW, changes: [{ type: "images", run_no: 2, status, step: "images_review", last_error: "boom" }] }), status).toEqual({
        ok: true,
        sku: "GF393",
        writes: [],
        starts: [],
      });
    }
  });
  it("content closes the image task and opens the write task; duplicate rows of one task count once (latest wins)", () => {
    const older = task({ status: "running", updated_at: "2026-12-01T09:00:00+07:00" });
    const newer = task({ status: "waiting", updated_at: "2026-12-01T10:00:00+07:00", round: 4 });
    const out = trackTasks({ sku: "GF393", rows: [newer, older, task({ sku: "AB123" })], now: NOW, sku_row: skuRow({ status: "content", content_round: 0 }) });
    expect(out).toMatchObject({
      ok: true,
      writes: [
        { op: "update", task_id: "GF393-images-01", row: { status: "done", step: "images_review", round: 4 } },
        { op: "insert", task_id: "GF393-write-01", row: { type: "write", status: "running", step: "content", round: 0 } },
      ],
    });
  });
  it("explicit changes win over the skus row; a run, an input and two changes of one task merge into one write", () => {
    const out = trackTasks({
      sku: "GF393",
      rows: [],
      now: NOW,
      sku_row: skuRow({ status: "launching" }),
      changes: [
        { type: "post", status: "running", step: "launching", input: { fanpage: "steelman" } },
        { type: "post", status: "done", step: "launching" },
        { type: "images", run_no: 2, status: "queued", step: "images", round: 1 },
      ],
    });
    expect(out).toMatchObject({
      ok: true,
      writes: [
        { op: "insert", task_id: "GF393-post-01", row: { status: "done", input: '{"fanpage":"steelman"}', created_at: NOW } },
        // Inserted queued with a free lane: task_track starts it at once (Task 7, trackTasks `starts`).
        { op: "insert", task_id: "GF393-images-02", row: { run_no: 2, status: "running", round: 1 } },
      ],
      starts: [{ task_id: "GF393-images-02", start_round: 1, from_queue: false }],
    });
  });
  it("cuts a long error and refuses a bad SKU, type, status or run", () => {
    const long = "x".repeat(1500);
    const out = trackTasks({ sku: "GF393", rows: [task({ status: "running" })], now: NOW, changes: [{ type: "images", status: "blocked", step: "images", last_error: long }] });
    expect(out.ok && out.writes[0]?.row.last_error.length).toBe(1000);
    expect(trackTasks({ sku: "g", rows: [], now: NOW, changes: [] })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    expect(trackTasks({ sku: "GF393", rows: [], now: NOW, changes: [{ type: "seo", status: "running", step: "" }] })).toMatchObject({ ok: false, error: { code: "TASK_TYPE_INVALID" } });
    expect(trackTasks({ sku: "GF393", rows: [], now: NOW, changes: [{ type: "images", status: "paused", step: "" }] })).toMatchObject({ ok: false, error: { code: "TASK_STATUS_INVALID" } });
    expect(trackTasks({ sku: "GF393", rows: [], now: NOW, changes: [{ type: "images", status: "running", step: "", run_no: 100 }] })).toMatchObject({ ok: false, error: { code: "TASK_RUN_LIMIT" } });
  });
});

describe("trackTasks starts the next queued image set when its lane frees (IMG-3, Task 7)", () => {
  const queued = (run: number, overrides: Partial<TaskRow> = {}) =>
    task({ task_id: `GF393-images-0${run}`, run_no: run, status: "queued", step: "images", round: 0, input: `{"set":${run},"idea":"biển"}`, created_at: `2026-12-02T0${run}:00:00+07:00`, ...overrides });
  const startOf = (out: ReturnType<typeof trackTasks>) => (out.ok ? out.starts : null);

  it("set 01 done (content) starts the oldest queued image set: its row becomes running and the workflow input comes back", () => {
    const rows = [task({ status: "waiting", step: "images_review", round: 2 }), queued(3), queued(2)];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, sku_row: { sku: "GF393", status: "content", content_round: 0 } });
    expect(out).toMatchObject({
      ok: true,
      writes: [
        { op: "update", task_id: "GF393-images-01", row: { status: "done" } },
        { op: "insert", task_id: "GF393-write-01", row: { status: "running" } },
        { op: "update", task_id: "GF393-images-02", row: { status: "running", step: "images", updated_at: NOW } },
      ],
    });
    expect(startOf(out)).toEqual([
      { task_id: "GF393-images-02", sku: "GF393", type: "images", run_no: 2, set: 2, idea: "biển", start_round: 1, from_queue: true, message_vi: "Bắt đầu bộ ảnh 02 của GF393 (tới lượt trong hàng chờ)." },
    ]);
  });

  it("a blocked or done image set frees the lane; a retried task queued at its round restarts at that round", () => {
    const blocked = trackTasks({ sku: "GF393", rows: [queued(2, { status: "running" }), queued(3, { round: 4 })], now: NOW, changes: [{ type: "images", run_no: 2, status: "blocked", step: "images", last_error: "x" }] });
    expect(startOf(blocked)).toMatchObject([{ task_id: "GF393-images-03", set: 3, start_round: 4 }]);
    const done = trackTasks({ sku: "GF393", rows: [queued(2, { status: "running" }), queued(3)], now: NOW, changes: [{ type: "images", run_no: 2, status: "done", step: "images_review" }] });
    expect(startOf(done)).toMatchObject([{ task_id: "GF393-images-03" }]);
  });

  it("starts nothing while another task of the lane runs, or for other types", () => {
    const busy = [queued(2, { status: "running" }), queued(3, { status: "running" }), queued(4)];
    expect(startOf(trackTasks({ sku: "GF393", rows: busy, now: NOW, changes: [{ type: "images", run_no: 2, status: "done", step: "images_review" }] }))).toEqual([]);
    expect(startOf(trackTasks({ sku: "GF393", rows: busy, now: NOW, changes: [{ type: "images", run_no: 2, status: "waiting", step: "images_review" }] }))).toEqual([]);
    // A change of another type never starts an image set.
    const post = task({ task_id: "GF393-post-02", type: "post", run_no: 2, status: "queued" });
    const other = trackTasks({ sku: "GF393", rows: [queued(2), task({ type: "post", task_id: "GF393-post-01", status: "running" }), post], now: NOW, changes: [{ type: "post", status: "running", step: "launching" }] });
    expect(startOf(other)).toEqual([]);
  });

  it("a queued run 01 (a /retry of the default flow) is left queued and does not hold back a queued set behind it", () => {
    const rows = [queued(2, { status: "running" }), task({ status: "queued", step: "images_review", round: 3 }), queued(3)];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, changes: [{ type: "images", run_no: 2, status: "done", step: "images_review" }] });
    expect(startOf(out)).toMatchObject([{ task_id: "GF393-images-03" }]);
  });

  it("a new set inserted queued (/images) starts at once when its lane is free, and waits when it is not", () => {
    const change = { type: "images", run_no: 2, status: "queued", step: "images", round: 0, input: { set: 2, idea: "biển" } };
    const free = trackTasks({ sku: "GF393", rows: [task({ status: "done" })], now: NOW, changes: [change] });
    expect(free).toMatchObject({ ok: true, writes: [{ op: "insert", task_id: "GF393-images-02", row: { status: "running", input: '{"set":2,"idea":"biển"}' } }] });
    expect(startOf(free)).toEqual([{ task_id: "GF393-images-02", sku: "GF393", type: "images", run_no: 2, set: 2, idea: "biển", start_round: 1, from_queue: false, message_vi: "Bắt đầu bộ ảnh 02 của GF393." }]);
    const busy = trackTasks({ sku: "GF393", rows: [task({ status: "running" })], now: NOW, changes: [change] });
    expect(busy).toMatchObject({ ok: true, writes: [{ op: "insert", row: { status: "queued" } }] });
    expect(startOf(busy)).toEqual([]);
    // KQT-6: set 01 waiting for its review does not hold the lane: the new set starts at once.
    const waiting = trackTasks({ sku: "GF393", rows: [task({ status: "waiting" })], now: NOW, changes: [change] });
    expect(waiting).toMatchObject({ ok: true, writes: [{ op: "insert", row: { status: "running" } }] });
    expect(startOf(waiting)).toMatchObject([{ task_id: "GF393-images-02", from_queue: false }]);
  });

  it("a broken input still starts the set (no idea)", () => {
    const out = trackTasks({ sku: "GF393", rows: [queued(2, { status: "running" }), queued(3, { input: "{oops" })], now: NOW, changes: [{ type: "images", run_no: 2, status: "done", step: "images_review" }] });
    expect(startOf(out)).toMatchObject([{ task_id: "GF393-images-03", set: 3, idea: "" }]);
  });
});

describe("trackTasks starts the next queued post when its lane frees (TXT-3, Task 8)", () => {
  const queued = (run: number, overrides: Partial<TaskRow> = {}) =>
    task({ task_id: `GF393-write-0${run}`, type: "write", run_no: run, status: "queued", step: "content", round: 0, input: `{"post":${run},"idea":"quà tặng"}`, created_at: `2026-12-02T0${run}:00:00+07:00`, ...overrides });
  const startOf = (out: ReturnType<typeof trackTasks>) => (out.ok ? out.starts : null);

  it("post 01 done (waiting_video) starts the oldest queued post: running row, and the content_writing input comes back", () => {
    const rows = [task({ type: "write", task_id: "GF393-write-01", status: "running", step: "translating", round: 1 }), queued(3), queued(2)];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, sku_row: { sku: "GF393", status: "waiting_video" } });
    expect(out).toMatchObject({ ok: true, writes: [{ task_id: "GF393-write-01", row: { status: "done" } }, { task_id: "GF393-post-01" }, { task_id: "GF393-write-02", row: { status: "running" } }] });
    expect(startOf(out)).toEqual([
      { task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, post: 2, idea: "quà tặng", start_round: 1, step: "content", from_queue: true, message_vi: "Bắt đầu bài 02 của GF393 (tới lượt trong hàng chờ)." },
    ]);
  });

  it("a new post inserted queued (/write) starts at once when the lane is free or post 01 waits for its choice, and waits behind a running post", () => {
    const change = { type: "write", run_no: 2, status: "queued", step: "content", round: 0, input: { post: 2, idea: "" } };
    const free = trackTasks({ sku: "GF393", rows: [task({ type: "write", task_id: "GF393-write-01", status: "done" })], now: NOW, changes: [change] });
    expect(startOf(free)).toEqual([{ task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, post: 2, idea: "", start_round: 1, step: "content", from_queue: false, message_vi: "Bắt đầu bài 02 của GF393." }]);
    const busy = trackTasks({ sku: "GF393", rows: [task({ type: "write", task_id: "GF393-write-01", status: "running" })], now: NOW, changes: [change] });
    expect(startOf(busy)).toEqual([]);
    // KQT-6: post 01 waiting for its choice does not hold the lane.
    const waiting = trackTasks({ sku: "GF393", rows: [task({ type: "write", task_id: "GF393-write-01", status: "waiting" })], now: NOW, changes: [change] });
    expect(startOf(waiting)).toMatchObject([{ task_id: "GF393-write-02", from_queue: false }]);
  });

  it("a retried post queued at translation restarts there, and at its round when it was writing", () => {
    const rows = [queued(2, { status: "running" }), queued(3, { step: "translating", round: 2 })];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, changes: [{ type: "write", run_no: 2, status: "done", step: "translating" }] });
    expect(startOf(out)).toMatchObject([{ task_id: "GF393-write-03", post: 3, step: "translating", start_round: 2 }]);
    const writing = trackTasks({ sku: "GF393", rows: [queued(2, { status: "running" }), queued(3, { step: "content_review", round: 3 })], now: NOW, changes: [{ type: "write", run_no: 2, status: "blocked", step: "content", last_error: "x" }] });
    expect(startOf(writing)).toMatchObject([{ task_id: "GF393-write-03", step: "content_review", start_round: 3 }]);
  });

  it("a queued post 01 (a /retry of the default flow) stays queued", () => {
    const rows = [queued(2, { status: "running" }), task({ type: "write", task_id: "GF393-write-01", status: "queued", step: "content_review", round: 2 })];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, changes: [{ type: "write", run_no: 2, status: "done", step: "translating" }] });
    expect(startOf(out)).toEqual([]);
  });
});

describe("trackTasks starts the next queued post run when its lane frees (LCH-2, Task 10)", () => {
  const run = (no: number, overrides: Partial<TaskRow> = {}) =>
    task({ task_id: `GF393-post-0${no}`, type: "post", run_no: no, status: "queued", step: "scheduled", round: 0, input: `{"post_run":${no},"post":1}`, created_at: `2026-12-02T0${no}:00:00+07:00`, ...overrides });
  const startOf = (out: ReturnType<typeof trackTasks>) => (out.ok ? out.starts : null);

  it("post run 01 done starts the oldest queued post run: its row becomes running, launch_runner posts its slots", () => {
    const out = trackTasks({ sku: "GF393", rows: [run(1, { status: "running", step: "launching" }), run(3), run(2)], now: NOW, changes: [{ type: "post", status: "done", step: "launching" }] });
    expect(out).toMatchObject({ ok: true, writes: [{ task_id: "GF393-post-01", row: { status: "done" } }, { task_id: "GF393-post-02", row: { status: "running", step: "scheduled" } }] });
    expect(startOf(out)).toEqual([
      { task_id: "GF393-post-02", sku: "GF393", type: "post", run_no: 2, idea: "", start_round: 1, from_queue: true, message_vi: "Bắt đầu lượt đăng 02 của GF393 (tới lượt trong hàng chờ)." },
    ]);
  });

  it("a run written queued (/post) starts at once when the lane is free or another run only waits for the choice, and waits while another run runs", () => {
    const change = { type: "post", run_no: 2, status: "queued", step: "scheduled", input: { post_run: 2, post: 1 } };
    expect(startOf(trackTasks({ sku: "GF393", rows: [run(2, { status: "waiting", step: "post_choice" })], now: NOW, changes: [change] }))).toMatchObject([{ task_id: "GF393-post-02", from_queue: true }]);
    expect(startOf(trackTasks({ sku: "GF393", rows: [run(1, { status: "running" }), run(2, { status: "waiting" })], now: NOW, changes: [change] }))).toEqual([]);
    // KQT-6: run 03 waiting for its choice does not hold the lane.
    expect(startOf(trackTasks({ sku: "GF393", rows: [run(3, { status: "waiting", step: "post_choice" }), run(2, { status: "waiting" })], now: NOW, changes: [change] }))).toMatchObject([{ task_id: "GF393-post-02" }]);
  });

  it("a queued post run 01 (a /retry of the default flow) stays queued", () => {
    const out = trackTasks({ sku: "GF393", rows: [run(2, { status: "running" }), run(1, { step: "launching" })], now: NOW, changes: [{ type: "post", run_no: 2, status: "done", step: "launching" }] });
    expect(startOf(out)).toEqual([]);
  });
});

describe("ads tasks (ADS-1, ADS-2; P6 Task 5)", () => {
  const ads = (run_no: number, status: string) => task({ task_id: `GF393-ads-${String(run_no).padStart(2, "0")}`, type: "ads", run_no, status });

  it("starts an ads task; a second ads task of the same SKU waits in its own lane", () => {
    expect(startTask({ sku: "GF393", type: "ads", rows: [], now: NOW })).toMatchObject({ ok: true, queued: false, task: { task_id: "GF393-ads-01", type: "ads", status: "running" } });
    const queued = startTask({ sku: "GF393", type: "ads", rows: [ads(1, "running")], now: NOW });
    expect(queued).toMatchObject({ ok: true, queued: true, task: { task_id: "GF393-ads-02", status: "queued" } });
    expect(queued.ok && queued.message_vi).toMatch(/Quảng cáo 02 của GF393 xếp hàng sau: quảng cáo 01/);
  });

  it("does not block a post run, and a post run does not block it", () => {
    const post = task({ task_id: "GF393-post-02", type: "post", run_no: 2, status: "running" });
    expect(startTask({ sku: "GF393", type: "ads", rows: [post], now: NOW })).toMatchObject({ queued: false });
    expect(startTask({ sku: "GF393", type: "post", rows: [post, ads(1, "running")], now: NOW })).toMatchObject({ queued: true, task: { task_id: "GF393-post-03" } });
    expect(startTask({ sku: "GF393", type: "post", rows: [ads(1, "running")], now: NOW })).toMatchObject({ queued: false });
  });

  it("starts the next queued ads task NN >= 02 by itself when its lane frees", () => {
    const out = trackTasks({ sku: "GF393", rows: [ads(2, "running"), ads(3, "queued")], now: NOW, changes: [{ type: "ads", run_no: 2, status: "done", step: "ad" }] });
    expect(out).toMatchObject({ ok: true, starts: [{ task_id: "GF393-ads-03", from_queue: true }] });
  });

  it("a queued ads 01 (run 01's camp, P6 Task 12) also starts by itself: ads has no legacy /retry to wait for", () => {
    const out = trackTasks({ sku: "GF393", rows: [ads(2, "running"), ads(1, "queued")], now: NOW, changes: [{ type: "ads", run_no: 2, status: "done", step: "ad" }] });
    expect(out).toMatchObject({ ok: true, starts: [{ task_id: "GF393-ads-01", type: "ads", run_no: 1, from_queue: true }] });
    // A queued post 01 (a /retry of the default flow while the lane is busy) still waits for its legacy retry.
    const post = (run_no: number, status: string) => task({ task_id: `GF393-post-0${run_no}`, type: "post", run_no, status });
    expect(trackTasks({ sku: "GF393", rows: [post(2, "running"), post(1, "queued")], now: NOW, changes: [{ type: "post", run_no: 2, status: "done", step: "launching" }] })).toMatchObject({ ok: true, starts: [] });
  });
});

describe("only a running task holds its lane (KQT-6, KQT-7)", () => {
  const write = (run: number, status: string, overrides: Partial<TaskRow> = {}) =>
    task({ task_id: `GF393-write-0${run}`, type: "write", run_no: run, status, step: "content", round: 1, input: `{"post":${run},"idea":""}`, created_at: `2026-12-02T0${run}:00:00+07:00`, ...overrides });
  const startOf = (out: ReturnType<typeof trackTasks>) => (out.ok ? out.starts : null);

  it("KQT-6: a post waiting for its review does not queue a new post of the SKU; the same for an image set", () => {
    expect(startTask({ sku: "GF393", type: "write", rows: [write(1, "waiting")], now: NOW })).toMatchObject({
      ok: true,
      queued: false,
      ahead: [],
      task: { task_id: "GF393-write-02", status: "running" },
      message_vi: "Bắt đầu bài 02 của GF393.",
    });
    expect(startTask({ sku: "GF393", type: "images", rows: [task({ status: "waiting" })], now: NOW })).toMatchObject({ ok: true, queued: false, task: { status: "running" } });
  });

  it("the latest row of a task decides: an older running row of a task now waiting does not hold the lane", () => {
    const rows = [write(1, "running", { updated_at: "2026-12-02T08:00:00+07:00" }), write(1, "waiting", { updated_at: "2026-12-02T09:00:00+07:00" })];
    expect(startTask({ sku: "GF393", type: "write", rows, now: NOW })).toMatchObject({ queued: false, task: { run_no: 2, status: "running" } });
  });

  it("KQT-7: a running post queues the new one; the queue message names only running or queued tasks, never a waiting one", () => {
    const rows = [write(1, "waiting"), write(2, "running"), write(3, "queued"), write(4, "blocked")];
    const result = startTask({ sku: "GF393", type: "write", rows, now: NOW });
    expect(result).toMatchObject({ ok: true, queued: true, ahead: ["GF393-write-02", "GF393-write-03"], task: { task_id: "GF393-write-05", status: "queued" } });
    expect(result.ok && result.message_vi).toBe("Bài 05 của GF393 xếp hàng sau: bài 02 (đang chạy), bài 03 (đang xếp hàng). Mỗi SKU chạy một bài một lúc; bài 05 tự chạy khi bài trước xong.");
  });

  it("KQT-7: the running post moving to waiting starts the next queued post (lowest run) at once, one per lane", () => {
    const rows = [write(1, "running"), write(3, "queued"), write(2, "queued")];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, changes: [{ type: "write", status: "waiting", step: "content_review", round: 1 }] });
    expect(out).toMatchObject({ ok: true, writes: [{ task_id: "GF393-write-01", row: { status: "waiting" } }, { task_id: "GF393-write-02", row: { status: "running" } }] });
    expect(startOf(out)).toMatchObject([{ task_id: "GF393-write-02", post: 2, from_queue: true, message_vi: "Bắt đầu bài 02 của GF393 (tới lượt trong hàng chờ)." }]);
    // The same through the default flow's skus row (images_review puts image set 01 in waiting).
    const images = [task({ status: "running", step: "images" }), task({ task_id: "GF393-images-02", run_no: 2, status: "queued", step: "images" })];
    const viaSkuRow = trackTasks({ sku: "GF393", rows: images, now: NOW, sku_row: { sku: "GF393", status: "images_review", image_round: 1 } });
    expect(startOf(viaSkuRow)).toMatchObject([{ task_id: "GF393-images-02", set: 2, from_queue: true }]);
  });

  it("a new round or the work after approval (waiting → running) is never queued, even while another task of the type runs", () => {
    const rows = [write(1, "waiting", { step: "content_review" }), write(2, "running"), write(3, "queued")];
    const out = trackTasks({ sku: "GF393", rows, now: NOW, changes: [{ type: "write", status: "running", step: "content", round: 2 }] });
    expect(out).toMatchObject({ ok: true, writes: [{ op: "update", task_id: "GF393-write-01", row: { status: "running", round: 2 } }], starts: [] });
    // The default flow's next image round (images_review → images) while set 02 runs.
    const images = [task({ status: "waiting", step: "images_review", round: 1 }), task({ task_id: "GF393-images-02", run_no: 2, status: "running" })];
    const round = trackTasks({ sku: "GF393", rows: images, now: NOW, sku_row: { sku: "GF393", status: "images", image_round: 2 } });
    expect(round).toMatchObject({ ok: true, writes: [{ task_id: "GF393-images-01", row: { status: "running", round: 2 } }], starts: [] });
  });

  it("nextQueuedTask starts the queued task while another of the lane only waits", () => {
    const rows = [write(1, "waiting"), write(2, "queued")];
    expect(nextQueuedTask({ sku: "GF393", type: "write", rows, now: NOW })).toMatchObject({ ok: true, reason: "start", start: { task: { task_id: "GF393-write-02" }, update: { status: "running" } } });
  });

  it("/retry queues a blocked task only when its lane has a running or queued task", () => {
    const blocked = write(1, "blocked", { step: "content_review", status_before_block: "waiting" });
    expect(pickRetryTask({ sku: "GF393", type: "write", rows: [blocked, write(2, "waiting")] })).toMatchObject({ kind: "task", restore_status: "running" });
    expect(pickRetryTask({ sku: "GF393", type: "write", rows: [blocked, write(2, "running")] })).toMatchObject({ kind: "task", restore_status: "queued" });
    expect(pickRetryTask({ sku: "GF393", type: "write", rows: [blocked, write(2, "queued")] })).toMatchObject({ kind: "task", restore_status: "queued" });
    expect(pickRetryTask({ sku: "GF393", type: "write", rows: [blocked, write(2, "done"), write(3, "cancelled")] })).toMatchObject({ kind: "task", restore_status: "running" });
  });
});
