import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeWorkflow, toPushBody, validateWorkflowText, workflowFileName } from "../lib/workflows.mjs";

const httpNode = (parameters = {}) => ({
  id: "b1",
  name: "Call bridge",
  type: "n8n-nodes-base.httpRequest",
  typeVersion: 4,
  position: [200, 0],
  parameters: { url: "http://host.docker.internal:8790/health", ...parameters },
});

const workflow = (overrides = {}) => ({
  id: "abc123",
  name: "bridge_health_check",
  nodes: [
    { id: "a1", name: "Start", type: "n8n-nodes-base.manualTrigger", typeVersion: 1, position: [0, 0], parameters: {} },
    httpNode(),
  ],
  connections: { Start: { main: [[{ node: "Call bridge", type: "main", index: 0 }]] } },
  settings: { executionOrder: "v1" },
  ...overrides,
});

const errorsOf = (value, file = "bridge_health_check.json") =>
  validateWorkflowText(typeof value === "string" ? value : JSON.stringify(value), file);

const codes = (value, file) => errorsOf(value, file).map((error) => error.code);

describe("validateWorkflowText", () => {
  it("accepts a clean workflow", () => {
    assert.deepEqual(errorsOf(workflow()), []);
  });

  it("rejects broken JSON", () => {
    assert.deepEqual(codes("{ not json"), ["JSON_INVALID"]);
  });

  it("rejects a workflow without nodes or connections", () => {
    assert.ok(codes({ name: "x_y" }, "x_y.json").includes("STRUCTURE_INVALID"));
  });

  for (const name of ["Bridge Health", "bridgeHealth", "bridge-health", "kiểm_tra", "1_start", "_lead", ""]) {
    it(`rejects non snake_case name ${JSON.stringify(name)}`, () => {
      assert.ok(codes(workflow({ name }), `${name}.json`).includes("NAME_NOT_SNAKE_CASE"));
    });
  }

  it("rejects a file name that does not match the workflow name", () => {
    assert.ok(codes(workflow(), "other_name.json").includes("FILE_NAME_MISMATCH"));
  });

  it("rejects an Execute Command node", () => {
    const wf = workflow();
    wf.nodes.push({ id: "c1", name: "Run", type: "n8n-nodes-base.executeCommand", typeVersion: 1, position: [0, 0], parameters: { command: "dir" } });
    assert.ok(codes(wf).includes("FORBIDDEN_NODE"));
  });

  const tokens = {
    meta: `EAA${"B".repeat(40)}`,
    bearer: `Bearer ${"x".repeat(24)}`,
    telegram: `123456789:${"A".repeat(35)}`,
    google: `AIza${"c".repeat(35)}`,
    openaiStyle: `sk-${"d".repeat(32)}`,
    jwt: `eyJ${"e".repeat(20)}.eyJ${"f".repeat(20)}.${"g".repeat(20)}`,
  };
  for (const [kind, token] of Object.entries(tokens)) {
    it(`rejects a ${kind} token-like string anywhere`, () => {
      const wf = workflow();
      wf.nodes[1].parameters.body = `prefix ${token} suffix`;
      const errors = errorsOf(wf);
      assert.ok(errors.some((error) => error.code === "SECRET_LIKE_STRING"), JSON.stringify(errors));
      assert.ok(errors.every((error) => !error.message_vi.includes(token)), "message must not echo the secret");
    });
  }

  it("does not flag an expression that reads a value at runtime", () => {
    const wf = workflow();
    wf.nodes[1].parameters.headerParameters = { parameters: [{ name: "Authorization", value: "={{ 'Bearer ' + $json.token }}" }] };
    assert.deepEqual(errorsOf(wf), []);
  });

  for (const header of ["Authorization", "X-Bridge-Secret", "x-api-key", "api_key", "access_token", "password"]) {
    it(`rejects a literal ${header} value embedded in parameters`, () => {
      const wf = workflow();
      wf.nodes[1].parameters.headerParameters = { parameters: [{ name: header, value: "literal-value-123" }] };
      assert.ok(codes(wf).includes("EMBEDDED_CREDENTIAL"));
    });
  }

  it("allows an empty sensitive value and a credential reference", () => {
    const wf = workflow();
    wf.nodes[1].parameters.headerParameters = { parameters: [{ name: "X-Bridge-Secret", value: "" }] };
    wf.nodes[1].credentials = { httpHeaderAuth: { id: "7", name: "host_bridge_secret" } };
    assert.deepEqual(errorsOf(wf), []);
  });

  it("accepts a Code node with valid JS syntax", () => {
    const wf = workflow();
    wf.nodes.push({
      id: "c2",
      name: "Valid code",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [400, 0],
      parameters: { mode: "runOnceForAllItems", jsCode: "const x = 1;\nreturn [{ json: { x } }];" },
    });
    assert.deepEqual(errorsOf(wf), []);
  });

  it("rejects a Code node with broken JS syntax", () => {
    const wf = workflow();
    wf.nodes.push({
      id: "c3",
      name: "Broken code",
      type: "n8n-nodes-base.code",
      typeVersion: 2,
      position: [400, 0],
      parameters: { mode: "runOnceForAllItems", jsCode: "const re = new RegExp('^[A-Z]\n}" },
    });
    const errors = errorsOf(wf);
    assert.ok(errors.some((e) => e.code === "CODE_SYNTAX_INVALID"), JSON.stringify(errors));
    assert.ok(errors.some((e) => e.message_vi.includes("Broken code")), JSON.stringify(errors));
  });
});

