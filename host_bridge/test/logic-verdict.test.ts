import { describe, expect, it } from "vitest";
import { routeCommand, type RouteCommandInput } from "../src/logic/commands.js";
import { MenuSection } from "../src/logic/menu.js";
import { skuListMessage, skuMessage } from "../src/logic/menu-sku.js";
import { summarizeTasks } from "../src/logic/tasks.js";

const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const NOW = "2026-12-16T10:00:00.000Z";
const SKU_ROW = { sku: "A0123", status: "cancelled" };
const run = (command: string, arg: string, extra: Partial<RouteCommandInput> = {}) => routeCommand({ command, arg, sku_pattern: PATTERN, sku_row: SKU_ROW, now: NOW, ...extra });

describe("routeCommand: /win, /fail, /testing (KQT)", () => {
  it("/win writes the verdict and clears the fail reason; the sku status is not touched", () => {
    const route = run("win", "a0123");
    expect(route).toMatchObject({ kind: "verdict", sku: "A0123", update: { verdict: "win", verdict_reason: "", verdict_at: NOW } });
    expect(route.text_vi).toMatch(/A0123.*Win/);
    expect(route.update).not.toHaveProperty("status");
  });

  it("/fail with a reason writes failed; the reason keeps its spaces and numbers", () => {
    expect(run("fail", "A0123 hết hàng, lỗ 30%")).toMatchObject({ kind: "verdict", update: { verdict: "failed", verdict_reason: "hết hàng, lỗ 30%", verdict_at: NOW } });
  });

  it("/fail without a reason writes nothing and asks for it with a force reply", () => {
    const route = run("fail", "A0123");
    expect(route).toEqual({ kind: "messages", messages: [{ text: "❌ Lý do fail · A0123", force_reply: {} }] });
  });

  it("a reason over 300 characters is refused and asked again", () => {
    const route = run("fail", `A0123 ${"x".repeat(301)}`);
    expect(route).toMatchObject({ kind: "messages", messages: [{ text: expect.stringMatching(/300/) }, { text: "❌ Lý do fail · A0123", force_reply: {} }] });
    expect(run("fail", `A0123 ${"x".repeat(300)}`)).toMatchObject({ kind: "verdict" });
  });

  it("/testing clears the three columns", () => {
    expect(run("testing", "A0123")).toMatchObject({ kind: "verdict", update: { verdict: "", verdict_reason: "", verdict_at: null } });
  });

  it("an unknown SKU, a bad SKU or extra words get a reply and write nothing", () => {
    expect(run("win", "A0123", { sku_row: null })).toMatchObject({ kind: "reply", command: "verdict_bad", text_vi: expect.stringMatching(/Không có SKU A0123/) });
    for (const [command, arg] of [["win", ""], ["win", "x"], ["win", "A0123 thêm"], ["testing", "A0123 a"], ["fail", ""]] as const) {
      expect(run(command, arg)).toMatchObject({ kind: "reply", command: "verdict_bad", text_vi: expect.stringMatching(/Dùng: \/(win|fail|testing)/) });
    }
  });
});

describe("the SKU card and /status lead with the verdict (KQT-1, KQT-4, KQT-5)", () => {
  const running = { task_id: "A0123-images-01", sku: "A0123", type: "images", run_no: 1, status: "running" };
  const lines = (sku_row: Record<string, unknown>, rows: Record<string, unknown>[] = [running]) => summarizeTasks({ sku: "A0123", rows, sku_row }).text_vi.split("\n");

  it("no verdict means testing, even for a cancelled SKU; win and fail show with the reason", () => {
    expect(lines({ status: "cancelled" })[0]).toBe("Kết quả: 🧪 Đang test");
    expect(lines({ status: "live", verdict: "win" })[0]).toBe("Kết quả: 🏆 Win");
    expect(lines({ status: "live", verdict: "failed", verdict_reason: "lỗ" })[0]).toBe("Kết quả: ❌ Fail: lỗ");
  });

  it("the main flow line shows only what the tasks cannot say", () => {
    for (const status of ["images_review", "live", "cancelled", "scheduled"]) {
      expect(lines({ status }).join("\n")).not.toContain("Luồng chính");
    }
    for (const status of ["intake", "analyzing", "info_review"]) {
      expect(lines({ status }).at(-1)).toBe(`Luồng chính: ${status}`);
    }
    // Blocked with no blocked task (H0701: stopped before any task).
    expect(lines({ status: "blocked", status_before_block: "analyzing", last_error: "Thiếu ảnh." }).at(-1)).toBe("Luồng chính: blocked (dừng ở analyzing). Lỗi: Thiếu ảnh.");
    expect(lines({ status: "blocked" }, [{ ...running, status: "blocked" }]).join("\n")).not.toContain("Luồng chính");
    expect(lines({ status: "live" }, []).at(-1)).toBe("Luồng chính: live");
  });

  it("the menu list marks win and fail, keeps the order, and the card offers the verdict buttons", () => {
    const skus = [{ sku: "H1", verdict: "win" }, { sku: "H2", verdict: "failed" }, { sku: "H3" }];
    const labels = skuListMessage(MenuSection.PRODUCT, ["H1", "H2", "H3"], skus).buttons[0]?.map((button) => button.text);
    expect(labels).toEqual(["H1 🏆", "H2 ❌", "H3"]);
    const card = skuMessage(MenuSection.PRODUCT, "H1", { tasks: [], skuRow: skus[0] });
    expect(card.buttons[2]?.map((button) => [button.text, button.callback_data])).toEqual([
      ["🏆 Win", "m:act:win:H1"],
      ["❌ Fail", "m:act:fail:H1"],
      ["🧪 Đang test", "m:act:testing:H1"],
    ]);
  });
});
