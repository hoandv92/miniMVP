import { describe, expect, it } from "vitest";
import { buildBoard, BOARD_EMPTY_TEXT } from "../src/logic/menu-board.js";
import type { ApprovalRow } from "../src/logic/approvals.js";
import type { TaskRow } from "../src/logic/tasks.js";

const task = (sku: string, type: string, run: number, status: string, updated = "2026-12-10T00:00:00Z"): TaskRow => ({
  task_id: `${sku}-${type}-0${run}`,
  sku,
  type,
  run_no: run,
  status,
  updated_at: updated,
});
const approval = (id: string, sku: string, stage: string, state = "waiting"): ApprovalRow => ({ approval_id: id, sku, stage, state });
const board = (tasks: TaskRow[], approvals: ApprovalRow[] = [], page = 0, pageSize = 15, doneCount = 5) =>
  buildBoard({ tasks, approvals, page, pageSize, doneCount });
const callbacks = (result: ReturnType<typeof board>) => result.buttons.flat().map((b) => b.callback_data);

describe("buildBoard", () => {
  it("says so when there is nothing", () => {
    expect(board([])).toEqual({ text: BOARD_EMPTY_TEXT, buttons: [] });
  });

  it("groups open approvals, blocked, running, queued and done; hides cancelled and closed approvals", () => {
    const result = board(
      [task("H1", "images", 1, "blocked"), task("H2", "write", 1, "running"), task("H3", "post", 1, "queued"), task("H4", "images", 1, "done"), task("H5", "images", 1, "cancelled")],
      [approval("abc", "H6", "images"), approval("old", "H7", "images", "answered"), approval("txt", "H8", "content", "awaiting_text:fb:1")],
    );
    const order = ["Chờ duyệt", "Kẹt", "Đang chạy", "Xếp hàng", "Xong gần đây"].map((title) => result.text.indexOf(title));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(result.text).not.toContain("H5");
    expect(result.text).not.toContain("H7");
    expect(callbacks(result)).toEqual(["m:open:abc", "m:open:txt", "m:retry:H1:images:1", "m:cancels:0"]);
  });

  it("counts a duplicated task_id once, the newest row winning", () => {
    const result = board([task("H1", "images", 1, "running", "2026-12-01T00:00:00Z"), task("H1", "images", 1, "done", "2026-12-02T00:00:00Z")]);
    expect(result.text).not.toContain("Đang chạy");
    expect(result.text.match(/H1/g)).toHaveLength(1);
  });

  it("keeps only the newest doneCount finished tasks", () => {
    const tasks = [1, 2, 3, 4].map((n) => task(`H${n}`, "images", 1, "done", `2026-12-0${n}T00:00:00Z`));
    const result = board(tasks, [], 0, 15, 2);
    expect(result.text).toContain("H4");
    expect(result.text).toContain("H3");
    expect(result.text).not.toContain("H2");
  });

  it("lists intake and ads questions without a task, and a waiting task without any approval", () => {
    const result = board([task("H9", "post", 1, "waiting")], [approval("q1", "H1", "intake_info"), approval("q2", "H2", "ads_choice")]);
    expect(result.text).toContain("H1");
    expect(result.text).toContain("H2");
    expect(result.text).toContain("H9");
    expect(callbacks(result)).toEqual(["m:open:q1", "m:open:q2", "m:cancels:0"]);
  });

  it("does not repeat a waiting task whose SKU already has an open approval", () => {
    const result = board([task("H1", "images", 1, "waiting")], [approval("abc", "H1", "images")]);
    expect(result.text.match(/H1/g)).toHaveLength(1);
  });

  it("pages over the size, with navigation buttons, within the keyboard limits", () => {
    const tasks = Array.from({ length: 40 }, (_, i) => task(`H${String(i).padStart(3, "0")}`, "images", 1, "blocked"));
    const first = board(tasks, [], 0, 100);
    expect(first.buttons.length).toBeLessThanOrEqual(10);
    expect(first.text.length).toBeLessThan(4096);
    expect(callbacks(first)).toContain("m:page:1");
    expect(callbacks(first)).not.toContain("m:page:-1");
    const second = board(tasks, [], 1, 15);
    expect(second.text).toContain("Trang 2/3");
    expect(callbacks(second)).toEqual(expect.arrayContaining(["m:page:0", "m:page:2"]));
    expect(board(tasks, [], 99, 15).text).toContain("Trang 3/3");
  });
});