describe("normalizeWorkflow", () => {
  it("keeps only stable fields in a fixed order", () => {
    const raw = {
      updatedAt: "2026-11-18T10:00:00.000Z",
      createdAt: "2026-11-18T09:00:00.000Z",
      versionId: "v-1",
      activeVersionId: "v-1",
      triggerCount: 0,
      active: false,
      isArchived: false,
      shared: [{ projectId: "p" }],
      tags: [],
      meta: { instanceId: "i" },
      pinData: { Start: [{ json: { customer: "real data" } }] },
      staticData: { lastId: 4 },
      ...workflow(),
    };
    const normalized = normalizeWorkflow(raw);
    assert.deepEqual(Object.keys(normalized), ["id", "name", "nodes", "connections", "settings"]);
    assert.equal(normalized.name, "bridge_health_check");
  });

  it("strips volatile node timestamps", () => {
    const raw = workflow();
    raw.nodes[0].createdAt = "x";
    raw.nodes[0].updatedAt = "y";
    const [node] = normalizeWorkflow(raw).nodes;
    assert.equal("createdAt" in node, false);
    assert.equal("updatedAt" in node, false);
  });
});

describe("toPushBody", () => {
  it("sends only writable fields", () => {
    assert.deepEqual(Object.keys(toPushBody(workflow())), ["name", "nodes", "connections", "settings"]);
  });
});

describe("workflowFileName", () => {
  it("uses the workflow name", () => {
    assert.equal(workflowFileName({ name: "error_handler" }), "error_handler.json");
  });

  it("refuses names that could escape the folder", () => {
    assert.throws(() => workflowFileName({ name: "../evil" }));
    assert.throws(() => workflowFileName({ name: "a\\b" }));
  });
});

describe("P3 workflow runtime regressions", () => {
  it("image_generation Inspect check approved executes without ReferenceError", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_generation.json", import.meta.url)), "utf8"));
    const node = wf.nodes.find((n) => n.name === "Inspect check approved");
    const fn = new Function("$", "$input", node.parameters.jsCode);
    const out = fn(
      () => ({ first: () => ({ json: { sku: "GF393" } }) }),
      { first: () => ({ json: { statusCode: 200, body: { ready: false, approved_names: ["image_1.jpg"] } } }) },
    );
    assert.deepEqual(out, [{ json: { ready: false, approved_names: ["image_1.jpg"] } }]);
  });

  it("telegram_poller /ping includes Gemini key pool counts and sets mode=each on batch ExecuteWorkflow nodes", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8"));
    const replyNode = wf.nodes.find((n) => n.name === "Build reply");
    const fn = new Function("$", "$input", replyNode.parameters.jsCode);
    const out = fn(
      (name) => {
        if (name === "Merge command route") return { item: { json: { command: "ping", chat_id: "123" } } };
        if (name === "Load settings") return { all: () => [{ json: { key: "timezone", value: "Asia/Phnom_Penh" } }] };
        return { all: () => [] };
      },
      { item: { json: { ok: true, version: "0.1.0", flow: { state: "idle", reason_vi: null }, gemini: { configured: 3, available: 2 } } } },
    );
    assert.match(out.json.text, /Khóa Gemini: 2\/3 sẵn sàng/);

    for (const name of ["Start sku intake", "Start image generation (retry)"]) {
      const execNode = wf.nodes.find((n) => n.name === name);
      assert.equal(execNode.parameters.mode, "each", `${name} must set mode=each`);
    }
  });
});

