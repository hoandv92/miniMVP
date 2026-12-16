import { describe, expect, it } from "vitest";
import { CONTENT_STAGE, checkPostTask, contentStage, postIdeaHint, postRun, startPost } from "../src/logic/post-start.js";

/** `/write SKU [idea]`: a new post NN >= 02 on demand (TXT-3, TSK-1, Task 8). */

const NOW = "2026-12-02T10:00:00+07:00";
const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const skuRow = { sku: "GF393", status: "launching", fanpages: '["golden_home"]', content_round: 1 };
const task = (overrides: Record<string, unknown> = {}) => ({ task_id: "GF393-write-01", sku: "GF393", type: "write", run_no: 1, status: "done", step: "translating", round: 1, input: "{}", ...overrides });
const start = (overrides: Record<string, unknown> = {}) => startPost({ sku: "gf393", idea: "", sku_row: skuRow, has_brief: true, task_rows: [], now: NOW, sku_pattern: PATTERN, ...overrides });

describe("contentStage and postRun (TXT-3)", () => {
  it("post 01 keeps the old stage content; post NN has its own stage, folder, label and task id", () => {
    expect(CONTENT_STAGE).toBe("content");
    expect(contentStage()).toBe("content");
    expect(contentStage(1)).toBe("content");
    expect(contentStage(2)).toBe("content_post_02");
    expect(contentStage(12)).toBe("content_post_12");
    expect(postRun("gf393", 2, " ngày mưa ")).toEqual({
      post: 2,
      post_no: "02",
      post_dir: "03_content/post_02",
      post_label: " · bài 02",
      approval_stage: "content_post_02",
      task_id: "GF393-write-02",
      idea: "ngày mưa",
    });
  });
});

describe("postIdeaHint", () => {
  it("turns the reviewer's idea into a direction line for the drafts, empty without an idea", () => {
    expect(postIdeaHint("  quà tặng mẹ  ")).toMatch(/quà tặng mẹ$/);
    expect(postIdeaHint("quà tặng mẹ")).toMatch(/BÀI MỚI/);
    expect(postIdeaHint("quà tặng mẹ")).toMatch(/không chép bài cũ/);
    expect(postIdeaHint("   ")).toBe("");
  });
});

describe("checkPostTask: post NN runs on its task state, not on skus.status", () => {
  it("passes only while task write NN is running (the latest row of the task wins)", () => {
    const running = task({ task_id: "GF393-write-02", run_no: 2, status: "running", updated_at: "2026-12-02T10:00:00Z" });
    expect(checkPostTask({ sku: "gf393", post: 2, rows: [running] })).toEqual({ ok: true, task_id: "GF393-write-02" });
    const older = { ...running, status: "blocked", updated_at: "2026-12-02T09:00:00Z" };
    expect(checkPostTask({ sku: "GF393", post: 2, rows: [running, older] })).toMatchObject({ ok: true });
  });

  it("refuses a missing, waiting, blocked, done or cancelled task WITHOUT the [sku=...] tag (a stale run must block nothing)", () => {
    for (const status of ["waiting", "blocked", "done", "cancelled", "queued"]) {
      const res = checkPostTask({ sku: "GF393", post: 2, rows: [task({ task_id: "GF393-write-02", run_no: 2, status })] });
      expect(res).toMatchObject({ ok: false, error: { code: "POST_TASK_NOT_RUNNING" } });
      if (res.ok) return;
      expect(res.error.message_vi).not.toContain("[sku=");
      expect(res.error.message_vi).toContain(status);
      expect(res.error.action_vi).toContain("/retry GF393 write 02");
    }
    expect(checkPostTask({ sku: "GF393", post: 2, rows: [task({ status: "running" })] })).toMatchObject({ ok: false, error: { code: "POST_TASK_NOT_RUNNING" } });
  });
});

describe("startPost (/write SKU [idea])", () => {
  it("opens task write 02 for a SKU whose post 01 exists, whatever its main status; the idea is checked and kept", () => {
    const result = start({ idea: "  quà tặng 20/11  " });
    expect(result).toEqual({
      ok: true,
      sku: "GF393",
      post: 2,
      task_id: "GF393-write-02",
      queued: false,
      idea: "quà tặng 20/11",
      // Always written queued: task_track starts it at once when the lane is free (one start path with the queue).
      change: { type: "write", run_no: 2, status: "queued", step: "content", round: 0, input: { post: 2, idea: "quà tặng 20/11" } },
      message_vi: "Bắt đầu bài 02 của GF393.",
    });
  });

  it("never takes post 01 (the default flow's), even for a SKU without task rows; the next post follows the task rows", () => {
    expect(start({ sku_row: { ...skuRow, status: "content_review" } })).toMatchObject({ ok: true, post: 2 });
    expect(start({ task_rows: [task(), task({ task_id: "GF393-write-02", run_no: 2, status: "done" })] })).toMatchObject({ ok: true, post: 3, task_id: "GF393-write-03" });
  });

  it("queues behind a write task of the SKU that is queued or running (post 01 included) and says so (KQT-7)", () => {
    const stateVi: Record<string, string> = { queued: "đang xếp hàng", running: "đang chạy" };
    for (const status of ["queued", "running"]) {
      expect(start({ task_rows: [task({ status })] })).toMatchObject({ ok: true, post: 2, queued: true, change: { status: "queued" }, message_vi: `Bài 02 của GF393 xếp hàng sau: bài 01 (${stateVi[status]}). Mỗi SKU chạy một bài một lúc; bài 02 tự chạy khi bài trước xong.` });
    }
    expect(start({ task_rows: [task({ status: "blocked" })] })).toMatchObject({ ok: true, queued: false });
    expect(start({ task_rows: [task({ status: "waiting" })] })).toMatchObject({ ok: true, queued: false }); // KQT-6: post 01 waiting for its choice does not hold the lane
    expect(start({ task_rows: [task({ type: "images", task_id: "GF393-images-02", run_no: 2, status: "running" })] })).toMatchObject({ ok: true, queued: false });
  });

  it("refuses with a Vietnamese reason: no SKU row, info not confirmed, no brief, a bad idea, a bad SKU", () => {
    expect(start({ sku_row: null })).toMatchObject({ ok: false, error: { code: "SKU_NOT_FOUND" } });
    for (const status of ["intake", "analyzing", "info_review"]) {
      expect(start({ sku_row: { ...skuRow, status } })).toMatchObject({ ok: false, error: { code: "INFO_NOT_CONFIRMED" } });
    }
    expect(start({ sku_row: { ...skuRow, status: "blocked", status_before_block: "info_review" } })).toMatchObject({ ok: false, error: { code: "INFO_NOT_CONFIRMED" } });
    expect(start({ sku_row: { ...skuRow, status: "blocked", status_before_block: "translating" } })).toMatchObject({ ok: true });
    expect(start({ has_brief: false })).toMatchObject({ ok: false, error: { code: "BRIEF_MISSING" } });
    expect(start({ idea: "giá chỉ 250.000đ" })).toMatchObject({ ok: false, error: { code: "IDEA_HAS_NUMBER" } });
    expect(start({ idea: "giảm 30%" })).toMatchObject({ ok: false, error: { code: "IDEA_HAS_NUMBER" } });
    expect(start({ idea: "x".repeat(301) })).toMatchObject({ ok: false, error: { code: "IDEA_TOO_LONG" } });
    expect(start({ sku: "x" })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
    const refused = start({ has_brief: false });
    expect(!refused.ok && refused.error.message_vi).toContain("GF393");
  });
});
