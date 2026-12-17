import { describe, expect, it } from "vitest";
import { routeCommand } from "../src/logic/commands.js";

const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const row = (overrides: Record<string, unknown> = {}) => ({ sku: "A0123", status: "images", image_round: 0, status_before_block: "", ...overrides });

describe("routeCommand: /intake", () => {
  it("a bad SKU gets the usage reply", () => {
    expect(routeCommand({ command: "intake", arg: "x", sku_pattern: PATTERN })).toEqual({ kind: "reply", command: "intake_bad", arg: "x", supported: true, known: true });
  });
  it("an existing SKU is refused with its status", () => {
    expect(routeCommand({ command: "intake", arg: "a0123", sku_pattern: PATTERN, sku_row: row({ status: "content" }) })).toEqual({
      kind: "reply",
      command: "intake_exists",
      arg: "A0123",
      existing_status: "content",
      supported: true,
      known: true,
    });
    expect(routeCommand({ command: "intake", arg: "A0123", sku_pattern: PATTERN, sku_row: row({ status: "" }) })).toMatchObject({ existing_status: "không rõ" });
  });
  it("a new SKU starts the intake", () => {
    expect(routeCommand({ command: "intake", arg: "gm300", sku_pattern: PATTERN })).toEqual({ kind: "intake", sku: "GM300" });
  });
  it("a SKU whose /intake dialog still waits is told so instead of opening a second dialog (INT-3, P6 Task 18)", () => {
    const dialog = (overrides: Record<string, unknown> = {}) => ({ approval_id: "in000001", sku: "H0414", stage: "intake_info", state: "waiting", created_at: "2026-12-04T10:00:00Z", ...overrides });
    for (const state of ["waiting", "awaiting_text:price:123456", "awaiting_text:many"]) {
      const route = routeCommand({ command: "intake", arg: "h0414", sku_pattern: PATTERN, approval_rows: [dialog({ state })] });
      expect(route).toMatchObject({ kind: "reply", command: "intake_waiting", arg: "H0414", supported: true, known: true });
      expect(route.text_vi).toBe("SKU H0414 đang chờ trả lời câu hỏi nhập SKU (hộp thoại /intake). Trả lời tin đang chờ, hoặc bấm Huỷ trên tin đó rồi gõ lại /intake H0414.");
    }
  });
  it("a closed dialog, another SKU's dialog or another stage of the same SKU does not hold /intake back", () => {
    const rows = [
      { approval_id: "in000001", sku: "H0414", stage: "intake_info", state: "answered" },
      { approval_id: "in000002", sku: "H0414", stage: "intake_info", state: "expired" },
      { approval_id: "in000003", sku: "H0414", stage: "intake_info", state: "resume_failed" },
      { approval_id: "in000004", sku: "GM300", stage: "intake_info", state: "waiting" },
      { approval_id: "in000005", sku: "H0414", stage: "ads_choice", state: "waiting" },
    ];
    expect(routeCommand({ command: "intake", arg: "H0414", sku_pattern: PATTERN, approval_rows: rows })).toEqual({ kind: "intake", sku: "H0414" });
    expect(routeCommand({ command: "intake", arg: "H0414", sku_pattern: PATTERN, approval_rows: null })).toEqual({ kind: "intake", sku: "H0414" });
  });
  it("an existing SKU row still wins over a waiting dialog (the dialog never starts for it)", () => {
    const rows = [{ approval_id: "in000001", sku: "A0123", stage: "intake_info", state: "waiting" }];
    expect(routeCommand({ command: "intake", arg: "A0123", sku_pattern: PATTERN, sku_row: row({ status: "content" }), approval_rows: rows })).toMatchObject({ command: "intake_exists" });
  });
});

describe("routeCommand: Flow commands", () => {
  it("/resume_flow and /login_flow carry the bridge address", () => {
    expect(routeCommand({ command: "resume_flow", arg: "", sku_pattern: PATTERN })).toEqual({ kind: "flow_cmd", command: "resume_flow", flow_url: "http://host.docker.internal:8790/flow/resume" });
    expect(routeCommand({ command: "login_flow", arg: "", sku_pattern: PATTERN })).toEqual({ kind: "flow_cmd", command: "login_flow", flow_url: "http://host.docker.internal:8790/flow/open-login" });
  });
});