describe("error_handler alert throttle (poller spam)", () => {
  async function runAlert(messages, startMs, stepMs) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/error_handler.json", import.meta.url)), "utf8"));
    const node = wf.nodes.find((n) => n.name === "Build alert");
    const store = {};
    const realNow = Date.now;
    const notified = [];
    try {
      let t = startMs;
      for (const message of messages) {
        Date.now = () => t;
        const fn = new Function("$", "$getWorkflowStaticData", node.parameters.jsCode);
        const out = fn(
          (name) => {
            if (name === "Error Trigger") {
              return { first: () => ({ json: { workflow: { name: "telegram_poller" }, execution: { lastNodeExecuted: "Get updates", error: { message } } } }) };
            }
            if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "1" } }] };
            return { all: () => [] };
          },
          () => store,
        );
        notified.push(out[0].json.notify);
        t += stepMs;
      }
    } finally {
      Date.now = realNow;
    }
    return notified;
  }

  it("the same failing step with different wording alerts once inside the window", async () => {
    const out = await runAlert(["The connection was aborted, perhaps the server is offline", "Telegram từ chối yêu cầu (mã 502).", "The connection was aborted again"], 1_000_000, 10_000);
    assert.deepEqual(out, [true, false, false]);
  });

  it("an infrastructure step of the poller alerts at most once per hour", async () => {
    const out = await runAlert(["The connection was aborted", "The connection was aborted"], 1_000_000, 30 * 60_000);
    assert.deepEqual(out, [true, false]);
    const later = await runAlert(["The connection was aborted", "The connection was aborted"], 1_000_000, 61 * 60_000);
    assert.deepEqual(later, [true, true]);
  });
});

describe("image_generation approval prompt wording", () => {
  it("says what the percentage means and accepts plain-sentence feedback", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_generation.json", import.meta.url)), "utf8"));
    const node = wf.nodes.find((n) => n.name === "Build approval prompt");
    const fn = new Function("$", "$input", node.parameters.jsCode);
    const out = fn(
      () => ({}),
      {
        first: () => ({
          json: {
            sku: "GF393",
            round: 1,
            max_image_rounds: 3,
            images_per_set: 2,
            round_result: { scene_id: "s1", scores: { images: [{ image_no: 1, pass: true, issues: [], confidence: 0.75 }, { image_no: 2, pass: false, issues: ["thừa nút"], confidence: 0.6 }] } },
          },
        }),
      },
    );
    const { text } = out[0].json;
    assert.match(text, /Ảnh 1: ĐẠT · AI tự tin 75%/);
    assert.match(text, /Ảnh 2: CẦN XEM · AI tự tin 60% — thừa nút/);
    assert.match(text, /không phải % giống sản phẩm/);
    assert.match(text, /viết thường/);
  });
});

