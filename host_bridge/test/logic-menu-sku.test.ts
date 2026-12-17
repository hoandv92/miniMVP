import { describe, expect, it } from "vitest";
import { actionCommand, activeSkus, SkuAction, skuListMessage, skuMessage } from "../src/logic/menu-sku.js";
import { MenuSection } from "../src/logic/menu.js";
import { summarizeTasks, type TaskRow } from "../src/logic/tasks.js";

const NOW = new Date("2026-12-16T00:00:00Z");
const sku = (code: string, created = "2026-10-01T00:00:00Z", extra: Record<string, unknown> = {}) => ({ sku: code, created_at: created, status: "ready", ...extra });
const task = (code: string, status: string, updated: string): TaskRow => ({ task_id: `${code}-images-01`, sku: code, type: "images", run_no: 1, status, updated_at: updated });
const list = (skus: Record<string, unknown>[], tasks: TaskRow[], listSize = 12) => activeSkus({ skus, tasks, now: NOW, activeDays: 14, listSize });
const data = (message: { buttons: { callback_data: string }[][] }) => message.buttons.map((row) => row.map((b) => b.callback_data));

describe("activeSkus", () => {
  it("keeps SKUs with an open task or a recent change, newest first", () => {
    const skus = [sku("H1"), sku("H2"), sku("H3", "2026-12-15T00:00:00Z"), sku("H4"), sku("H5", "2026-10-01T00:00:00Z", { launched_at: "2026-12-10T00:00:00Z" })];
    const tasks = [task("H1", "blocked", "2026-10-02T00:00:00Z"), task("H2", "done", "2026-10-02T00:00:00Z"), task("H4", "done", "2026-12-14T00:00:00Z")];
    expect(list(skus, tasks)).toEqual(["H3", "H4", "H5", "H1"]);
  });

  it("keeps a cancelled SKU changed within the days and cuts at listSize", () => {
    const skus = [1, 2, 3].map((n) => sku(`H${n}`, `2026-12-1${n}T00:00:00Z`, { status: "cancelled" }));
    expect(list(skus, [], 2)).toEqual(["H3", "H2"]);
  });
});

describe("skuListMessage", () => {
  it("lists 3 SKU buttons a row and always offers typing a code", () => {
    const message = skuListMessage(MenuSection.IMAGES, ["H1", "H2", "H3", "H4"]);
    expect(data(message)).toEqual([["m:sku:images:H1", "m:sku:images:H2", "m:sku:images:H3"], ["m:sku:images:H4"], ["m:typesku:images"]]);
    expect(data(skuListMessage(MenuSection.PRODUCT, []))).toEqual([["m:typesku:product"]]);
  });
});

describe("skuMessage", () => {
  const rows = [task("H1", "blocked", "2026-12-01T00:00:00Z")];

  it("shows the /status summary with the nine actions on the product card", () => {
    const message = skuMessage(MenuSection.PRODUCT, "H1", { tasks: rows, skuRow: sku("H1", undefined, { name: "Đèn ngủ" }) });
    expect(message.text).toContain("Đèn ngủ");
    expect(message.text).toContain(summarizeTasks({ sku: "H1", rows, sku_row: sku("H1") }).text_vi);
    expect(data(message).flat()).toEqual(["images", "write", "post", "ads", "prompt", "video", "win", "fail", "testing"].map((a) => `m:act:${a}:H1`));
  });

  it("asks for an idea or not for images and posts", () => {
    expect(data(skuMessage(MenuSection.IMAGES, "H1", { tasks: [] }))).toEqual([["m:noidea:images:H1", "m:idea:images:H1"]]);
    expect(data(skuMessage(MenuSection.WRITE, "H1", { tasks: [] }))).toEqual([["m:noidea:write:H1", "m:idea:write:H1"]]);
  });

  it("offers post and ads", () => {
    expect(data(skuMessage(MenuSection.POST_ADS, "H1", { tasks: [] }))).toEqual([["m:act:post:H1", "m:act:ads:H1"]]);
  });
});

describe("actionCommand", () => {
  it("is the typed command of each action", () => {
    expect(Object.values(SkuAction).map((action) => actionCommand(action, "H1"))).toEqual(
      ["/images H1", "/write H1", "/post H1", "/ads H1", "/prompt H1", "/video H1", "/win H1", "/fail H1", "/testing H1"],
    );
  });
});