describe("routeCommand: /retry", () => {
  const retry = (sku_row: ReturnType<typeof row> | null, arg = "A0123") => routeCommand({ command: "retry", arg, sku_pattern: PATTERN, sku_row });

  it("a bad SKU, a missing SKU", () => {
    expect(routeCommand({ command: "retry", arg: "?", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "retry_bad" });
    expect(retry(null)).toEqual({ kind: "reply", command: "retry_missing", arg: "A0123", supported: true, known: true });
  });
  it("a SKU waiting at images with no round yet starts round 1", () => {
    expect(retry(row({ status: "images", image_round: 0 }))).toEqual({ kind: "retry_images", sku: "A0123", start_round: 1 });
  });
  it("a cancelled main flow is closed: /retry says so and points to /images, /write, /post (TSK-2)", () => {
    expect(retry(row({ status: "cancelled", status_before_block: "" }))).toEqual({
      kind: "reply",
      command: "retry_cancelled",
      arg: "A0123",
      text_vi: "Luồng chính của A0123 đã huỷ (đóng, không kẹt): /retry không chạy lại. Làm tiếp bằng /images A0123, /write A0123 hoặc /post A0123.",
      supported: true,
      known: true,
    });
  });
  it("a SKU that is not blocked is refused with its status", () => {
    expect(retry(row({ status: "content" }))).toEqual({ kind: "reply", command: "retry_not_blocked", arg: "A0123", current_status: "content", supported: true, known: true });
    expect(retry(row({ status: "images", image_round: 2 }))).toMatchObject({ command: "retry_not_blocked" });
  });
  it("blocked before the intake steps goes back to the intake", () => {
    for (const before of ["intake", "analyzing", "info_review"]) {
      expect(retry(row({ status: "blocked", status_before_block: before }))).toEqual({ kind: "intake", sku: "A0123", retry: true });
    }
    expect(retry(row({ status: "blocked", status_before_block: "", image_round: 0 }))).toMatchObject({ kind: "intake", retry: true });
  });
  it("blocked at the image steps restarts the current round (at least 1)", () => {
    expect(retry(row({ status: "blocked", status_before_block: "images_review", image_round: 2 }))).toEqual({ kind: "retry_images", sku: "A0123", start_round: 2 });
    expect(retry(row({ status: "blocked", status_before_block: "images", image_round: 0 }))).toMatchObject({ start_round: 1 });
    expect(retry(row({ status: "blocked", status_before_block: "", image_round: 3 }))).toMatchObject({ kind: "retry_images", start_round: 3 });
  });
  it("blocked at the content steps restarts content writing at the current content round (at least 1)", () => {
    expect(retry(row({ status: "blocked", status_before_block: "content", content_round: 2 }))).toEqual({ kind: "retry_content", sku: "A0123", start_round: 2 });
    expect(retry(row({ status: "blocked", status_before_block: "content_review", content_round: 3 }))).toEqual({ kind: "retry_content", sku: "A0123", start_round: 3 });
    expect(retry(row({ status: "blocked", status_before_block: "content", content_round: 0 }))).toMatchObject({ kind: "retry_content", start_round: 1 });
    expect(retry(row({ status: "blocked", status_before_block: "content_review", content_round: null }))).toMatchObject({ kind: "retry_content", start_round: 1 });
    expect(retry(row({ status: "blocked", status_before_block: "content", content_round: "2" }))).toMatchObject({ kind: "retry_content", start_round: 2 });
  });
  it("blocked at the Khmer translation restarts the translation (P4 Task 11)", () => {
    expect(retry(row({ status: "blocked", status_before_block: "translating", content_round: 2 }))).toEqual({ kind: "retry_translation", sku: "A0123" });
    expect(retry(row({ status: "translating", status_before_block: "" }))).toMatchObject({ kind: "reply", command: "retry_not_blocked", current_status: "translating" });
  });
  it("blocked at the posting steps goes back to that status so launch_runner continues from the failed step (P5)", () => {
    expect(retry(row({ status: "blocked", status_before_block: "scheduled" }))).toEqual({ kind: "retry_launch", sku: "A0123", restore_status: "scheduled" });
    expect(retry(row({ status: "blocked", status_before_block: "launching" }))).toEqual({ kind: "retry_launch", sku: "A0123", restore_status: "launching" });
    expect(retry(row({ status: "scheduled", status_before_block: "" }))).toMatchObject({ kind: "reply", command: "retry_not_blocked", current_status: "scheduled" });
  });
  it("blocked at a later step is not supported yet and names the step", () => {
    expect(retry(row({ status: "blocked", status_before_block: "waiting_video" }))).toEqual({ kind: "reply", command: "retry_unsupported", arg: "A0123", status_before_block: "waiting_video", supported: true, known: true });
    expect(retry(row({ status: "blocked", status_before_block: "video", image_round: 0 }))).toMatchObject({ status_before_block: "video" });
  });
});

describe("routeCommand: other commands", () => {
  it("/ping and /status are supported, known commands are flagged, unknown ones are not", () => {
    expect(routeCommand({ command: "ping", arg: "", sku_pattern: PATTERN })).toEqual({ kind: "reply", command: "ping", arg: "", supported: true, known: false }); // same as the old node: ping is not in the known list
    expect(routeCommand({ command: "status", arg: "A0123", sku_pattern: PATTERN })).toMatchObject({ supported: true, known: true });
  });
  it("/status SKU carries the task summary of the SKU (TSK-1, /logic/task-summary text)", () => {
    const tasks = [{ task_id: "A0123-images-01", sku: "A0123", type: "images", run_no: 1, status: "waiting", round: 2 }];
    expect(routeCommand({ command: "status", arg: "a0123", sku_pattern: PATTERN, sku_row: row({ status: "images_review" }), task_rows: tasks })).toEqual({
      kind: "reply",
      command: "status",
      arg: "a0123",
      text_vi: "Kết quả: 🧪 Đang test\nA0123: 1 task (1 chờ Bắp Đại Ca)\n• Bộ ảnh 01: chờ Bắp Đại Ca (vòng 2)",
      supported: true,
      known: true,
    });
    expect(routeCommand({ command: "status", arg: "A0123", sku_pattern: PATTERN, sku_row: row({ status: "launching" }) })).toMatchObject({ text_vi: "Kết quả: 🧪 Đang test\nA0123: chưa có task nào.\nLuồng chính: launching" });
    expect(routeCommand({ command: "status", arg: "A0123", sku_pattern: PATTERN, sku_row: null }).text_vi).toBeUndefined();
    expect(routeCommand({ command: "status", arg: "A0123 x", sku_pattern: PATTERN, sku_row: row() }).text_vi).toBeUndefined();
    expect(routeCommand({ command: "today", arg: "", sku_pattern: PATTERN })).toMatchObject({ supported: false, known: true });
    expect(routeCommand({ command: "zzz", arg: "", sku_pattern: PATTERN })).toMatchObject({ supported: false, known: false });
  });
});

describe("routeCommand /video (VID-1, P5 Task 4)", () => {
  const pattern = "^[A-Z][A-Z0-9]{2,15}$";
  it("starts video_watch for a well-formed SKU and answers the usage otherwise", () => {
    expect(routeCommand({ command: "video", arg: "gf393", sku_pattern: pattern })).toEqual({ kind: "video_watch", sku: "GF393" });
    expect(routeCommand({ command: "video", arg: "", sku_pattern: pattern })).toMatchObject({ kind: "reply", command: "video_bad" });
  });
});


describe("routeCommand: /prompt repeats the waiting approval's buttons (TSK-2)", () => {
  it("adds the keyboard of the newest waiting set 01 approval of the SKU, and nothing when none waits", () => {
    const approval_rows = [{ approval_id: "img00001", sku: "H0372", stage: "images", state: "waiting", created_at: "2026-12-02T10:00:00Z" }];
    const routed = routeCommand({ command: "prompt", arg: "h0372 2", sku_pattern: PATTERN, approval_rows });
    expect(routed).toMatchObject({ kind: "prompt", sku: "H0372", image_no: 2, approval_id: "img00001" });
    expect((routed.buttons as unknown[][]).flat()).toContainEqual({ text: "Duyệt", callback_data: "a:img00001:ok" });
    expect(routeCommand({ command: "prompt", arg: "H0372", sku_pattern: PATTERN, approval_rows: [{ ...approval_rows[0], state: "answered" }] })).toEqual({
      kind: "prompt",
      sku: "H0372",
      image_no: null,
    });
  });
});

describe("routeCommand: /prompt (IMG-4, amend 2026-12-02)", () => {
  it("sends the prompts of a set or of one image, and answers the usage otherwise", () => {
    expect(routeCommand({ command: "prompt", arg: "h0372", sku_pattern: PATTERN })).toEqual({ kind: "prompt", sku: "H0372", image_no: null });
    expect(routeCommand({ command: "prompt", arg: "H0372 3", sku_pattern: PATTERN })).toEqual({ kind: "prompt", sku: "H0372", image_no: 3 });
    expect(routeCommand({ command: "prompt", arg: "", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "prompt_bad" });
    expect(routeCommand({ command: "prompt", arg: "H0372 ba", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "prompt_bad" });
    expect(routeCommand({ command: "prompt", arg: "H0372 0", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "prompt_bad" });
  });
});

describe("routeCommand: /retry per task (TSK-1, amend 2026-12-02)", () => {
  const taskRow = (overrides: Record<string, unknown> = {}) => ({
    task_id: "A0123-images-02",
    sku: "A0123",
    type: "images",
    run_no: 2,
    status: "blocked",
    step: "images_review",
    round: 2,
    input: '{"set":2}',
    status_before_block: "waiting",
    ...overrides,
  });
  const retry = (arg: string, task_rows: Record<string, unknown>[] | null, sku_row: ReturnType<typeof row> | null = row({ status: "launching" })) =>
    routeCommand({ command: "retry", arg, sku_pattern: PATTERN, sku_row, task_rows });

  it("one blocked task is retried, whatever the legacy SKU status; image set 02 starts again at its round (IMG-3, Task 7)", () => {
    expect(retry("a0123", [taskRow()])).toEqual({
      kind: "retry_task",
      sku: "A0123",
      task_id: "A0123-images-02",
      type: "images",
      run_no: 2,
      step: "images_review",
      start_round: 2,
      status_before_block: "waiting",
      restore_status: "running",
      input: '{"set":2}',
      track: true,
      next: { kind: "retry_image_set", sku: "A0123", set: 2, task_id: "A0123-images-02", idea: "", start_round: 2 },
    });
  });
  it("the retried image set keeps the idea stored in the task input; a broken input loses only the idea", () => {
    expect(retry("A0123", [taskRow({ input: '{"set":2,"idea":"bãi biển"}' })])).toMatchObject({ next: { kind: "retry_image_set", set: 2, idea: "bãi biển", start_round: 2 } });
    expect(retry("A0123", [taskRow({ input: "{oops", round: 0 })])).toMatchObject({ track: true, next: { kind: "retry_image_set", set: 2, idea: "", start_round: 1 } });
    expect(retry("A0123", [taskRow({ input: '{"idea":5}' })])).toMatchObject({ next: { idea: "" } });
  });
  // Task 10 (changed from "a post run >= 02 is not retried yet"): /post exists now; launch_runner goes on with the run's slots.
  it("a post run >= 02 blocked while posting goes back to running; launch_runner posts its slots again", () => {
    expect(retry("A0123", [taskRow({ task_id: "A0123-post-02", type: "post", step: "scheduled", round: 0 })])).toEqual({
      kind: "retry_task",
      sku: "A0123",
      task_id: "A0123-post-02",
      type: "post",
      run_no: 2,
      step: "scheduled",
      start_round: null,
      status_before_block: "waiting",
      restore_status: "running",
      input: '{"set":2}',
      track: true,
      next: {
        kind: "reply",
        command: "retry_post_run",
        arg: "A0123",
        task_id: "A0123-post-02",
        step: "scheduled",
        text_vi: "🔄 Lượt đăng 02 của A0123 chạy lại từ bước scheduled: launch_runner (mỗi phút) đăng tiếp các ô giờ còn lại của lượt này.",
        supported: true,
        known: true,
      },
    });
  });
  it("run 01 is the default flow: /retry goes on through the legacy path of its step (TSK-1, Task 5)", () => {
    const first = (overrides: Record<string, unknown>) => [taskRow({ task_id: "A0123-images-01", run_no: 1, ...overrides })];
    expect(retry("A0123", first({ round: 3 }))).toMatchObject({ kind: "retry_task", track: true, start_round: 3, next: { kind: "retry_images", sku: "A0123", start_round: 3 } });
    expect(retry("A0123", first({ round: 0 }))).toMatchObject({ next: { kind: "retry_images", start_round: 1 } });
    const write = (step: string, round = 2) => first({ task_id: "A0123-write-01", type: "write", step, round });
    expect(retry("A0123", write("content_review"))).toMatchObject({ track: true, next: { kind: "retry_content", sku: "A0123", start_round: 2 } });
    expect(retry("A0123", write("content", 0))).toMatchObject({ next: { kind: "retry_content", start_round: 1 } });
    expect(retry("A0123", write("translating"))).toMatchObject({ track: true, next: { kind: "retry_translation", sku: "A0123" } });
    const post = (step: string) => first({ task_id: "A0123-post-01", type: "post", step, round: 0 });
    expect(retry("A0123", post("launching"))).toMatchObject({ track: true, start_round: null, next: { kind: "retry_launch", sku: "A0123", restore_status: "launching" } });
    expect(retry("A0123", post("scheduled"))).toMatchObject({ next: { kind: "retry_launch", restore_status: "scheduled" } });
    expect(retry("A0123", post("waiting_video"))).toMatchObject({ track: false, next: { kind: "reply", command: "retry_task_unsupported", step: "waiting_video" } });
  });
  it("a retried task that has to queue says so and starts nothing", () => {
    const rows = [taskRow({ task_id: "A0123-images-01", run_no: 1 }), taskRow({ task_id: "A0123-images-02", status: "running" })];
    expect(retry("A0123", rows)).toMatchObject({
      kind: "retry_task",
      restore_status: "queued",
      track: true,
      next: { kind: "reply", command: "retry_task_queued", arg: "A0123", task_id: "A0123-images-01", text_vi: "Bộ ảnh 01 của A0123 xếp hàng sau bộ ảnh đang chạy; sẽ chạy lại khi bộ ảnh đó xong." },
    });
  });
  it("a busy lane queues the retried task", () => {
    expect(retry("A0123", [taskRow(), taskRow({ task_id: "A0123-images-03", run_no: 3, status: "running" })])).toMatchObject({ kind: "retry_task", restore_status: "queued" });
  });
  it("several blocked tasks: asks which with the commands to type", () => {
    const result = retry("A0123", [taskRow(), taskRow({ task_id: "A0123-post-01", type: "post", run_no: 1 })]);
    expect(result).toMatchObject({ kind: "reply", command: "retry_choose", arg: "A0123", choices: ["/retry A0123 images", "/retry A0123 post"], supported: true, known: true });
    expect(result.text_vi).toBe("A0123 có 2 task đang kẹt. Gõ một trong các lệnh:\n/retry A0123 images\n/retry A0123 post");
  });
  it("/retry SKU <type> [NN] picks that task", () => {
    const rows = [taskRow(), taskRow({ task_id: "A0123-images-03", run_no: 3 }), taskRow({ task_id: "A0123-post-01", type: "post", run_no: 1 })];
    expect(retry("A0123 post", rows)).toMatchObject({ kind: "retry_task", task_id: "A0123-post-01", start_round: null });
    expect(retry("A0123 IMAGES", rows)).toMatchObject({ kind: "reply", command: "retry_choose", choices: ["/retry A0123 images 02", "/retry A0123 images 03"] });
    expect(retry("A0123 images 3", rows)).toMatchObject({ kind: "retry_task", task_id: "A0123-images-03" });
    expect(retry("A0123 images 03", rows)).toMatchObject({ kind: "retry_task", task_id: "A0123-images-03" });
  });
  it("a bad type, a bad run or extra words get a usage reply; ads is a type (P6)", () => {
    expect(retry("A0123 video", [])).toEqual({ kind: "reply", command: "retry_type_bad", arg: "A0123", type: "video", types: ["images", "write", "post", "ads"], supported: true, known: true });
    expect(retry("A0123 ads", [taskRow({ task_id: "A0123-ads-02", type: "ads", run_no: 2 })])).toMatchObject({ kind: "retry_task", task_id: "A0123-ads-02", start_round: null });
    expect(retry("A0123 images 0", [])).toMatchObject({ command: "retry_bad", arg: "A0123 images 0" });
    expect(retry("A0123 images x", [])).toMatchObject({ command: "retry_bad" });
    expect(retry("A0123 images 02 more", [])).toMatchObject({ command: "retry_bad" });
  });
  it("no blocked task falls back to the legacy retry of the SKU row", () => {
    const legacyBlocked = row({ status: "blocked", status_before_block: "content", content_round: 2 });
    expect(retry("A0123", [taskRow({ status: "done" })], legacyBlocked)).toEqual({ kind: "retry_content", sku: "A0123", start_round: 2 });
    expect(retry("A0123", null, legacyBlocked)).toEqual({ kind: "retry_content", sku: "A0123", start_round: 2 });
    expect(retry("A0123", [], row({ status: "content" }))).toMatchObject({ kind: "reply", command: "retry_not_blocked", current_status: "content" });
    expect(retry("A0123", [], null)).toMatchObject({ kind: "reply", command: "retry_missing" });
  });
  it("with a type, the legacy retry is used only when it retries that type", () => {
    const legacyBlocked = row({ status: "blocked", status_before_block: "content", content_round: 2 });
    expect(retry("A0123 write", [], legacyBlocked)).toEqual({ kind: "retry_content", sku: "A0123", start_round: 2 });
    expect(retry("A0123 post", [], row({ status: "blocked", status_before_block: "launching" }))).toMatchObject({ kind: "retry_launch" });
    expect(retry("A0123 images", [taskRow({ status: "waiting" })], legacyBlocked)).toEqual({
      kind: "reply",
      command: "retry_task_not_blocked",
      arg: "A0123",
      type: "images",
      run_no: null,
      current_status: "waiting",
      supported: true,
      known: true,
    });
    expect(retry("A0123 images 05", [taskRow()], legacyBlocked)).toMatchObject({ command: "retry_task_not_blocked", type: "images", run_no: 5, current_status: null });
    expect(retry("A0123 images", [], row({ status: "content" }))).toMatchObject({ command: "retry_not_blocked", current_status: "content" });
  });
});

describe("routeCommand: /images (IMG-3, amend 2026-12-02)", () => {
  it("starts a new image set for a SKU, with an optional idea", () => {
    expect(routeCommand({ command: "images", arg: "gf393", sku_pattern: PATTERN })).toEqual({ kind: "images", sku: "GF393", idea: "" });
    expect(routeCommand({ command: "images", arg: "GF393  bãi biển,  ánh hoàng hôn ", sku_pattern: PATTERN })).toEqual({ kind: "images", sku: "GF393", idea: "bãi biển, ánh hoàng hôn" });
    expect(routeCommand({ command: "images", arg: "", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "images_bad" });
    expect(routeCommand({ command: "images", arg: "x", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "images_bad" });
  });
});

describe("routeCommand: /write (TXT-3, Task 8)", () => {
  it("starts a new post for a SKU, with an optional idea; the idea itself is checked by /logic/post-start", () => {
    expect(routeCommand({ command: "write", arg: "gf393", sku_pattern: PATTERN })).toEqual({ kind: "write", sku: "GF393", idea: "" });
    expect(routeCommand({ command: "write", arg: "GF393  quà tặng,\n  ngày mưa ", sku_pattern: PATTERN })).toEqual({ kind: "write", sku: "GF393", idea: "quà tặng, ngày mưa" });
    expect(routeCommand({ command: "write", arg: "", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "write_bad", arg: "" });
    expect(routeCommand({ command: "write", arg: "x quà", sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "write_bad" });
  });
});

describe("routeCommand: /retry of a post NN >= 02 (TXT-3, Task 8)", () => {
  const writeRow = (overrides: Record<string, unknown> = {}) => ({
    task_id: "A0123-write-02",
    sku: "A0123",
    type: "write",
    run_no: 2,
    status: "blocked",
    step: "content_review",
    round: 2,
    input: '{"post":2,"idea":"quà tặng"}',
    status_before_block: "waiting",
    ...overrides,
  });
  const retry = (arg: string, task_rows: Record<string, unknown>[]) => routeCommand({ command: "retry", arg, sku_pattern: PATTERN, sku_row: row({ status: "launching" }), task_rows });

  it("a post blocked while writing restarts content_writing for post NN at the task's round, with its idea", () => {
    expect(retry("a0123 write 02", [writeRow()])).toMatchObject({
      kind: "retry_task",
      task_id: "A0123-write-02",
      type: "write",
      run_no: 2,
      step: "content_review",
      start_round: 2,
      restore_status: "running",
      track: true,
      next: { kind: "retry_post", sku: "A0123", post: 2, task_id: "A0123-write-02", idea: "quà tặng", start_round: 2 },
    });
    expect(retry("A0123", [writeRow({ step: "content", round: 0, input: "{oops" })])).toMatchObject({ next: { kind: "retry_post", post: 2, idea: "", start_round: 1 } });
  });

  it("a post blocked while translating runs khmer_translation for post NN again", () => {
    expect(retry("A0123 write", [writeRow({ step: "translating" })])).toMatchObject({
      track: true,
      next: { kind: "retry_post_translation", sku: "A0123", post: 2, task_id: "A0123-write-02" },
    });
  });

  it("a retried translation carries who wrote the post and its frame warnings, kept on the task input", () => {
    const input = '{"post":2,"idea":"quà tặng","post_source":"user","user_warnings":["Bài có 301 ký tự."]}';
    expect(retry("A0123 write", [writeRow({ step: "translating", input })])).toMatchObject({
      next: { kind: "retry_post_translation", post: 2, post_source: "user", user_warnings: ["Bài có 301 ký tự."] },
    });
    // A task without the keys (older rows, AI posts) stays an AI post without warnings.
    expect(retry("A0123 write", [writeRow({ step: "translating" })])).toMatchObject({ next: { post_source: "ai", user_warnings: [] } });
    expect(retry("A0123 write", [writeRow({ step: "translating", input: '{"post_source":"x","user_warnings":[1,"a"]}' })])).toMatchObject({ next: { post_source: "ai", user_warnings: ["a"] } });
  });

  it("post 01 keeps its legacy retry; a queued retry of post NN only says it waits", () => {
    expect(retry("A0123 write 01", [writeRow({ task_id: "A0123-write-01", run_no: 1 })])).toMatchObject({ next: { kind: "retry_content", sku: "A0123", start_round: 2 } });
    const busy = [writeRow(), writeRow({ task_id: "A0123-write-03", run_no: 3, status: "running" })];
    expect(retry("A0123 write 02", busy)).toMatchObject({ restore_status: "queued", track: true, next: { kind: "reply", command: "retry_task_queued" } });
  });
});

describe("routeCommand: /post (LCH-2, Task 10)", () => {
  it("posts on every fanpage of the SKU, or on one fanpage; the fanpage itself is checked by /logic/post-run-start", () => {
    expect(routeCommand({ command: "post", arg: "gf393", sku_pattern: PATTERN })).toEqual({ kind: "post", sku: "GF393", fanpage: null });
    expect(routeCommand({ command: "post", arg: " GF393   SteelMan ", sku_pattern: PATTERN })).toEqual({ kind: "post", sku: "GF393", fanpage: "steelman" });
  });
  it("a missing or bad SKU, or more than one fanpage, gets the usage reply", () => {
    for (const arg of ["", "x", "GF393 steelman koko"]) {
      expect(routeCommand({ command: "post", arg, sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "post_bad", arg });
    }
  });
});

describe("routeCommand: /ads (ADS-2, P6 Task 14)", () => {
  it("asks for the posted posts of the SKU; the posts themselves come from /logic/ads-choices", () => {
    expect(routeCommand({ command: "ads", arg: "gf393", sku_pattern: PATTERN })).toEqual({ kind: "ads", sku: "GF393" });
    expect(routeCommand({ command: "ads", arg: "  GF393 ", sku_pattern: PATTERN })).toEqual({ kind: "ads", sku: "GF393" });
  });
  it("a missing or bad SKU, or anything after the SKU, gets the usage reply", () => {
    for (const arg of ["", "x", "GF393 steelman"]) {
      expect(routeCommand({ command: "ads", arg, sku_pattern: PATTERN })).toMatchObject({ kind: "reply", command: "ads_bad", arg });
    }
  });
});

describe("routeCommand: /retry of a post run NN >= 02 (LCH-2, Task 10)", () => {
  const postRow = (overrides: Record<string, unknown> = {}) => ({
    task_id: "A0123-post-02",
    sku: "A0123",
    type: "post",
    run_no: 2,
    status: "blocked",
    step: "post_choice",
    round: 0,
    input: '{"post_run":2,"fanpages":"steelman"}',
    status_before_block: "waiting",
    ...overrides,
  });
  const retry = (arg: string, task_rows: Record<string, unknown>[]) => routeCommand({ command: "retry", arg, sku_pattern: PATTERN, sku_row: row({ status: "launching" }), task_rows });

  // track false: the row stays blocked until post_request writes it waiting again (a refusal there leaves it blocked, not running).
  it("blocked at the choice (expired buttons) asks the choices of the same run again, on the same fanpage", () => {
    expect(retry("A0123 post 02", [postRow()])).toMatchObject({
      kind: "retry_task",
      task_id: "A0123-post-02",
      restore_status: "running",
      track: false,
      next: { kind: "retry_post_run_ask", sku: "A0123", post_run: 2, task_id: "A0123-post-02", fanpage: "steelman" },
    });
    expect(retry("A0123 post", [postRow({ input: '{"post_run":2,"fanpages":"steelman,koko"}' })])).toMatchObject({ next: { kind: "retry_post_run_ask", fanpage: null } });
    expect(retry("A0123 post", [postRow({ step: "", input: "{oops" })])).toMatchObject({ next: { kind: "retry_post_run_ask", post_run: 2, fanpage: null } });
  });

  it("the choice is asked again even when another post run holds the lane (the run is queued after the choice)", () => {
    const busy = [postRow(), postRow({ task_id: "A0123-post-03", run_no: 3, status: "running", step: "scheduled" })];
    expect(retry("A0123 post 02", busy)).toMatchObject({ restore_status: "queued", track: false, next: { kind: "retry_post_run_ask", post_run: 2 } });
  });

  it("blocked while posting goes back to running (launch_runner goes on), or waits in the queue when the lane is busy", () => {
    expect(retry("A0123 post 02", [postRow({ step: "launching" })])).toMatchObject({ track: true, next: { kind: "reply", command: "retry_post_run", text_vi: expect.stringMatching(/launch_runner/) } });
    const busy = [postRow({ step: "launching" }), postRow({ task_id: "A0123-post-03", run_no: 3, status: "running", step: "scheduled" })];
    expect(retry("A0123 post 02", busy)).toMatchObject({ restore_status: "queued", track: true, next: { kind: "reply", command: "retry_task_queued" } });
  });

  it("post run 01 keeps the legacy retry of the default flow", () => {
    expect(retry("A0123 post 01", [postRow({ task_id: "A0123-post-01", run_no: 1, step: "launching" })])).toMatchObject({ next: { kind: "retry_launch", restore_status: "launching" } });
  });
});

describe("routeCommand: /retry of an ads task (ADS-1, P6 Task 5)", () => {
  // 2026-12-04: H0807 ads 01 blocked at step plan (age check, fixed by e7b21c7); its camp slot is still reserved, but
  // `/retry H0807 ads 01` answered "chưa hỗ trợ /retry tự động" because retryTaskNext had no branch for type ads.
  const adsRow = (overrides: Record<string, unknown> = {}) => ({
    task_id: "A0123-ads-01",
    sku: "A0123",
    type: "ads",
    run_no: 1,
    status: "blocked",
    step: "plan",
    round: 0,
    input: '{"fanpage":"homehub","post_run":1,"post_id":"","video":"video/A0123_01.mp4","camp_schedule":"now"}',
    status_before_block: "running",
    ...overrides,
  });
  const retry = (arg: string, task_rows: Record<string, unknown>[]) => routeCommand({ command: "retry", arg, sku_pattern: PATTERN, sku_row: row({ status: "scheduled" }), task_rows });

  it("a blocked ads task goes back to running, so launch_runner runs its reserved camp slot again", () => {
    for (const run of [1, 2]) {
      const task = adsRow({ task_id: `A0123-ads-0${run}`, run_no: run });
      expect(retry(`A0123 ads 0${run}`, [task])).toMatchObject({ kind: "retry_task", task_id: `A0123-ads-0${run}`, restore_status: "running", track: true });
      expect(retry(`A0123 ads 0${run}`, [task])).not.toMatchObject({ next: { command: "retry_task_unsupported" } });
    }
    expect(retry("A0123", [adsRow()])).toMatchObject({ kind: "retry_task", task_id: "A0123-ads-01", track: true });
  });
});

describe("routeCommand: /retry of a posting step needs a slot launch_runner will run", () => {
  const blocked = row({ status: "blocked", status_before_block: "scheduled" });
  const slot = (over: Record<string, unknown> = {}) => ({ sku: "A0123", fanpage: "homehub", state: "reserved", run_no: null, kind: null, ...over });
  const task = (over: Record<string, unknown> = {}) => ({ task_id: "A0123-post-01", sku: "A0123", type: "post", run_no: 1, status: "blocked", step: "scheduled", ...over });
  const retry = (slot_rows: Record<string, unknown>[], meta_dry_run: string, extra: Record<string, unknown> = {}) =>
    routeCommand({ command: "retry", arg: "A0123", sku_pattern: PATTERN, sku_row: blocked, task_rows: [], slot_rows, meta_dry_run, ...extra });

  it("a reserved slot, or a dry-run slot in a real run, is retried as before", () => {
    expect(retry([slot()], "true")).toMatchObject({ kind: "retry_launch" });
    expect(retry([slot({ state: "dry_run" })], "false")).toMatchObject({ kind: "retry_launch" });
  });

  it("a slot already dry-run while dry run is on (blank counts as on) is refused with the reason", () => {
    for (const flag of ["true", ""]) {
      const route = retry([slot({ state: "dry_run" })], flag);
      expect(route).toMatchObject({ kind: "reply", command: "retry_no_slot", arg: "A0123" });
      expect(route.text_vi).toMatch(/meta_dry_run = true/);
      expect(route.text_vi).toMatch(/\/post A0123/);
    }
  });

  it("no waiting slot of this SKU, kind and run is refused: used, released, another SKU, camp or run", () => {
    const others = [slot({ state: "used" }), slot({ state: "released" }), slot({ sku: "B0001" }), slot({ kind: "ads" }), slot({ run_no: 2 })];
    const route = retry(others, "false");
    expect(route).toMatchObject({ kind: "reply", command: "retry_no_slot" });
    expect(route.text_vi).not.toMatch(/meta_dry_run/);
  });

  it("a blocked post or camp task stays blocked when nothing waits for it", () => {
    const spent = [slot({ state: "dry_run" })];
    expect(retry(spent, "true", { task_rows: [task()] })).toMatchObject({ kind: "retry_task", track: false, next: { kind: "reply", command: "retry_no_slot" } });
    const run2 = task({ task_id: "A0123-post-02", run_no: 2, step: "launching" });
    expect(retry(spent, "true", { task_rows: [run2] })).toMatchObject({ track: false, next: { command: "retry_no_slot" } });
    expect(retry([slot({ run_no: 2 })], "true", { task_rows: [run2] })).toMatchObject({ track: true, next: { command: "retry_post_run" } });
    const camp = task({ task_id: "A0123-ads-01", type: "ads", step: "scheduled" });
    expect(retry([slot()], "true", { task_rows: [camp] })).toMatchObject({ track: false, next: { command: "retry_no_slot" } });
    expect(retry([slot({ kind: "ads", run_no: 1 })], "true", { task_rows: [camp] })).toMatchObject({ track: true, next: { command: "retry_ads_run" } });
  });

  it("without slot_rows (an older poller) the answer is unchanged", () => {
    expect(routeCommand({ command: "retry", arg: "A0123", sku_pattern: PATTERN, sku_row: blocked })).toMatchObject({ kind: "retry_launch" });
  });
});