describe("error_handler alerts a SKU that is about to be blocked", () => {
  async function alertTwice(status) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/error_handler.json", import.meta.url)), "utf8"));
    const node = wf.nodes.find((n) => n.name === "Build alert");
    const store = {};
    const realNow = Date.now;
    const results = [];
    try {
      let t = 5_000_000;
      for (let i = 0; i < 2; i += 1) {
        Date.now = () => t;
        const fn = new Function("$", "$getWorkflowStaticData", node.parameters.jsCode);
        const out = fn(
          (name) => {
            if (name === "Error Trigger") {
              return { first: () => ({ json: { workflow: { name: "image_generation" }, execution: { lastNodeExecuted: "Call image_round", error: { message: "[sku=GF393] boom" } } } }) };
            }
            if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "1" } }] };
            return { all: () => [{ json: { sku: "GF393", status } }] };
          },
          () => store,
        );
        results.push(out[0].json);
        t += 60_000;
      }
    } finally {
      Date.now = realNow;
    }
    return results;
  }

  it("a retry that fails again on a SKU that is not blocked yet still sends the alert", async () => {
    const [first, second] = await alertTwice("images_review");
    assert.equal(first.notify, true);
    assert.equal(second.notify, true);
    assert.equal(second.block, true);
  });

  it("a SKU that is already blocked is throttled like any repeat", async () => {
    const [first, second] = await alertTwice("blocked");
    assert.equal(first.notify, true);
    assert.equal(second.notify, false);
  });
});

describe("telegram_poller command routing through host_bridge (LOGIC-1)", () => {
  async function loadPoller() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8"));
  }

  it("Route updates no longer holds command rules: a command item carries the row and the pattern to /logic/route-command", async () => {
    const wf = await loadPoller();
    const node = wf.nodes.find((n) => n.name === "Route updates");
    assert.doesNotMatch(node.parameters.jsCode, /retry_images|retry_unsupported|intake_exists|status_before_block/);
    const fn = new Function("$", "$input", node.parameters.jsCode);
    const out = fn(
      (name) => {
        if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }, { json: { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" } }] };
        if (name === "Load skus") return { all: () => [{ json: { sku: "A0123", status: "blocked", status_before_block: "images_review", image_round: 2 } }] };
        return { all: () => [] };
      },
      { first: () => ({ json: { updates: [{ update_id: 5, message: { chat: { id: 7 }, text: "/retry a0123" } }] } }) },
    );
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].json, {
      update_id: 5,
      next_offset: 6,
      kind: "command",
      chat_id: "7",
      command: "retry",
      arg: "a0123",
      sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
      sku_row: { sku: "A0123", status: "blocked", status_before_block: "images_review", image_round: 2 },
    });
  });

  it("Merge command route puts the answer back, and turns a failed call into a plain reply", async () => {
    const wf = await loadPoller();
    const node = wf.nodes.find((n) => n.name === "Merge command route");
    assert.equal(node.parameters.mode, "runOnceForEachItem");
    const src = { update_id: 5, next_offset: 6, chat_id: "7", command: "retry", arg: "A0123" };
    const run = (res) => new Function("$", "$input", node.parameters.jsCode)(() => ({ item: { json: src } }), { item: { json: res } });
    const ok = run({ statusCode: 200, body: { item: { kind: "retry_images", sku: "A0123", start_round: 2 } } });
    assert.deepEqual(ok.json, { update_id: 5, next_offset: 6, chat_id: "7", kind: "retry_images", sku: "A0123", start_round: 2 });
    const failed = run({ statusCode: 502, body: null });
    assert.equal(failed.json.kind, "reply");
    assert.equal(failed.json.known, false);
  });
});

