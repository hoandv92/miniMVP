import { describe, expect, it } from "vitest";
import {
  CANCEL_BUTTON,
  IMAGE_REVIEW_BUTTONS,
  KEYBOARD_ROW_SIZE,
  approvalKeyboard,
  approvalRun,
  planApprovalCancel,
  promptKeyboard,
} from "../src/logic/approvals.js";

const waiting = (overrides: Record<string, unknown> = {}) => ({
  approval_id: "img00001",
  sku: "H0372",
  stage: "images",
  state: "waiting",
  created_at: "2026-12-02T10:00:00Z",
  ...overrides,
});

describe("approvalKeyboard (TSK-2): the keyboard request_approval sends, rebuilt", () => {
  it("lays the buttons out in rows of 3 with callback data a:<approval_id>:<choice>", () => {
    expect(KEYBOARD_ROW_SIZE).toBe(3);
    const rows = approvalKeyboard("abcd1234", [
      { label: "A", choice: "a" },
      { label: "B", choice: "b" },
      { label: "C", choice: "c" },
      { label: "D", choice: "d" },
    ]);
    expect(rows).toEqual([
      [
        { text: "A", callback_data: "a:abcd1234:a" },
        { text: "B", callback_data: "a:abcd1234:b" },
        { text: "C", callback_data: "a:abcd1234:c" },
      ],
      [{ text: "D", callback_data: "a:abcd1234:d" }],
    ]);
    expect(approvalKeyboard("abcd1234", [])).toEqual([]);
  });

  it("the image review buttons are the ones image_generation sends (same labels, same order)", () => {
    expect(IMAGE_REVIEW_BUTTONS.map((b) => [b.label, b.choice])).toEqual([
      ["Duyệt", "ok"],
      ["Góp ý", "fb"],
      ["Làm lại cả bộ", "redo"],
      ["Lấy prompt", "prompt"],
    ]);
  });
});

describe("promptKeyboard (TSK-2): the keyboard a typed /prompt repeats", () => {
  it("is the image review keyboard of the SKU's newest waiting set 01 approval", () => {
    const rows = [
      waiting({ approval_id: "old00001", created_at: "2026-12-01T10:00:00Z" }),
      waiting({ approval_id: "new00001", created_at: "2026-12-02T11:00:00Z" }),
    ];
    const picked = promptKeyboard({ sku: "h0372", rows });
    expect(picked?.approval_id).toBe("new00001");
    expect(picked?.buttons).toEqual(approvalKeyboard("new00001", [...IMAGE_REVIEW_BUTTONS, CANCEL_BUTTON]));
    expect(picked?.buttons.at(-1)).toEqual([
      { text: "Lấy prompt", callback_data: "a:new00001:prompt" },
      { text: "Huỷ", callback_data: "a:new00001:cancel" },
    ]);
  });

  it("is null when no set 01 approval of the SKU waits for a button (answered, expired, awaiting text, other SKU, other stage)", () => {
    const rows = [
      waiting({ state: "answered" }),
      waiting({ state: "expired" }),
      waiting({ state: "awaiting_text:fb:12" }),
      waiting({ sku: "GF393" }),
      waiting({ stage: "images_set_02" }),
      waiting({ stage: "content" }),
      waiting({ approval_id: "" }),
    ];
    expect(promptKeyboard({ sku: "H0372", rows })).toBeNull();
    expect(promptKeyboard({ sku: "H0372", rows: [] })).toBeNull();
  });

  it("skips an approval id that cannot be used in callback data", () => {
    expect(promptKeyboard({ sku: "H0372", rows: [waiting({ approval_id: "BAD ID" })] })).toBeNull();
  });
});

describe("approvalRun (TSK-2): which task an approval stage belongs to", () => {
  it("maps the cancellable stages to their task, run and step", () => {
    expect(approvalRun("images")).toEqual({ type: "images", run_no: 1, step: "images_review", default_flow: true, label_vi: "bộ ảnh 01" });
    expect(approvalRun("images_set_02")).toEqual({ type: "images", run_no: 2, step: "images_review", default_flow: false, label_vi: "bộ ảnh 02" });
    expect(approvalRun("content")).toEqual({ type: "write", run_no: 1, step: "content_review", default_flow: true, label_vi: "bài 01" });
    expect(approvalRun("content_post_03")).toEqual({ type: "write", run_no: 3, step: "content_review", default_flow: false, label_vi: "bài 03" });
    expect(approvalRun("post_run_02")).toEqual({ type: "post", run_no: 2, step: "post_choice", default_flow: false, label_vi: "lượt đăng 02" });
  });
  it("is null for the stages without a Huỷ button and for odd stages", () => {
    for (const stage of ["info", "schedule", "video_choice", "scene_suggestion", "images_set_01", "images_set_2", "content_post_00", "post_run_100", "", "IMAGES"]) {
      expect(approvalRun(stage)).toBeNull();
    }
  });
});

