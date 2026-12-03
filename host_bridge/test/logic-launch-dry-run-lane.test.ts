import { describe, expect, it } from "vitest";
import { launchFinish } from "../src/logic/launch.js";
import { trackTasks } from "../src/logic/tasks.js";

/**
 * Reproduction (/bap-diagnose 2026-12-03): with meta_dry_run = true, post task 01 never ends (launch.ts:1251 gives
 * post_done = false for run 01), so a /post run NN queued behind it never starts while dry run is on.
 */
const NOW = "2026-12-03T10:00:00+07:00";
const SLOT_AT = "2026-12-03T09:00:00+07:00";
const postTask = (run: number, status: string) => ({ task_id: `GF393-post-${String(run).padStart(2, "0")}`, sku: "GF393", type: "post", run_no: run, status, step: "launching" });

describe("dry run of the default flow's last slot and the post lane", () => {
  it("lets a queued /post run start once every slot of run 01 has been dry-run", () => {
    // The last run-01 slot of GF393 is dry-run now; no other slot of run 01 is reserved.
    const finish = launchFinish({
      sku: "GF393",
      fanpage: "steelman",
      page_name: "SteelMan",
      dry_run: true,
      now: NOW,
      target: { slot_at: SLOT_AT, run_at: SLOT_AT, late: false, late_minutes: 0, sku_status: "launching", slots: [{ sku: "GF393", fanpage: "steelman", slot_at: SLOT_AT, state: "reserved" }] },
      post_id: "",
      post_vi: "Mở đầu\nThân bài",
      history: [],
      dry_run_path: "04_launch/dry_run_20261203_090000.json",
    });
    if (!finish.ok) throw new Error(`expected ok, got ${finish.error.code}`);
    // launch_runner "Task change" node (n8n/workflows/launch_runner.json): run 01 → post 01 done when post_done, else running.
    const change = { type: "post" as const, status: finish.post_done ? "done" : "running", step: finish.sku_status || "launching" };
    const tracked = trackTasks({ sku: "GF393", now: NOW, rows: [postTask(1, "running"), postTask(2, "queued")], changes: [change] });
    if (!tracked.ok) throw new Error(`expected ok, got ${tracked.error.code}`);
    expect(tracked.starts.map((start) => start.task_id)).toEqual(["GF393-post-02"]);
  });
});