describe("image_generation round rules come from host_bridge (LOGIC-1)", () => {
  async function node(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_generation.json", import.meta.url)), "utf8"));
    return { wf, node: wf.nodes.find((n) => n.name === name) };
  }

  it("no round counting or settings limits are left in the Code nodes", async () => {
    for (const name of ["Check rounds left (fb)", "Check rounds left (redo)", "Init round loop state", "Validate input and settings"]) {
      const { node: n } = await node(name);
      assert.doesNotMatch(n.parameters.jsCode, /\.round \+ 1|round < |posInt|Math\.min\(Math\.floor|full redo of all shots/, name);
    }
  });

  it("Check rounds left (fb) takes the next round from the /logic/next-round answer and the write result from the write node", async () => {
    const { wf, node: n } = await node("Check rounds left (fb)");
    assert.ok(wf.nodes.some((x) => x.name === "Next round (fb)"));
    const ap = { sku: "GF393", round: 1, sku_pattern: "p", chat_id: "1", images_per_set: 6, max_image_rounds: 3, quick_reply_images: 6 };
    const out = new Function("$", "$input", n.parameters.jsCode)(
      (name) => ({ first: () => ({ json: name === "Write fb feedback.json" ? { statusCode: 200 } : { ap, items: [{ image_no: 3, note: "x" }], redo: [3] } }) }),
      { first: () => ({ json: { statusCode: 200, body: { has_more: true, next: { round: 2, redo_images: [3], feedback_text: "Ảnh 3: x" } } } }) },
    );
    assert.equal(out[0].json.has_more, true);
    assert.deepEqual(out[0].json.next_round_state, { sku: "GF393", sku_pattern: "p", chat_id: "1", images_per_set: 6, max_image_rounds: 3, quick_reply_images: 6, round: 2, redo_images: [3], feedback_text: "Ảnh 3: x" });
  });

  it("a failed /logic/next-round call stops with the SKU tag instead of guessing", async () => {
    const { node: n } = await node("Check rounds left (redo)");
    const ap = { sku: "GF393", round: 3, sku_pattern: "p", chat_id: "1", images_per_set: 6, max_image_rounds: 3, quick_reply_images: 6 };
    const run = () =>
      new Function("$", "$input", n.parameters.jsCode)(
        (name) => ({ first: () => ({ json: name === "Write redo feedback.json" ? { statusCode: 200 } : { ap, all_nums: [1, 2, 3, 4, 5, 6] } }) }),
        { first: () => ({ json: { statusCode: 502, body: null } }) },
      );
    assert.throws(run, /\[sku=GF393\].*\/logic\/next-round/);
  });

  it("Validate input and settings stops on an invalid setting with the host_bridge message", async () => {
    const { node: n } = await node("Validate input and settings");
    const run = () =>
      new Function("$", "$input", n.parameters.jsCode)(
        (name) => {
          if (name === "When called") return { first: () => ({ json: { sku: "gf393" } }) };
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "1" } }] };
          return { all: () => [{ json: { sku: "GF393", image_round: 1 } }] };
        },
        { first: () => ({ json: { statusCode: 200, body: { ok: false, error: { message_vi: 'settings.max_image_rounds không hợp lệ: "x".', action_vi: "Sửa lại." } } } }) },
      );
    assert.throws(run, /\[sku=GF393\] settings\.max_image_rounds không hợp lệ/);
  });
});

