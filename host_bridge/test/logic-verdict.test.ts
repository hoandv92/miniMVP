import { describe, expect, it } from "vitest";
import { routeCommand, type RouteCommandInput } from "../src/logic/commands.js";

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
