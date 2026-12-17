import { describe, expect, it } from "vitest";
import { MENU_DEFAULTS, menuRoute, type MenuRouteInput } from "../src/logic/menu-route.js";
import { buildBoard, buildCancelList } from "../src/logic/menu-board.js";

const task = (task_id: string, type: string, run_no: number, status: string) => ({ task_id, sku: task_id.split("-")[0], type, run_no, status });
const TASKS = [task("H1-images-01", "images", 1, "waiting"), task("H1-post-02", "post", 2, "running"), task("H2-write-01", "write", 1, "done"), task("H2-ads-01", "ads", 1, "cancelled")];
const board = (tasks: typeof TASKS) => buildBoard({ tasks, approvals: [], page: 0, pageSize: 15, doneCount: 5 });
const data = (message: { buttons: { callback_data: string }[][] }) => message.buttons.flat().map((button) => button.callback_data);
const press = (callback: string, tasks = TASKS): Promise<unknown> => {
  const input: MenuRouteInput = {
    update: { callback_query: { id: "q", data: callback, message: { message_id: 9, text: "Menu", reply_markup: { inline_keyboard: [[{ text: "Nút", callback_data: callback }]] } } } },
    tasks,
    approvals: [],
    skus: [],
    settings: { ...MENU_DEFAULTS },
  };
  return menuRoute(input, async () => [], new Date("2026-12-17T00:00:00Z"));
};

describe("cancel list of the task board (KQT-8)", () => {
  it("the board offers it only while a task is unfinished, on a row that keeps the 10 row limit", () => {
    expect(data(board(TASKS))).toContain("m:cancels:0");
    expect(data(board([TASKS[2] as (typeof TASKS)[number]]))).not.toContain("m:cancels:0");
    const many = Array.from({ length: 20 }, (_, i) => task(`H${i + 3}-images-01`, "images", 1, "blocked"));
    expect(buildBoard({ tasks: many, approvals: [], page: 0, pageSize: 18, doneCount: 5 }).buttons.length).toBeLessThanOrEqual(10);
  });

  it("lists only unfinished tasks, one button each, in pages", () => {
    const list = buildCancelList({ tasks: TASKS, page: 0, pageSize: 15 });
    expect(data(list)).toEqual(["m:cxl:images:H1:01", "m:cxl:post:H1:02"]);
    expect(list.text).toContain("H1 bộ ảnh 01");
    const paged = buildCancelList({ tasks: TASKS, page: 0, pageSize: 1 });
    expect(data(paged)).toEqual(["m:cxl:images:H1:01", "m:cancels:1"]);
    expect(data(buildCancelList({ tasks: TASKS, page: 1, pageSize: 1 }))).toEqual(["m:cxl:post:H1:02", "m:cancels:0"]);
    expect(buildCancelList({ tasks: [], page: 0, pageSize: 15 })).toEqual({ text: "🗑 Không có việc nào để huỷ.", buttons: [] });
  });

  it("picking a task and Huỷ hẳn rebuild the typed command; Quay lại only drops the buttons", async () => {
    expect(await press("m:cancels:0")).toMatchObject({ kind: "menu", messages: [{ text: expect.stringMatching(/Huỷ việc/) }] });
    expect(await press("m:cxl:post:H1:02")).toMatchObject({ kind: "command", text: "/cancel H1 post 02" });
    expect(await press("m:cxly:post:H1:02")).toMatchObject({ kind: "command", text: "/cancel H1 post 02 confirm", pressed: { message_id: 9 } });
    expect(await press("m:cxln")).toMatchObject({ kind: "menu", messages: [{ text: "Đã giữ nguyên." }], pressed: { message_id: 9 } });
    expect(await press("m:cxl:seo:H1:02")).toMatchObject({ kind: "menu", messages: [{ text: expect.stringMatching(/Nút không hợp lệ/) }] });
  });
});