describe("image_round context rules come from host_bridge (LOGIC-1)", () => {
  async function node(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_round.json", import.meta.url)), "utf8"));
    return { wf, node: wf.nodes.find((n) => n.name === name) };
  }

  it("Build round context keeps no brief filter, recent-scene window or scene normalisation", async () => {
    const { node: n } = await node("Build round context");
    assert.doesNotMatch(n.parameters.jsCode, /ALLOWED_BRIEF_KEYS|recent_scene_window|sameCatSkus|fragileList|parseJsonArr/);
    assert.ok(n.parameters.jsCode.split("\n").length < 60);
  });

  it("Build round context uses the /logic/round-context answer and carries prev_script through", async () => {
    const { wf, node: n } = await node("Build round context");
    assert.ok(wf.nodes.some((x) => x.name === "Resolve round context"));
    const cfg = { sku: "A0123", round: 2, keep: [], images_per_set: 6, sku_pattern: "p", sku_row: {} };
    const rc = { category: "bag", reference_files: ["r.jpg"], sanitized_brief: { name: "x" }, fragile_details_text: "không có", recent_scene_ids: ["s9"], pick_scenes_body: { category: "bag", n: 5 } };
    const out = new Function("$", "$input", n.parameters.jsCode)(
      (name) => {
        if (name === "Validate input and config") return { first: () => ({ json: cfg }) };
        if (name === "Read brief") return { first: () => ({ json: { statusCode: 200, body: { content: { x: 1 } } } }) };
        return { all: () => [{ json: { scene_id: "s1" } }] };
      },
      { first: () => ({ json: { statusCode: 200, body: { ok: true, context: rc, carry: { prev_script: { scene_id: "old" } } } } }) },
    );
    assert.deepEqual(out[0].json.prev_script, { scene_id: "old" });
    assert.deepEqual(out[0].json.recent_scene_ids, ["s9"]);
    assert.deepEqual(out[0].json.pick_scenes_body, rc.pick_scenes_body);
    assert.equal(out[0].json.raw_scenes.length, 1);
  });

  it("a rejected context stops with the SKU tag and the host_bridge message", async () => {
    const { node: n } = await node("Build round context");
    const run = () =>
      new Function("$", "$input", n.parameters.jsCode)(
        (name) => {
          if (name === "Validate input and config") return { first: () => ({ json: { sku: "A0123" } }) };
          return { first: () => ({ json: { statusCode: 200, body: { content: {} } } }), all: () => [] };
        },
        { first: () => ({ json: { statusCode: 200, body: { ok: false, error: { message_vi: "Thiếu reference_files.", action_vi: "Xác nhận lại." } } } }) },
      );
    assert.throws(run, /\[sku=A0123\] Thiếu reference_files\. Xác nhận lại\./);
  });

  it("Collect round images reads the file order from /logic/match-round-files", async () => {
    const { node: n } = await node("Collect round images");
    assert.doesNotMatch(n.parameters.jsCode, /RegExp|keptFiles|18000000/);
    const out = new Function("$", "$input", n.parameters.jsCode)(
      () => ({ first: () => ({ json: { sku: "A0123", round: 1, sku_pattern: "p" } }) }),
      { first: () => ({ json: { statusCode: 200, body: { ok: true, ordered_round_files: ["a"], all_image_paths: ["r", "a"], max_total_bytes: 123 } } }) },
    );
    assert.deepEqual(out[0].json.read_images_body, { sku: "A0123", paths: ["r", "a"], max_total_bytes: 123, sku_pattern: "p" });
  });
});