describe("planApprovalCancel (TSK-2): what Huỷ hẳn closes", () => {
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";

  it("a run NN >= 02 closes only its task", () => {
    const plan = planApprovalCancel({ sku: "gf393", stage: "images_set_02", sku_row: { sku: "GF393", status: "content_review" }, sku_pattern: PATTERN });
    expect(plan).toMatchObject({ ok: true, sku: "GF393", type: "images", run_no: 2, task_id: "GF393-images-02", default_flow: false, sku_update: null });
    if (!plan.ok) throw new Error("expected a plan");
    expect(plan.changes).toEqual([{ type: "images", run_no: 2, status: "cancelled", step: "images_review", last_error: "Bắp Đại Ca bấm Huỷ ở bước images_review." }]);
    expect(plan.notice_vi).toBe("🛑 Đã huỷ bộ ảnh 02 của GF393: task đóng hẳn, không làm thêm vòng, không làm bước sau.");
    const post = planApprovalCancel({ sku: "GF393", stage: "post_run_03" });
    expect(post).toMatchObject({ ok: true, task_id: "GF393-post-03", changes: [{ type: "post", run_no: 3, status: "cancelled", step: "post_choice" }], sku_update: null });
    expect(planApprovalCancel({ sku: "GF393", stage: "content_post_02" })).toMatchObject({ ok: true, task_id: "GF393-write-02" });
  });

  it("run 01 (the default flow) also stops the SKU's main flow at that step, only when the SKU is still at it", () => {
    const plan = planApprovalCancel({ sku: "H0372", stage: "images", sku_row: { sku: "H0372", status: "images_review" } });
    expect(plan).toMatchObject({ ok: true, task_id: "H0372-images-01", default_flow: true });
    if (!plan.ok) throw new Error("expected a plan");
    expect(plan.sku_update).toEqual({
      expect_status: "images_review",
      status: "cancelled",
      last_error: "Bắp Đại Ca huỷ luồng chính ở bước images_review (TSK-2). Làm tiếp bằng /images H0372, /write H0372, /post H0372.",
    });
    expect(plan.notice_vi).toBe(
      "🛑 Đã huỷ bộ ảnh 01 của H0372. Luồng chính của SKU dừng ở bước duyệt ảnh: không tự viết bài, không tìm video.\nMuốn làm tiếp: /images H0372, /write H0372, /post H0372.",
    );
    const content = planApprovalCancel({ sku: "H0372", stage: "content", sku_row: { sku: "H0372", status: "content_review" } });
    expect(content).toMatchObject({ ok: true, task_id: "H0372-write-01", sku_update: { expect_status: "content_review", status: "cancelled" } });
    if (!content.ok) throw new Error("expected a plan");
    expect(content.notice_vi).toMatch(/dừng ở bước chọn bài: không dịch Khmer, không tìm video/);
    // The SKU moved on (or has no row): only the task is closed, the main flow is left as it is.
    for (const sku_row of [{ sku: "H0372", status: "blocked" }, null, undefined]) {
      const plan2 = planApprovalCancel({ sku: "H0372", stage: "images", sku_row });
      expect(plan2).toMatchObject({ ok: true, sku_update: null });
      if (!plan2.ok) throw new Error("expected a plan");
      expect(plan2.notice_vi).toBe("🛑 Đã huỷ bộ ảnh 01 của H0372: task đóng hẳn, không làm thêm vòng, không làm bước sau.");
    }
  });

  it("the /ads questions (stage ads_choice) open no task yet: Huỷ hẳn closes nothing but the dialogue (ADS-2, P6 Task 14)", () => {
    const plan = planApprovalCancel({ sku: "gf393", stage: "ads_choice", sku_row: { sku: "GF393", status: "live" }, sku_pattern: PATTERN });
    expect(plan).toEqual({
      ok: true,
      sku: "GF393",
      type: "ads",
      run_no: null,
      task_id: null,
      default_flow: false,
      changes: [],
      sku_update: null,
      notice_vi: "🛑 Đã huỷ /ads GF393: không mở task quảng cáo, không giữ ô camp. Gõ lại /ads GF393 khi cần.",
    });
  });

  it("the /intake dialog (stage intake_info) runs before any skus row or task: Huỷ hẳn closes nothing but the dialogue (INT-3, P6 Task 18)", () => {
    const plan = planApprovalCancel({ sku: "h0414", stage: "intake_info", sku_row: null, sku_pattern: PATTERN });
    expect(plan).toEqual({
      ok: true,
      sku: "H0414",
      type: null,
      run_no: null,
      task_id: null,
      default_flow: false,
      changes: [],
      sku_update: null,
      notice_vi: "🛑 Đã huỷ nhập SKU H0414: thư mục vẫn ở inbox, chưa ghi product_info.txt, chưa tạo SKU. Gõ /intake H0414 để nhập lại.",
    });
    // A stray skus row of the same code is never stopped from here: the dialog owns no row.
    expect(planApprovalCancel({ sku: "H0414", stage: "intake_info", sku_row: { sku: "H0414", status: "images_review" } })).toMatchObject({ ok: true, sku_update: null, changes: [] });
  });

  it("refuses a stage without a Huỷ button and a SKU that does not match the pattern", () => {
    expect(planApprovalCancel({ sku: "H0372", stage: "schedule" })).toMatchObject({ ok: false, error: { code: "APPROVAL_NOT_CANCELLABLE" } });
    expect(planApprovalCancel({ sku: "h-1", stage: "images", sku_pattern: PATTERN })).toMatchObject({ ok: false, error: { code: "TASK_SKU_INVALID" } });
  });
});
