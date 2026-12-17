import { describe, expect, it } from "vitest";
import { taskAlive } from "../src/logic/task-cancel.js";

const row = (fields: Record<string, unknown>) => ({ created_at: "2026-12-15T01:00:00Z", updated_at: "2026-12-16T01:00:00Z", ...fields });
const images = (run: number, status: string, extra: Record<string, unknown> = {}) =>
  row({ task_id: `H0316-images-${String(run).padStart(2, "0")}`, sku: "H0316", type: "images", run_no: run, status, ...extra });

describe("taskAlive (KQT-11): only a cancelled task is dead", () => {
  it("a cancelled task is not alive; running, waiting, queued, blocked and done are", () => {
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 2, rows: [images(2, "cancelled")] })).toEqual({ alive: false });
    for (const status of ["running", "waiting", "queued", "blocked", "done"]) {
      expect(taskAlive({ sku: "H0316", type: "images", run_no: 2, rows: [images(2, status)] }), status).toEqual({ alive: true });
    }
  });

  it("an old SKU without a row of that task stays alive (as before KQT)", () => {
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 1, rows: [] })).toEqual({ alive: true });
    // The empty item a Data Table read without rows gives (alwaysOutputData) is no task.
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 1, rows: [{}] })).toEqual({ alive: true });
  });

  it("reads only this task: another run, another type or another SKU being cancelled changes nothing", () => {
    const rows = [
      images(1, "cancelled"),
      row({ task_id: "H0316-write-02", sku: "H0316", type: "write", run_no: 2, status: "cancelled" }),
      row({ task_id: "H0807-images-02", sku: "H0807", type: "images", run_no: 2, status: "cancelled" }),
      images(2, "running"),
    ];
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 2, rows })).toEqual({ alive: true });
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 1, rows })).toEqual({ alive: false });
    expect(taskAlive({ sku: "H0316", type: "write", run_no: 2, rows })).toEqual({ alive: false });
  });

  it("no run means run 01 of the default flow (post 01 of content_writing and khmer_translation has no post_run)", () => {
    const rows = [row({ task_id: "H0807-write-01", sku: "H0807", type: "write", run_no: 1, status: "cancelled" })];
    expect(taskAlive({ sku: "H0807", type: "write", run_no: null, rows })).toEqual({ alive: false });
    expect(taskAlive({ sku: "H0807", type: "write", rows })).toEqual({ alive: false });
  });

  it("a duplicate row (Data Tables have no unique key): the latest updated_at wins, a later row wins a tie", () => {
    const stale = images(2, "running", { updated_at: "2026-12-16T01:00:00Z" });
    const cancelled = images(2, "cancelled", { updated_at: "2026-12-17T03:00:00Z" });
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 2, rows: [cancelled, stale] })).toEqual({ alive: false });
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 2, rows: [images(2, "cancelled", { updated_at: "2026-12-15T00:00:00Z" }), images(2, "running")] })).toEqual({ alive: true });
    const tie = "2026-12-17T03:00:00Z";
    expect(taskAlive({ sku: "H0316", type: "images", run_no: 2, rows: [images(2, "running", { updated_at: tie }), images(2, "cancelled", { updated_at: tie })] })).toEqual({ alive: false });
  });

  it("reads SKU, type and status in any case and with stray spaces", () => {
    const rows = [row({ task_id: "H0316-images-02", sku: "h0316", type: "IMAGES", run_no: "02", status: " Cancelled " })];
    expect(taskAlive({ sku: " h0316 ", type: "Images", run_no: 2, rows })).toEqual({ alive: false });
  });
});