describe("input and config checks come from host_bridge (LOGIC-1)", () => {
  async function node(file, name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${file}.json`, import.meta.url)), "utf8"));
    return { wf, node: wf.nodes.find((n) => n.name === name) };
  }

  it("Check input and SOP keeps no CSV splitting, pattern test or settings rules", async () => {
    const { wf, node: n } = await node("sku_intake", "Check input and SOP");
    assert.ok(wf.nodes.some((x) => x.name === "Check intake input"));
    assert.doesNotMatch(n.parameters.jsCode, /split\(','\)|RegExp|csvLines|startsWith\('_'\)/);
    const out = new Function("$", "$input", n.parameters.jsCode)(
      () => ({ first: () => ({ json: { text: "PROMPT" } }) }),
      { first: () => ({ json: { statusCode: 200, body: { ok: true, config: { sku: "GM300", is_retry: false } } } }) },
    );
    assert.deepEqual(out[0].json, { sku: "GM300", is_retry: false, prompt_template: "PROMPT" });
  });

  it("a SKU refusal from host_bridge is thrown as is, so the untagged message cannot block a row", async () => {
    const { node: n } = await node("sku_intake", "Check input and SOP");
    const run = () =>
      new Function("$", "$input", n.parameters.jsCode)(() => ({ first: () => ({ json: { text: "P" } }) }), {
        first: () => ({ json: { statusCode: 200, body: { ok: false, error: { message_vi: "SKU GM300 đã có trong bảng skus, không nhập lại." } } } }),
      });
    assert.throws(run, (error) => error.message === "SKU GM300 đã có trong bảng skus, không nhập lại.");
  });

  it("Validate input and config takes its config from /logic/check-round-input and still reads the SOP files", async () => {
    const { wf, node: n } = await node("image_round", "Validate input and config");
    assert.ok(wf.nodes.some((x) => x.name === "Check round input"));
    assert.doesNotMatch(n.parameters.jsCode, /flow_mode|numOr|posInt|uniqueRedo|18000000/);
    const out = new Function("$", "$input", n.parameters.jsCode)(
      (name) => {
        if (name === "When called") return { first: () => ({ json: { sku: "a0123" } }) };
        if (name === "Load skus") return { all: () => [{ json: { sku: "A0123", category: "bag" } }] };
        return { first: () => ({ json: { statusCode: 200, body: { text: "T:" + name } } }) };
      },
      { first: () => ({ json: { statusCode: 200, body: { ok: true, config: { sku: "A0123", round: 1 } } } }) },
    );
    assert.equal(out[0].json.round, 1);
    assert.equal(out[0].json.image_rules, "T:Read image rules");
    assert.deepEqual(out[0].json.sku_row, { sku: "A0123", category: "bag" });
  });
});

describe("Flow polling decisions come from host_bridge (LOGIC-1)", () => {
  async function loadNode() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_round.json", import.meta.url)), "utf8"));
    return { wf, node: wf.nodes.find((n) => n.name === "Check Flow status") };
  }
  const poll = { statusCode: 200, body: { status: "running" } };
  const run = (node, decision) =>
    new Function("$", "$input", node.parameters.jsCode)(
      (name) => (name === "Poll Flow job" ? { last: () => ({ json: poll }) } : { first: () => ({ json: { sku: "A0123", job_id: "j1" } }) }),
      { first: () => ({ json: decision }) },
    );

  it("keeps no polling limit or status handling; the poll node sits before it", async () => {
    const { wf, node } = await loadNode();
    assert.ok(wf.nodes.some((n) => n.name === "Decide Flow poll"));
    assert.doesNotMatch(node.parameters.jsCode, /MAX_POLLS|FLOW_SHOTS_FAILED|manifest|queued/);
  });

  it("passes a wait or finished decision on, without the ok flag", async () => {
    const { node } = await loadNode();
    assert.deepEqual(run(node, { statusCode: 200, body: { ok: true, done: false, status: "running", poll_count: 4 } })[0].json, { done: false, status: "running", poll_count: 4 });
    assert.deepEqual(run(node, { statusCode: 200, body: { ok: true, done: true, status: "completed", poll_count: 5, generated_by_shot: { 1: "a.jpg" } } })[0].json.generated_by_shot, { 1: "a.jpg" });
  });

  it("an error decision is thrown with the SKU tag and the JSON the error handler reads", async () => {
    const { node } = await loadNode();
    const error = { code: "FLOW_SHOTS_FAILED", message_vi: "S2: lỗi", action_vi: "/retry A0123" };
    assert.throws(() => run(node, { statusCode: 200, body: { ok: false, error } }), (e) => e.message === "[sku=A0123] " + JSON.stringify(error));
    assert.throws(() => run(node, { statusCode: 502, body: null }), /\[sku=A0123\].*flow-poll-decision/);
  });
});

describe("sku_intake reads Gemini answers through host_bridge (LOGIC-1)", () => {
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/sku_intake.json", import.meta.url)), "utf8"));
  }
  const ctx = { sku: "GM300", chat_id: "1", vision_model: "m", product_info: {}, source_files: [], categories: [], started_ms: Date.now() };

  it("Parse Gemini nodes keep no JSON or thinking-part handling and are fed by /logic/parse-ai-reply", async () => {
    const wf = await load();
    for (const [name, call] of [["Parse Gemini (try 1)", "Parse AI reply (try 1)"], ["Parse Gemini (try 2)", "Parse AI reply (try 2)"]]) {
      const node = wf.nodes.find((n) => n.name === name);
      assert.doesNotMatch(node.parameters.jsCode, /JSON\.parse|\.thought\b|throwRelayGeminiError|candidates/);
      assert.ok(wf.nodes.some((n) => n.name === call));
    }
  });

  it("a parsed payload goes on as ai_payload; a reply error is thrown with the SKU tag and its JSON", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Parse Gemini (try 1)");
    const run = (decision) =>
      new Function("$", "$input", node.parameters.jsCode)(() => ({ first: () => ({ json: ctx }) }), { first: () => ({ json: decision }) });
    const usage = { key_index: 1, pool: null, prompt_tokens: 1, candidate_tokens: 2, thought_tokens: 0, total_tokens: 3 };
    assert.deepEqual(run({ statusCode: 200, body: { ok: true, payload: { name: "x" }, finish_reason: "STOP", usage } })[0].json.ai_payload, { name: "x" });
    const error = { code: "GEMINI_KEYS_EXHAUSTED", message_vi: "Hết khóa.", action_vi: "Thêm khóa." };
    assert.throws(() => run({ statusCode: 200, body: { ok: false, error } }), (e) => e.message === "[sku=GM300] " + JSON.stringify(error));
  });

  it("the retry prompt is built by /logic/build-retry-prompt", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Build retry Gemini request");
    assert.ok(wf.nodes.some((n) => n.name === "Build retry prompt"));
    assert.doesNotMatch(node.parameters.jsCode, /errLines|Lần trả lời trước/);
    const out = new Function("$", "$input", node.parameters.jsCode)(
      () => ({ first: () => ({ json: { sku: "GM300", prompt_base: "B", image_parts: [{ inline: 1 }], response_schema: { type: "object" } } }) }),
      { first: () => ({ json: { statusCode: 200, body: { prompt: "RETRY" } } }) },
    );
    assert.equal(out[0].json.gemini_body.contents[0].parts[0].text, "RETRY");
    assert.equal(out[0].json.gemini_body.contents[0].parts.length, 2);
  });
});

describe("image_round reads Gemini answers and writes retry prompts through host_bridge (LOGIC-1)", () => {
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_round.json", import.meta.url)), "utf8"));
  }

  it("the four Parse Gemini nodes are small and fed by /logic/parse-ai-reply", async () => {
    const wf = await load();
    for (const name of ["Parse Gemini script (try 1)", "Parse Gemini script (try 2)", "Parse Gemini scores (try 1)", "Parse Gemini scores (try 2)"]) {
      const node = wf.nodes.find((n) => n.name === name);
      assert.doesNotMatch(node.parameters.jsCode, /JSON\.parse|\.thought\b|throwRelayGeminiError|candidates/, name);
      assert.ok(node.parameters.jsCode.split("\n").length < 30, name); // was 66 lines each
      assert.ok(wf.nodes.some((n) => n.name === "Parse AI reply" + name.slice("Parse Gemini".length)), name);
    }
  });

  it("an empty answer reaches the schema check as a null payload with its finish reason (the retry tells the model why)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Parse Gemini script (try 1)");
    const ctx = { sku: "A0123", text_model: "m", flow_mode: "agent", images_per_set: 6, shots_to_make: [1], candidate_scene_ids: ["s1"], started_ms: Date.now() };
    const usage = { key_index: 1, pool: null, prompt_tokens: 0, candidate_tokens: 0, thought_tokens: 0, total_tokens: 0 };
    const out = new Function("$", "$input", node.parameters.jsCode)(() => ({ first: () => ({ json: ctx }) }), {
      first: () => ({ json: { statusCode: 200, body: { ok: true, payload: null, finish_reason: "MAX_TOKENS", usage } } }),
    });
    assert.equal(out[0].json.ai_payload, null);
    assert.equal(out[0].json.finish_reason, "MAX_TOKENS");
  });

  it("the retry builders take the prompt from /logic/build-retry-prompt and send the previous finish reason only for an empty answer", async () => {
    const wf = await load();
    for (const [name, call] of [["Build retry Gemini script", "Build retry script prompt"], ["Build retry Gemini scores", "Build retry scores prompt"]]) {
      const node = wf.nodes.find((n) => n.name === name);
      assert.doesNotMatch(node.parameters.jsCode, /errLines|Lần trả lời trước|Lần chấm điểm trước/, name);
      const request = wf.nodes.find((n) => n.name === call);
      assert.match(request.parameters.jsonBody, /previous_finish_reason: .*ai_payload === null/);
    }
    const scoreNode = wf.nodes.find((n) => n.name === "Build retry Gemini scores");
    const out = new Function("$", "$input", scoreNode.parameters.jsCode)(
      () => ({ first: () => ({ json: { sku: "A0123", vision_model: "m", images_per_set: 6, image_parts: [{ i: 1 }], response_schema: {} } }) }),
      { first: () => ({ json: { statusCode: 200, body: { prompt: "RETRY" } } }) },
    );
    assert.equal(out[0].json.gemini_body.contents[0].parts[0].text, "RETRY");
  });
});
