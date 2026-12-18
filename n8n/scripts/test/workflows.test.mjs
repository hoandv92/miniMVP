import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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

/** TGL-3: telegram_poller's Route updates reads the one update host_bridge posted to the "Telegram update" webhook. */
const forwardedUpdate = (update) => ({ first: () => ({ json: { headers: {}, body: update } }) });
/** Route updates no longer reads its input items (the data table loads): any use of $input is a mistake. */
const noInput = {
  first: () => {
    throw new Error("Route updates must read the update from the Telegram update webhook");
  },
  all: () => {
    throw new Error("Route updates must read the update from the Telegram update webhook");
  },
};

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

  // Task 12: a host_bridge call that is safe to repeat retries a dropped connection; a call with side effects never does.
  const RETRY = { retryOnFail: true, maxTries: 3, waitBetweenTries: 1500 };
  const withCall = (url, flags = {}) => {
    const wf = workflow();
    Object.assign(wf.nodes[1], { parameters: { url } }, flags);
    return wf;
  };
  for (const route of ["/logic/validate-ai", "/files/read-json", "/files/read-sop", "/files/list-videos", "/files/image-prompts", "/files/check-approved", "/files/check-video", "/files/clean-watermarks"]) {
    it(`requires the retry flags on safe route ${route}`, () => {
      const url = `http://host.docker.internal:8790${route}`;
      assert.ok(codes(withCall(url)).includes("RETRY_MISSING"), route);
      assert.ok(codes(withCall(url, { retryOnFail: true, maxTries: 5, waitBetweenTries: 1500 })).includes("RETRY_MISSING"), `${route} wrong maxTries`);
      assert.deepEqual(errorsOf(withCall(url, RETRY)), [], route);
    });
  }
  for (const url of [
    "http://host.docker.internal:8790/flow/jobs",
    "http://host.docker.internal:8790/telegram/send-message",
    "http://host.docker.internal:8790/gemini/generate",
    "http://host.docker.internal:8790/files/write-json",
    "http://host.docker.internal:8790/health",
    "=https://graph.facebook.com/v27.0/{{ $json.page_id }}/videos",
    "={{ $json.resume_url }}",
  ]) {
    it(`refuses the retry flags on ${url}`, () => {
      assert.deepEqual(errorsOf(withCall(url)), [], url);
      assert.ok(codes(withCall(url, RETRY)).includes("RETRY_UNSAFE"), url);
    });
  }

  // TGL-3, TGL-9 (ADR 0014): the inbox webhook is internal and must ask for the bridge secret; the poller no longer polls on a schedule.
  const webhookNode = (extra = {}) => ({
    id: "w1",
    name: "Telegram update",
    type: "n8n-nodes-base.webhook",
    typeVersion: 2,
    position: [0, 0],
    parameters: { httpMethod: "POST", path: "telegram-update", authentication: "headerAuth", responseMode: "responseNode" },
    credentials: { httpHeaderAuth: { id: "cred1", name: "host_bridge_secret" } },
    ...extra,
  });
  const scheduleNode = () => ({ id: "s1", name: "Every 10 seconds", type: "n8n-nodes-base.scheduleTrigger", typeVersion: 1, position: [0, 0], parameters: {} });
  const withNodes = (name, ...nodes) => workflow({ name, nodes });

  it("accepts a webhook with header auth on the bridge secret credential", () => {
    assert.deepEqual(errorsOf(withNodes("telegram_poller", webhookNode()), "telegram_poller.json"), []);
  });
  it("rejects a webhook without header auth", () => {
    const node = webhookNode();
    node.parameters.authentication = "none";
    assert.ok(codes(withNodes("telegram_poller", node), "telegram_poller.json").includes("WEBHOOK_AUTH_MISSING"));
  });
  it("rejects a webhook that has no credential or another credential", () => {
    const bare = webhookNode();
    delete bare.credentials;
    assert.ok(codes(withNodes("telegram_poller", bare), "telegram_poller.json").includes("WEBHOOK_AUTH_MISSING"));
    const other = webhookNode({ credentials: { httpHeaderAuth: { id: "x", name: "something_else" } } });
    assert.ok(codes(withNodes("telegram_poller", other), "telegram_poller.json").includes("WEBHOOK_AUTH_MISSING"));
  });
  it("rejects a schedule trigger in telegram_poller", () => {
    assert.ok(codes(withNodes("telegram_poller", scheduleNode(), webhookNode()), "telegram_poller.json").includes("TELEGRAM_POLL_SCHEDULE"));
  });
  it("allows a schedule trigger in another workflow", () => {
    assert.deepEqual(errorsOf(withNodes("approval_watchdog", scheduleNode()), "approval_watchdog.json"), []);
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
    const ap = {
      sku: "GF393",
      round: 1,
      max_image_rounds: 3,
      images_per_set: 2,
      round_result: { scene_id: "s1", scores: { images: [{ image_no: 1, pass: true, issues: [], confidence: 0.75 }, { image_no: 2, pass: false, issues: ["thừa nút"], confidence: 0.6 }] } },
    };
    const build = (noteVi) =>
      fn(
        (name) => {
          assert.equal(name, "Approval loop state");
          return { first: () => ({ json: ap }) };
        },
        { first: () => ({ json: { statusCode: 200, body: { note_vi: noteVi } } }) },
      )[0].json.text;
    const text = build(null);
    // IMG-4 (amend 2026-12-02): the host_bridge round note is shown under the title; "Ảnh 1: …" is in the help line.
    assert.match(build("⏳ Đã 4 vòng."), /Duyệt ảnh vòng 1\/3\n⏳ Đã 4 vòng\./);
    assert.match(text, /"Ảnh 1: thừa logo"/);
    assert.deepEqual(wf.connections["Approval loop state"].main[0].map((t) => t.node), ["Image sizes"]);
    assert.deepEqual(wf.connections["Image sizes"].main[0].map((t) => t.node), ["Round note"]);
    assert.deepEqual(wf.connections["Round note"].main[0].map((t) => t.node), ["Build approval prompt"]);
    assert.match(wf.nodes.find((n) => n.name === "Round note").parameters.url, /\/logic\/round-note$/);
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

describe("error_handler releases the launch_lock of a launch_runner run that died (P5 inspect)", () => {
  const NOW_MS = Date.parse("2026-11-28T00:10:00+07:00");
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/error_handler.json", import.meta.url)), "utf8"));
  }
  async function alert({ workflow = "launch_runner", executionId = "1201", lock, message = "Execution timed out" }) {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Build alert");
    const realNow = Date.now;
    Date.now = () => NOW_MS;
    try {
      const execution = { lastNodeExecuted: "Send chunk", error: { message } };
      if (executionId !== null) execution.id = executionId;
      const settings = [{ json: { key: "telegram_chat_id", value: "1" } }];
      if (lock !== undefined) settings.push({ json: { key: "launch_lock", value: lock } });
      const out = new Function("$", "$getWorkflowStaticData", node.parameters.jsCode)(
        (name) => {
          if (name === "Error Trigger") return { first: () => ({ json: { workflow: { id: "x", name: workflow }, execution } }) };
          if (name === "Load settings") return { all: () => settings };
          return { all: () => [] };
        },
        () => ({}),
      );
      return out[0].json;
    } finally {
      Date.now = realNow;
    }
  }
  const LIVE = "2026-11-28T01:00:00+07:00";
  const PAST = "2026-11-28T00:00:00+07:00";

  it("releases a lock that belongs to the failed launch_runner execution, and passes the exact value read", async () => {
    const out = await alert({ lock: `1201|${LIVE}` });
    assert.equal(out.release_lock, true);
    assert.equal(out.lock_value, `1201|${LIVE}`);
    assert.equal(out.notify, true);
  });

  it("releases an expired lock of any owner, never a live lock of another run, an empty lock or a lock without an owner match", async () => {
    assert.equal((await alert({ lock: `999|${PAST}` })).release_lock, true);
    assert.equal((await alert({ lock: `999|${LIVE}` })).release_lock, false);
    assert.equal((await alert({ lock: "" })).release_lock, false);
    assert.equal((await alert({})).release_lock, false);
    assert.equal((await alert({ executionId: null, lock: `1201|${LIVE}` })).release_lock, false);
    assert.equal((await alert({ lock: "garbage" })).release_lock, false);
  });

  it("never releases for another workflow, meta_page_post included (launch_runner is still running and releases it itself)", async () => {
    assert.equal((await alert({ workflow: "meta_page_post", lock: `1201|${LIVE}` })).release_lock, false);
    assert.equal((await alert({ workflow: "image_generation", lock: `1201|${PAST}` })).release_lock, false);
  });

  it("clears the lock only if it still holds the value read (compare and set); alert and block branches are unchanged", async () => {
    const wf = await load();
    const targets = (name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
    // Task 7: a fourth branch blocks the task named by a [task=...] tag instead of the SKU.
    assert.deepEqual(targets("Build alert"), [["Should notify", "Should block", "Should release lock", "Should block task"]]);
    assert.deepEqual(targets("Should notify"), [["Send alert"]]);
    assert.deepEqual(targets("Should block"), [["Block SKU"]]);
    assert.deepEqual(targets("Should release lock"), [["Release launch lock"]]);
    const gate = wf.nodes.find((n) => n.name === "Should release lock");
    assert.equal(gate.parameters.conditions.conditions[0].leftValue, "={{ $json.release_lock }}");
    const release = wf.nodes.find((n) => n.name === "Release launch lock");
    assert.equal(release.type, "n8n-nodes-base.dataTable");
    assert.equal(release.parameters.operation, "update");
    assert.equal(release.parameters.dataTableId.value, "ypqrUvm6vQ2RuXtF");
    assert.equal(release.parameters.matchType, "allConditions");
    assert.deepEqual(release.parameters.filters.conditions, [
      { keyName: "key", condition: "eq", keyValue: "launch_lock" },
      { keyName: "value", condition: "eq", keyValue: "={{ $json.lock_value }}" },
    ]);
    assert.deepEqual(release.parameters.columns.value, { value: "" });
    assert.equal(wf.id, "y6By28m847mwyJwJ");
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
        if (name === "Telegram update") return forwardedUpdate({ update_id: 5, message: { chat: { id: 7 }, text: "/retry a0123" } });
        return { all: () => [] };
      },
      noInput,
    );
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].json, {
      update_id: 5,
      kind: "command",
      chat_id: "7",
      command: "retry",
      arg: "a0123",
      sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
      sku_row: { sku: "A0123", status: "blocked", status_before_block: "images_review", image_round: 2 },
      task_rows: [],
    });
  });

  it("a video (or a video file) becomes a video item for /telegram/save-video; the reply shows host_bridge's message (VID-1)", async () => {
    const wf = await loadPoller();
    const node = wf.nodes.find((n) => n.name === "Route updates");
    const fn = new Function("$", "$input", node.parameters.jsCode);
    const settings = { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }, { json: { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" } }] };
    const run = (message) =>
      fn((name) => (name === "Load settings" ? settings : name === "Telegram update" ? forwardedUpdate({ update_id: 9, message: { chat: { id: 7 }, ...message } }) : { all: () => [] }), noInput);
    const video = run({ caption: "GF393", video: { file_id: "F1", file_name: "a.mp4", mime_type: "video/mp4", file_size: 10 } });
    assert.deepEqual(video[0].json, { update_id: 9, kind: "video", chat_id: "7", caption: "GF393", file_id: "F1", file_name: "a.mp4", mime_type: "video/mp4", file_size: 10, sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" });
    const asFile = run({ caption: "GF393", document: { file_id: "F2", file_name: "b.mov", mime_type: "video/quicktime", file_size: 5 } });
    assert.equal(asFile[0].json.kind, "video");
    const photo = run({ caption: "GF393", document: { file_id: "F3", file_name: "c.pdf", mime_type: "application/pdf" } });
    assert.equal(photo[0].json.kind, "noop");

    const reply = wf.nodes.find((n) => n.name === "Build video reply");
    const answer = (res) => new Function("$", "$input", reply.parameters.jsCode)(() => ({ item: { json: { chat_id: "7" } } }), { item: { json: res } }).json;
    assert.deepEqual(answer({ statusCode: 200, body: { ok: true, message_vi: "Đã lưu <video>" } }), { chat_id: "7", text: "Đã lưu &lt;video&gt;" });
    assert.match(answer({ statusCode: 503, body: { error: { message_vi: "Chưa có token", action_vi: "Điền token" } } }).text, /^Không lưu được video: Chưa có token Điền token$/);
    const routeKind = wf.nodes.find((n) => n.name === "Route kind");
    const outputs = routeKind.parameters.rules.values.map((r) => r.outputKey);
    const videoIndex = outputs.indexOf("video");
    assert.equal(wf.connections["Route kind"].main[videoIndex][0].node, "Save telegram video");
    assert.deepEqual(wf.connections["Route kind"].main.at(-1), [], "a noop answered the webhook before Route kind and ends there");
  });

  it("Merge command route puts the answer back, and turns a failed call into a plain reply", async () => {
    const wf = await loadPoller();
    const node = wf.nodes.find((n) => n.name === "Merge command route");
    assert.equal(node.parameters.mode, "runOnceForEachItem");
    const src = { update_id: 5, chat_id: "7", command: "retry", arg: "A0123" };
    const run = (res) => new Function("$", "$input", node.parameters.jsCode)(() => ({ item: { json: src } }), { item: { json: res } });
    const ok = run({ statusCode: 200, body: { item: { kind: "retry_images", sku: "A0123", start_round: 2 } } });
    assert.deepEqual(ok.json, { update_id: 5, chat_id: "7", kind: "retry_images", sku: "A0123", start_round: 2 });
    const failed = run({ statusCode: 502, body: null });
    assert.equal(failed.json.kind, "reply");
    assert.equal(failed.json.known, false);
  });
});

describe("telegram_poller takes one update from host_bridge through the internal webhook (TGL-3, TGL-5, TGL-9)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const RESPOND = "n8n-nodes-base.respondToWebhook";
  const EARLY_RESPOND = "Respond (received)";
  const APPROVAL_RESPOND = "Respond (approval written)";
  const APPROVAL_KINDS = ["callback", "text_answer"];
  const rowsOf = (rows) => ({ all: () => rows.map((json) => ({ json })) });
  const route = (wf, update, { settings = [{ key: "telegram_chat_id", value: "7" }], approvals = [], skus = [] } = {}) =>
    new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
      (name) => {
        if (name === "Telegram update") return forwardedUpdate(update);
        if (name === "Load settings") return rowsOf(settings);
        if (name === "Load approvals") return rowsOf(approvals);
        if (name === "Load skus") return rowsOf(skus);
        return { all: () => [] };
      },
      noInput,
    ).map((i) => i.json);
  /** Merge callback route run on one /logic/route-callback answer for the callback_raw item `src` (runOnceForEachItem). */
  const mergeCallback = (wf, src, res) =>
    new Function("$", "$input", nodeOf(wf, "Merge callback route").parameters.jsCode)(
      (name) => {
        assert.equal(name, "Route updates");
        return { item: { json: src } };
      },
      { item: { json: res } },
    ).json;
  const reach = (wf, starts) => {
    const seen = new Set();
    const queue = [...starts];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    return seen;
  };
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
  const RESUME = "http://n8n:5678/webhook-waiting/5?signature=s";
  const LOCAL_RESUME = "http://localhost:5678/webhook-waiting/5?signature=s";
  const raw = { update_id: 3, kind: "callback_raw", chat_id: "7", query: { id: "q3", data: "a:img1:ok", message: { message_id: 9, text: "t" } }, approvals: [], skus: [], sku_pattern: PATTERN };
  const answered = (item) => ({ statusCode: 200, body: { item } });
  /**
   * Every possible run of ONE item from `name` (an If or Switch sends the item to one output, chosen in `fixed` or tried in
   * turn; one output runs all its targets): the number of Respond to Webhook executions of each run.
   */
  const respondRuns = (wf, name, fixed) => {
    const node = nodeOf(wf, name);
    const outs = wf.connections[name]?.main ?? [];
    const width =
      node.type === "n8n-nodes-base.if"
        ? 2
        : node.type === "n8n-nodes-base.switch"
          ? node.parameters.rules.values.length + (node.parameters.options?.fallbackOutput === "extra" ? 1 : 0)
          : 1;
    const choices = name in fixed ? [fixed[name]] : Array.from({ length: width }, (_, i) => i);
    const runOutput = (list) => list.reduce((runs, t) => runs.flatMap((a) => respondRuns(wf, t.node, fixed).map((b) => a + b)), [0]);
    const self = node.type === RESPOND ? 1 : 0;
    return choices.flatMap((i) => runOutput(outs[i] ?? [])).map((count) => count + self);
  };

  it("starts from a POST webhook on telegram-update that asks for the bridge secret and answers through a Respond node", async () => {
    const wf = await load("telegram_poller");
    const triggers = wf.nodes.filter((n) => /Trigger$/.test(n.type) || n.type === "n8n-nodes-base.webhook");
    assert.deepEqual(triggers.map((n) => n.name), ["Telegram update"]);
    const hook = nodeOf(wf, "Telegram update");
    assert.equal(hook.type, "n8n-nodes-base.webhook");
    assert.deepEqual(
      [hook.parameters.httpMethod, hook.parameters.path, hook.parameters.authentication, hook.parameters.responseMode],
      ["POST", "telegram-update", "headerAuth", "responseNode"],
    );
    assert.equal(hook.credentials.httpHeaderAuth.name, "host_bridge_secret");
    assert.equal(hook.credentials.httpHeaderAuth.id, nodeOf(wf, "Route command").credentials.httpHeaderAuth.id, "the credential the host_bridge calls already use");
    assert.match(hook.webhookId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, "a fixed webhookId keeps the path stable");
    // The table loads still run first (Task 10 trims them), once each.
    assert.deepEqual(targets(wf, "Telegram update"), [["Load settings"]]);
    assert.deepEqual(targets(wf, "Load settings"), [["Load skus"]]);
    assert.deepEqual(targets(wf, "Load skus"), [["Load approvals"]]);
    assert.deepEqual(targets(wf, "Load approvals"), [["Load slots"]]);
    assert.deepEqual(targets(wf, "Load slots"), [["Load tasks"]]);
    // MNU (Task 10): a menu update goes through POST /logic/menu-route before Route updates (telegram-menu.test.mjs).
    assert.deepEqual(targets(wf, "Load tasks"), [["Menu request"]]);
    assert.deepEqual(targets(wf, "Menu update?"), [["Menu route"], ["Route updates"]]);
    assert.deepEqual(targets(wf, "Menu route"), [["Route updates"]]);
  });

  it("no longer polls: no schedule, no getUpdates relay, no offset; the file is valid and its graph consistent", async () => {
    const wf = await load("telegram_poller");
    assert.equal(wf.nodes.some((n) => n.type === "n8n-nodes-base.scheduleTrigger"), false);
    for (const name of ["Every 10 seconds", "Get updates", "All processed", "Next offset", "Save offset"]) {
      assert.equal(wf.nodes.some((n) => n.name === name), false, name);
      assert.equal(name in wf.connections, false, name);
    }
    const text = JSON.stringify(wf);
    assert.doesNotMatch(text, /telegram_offset|next_offset|\/telegram\/get-updates/);
    const names = new Set(wf.nodes.map((n) => n.name));
    assert.equal(names.size, wf.nodes.length, "node names are unique");
    assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, "node ids are unique");
    assert.deepEqual(Object.keys(wf.connections).filter((name) => !names.has(name)), [], "every connection starts at a node");
    const ends = Object.values(wf.connections).flatMap((c) => c.main.flat());
    assert.deepEqual(ends.filter((t) => !names.has(t.node)).map((t) => t.node), [], "every connection ends at a node");
    assert.deepEqual(validateWorkflowText(text, "telegram_poller.json"), []);
  });

  it("lets the longest branch finish (video save 120 s), keeps no successful execution and reports errors to error_handler", async () => {
    const wf = await load("telegram_poller");
    const videoSeconds = nodeOf(wf, "Save telegram video").parameters.options.timeout / 1000;
    assert.equal(videoSeconds, 120);
    assert.ok(wf.settings.executionTimeout >= videoSeconds + 30, `executionTimeout ${wf.settings.executionTimeout} s`);
    assert.equal(wf.settings.saveDataSuccessExecution, "none");
    assert.equal(wf.settings.errorWorkflow, (await load("error_handler")).id);
  });

  it("Route updates shapes the one forwarded update; a foreign chat or an empty body is a noop", async () => {
    const wf = await load("telegram_poller");
    assert.match(nodeOf(wf, "Route updates").parameters.jsCode, /\$\('Telegram update'\)\.first\(\)\.json\.body/);
    assert.deepEqual(route(wf, { update_id: 5, message: { chat: { id: 7 }, text: "/ping" } }), [
      { update_id: 5, kind: "command", chat_id: "7", command: "ping", arg: "", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", sku_row: null, task_rows: [] },
    ]);
    assert.deepEqual(route(wf, { update_id: 6, message: { chat: { id: 8 }, text: "/ping" } }), [{ update_id: 6, kind: "noop" }]);
    assert.deepEqual(route(wf, { update_id: 7, message: { chat: { id: 7 }, text: "/ping" } }, { settings: [] }), [{ update_id: 7, kind: "noop" }], "no telegram_chat_id: nothing is allowed");
    for (const body of [undefined, null, "", [], { update_id: 8 }]) {
      assert.deepEqual(route(wf, body).map((i) => i.kind), ["noop"], JSON.stringify(body));
    }
  });

  it("a button press becomes one callback_raw item with only the pressed approval row, as loaded (TGL-5, TGL-6)", async () => {
    const wf = await load("telegram_poller");
    const row = { approval_id: "img1", sku: "H0372", stage: "images", state: "waiting", resume_url: RESUME };
    const other = { approval_id: "img2", sku: "H0372", stage: "images_set_02", state: "waiting", resume_url: RESUME };
    const keyboard = { inline_keyboard: [[{ text: "Duyệt", callback_data: "a:img1:ok" }, { text: "Docs", url: "https://example.com" }]] };
    const press = (update_id, data = "a:img1:ok") => ({ update_id, callback_query: { id: `q${update_id}`, data, from: { id: 1 }, message: { chat: { id: 7 }, message_id: 9, text: "t", reply_markup: keyboard } } });
    const skus = [{ sku: "H0372", status: "images_review" }, { sku: "" }];
    assert.deepEqual(route(wf, press(3), { approvals: [row, other], skus }), [
      {
        update_id: 3,
        kind: "callback_raw",
        chat_id: "7",
        query: { id: "q3", data: "a:img1:ok", message: { message_id: 9, text: "t", reply_markup: keyboard } },
        approvals: [row],
        skus: [skus[0]],
        sku_pattern: PATTERN,
      },
    ]);
    // The second press reaches n8n only after the webhook answered, i.e. after Mark answered (button) wrote the row; it carries
    // that state to /logic/route-callback, which answers stale "Đã xử lý" (host_bridge/test/telegram-callback.test.ts, TGL-5).
    assert.equal(nodeOf(wf, "Mark answered (button)").parameters.columns.value.state, "={{ $json.error ? 'resume_failed' : 'answered' }}");
    for (const state of ["answered", "resume_failed"]) {
      assert.deepEqual(route(wf, press(4), { approvals: [{ ...row, state }] })[0].approvals, [{ ...row, state }], state);
    }
    // A button that is not a:<approval_id>:<choice>, or whose approval is gone, sends no row (host_bridge: "Nút không hợp lệ", "Không tìm thấy lượt duyệt").
    assert.deepEqual(route(wf, press(5, "junk"), { approvals: [row] })[0].approvals, []);
    assert.deepEqual(route(wf, press(6, "a:gone1:ok"), { approvals: [row] })[0].approvals, []);
    // A foreign chat never reaches host_bridge.
    assert.deepEqual(route(wf, { update_id: 7, callback_query: { id: "q", data: "a:img1:ok", message: { chat: { id: 8 } } } }, { approvals: [row] }), [{ update_id: 7, kind: "noop" }]);
    // TGL-6: no callback decision is left in the Code node.
    assert.doesNotMatch(nodeOf(wf, "Route updates").parameters.jsCode, /NEEDS_TEXT|editedText|keyboardOf|answer_text|cancelok|cancelno|STATE_EXPIRED|PROMPT_CHOICE|Đã xử lý|confirm_text|new_state/);
  });

  it("only a callback_raw item goes through Route callback and Merge callback route; everything else goes straight to Approval update?", async () => {
    const wf = await load("telegram_poller");
    // MNU-10: a pressed menu message loses its keyboard first (Menu pressed?), then every item reaches Is callback?.
    assert.deepEqual(targets(wf, "Route updates"), [["Keyboard back?"]]);
    assert.deepEqual(targets(wf, "Menu pressed?"), [["Remove keyboard (menu)"], ["Is callback?"]]);
    assert.deepEqual(targets(wf, "After menu press"), [["Is callback?"]]);
    assert.deepEqual(targets(wf, "Is callback?"), [["Route callback"], ["Approval update?"]]);
    assert.deepEqual(targets(wf, "Route callback"), [["Merge callback route"]]);
    assert.deepEqual(targets(wf, "Merge callback route"), [["Approval update?"]]);
    const condition = nodeOf(wf, "Is callback?").parameters.conditions.conditions;
    assert.deepEqual(condition.map((c) => [c.leftValue, c.operator.operation, c.rightValue]), [["={{ $json.kind }}", "equals", "callback_raw"]]);

    const http = nodeOf(wf, "Route callback");
    assert.equal(http.type, "n8n-nodes-base.httpRequest");
    assert.equal(http.parameters.method, "POST");
    assert.equal(http.parameters.url, "http://host.docker.internal:8790/logic/route-callback");
    assert.deepEqual(http.credentials, nodeOf(wf, "Route command").credentials, "host_bridge_secret, as the other /logic calls");
    assert.deepEqual([http.retryOnFail, http.maxTries, http.waitBetweenTries], [true, 3, 1500], "a pure /logic route is safe to call again");
    assert.equal(http.parameters.options.timeout, 8000);
    assert.deepEqual(http.parameters.options.response, { response: { fullResponse: true, neverError: true } });
    const body = JSON.parse(new Function("$json", `return (${http.parameters.jsonBody.slice(3, -2)});`)(raw));
    const { kind, ...rest } = raw;
    assert.equal(kind, "callback_raw");
    assert.deepEqual(body, rest, "the raw item without kind is the request body of docs/contracts/host_bridge_api.md");

    const merge = nodeOf(wf, "Merge callback route");
    assert.equal(merge.type, "n8n-nodes-base.code");
    assert.equal(merge.parameters.mode, "runOnceForEachItem", "one answer per item keeps the pairing exact");
    assert.match(merge.parameters.jsCode, /\$\('Route updates'\)\.item\.json/);
  });

  it("Merge callback route turns each /logic/route-callback answer into the item the callback branches read", async () => {
    const wf = await load("telegram_poller");
    const merge = (item) => mergeCallback(wf, raw, answered(item));
    const base = { update_id: 3, chat_id: "7" };
    const resume = { action: "resume", callback_query_id: "q3", approval_id: "img1", choice: "ok", resume_url: LOCAL_RESUME, chat_id: "7", message_id: 9, edited_text: "t\n\n<i>Đã chọn: Duyệt</i>", question: "", new_state: "answered" };
    assert.deepEqual(merge(resume), { ...base, ...resume, kind: "callback" });
    const ask = { ...resume, action: "ask", choice: "fb", question: "Gõ góp ý theo từng ảnh, ví dụ:\n2,4: tay méo; 4: sai màu nắp", new_state: "awaiting_text:fb:3" };
    assert.deepEqual(merge(ask), { ...base, ...ask, kind: "callback" });
    const common = { callback_query_id: "q3", approval_id: "img1", chat_id: "7", message_id: 9 };
    const cancelAsk = { action: "cancel_ask", ...common, confirm_text: "Chắc chắn huỷ bộ ảnh 01 của H0372?", confirm_ok: "a:img1:cancelok", confirm_no: "a:img1:cancelno" };
    assert.deepEqual(merge(cancelAsk), { ...base, ...cancelAsk, kind: "callback" });
    const cancelBack = { action: "cancel_back", ...common, edited_text: "t\n\n<i>Đã chọn: Quay lại (lượt duyệt vẫn chờ)</i>" };
    assert.deepEqual(merge(cancelBack), { ...base, ...cancelBack, kind: "callback" });
    const cancel = { action: "cancel", ...common, sku: "H0372", stage: "images", resume_url: LOCAL_RESUME, sku_row: { sku: "H0372", status: "images_review" }, sku_pattern: PATTERN };
    assert.deepEqual(merge(cancel), { ...base, ...cancel, kind: "callback" });
    // TGL-4: a refusal keeps host_bridge's reason; chat_id comes from the update so Send stale notice can tell it.
    const stale = { action: "stale", callback_query_id: "q3", notice_text: "Đã xử lý" };
    assert.deepEqual(merge(stale), { ...base, ...stale, kind: "callback" });
    // The prompt button is not an approval update: kind prompt answers the webhook at once and goes to Prompt from button?.
    const prompt = { action: "prompt", sku: "H0372", image_no: null, set: 2, chat_id: "7", callback_query_id: "q3", buttons: [[{ text: "Duyệt", callback_data: "a:img1:ok" }]] };
    assert.deepEqual(merge(prompt), { ...base, ...prompt, kind: "prompt" });
  });

  it("a failed /logic/route-callback becomes a stale notice (nothing was written, the button can be pressed again)", async () => {
    const wf = await load("telegram_poller");
    const run = (res) => mergeCallback(wf, raw, res);
    for (const res of [{ statusCode: 502, body: null }, { error: { message: "timeout" } }, { statusCode: 200, body: {} }, { statusCode: 200, body: { item: { sku: "x" } } }]) {
      const out = run(res);
      assert.deepEqual([out.kind, out.action, out.update_id, out.chat_id, out.callback_query_id], ["callback", "stale", 3, "7", "q3"], JSON.stringify(res));
      assert.match(out.notice_text, /^⚠️ Chưa xử lý được nút vừa bấm: host_bridge không trả lời đúng \(HTTP (502|ERR|200)\)\nBấm lại nút sau ít phút\.$/);
    }
    const refused = run({ statusCode: 400, body: { error: { message_vi: "Thân yêu cầu sai dạng (query.id: <x>)." } } });
    assert.equal(refused.notice_text, "⚠️ Chưa xử lý được nút vừa bấm: Thân yêu cầu sai dạng (query.id: &lt;x&gt;).\nBấm lại nút sau ít phút.");
  });

  it("host_bridge answered the button: no Answer callback / Answer prompt button; the callback branch reads Merge callback route", async () => {
    const wf = await load("telegram_poller");
    for (const name of ["Answer callback", "Answer prompt button"]) {
      assert.equal(wf.nodes.some((n) => n.name === name), false, name);
      assert.equal(name in wf.connections, false, name);
    }
    assert.equal(wf.nodes.some((n) => n.type === "n8n-nodes-base.telegram" && n.parameters.operation === "answerQuery"), false, "no answerCallbackQuery left in n8n");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("callback")], ["Callback action"]);
    assert.deepEqual(targets(wf, "Prompt from button?"), [["Get prompts"], ["Get prompts"]]);
    for (const rule of nodeOf(wf, "Callback action").parameters.rules.values) {
      assert.equal(rule.conditions.conditions[0].leftValue, "={{ $json.action }}", rule.outputKey);
    }
    // Every node after Callback action reads the merged item, never Route updates (the raw item has no callback fields).
    const callbackNodes = [...reach(wf, ["Callback action"])];
    const others = new Set(targets(wf, "Route kind").flatMap((out, i) => (i === keys.indexOf("callback") ? [] : [...reach(wf, out)])));
    // KQT (Task 8): /cancel … confirm of a task with an open review enters the same Huỷ hẳn branch at Approval cancel plan
    // (Cancel approval command gives it the fields of Merge callback route); its replies go to the chat (Send reply).
    const HUY_HAN = ["Approval cancel plan", "Cancel outcome", "Cancel planned?", "Track cancelled task", "Main flow stops?", "Stop SKU main flow", "Close cancel confirm", "Resume cancelled approval", "Mark answered (cancel)", "Cancel done from command?", "Cancel failed from command?", "Close cancel confirm (failed)", "Cancel reply (command)", "Send reply"];
    assert.deepEqual(
      callbackNodes.filter((name) => others.has(name)).sort(),
      [APPROVAL_RESPOND, ...HUY_HAN].sort(),
      "the callback branch shares only the webhook answer and the Huỷ hẳn branch",
    );
    for (const name of callbackNodes) {
      assert.doesNotMatch(JSON.stringify(nodeOf(wf, name).parameters), /\$\('Route updates'\)/, name);
    }
    const readers = callbackNodes.filter((name) => JSON.stringify(nodeOf(wf, name).parameters).includes("$('Merge callback route').item.json"));
    for (const name of ["Remove keyboard (resume)", "Resume approval", "Mark answered (button)", "Remove keyboard (ask)", "Ask for text", "Mark awaiting text", "Ask cancel confirm", "Close cancel confirm (back)", "Cancel outcome"]) {
      assert.ok(readers.includes(name), name);
    }
    // Approval cancel plan reads its input item: the press (through Callback action) or the typed /cancel (Cancel approval command).
    assert.equal(nodeOf(wf, "Approval cancel plan").parameters.jsonBody, "={{ JSON.stringify({ sku: $json.sku, stage: $json.stage, sku_row: $json.sku_row, sku_pattern: $json.sku_pattern }) }}");
    assert.equal(nodeOf(wf, "Mark awaiting text").parameters.columns.value.state, "={{ $('Merge callback route').item.json.new_state }}");
    assert.equal(nodeOf(wf, "Resume approval").parameters.url, "={{ $('Merge callback route').item.json.resume_url }}");
    // The text-answer branch is not a callback: it still reads Route updates.
    assert.match(JSON.stringify(nodeOf(wf, "Resume approval (text)").parameters), /\$\('Route updates'\)\.item\.json/);
  });

  it("a stale press is told as a short message, then the webhook is answered (TGL-4)", async () => {
    const wf = await load("telegram_poller");
    const actions = nodeOf(wf, "Callback action").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(targets(wf, "Callback action")[actions.indexOf("stale")], ["Send stale notice"]);
    assert.deepEqual(targets(wf, "Send stale notice"), [[APPROVAL_RESPOND]]);
    const notice = nodeOf(wf, "Send stale notice");
    assert.equal(notice.type, "n8n-nodes-base.telegram");
    assert.deepEqual([notice.parameters.chatId, notice.parameters.text], ["={{ $json.chat_id }}", "={{ $json.notice_text }}"]);
    assert.deepEqual(notice.parameters.additionalFields, nodeOf(wf, "Send retry notice").parameters.additionalFields);
    assert.equal(notice.parameters.additionalFields.appendAttribution, false);
    assert.deepEqual(notice.credentials, { telegramApi: { name: "telegram_bot" } });
    assert.equal(notice.onError, "continueRegularOutput", "a Telegram error still answers the webhook");
    assert.equal(notice.parameters.operation ?? "sendMessage", "sendMessage");
  });

  it("both Respond nodes answer { ok: true, telegram_chat_id } from settings (null when unset)", async () => {
    const wf = await load("telegram_poller");
    const responds = wf.nodes.filter((n) => n.type === RESPOND);
    assert.deepEqual(responds.map((n) => n.name).sort(), [APPROVAL_RESPOND, EARLY_RESPOND].sort());
    for (const node of responds) {
      assert.equal(node.parameters.respondWith, "json", node.name);
      const body = (rows) => JSON.parse(new Function("$", `return (${node.parameters.responseBody.slice(3, -2)});`)(() => rowsOf(rows)));
      assert.deepEqual(body([{ key: "timezone", value: "x" }, { key: "telegram_chat_id", value: " 7 " }]), { ok: true, telegram_chat_id: "7" }, node.name);
      assert.deepEqual(body([]), { ok: true, telegram_chat_id: null }, node.name);
      assert.deepEqual(body([{ key: "telegram_chat_id", value: "" }]), { ok: true, telegram_chat_id: null }, node.name);
    }
  });

  it("approval updates answer after the approvals row is written; every other update answers before its work starts", async () => {
    const wf = await load("telegram_poller");
    const left = nodeOf(wf, "Approval update?").parameters.conditions.conditions[0].leftValue;
    const isApproval = (kind) => new Function("$json", `return (${left.slice(3, -2)});`)({ kind });
    for (const kind of APPROVAL_KINDS) assert.equal(isApproval(kind), true, kind);
    for (const kind of ["command", "video", "prompt", "noop", "reply"]) assert.equal(isApproval(kind), false, kind);
    // callback_raw never reaches Approval update?: Merge callback route turns it into callback or prompt first.
    assert.deepEqual(targets(wf, "Is callback?")[1], ["Approval update?"]);
    assert.deepEqual(targets(wf, "Merge callback route"), [["Approval update?"]]);
    assert.deepEqual(targets(wf, "Approval update?"), [["Is command"], [EARLY_RESPOND]]);
    assert.deepEqual(targets(wf, EARLY_RESPOND), [["Is command"]]);
    for (const name of ["Mark answered (button)", "Mark awaiting text", "Mark answered (text)", "Mark answered (cancel)"]) {
      // KQT (Task 8): a typed /cancel … confirm shares Mark answered (cancel); it was answered before the command ran, so only
      // the press answers here and the command replies in the chat.
      const answers = name === "Mark answered (cancel)" ? targets(wf, "Cancel done from command?")[1] : targets(wf, name)[0];
      if (name === "Mark answered (cancel)") assert.deepEqual(targets(wf, name), [["Cancel done from command?"]]);
      assert.deepEqual(answers, [APPROVAL_RESPOND], name);
      assert.equal(nodeOf(wf, name).alwaysOutputData, true, `${name}: an update that changes no row still answers the webhook`);
    }
    // Short callback branches that write no approvals row answer at their end.
    const actions = nodeOf(wf, "Callback action").parameters.rules.values.map((r) => r.outputKey);
    const out = targets(wf, "Callback action");
    assert.equal(out.length, actions.length + 1, "one output per action plus the fallback");
    assert.deepEqual(out[actions.indexOf("stale")], ["Send stale notice"]);
    assert.deepEqual(out[actions.length], [APPROVAL_RESPOND], "an unknown action still answers");
    for (const name of ["Send stale notice", "Ask cancel confirm", "Close cancel confirm (back)", "Close cancel confirm (failed)"]) {
      assert.deepEqual(targets(wf, name), [[APPROVAL_RESPOND]], name);
    }
    assert.deepEqual(targets(wf, APPROVAL_RESPOND), []);
  });

  it("every run of one update answers the webhook exactly once, and only approval kinds answer after Route kind", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.equal(targets(wf, "Route kind").length, keys.length + 1);
    for (let index = 0; index <= keys.length; index += 1) {
      const kind = keys[index] ?? "noop";
      const approval = APPROVAL_KINDS.includes(kind);
      // A command comes back from /logic/route-command as any non-approval kind; callback and text_answer never do.
      for (const isCommand of approval ? [1] : [0, 1]) {
        // KQT (Task 8): the Huỷ hẳn branch is shared with /cancel … confirm; Cancel outcome marks from_command only when Cancel
        // approval command ran (a command, already answered), so a press always takes the false output of these two checks.
        const origin = approval ? 1 : 0;
        const fixed = { "Approval update?": approval ? 0 : 1, "Is command": isCommand, "Route kind": index, "Cancel done from command?": origin, "Cancel failed from command?": origin };
        const runs = respondRuns(wf, "Telegram update", fixed);
        assert.ok(runs.length > 0, kind);
        assert.deepEqual([...new Set(runs)], [1], `${kind}: Respond executions per run ${JSON.stringify(runs)}`);
        const afterRouteKind = [...new Set(respondRuns(wf, "Route kind", fixed))];
        assert.deepEqual(afterRouteKind, [approval ? 1 : 0], `${kind}: ${approval ? "answers after its approvals write" : "answered before its work"}`);
      }
    }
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

describe("Flow job takes the image aspect ratio from settings (IMG-2, FLW-9, P6 Task 22)", () => {
  async function loadWf(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const settingsRows = (settings) => Object.entries(settings).map(([key, value]) => ({ json: { key, value } }));
  const buildFlowJob = (wf, settings) => {
    const node = wf.nodes.find((n) => n.name === "Build Flow job");
    const refs = {
      "Build round context": { sku: "GF393", round: 1, set: 1, reference_files: ["01_analysis/reference/a.jpg"], flow_send_interval_ms: 6000, flow_project_switch_rest_ms: 60000, flow_restart_browser_on_project_switch: true, flow_mode: "agent", flow_agent_batch_size: 3 },
      "Prepare script write": { script: { shots: [{ shot_no: 1, prompt_en: "p1", aspect_ratio: "16:9" }, { shot_no: 2, prompt_en: "p2" }] } },
      "Load settings": settingsRows(settings),
      "Pick Flow model": { statusCode: 200, body: { ok: true, model: "Nano Banana 3" } },
    };
    const $ = (name) => ({ first: () => ({ json: refs[name] }), all: () => (Array.isArray(refs[name]) ? refs[name] : [{ json: refs[name] }]) });
    return new Function("$", "$input", node.parameters.jsCode)($, [{}])[0].json;
  };

  it("Build Flow job sets defaults and every shot to settings.image_aspect_ratio, not the AI script's ratio", async () => {
    const wf = await loadWf("image_round");
    const body = buildFlowJob(wf, { image_aspect_ratio: "1:1" }).flow_job_body;
    assert.equal(body.defaults.aspectRatio, "1:1");
    assert.deepEqual(body.shots.map((s) => s.aspectRatio), ["1:1", "1:1"]);
  });

  it("Build Flow job fails in Vietnamese when settings.image_aspect_ratio is missing or empty, so nothing goes to Flow", async () => {
    const wf = await loadWf("image_round");
    assert.throws(() => buildFlowJob(wf, {}), /\[sku=GF393\] Thiếu settings\.image_aspect_ratio \(ví dụ 1:1\)/);
    assert.throws(() => buildFlowJob(wf, { image_aspect_ratio: "  " }), /Thiếu settings\.image_aspect_ratio/);
  });

  it("the AI script request no longer asks for or enumerates aspect_ratio", async () => {
    const wf = await loadWf("image_round");
    assert.doesNotMatch(wf.nodes.find((n) => n.name === "Build script Gemini request").parameters.jsCode, /aspect_ratio/);
  });

  it("no n8n workflow hardcodes the 3:4 ratio", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const dir = fileURLToPath(new URL("../../workflows/", import.meta.url));
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
      assert.doesNotMatch(readFileSync(dir + file, "utf8"), /3:4/, file);
    }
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

  it("Build round context hands the anchor duplicates on, so Anchor shots can drop the copy of the anchor photo (ANC-3, H0395)", async () => {
    const { node: n } = await node("Build round context");
    const cfg = { sku: "A0123", round: 1, keep: [], images_per_set: 6, sku_pattern: "p", sku_row: {} };
    const rc = { category: "bag", reference_files: ["ref_1.jpg", "ref_2.jpg"], scale_anchor_file: "anchor.jpg", anchor_duplicate_files: ["ref_1.jpg"], sanitized_brief: { name: "x" }, fragile_details_text: "không có", recent_scene_ids: [], pick_scenes_body: { category: "bag", n: 5 } };
    const run = (context) =>
      new Function("$", "$input", n.parameters.jsCode)(
        (name) => {
          if (name === "Validate input and config") return { first: () => ({ json: cfg }) };
          if (name === "Read brief") return { first: () => ({ json: { statusCode: 200, body: { content: { x: 1 } } } }) };
          return { all: () => [{ json: { scene_id: "s1" } }] };
        },
        { first: () => ({ json: { statusCode: 200, body: { ok: true, context, carry: {} } } }) },
      );
    assert.deepEqual(run(rc)[0].json.anchor_duplicate_files, ["ref_1.jpg"]);
    const { anchor_duplicate_files: _dropped, ...older } = rc;
    assert.deepEqual(run(older)[0].json.anchor_duplicate_files, []);
  });

  it("scenes per set (IMG-5, IMG-6, AI-2): script calls send the purpose, the context gets the redo shots, the hint survives Build round context", async () => {
    for (const name of ["Call Gemini script (try 1)", "Call Gemini script (try 2)"]) {
      assert.match((await node(name)).node.parameters.jsonBody, /purpose: 'image_script'/, name);
    }
    const resolve = (await node("Resolve round context")).node.parameters.jsonBody;
    assert.match(resolve, /prev_script: \$json\.prev_script \?\? null, redo_shots:/);
    const { node: n } = await node("Build round context");
    const cfg = { sku: "A0123", round: 2, keep: [1], images_per_set: 6, sku_pattern: "p", sku_row: {} };
    const rc = { category: "bag", reference_files: ["r.jpg"], sanitized_brief: {}, fragile_details_text: "x", recent_scene_ids: [], redo_scene_hint: "Previous scene of each shot being made again (shot 2: a).", pick_scenes_body: { category: "bag", n: 5 } };
    const run = (context) =>
      new Function("$", "$input", n.parameters.jsCode)(
        (name) => (name === "Validate input and config" ? { first: () => ({ json: cfg }) } : name === "Read brief" ? { first: () => ({ json: { statusCode: 200, body: { content: { x: 1 } } } }) } : { all: () => [] }),
        { first: () => ({ json: { statusCode: 200, body: { ok: true, context, carry: {} } } }) },
      );
    assert.equal(run(rc)[0].json.redo_scene_hint, rc.redo_scene_hint);
    const { redo_scene_hint: _x, ...older } = rc;
    assert.equal(run(older)[0].json.redo_scene_hint, "");
  });

  it("Build script Gemini request: a partial redo keeps every previous scene as candidate and passes the hint; the schema wants a scene per shot; a reused plan is noted", async () => {
    const { node: n } = await node("Build script Gemini request");
    const ctx = {
      sku: "A0123", round: 2, keep: [1], shots_to_make: [2], category: "bag", feedback_text: "Ảnh 2: nền xấu", script_prompt: "{{feedback}}|{{candidate_scenes}}",
      sanitized_brief: {}, image_facts_text: "x", prompt_max_chars: 450, image_rules: "r", recent_scene_ids: [], raw_scenes: [], text_model: "m", flow_mode: "agent", images_per_set: 6,
      redo_scene_hint: "Previous scene of each shot being made again (shot 2: lobby).",
      prev_script: { scene_id: "cafe", story_vi: "câu chuyện", shots: [{ shot_no: 1, scene_id: "cafe", purpose_vi: "a" }, { shot_no: 2, scene_id: "lobby", purpose_vi: "b" }] },
    };
    const run = (body) => new Function("$", "$input", n.parameters.jsCode)((name) => ({ first: () => ({ json: ctx }) }), { first: () => ({ json: { statusCode: 200, body } }) })[0].json;
    const out = run({ scene_ids: ["pool"], reused: true });
    assert.deepEqual(out.candidate_scene_ids.sort(), ["cafe", "lobby", "pool"]);
    assert.match(out.prompt_base, /Previous scene of each shot being made again \(shot 2: lobby\)/);
    assert.doesNotMatch(out.prompt_base, /MUST keep scene_id/);
    const shotSchema = out.response_schema.properties.shots.items;
    assert.ok(shotSchema.required.includes("scene_id"));
    assert.deepEqual(shotSchema.properties.scene_id.enum.sort(), ["cafe", "lobby", "pool"]);
    assert.match(out.scene_reuse_note_vi, /dùng lại/);
    assert.equal(run({ scene_ids: ["pool"] }).scene_reuse_note_vi, "");
  });

  it("Plan set scenes body sends the scenes per set, the current set and the used scenes longest ago first (IMG-6)", async () => {
    const { node: n } = await node("Plan set scenes body");
    const ctx = { sku: "A0123", category: "bag", set: 3, round: 2, idea: "", sku_row: { scene_ids: '["old1","b"]' }, pick_scenes_body: { scenes: [], explore_ratio: 0.3 } };
    const res = { statusCode: 200, body: { used_scene_ids: ["a", "b"], used_by_set: [{ set: 2, scene_ids: ["a"] }, { set: 3, scene_ids: ["b"] }] } };
    const body = new Function("$", "$input", n.parameters.jsCode)(() => ({ first: () => ({ json: ctx }) }), { first: () => ({ json: res }) })[0].json.plan_body;
    assert.deepEqual(body.used_scene_ids, ["a", "b", "old1"]);
    assert.deepEqual(body.used_by_set, res.body.used_by_set);
    assert.equal(body.current_set, 3);
  });

  it("Prepare script write counts every scene of the script once; a scene a partial redo kept is not counted again (IMG-5)", async () => {
    const { node: n } = await node("Prepare script write");
    const raw = (id, uses) => ({ scene_id: id, uses, description_vi: "mô tả " + id });
    const ctx = (over) => ({ sku: "A0123", round: 1, keep: [], images_dir: "02_images", sku_pattern: "p", sku_row: { scene_ids: '["cafe"]' }, raw_scenes: [raw("cafe", 2), raw("lobby", 0), raw("pool", 5)], prev_script: null, ...over });
    const script = { scene_id: "cafe", story_vi: "s", shots: [{ shot_no: 1, scene_id: "cafe" }, { shot_no: 2, scene_id: "lobby" }, { shot_no: 3, scene_id: "pool" }] };
    const run = (c) => new Function("$", "$input", n.parameters.jsCode)(() => ({ first: () => ({ json: c }) }), { first: () => ({ json: { ai_payload: script } }) })[0].json;
    const fresh = run(ctx({}));
    assert.deepEqual(fresh.scene_stats, [{ scene_id: "cafe", uses: 3 }, { scene_id: "lobby", uses: 1 }, { scene_id: "pool", uses: 6 }]);
    assert.equal(fresh.next_scene_uses, 3);
    assert.deepEqual(JSON.parse(fresh.next_sku_scene_ids), ["cafe", "lobby", "pool"]);
    assert.deepEqual(fresh.scene_list.map((s) => s.scene_id), ["cafe", "lobby", "pool"]);
    const redo = run(ctx({ round: 2, keep: [1], prev_script: { scene_id: "cafe", shots: [{ shot_no: 1, scene_id: "cafe" }, { shot_no: 2, scene_id: "lobby" }] } }));
    assert.deepEqual(redo.scene_stats, [{ scene_id: "cafe", uses: 2 }, { scene_id: "lobby", uses: 0 }, { scene_id: "pool", uses: 6 }]);
  });

  it("scene stats run once per scene and the steps after them once per round (IMG-5)", async () => {
    const { wf } = await node("Update scene stats");
    const targets = (name) => (wf.connections[name]?.main?.[0] ?? []).map((t) => t.node);
    assert.deepEqual(targets("Check clean watermarks").filter((x) => /scene/i.test(x)), ["Expand scene stats"]);
    assert.deepEqual(targets("Expand scene stats"), ["If scene row exists"]);
    assert.deepEqual(targets("Update scene stats"), ["Collapse scene stats"]);
    assert.deepEqual(targets("Skip scene stats"), ["Collapse scene stats"]);
    assert.deepEqual(targets("Collapse scene stats"), ["Main set? (sku row)"]);
    const expand = wf.nodes.find((x) => x.name === "Expand scene stats");
    const items = new Function("$", expand.parameters.jsCode)(() => ({ first: () => ({ json: { scene_stats: [{ scene_id: "a", uses: 1 }, { scene_id: "b", uses: 2 }], now_iso: "t" } }) }));
    assert.deepEqual(items.map((i) => i.json), [{ scene_found: true, scene_id: "a", next_scene_uses: 1, now_iso: "t" }, { scene_found: true, scene_id: "b", next_scene_uses: 2, now_iso: "t" }]);
    const none = new Function("$", expand.parameters.jsCode)(() => ({ first: () => ({ json: { scene_stats: [] } }) }));
    assert.deepEqual(none.map((i) => i.json), [{ scene_found: false }]);
    const upd = wf.nodes.find((x) => x.name === "Update scene stats").parameters;
    assert.equal(upd.filters.conditions[0].keyValue, "={{ $json.scene_id }}");
  });

  it("Build round output and the review message list every scene and the reuse note (IMG-5, IMG-6)", async () => {
    const { node: out } = await node("Build round output");
    assert.match(out.parameters.jsCode, /scenes: scriptPrep\.scene_list/);
    assert.match(out.parameters.jsCode, /scene_note_vi/);
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const ig = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/image_generation.json", import.meta.url)), "utf8"));
    const n = ig.nodes.find((x) => x.name === "Build approval prompt");
    const run = (rr) => new Function("$", "$input", n.parameters.jsCode)(() => ({ first: () => ({ json: { sku: "A0123", round: 1, max_image_rounds: 3, images_per_set: 1, round_result: rr } }) }), { first: () => ({ json: { body: {} } }) })[0].json.text;
    const many = run({ scene_id: "a", scene_description_vi: "Quán A", scenes: [{ scene_id: "a", description_vi: "Quán A" }, { scene_id: "b", description_vi: "Sảnh B" }], scene_note_vi: "dùng lại bối cảnh cũ", scores: { images: [] } });
    assert.match(many, /Bối cảnh: Quán A \/ Sảnh B/);
    assert.match(many, /ℹ️ dùng lại bối cảnh cũ/);
    const one = run({ scene_id: "a", scene_description_vi: "Quán A", scores: { images: [] } });
    assert.match(one, /Bối cảnh: Quán A/);
    assert.doesNotMatch(one, /ℹ️/);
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
      (name) =>
        name === "Check clean watermarks"
          ? { first: () => ({ json: { watermark_images: [{ file: "a", outcome: "clean" }] } }) }
          : { first: () => ({ json: { sku: "A0123", round: 1, sku_pattern: "p" } }) },
      { first: () => ({ json: { statusCode: 200, body: { ok: true, ordered_round_files: ["a"], all_image_paths: ["r", "a"], max_total_bytes: 123 } } }) },
    );
    // NOUP-10: the sizes of the references and the round's images are read first, to plan the scoring batches.
    assert.deepEqual(out[0].json.image_sizes_body, { sku: "A0123", files: ["r", "a"], sku_pattern: "p" });
    assert.equal(out[0].json.max_total_bytes, 123);
    assert.deepEqual(out[0].json.ordered_round_files, ["a"]);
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
        if (name === "Load settings") return { all: () => [{ json: { key: "images_per_set", value: "6" } }] };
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

  it("Build Gemini request asks for the analysis photos and the image facts, naming only attached files (INT-2, INT-5)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Build Gemini request");
    const images = [1, 2, 3].map((i) => ({ path: "p" + i + ".jpg", mime_type: "image/jpeg", data_base64: "AAA" }));
    const verify = { sku: "GM300", chat_id: "1", vision_model: "m", product_info: {}, source_files: [], categories: ["bag"], prompt_template: "{{source_file_names}}", product_info_text: "" };
    const out = new Function("$", "$input", node.parameters.jsCode)(() => ({ first: () => ({ json: verify }) }), { first: () => ({ json: { statusCode: 200, body: { images } } }) });
    const schema = out[0].json.gemini_body.generationConfig.responseSchema;
    for (const key of ["reference_images", "analysis_images", "image_facts", "image_fact_sources"]) {
      assert.ok(schema.required.includes(key), key + " required");
    }
    assert.deepEqual(schema.properties.analysis_images.items.enum, ["p1.jpg", "p2.jpg", "p3.jpg"]);
    assert.deepEqual(schema.properties.image_fact_sources.items.enum, ["p1.jpg", "p2.jpg", "p3.jpg"]);
    assert.equal(schema.properties.image_facts.items.type, "STRING");
    assert.equal(out[0].json.image_parts.length, 6);
  });

  it("the confirmation table lists selling points and fragile details one numbered line each, and says to edit them with | (INT-2)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Format proposal");
    const run = (b) => new Function("$", "$input", node.parameters.jsCode)(() => ({}), { first: () => ({ json: { sku: "H0394", chat_id: "1", brief: b } }) })[0].json.approval_request.text;
    const text = run({
      name: { value: "Túi trống", source: "ai" },
      selling_points: { value: ["Ngăn chính rộng, đựng vừa điện thoại lớn", "Dây đeo bản rộng có khóa điều chỉnh"], source: "ai" },
      fragile_details: { value: ["Họa tiết 3 sọc"], source: "user" },
    });
    assert.match(text, /\nselling_points:\n1\. Ngăn chính rộng, đựng vừa điện thoại lớn\n2\. Dây đeo bản rộng có khóa điều chỉnh\n/);
    assert.match(text, /\nfragile_details: \[chốt\]\n1\. Họa tiết 3 sọc\n/);
    assert.match(text, /các câu cách nhau bằng dấu \|/);
    assert.doesNotMatch(text, /lớn \| Dây đeo bản rộng/);
    assert.match(run({ name: { value: "Túi", source: "ai" }, selling_points: { value: [], source: "ai" } }), /selling_points: \(trống\)/);
  });

  it("the confirmation table lists image_facts with their photos, and a hint about ; (INT-5)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Format proposal");
    const brief = { name: { value: "Loa", source: "ai" }, image_facts: { value: ["Nặng 560 g", "Pin 18650"], source: "ai" }, image_fact_sources: { value: ["a.jpg", "b.jpg"], source: "ai" } };
    const run = (b) => new Function("$", "$input", node.parameters.jsCode)(() => ({}), { first: () => ({ json: { sku: "GM300", chat_id: "1", brief: b } }) })[0].json.approval_request.text;
    const text = run(brief);
    assert.match(text, /image_facts: Nặng 560 g; Pin 18650/);
    assert.match(text, /ảnh nguồn: 1\) a\.jpg · 2\) b\.jpg/);
    assert.match(text, /dấu ;/);
    assert.doesNotMatch(run({ ...brief, image_facts: { value: ["Nặng 560 g"], source: "user" }, image_fact_sources: undefined }), /ảnh nguồn/);
    assert.match(run({ name: { value: "Loa", source: "ai" } }), /image_facts: \(không đọc được/);
  });

  it("Xác nhận goes through Confirm brief (merge-brief with confirm_image_facts) before the references are copied and the brief is written (INT-5)", async () => {
    const wf = await load();
    const route = wf.connections["Route choice"].main[0];
    assert.deepEqual(route.map((c) => c.node), ["Confirm brief"]);
    assert.equal(wf.connections["Confirm brief"].main[0][0].node, "Apply confirmed brief");
    assert.equal(wf.connections["Apply confirmed brief"].main[0][0].node, "Copy references");
    const confirm = wf.nodes.find((n) => n.name === "Confirm brief");
    assert.match(confirm.parameters.url, /\/logic\/merge-brief$/);
    assert.match(confirm.parameters.jsonBody, /confirm_image_facts: true/);
    assert.match(confirm.parameters.jsonBody, /user_edits: \$json\.ctx\.user_edits/);
    const finalize = wf.nodes.find((n) => n.name === "Finalize brief data");
    assert.match(finalize.parameters.jsCode, /\$\('Apply confirmed brief'\)/);
    const apply = wf.nodes.find((n) => n.name === "Apply confirmed brief");
    const confirmed = { image_facts: { value: ["Nặng 560 g"], source: "user" } };
    const out = new Function("$", "$input", apply.parameters.jsCode)(
      () => ({ first: () => ({ json: { choice: "ok", ctx: { sku: "GM300", brief: { old: 1 } } } }) }),
      { first: () => ({ json: { statusCode: 200, body: { brief: confirmed, errors: [] } } }) },
    );
    assert.deepEqual(out[0].json.ctx.brief, confirmed);
    assert.throws(
      () => new Function("$", "$input", apply.parameters.jsCode)(() => ({ first: () => ({ json: { ctx: { sku: "GM300" } } }) }), { first: () => ({ json: { statusCode: 200, body: { brief: {}, errors: [{ message_vi: "Hỏng." }] } } }) }),
      /\[sku=GM300\] Hỏng\./,
    );
  });

  it("the analysis asks for a scale anchor photo among the attached files or an empty text (ANC-1)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Build Gemini request");
    const images = [1, 2].map((i) => ({ path: "p" + i + ".jpg", mime_type: "image/jpeg", data_base64: "AAA" }));
    const verify = { sku: "GM300", chat_id: "1", vision_model: "m", product_info: {}, source_files: [], categories: ["bag"], prompt_template: "x", product_info_text: "" };
    const out = new Function("$", "$input", node.parameters.jsCode)(() => ({ first: () => ({ json: verify }) }), { first: () => ({ json: { statusCode: 200, body: { images } } }) });
    const schema = out[0].json.gemini_body.generationConfig.responseSchema;
    assert.ok(schema.required.includes("scale_anchor_image"));
    // Gemini refuses an empty string inside an enum ("enum[N]: cannot be empty", H0399, 2026-12-17): the field is plain text, the file name is checked by validate-ai.
    assert.equal(schema.properties.scale_anchor_image.type, "STRING");
    assert.equal(schema.properties.scale_anchor_image.enum, undefined);
    for (const [name, property] of Object.entries(schema.properties)) {
      for (const value of property.enum ?? property.items?.enum ?? []) assert.notEqual(value, "", name + " enum has an empty value");
    }
  });

  it("the confirmation table shows the scale anchor photo, or that there is none (ANC-1)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Format proposal");
    const run = (b) => new Function("$", "$input", node.parameters.jsCode)(() => ({}), { first: () => ({ json: { sku: "H0399", chat_id: "1", brief: b } }) })[0].json.approval_request.text;
    assert.match(run({ name: { value: "Túi", source: "ai" }, scale_anchor_image: { value: "主图/2.jpg", source: "ai" } }), /\nscale_anchor_image: 主图\/2\.jpg\n/);
    assert.match(run({ name: { value: "Túi", source: "ai" }, scale_anchor_image: { value: "", source: "ai" } }), /\nscale_anchor_image: \(không có ảnh người dùng sản phẩm\)\n/);
    assert.doesNotMatch(run({ name: { value: "Túi", source: "ai" } }), /scale_anchor_image/);
  });

  it("the analysis asks for the size_sensitive flag as a required boolean (FMS-1)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Build Gemini request");
    const images = [1, 2].map((i) => ({ path: "p" + i + ".jpg", mime_type: "image/jpeg", data_base64: "AAA" }));
    const verify = { sku: "GM300", chat_id: "1", vision_model: "m", product_info: {}, source_files: [], categories: ["bag"], prompt_template: "x", product_info_text: "" };
    const out = new Function("$", "$input", node.parameters.jsCode)(() => ({ first: () => ({ json: verify }) }), { first: () => ({ json: { statusCode: 200, body: { images } } }) });
    const schema = out[0].json.gemini_body.generationConfig.responseSchema;
    assert.ok(schema.required.includes("size_sensitive"));
    assert.deepEqual(schema.properties.size_sensitive, { type: "BOOLEAN" });
  });

  it("the confirmation table shows size_sensitive as yes or no, marks an operator choice, and explains what it does (FMS-1)", async () => {
    const wf = await load();
    const node = wf.nodes.find((n) => n.name === "Format proposal");
    const run = (b) => new Function("$", "$input", node.parameters.jsCode)(() => ({}), { first: () => ({ json: { sku: "H0399", chat_id: "1", brief: b } }) })[0].json.approval_request.text;
    const base = { name: { value: "Túi", source: "ai" } };
    assert.match(run({ ...base, size_sensitive: { value: true, source: "ai" } }), /\nsize_sensitive: yes\n/);
    assert.match(run({ ...base, size_sensitive: { value: false, source: "ai" } }), /\nsize_sensitive: no\n/);
    assert.match(run({ ...base, size_sensitive: { value: false, source: "user" } }), /\nsize_sensitive: no \[chốt\]\n/);
    assert.match(run({ ...base, size_sensitive: { value: true, source: "ai" } }), /size_sensitive: yes[^\n]*model/);
    assert.doesNotMatch(run(base), /size_sensitive/);
  });

  it("Copy references sends the scale anchor, Finalize brief data stores where it was copied (ANC-2)", async () => {
    const wf = await load();
    const copy = wf.nodes.find((n) => n.name === "Copy references");
    const ctxWith = (anchor) => ({ ctx: { sku: "GM300", brief: { reference_images: { value: ["a.jpg", "b.jpg"] }, ...(anchor === undefined ? {} : { scale_anchor_image: { value: anchor, source: "ai" } }) } } });
    const body = (anchor) => JSON.parse(new Function("$json", "return (" + copy.parameters.jsonBody.replace(/^=\{\{/, "").replace(/\}\}$/, "") + ")")(ctxWith(anchor).ctx ? ctxWith(anchor) : {}));
    assert.deepEqual(body("主图/2.jpg"), { sku: "GM300", source_files: ["a.jpg", "b.jpg"], anchor_file: "主图/2.jpg" });
    assert.equal(body("").anchor_file, null);
    assert.equal(body(undefined).anchor_file, null);

    const finalize = wf.nodes.find((n) => n.name === "Finalize brief data");
    const run = (copied) => new Function("$", "$input", finalize.parameters.jsCode)(
      () => ({ first: () => ({ json: { ctx: { sku: "GM300", chat_id: "1", brief: { name: { value: "Túi" }, category: { value: "bag" } } } } }) }),
      { first: () => ({ json: { statusCode: 200, body: copied } }) },
    )[0].json.brief_content;
    const withAnchor = run({ files: ["01_analysis/reference/ref_1.jpg"], anchor_file: "01_analysis/reference/anchor.jpg" });
    assert.deepEqual(withAnchor.scale_anchor_file, { value: "01_analysis/reference/anchor.jpg", source: "ai" });
    assert.deepEqual(withAnchor.reference_files.value, ["01_analysis/reference/ref_1.jpg"]);
    assert.equal("scale_anchor_file" in run({ files: ["01_analysis/reference/ref_1.jpg"], anchor_file: null }), false);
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
  async function load(name = "image_round") {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }

  it("the four Parse Gemini nodes are small and fed by /logic/parse-ai-reply", async () => {
    // NOUP-10: the scoring call lives in the image_score_batch sub-workflow (one execution per batch).
    for (const [file, name] of [
      ["image_round", "Parse Gemini script (try 1)"],
      ["image_round", "Parse Gemini script (try 2)"],
      ["image_score_batch", "Parse Gemini scores (try 1)"],
      ["image_score_batch", "Parse Gemini scores (try 2)"],
    ]) {
      const wf = await load(file);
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
    for (const [file, name, call] of [
      ["image_round", "Build retry Gemini script", "Build retry script prompt"],
      ["image_score_batch", "Build retry Gemini scores", "Build retry scores prompt"],
    ]) {
      const wf = await load(file);
      const node = wf.nodes.find((n) => n.name === name);
      assert.doesNotMatch(node.parameters.jsCode, /errLines|Lần trả lời trước|Lần chấm điểm trước/, name);
      const request = wf.nodes.find((n) => n.name === call);
      assert.match(request.parameters.jsonBody, /previous_finish_reason: .*ai_payload === null/);
    }
    const scoreNode = (await load("image_score_batch")).nodes.find((n) => n.name === "Build retry Gemini scores");
    const out = new Function("$", "$input", scoreNode.parameters.jsCode)(
      () => ({ first: () => ({ json: { sku: "A0123", vision_model: "m", expected_shots: [4, 5, 6], image_parts: [{ i: 1 }], response_schema: {} } }) }),
      { first: () => ({ json: { statusCode: 200, body: { prompt: "RETRY" } } }) },
    );
    assert.equal(out[0].json.gemini_body.contents[0].parts[0].text, "RETRY");
    assert.deepEqual(out[0].json.expected_shots, [4, 5, 6]);
  });
});

describe("image_round scores a round in batches of at most 3 images (NOUP-10)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  /** Fake `$`: an array value is every item of that node, anything else is its single item. */
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const bodyOf = (node, refs, json) => {
    const expr = node.parameters.jsonBody;
    assert.ok(expr.startsWith("={{") && expr.endsWith("}}"), node.name);
    return JSON.parse(new Function("$", "$json", `return (${expr.slice(3, -2)});`)(fake(refs), json));
  };
  const errorOf = (fn) => {
    try {
      fn();
    } catch (error) {
      return error.message;
    }
    return "";
  };

  const refs = ["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.jpg"];
  const round = ["02_images/round_1/image_S1.png", "02_images/round_1/image_S2.png", "02_images/round_1/image_S3.png", "02_images/round_1/image_S4.png", "02_images/round_1/image_S5.png", "02_images/round_1/image_S6.png"];
  const ctx = {
    sku: "H0422",
    round: 1,
    images_per_set: 6,
    sku_pattern: "p",
    vision_model: "vision-m",
    reference_files: refs,
    score_reference_files: refs,
    scale_anchor_file: null,
    image_facts_text: "không có",
    score_prompt: "Score. Fragile: {{fragile_details}}. Rules: {{image_rules}}",
    fragile_details_text: "khóa kéo",
    image_rules: "no text",
    images_dir: "02_images",
  };
  const collected = { sku: "H0422", round: 1, ordered_round_files: round, all_image_paths: [...refs, ...round], max_total_bytes: 18_000_000 };
  const MB = 1_000_000;
  const sizes = [...refs.map((file, i) => ({ index: i + 1, file, width: 800, height: 800, bytes: 500_000 })), ...round.map((file, i) => ({ index: i + 3, file, width: 2048, height: 2048, bytes: 5.5 * MB }))];
  const score = (n, pass = true) => ({ image_no: n, pass, issues: pass ? [] : ["sai màu"], confidence: 0.9 });

  it("image_round wiring: sizes → batch plan → one sub-workflow run per batch → merge → validate the whole set → Prepare write scores", async () => {
    const wf = await load("image_round");
    const sub = await load("image_score_batch");
    assert.deepEqual(targets(wf, "Match round files"), [["Collect round images"]]);
    assert.deepEqual(targets(wf, "Collect round images"), [["Read scoring image sizes"]]);
    assert.deepEqual(targets(wf, "Read scoring image sizes"), [["Build score batches body"]]);
    assert.deepEqual(targets(wf, "Build score batches body"), [["Plan score batches"]]);
    assert.deepEqual(targets(wf, "Plan score batches"), [["Split score batches"]]);
    assert.deepEqual(targets(wf, "Split score batches"), [["Score batch"]]);
    assert.deepEqual(targets(wf, "Score batch"), [["Merge batch scores"]]);
    assert.deepEqual(targets(wf, "Merge batch scores"), [["Validate merged scores"]]);
    assert.deepEqual(targets(wf, "Validate merged scores"), [["Require valid merged scores"]]);
    assert.deepEqual(targets(wf, "Require valid merged scores"), [["Prepare write scores"]]);
    assert.deepEqual(targets(wf, "Prepare write scores"), [["Write scores.json"]]);
    assert.match(nodeOf(wf, "Read scoring image sizes").parameters.url, /:8790\/files\/image-sizes$/);
    assert.match(nodeOf(wf, "Plan score batches").parameters.url, /:8790\/logic\/score-batches$/);
    assert.match(nodeOf(wf, "Validate merged scores").parameters.url, /:8790\/logic\/validate-ai$/);
    const call = nodeOf(wf, "Score batch");
    assert.equal(call.type, "n8n-nodes-base.executeWorkflow");
    assert.ok(typeof sub.id === "string" && sub.id.length > 0, "image_score_batch has an n8n id");
    assert.deepEqual(call.parameters, { workflowId: { __rl: true, mode: "id", value: sub.id }, mode: "each", options: { waitForSubWorkflow: true } });
    // The single Gemini call of the whole round is gone from image_round: no node scores images or retries scores here.
    assert.deepEqual(
      wf.nodes.filter((n) => /scores \(try [12]\)|Read images for scoring|Build score Gemini request|If scores valid|Build retry (Gemini )?scores/.test(n.name)).map((n) => n.name),
      [],
    );
    for (const n of wf.nodes) {
      assert.doesNotMatch(JSON.stringify(n.parameters), /\$\('(Build score Gemini request|Parse Gemini scores|Require valid scores|Pass valid scores|Read images for scoring)/, n.name);
    }
    // Every connection points at a node that exists, in both workflows.
    for (const w of [wf, sub]) {
      const names = new Set(w.nodes.map((n) => n.name));
      for (const [from, conn] of Object.entries(w.connections)) {
        assert.ok(names.has(from), `${w.name}: ${from}`);
        for (const out of conn.main) for (const t of out) assert.ok(names.has(t.node), `${w.name}: ${from} → ${t.node}`);
      }
    }
  });

  it("image_score_batch is a sub-workflow with the same error workflow; a batch that fails validation retries alone inside it", async () => {
    const wf = await load("image_round");
    const sub = await load("image_score_batch");
    assert.equal(sub.name, "image_score_batch");
    assert.deepEqual(sub.settings, { executionOrder: "v1", errorWorkflow: wf.settings.errorWorkflow });
    const trigger = sub.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflowTrigger");
    assert.deepEqual(trigger.map((n) => n.name), ["When called"]);
    assert.deepEqual(targets(sub, "When called"), [["Read images for scoring"]]);
    assert.deepEqual(targets(sub, "Read images for scoring"), [["Build score Gemini request"]]);
    assert.deepEqual(targets(sub, "Build score Gemini request"), [["Call Gemini scores (try 1)"]]);
    assert.deepEqual(targets(sub, "Call Gemini scores (try 1)"), [["Parse AI reply scores (try 1)"]]);
    assert.deepEqual(targets(sub, "Parse AI reply scores (try 1)"), [["Parse Gemini scores (try 1)"]]);
    assert.deepEqual(targets(sub, "Parse Gemini scores (try 1)"), [["Validate scores (try 1)"]]);
    assert.deepEqual(targets(sub, "Validate scores (try 1)"), [["Check scores valid (try 1)"]]);
    assert.deepEqual(targets(sub, "Check scores valid (try 1)"), [["If scores valid"]]);
    assert.deepEqual(targets(sub, "If scores valid"), [["Pass valid scores (try 1)"], ["Build retry scores prompt"]]);
    assert.deepEqual(targets(sub, "Build retry scores prompt"), [["Build retry Gemini scores"]]);
    assert.deepEqual(targets(sub, "Build retry Gemini scores"), [["Call Gemini scores (try 2)"]]);
    assert.deepEqual(targets(sub, "Call Gemini scores (try 2)"), [["Parse AI reply scores (try 2)"]]);
    assert.deepEqual(targets(sub, "Parse AI reply scores (try 2)"), [["Parse Gemini scores (try 2)"]]);
    assert.deepEqual(targets(sub, "Parse Gemini scores (try 2)"), [["Validate scores (try 2)"]]);
    assert.deepEqual(targets(sub, "Validate scores (try 2)"), [["Require valid scores"]]);
    assert.deepEqual(targets(sub, "Require valid scores"), [["Batch scores"]]);
    assert.deepEqual(targets(sub, "Pass valid scores (try 1)"), [["Batch scores"]]);
    assert.deepEqual(targets(sub, "Batch scores"), []);
    // One execution per batch: try 2 of a batch only ever sees that batch; batches that passed are not run again.
    assert.equal(nodeOf(wf, "Score batch").parameters.mode, "each");
    for (const name of ["Call Gemini scores (try 1)", "Call Gemini scores (try 2)"]) {
      const n = nodeOf(sub, name);
      assert.match(n.parameters.url, /:8790\/gemini\/generate$/);
      assert.notEqual(n.retryOnFail, true, name);
    }
    assert.ok(!sub.nodes.some((n) => n.type === "n8n-nodes-base.executeWorkflow"), "image_score_batch calls no other workflow");
  });

  it("the sizes become the /logic/score-batches body: the references' bytes summed, round images numbered from 1", async () => {
    const wf = await load("image_round");
    assert.deepEqual(bodyOf(nodeOf(wf, "Read scoring image sizes"), {}, { image_sizes_body: { sku: "H0422", files: [...refs, ...round], sku_pattern: "p" } }), {
      sku: "H0422",
      files: [...refs, ...round],
      sku_pattern: "p",
    });
    const node = nodeOf(wf, "Build score batches body");
    const refsOf = { "When called": { sku: "H0422" }, "Build round context": ctx, "Collect round images": collected };
    const out = runAll(node, refsOf, [{ statusCode: 200, body: { sku: "H0422", images: sizes } }]);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].json.score_batches_body, {
      reference_bytes: 1_000_000,
      images: round.map((_, i) => ({ index: i + 1, bytes: 5.5 * MB })),
    });
    assert.deepEqual(bodyOf(nodeOf(wf, "Plan score batches"), {}, out[0].json), out[0].json.score_batches_body);
    // An unreadable round image is passed on as null (host_bridge names it); an unreadable reference cannot be summed.
    const missingRound = sizes.map((s) => (s.index === 5 ? { ...s, width: null, height: null, bytes: null } : s));
    assert.equal(runAll(node, refsOf, [{ statusCode: 200, body: { images: missingRound } }])[0].json.score_batches_body.images[2].bytes, null);
    const missingRef = sizes.map((s) => (s.index === 2 ? { ...s, bytes: null } : s));
    assert.match(errorOf(() => runAll(node, refsOf, [{ statusCode: 200, body: { images: missingRef } }])), /^\[sku=H0422\] .*ref_2\.jpg/);
    assert.match(errorOf(() => runAll(node, { ...refsOf, "When called": { sku: "H0422", task_id: "H0422-images-02" } }, [{ statusCode: 500, error: { message: "down" } }])), /^\[sku=H0422\] \[task=H0422-images-02\] .*image-sizes.*down$/);
    assert.match(errorOf(() => runAll(node, refsOf, [{ statusCode: 502, body: {} }])), /^\[sku=H0422\] .*HTTP 502$/);
    assert.match(
      errorOf(() => runAll(node, refsOf, [{ statusCode: 400, body: { error: { code: "PATH_INVALID", message_vi: "Đường dẫn sai", action_vi: "Sửa" } } }])),
      /^\[sku=H0422\] .*Đường dẫn sai/,
    );
    assert.match(errorOf(() => runAll(node, refsOf, [{ statusCode: 200, body: { images: sizes.slice(0, 4) } }])), /^\[sku=H0422\] .*4.*8/);
  });

  it("each planned batch becomes one item with its global image numbers, the references and only that batch's files", async () => {
    const wf = await load("image_round");
    const node = nodeOf(wf, "Split score batches");
    const refsOf = { "When called": { sku: "H0422", task_id: "H0422-images-02" }, "Build round context": ctx, "Collect round images": collected };
    const out = runAll(node, refsOf, [{ statusCode: 200, body: { ok: true, batches: [[1, 2, 3], [4, 5, 6]] } }]);
    assert.equal(out.length, 2);
    assert.deepEqual(
      out.map((i) => i.json.expected_shots),
      [[1, 2, 3], [4, 5, 6]],
    );
    const second = out[1].json;
    assert.deepEqual(second.read_images_body, { sku: "H0422", paths: [...refs, round[3], round[4], round[5]], max_total_bytes: 18_000_000, sku_pattern: "p" });
    assert.equal(second.reference_count, 2);
    assert.equal(second.task_id, "H0422-images-02");
    assert.equal(second.sku, "H0422");
    assert.equal(second.vision_model, "vision-m");
    assert.equal(second.prompt_base, "Score. Fragile: khóa kéo. Rules: no text");
    // A smaller batch (budget) keeps the numbers host_bridge gave.
    const uneven = runAll(node, refsOf, [{ statusCode: 200, body: { ok: true, batches: [[1, 2], [3, 4], [5, 6]] } }]);
    assert.deepEqual(uneven[1].json.read_images_body.paths, [...refs, round[2], round[3]]);
    // Set 01 has no task id: the sub-workflow then tags errors with the SKU only.
    assert.equal(runAll(node, { ...refsOf, "When called": { sku: "H0422" } }, [{ statusCode: 200, body: { ok: true, batches: [[1]] } }])[0].json.task_id, null);
    // A refused plan stops the round with host_bridge's message.
    const refused = { ok: false, error: { code: "SCORING_IMAGE_TOO_BIG", message_vi: "Ảnh 4 (19.0 MB) vượt giới hạn.", action_vi: "Giảm ảnh tham chiếu rồi gõ /retry." } };
    assert.equal(errorOf(() => runAll(node, refsOf, [{ statusCode: 200, body: refused }])), "[sku=H0422] [task=H0422-images-02] Ảnh 4 (19.0 MB) vượt giới hạn. Giảm ảnh tham chiếu rồi gõ /retry.");
    assert.match(errorOf(() => runAll(node, refsOf, [{ statusCode: 500, error: { message: "down" } }])), /^\[sku=H0422\] \[task=H0422-images-02\] .*score-batches.*down/);
  });

  it("a batch [4,5,6] reads the references then images 4-6, labels them image_no = 4, 5, 6 and validates exactly those numbers", async () => {
    const sub = await load("image_score_batch");
    const batch = {
      sku: "H0422",
      task_id: null,
      round: 1,
      vision_model: "vision-m",
      expected_shots: [4, 5, 6],
      prompt_base: "Score.",
      reference_count: 2,
      read_images_body: { sku: "H0422", paths: [...refs, round[3], round[4], round[5]], max_total_bytes: 18_000_000, sku_pattern: "p" },
    };
    assert.deepEqual(bodyOf(nodeOf(sub, "Read images for scoring"), {}, batch), batch.read_images_body);
    const read = batch.read_images_body.paths.map((p) => ({ path: p, sku_path: p, mime_type: "image/png", bytes: 1, data_base64: `b64:${p}` }));
    const build = runAll(nodeOf(sub, "Build score Gemini request"), { "When called": batch }, [{ statusCode: 200, body: { images: read } }])[0].json;
    const texts = build.gemini_body.contents[0].parts.filter((p) => typeof p.text === "string").map((p) => p.text);
    assert.equal(texts[0], "Score.");
    assert.match(texts[1], /^Reference product image 1 \(01_analysis\/reference\/ref_1\.jpg\):$/);
    assert.match(texts[2], /^Reference product image 2 /);
    assert.deepEqual(
      texts.slice(3).map((t) => /image_no = (\d+)/.exec(t)[1]),
      ["4", "5", "6"],
    );
    assert.match(texts[3], /image_S4\.png/);
    assert.equal(build.gemini_body.contents[0].parts.filter((p) => p.inline_data).length, 5);
    assert.deepEqual(build.expected_shots, [4, 5, 6]);
    assert.equal(build.prompt_base, "Score.");
    // A short read (an image dropped) stops the batch instead of shifting the numbers.
    assert.match(errorOf(() => runAll(nodeOf(sub, "Build score Gemini request"), { "When called": batch }, [{ statusCode: 200, body: { images: read.slice(0, 4) } }])), /^\[sku=H0422\] .*\(4\).*\(5\)/);
    // validate-ai checks the batch's own numbers (expected_shots), on both tries.
    const parsed = { sku: "H0422", expected_shots: [4, 5, 6], ai_payload: { images: [score(4), score(5), score(6)] } };
    for (const name of ["Validate scores (try 1)", "Validate scores (try 2)"]) {
      const body = bodyOf(nodeOf(sub, name), {}, parsed);
      assert.deepEqual(body, { schema: "scores", payload: parsed.ai_payload, expected_shots: [4, 5, 6] }, name);
    }
    const usage = { key_index: 1, pool: null, prompt_tokens: 0, candidate_tokens: 0, thought_tokens: 0, total_tokens: 0 };
    const parse1 = runAll(nodeOf(sub, "Parse Gemini scores (try 1)"), { "When called": batch, "Build score Gemini request": build }, [{ statusCode: 200, body: { ok: true, payload: parsed.ai_payload, finish_reason: "STOP", usage } }])[0].json;
    assert.deepEqual(parse1.expected_shots, [4, 5, 6]);
    // The retry prompt names the batch's numbers, not 1..images_per_set.
    const retryBody = bodyOf(
      nodeOf(sub, "Build retry scores prompt"),
      { "Build score Gemini request": build, "Parse Gemini scores (try 1)": { ...parse1, ai_payload: null, finish_reason: "MAX_TOKENS" }, "Check scores valid (try 1)": { ok: false, errors: [{ code: "IMAGES_MISMATCH" }] } },
      {},
    );
    assert.match(retryBody.intro, /image_no 4, 5, 6:$/);
    assert.equal(retryBody.previous_finish_reason, "MAX_TOKENS");
    assert.equal(retryBody.prompt_base, "Score.");
  });

  it("the sub-workflow returns the batch's numbers and its validated scores, from try 1 or try 2", async () => {
    const sub = await load("image_score_batch");
    const payload = { images: [score(4), score(5, false), score(6)] };
    assert.deepEqual(runAll(nodeOf(sub, "Pass valid scores (try 1)"), { "Parse Gemini scores (try 1)": { ai_payload: payload } }, [{ ok: true, errors: [] }])[0].json, { ai_payload: payload });
    const out = runAll(nodeOf(sub, "Batch scores"), { "When called": { expected_shots: [4, 5, 6] } }, [{ ai_payload: payload }]);
    assert.deepEqual(out, [{ json: { expected_shots: [4, 5, 6], ai_payload: payload } }]);
    const require = nodeOf(sub, "Require valid scores");
    const parsed2 = { sku: "H0422", expected_shots: [4, 5, 6], ai_payload: payload };
    assert.deepEqual(runAll(require, { "When called": { task_id: "H0422-images-02" }, "Parse Gemini scores (try 2)": parsed2 }, [{ statusCode: 200, body: { ok: true, errors: [] } }])[0].json, { ai_payload: payload });
    assert.match(
      errorOf(() => runAll(require, { "When called": { task_id: "H0422-images-02" }, "Parse Gemini scores (try 2)": parsed2 }, [{ statusCode: 200, body: { ok: false, errors: [{ path: "images", message_vi: "Danh sách image_no không khớp" }] } }])),
      /^\[sku=H0422\] \[task=H0422-images-02\] Điểm chấm ảnh AI sai định dạng sau 2 lần gọi \(ảnh 4, 5, 6\): images: Danh sách image_no không khớp$/,
    );
  });

  it("the merge joins the batches sorted by image_no, then the whole set is validated with images_per_set", async () => {
    const wf = await load("image_round");
    const merge = nodeOf(wf, "Merge batch scores");
    const plan = [{ expected_shots: [1, 2, 3] }, { expected_shots: [4, 5, 6] }];
    const refsOf = { "When called": { sku: "H0422" }, "Build round context": ctx, "Split score batches": plan };
    // Batches may come back in any order: the merge sorts by image_no.
    const out = runAll(merge, refsOf, [
      { expected_shots: [4, 5, 6], ai_payload: { images: [score(6), score(4), score(5, false)] } },
      { expected_shots: [1, 2, 3], ai_payload: { images: [score(2), score(1), score(3)] } },
    ]);
    assert.equal(out.length, 1);
    assert.deepEqual(
      out[0].json.ai_payload.images.map((i) => i.image_no),
      [1, 2, 3, 4, 5, 6],
    );
    assert.equal(out[0].json.ai_payload.images[4].pass, false);
    assert.equal(out[0].json.images_per_set, 6);
    assert.deepEqual(bodyOf(nodeOf(wf, "Validate merged scores"), {}, out[0].json), { schema: "scores", payload: out[0].json.ai_payload, images_per_set: 6 });
    // A batch whose run returned nothing is caught here (one result per planned batch).
    assert.match(errorOf(() => runAll(merge, refsOf, [{ expected_shots: [1, 2, 3], ai_payload: { images: [score(1), score(2), score(3)] } }])), /^\[sku=H0422\] .*1.*2/);
    // A missing or duplicated image_no is not hidden: it reaches validate-ai, which refuses it, and the round stops.
    const dup = runAll(merge, refsOf, [
      { expected_shots: [1, 2, 3], ai_payload: { images: [score(1), score(2), score(3)] } },
      { expected_shots: [4, 5, 6], ai_payload: { images: [score(4), score(4), score(6)] } },
    ])[0].json.ai_payload.images.map((i) => i.image_no);
    assert.deepEqual(dup, [1, 2, 3, 4, 4, 6]);
    const missing = runAll(merge, refsOf, [
      { expected_shots: [1, 2, 3], ai_payload: { images: [score(1), score(3)] } },
      { expected_shots: [4, 5, 6], ai_payload: { images: [score(4), score(5), score(6)] } },
    ])[0].json.ai_payload.images.map((i) => i.image_no);
    assert.deepEqual(missing, [1, 3, 4, 5, 6]);
    const require = nodeOf(wf, "Require valid merged scores");
    const merged = { sku: "H0422", images_per_set: 6, ai_payload: { images: [score(1), score(3)] } };
    const refused = { statusCode: 200, body: { ok: false, errors: [{ path: "images", message_vi: "Danh sách image_no không khớp hoặc bị trùng với các ảnh cần chấm (1, 2, 3, 4, 5, 6)." }] } };
    assert.match(
      errorOf(() => runAll(require, { "When called": { sku: "H0422" }, "Merge batch scores": merged }, [refused])),
      /^\[sku=H0422\] .*images: Danh sách image_no không khớp hoặc bị trùng/,
    );
    assert.match(errorOf(() => runAll(require, { "When called": { sku: "H0422" }, "Merge batch scores": merged }, [{ statusCode: 502, error: { message: "down" } }])), /^\[sku=H0422\] .*validate-ai.*down/);
    const good = { ...merged, ai_payload: out[0].json.ai_payload };
    const passed = runAll(require, { "When called": { sku: "H0422" }, "Merge batch scores": good }, [{ statusCode: 200, body: { ok: true, errors: [] } }]);
    assert.deepEqual(passed, [{ json: { ai_payload: out[0].json.ai_payload } }]);
    // Prepare write scores writes the same scores.json as before from that item.
    const prep = runAll(nodeOf(wf, "Prepare write scores"), { "Build round context": ctx }, [passed[0].json])[0].json;
    assert.deepEqual(prep.write_scores_body, { sku: "H0422", path: "02_images/round_1/scores.json", content: { images: out[0].json.ai_payload.images }, sku_pattern: "p" });
  });

  it("safe host_bridge calls of the scoring retry a dropped connection; Gemini calls and the sub-workflow call do not", async () => {
    const wf = await load("image_round");
    const sub = await load("image_score_batch");
    const flags = (n) => [n.retryOnFail ?? false, n.maxTries ?? null, n.waitBetweenTries ?? null];
    for (const name of ["Read scoring image sizes", "Plan score batches", "Validate merged scores"]) assert.deepEqual(flags(nodeOf(wf, name)), [true, 3, 1500], name);
    for (const name of ["Read images for scoring", "Validate scores (try 1)", "Validate scores (try 2)", "Parse AI reply scores (try 1)", "Build retry scores prompt"]) {
      assert.deepEqual(flags(nodeOf(sub, name)), [true, 3, 1500], name);
    }
    assert.deepEqual(flags(nodeOf(wf, "Score batch")), [false, null, null]);
    for (const n of sub.nodes.filter((x) => x.type === "n8n-nodes-base.httpRequest")) assert.equal(n.credentials?.httpHeaderAuth?.name, "host_bridge_secret", n.name);
  });
});

describe("content_writing workflow (P4 Task 10, TXT-1, TXT-2)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  /** Fake `$`: an array value is a table (all rows), anything else is the single item of that node. */
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const input = (json) => ({ first: () => ({ json }), all: () => [{ json }], item: { json } });
  const run = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(json));
  const body = (node, refs, json) => {
    const expr = node.parameters.jsonBody;
    assert.ok(expr.startsWith("={{") && expr.endsWith("}}"), node.name);
    return JSON.parse(new Function("$", "$json", `return (${expr.slice(3, -2)});`)(fake(refs), json));
  };
  const ok = (b) => ({ statusCode: 200, body: b });
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));

  const words = "Chiếc túi gọn nhẹ, da mềm, khóa chắc, nhắn tin để được tư vấn màu.";
  const drafts = [
    { type: "feature", text_vi: `Túi nhỏ mà chứa nhiều. ${words}`, opening_line: "Túi nhỏ mà chứa nhiều." },
    { type: "pain_solution", text_vi: `Vai mỏi vì túi to? <b>${words}`, opening_line: "Vai mỏi vì túi to?" },
    { type: "offer_message", text_vi: `Nhắn tin nhận ưu đãi. ${words}`, opening_line: "Nhắn tin nhận ưu đãi." },
  ];
  const labels = { feature: "giới thiệu tính năng", pain_solution: "nỗi đau và giải pháp", offer_message: "ưu đãi, nhắn tin nhận giá" };
  const st = {
    sku: "GF393",
    sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
    chat_id: "77",
    text_model: "gemini-text",
    max_content_rounds: 3,
    opening_history_days: 60,
    start_round: 1,
    round: 2,
    fanpages: ["golden_home"],
    promo: "Giảm 30% cho 50 khách đầu tiên",
    restock: false,
    has_promo: true,
    quick_reply_variables: { has_promo: "có", closing_rule: "hỏi khách chọn màu nào" },
    brief: { name: { value: "Túi", source: "ai" } },
    drafts_prompt: "B={{brief_json}} R={{writing_rules}} T={{post_types}} P={{promo}} O={{recent_openings}} F={{feedback}}",
    writing_rules: "RULES",
    quick_reply_prompt: "C={{chosen_post}} B={{brief_json}} HP={{has_promo}} CR={{closing_rule}}",
  };
  const build = {
    sku: "GF393",
    text_model: "gemini-text",
    round: 2,
    types: ["feature", "pain_solution", "offer_message"],
    type_labels_vi: labels,
    brief_json: '{"name":"Túi"}',
    prompt_base: "PROMPT",
    response_schema: { type: "OBJECT" },
  };

  it("is wired like the other workflows: error handler, host_bridge credential, settings model, request_approval", async () => {
    const wf = await load("content_writing");
    const imageGeneration = await load("image_generation");
    const requestApproval = await load("request_approval");
    assert.equal(wf.name, "content_writing");
    assert.equal(wf.settings.errorWorkflow, imageGeneration.settings.errorWorkflow);
    assert.equal(nodeOf(wf, "When called").type, "n8n-nodes-base.executeWorkflowTrigger");
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.httpRequest")) {
      assert.ok(n.parameters.url.startsWith("http://host.docker.internal:8790/"), n.name);
      assert.equal(n.credentials?.httpHeaderAuth?.name, "host_bridge_secret", n.name);
    }
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.telegram")) {
      assert.equal(n.credentials?.telegramApi?.name, "telegram_bot", n.name);
      assert.equal(n.parameters.additionalFields.parse_mode, "HTML", n.name);
    }
    for (const n of wf.nodes.filter((x) => x.parameters.url?.endsWith("/gemini/generate"))) {
      assert.match(n.parameters.jsonBody, /model: \$json\.text_model/, n.name);
    }
    assert.equal(nodeOf(wf, "Ask draft choice").parameters.workflowId.value, requestApproval.id);
    const urls = new Set(
      wf.nodes
        .map((n) => n.parameters.url)
        .filter(Boolean)
        .map((url) => url.replace("http://host.docker.internal:8790", "")),
    );
    for (const route of [
      "/logic/check-content-input",
      "/logic/pick-post-types",
      "/logic/drafts-context",
      "/logic/check-drafts",
      "/logic/next-content-round",
      "/logic/validate-ai",
      "/logic/parse-ai-reply",
      "/logic/build-retry-prompt",
      "/files/write-json",
      "/files/write-text",
    ]) {
      assert.ok(urls.has(route), route);
    }
  });

  it("keeps no business rule in its Code nodes (decision 0008)", async () => {
    const wf = await load("content_writing");
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.code")) {
      assert.doesNotMatch(
        n.parameters.jsCode,
        /policy_vi|sell_price|new RegExp|insideWindow|normali[sz]e|\.round \+ 1|round < |max_content_rounds \|\||opening_history_days \|\||Math\.min|Math\.max|POST_MIN|\$29/,
        n.name,
      );
      assert.ok(n.parameters.jsCode.split("\n").length < 60, n.name);
    }
  });

  it("Check content input sends the SKU row, the brief and fanpages.json; an unreadable brief goes as null", async () => {
    const wf = await load("content_writing");
    const refs = {
      "Load settings": [
        { key: "telegram_chat_id", value: "77" },
        { key: "sku_pattern", value: "" },
      ],
      "When called": { sku: "gf393", start_round: 2 },
      "Load skus": [{ sku: "H018" }, { sku: "GF393", status: "content" }],
      "Read brief": ok({ content: { name: { value: "Túi" } } }),
      "Read fanpages": ok({ text: "{}" }),
    };
    const sent = body(nodeOf(wf, "Check content input"), refs, {});
    assert.deepEqual(sent, {
      sku: "gf393",
      start_round: 2,
      settings: { telegram_chat_id: "77", sku_pattern: "" },
      sku_row: { sku: "GF393", status: "content" },
      brief: { name: { value: "Túi" } },
      fanpages_json_text: "{}",
    });
    const missing = body(nodeOf(wf, "Check content input"), { ...refs, "Read brief": { statusCode: 404, body: { error: {} } }, "Read fanpages": { statusCode: 404 } }, {});
    assert.equal(missing.brief, null);
    assert.equal(missing.fanpages_json_text, "");
    assert.deepEqual(body(nodeOf(wf, "Read brief"), refs, {}), { sku: "GF393", path: "01_analysis/brief.json" });
  });

  it("Validate input and config unwraps the config and the SOP texts", async () => {
    const wf = await load("content_writing");
    const cfg = { sku: "GF393", start_round: 2, max_content_rounds: 3 };
    const refs = {
      "When called": { sku: "gf393" },
      "Read brief": ok({ content: { name: { value: "Túi" } } }),
      "Read drafts prompt": ok({ text: "DRAFTS" }),
      "Read writing rules": ok({ text: "RULES" }),
      "Read quick reply prompt": ok({ text: "QR" }),
    };
    const out = run(nodeOf(wf, "Validate input and config"), refs, ok({ ok: true, config: cfg }));
    assert.deepEqual(out[0].json, { ...cfg, round: 2, brief: { name: { value: "Túi" } }, drafts_prompt: "DRAFTS", writing_rules: "RULES", quick_reply_prompt: "QR" });
  });

  it("Validate input and config throws host_bridge refusals as they are, and tags call and SOP failures", async () => {
    const wf = await load("content_writing");
    const node = nodeOf(wf, "Validate input and config");
    const refs = {
      "When called": { sku: "gf393" },
      "Read brief": ok({ content: {} }),
      "Read drafts prompt": ok({ text: "D" }),
      "Read writing rules": ok({ text: "" }),
      "Read quick reply prompt": ok({ text: "Q" }),
    };
    const statusMessage = "SKU GF393 đang ở trạng thái translating, chỉ viết bài khi trạng thái là content.";
    assert.throws(() => run(node, refs, ok({ ok: false, error: { code: "STATUS_NOT_CONTENT", message_vi: statusMessage, action_vi: "" } })), (e) => e.message === statusMessage);
    assert.throws(
      () => run(node, refs, ok({ ok: false, error: { message_vi: "[sku=GF393] Thiếu brief.", action_vi: "Xác nhận lại." } })),
      (e) => e.message === "[sku=GF393] Thiếu brief. Xác nhận lại.",
    );
    assert.throws(() => run(node, refs, { statusCode: 502, body: null }), /^Error: \[sku=GF393\] Lỗi gọi \/logic\/check-content-input: HTTP 502/);
    assert.throws(() => run(node, refs, ok({ ok: true, config: { sku: "GF393", start_round: 1 } })), /\[sku=GF393\] Không đọc được file SOP ở bước Read writing rules/);
  });

  it("Pick post types seeds with sku:round; Drafts context sends the picked types, the history and this SKU's feedback rows", async () => {
    const wf = await load("content_writing");
    assert.deepEqual(body(nodeOf(wf, "Pick post types"), { "Round loop state": st }, {}), { promo: st.promo, restock: false, seed: "GF393:2" });
    const refs = {
      "Round loop state": st,
      "Load post history": [{ fanpage: "golden_home", sku: "A1", opening_line: "Câu cũ", post_id: "p", posted_at: "2026-11-20T00:00:00Z" }],
      "Load feedback": [{}, { sku: "GF393", stage: "content", round: 1, image_no: 0, text: "ngắn hơn", created_at: "2026-11-25T00:00:00Z", id: 9 }],
    };
    assert.deepEqual(body(nodeOf(wf, "Drafts context"), refs, ok({ types: build.types })), {
      sku: "GF393",
      types: build.types,
      brief: st.brief,
      promo: st.promo,
      fanpages: ["golden_home"],
      history: [{ fanpage: "golden_home", opening_line: "Câu cũ", posted_at: "2026-11-20T00:00:00Z" }],
      days: 60,
      feedback: [{ sku: "GF393", stage: "content", round: 1, text: "ngắn hơn", created_at: "2026-11-25T00:00:00Z" }],
    });
    assert.deepEqual(
      nodeOf(wf, "Load feedback").parameters.filters.conditions.map((c) => c.keyName),
      ["sku", "stage"],
    );
  });

  it("Build drafts Gemini request fills write_drafts.md from host_bridge values, limits the types and sends the product photos", async () => {
    const wf = await load("content_writing");
    const node = nodeOf(wf, "Build drafts Gemini request");
    const variables = { brief_json: '{"name":"Túi"}', post_types: "1. feature", promo: "Giảm 30%", recent_openings: "- Câu cũ", feedback: "Vòng 1: ngắn hơn" };
    const photos = ok({ images: [{ mime_type: "image/jpeg", data_base64: "AAA" }, { mime_type: "image/png", data_base64: "BBB" }] });
    const refs = { "Round loop state": st, "Pick post types": ok({ types: build.types }), "Drafts context": ok({ variables, type_labels_vi: labels }) };
    const out = run(node, refs, photos)[0].json;
    assert.equal(out.prompt_base, 'B={"name":"Túi"} R=RULES T=1. feature P=Giảm 30% O=- Câu cũ F=Vòng 1: ngắn hơn');
    assert.deepEqual(out.gemini_body.generationConfig.responseSchema.properties.drafts.items.properties.type.enum, build.types);
    assert.equal(out.text_model, "gemini-text");
    assert.equal(out.brief_json, '{"name":"Túi"}');
    // TXT-1 (amend 2026-12-11): the text part first, then every photo as inline_data.
    assert.deepEqual(out.gemini_body.contents[0].parts, [
      { text: out.prompt_base },
      { inline_data: { mime_type: "image/jpeg", data: "AAA" } },
      { inline_data: { mime_type: "image/png", data: "BBB" } },
    ]);
    assert.deepEqual(out.image_parts, out.gemini_body.contents[0].parts.slice(1));
    assert.throws(
      () => run(node, { ...refs, "Pick post types": { statusCode: 400, body: { error: { message_vi: "Thân sai" } } } }, photos),
      /\[sku=GF393\] Lỗi gọi \/logic\/pick-post-types: Thân sai/,
    );
    assert.throws(() => run(node, { ...refs, "Drafts context": { statusCode: 502 } }, photos), /\[sku=GF393\] Lỗi gọi \/logic\/drafts-context: HTTP 502/);
    assert.throws(() => run(node, refs, { statusCode: 422, body: { error: { message_vi: "Thiếu ảnh", action_vi: "Bỏ ảnh vào 00_source." } } }), /\[sku=GF393\] Không đọc được ảnh sản phẩm để viết bài: Thiếu ảnh Bỏ ảnh vào 00_source\./);
    assert.throws(() => run(node, refs, ok({ images: [] })), /Không đọc được ảnh sản phẩm/);
  });

  it("Read product photos asks host_bridge for write_max_images photos of 00_source; every later drafts request keeps them", async () => {
    const wf = await load("content_writing");
    const read = nodeOf(wf, "Read product photos");
    assert.equal(read.parameters.url, "http://host.docker.internal:8790/files/read-images");
    assert.deepEqual(body(read, { "Round loop state": { ...st, write_max_images: 4 } }, {}), { sku: "GF393", pick_source: true, max_count: 4 });
    // The list host_bridge built (TXT-5: references, then the description photos) is sent as is, with the INT-4 byte budget; an older SKU without any keeps the guess.
    const listed = { ...st, write_max_images: 6, write_max_total_bytes: 14_000_000, reference_images: ["主图/a.jpg"], write_images: ["主图/a.jpg", "描述图/1.jpg", "b.webp"] };
    assert.deepEqual(body(read, { "Round loop state": listed }, {}), { sku: "GF393", paths: ["00_source/主图/a.jpg", "00_source/描述图/1.jpg", "00_source/b.webp"], max_total_bytes: 14_000_000 });
    assert.deepEqual(body(read, { "Round loop state": { ...listed, write_max_images: 1 } }, {}), { sku: "GF393", paths: ["00_source/主图/a.jpg"], max_total_bytes: 14_000_000 });
    assert.deepEqual(body(read, { "Round loop state": { ...st, write_max_images: 3, reference_images: ["a.jpg"], write_images: [] } }, {}), { sku: "GF393", pick_source: true, max_count: 3 });
    const connectsTo = (from) => wf.connections[from].main[0].map((c) => c.node);
    assert.deepEqual(connectsTo("Drafts context"), ["Read product photos"]);
    assert.deepEqual(connectsTo("Read product photos"), ["Build drafts Gemini request"]);
    const withPhotos = { ...build, image_parts: [{ inline_data: { mime_type: "image/jpeg", data: "AAA" } }] };
    const retry = run(nodeOf(wf, "Build retry Gemini drafts"), { "Build drafts Gemini request": withPhotos }, ok({ prompt: "P" }))[0].json;
    assert.deepEqual(retry.gemini_body.contents[0].parts, [{ text: "P" }, ...withPhotos.image_parts]);
    const inspected = { rewrite: { types: ["pain_solution"], intro: "I", errors: [] } };
    const rewrite = run(nodeOf(wf, "Build rewrite Gemini request"), { "Build drafts Gemini request": withPhotos, "Inspect draft checks": inspected }, ok({ prompt: "P" }))[0].json;
    assert.deepEqual(rewrite.gemini_body.contents[0].parts, [{ text: "P" }, ...withPhotos.image_parts]);
    const rewrite2 = run(nodeOf(wf, "Build rewrite Gemini request 2"), { "Build drafts Gemini request": withPhotos, "Require drafts pass": inspected }, ok({ prompt: "P" }))[0].json;
    assert.deepEqual(rewrite2.gemini_body.contents[0].parts, [{ text: "P" }, ...withPhotos.image_parts]);
  });

  it("the Gemini answers are read by host_bridge and validated with their context", async () => {
    const wf = await load("content_writing");
    const parse = nodeOf(wf, "Parse Gemini drafts (try 1)");
    const usage = { key_index: 1, pool: null, prompt_tokens: 1, candidate_tokens: 2, thought_tokens: 0, total_tokens: 3 };
    const out = run(parse, { "Build drafts Gemini request": { ...build, started_ms: Date.now() } }, ok({ ok: true, payload: { drafts }, finish_reason: "STOP", usage }));
    assert.deepEqual(out[0].json.ai_payload, { drafts });
    assert.equal(out[0].json.model, null);
    const lite = run(parse, { "Build drafts Gemini request": { ...build, started_ms: Date.now() } }, ok({ ok: true, payload: { drafts }, finish_reason: "STOP", usage: { ...usage, model: "gemini-3.5-flash-lite" } }));
    assert.equal(lite[0].json.model, "gemini-3.5-flash-lite");
    const error = { code: "GEMINI_KEYS_EXHAUSTED", message_vi: "Hết khóa.", action_vi: "Thêm khóa." };
    assert.throws(() => run(parse, { "Build drafts Gemini request": build }, ok({ ok: false, error })), (e) => e.message === `[sku=GF393] ${JSON.stringify(error)}`);
    assert.throws(() => run(parse, { "Build drafts Gemini request": build }, { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/logic\/parse-ai-reply/);
    assert.deepEqual(body(nodeOf(wf, "Validate drafts (try 1)"), { "Build drafts Gemini request": build }, { ai_payload: { drafts } }), {
      schema: "drafts",
      payload: { drafts },
      allowed_types: build.types,
    });
    const qrBuild = { sku: "GF393", has_promo: true };
    for (const name of ["Validate quick reply (try 1)", "Validate quick reply (try 2)"]) {
      assert.deepEqual(body(nodeOf(wf, name), { "Build quick reply Gemini request": qrBuild, "Drafts context": ok({ allowed_numbers: ["18650"], allowed_figures: ["1 l"] }) }, { ai_payload: { intro_vi: "a" } }), {
        schema: "quick_replies",
        payload: { intro_vi: "a" },
        allowed_numbers: ["18650"],
        allowed_figures: ["1 l"],
        has_promo: true,
      }, name);
    }
  });

  it("the quick reply prompt is given the numbers of the confirmed image facts (TXT-2, INT-5)", async () => {
    const wf = await load("content_writing");
    const refs = { "Round loop state": { ...st, quick_reply_prompt: "N={{allowed_numbers}}" }, "Build drafts Gemini request": build, "Prepare chosen post": { chosen: drafts[0] }, "Drafts context": ok({ variables: { allowed_numbers: "560; 18650" }, allowed_numbers: ["560", "18650"] }) };
    assert.equal(run(nodeOf(wf, "Build quick reply Gemini request"), refs, {})[0].json.prompt_base, "N=560; 18650");
  });

  it("a second invalid answer stops with the SKU tag; a valid one goes on", async () => {
    const wf = await load("content_writing");
    for (const [name, parseName, label] of [
      ["Require valid drafts", "Parse Gemini drafts (try 2)", "Bài nháp"],
      ["Require valid quick reply", "Parse Gemini quick reply (try 2)", "Mẫu trả lời"],
    ]) {
      const node = nodeOf(wf, name);
      const refs = { [parseName]: { sku: "GF393", ai_payload: { x: 1 } } };
      assert.throws(
        () => run(node, refs, ok({ ok: false, errors: [{ path: "drafts", message_vi: "sai" }] })),
        (e) => e.message === `[sku=GF393] ${label} AI trả về sai định dạng sau 2 lần gọi: drafts: sai`,
      );
      assert.deepEqual(run(node, refs, ok({ ok: true, errors: [] }))[0].json, { ai_payload: { x: 1 } });
    }
  });

  it("Check drafts sends every gate input; Inspect draft checks passes the verdict and stops on a failed call", async () => {
    const wf = await load("content_writing");
    const refs = { "Round loop state": st, "Build drafts Gemini request": build, "Load post history": [{}] };
    assert.deepEqual(body(nodeOf(wf, "Check drafts"), refs, { ai_payload: { drafts } }), {
      drafts: { drafts },
      allowed_types: build.types,
      promo: st.promo,
      brief: st.brief,
      fanpages: ["golden_home"],
      history: [{ fanpage: null, opening_line: null, posted_at: null }],
      days: 60,
    });
    const inspect = nodeOf(wf, "Inspect draft checks");
    const rewrite = { types: ["pain_solution"], intro: "I", errors: [] };
    assert.deepEqual(run(inspect, { "Round loop state": st }, ok({ ok: false, drafts, checks: [], schema_errors: [], rewrite }))[0].json, { ok: false, drafts, rewrite });
    assert.throws(() => run(inspect, { "Round loop state": st }, { statusCode: 400, body: { error: { message_vi: "Thân sai" } } }), /\[sku=GF393\] Lỗi gọi \/logic\/check-drafts: Thân sai/);
    assert.throws(
      () => run(inspect, { "Round loop state": st }, ok({ ok: false, drafts: [], checks: [], schema_errors: [{ path: "drafts", message_vi: "thiếu" }], rewrite })),
      /\[sku=GF393\] Bài nháp sai schema khi kiểm: drafts: thiếu/,
    );
  });

  it("only the failing drafts are rewritten, once: the rewrite asks for their types and the recheck merges them", async () => {
    const wf = await load("content_writing");
    const inspected = {
      ok: false,
      drafts,
      rewrite: { types: ["pain_solution"], intro: "Chỉ viết lại", errors: [{ path: "drafts[1] (pain_solution)", code: "MONEY_IN_POST", message_vi: "Có tiền." }] },
    };
    assert.deepEqual(body(nodeOf(wf, "Build rewrite prompt"), { "Build drafts Gemini request": build }, inspected), {
      prompt_base: "PROMPT",
      intro: "Chỉ viết lại",
      errors: inspected.rewrite.errors,
    });
    const rewriteNode = nodeOf(wf, "Build rewrite Gemini request");
    const refs = { "Build drafts Gemini request": build, "Inspect draft checks": inspected };
    const out = run(rewriteNode, refs, ok({ prompt: "REWRITE" }))[0].json;
    assert.equal(out.gemini_body.contents[0].parts[0].text, "REWRITE");
    assert.deepEqual(out.gemini_body.generationConfig.responseSchema.properties.drafts.items.properties.type.enum, ["pain_solution"]);
    assert.throws(() => run(rewriteNode, refs, { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/logic\/build-retry-prompt/);
    const recheck = body(nodeOf(wf, "Recheck drafts"), { ...refs, "Round loop state": st, "Load post history": [{}] }, { ai_payload: { drafts: [drafts[1]] } });
    assert.deepEqual(recheck.drafts, { drafts });
    assert.deepEqual(recheck.rewritten, { drafts: [drafts[1]] });
    assert.deepEqual(recheck.allowed_types, build.types);
  });

  it("Require drafts pass hands still-failing drafts to a second rewrite, stops when it cannot help, passes merged drafts on", async () => {
    const wf = await load("content_writing");
    const node = nodeOf(wf, "Require drafts pass");
    const checks = [{ index: 1, type: "pain_solution", ok: false, errors: [{ message_vi: "Bài có số tiền." }] }];
    const rewrite = { types: ["pain_solution"], intro: "I", errors: [] };
    assert.deepEqual(run(node, { "Round loop state": st }, ok({ ok: false, drafts, schema_errors: [], checks, rewrite, can_rewrite: true }))[0].json, { ok: false, drafts, rewrite });
    // The rule lives in host_bridge: without can_rewrite the node stops even if failing types are listed.
    assert.throws(() => run(node, { "Round loop state": st }, ok({ ok: false, drafts, schema_errors: [], checks, rewrite, can_rewrite: false })), /Gõ \/retry GF393/);
    assert.throws(
      () => run(node, { "Round loop state": st }, ok({ ok: false, drafts, schema_errors: [], checks, rewrite: {} })),
      (e) => /^\[sku=GF393\] Bài nháp vòng 2 vẫn không qua kiểm sau khi viết lại \(bài viết lại sai schema, không viết lại thêm được\)\. Bài 2 \(pain_solution\): Bài có số tiền\. Gõ \/retry GF393/.test(e.message),
    );
    assert.deepEqual(run(node, { "Round loop state": st }, ok({ ok: true, drafts, checks: [], schema_errors: [], rewrite: {} }))[0].json, { ok: true, drafts });
    assert.throws(() => run(node, { "Round loop state": st }, { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/logic\/check-drafts \(sau khi viết lại\)/);
  });

  it("the second rewrite uses the drafts and failing types left by the first one, and stops for good after it", async () => {
    const wf = await load("content_writing");
    const rewrite = { types: ["pain_solution"], intro: "I", errors: [] };
    const required = { ok: false, drafts, rewrite };
    const gemini2 = run(nodeOf(wf, "Build rewrite Gemini request 2"), { "Build drafts Gemini request": build, "Require drafts pass": required }, ok({ prompt: "P2" }))[0].json;
    assert.deepEqual(gemini2.gemini_body.generationConfig.responseSchema.properties.drafts.items.properties.type.enum, ["pain_solution"]);
    assert.equal(gemini2.gemini_body.contents[0].parts[0].text, "P2");
    const recheck2 = body(nodeOf(wf, "Recheck drafts 2"), { "Round loop state": st, "Build drafts Gemini request": build, "Load post history": [{}], "Require drafts pass": required }, { ai_payload: { drafts: [drafts[1]] } });
    assert.deepEqual(recheck2.drafts, { drafts });
    assert.deepEqual(recheck2.rewritten, { drafts: [drafts[1]] });
    const final = nodeOf(wf, "Require drafts pass 2");
    const failing = ok({ ok: false, drafts, schema_errors: [], checks: [{ index: 1, type: "pain_solution", ok: false, errors: [{ message_vi: "Bài có số tiền." }] }], rewrite });
    assert.throws(
      () => run(final, { "Round loop state": st }, failing),
      (e) => /^\[sku=GF393\] Bài nháp vòng 2 vẫn không qua kiểm sau khi viết lại hai lần\. Bài 2 \(pain_solution\): Bài có số tiền\. Gõ \/retry GF393/.test(e.message),
    );
    assert.deepEqual(run(final, { "Round loop state": st }, ok({ ok: true, drafts, checks: [], schema_errors: [], rewrite: {} }))[0].json, { ok: true, drafts });
    const conn = wf.connections;
    assert.deepEqual(conn["Require drafts pass"].main[0].map((c) => c.node), ["If rewrite pass"]);
    assert.deepEqual(conn["If rewrite pass"].main.map((out) => out.map((c) => c.node)), [["Prepare drafts write"], ["Build rewrite prompt 2"]]);
    assert.deepEqual(conn["Require drafts pass 2"].main[0].map((c) => c.node), ["Prepare drafts write"]);
  });

  it("drafts are saved per round and the write is checked", async () => {
    const wf = await load("content_writing");
    const prep = run(nodeOf(wf, "Prepare drafts write"), { "Round loop state": st, "Build drafts Gemini request": build }, { drafts })[0].json;
    assert.equal(prep.write_body.path, "03_content/round_2/drafts.json");
    assert.deepEqual(prep.write_body.content.drafts, drafts);
    assert.deepEqual(prep.write_body.content.types, build.types);
    const verify = nodeOf(wf, "Verify drafts written");
    assert.deepEqual(run(verify, { "Prepare drafts write": prep }, { statusCode: 200 })[0].json, { sku: "GF393", round: 2, drafts });
    assert.throws(
      () => run(verify, { "Prepare drafts write": prep }, { statusCode: 400, body: { error: { message_vi: "Đường dẫn sai" } } }),
      /\[sku=GF393\] Không ghi được 03_content\/round_2\/drafts\.json: Đường dẫn sai/,
    );
  });

  it("drafts 1 and 2 go as escaped messages; draft 3 carries the Bài 1/2/3 and Viết lại buttons on stage content", async () => {
    const wf = await load("content_writing");
    const refs = { "Round loop state": st, "Build drafts Gemini request": build, "Verify drafts written": { drafts } };
    const messages = run(nodeOf(wf, "Build draft messages"), refs, {});
    assert.equal(messages.length, 2);
    assert.match(messages[0].json.text, /^📝 SKU GF393 · vòng 2\/3 · Bài 1 \(giới thiệu tính năng\)\n\nTúi nhỏ/);
    assert.match(messages[1].json.text, /&lt;b&gt;/);
    assert.equal(messages[1].json.chat_id, "77");
    const prompt = run(nodeOf(wf, "Build approval prompt"), refs, {})[0].json;
    assert.equal(prompt.stage, "content");
    assert.equal(prompt.sku, "GF393");
    assert.deepEqual(prompt.buttons, [
      { label: "Bài 1", choice: "d1" },
      { label: "Bài 2", choice: "d2" },
      { label: "Bài 3", choice: "d3" },
      { label: "Viết lại", choice: "fb" },
      // TXT-4 (amend 2026-12-11): Sửa asks for a whole post (hook of one draft, body of another).
      { label: "Sửa", choice: "edit" },
    ]);
    assert.ok(prompt.buttons.length + 1 <= 9, "request_approval takes 1-9 buttons of the caller; Huỷ is added by it");
    assert.match(prompt.text, /Bài 3 \(ưu đãi, nhắn tin nhận giá\)\n\nNhắn tin nhận ưu đãi\./);
    assert.match(prompt.text, /Viết lại rồi gõ góp ý/);
    assert.match(prompt.text, /\nMuốn ghép hook bài này với thân bài khác: bấm Sửa rồi dán bài hoàn chỉnh\.$/);
    assert.doesNotMatch(prompt.text + messages.map((m) => m.json.text).join(""), /\$|đô|USD/);
    assert.doesNotMatch(prompt.text, /model dự phòng/);
  });

  it("the draft choice names the fallback model when one wrote the drafts (AI-1, amend 2026-11-26)", async () => {
    const wf = await load("content_writing");
    const node = nodeOf(wf, "Build approval prompt");
    const base = { "Round loop state": st, "Build drafts Gemini request": build, "Verify drafts written": { drafts } };
    const same = run(node, { ...base, "Parse Gemini drafts (try 1)": { model: build.text_model, round: st.round } }, {})[0].json;
    assert.doesNotMatch(same.text, /model dự phòng/);
    // A rewrite node that ran only in an earlier round of the same run must not count (inspect 2026-11-26).
    const stale = run(node, { ...base, "Parse Gemini drafts (try 1)": { model: build.text_model, round: st.round }, "Parse Gemini rewrite": { model: "gemini-3.5-flash-lite", round: st.round - 1 } }, {})[0].json;
    assert.doesNotMatch(stale.text, /model dự phòng/);
    const lite = run(node, { ...base, "Parse Gemini drafts (try 1)": { model: "gemini-3.5-flash-lite", round: st.round }, "Parse Gemini rewrite": { model: "gemini-3.5-flash-lite", round: st.round } }, {})[0].json;
    assert.match(lite.text, new RegExp(`⚠️ Bài viết bằng model dự phòng gemini-3\\.5-flash-lite \\(model chính ${build.text_model.replace(/\./g, "\\.")} đang quá tải hoặc hết lượt\\)`));
    assert.equal(lite.text.match(/gemini-3\.5-flash-lite/g)?.length, 1);
  });

  it("the choice switch sends Bài 1-3 to the chosen post, Viết lại to the feedback row, expired to a stop and anything else to an error", async () => {
    const wf = await load("content_writing");
    // TSK-2: Huỷ (cancel) stops quietly, before the fallback.
    assert.deepEqual(
      nodeOf(wf, "Route draft choice").parameters.rules.values.map((r) => r.outputKey),
      ["d1", "d2", "d3", "fb", "expired", "cancel", "edit"],
    );
    // TXT-4: Sửa (edit) goes to /logic/check-user-post before the chosen post.
    assert.deepEqual(
      wf.connections["Route draft choice"].main.map((targets) => targets.map((t) => t.node)),
      [["Prepare chosen post"], ["Prepare chosen post"], ["Prepare chosen post"], ["Insert content feedback"], ["Stop on expired"], ["Stop on cancel"], ["Build user post check"], ["Reject unknown choice"]],
    );
    assert.throws(() => run(nodeOf(wf, "Reject unknown choice"), { "Round loop state": st }, { choice: "zz" }), /\[sku=GF393\] Lựa chọn duyệt bài không hợp lệ: "zz"/);
    const insert = nodeOf(wf, "Insert content feedback").parameters.columns.value;
    // Task 8 (TXT-3): post 01 keeps stage content, post NN writes its own stage content_post_NN.
    assert.equal(insert.stage, "={{ $('Round loop state').first().json.post_run?.approval_stage ?? 'content' }}");
    assert.equal(insert.text, "={{ $json.answer_text }}");
    assert.deepEqual(run(nodeOf(wf, "Unpack draft choice"), {}, { choice: "fb", text: "  ngắn hơn " })[0].json.answer_text, "ngắn hơn");
  });

  it("Bài 2 saves the second draft to 03_content/post_vi.txt without the (SKU) suffix", async () => {
    const wf = await load("content_writing");
    const node = nodeOf(wf, "Prepare chosen post");
    const out = run(node, { "Round loop state": st, "Verify drafts written": { drafts } }, { choice: "d2" })[0].json;
    assert.equal(out.chosen_no, 2);
    assert.deepEqual(out.write_body, { sku: "GF393", path: "03_content/post_vi.txt", content: drafts[1].text_vi, sku_pattern: st.sku_pattern });
    assert.doesNotMatch(out.write_body.content, /\(GF393\)/);
    assert.throws(() => run(node, { "Round loop state": st, "Verify drafts written": { drafts } }, { choice: "d9" }), /\[sku=GF393\] Không thấy bài theo lựa chọn "d9"/);
    assert.throws(
      () => run(nodeOf(wf, "Verify post written"), { "Prepare chosen post": out }, { statusCode: 500, body: { error: { message_vi: "Ổ đầy" } } }),
      /\[sku=GF393\] Không ghi được 03_content\/post_vi\.txt: Ổ đầy/,
    );
  });

  it("the quick reply prompt takes the chosen post, the brief and the host_bridge flags; both files are written and checked", async () => {
    const wf = await load("content_writing");
    const chosen = { sku: "GF393", chosen_no: 2, chosen: drafts[1] };
    const req = run(nodeOf(wf, "Build quick reply Gemini request"), { "Round loop state": st, "Build drafts Gemini request": build, "Prepare chosen post": chosen, "Drafts context": ok({ variables: { allowed_numbers: "18650" }, allowed_numbers: ["18650"] }) }, {})[0].json;
    assert.equal(req.prompt_base, `C=${drafts[1].text_vi} B={"name":"Túi"} HP=có CR=hỏi khách chọn màu nào`);
    assert.deepEqual(Object.keys(req.gemini_body.generationConfig.responseSchema.properties), ["intro_vi", "offer_vi"]);
    assert.equal("has_policy" in req, false, "no policy flag (amend 2026-11-25)");
    assert.equal(req.has_promo, true);
    const writes = run(nodeOf(wf, "Prepare quick reply writes"), { "Round loop state": st }, { ai_payload: { intro_vi: "Chào #{FULL_NAME}", offer_vi: "{PROMO} {PRICE}" } })[0].json;
    assert.deepEqual(writes.intro_body, { sku: "GF393", path: "03_content/quick_reply_1_vi.txt", content: "Chào #{FULL_NAME}", sku_pattern: st.sku_pattern });
    assert.deepEqual(writes.offer_body, { sku: "GF393", path: "03_content/quick_reply_2_vi.txt", content: "{PROMO} {PRICE}", sku_pattern: st.sku_pattern });
    const verify = nodeOf(wf, "Verify quick replies written");
    const refs = (first) => ({ "Round loop state": st, "Prepare chosen post": chosen, "Build drafts Gemini request": build, "Write quick_reply_1_vi.txt": first });
    const done = run(verify, refs({ statusCode: 200 }), { statusCode: 200 })[0].json;
    assert.match(done.notice_text, /Bài 2 \(nỗi đau và giải pháp\)[\s\S]*Trạng thái: translating\./);
    assert.throws(() => run(verify, refs({ statusCode: 500 }), { statusCode: 200 }), /\[sku=GF393\] Không ghi được 03_content\/quick_reply_1_vi\.txt/);
    assert.throws(() => run(verify, refs({ statusCode: 200 }), { statusCode: 500 }), /\[sku=GF393\] Không ghi được 03_content\/quick_reply_2_vi\.txt/);
    assert.equal(nodeOf(wf, "Mark SKU translating").parameters.columns.value.status, "translating");
  });

  // TXT-4 (amend 2026-12-11): Sửa takes a whole post pasted by Bắp Đại Ca; /logic/check-user-post blocks money, links, shop names.
  const pasted = { choice: "edit", answer_text: "Túi gọn cho mọi chuyến đi.\nDa mềm, khóa chắc. (GF393)", now_iso: "2026-12-11T01:00:00.000Z" };
  const fanpagesJson = JSON.stringify({
    golden_home: { display_name: "Golden Home", shop_name_km: "ហាងមាស", page_code: "GOLDENHOME" },
    homehub: { display_name: "HomeHub", shop_name_km: "" },
  });
  const userCheckRefs = (extra = {}) => ({
    "Round loop state": st,
    "Drafts context": ok({ variables: { allowed_numbers: "1 l; 30; 50" }, allowed_numbers: ["30", "50"], allowed_figures: ["1 l"] }),
    "Read fanpages": ok({ text: fanpagesJson }),
    "Load post history": [{}, { fanpage: "golden_home", sku: "A0001", opening_line: "Túi nhỏ mà chứa nhiều.", posted_at: "2026-12-01T00:00:00.000Z", post_id: "p1" }, { fanpage: null, opening_line: null, posted_at: null }],
    ...extra,
  });
  const cleanPost = "Túi gọn cho mọi chuyến đi.\nDa mềm, khóa chắc.";
  const userWarning = { code: "POST_TOO_LONG", message_vi: "Bài có 301 ký tự, vượt tối đa 280 ký tự." };
  const checkedOk = ok({ ok: true, text_vi: cleanPost, opening_line: "Túi gọn cho mọi chuyến đi.", warnings: [userWarning] });
  const checkedBlocked = ok({
    ok: false,
    errors: [
      { code: "MONEY_IN_POST", message_vi: "Bài có số tiền <$29>.", action_vi: "Bỏ giá khỏi bài, rồi dán lại bài." },
      { code: "SHOP_NAME_IN_POST", message_vi: 'Bài có tên shop "Golden Home".', action_vi: "Bỏ tên shop khỏi bài đăng, rồi dán lại bài." },
    ],
  });
  const ifValue = (node, json) => new Function("$json", `return (${node.parameters.conditions.conditions[0].leftValue.slice(3, -2)});`)(json);

  it("Sửa: the pasted post goes to /logic/check-user-post with the SKU's promo, numbers, shop names, fanpages and opening history", async () => {
    const wf = await load("content_writing");
    const node = nodeOf(wf, "Check user post");
    assert.equal(node.type, "n8n-nodes-base.httpRequest");
    assert.equal(node.parameters.url, "http://host.docker.internal:8790/logic/check-user-post");
    const sibling = nodeOf(wf, "Drafts context");
    assert.deepEqual(node.credentials, sibling.credentials);
    assert.deepEqual([node.parameters.authentication, node.parameters.genericAuthType], [sibling.parameters.authentication, sibling.parameters.genericAuthType]);
    assert.deepEqual(node.parameters.options, { timeout: 30000, response: { response: { fullResponse: true, neverError: true } } });
    assert.deepEqual([node.retryOnFail, node.maxTries, node.waitBetweenTries, node.executeOnce], [true, 3, 1500, true]);
    // The body is shaped in a Code node (fanpages.json is parsed there), the HTTP node only sends it.
    assert.deepEqual(targets(wf, "Build user post check"), [["Check user post"]]);
    const shape = nodeOf(wf, "Build user post check");
    assert.equal(shape.type, "n8n-nodes-base.code");
    const checkBody = (refs) => body(node, {}, run(shape, refs, pasted)[0].json);
    assert.deepEqual(checkBody(userCheckRefs()), {
      text: pasted.answer_text,
      sku: "GF393",
      promo: st.promo,
      allowed_numbers: ["30", "50"],
      allowed_figures: ["1 l"],
      shop_names: ["Golden Home", "ហាងមាស"],
      fanpages: ["golden_home"],
      history: [{ fanpage: "golden_home", opening_line: "Túi nhỏ mà chứa nhiều.", posted_at: "2026-12-01T00:00:00.000Z" }],
      days: 60,
    });
    // No number written by the operator ("không có"), an unreadable fanpages.json, an empty history: still a valid body.
    const bare = checkBody(userCheckRefs({ "Drafts context": ok({ variables: { allowed_numbers: "không có" }, allowed_numbers: [] }), "Read fanpages": { statusCode: 500 }, "Load post history": [{}] }));
    assert.deepEqual([bare.allowed_numbers, bare.shop_names, bare.history], [[], [], []]);
    assert.deepEqual(checkBody(userCheckRefs({ "Read fanpages": ok({ text: "{not json" }) })).shop_names, []);
    const twoPages = checkBody(userCheckRefs({ "Round loop state": { ...st, fanpages: ["golden_home", "homehub"] } }));
    assert.deepEqual(twoPages.shop_names, ["Golden Home", "ហាងមាស", "HomeHub"]);
  });

  it("Sửa: a blocked post lists every reason, then the same draft choice is asked again without any Gemini call", async () => {
    const wf = await load("content_writing");
    assert.deepEqual(targets(wf, "Check user post"), [["Inspect user post check"]]);
    assert.deepEqual(targets(wf, "Inspect user post check"), [["User post ok?"]]);
    assert.deepEqual(targets(wf, "User post ok?"), [["Prepare chosen post"], ["Build user post blocked notice"]]);
    // KQT-11 (Task 9): the refusal and the same question are only for a live task (the re-ask gate).
    assert.deepEqual(targets(wf, "Build user post blocked notice"), [["Load tasks (re-ask)"]]);
    assert.deepEqual(targets(wf, "Task alive? (re-ask)"), [["Send user post blocked notice"]]);
    assert.deepEqual(targets(wf, "Send user post blocked notice"), [["Build approval prompt"]]);
    const inspect = nodeOf(wf, "Inspect user post check");
    assert.throws(() => run(inspect, { "Round loop state": st }, { statusCode: 400, body: { error: { message_vi: "Thân sai" } } }), /^Error: \[sku=GF393\] Lỗi gọi \/logic\/check-user-post: Thân sai/);
    assert.throws(() => run(inspect, { "Round loop state": st }, { error: { message: "ECONNREFUSED" } }), /\[sku=GF393\] Lỗi gọi \/logic\/check-user-post: ECONNREFUSED/);
    const blocked = run(inspect, { "Round loop state": st }, checkedBlocked)[0].json;
    assert.deepEqual(blocked, { choice: "edit", ok: false, errors: checkedBlocked.body.errors });
    assert.equal(ifValue(nodeOf(wf, "User post ok?"), blocked), false);
    const notice = run(nodeOf(wf, "Build user post blocked notice"), { "Round loop state": st }, blocked)[0].json;
    assert.equal(notice.chat_id, "77");
    assert.equal(
      notice.notice_text,
      [
        "⚠️ SKU GF393: bài Bắp Đại Ca dán chưa dùng được.",
        "- Bài có số tiền &lt;$29&gt;. Bỏ giá khỏi bài, rồi dán lại bài.",
        '- Bài có tên shop "Golden Home". Bỏ tên shop khỏi bài đăng, rồi dán lại bài.',
        "Bài sẽ được hỏi lại ngay bên dưới.",
      ].join("\n"),
    );
    const send = nodeOf(wf, "Send user post blocked notice");
    assert.equal(send.type, "n8n-nodes-base.telegram");
    assert.deepEqual(send.credentials, nodeOf(wf, "Send content done notice").credentials);
    assert.equal(send.parameters.text, "={{ $('Build user post blocked notice').first().json.notice_text }}");
    assert.equal(send.parameters.chatId, "={{ $('Build user post blocked notice').first().json.chat_id }}");
    // A lost notice must not lose the review: the choice is asked again anyway.
    assert.equal(send.onError, "continueRegularOutput");
    // Every node between the paste and the new question: none calls Gemini, none starts a new round.
    const seen = [];
    const queue = ["Build user post check"];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.includes(name) || name === "Build approval prompt" || name === "Prepare chosen post") continue;
      seen.push(name);
      queue.push(...targets(wf, name).flat());
    }
    assert.deepEqual(seen, [
      "Build user post check",
      "Check user post",
      "Inspect user post check",
      "User post ok?",
      "Build user post blocked notice",
      "Load tasks (re-ask)",
      "Task alive (re-ask)",
      "Task alive? (re-ask)",
      "Send user post blocked notice",
    ]);
    for (const name of seen) {
      const n = nodeOf(wf, name);
      assert.doesNotMatch(`${name} ${n.parameters.url ?? ""}`, /gemini|Round loop state|Advance content round/i, name);
    }
  });

  it("Sửa: an accepted post becomes the chosen post (post_vi.txt, quick replies, Khmer) marked post_source user with its warnings", async () => {
    const wf = await load("content_writing");
    const inspect = nodeOf(wf, "Inspect user post check");
    const accepted = run(inspect, { "Round loop state": st }, checkedOk)[0].json;
    assert.deepEqual(accepted, { choice: "edit", ok: true, text_vi: cleanPost, opening_line: "Túi gọn cho mọi chuyến đi.", warnings: [userWarning] });
    assert.equal(ifValue(nodeOf(wf, "User post ok?"), accepted), true);
    // A reply without the cleaned text is a broken answer, not an empty post.
    assert.throws(() => run(inspect, { "Round loop state": st }, ok({ ok: true, text_vi: "", opening_line: "", warnings: [] })), /\[sku=GF393\] Lỗi gọi \/logic\/check-user-post: /);
    const prepNode = nodeOf(wf, "Prepare chosen post");
    const prep = run(prepNode, { "Round loop state": st, "Verify drafts written": { drafts } }, accepted)[0].json;
    assert.deepEqual(prep.chosen, { type: "user_edit", text_vi: cleanPost, opening_line: "Túi gọn cho mọi chuyến đi." });
    assert.equal(prep.chosen_no, null);
    assert.equal(prep.post_source, "user");
    assert.deepEqual(prep.user_warnings, [userWarning.message_vi]);
    assert.deepEqual(prep.write_body, { sku: "GF393", path: "03_content/post_vi.txt", content: cleanPost, sku_pattern: st.sku_pattern });
    // An AI draft (d1-d3) is unchanged and marked post_source ai.
    const d1 = run(prepNode, { "Round loop state": st, "Verify drafts written": { drafts } }, { choice: "d1", answer_text: "" })[0].json;
    assert.deepEqual([d1.chosen_no, d1.chosen, d1.post_source, d1.user_warnings], [1, drafts[0], "ai", []]);
    assert.deepEqual(d1.write_body, { sku: "GF393", path: "03_content/post_vi.txt", content: drafts[0].text_vi, sku_pattern: st.sku_pattern });
    // The same downstream nodes run: post_vi.txt, the quick replies written from this post, the done notice, khmer_translation.
    assert.deepEqual(targets(wf, "Prepare chosen post"), [["Write post_vi.txt"]]);
    assert.deepEqual(run(nodeOf(wf, "Verify post written"), { "Prepare chosen post": prep }, { statusCode: 200 })[0].json, prep);
    const req = run(nodeOf(wf, "Build quick reply Gemini request"), { "Round loop state": st, "Build drafts Gemini request": build, "Prepare chosen post": prep, "Drafts context": ok({ variables: { allowed_numbers: "18650" }, allowed_numbers: ["18650"] }) }, {})[0].json;
    assert.equal(req.prompt_base, `C=${cleanPost} B={"name":"Túi"} HP=có CR=hỏi khách chọn màu nào`);
    const verify = nodeOf(wf, "Verify quick replies written");
    const done = run(verify, { "Round loop state": st, "Prepare chosen post": prep, "Build drafts Gemini request": build, "Write quick_reply_1_vi.txt": { statusCode: 200 } }, { statusCode: 200 })[0].json;
    assert.match(done.notice_text, /^✅ SKU GF393: đã nhận bài Bắp Đại Ca sửa và viết xong 2 tin mẫu trả lời\.\nĐã lưu 03_content\/post_vi\.txt/);
    assert.match(done.notice_text, /Trạng thái: translating\.\nCảnh báo khung bài \(vẫn đi tiếp\):\n- Bài có 301 ký tự, vượt tối đa 280 ký tự\.$/);
    assert.deepEqual([done.post_source, done.user_warnings], ["user", [userWarning.message_vi]]);
    const quiet = run(verify, { "Round loop state": st, "Prepare chosen post": { ...prep, user_warnings: [] }, "Build drafts Gemini request": build, "Write quick_reply_1_vi.txt": { statusCode: 200 } }, { statusCode: 200 })[0].json;
    assert.doesNotMatch(quiet.notice_text, /Cảnh báo/);
    const khmer = run(nodeOf(wf, "Prepare khmer_translation input"), { "Verify quick replies written": done }, {})[0].json;
    assert.deepEqual(khmer, { sku: "GF393", post_source: "user", user_warnings: [userWarning.message_vi] });
    const aiDone = run(verify, { "Round loop state": st, "Prepare chosen post": d1, "Build drafts Gemini request": build, "Write quick_reply_1_vi.txt": { statusCode: 200 } }, { statusCode: 200 })[0].json;
    assert.match(aiDone.notice_text, /^✅ SKU GF393: đã chọn Bài 1 \(giới thiệu tính năng\) và viết xong 2 tin mẫu trả lời\.\nĐã lưu 03_content\/post_vi\.txt, quick_reply_1_vi\.txt, quick_reply_2_vi\.txt\. Trạng thái: translating\.$/);
    assert.deepEqual(run(nodeOf(wf, "Prepare khmer_translation input"), { "Verify quick replies written": aiDone }, {})[0].json, { sku: "GF393", post_source: "ai", user_warnings: [] });
  });

  it("Viết lại: host_bridge decides the next round; past max_content_rounds the SKU is blocked with a Vietnamese message", async () => {
    const wf = await load("content_writing");
    assert.deepEqual(body(nodeOf(wf, "Next content round"), { "Round loop state": st }, {}), { round: 2, max_content_rounds: 3 });
    const node = nodeOf(wf, "Check content rounds left");
    const refs = { "Round loop state": st, "Unpack draft choice": { choice: "fb", answer_text: "ngắn hơn <i>" } };
    const more = run(node, refs, ok({ has_more: true, next_round: 3 }))[0].json;
    assert.equal(more.has_more, true);
    assert.equal(more.next_state.round, 3);
    assert.equal(more.next_state.drafts_prompt, st.drafts_prompt);
    assert.throws(() => run(node, refs, { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/logic\/next-content-round: HTTP 502/);
    const last = run(node, refs, ok({ has_more: false, next_round: 4 }))[0].json;
    const alert = run(nodeOf(wf, "Build content fallback alert"), {}, last)[0].json;
    assert.match(alert.notice_text, /SKU GF393 đã dùng hết 3 vòng viết bài/);
    assert.match(alert.notice_text, /ngắn hơn &lt;i&gt;/);
    assert.match(alert.notice_text, /\/retry GF393/);
    assert.equal(alert.last_error, "Quá 3 vòng viết bài — chờ /retry");
    assert.deepEqual(nodeOf(wf, "Block SKU max content rounds").parameters.columns.value, {
      status: "blocked",
      status_before_block: "content_review",
      last_error: "={{ $json.last_error }}",
    });
    assert.deepEqual(
      wf.connections["Advance content round"].main[0].map((t) => t.node),
      ["Round loop state"],
    );
    assert.deepEqual(run(nodeOf(wf, "Advance content round"), {}, more)[0].json, more.next_state);
  });

  it("the SKU row follows content -> content_review -> translating with content_round", async () => {
    const wf = await load("content_writing");
    assert.deepEqual(nodeOf(wf, "Mark SKU content round").parameters.columns.value, { status: "content", content_round: "={{ $json.round }}", last_error: "" });
    const review = nodeOf(wf, "Mark SKU content_review").parameters.columns.value;
    assert.equal(review.status, "content_review");
    assert.match(review.content_round, /Round loop state.*\.round/);
  });
});

describe("content_writing is started after the images and by /retry (P4 Task 10)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));

  it("image_generation starts content_writing for the SKU once it is marked content, without waiting for it", async () => {
    const wf = await load("image_generation");
    const content = await load("content_writing");
    assert.ok(typeof content.id === "string" && content.id !== "");
    assert.deepEqual(targets(wf, "Mark SKU content"), [["Send content ready notice", "Track task"]], "Track task: TSK-1 side branch (Task 5)");
    assert.deepEqual(targets(wf, "Send content ready notice"), [["Prepare content_writing input"]]);
    assert.deepEqual(targets(wf, "Prepare content_writing input"), [["Start content writing"]]);
    const start = nodeOf(wf, "Start content writing");
    assert.equal(start.parameters.workflowId.value, content.id);
    assert.equal(start.parameters.options.waitForSubWorkflow, false);
    const prep = nodeOf(wf, "Prepare content_writing input");
    const out = new Function("$", "$input", prep.parameters.jsCode)(
      (name) => {
        assert.equal(name, "Approved done");
        return { first: () => ({ json: { outcome: "ok", sku: "GF393", chat_id: "1", notice_text: "x" } }) };
      },
      { first: () => ({ json: { ok: true } }) },
    );
    assert.deepEqual(out, [{ json: { sku: "GF393" } }]);
  });

  it("telegram_poller sends kind retry_content to a reset to content and a fresh content_writing run", async () => {
    const wf = await load("telegram_poller");
    const content = await load("content_writing");
    const routeKind = nodeOf(wf, "Route kind");
    const keys = routeKind.parameters.rules.values.map((r) => r.outputKey);
    const index = keys.indexOf("retry_content");
    assert.ok(index >= 0);
    const outs = targets(wf, "Route kind");
    assert.deepEqual(outs[index], ["Reset SKU for content retry"]);
    assert.deepEqual(outs[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    assert.deepEqual(nodeOf(wf, "Reset SKU for content retry").parameters.columns.value, { status: "content", last_error: "" });
    assert.deepEqual(targets(wf, "Reset SKU for content retry"), [["Build content retry input"]]);
    assert.deepEqual(targets(wf, "Build content retry input"), [["Start content writing (retry)"]]);
    const start = nodeOf(wf, "Start content writing (retry)");
    assert.equal(start.parameters.workflowId.value, content.id);
    assert.equal(start.parameters.mode, "each");
    assert.equal(start.parameters.options.waitForSubWorkflow, false);
    assert.deepEqual(targets(wf, "Send content retry notice"), []);
    const build = nodeOf(wf, "Build content retry input");
    const out = new Function("$", "$input", build.parameters.jsCode)(
      () => ({ item: { json: { kind: "retry_content", sku: "GF393", start_round: 2, chat_id: "7" } } }),
      { item: { json: {} } },
    );
    assert.deepEqual(out.json, { sku: "GF393", start_round: 2, chat_id: "7", notice_text: "🔄 Đang chạy lại bước viết bài cho SKU GF393 (vòng 2)..." });
  });

  it("Viết lại (fb) on a content approval: host_bridge picks the question and the awaiting state; the ask branch sends and writes them", async () => {
    // The question per stage and awaiting_text:fb:<update_id> are proven in host_bridge/test/telegram-callback.test.ts (TGL-6).
    const wf = await load("telegram_poller");
    const press = {
      update_id: 3,
      callback_query: { id: "q", data: "a:abc12345:fb", message: { chat: { id: 7 }, message_id: 9, text: "Bài 3", reply_markup: { inline_keyboard: [[{ text: "Viết lại", callback_data: "a:abc12345:fb" }]] } } },
    };
    const row = { approval_id: "abc12345", sku: "GF393", stage: "content", state: "waiting", resume_url: "http://n8n:5678/webhook-waiting/1?signature=s" };
    const [item] = new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
      (name) => {
        if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
        if (name === "Load approvals") return { all: () => [{ json: row }] };
        if (name === "Telegram update") return forwardedUpdate(press);
        return { all: () => [] };
      },
      noInput,
    ).map((i) => i.json);
    assert.deepEqual([item.kind, item.approvals, item.query.message.reply_markup], ["callback_raw", [row], press.callback_query.message.reply_markup]);
    assert.equal(nodeOf(wf, "Ask for text").parameters.text, "={{ $('Merge callback route').item.json.question }}");
    assert.equal(nodeOf(wf, "Mark awaiting text").parameters.columns.value.state, "={{ $('Merge callback route').item.json.new_state }}");
  });
});

describe("khmer_translation workflow (P4 Task 11, KM-1)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  /** Fake `$`: an array value is the list of items of that node, anything else its single item. */
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const input = (json) => {
    const list = Array.isArray(json) ? json : [json];
    return { first: () => ({ json: list[0] }), all: () => list.map((j) => ({ json: j })), item: { json: list[0] } };
  };
  const run = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(json));
  const body = (node, refs, json) => {
    const expr = node.parameters.jsonBody;
    assert.ok(expr.startsWith("={{") && expr.endsWith("}}"), node.name);
    return JSON.parse(new Function("$", "$json", `return (${expr.slice(3, -2)});`)(fake(refs), json));
  };
  const ok = (b) => ({ statusCode: 200, body: b });
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));

  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
  const cfg = {
    sku: "GF393",
    sku_pattern: PATTERN,
    chat_id: "77",
    text_model: "gemini-text",
    fanpages: [{ fanpage: "golden_home" }, { fanpage: "homehub" }],
    price: 29,
    price_text: "$29",
    promo_vi: "Giảm 30% cho 50 khách đầu tiên",
    has_promo: true,
    source_files: { post_vi: "03_content/post_vi.txt", intro_vi: "03_content/quick_reply_1_vi.txt", offer_vi: "03_content/quick_reply_2_vi.txt" },
  };
  const source_vi = { post_vi: "Túi gọn nhẹ.", intro_vi: "Chào #{FULL_NAME}", offer_vi: "{PROMO} {PRICE} nhắn ngay", promo_vi: cfg.promo_vi };
  const st = { ...cfg, translate_prompt: "P={{post_vi}} I={{intro_vi}} O={{offer_vi}} R={{promo_vi}}", source_vi };
  const pages = [
    { fanpage: "golden_home", fill_body: { texts: {}, values: { PRICE: 29 } }, append_base: { sku: "GF393", sku_pattern: PATTERN }, check_base: { sku: "GF393", price: 29, allowed_numbers: [cfg.promo_vi] }, promo_km: "បញ្ចុះ 30%" },
    { fanpage: "homehub", fill_body: { texts: {}, values: { PRICE: 29 } }, append_base: { sku: "GF393", sku_pattern: PATTERN }, check_base: { sku: "GF393", price: 29, allowed_numbers: [] }, promo_km: "បញ្ចុះ 30%" },
  ];
  const filled = { post_km: "កាបូប", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "តម្លៃ $29" };

  it("is wired like the other workflows: error handler, host_bridge credential, settings model, routes", async () => {
    const wf = await load("khmer_translation");
    const imageGeneration = await load("image_generation");
    assert.equal(wf.name, "khmer_translation");
    assert.equal(wf.settings.errorWorkflow, imageGeneration.settings.errorWorkflow);
    assert.equal(nodeOf(wf, "When called").type, "n8n-nodes-base.executeWorkflowTrigger");
    assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, "node ids are unique");
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.httpRequest")) {
      assert.ok(n.parameters.url.startsWith("http://host.docker.internal:8790/"), n.name);
      assert.equal(n.credentials?.httpHeaderAuth?.name, "host_bridge_secret", n.name);
    }
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.telegram")) {
      assert.equal(n.credentials?.telegramApi?.name, "telegram_bot", n.name);
      assert.equal(n.parameters.additionalFields.parse_mode, "HTML", n.name);
    }
    const gemini = wf.nodes.filter((x) => x.parameters.url?.endsWith("/gemini/generate"));
    assert.equal(gemini.length, 2, "one translation call and one retry");
    for (const n of gemini) assert.match(n.parameters.jsonBody, /model: \$json\.text_model/, n.name);
    assert.equal(nodeOf(wf, "Read translate prompt").parameters.jsonBody, '={"path":"prompts/translate_khmer.md"}');
    assert.equal(nodeOf(wf, "Read fanpages").parameters.jsonBody, '={"path":"fanpages.json"}');
    const urls = new Set(wf.nodes.map((n) => n.parameters.url).filter(Boolean).map((url) => url.replace("http://host.docker.internal:8790", "")));
    for (const route of [
      "/files/read-sop",
      "/files/read-json",
      "/files/read-text",
      "/logic/check-khmer-input",
      "/logic/parse-ai-reply",
      "/logic/validate-ai",
      "/logic/build-retry-prompt",
      "/logic/khmer-fanpage-inputs",
      "/logic/fill-templates",
      "/logic/append-sku",
      "/logic/check-khmer",
      "/logic/khmer-results",
      "/files/write-text",
    ]) {
      assert.ok(urls.has(route), route);
    }
  });

  it("keeps no business rule in its Code nodes (decision 0008)", async () => {
    const wf = await load("khmer_translation");
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.code")) {
      assert.doesNotMatch(n.parameters.jsCode, /policy_km \?|policy_vi|sell_price|new RegExp|normali[sz]e|\$29|\{PRICE\}|\{POLICY\}|\{PROMO\}|layout ===|fanpages\.length [<>=]/, n.name);
      assert.ok(n.parameters.jsCode.split("\n").length < 60, n.name);
    }
  });

  it("Check Khmer input sends the SKU row, the brief and fanpages.json; a refusal from host_bridge is thrown untagged, other errors tagged", async () => {
    const wf = await load("khmer_translation");
    const refs = {
      "Load settings": [{ key: "telegram_chat_id", value: "77" }],
      "When called": { sku: "gf393" },
      "Load skus": [{ sku: "H018" }, { sku: "GF393", status: "translating" }],
      "Read brief": ok({ content: { sell_price_usd: { value: 29 } } }),
      "Read fanpages": ok({ text: "{}" }),
    };
    assert.deepEqual(body(nodeOf(wf, "Check Khmer input"), refs, {}), {
      sku: "gf393",
      settings: { telegram_chat_id: "77" },
      sku_row: { sku: "GF393", status: "translating" },
      brief: { sell_price_usd: { value: 29 } },
      fanpages_json_text: "{}",
    });
    const missing = body(nodeOf(wf, "Check Khmer input"), { ...refs, "Read brief": { statusCode: 404 } }, {});
    assert.equal(missing.brief, null);

    const node = nodeOf(wf, "Validate input and config");
    const vrefs = { "When called": { sku: "gf393" }, "Read translate prompt": ok({ text: "PROMPT" }) };
    const out = run(node, vrefs, ok({ ok: true, config: cfg }))[0].json;
    assert.deepEqual(out, { ...cfg, translate_prompt: "PROMPT" });
    const refusal = { ok: false, error: { code: "STATUS_NOT_TRANSLATING", message_vi: "SKU GF393 đang ở trạng thái waiting_video, chỉ dịch Khmer khi trạng thái là translating.", action_vi: "" } };
    assert.throws(
      () => run(node, vrefs, ok(refusal)),
      (error) => !error.message.includes("[sku=") && error.message.includes("waiting_video"),
    );
    assert.throws(() => run(node, vrefs, ok({ ok: false, error: { code: "CHAT_MISSING", message_vi: "[sku=GF393] Thiếu chat", action_vi: "" } })), /^Error: \[sku=GF393\] Thiếu chat$/);
    assert.throws(() => run(node, vrefs, { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/logic\/check-khmer-input: HTTP 502/);
    assert.throws(() => run(node, { ...vrefs, "Read translate prompt": { statusCode: 404, body: { error: { message_vi: "thiếu" } } } }, ok({ ok: true, config: cfg })), /\[sku=GF393\] Không đọc được file SOP prompts\/translate_khmer\.md: thiếu/);
  });

  it("reads the three Vietnamese files content_writing saved; a missing or empty file is a tagged error", async () => {
    const wf = await load("khmer_translation");
    assert.deepEqual(body(nodeOf(wf, "Read quick_reply_2_vi.txt"), { "Validate input and config": cfg }, {}), { sku: "GF393", path: "03_content/quick_reply_2_vi.txt", sku_pattern: PATTERN });
    assert.deepEqual(targets(wf, "Validate input and config"), [["Read post_vi.txt"]]);
    const node = nodeOf(wf, "Collect Vietnamese texts");
    const refs = (third) => ({
      "Validate input and config": st,
      "Read post_vi.txt": ok({ text: source_vi.post_vi }),
      "Read quick_reply_1_vi.txt": ok({ text: source_vi.intro_vi }),
      "Read quick_reply_2_vi.txt": third,
    });
    assert.deepEqual(run(node, refs(ok({ text: source_vi.offer_vi })), {})[0].json.source_vi, source_vi);
    assert.throws(() => run(node, refs({ statusCode: 404, body: { error: { message_vi: "Không thấy file" } } }), {}), /\[sku=GF393\] Không đọc được 03_content\/quick_reply_2_vi\.txt: Không thấy file/);
    assert.throws(() => run(node, refs(ok({ text: "  " })), {}), /\[sku=GF393\] File 03_content\/quick_reply_2_vi\.txt đang trống/);
  });

  it("translates once: the prompt holds the 4 Vietnamese texts, validation gets source_vi and has_promo, one retry then a tagged block", async () => {
    const wf = await load("khmer_translation");
    const req = run(nodeOf(wf, "Build translation Gemini request"), { "Collect Vietnamese texts": st }, {})[0].json;
    assert.equal(req.prompt_base, `P=${source_vi.post_vi} I=${source_vi.intro_vi} O=${source_vi.offer_vi} R=${cfg.promo_vi}`);
    assert.deepEqual(req.gemini_body.generationConfig.responseSchema.required, ["post_km", "intro_km", "offer_km", "promo_km"]);
    const vbody = body(nodeOf(wf, "Validate translation (try 1)"), { "Build translation Gemini request": req }, { ai_payload: { post_km: "x" } });
    assert.deepEqual(vbody, { schema: "translation", payload: { post_km: "x" }, source_vi, has_promo: true });
    assert.deepEqual(body(nodeOf(wf, "Validate translation (try 2)"), { "Build translation Gemini request": req }, { ai_payload: null }).source_vi, source_vi);
    const pbody = body(nodeOf(wf, "Parse AI reply translation (try 1)"), { "Build translation Gemini request": req }, { statusCode: 200, body: { candidates: [] } });
    assert.deepEqual(pbody, { relay: { statusCode: 200, body: { candidates: [] }, error: null }, sku: "GF393", step: "translate_khmer", try_num: 1 });

    const parse = nodeOf(wf, "Parse Gemini translation (try 1)");
    const usage = { key_index: 1, pool: 2, prompt_tokens: 1, candidate_tokens: 1, thought_tokens: 0, total_tokens: 2 };
    assert.deepEqual(run(parse, { "Build translation Gemini request": req }, ok({ ok: true, payload: { a: 1 }, finish_reason: "STOP", usage }))[0].json, { sku: "GF393", ai_payload: { a: 1 }, finish_reason: "STOP", model: null });
    assert.throws(() => run(parse, { "Build translation Gemini request": req }, { statusCode: 500 }), /\[sku=GF393\] Lỗi gọi \/logic\/parse-ai-reply: HTTP 500/);
    assert.throws(() => run(parse, { "Build translation Gemini request": req }, ok({ ok: false, error: { code: "GEMINI_RELAY_FAILED" } })), /\[sku=GF393\] .*GEMINI_RELAY_FAILED/);

    assert.deepEqual(targets(wf, "If translation valid"), [["Pass valid translation (try 1)"], ["Build retry translation prompt"]]);
    assert.deepEqual(targets(wf, "Pass valid translation (try 1)"), [["Khmer fanpage inputs"]]);
    assert.deepEqual(targets(wf, "Require valid translation"), [["Khmer fanpage inputs"]]);
    const retry = body(nodeOf(wf, "Build retry translation prompt"), {
      "Build translation Gemini request": req,
      "Parse Gemini translation (try 1)": { sku: "GF393", ai_payload: null, finish_reason: "MAX_TOKENS" },
      "Check translation valid (try 1)": { ok: false, errors: [{ code: "FIELD_INVALID", path: "post_km", message_vi: "rỗng" }] },
    }, {});
    assert.equal(retry.previous_finish_reason, "MAX_TOKENS");
    assert.match(retry.intro, /schema translation/);
    const require = nodeOf(wf, "Require valid translation");
    const parsed2 = { "Parse Gemini translation (try 2)": { sku: "GF393", ai_payload: { post_km: "x" } } };
    assert.deepEqual(run(require, parsed2, ok({ ok: true, errors: [] }))[0].json, { ai_payload: { post_km: "x" } });
    assert.throws(() => run(require, parsed2, ok({ ok: false, errors: [{ path: "offer_km", message_vi: "thiếu {PRICE}" }] })), /\[sku=GF393\] Bản dịch Khmer AI trả về sai định dạng sau 2 lần gọi: offer_km: thiếu \{PRICE\}/);
    assert.throws(() => run(require, parsed2, { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/logic\/validate-ai cho bản dịch Khmer \(lần 2\)/);
  });

  it("fills, appends (SKU) and checks once per fanpage, pairing every answer with its fanpage", async () => {
    const wf = await load("khmer_translation");
    const translation = { post_km: "កាបូប", intro_km: "សួស្តី #{FULL_NAME}", offer_km: "{PROMO} {PRICE}", promo_km: "បញ្ចុះ 30%" };
    assert.deepEqual(body(nodeOf(wf, "Khmer fanpage inputs"), { "Collect Vietnamese texts": st }, { ai_payload: translation }), {
      sku: "GF393",
      sku_pattern: PATTERN,
      translation,
      fanpages: cfg.fanpages,
      price: 29,
      promo_vi: cfg.promo_vi,
      post_vi: st.source_vi.post_vi,
      user_numbers: [],
      user_figures: [],
      has_promo: true,
    });
    // The whole figures of the confirmed image facts go on to the check of every fanpage (INT-5, amend 2026-12-11).
    const withFigures = body(nodeOf(wf, "Khmer fanpage inputs"), { "Collect Vietnamese texts": { ...st, user_figures: ["1 l", "5.4"] } }, { ai_payload: translation });
    assert.deepEqual(withFigures.user_figures, ["1 l", "5.4"]);
    const split = nodeOf(wf, "Split fanpages");
    assert.deepEqual(run(split, { "Collect Vietnamese texts": st }, ok({ items: pages })).map((i) => i.json.fanpage), ["golden_home", "homehub"]);
    assert.throws(() => run(split, { "Collect Vietnamese texts": st }, ok({ items: [] })), /\[sku=GF393\] Lỗi gọi \/logic\/khmer-fanpage-inputs/);
    for (const name of ["Fill templates", "Append SKU", "Check Khmer", "Write Khmer files"]) {
      assert.notEqual(nodeOf(wf, name).executeOnce, true, `${name} runs once per item`);
    }
    assert.deepEqual(nodeOf(wf, "Write Khmer files").parameters.options.batching, { batch: { batchSize: 1, batchInterval: 0 } }, "files are written one by one, checks.json last");

    const fills = [ok({ ok: true, filled, unfilled_placeholders: [], errors: [] }), ok({ ok: false, filled: { ...filled, offer_km: "{PROMO} តម្លៃ $29" }, errors: [{ code: "PLACEHOLDER_UNFILLED" }] })];
    const appendItems = run(nodeOf(wf, "Prepare append SKU"), { "Collect Vietnamese texts": st, "Split fanpages": pages }, fills).map((i) => i.json);
    assert.deepEqual(appendItems.map((i) => i.append_body), [
      { text: "កាបូប", sku: "GF393", sku_pattern: PATTERN },
      { text: "កាបូប", sku: "GF393", sku_pattern: PATTERN },
    ]);
    assert.throws(() => run(nodeOf(wf, "Prepare append SKU"), { "Collect Vietnamese texts": st, "Split fanpages": pages }, [fills[0], { statusCode: 500 }]), /\[sku=GF393\] Lỗi gọi \/logic\/fill-templates cho fanpage homehub: HTTP 500/);

    const appends = [ok({ ok: true, text: "កាបូប\n\n(GF393)", errors: [] }), ok({ ok: true, text: "កាបូប\n\n(GF393)", errors: [] })];
    const checkItems = run(nodeOf(wf, "Prepare Khmer check"), { "Collect Vietnamese texts": st, "Split fanpages": pages, "Prepare append SKU": appendItems }, appends).map((i) => i.json);
    assert.deepEqual(checkItems[0].check_body, {
      sku: "GF393",
      price: 29,
      allowed_numbers: [cfg.promo_vi],
      texts: { post_km: "កាបូប\n\n(GF393)", intro_km: filled.intro_km, offer_km: filled.offer_km, promo_km: "បញ្ចុះ 30%" },
    });
    assert.deepEqual(checkItems[1].check_body.allowed_numbers, [], "each fanpage keeps its own check_base");
    assert.throws(() => run(nodeOf(wf, "Prepare Khmer check"), { "Collect Vietnamese texts": st, "Split fanpages": pages, "Prepare append SKU": appendItems }, [appends[0]]), /append-sku cho fanpage homehub/);

    const wrong = { ok: false, errors: [{ code: "KHMER_MONEY_NOT_PRICE", text: "post_km", message_vi: "số lạ 2027", action_vi: "dịch lại" }] };
    const collected = run(nodeOf(wf, "Collect Khmer checks"), { "Collect Vietnamese texts": st, "Prepare Khmer check": checkItems }, [ok({ ok: true, errors: [] }), ok(wrong)])[0].json.results_body;
    assert.equal(collected.sku, "GF393");
    assert.equal(collected.price, 29);
    assert.deepEqual(collected.expected_fanpages, ["golden_home", "homehub"]);
    assert.ok(!Number.isNaN(Date.parse(collected.now)));
    assert.deepEqual(collected.results.map((r) => [r.fanpage, r.check.ok]), [["golden_home", true], ["homehub", false]]);
    assert.equal(collected.results[1].fill.ok, false);
    assert.throws(() => run(nodeOf(wf, "Collect Khmer checks"), { "Collect Vietnamese texts": st, "Prepare Khmer check": checkItems }, [ok({ ok: true, errors: [] }), { statusCode: 401 }]), /check-khmer cho fanpage homehub: HTTP 401/);
  });

  it("a failing check (a deliberately wrong number) blocks the SKU before any write: the node throws and no write node is reachable without passing it", async () => {
    const wf = await load("khmer_translation");
    const node = nodeOf(wf, "Require Khmer checks pass");
    const refs = { "Collect Vietnamese texts": st };
    const blocked = {
      ok: false,
      layout: "per_fanpage",
      files: [],
      checks: { fanpages: [{ fanpage: "homehub", ok: false, errors: [{ code: "KHMER_MONEY_NOT_PRICE" }] }] },
      message_vi: "[sku=GF393] Bản dịch Khmer không qua kiểm tra KM-2, chưa ghi file nào. homehub: KHMER_MONEY_NOT_PRICE (post_km) số lạ 2027",
      action_vi: "Gõ /retry GF393.",
    };
    assert.throws(() => run(node, refs, ok(blocked)), /^Error: \[sku=GF393\] Bản dịch Khmer không qua kiểm tra KM-2, chưa ghi file nào\. homehub: KHMER_MONEY_NOT_PRICE .*\/retry GF393/);
    assert.throws(() => run(node, refs, ok({ ...blocked, message_vi: "không đạt", action_vi: "" })), /^Error: \[sku=GF393\] không đạt$/, "an untagged message is still tagged so the SKU is blocked");
    assert.throws(() => run(node, refs, { statusCode: 500 }), /\[sku=GF393\] Lỗi gọi \/logic\/khmer-results: HTTP 500/);
    assert.throws(() => run(node, refs, ok({ ok: true, files: [] })), /\[sku=GF393\] host_bridge không trả file Khmer nào/);
    const files = [
      { path: "03_content/post_km.txt", content: "a\n\n(GF393)" },
      { path: "03_content/checks.json", content: "{}\n" },
    ];
    const writes = run(node, refs, ok({ ok: true, layout: "single", files, checks: { fanpages: [] } })).map((i) => i.json);
    assert.deepEqual(writes, files.map((f) => ({ path: f.path, write_body: { sku: "GF393", path: f.path, content: f.content, sku_pattern: PATTERN } })));

    // Graph: from the trigger, nothing that writes a file or changes the SKU row is reachable without going through the gate.
    const gate = "Require Khmer checks pass";
    const seen = new Set();
    const queue = ["When called"];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name) || name === gate) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    const writers = wf.nodes.filter((n) => /\/files\/write-/.test(n.parameters.url ?? "") || (n.type === "n8n-nodes-base.dataTable" && n.parameters.operation !== "get") || n.type === "n8n-nodes-base.telegram");
    assert.ok(writers.length >= 3);
    for (const n of writers) assert.ok(!seen.has(n.name), `${n.name} is only reachable after ${gate}`);
    assert.ok(seen.has("Check Khmer") && seen.has("Khmer results"), "the checks run before the gate");
    assert.deepEqual(targets(wf, gate), [["Write Khmer files"]]);
  });

  it("after the writes the SKU goes to waiting_video (the video check is P5) and a Vietnamese notice is sent; a failed write is a tagged error", async () => {
    const wf = await load("khmer_translation");
    const node = nodeOf(wf, "Verify Khmer files written");
    const writes = [{ path: "03_content/golden_home/post_km.txt" }, { path: "03_content/checks.json" }];
    const refs = { "Collect Vietnamese texts": st, "Require Khmer checks pass": writes };
    const done = run(node, refs, [ok({}), ok({})])[0].json;
    assert.equal(done.sku, "GF393");
    assert.equal(done.chat_id, "77");
    assert.match(done.notice_text, /SKU GF393: đã dịch Khmer và qua kiểm tra KM-2 cho fanpage golden_home, homehub/);
    assert.match(done.notice_text, /03_content\/golden_home\/post_km\.txt, 03_content\/checks\.json/);
    assert.match(done.notice_text, /Trạng thái: waiting_video\..*P5.*ready/);
    assert.doesNotMatch(done.notice_text, /model dự phòng/);
    const lite = run(node, { ...refs, "Parse Gemini translation (try 1)": { model: "gemini-3.5-flash-lite" } }, [ok({}), ok({})])[0].json;
    assert.match(lite.notice_text, /⚠️ Bản Khmer dịch bằng model dự phòng gemini-3\.5-flash-lite/);
    const same = run(node, { ...refs, "Parse Gemini translation (try 1)": { model: st.text_model } }, [ok({}), ok({})])[0].json;
    assert.doesNotMatch(same.notice_text, /model dự phòng/);
    assert.throws(() => run(node, refs, [ok({}), { statusCode: 500, body: { error: { message_vi: "đĩa đầy" } } }]), /\[sku=GF393\] Không ghi được 03_content\/checks\.json: đĩa đầy/);
    // Task 8 (TXT-3): the skus write is post 01's, behind the post gate (post NN ends its task instead).
    // KQT-11 (Task 9): the post gate is reached through the task-alive gate (a cancelled task writes nothing).
    assert.deepEqual(targets(wf, "Verify Khmer files written"), [["Load tasks (done)"]]);
    assert.deepEqual(targets(wf, "Task alive? (done)"), [["Main post? (done)"]]);
    assert.deepEqual(targets(wf, "Main post? (done)")[0], ["Mark SKU waiting_video"]);
    assert.deepEqual(nodeOf(wf, "Mark SKU waiting_video").parameters.columns.value, { status: "waiting_video", last_error: "" });
    assert.deepEqual(targets(wf, "Mark SKU waiting_video"), [["Send Khmer done notice", "Track task"]], "Track task: TSK-1 side branch (Task 5)");
    // P5 Task 4: the video is looked for right away, quietly (the notice above already says what to do).
    assert.deepEqual(targets(wf, "Send Khmer done notice"), [["Video watch input"]]);
    assert.deepEqual(run(nodeOf(wf, "Video watch input"), { "Collect Vietnamese texts": st }, {})[0].json, { sku: "GF393", quiet: true });
    assert.deepEqual(targets(wf, "Video watch input"), [["Start video watch"]]);
    assert.equal(nodeOf(wf, "Start video watch").parameters.options.waitForSubWorkflow, false);
  });
});

describe("video_watch workflow (P5 Task 4, VID-1, SCH-1)", () => {
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/video_watch.json", import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const input = (json) => ({ first: () => ({ json }), all: () => [{ json }] });
  const run = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(json));
  const ok = (body) => ({ statusCode: 200, body });
  const settings = [{ key: "telegram_chat_id", value: "77" }, { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" }];
  const skus = [{ sku: "GF393", name: "Túi", fanpages: '["steelman"]', status: "waiting_video" }];

  it("tells the schedule run from /video and from khmer_translation", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Run input");
    assert.deepEqual(run(node, {}, {})[0].json, { source: "schedule", sku: null, quiet: true });
    assert.deepEqual(run(node, { "When called": { sku: "gf393", kind: "video_watch" } }, {})[0].json, { source: "command", sku: "GF393", quiet: false });
    assert.deepEqual(run(node, { "When called": { sku: "GF393", quiet: true } }, {})[0].json, { source: "command", sku: "GF393", quiet: true });
  });

  it("Pick target answers a /video that cannot run, stays quiet otherwise, and takes the first target", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Pick target");
    const refs = (run) => ({ "Run input": run, "Load settings": settings, "Load skus": skus });
    const reply = run(node, refs({ source: "command", sku: "H013", quiet: false }), ok({ targets: [], reply_vi: "SKU H013 đang ở trạng thái scheduled" }));
    assert.deepEqual(reply[0].json, { kind: "reply", chat_id: "77", text: "SKU H013 đang ở trạng thái scheduled" });
    assert.deepEqual(run(node, refs({ source: "command", sku: "H013", quiet: true }), ok({ targets: [], reply_vi: "x" })), []);
    assert.deepEqual(run(node, refs({ source: "schedule", sku: null, quiet: true }), ok({ targets: [], reply_vi: null })), []);
    const target = run(node, refs({ source: "schedule", sku: null, quiet: true }), ok({ targets: ["GF393"], reply_vi: null }))[0].json;
    assert.deepEqual(target, { kind: "target", sku: "GF393", name: "Túi", fanpages: ["steelman"], chat_id: "77", quiet: true, sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" });
    assert.throws(() => run(node, refs({ source: "schedule", sku: null, quiet: true }), { statusCode: 502 }), /Lỗi gọi \/logic\/video-targets/);
  });

  it("Video decision: wait answers only a loud run, ask and use pass on", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Video decision");
    const target = { sku: "GF393", chat_id: "77", quiet: false };
    const refs = { "Pick target": target, "List videos": ok({}) };
    assert.deepEqual(run(node, refs, ok({ decision: "wait", message_vi: "chưa có video" }))[0].json, { kind: "reply", chat_id: "77", text: "chưa có video" });
    assert.deepEqual(run(node, { ...refs, "Pick target": { ...target, quiet: true } }, ok({ decision: "wait", message_vi: "x" })), []);
    const file = { name: "a.mp4", path: "video/a.mp4", bytes: 1 };
    assert.deepEqual(run(node, refs, ok({ decision: "use", file }))[0].json, { kind: "use", file });
    assert.equal(run(node, refs, ok({ decision: "ask", choices: [file], message_vi: "chọn" }))[0].json.kind, "ask");
  });

  it("an expired or unknown answer becomes a notice; a known one picks the video or the mode", async () => {
    const wf = await load();
    const target = { sku: "GF393", chat_id: "77" };
    const file = { name: "a.mp4", path: "video/a.mp4", bytes: 1 };
    const videoNode = nodeOf(wf, "Unpack video choice");
    const videoRefs = { "Pick target": target, "Video decision": { choices: [file] } };
    assert.deepEqual(run(videoNode, videoRefs, { choice: "v1" })[0].json, { kind: "use", file });
    assert.match(run(videoNode, videoRefs, { choice: "expired" })[0].json.text, /hết hạn.*\/video GF393/);
    const modeNode = nodeOf(wf, "Unpack schedule choice");
    // SCH-2: the post is always planned now; the buttons pick the camp schedule of run 01 (ADS-1).
    assert.deepEqual(run(modeNode, { "Pick target": target }, { choice: "next" })[0].json, { kind: "plan", mode: "now", camp_schedule: "tomorrow" });
    assert.deepEqual(run(modeNode, { "Pick target": target }, { choice: "now" })[0].json, { kind: "plan", mode: "now", camp_schedule: "now" });
    assert.match(run(modeNode, { "Pick target": target }, { choice: "expired" })[0].json.text, /lịch camp.*hết hạn/);
    assert.equal(nodeOf(wf, "Mark SKU scheduled").parameters.columns.value.schedule_mode, "={{ $('Unpack schedule choice').first().json.camp_schedule }}");
  });

  it("the schedule question reads the video from the saved SKU row, never from a node that may not have run", async () => {
    const wf = await load();
    const body = String(nodeOf(wf, "Schedule choice").parameters.jsonBody);
    assert.match(body, /\$\('Mark SKU ready'\)\.first\(\)\.json\.video_file/);
    assert.doesNotMatch(body, /Unpack video choice|Video decision|try\s*\{/);
  });

  it("only new slots are inserted; the SKU is then scheduled and told", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Slots to reserve");
    const refs = { "Pick target": { sku: "GF393", chat_id: "77" } };
    const slots = [
      { sku: "GF393", fanpage: "steelman", slot_at: "2026-11-27T00:05:00+07:00", already_reserved: false },
      { sku: "GF393", fanpage: "koko", slot_at: "2026-11-27T00:20:00+07:00", already_reserved: true },
    ];
    const out = run(node, refs, ok({ ok: true, slots, message_vi: "0:05 ngày 27/11" }));
    assert.deepEqual(out.map((i) => i.json), [{ write: true, slot_at: "2026-11-27T00:05:00+07:00", sku: "GF393", fanpage: "steelman", state: "reserved", message_vi: "0:05 ngày 27/11" }]);
    assert.deepEqual(run(node, refs, ok({ ok: true, slots: [slots[1]], message_vi: "m" }))[0].json, { write: false, message_vi: "m" });
    assert.throws(() => run(node, refs, ok({ ok: false, error: { message_vi: "Giờ sai", action_vi: "Sửa" } })), /\[sku=GF393\] Giờ sai Sửa/);
    const con = wf.connections;
    assert.deepEqual(con["Need insert"].main.map((o) => o.map((c) => c.node)), [["Insert slots"], ["Mark SKU scheduled"]]);
    assert.equal(nodeOf(wf, "Mark SKU scheduled").parameters.columns.value.status, "scheduled");
    assert.equal(nodeOf(wf, "Mark SKU ready").parameters.columns.value.video_file, "={{ $json.file.path }}");
    assert.equal(wf.settings.errorWorkflow, "y6By28m847mwyJwJ");
  });
});

describe("khmer_translation is started after content_writing and by /retry (P4 Task 11)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));

  it("content_writing starts khmer_translation for the SKU once it is marked translating and the notice is sent, without waiting for it", async () => {
    const wf = await load("content_writing");
    const khmer = await load("khmer_translation");
    assert.ok(typeof khmer.id === "string" && khmer.id !== "");
    assert.deepEqual(targets(wf, "Mark SKU translating"), [["Send content done notice", "Track task"]], "Track task: TSK-1 side branch (Task 5)");
    assert.deepEqual(targets(wf, "Send content done notice"), [["Prepare khmer_translation input"]]);
    assert.deepEqual(targets(wf, "Prepare khmer_translation input"), [["Start khmer translation"]]);
    const start = nodeOf(wf, "Start khmer translation");
    assert.equal(start.parameters.workflowId.value, khmer.id);
    assert.equal(start.parameters.options.waitForSubWorkflow, false);
    const prep = nodeOf(wf, "Prepare khmer_translation input");
    const out = new Function("$", "$input", prep.parameters.jsCode)(
      (name) => {
        assert.equal(name, "Verify quick replies written");
        return { first: () => ({ json: { sku: "GF393", chat_id: "1", notice_text: "x" } }) };
      },
      { first: () => ({ json: {} }) },
    );
    // TXT-4: an AI draft is marked post_source ai, without warnings.
    assert.deepEqual(out, [{ json: { sku: "GF393", post_source: "ai", user_warnings: [] } }]);
  });

  it("telegram_poller sends kind retry_translation to a reset to translating and a fresh khmer_translation run", async () => {
    const wf = await load("telegram_poller");
    const khmer = await load("khmer_translation");
    const routeKind = nodeOf(wf, "Route kind");
    const keys = routeKind.parameters.rules.values.map((r) => r.outputKey);
    const index = keys.indexOf("retry_translation");
    assert.ok(index >= 0);
    const outs = targets(wf, "Route kind");
    assert.equal(outs.length, keys.length + 1, "one output per rule plus the fallback");
    assert.deepEqual(outs[index], ["Reset SKU for translation retry"]);
    assert.deepEqual(outs[keys.indexOf("retry_content")], ["Reset SKU for content retry"], "the content retry keeps its branch");
    assert.deepEqual(outs[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    assert.deepEqual(nodeOf(wf, "Reset SKU for translation retry").parameters.columns.value, { status: "translating", last_error: "" });
    assert.deepEqual(targets(wf, "Reset SKU for translation retry"), [["Build translation retry input"]]);
    assert.deepEqual(targets(wf, "Build translation retry input"), [["Start khmer translation (retry)"]]);
    const start = nodeOf(wf, "Start khmer translation (retry)");
    assert.equal(start.parameters.workflowId.value, khmer.id);
    assert.equal(start.parameters.mode, "each");
    assert.equal(start.parameters.options.waitForSubWorkflow, false);
    assert.deepEqual(targets(wf, "Start khmer translation (retry)"), [["Send translation retry notice"]]);
    assert.deepEqual(targets(wf, "Send translation retry notice"), []);
    const build = nodeOf(wf, "Build translation retry input");
    const out = new Function("$", "$input", build.parameters.jsCode)(
      (name) => {
        assert.equal(name, "Merge command route");
        return { item: { json: { kind: "retry_translation", sku: "GF393", chat_id: " 7 " } } };
      },
      { item: { json: {} } },
    );
    assert.deepEqual(out.json, { sku: "GF393", chat_id: "7", notice_text: "🔄 Đang chạy lại bước dịch Khmer cho SKU GF393..." });
  });
});

describe("telegram_poller replies for /video (P5 inspect)", () => {
  it("answers a /video without a valid SKU with the right syntax and lists /video among the commands", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8"));
    const code = wf.nodes.find((n) => n.name === "Build reply").parameters.jsCode;
    const reply = (route) => new Function("$", "$input", code)((name) => ({ item: { json: route }, first: () => ({ json: route }), all: () => [] }), { item: { json: {} } })?.json?.text;
    assert.match(String(reply({ command: "video_bad", arg: "x", chat_id: "1", known: true, supported: true })), /Dùng: \/video A0123/);
    assert.match(String(reply({ command: "zzz", arg: "", chat_id: "1", known: false })), /\/video A0123/);
  });
});

describe("image prompts on Telegram (IMG-4, amend 2026-12-02)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => wf.nodes.find((n) => n.name === name);
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));

  it("the review message has a Lấy prompt button", async () => {
    const wf = await load("image_generation");
    assert.match(nodeOf(wf, "Build approval prompt").parameters.jsCode, /\{ label: 'Lấy prompt', choice: 'prompt' \}/);
  });

  it("the Lấy prompt button becomes a prompt request and leaves the approval waiting", async () => {
    // host_bridge's /logic/route-callback answers action prompt without new_state (host_bridge/test/telegram-callback.test.ts);
    // Merge callback route makes it kind prompt, which is not an approval update: no approvals row is written.
    const wf = await load("telegram_poller");
    const merged = new Function("$", "$input", nodeOf(wf, "Merge callback route").parameters.jsCode)(
      () => ({ item: { json: { update_id: 3, chat_id: "7", query: { id: "q" } } } }),
      { item: { json: { statusCode: 200, body: { item: { action: "prompt", sku: "GF393", image_no: null, chat_id: "7", callback_query_id: "q", buttons: [] } } } } },
    ).json;
    assert.equal(merged.kind, "prompt");
    assert.ok(!("new_state" in merged));
    const left = nodeOf(wf, "Approval update?").parameters.conditions.conditions[0].leftValue;
    assert.equal(new Function("$json", `return (${left.slice(3, -2)});`)(merged), false);
  });

  it("kind prompt asks host_bridge and sends one message per text (host_bridge already answered the button)", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("prompt")], ["Prompt from button?"]);
    assert.deepEqual(targets(wf, "Route kind")[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    assert.deepEqual(targets(wf, "Prompt from button?"), [["Get prompts"], ["Get prompts"]]);
    assert.equal(nodeOf(wf, "Answer prompt button"), undefined);
    assert.match(nodeOf(wf, "Get prompts").parameters.url, /\/files\/image-prompts$/);
    assert.deepEqual(targets(wf, "Get prompts"), [["Build prompt replies"]]);
    // TSK-2 (piece B): one item per message, sent through the relay (keyboard on the last one), plain Telegram as fallback.
    assert.deepEqual(targets(wf, "Build prompt replies"), [["Send prompt (relay)"]]);
    assert.deepEqual(targets(wf, "Send prompt"), []);
    const build = (res) =>
      new Function("$", "$input", nodeOf(wf, "Build prompt replies").parameters.jsCode)(() => ({ itemMatching: () => ({ json: { chat_id: "7" } }) }), { all: () => [{ json: res }] }).map((i) => i.json);
    assert.deepEqual(build({ statusCode: 200, body: { ok: true, messages: ["a <b>", "c"] } }).map((m) => m.text), ["a &lt;b&gt;", "c"]);
    assert.deepEqual(build({ statusCode: 200, body: { ok: false, message_vi: "chưa có prompt" } }).map((m) => m.text), ["chưa có prompt"]);
    assert.deepEqual(build({ statusCode: 404, body: { error: { message_vi: "Không thấy thư mục SKU X." } } }).map((m) => m.text), ["Không thấy thư mục SKU X."]);
  });

  it("/prompt with a bad argument gets the usage reply", async () => {
    const wf = await load("telegram_poller");
    const code = nodeOf(wf, "Build reply").parameters.jsCode;
    const reply = (route) => new Function("$", "$input", code)(() => ({ item: { json: route }, first: () => ({ json: route }), all: () => [] }), { item: { json: {} } })?.json?.text;
    assert.match(String(reply({ command: "prompt_bad", arg: "", chat_id: "1", known: true, supported: true })), /Dùng: \/prompt A0123/);
    assert.match(String(reply({ command: "zzz", arg: "", chat_id: "1", known: false })), /\/prompt A0123/);
  });
});

describe("telegram_poller /retry of the posting steps (P5)", () => {
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));

  it("kind retry_launch gives the SKU its old status back, says so, and starts nothing (launch_runner continues by itself)", async () => {
    const wf = await load();
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    const outs = targets(wf, "Route kind");
    assert.equal(outs.length, keys.length + 1, "one output per rule plus the fallback");
    assert.deepEqual(outs[keys.indexOf("retry_launch")], ["Reset SKU for launch retry"]);
    assert.deepEqual(outs[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    assert.deepEqual(outs[keys.indexOf("retry_translation")], ["Reset SKU for translation retry"], "the other retries keep their branches");
    assert.deepEqual(nodeOf(wf, "Reset SKU for launch retry").parameters.columns.value, { status: "={{ $json.restore_status }}", last_error: "" });
    assert.deepEqual(targets(wf, "Reset SKU for launch retry"), [["Build launch retry input"]]);
    assert.deepEqual(targets(wf, "Build launch retry input"), [["Send launch retry notice"]]);
    assert.deepEqual(targets(wf, "Send launch retry notice"), []);
    assert.equal(wf.nodes.some((n) => n.type === "n8n-nodes-base.executeWorkflow" && targets(wf, "Build launch retry input").flat().includes(n.name)), false);
    const out = new Function("$", "$input", nodeOf(wf, "Build launch retry input").parameters.jsCode)(
      (name) => {
        assert.equal(name, "Merge command route");
        return { item: { json: { kind: "retry_launch", sku: "GF393", chat_id: " 7 ", restore_status: "scheduled" } } };
      },
      { item: { json: {} } },
    );
    assert.equal(out.json.sku, "GF393");
    assert.equal(out.json.chat_id, "7");
    assert.match(out.json.notice_text, /GF393.*1 phút/);
  });
});

describe("launch_runner workflow (P5 Task 8, SCH-1, LCH-1; chunked upload, decision 0009 update 2026-11-27)", () => {
  const GRAPH = "https://graph.facebook.com/v27.0/";
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/launch_runner.json", import.meta.url)), "utf8"));
  }
  async function loadSub() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/meta_page_post.json", import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const input = (json) => ({ first: () => ({ json }), all: () => [{ json }] });
  const run = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(json));
  // A jsonBody "={{ JSON.stringify(<expr>) }}" evaluated with fake node references and $json.
  const body = (node, refs, json = {}) => {
    const expr = node.parameters.jsonBody.replace(/^=\{\{ JSON\.stringify\(/, "").replace(/\) \}\}$/, "");
    return new Function("$", "$json", `return (${expr});`)(fake(refs), json);
  };
  const ok = (body) => ({ statusCode: 200, body });
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const urlOf = (node) => String(node.parameters.url ?? "");
  const isMeta = (node) => node.type === "n8n-nodes-base.httpRequest" && urlOf(node).includes("graph.facebook.com");
  const SUB_CALLS = ["Find on page", "Finish on page", "Lookup on page", "Reels on page", "Send chunk", "Set page button", "Start on page", "Status on page", "Video on page", "Videos on page"];
  const pick = {
    sku: "GF393",
    fanpage: "steelman",
    slot_at: "2026-11-28T00:05:00+07:00",
    run_at: "2026-11-28T00:05:00+07:00",
    late: false,
    late_minutes: 0,
    warning_vi: null,
    dry_run: true,
    chat_id: "77",
    sku_pattern: "^[A-Z][A-Z0-9]{2,15}$",
    video_file: "video/clip.mp4",
  };
  const checkInputs = {
    failed: false,
    page_id: "61594042516099",
    page_name: "SteelMan",
    post_path: "03_content/post_km.txt",
    video: { name: "clip.mp4", path: "video/clip.mp4", bytes: 5000000, file_type: "video/mp4" },
    warnings_vi: [],
  };
  const keys = { video_upload: "GF393:steelman:video_upload", post: "GF393:steelman:post" };
  const plan = { keys, upload: { path: "video/clip.mp4", file_size: 5000000 }, upload_session: null, transfer: null, records: {} };

  // alwaysOutputData turns a data table update that matched no row into one empty item; a checker node must not let it pass.
  describe("a slot update that changes 0 rows is an error, not a silent success", () => {
    const row = { id: 8, state: "dry_run", used_at: "2026-12-09T06:15:00.000Z" };
    const t = { sku: "H027", task_id: "H027-ads-01", run_no: 1, slot_id: 8 };

    it("Mark slot used is followed by a check that throws a [sku=] error when no row came back", async () => {
      const wf = await load();
      assert.deepEqual(targets(wf, "Mark slot used"), [["Check slot mark"]]);
      const check = nodeOf(wf, "Check slot mark");
      assert.deepEqual(targets(wf, "Check slot mark"), [["Update SKU?"]]);
      assert.deepEqual(run(check, { "Pick launch": t }, row), [{ json: row }]);
      assert.throws(() => run(check, { "Pick launch": t }, {}), /\[sku=H027\].*8/);
    });

    it("Mark camp slot is followed by a check that sends an empty result to the camp failure tail", async () => {
      const wf = await load();
      assert.deepEqual(targets(wf, "Mark camp slot"), [["Check camp slot mark"]]);
      const check = nodeOf(wf, "Check camp slot mark");
      assert.deepEqual(targets(wf, "Check camp slot mark"), [["Camp mark failed?"]]);
      assert.deepEqual(targets(wf, "Camp mark failed?"), [["Camp failure"], ["Release lock (camp)"]]);
      assert.equal(run(check, { "Pick launch": t }, row)[0].json.failed, false);
      const failed = run(check, { "Pick launch": t }, {})[0].json;
      assert.equal(failed.failed, true);
      assert.match(failed.message_vi, /ô camp|schedule_slots/);
      assert.ok(failed.action_vi.length > 0);
    });
  });

  it("runs every minute, one run at a time, keeps no data of successful runs and reports errors to error_handler", async () => {
    const wf = await load();
    assert.equal(wf.name, "launch_runner");
    assert.deepEqual(nodeOf(wf, "Every minute").parameters.rule.interval, [{ field: "minutes", minutesInterval: 1 }]);
    assert.equal(wf.settings.errorWorkflow, "y6By28m847mwyJwJ");
    assert.equal(wf.settings.saveDataSuccessExecution, "none");
    assert.equal(wf.settings.executionTimeout, 3600);
    assert.deepEqual(targets(wf, "Pick launch"), [["Take lock"]]);
    const lock = nodeOf(wf, "Take lock");
    assert.equal(lock.parameters.operation, "upsert");
    assert.deepEqual(lock.parameters.filters.conditions, [{ keyName: "key", condition: "eq", keyValue: "launch_lock" }]);
    assert.equal(lock.parameters.columns.value.value, "={{ $json.lock_value }}");
    for (const name of ["Release lock", "Release lock (failed)"]) assert.equal(nodeOf(wf, name).parameters.columns.value.value, "");
  });

  it("calls Meta only through meta_page_post (Page token): the upload, the video status and the feed; no video byte either", async () => {
    const wf = await load();
    // The System User token could not read the new video (#100/33, GF393 2026-11-27): every read of a Page object uses the Page token.
    assert.deepEqual(wf.nodes.filter(isMeta).map((n) => n.name), []);
    assert.ok(!JSON.stringify(wf.nodes).includes("meta_system_user"), "launch_runner needs no Meta credential");
    // A failed run of launch_runner is saved (saveDataErrorExecution = all): nothing in it may carry a Page token or video bytes.
    const text = JSON.stringify(wf.nodes);
    assert.ok(!/access_token/i.test(text), "no node of launch_runner outputs or reads an access_token field");
    assert.ok(!text.includes("Get page token"), "no node reads a Page token node");
    assert.ok(!/OAuth /.test(text), "no node builds an OAuth header");
    assert.ok(!text.includes("/files/read-video"), "launch_runner never holds video bytes");
    assert.ok(!text.includes("/uploads") && !text.includes("upload:") && !text.includes("graph-video"), "the old resumable upload is gone");
    const subId = (await loadSub()).id;
    // Track task (TSK-1, Task 5) and Track camp task (P6 Task 12) write tasks rows through task_track; Run meta_ads (P6 Task 12)
    // runs the camp of a camp slot; Run pancake_quick_reply (P7 Task 5) makes the /SKU quick reply after the first post.
    // Those are the only other sub-workflow calls.
    const { readFileSync } = await import("node:fs");
    const taskTrackId = JSON.parse(readFileSync(new URL("../../workflows/task_track.json", import.meta.url), "utf8")).id;
    const metaAdsId = JSON.parse(readFileSync(new URL("../../workflows/meta_ads.json", import.meta.url), "utf8")).id;
    const pancakeId = JSON.parse(readFileSync(new URL("../../workflows/pancake_quick_reply.json", import.meta.url), "utf8")).id;
    const tracks = wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow" && n.parameters.workflowId?.value === taskTrackId);
    assert.deepEqual(tracks.map((n) => n.name), ["Track task", "Track camp task"]);
    const camps = wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow" && n.parameters.workflowId?.value === metaAdsId);
    assert.deepEqual(camps.map((n) => n.name), ["Run meta_ads"]);
    const pancakes = wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow" && n.parameters.workflowId?.value === pancakeId);
    assert.deepEqual(pancakes.map((n) => n.name), ["Run pancake_quick_reply"]);
    const calls = wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow" && !tracks.includes(n) && !camps.includes(n) && !pancakes.includes(n));
    assert.deepEqual(calls.map((n) => n.name).sort(), SUB_CALLS);
    for (const node of calls) {
      assert.deepEqual(node.parameters.workflowId, { __rl: true, mode: "id", value: subId }, node.name);
      assert.equal(node.parameters.options.waitForSubWorkflow, true, node.name);
      assert.equal(node.onError, "continueRegularOutput", `${node.name}: a broken sub-workflow still reaches the failure tail`);
      assert.equal(node.alwaysOutputData, true, `${node.name}: no answer still goes on (the lock is released)`);
    }
    assert.deepEqual(targets(wf, "Start request"), [["Start on page"]]);
    assert.deepEqual(targets(wf, "Start on page"), [["Start reply"]]);
    assert.deepEqual(targets(wf, "Chunk request"), [["Send chunk"]]);
    assert.deepEqual(targets(wf, "Send chunk"), [["Chunk reply"]]);
    assert.deepEqual(targets(wf, "Finish request"), [["Finish on page"]]);
    assert.deepEqual(targets(wf, "Finish on page"), [["Finish reply"]]);
    for (const [request, call, reply, next] of [
      ["Lookup request", "Lookup on page", "Lookup reply", "Reels request"],
      ["Reels request", "Reels on page", "Reels reply", "Videos request"],
      ["Videos request", "Videos on page", "Videos reply", "Read feed"],
      ["Status request", "Status on page", "Status reply", "Read video status"],
      ["Find request", "Find on page", "Find reply", "Read found post"],
      ["Video request", "Video on page", "Video reply", "Read video node"],
    ]) {
      assert.deepEqual(targets(wf, request), [[call]]);
      assert.deepEqual(targets(wf, call), [[reply]]);
      assert.deepEqual(targets(wf, reply), [[next]]);
    }
    for (const read of ["Read video status", "Read found post", "Read video node"]) assert.match(nodeOf(wf, read).parameters.jsonBody, /stage: \$json\.stage, relay: \$json\.relay/, read);
    const bridgeNodes = wf.nodes.filter((n) => n.type === "n8n-nodes-base.httpRequest" && urlOf(n).startsWith("http://host.docker.internal:8790/"));
    for (const node of bridgeNodes) assert.deepEqual(node.credentials, { httpHeaderAuth: { id: "bTxQuMBtuUO8EsYr", name: "host_bridge_secret" } }, node.name);
    for (const node of bridgeNodes.filter((n) => n.name !== "Launch target")) assert.equal(node.onError, "continueRegularOutput", `${node.name} cannot leave the lock held`);
  });

  it("a dry run reaches no Meta node and does not call meta_page_post", async () => {
    const wf = await load();
    const seen = new Set();
    const queue = [...targets(wf, "Launch step")[0]];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    assert.ok(seen.has("Write dry run") && seen.has("Send notice") && seen.has("Stop launch"));
    // Track task (TSK-1, Task 5) calls task_track (the tasks table), never Meta. P7 Task 5: a dry run of run 01 also runs
    // pancake_quick_reply (forced into its own dry run), which has no Meta node and no meta_page_post call either.
    const { readFileSync } = await import("node:fs");
    const taskTrackId = JSON.parse(readFileSync(new URL("../../workflows/task_track.json", import.meta.url), "utf8")).id;
    const pancake = JSON.parse(readFileSync(new URL("../../workflows/pancake_quick_reply.json", import.meta.url), "utf8"));
    const subCall = (name) => nodeOf(wf, name).type === "n8n-nodes-base.executeWorkflow" && ![taskTrackId, pancake.id].includes(nodeOf(wf, name).parameters.workflowId?.value);
    // Set page button (the Gửi tin nhắn button on the new post) is behind Button post?, which refuses a dry run.
    assert.deepEqual([...seen].filter((name) => isMeta(nodeOf(wf, name)) || subCall(name)), ["Set page button"]);
    assert.match(nodeOf(wf, "Button post?").parameters.conditions.conditions[0].leftValue, /dry_run !== true/);
    assert.ok(seen.has("Run pancake_quick_reply"));
    assert.deepEqual(pancake.nodes.filter((n) => isMeta(n) || n.type === "n8n-nodes-base.executeWorkflow").map((n) => n.name), []);
  });

  it("Launch step sends each plan step to its branch; every failure goes through the tail that releases the lock", async () => {
    const wf = await load();
    const keysOf = nodeOf(wf, "Launch step").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(keysOf, ["dry", "upload", "resume", "post", "lookup_post", "check_video"]);
    // P6 Task 15: the upload goes through the video file check first (Check video file ... Video file failed? → Upload needs record?).
    assert.deepEqual(targets(wf, "Launch step"), [["Write dry run"], ["Check video file"], ["Resume state"], ["Post state"], ["Lookup request"], ["Video state"]]);
    const into = Object.entries(wf.connections)
      .filter(([, c]) => c.main.flat().some((t) => t.node === "Failure info"))
      .map(([name]) => name);
    assert.ok(into.length >= 12, `${into.length} failure entries`);
    for (const name of ["Start failed?", "Chunk kind", "Post state failed?", "Post failed?", "Feed kind"]) assert.ok(into.includes(name), name);
    assert.deepEqual(targets(wf, "Failure info"), [["Mark failed?"]]);
    assert.deepEqual(targets(wf, "Mark failed?"), [["Mark outbound failed"], ["Release lock (failed)"]]);
    assert.deepEqual(targets(wf, "Release lock (failed)"), [["Stop launch"]]);
    // Task 10: a post run NN >= 02 never writes skus.status (launch-finish update_sku false): Update SKU? skips Mark SKU launching.
    assert.deepEqual(targets(wf, "Mark slot used"), [["Check slot mark"]]);
    // P6 Task 12: after the post task side branch, the camp of run 01 (Camp request ... Camp queued) runs before the lock is released.
    assert.deepEqual(targets(wf, "Update SKU?"), [["Mark SKU launching"], ["Post task change", "Camp request"]]);
    assert.equal(nodeOf(wf, "Update SKU?").parameters.conditions.conditions[0].leftValue, "={{ $('Check finish').first().json.update_sku !== false }}");
    assert.deepEqual(targets(wf, "Mark SKU launching"), [["Post task change", "Camp request"]], "Post task change: TSK-1 side branch (Task 5)");
    assert.deepEqual(targets(wf, "Camp queued"), [["Release lock"]]);
    // The state comes from /logic/launch-finish (used, or dry_run for a dry run that consumes nothing). Task 10 (changed from
    // sku + fanpage + state): one (sku, fanpage) may hold slots of two post runs, so the update touches only the picked row (its id).
    const markSlot = nodeOf(wf, "Mark slot used");
    assert.deepEqual(markSlot.parameters.columns.value, { state: "={{ $('Check finish').first().json.slot.state }}", used_at: "={{ $('Check finish').first().json.slot.used_at }}" });
    assert.deepEqual(markSlot.parameters.filters.conditions, [{ keyName: "id", condition: "eq", keyValue: "={{ $('Pick launch').first().json.slot_id }}" }]);
    assert.equal(nodeOf(wf, "Mark SKU launching").parameters.columns.value.status, "={{ $('Check finish').first().json.sku_status }}");
    const finishBody = body(
      nodeOf(wf, "Finish plan"),
      {
        "Pick launch": { ...pick, sku_status: "scheduled", slot_state: "reserved" },
        "Check inputs": checkInputs,
        "Check texts": { post_vi: "Mở đầu" },
        "Load history": [],
        "Load slots": [{}, { sku: "GF393", fanpage: "steelman", slot_at: "2026-11-28T00:05:00+07:00", state: "reserved", id: 1 }, { sku: "AB123", fanpage: "koko", slot_at: "2026-11-28T09:00:00+07:00", state: "reserved" }],
      },
      { failed: false, post_id: null, dry_run_path: "04_launch/dry_run_x.json" },
    );
    // Inside target (a passthrough object): a host_bridge that is not restarted yet still accepts the body.
    assert.equal(finishBody.target.sku_status, "scheduled");
    // TSK-1 (Task 5): the SKU's slots, also inside target, tell host_bridge whether this post was the last one (post_done).
    // Task 10: each slot also carries its post run (blank = run 01), so post_done counts only the slots of the same run.
    // P6 Task 6: and its kind (blank = post), so a camp slot never keeps the post task open.
    assert.deepEqual(finishBody.target.slots, [{ sku: "GF393", fanpage: "steelman", slot_at: "2026-11-27T17:05:00.000Z", state: "reserved", run_no: null, kind: null }]);
    assert.equal("slots" in finishBody, false);
    assert.equal("sku_status" in finishBody, false);
    assert.equal(finishBody.dry_run, true);
    assert.deepEqual(targets(wf, "Feed kind"), [["Post found"], ["Check video file"], ["Post state"], ["Failure info"]]);
    assert.deepEqual(targets(wf, "Wait for Meta"), [["Status request"]]);
    assert.deepEqual(targets(wf, "Video state"), [["Status request"]]);
    assert.deepEqual(nodeOf(wf, "Status kind").parameters.rules.values.map((r) => r.outputKey), ["ready", "wait", "unreadable", "failed"]);
    // Unreadable after the bound goes on like ready (find the post), never to the failure tail.
    assert.deepEqual(targets(wf, "Status kind"), [["Post id known?"], ["Wait for Meta"], ["Post id known?"], ["Failure info"]]);
    assert.deepEqual(targets(wf, "Post id known?"), [["Real outcome"], ["Find request"]]);
  });

  it("Pick launch stops quietly when there is nothing to do, tags SKU errors and passes the target on (no app id any more)", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Pick launch");
    assert.deepEqual(run(node, {}, ok({ ok: true, run: false, reason: "paused" })), []);
    assert.throws(
      () => run(node, {}, ok({ ok: false, sku: "GF393", error: { message_vi: "Thiếu video.", action_vi: "Gõ /video GF393." } })),
      (error) => error.message === "[sku=GF393] Thiếu video. Gõ /video GF393.",
    );
    assert.throws(
      () => run(node, {}, ok({ ok: false, sku: null, error: { message_vi: "Thiếu chat." } })),
      (error) => !error.message.includes("[sku="),
    );
    assert.throws(() => run(node, {}, { statusCode: 502 }), /Lỗi gọi \/logic\/launch-target/);
    const out = run(node, {}, ok({ ok: true, run: true, dry_run: true, lock_value: "1|x", chat_id: "77", sku_pattern: "p", target: { sku: "GF393", fanpage: "steelman", slot_at: "s" } }));
    assert.deepEqual(out[0].json, { sku: "GF393", fanpage: "steelman", slot_at: "s", dry_run: true, lock_value: "1|x", chat_id: "77", sku_pattern: "p" });
    assert.ok(!nodeOf(wf, "Launch plan").parameters.jsonBody.includes("app_id"));
  });

  it("after the lock, a host_bridge failure or a refused rule becomes a failure item instead of an exception", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Check inputs");
    const refs = { "Pick launch": pick };
    const down = run(node, refs, { error: { message: "ECONNREFUSED" } })[0].json;
    assert.equal(down.failed, true);
    assert.match(down.message_vi, /host_bridge \/logic\/launch-inputs: ECONNREFUSED/);
    assert.deepEqual(down.fail_actions, []);
    const refused = run(node, refs, ok({ ok: false, sku: "GF393", error: { code: "LAUNCH_PAGE_ID_MISSING", message_vi: "Thiếu page id.", action_vi: "Điền." } }))[0].json;
    assert.deepEqual(refused, { failed: true, message_vi: "Thiếu page id.", action_vi: "Điền.", fail_actions: [] });
    const fine = run(node, refs, ok({ ok: true, ...checkInputs, ad_account_id: "1" }))[0].json;
    assert.deepEqual(fine, { ...checkInputs, post_vi_path: "03_content/post_vi.txt" }, "Task 10: post_vi_path, post 01's when host_bridge sends none");
  });

  it("Plan records writes the dry-run and repair rows with a summary, or nothing", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Plan records");
    const refs = { "Pick launch": pick, "Check inputs": checkInputs };
    const record = { idempotency_key: keys.video_upload, sku: "GF393", fanpage: "steelman", action: "video_upload", state: "done", external_id: "DRY_RUN" };
    const out = run(node, refs, { records_now: [record] });
    assert.equal(out.length, 1);
    assert.equal(out[0].json.write, true);
    assert.equal(out[0].json.external_id, "DRY_RUN");
    assert.equal(out[0].json.payload_summary, "ô 2026-11-28T00:05:00+07:00 · video/clip.mp4 (5000000 byte)");
    assert.deepEqual(run(node, refs, { records_now: [] }), [{ json: { write: false } }]);
    assert.deepEqual(Object.keys(nodeOf(wf, "Save plan records").parameters.columns.value).sort(), [
      "action",
      "created_at",
      "external_id",
      "fanpage",
      "idempotency_key",
      "payload_summary",
      "sku",
      "state",
      "updated_at",
    ]);
  });

  it("start: the started row is written before the call and marked done with video_id:upload_session_id as soon as Meta answers", async () => {
    const wf = await load();
    assert.deepEqual(targets(wf, "Upload needs record?"), [["Save upload record"], ["Start request"]]);
    assert.deepEqual(targets(wf, "Save upload record"), [["Start request"]]);
    assert.deepEqual(run(nodeOf(wf, "Start request"), { "Check inputs": checkInputs, "Check plan": plan }, {}), [{ json: { op: "start", page_id: "61594042516099", file_size: 5000000 } }]);
    const read = body(nodeOf(wf, "Read start"), { "Check plan": plan }, { stage: "meta", relay: { statusCode: 200, body: { video_id: "9001" } } });
    assert.equal(read.step, "upload_start");
    assert.deepEqual([read.stage, read.file_size, read.relay.body.video_id], ["meta", 5000000, "9001"]);
    const result = nodeOf(wf, "Start result");
    const answer = { ok: true, session: { video_id: "9001", upload_session_id: "4417" }, external_id: "9001:4417", range: { start_offset: 0, end_offset: 1048576 } };
    assert.deepEqual(run(result, { "Pick launch": pick }, ok(answer))[0].json, { failed: false, external_id: "9001:4417", video_id: "9001", upload_session_id: "4417", start_offset: 0, end_offset: 1048576 });
    assert.deepEqual(targets(wf, "Start failed?"), [["Failure info"], ["Upload started"]]);
    const started = nodeOf(wf, "Upload started");
    assert.equal(started.parameters.operation, "update");
    assert.deepEqual(started.parameters.columns.value.external_id, "={{ $('Start result').first().json.external_id }}");
    assert.equal(started.parameters.columns.value.state, "done");
    assert.deepEqual(started.parameters.filters.conditions, [
      { keyName: "idempotency_key", condition: "eq", keyValue: "={{ $('Check plan').first().json.keys.video_upload }}" },
      { keyName: "state", condition: "eq", keyValue: "started" },
    ]);
    assert.deepEqual(targets(wf, "Upload started"), [["First chunk"]]);
    const first = run(nodeOf(wf, "First chunk"), { "Start result": { start_offset: 0, end_offset: 1048576 } }, {});
    assert.deepEqual(first, [{ json: { start_offset: 0, end_offset: 1048576, attempt: 1, calls: 0, resume: false } }]);
    const probe = { start_offset: 0, end_offset: 1048576, attempt: 1, calls: 0, resume: true };
    assert.deepEqual(run(nodeOf(wf, "Resume state"), { "Check plan": { ...plan, transfer: probe } }, {}), [{ json: probe }]);
  });

  it("transfer loop: one chunk per meta_page_post call over Meta's ranges, back to Chunk state until complete", async () => {
    const wf = await load();
    assert.deepEqual(targets(wf, "First chunk"), [["Chunk state"]]);
    assert.deepEqual(targets(wf, "Resume state"), [["Chunk state"]]);
    assert.deepEqual(targets(wf, "Chunk state"), [["Chunk request"]]);
    assert.deepEqual(targets(wf, "Chunk kind"), [["Chunk state"], ["Post state"], ["Failure info"]]);
    assert.deepEqual(nodeOf(wf, "Chunk kind").parameters.rules.values.map((r) => r.outputKey), ["next", "complete", "failed"]);
    const state = run(nodeOf(wf, "Chunk state"), {}, { start_offset: 5, end_offset: 9, kind: "next", failed: false });
    assert.deepEqual(state, [{ json: { start_offset: 5, end_offset: 9, attempt: 1, calls: 0, resume: false } }]);
    const request = nodeOf(wf, "Chunk request");
    const refs = { "Pick launch": pick, "Check inputs": checkInputs, "Check plan": plan, "Start result": { upload_session_id: "4417" } };
    const sent = run(request, refs, { start_offset: 1048576, end_offset: 2097152 });
    assert.deepEqual(sent, [
      { json: { op: "transfer", page_id: "61594042516099", upload_session_id: "4417", start_offset: 1048576, end_offset: 2097152, sku: "GF393", path: "video/clip.mp4", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" } },
    ]);
    // A resumed session has no Start result in this run: the plan's session is used.
    const { "Start result": _unused, ...resumedRefs } = refs;
    const resumed = run(request, { ...resumedRefs, "Check plan": { ...plan, upload_session: { video_id: "9001", upload_session_id: "7777" } } }, { start_offset: 0, end_offset: 1048576 });
    assert.equal(resumed[0].json.upload_session_id, "7777");
    const read = body(nodeOf(wf, "Read chunk reply"), { "Chunk state": { start_offset: 0, end_offset: 1048576, attempt: 2, calls: 3, resume: true }, "Check plan": plan }, { stage: "meta", relay: { statusCode: 200, body: {} } });
    assert.deepEqual({ ...read, now: undefined }, { step: "upload_transfer", stage: "meta", relay: { statusCode: 200, body: {} }, now: undefined, file_size: 5000000, range: { start_offset: 0, end_offset: 1048576 }, attempt: 2, calls: 3, resume: true });
    const result = nodeOf(wf, "Chunk result");
    assert.deepEqual(run(result, { "Pick launch": pick }, ok({ ok: true, complete: false, next: { start_offset: 9, end_offset: 12 }, attempt: 1, calls: 4, resume: false }))[0].json, {
      failed: false,
      kind: "next",
      start_offset: 9,
      end_offset: 12,
      attempt: 1,
      calls: 4,
      resume: false,
    });
    assert.deepEqual(run(result, { "Pick launch": pick }, ok({ ok: true, complete: true, calls: 5 }))[0].json, { failed: false, kind: "complete", calls: 5 });
    const failed = run(result, { "Pick launch": pick }, ok({ ok: false, fail_actions: [], error: { message_vi: "Meta lỗi.", action_vi: "Thử lại." } }))[0].json;
    assert.deepEqual(failed, { failed: true, message_vi: "Meta lỗi.", action_vi: "Thử lại.", fail_actions: [], kind: "failed" });
  });

  it("each meta_page_post answer is reshaped to { stage, relay }; a broken or silent sub-workflow reads as a lost Meta answer", async () => {
    const wf = await load();
    for (const name of ["Start reply", "Chunk reply", "Finish reply"]) {
      const node = nodeOf(wf, name);
      const relay = { statusCode: 200, body: { success: true } };
      assert.deepEqual(run(node, {}, { stage: "meta", relay }), [{ json: { stage: "meta", relay } }], name);
      assert.deepEqual(run(node, {}, { stage: "page_token", relay: { statusCode: 400, body: null } }), [{ json: { stage: "page_token", relay: { statusCode: 400, body: null } } }], name);
      for (const broken of [{ error: { message: "Workflow did not finish" } }, {}]) {
        const out = run(node, {}, broken)[0].json;
        assert.equal(out.stage, "meta", name);
        assert.equal(out.relay.statusCode, null, name);
        assert.match(out.relay.error.message, /^meta_page_post /, name);
      }
    }
  });

  it("finish: the session comes from this run or the plan; the post row is started just before; a finish sent again after a lookup miss says so", async () => {
    const wf = await load();
    const post = nodeOf(wf, "Post state");
    const refs = { "Pick launch": pick, "Check plan": plan };
    assert.deepEqual(run(post, { ...refs, "Start result": { upload_session_id: "4417", video_id: "9001" } }, {})[0].json, { failed: false, upload_session_id: "4417", video_id: "9001", resent: false });
    const fromPlan = run(post, { ...refs, "Check plan": { ...plan, upload_session: { video_id: "9002", upload_session_id: "4418" } }, "Feed result": { kind: "post" } }, {})[0].json;
    assert.deepEqual(fromPlan, { failed: false, upload_session_id: "4418", video_id: "9002", resent: true });
    const none = run(post, refs, {})[0].json;
    assert.equal(none.failed, true);
    assert.deepEqual(none.fail_actions, ["video_upload"]);
    assert.deepEqual(targets(wf, "Post state failed?"), [["Failure info"], ["Post needs record?"]]);
    assert.deepEqual(targets(wf, "Post needs record?"), [["Save post record"], ["Finish request"]]);
    assert.deepEqual(targets(wf, "Save post record"), [["Finish request"]]);
    const request = run(nodeOf(wf, "Finish request"), { "Check inputs": checkInputs, "Post state": { upload_session_id: "4417" }, "Check texts": { post_km: "ប្រកាស" } }, {});
    assert.deepEqual(request, [{ json: { op: "finish", page_id: "61594042516099", upload_session_id: "4417", description: "ប្រកាស" } }]);
    const read = body(nodeOf(wf, "Read finish"), { "Post state": { video_id: "9001", resent: true } }, { stage: "meta", relay: { statusCode: 200, body: { success: true } } });
    assert.deepEqual([read.step, read.stage, read.video_id, read.resent], ["upload_finish", "meta", "9001", true]);
    assert.deepEqual(targets(wf, "Post failed?"), [["Failure info"], ["Post done"]]);
    assert.equal(nodeOf(wf, "Post done").parameters.columns.value.external_id, "={{ $('Post result').first().json.video_id }}");
    assert.deepEqual(targets(wf, "Post done"), [["Video state"]]);
  });

  it("a post looked up and missed goes where the plan said; the lookup searches by the session's video id; a found post records its ids", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Feed result");
    const refs = { "Pick launch": pick, "Check plan": { after_lookup_miss: "post" } };
    assert.deepEqual(run(node, refs, ok({ ok: true, found: false, next: "miss" }))[0].json, { failed: false, kind: "post" });
    const found = run(node, refs, ok({ ok: true, found: true, post_id: "p1", video_id: "v1", posted_at: "t", next: "check_video" }))[0].json;
    assert.deepEqual(found, { failed: false, kind: "found", post_id: "p1", video_id: "v1", posted_at: "t", post_kind: null, next: "check_video" });
    const reel = run(node, refs, ok({ ok: true, found: true, post_id: "220", video_id: "220", posted_at: "t", post_kind: "reel", next: "check_video" }))[0].json;
    assert.equal(reel.post_kind, "reel");
    assert.equal(run(node, refs, ok({ ok: false, fail_actions: [], error: { message_vi: "x" } }))[0].json.kind, "failed");
    assert.match(nodeOf(wf, "Read feed").parameters.jsonBody, /video_id: \$\('Check plan'\)\.first\(\)\.json\.lookup\.video_id/);
    const video = nodeOf(wf, "Video state");
    assert.deepEqual(run(video, { "Check plan": { post_video_id: null }, "Post result": { video_id: "v2", post_started_at: "t2" } }, {})[0].json, { video_id: "v2", started_at: "t2", post_id: null });
    assert.deepEqual(run(video, { "Check plan": { post_video_id: "v3", post_started_at: "t3" } }, {})[0].json, { video_id: "v3", started_at: "t3", post_id: null });
  });

  it("status and feed reads: request contents, poll number, unreadable status goes on with its warning to the notice", async () => {
    const wf = await load();
    const refs = { "Check inputs": checkInputs, "Check plan": { ...plan, lookup: { since_unix: 100, until_unix: 200 } }, "Video state": { video_id: "2202886183639873" } };
    assert.deepEqual(run(nodeOf(wf, "Lookup request"), refs, {}), [{ json: { op: "feed", page_id: "61594042516099", since: 100, until: 200, limit: 100 } }]);
    assert.deepEqual(run(nodeOf(wf, "Status request"), refs, {}), [{ json: { op: "video_status", page_id: "61594042516099", video_id: "2202886183639873" } }]);
    assert.deepEqual(run(nodeOf(wf, "Find request"), refs, {}), [{ json: { op: "feed", page_id: "61594042516099", limit: 25 } }]);
    const status = nodeOf(wf, "Read video status").parameters.jsonBody;
    assert.match(status, /attempt: \$runIndex \+ 1/);
    assert.match(status, /video_id: \$\('Video state'\)\.first\(\)\.json\.video_id/);
    const result = nodeOf(wf, "Status result");
    const r = (b) => run(result, { "Pick launch": pick }, ok(b))[0].json;
    assert.deepEqual(r({ ok: true, ready: true, video_status: "ready" }), { failed: false, kind: "ready", warning_vi: null });
    assert.deepEqual(r({ ok: true, ready: false, video_status: "unreadable" }), { failed: false, kind: "wait", warning_vi: null });
    assert.deepEqual(r({ ok: true, ready: false, video_status: "unreadable", proceed: true, warning_vi: "kiểm trang" }), { failed: false, kind: "unreadable", warning_vi: "kiểm trang" });
    assert.equal(r({ ok: false, fail_actions: [], error: { message_vi: "x" } }).kind, "failed");
    const outcome = nodeOf(wf, "Real outcome");
    const { confirmed_at: confirmedAt, ...withWarning } = run(outcome, { "Status result": { warning_vi: "trạng thái xử lý chưa đọc được, kiểm trang" }, "Found result": { post_id: "615_1", posted_at: "t" }, "Video state": { video_id: "v1" } }, {})[0].json;
    assert.ok(!Number.isNaN(Date.parse(confirmedAt)), "Real outcome stamps the confirmation time");
    assert.deepEqual(withWarning, { failed: false, post_id: "615_1", video_id: "v1", posted_at: "t", post_kind: null, dry_run_path: null, warnings_vi: ["trạng thái xử lý chưa đọc được, kiểm trang"] });
    const plain = run(outcome, { "Status result": { warning_vi: null }, "Found result": { post_id: "615_1" }, "Video state": { video_id: "v1" } }, {})[0].json;
    assert.deepEqual(plain.warnings_vi, []);
    assert.match(nodeOf(wf, "Finish plan").parameters.jsonBody, /warnings_vi: \[\.\.\.\(i\.warnings_vi \?\? \[\]\), \.\.\.\(\$json\.warnings_vi \?\? \[\]\)\]/);
  });

  it("lookup reads the Page's Reels and videos too and passes only lists meta_page_post really read (a Reel is not on /feed)", async () => {
    const wf = await load();
    const refs = { "Check inputs": checkInputs, "Check plan": { ...plan, lookup: { since_unix: 100, until_unix: 200 } } };
    assert.deepEqual(run(nodeOf(wf, "Reels request"), refs, {}), [{ json: { op: "feed", edge: "video_reels", page_id: "61594042516099", since: 100, until: 200, limit: 100 } }]);
    assert.deepEqual(run(nodeOf(wf, "Videos request"), refs, {}), [{ json: { op: "feed", edge: "videos", page_id: "61594042516099", limit: 25 } }]);
    const feedRelay = { statusCode: 200, body: { data: [] } };
    const reelsRelay = { statusCode: 200, body: { data: [{ id: "220" }] } };
    const sent = body(
      nodeOf(wf, "Read feed"),
      {
        "Lookup reply": { stage: "meta", relay: feedRelay },
        "Reels reply": { stage: "meta", relay: reelsRelay },
        "Videos reply": { stage: "page_token", relay: { statusCode: 400, body: null } },
        "Check plan": { ...plan, lookup: { video_id: "220", since: "a", until: "b" } },
        "Check texts": { post_km: "ប្រកាស" },
      },
      {},
    );
    assert.deepEqual([sent.step, sent.purpose, sent.stage, sent.video_id], ["feed", "lookup", "meta", "220"]);
    assert.deepEqual(sent.relay, feedRelay);
    assert.deepEqual(sent.reels_relay, reelsRelay);
    assert.equal(sent.videos_relay, null, "a list meta_page_post could not read is left out");
  });

  it("not on /feed in time: the video itself is read; a Reel or a video id ends the run, an unreadable video goes to the failure tail", async () => {
    const wf = await load();
    assert.deepEqual(nodeOf(wf, "Found kind").parameters.rules.values.map((r) => r.outputKey), ["found", "wait", "video", "failed"]);
    assert.deepEqual(targets(wf, "Found kind"), [["Real outcome"], ["Wait for Meta"], ["Video request"], ["Failure info"]]);
    assert.deepEqual(nodeOf(wf, "Video kind").parameters.rules.values.map((r) => r.outputKey), ["found", "wait", "failed"]);
    assert.deepEqual(targets(wf, "Video kind"), [["Real outcome"], ["Wait for Meta"], ["Failure info"]]);
    const found = nodeOf(wf, "Found result");
    assert.equal(run(found, { "Pick launch": pick }, ok({ ok: true, found: false, next: "video" }))[0].json.kind, "video");
    assert.equal(run(found, { "Pick launch": pick }, ok({ ok: true, found: false, next: "wait" }))[0].json.kind, "wait");
    assert.deepEqual(run(nodeOf(wf, "Video request"), { "Check inputs": checkInputs, "Video state": { video_id: "220" } }, {}), [{ json: { op: "video", page_id: "61594042516099", video_id: "220" } }]);
    const read = body(nodeOf(wf, "Read video node"), { "Check inputs": checkInputs, "Video state": { video_id: "220" }, "Status result": { kind: "ready" } }, { stage: "meta", relay: { statusCode: 200, body: { id: "220" } } });
    assert.deepEqual([read.step, read.page_id, read.video_id, read.status_readable], ["video_node", "61594042516099", "220", true]);
    assert.equal(body(nodeOf(wf, "Read video node"), { "Check inputs": checkInputs, "Video state": { video_id: "220" }, "Status result": { kind: "unreadable" } }, {}).status_readable, false);
    const result = run(nodeOf(wf, "Video result"), { "Pick launch": pick }, ok({ ok: true, found: true, post_id: "220", video_id: "220", posted_at: "t", post_kind: "reel", warning_vi: null }))[0].json;
    assert.deepEqual(result, { failed: false, kind: "found", post_id: "220", video_id: "220", posted_at: "t", post_kind: "reel" });
    const { confirmed_at: confirmedAt, ...outcome } = run(nodeOf(wf, "Real outcome"), { "Video result": result, "Status result": { warning_vi: null }, "Video state": { video_id: "220" } }, {})[0].json;
    assert.deepEqual(outcome, { failed: false, post_id: "220", video_id: "220", posted_at: "t", post_kind: "reel", dry_run_path: null, warnings_vi: [] });
    assert.ok(!Number.isNaN(Date.parse(confirmedAt)), "Real outcome stamps the confirmation time");
    assert.match(nodeOf(wf, "Finish plan").parameters.jsonBody, /post_kind: \$json\.post_kind \?\? null/);
  });

  describe("LCH-3: the post confirmation stops at the first hit (P6 Task 26)", () => {
    const STARTED = "2026-12-10T01:00:00.000Z";
    const refs = { "Check inputs": checkInputs, "Check texts": { post_km: "ប្រកាស" }, "Video state": { video_id: "220", started_at: STARTED }, "Status result": { kind: "ready" } };
    const reply = { stage: "meta", relay: { statusCode: 200, body: { id: "220" } } };
    // Every node reachable from `from` without passing through `skip`.
    const reach = (wf, from, skip) => {
      const seen = new Set();
      const queue = (wf.connections[from]?.main ?? []).flat().map((t) => t.node);
      while (queue.length > 0) {
        const name = queue.shift();
        if (name === skip || seen.has(name)) continue;
        seen.add(name);
        queue.push(...(wf.connections[name]?.main ?? []).flat().map((t) => t.node));
      }
      return seen;
    };

    it("a /feed miss reads the video in the same round; a found post or video goes straight on, never through Wait for Meta", async () => {
      const wf = await load();
      const foundKeys = nodeOf(wf, "Found kind").parameters.rules.values.map((r) => r.outputKey);
      assert.deepEqual(targets(wf, "Found kind")[foundKeys.indexOf("video")], ["Video request"]);
      assert.deepEqual(targets(wf, "Found kind")[foundKeys.indexOf("found")], ["Real outcome"]);
      const videoKeys = nodeOf(wf, "Video kind").parameters.rules.values.map((r) => r.outputKey);
      assert.deepEqual(targets(wf, "Video kind")[videoKeys.indexOf("found")], ["Real outcome"]);
      assert.ok(!reach(wf, "Real outcome").has("Wait for Meta"), "after the first hit no path goes back to the wait");
    });

    it("a young video with no post link yet waits 20 s and starts the next round with the status poll", async () => {
      const wf = await load();
      const videoKeys = nodeOf(wf, "Video kind").parameters.rules.values.map((r) => r.outputKey);
      assert.deepEqual(targets(wf, "Video kind")[videoKeys.indexOf("wait")], ["Wait for Meta"]);
      assert.deepEqual(targets(wf, "Wait for Meta"), [["Status request"]]);
      assert.deepEqual([nodeOf(wf, "Wait for Meta").parameters.amount, nodeOf(wf, "Wait for Meta").parameters.unit], [20, "seconds"]);
      const result = nodeOf(wf, "Video result");
      assert.deepEqual(run(result, { "Pick launch": pick }, ok({ ok: true, found: false, next: "wait" }))[0].json, { failed: false, kind: "wait" });
      // The end of the wait is decided by host_bridge only: every round back to the wait reads the status (META_VIDEO_TIMEOUT)
      // and a round through Video kind reads the video node (found or META_POST_NOT_FOUND after VIDEO_PROCESSING_MAX_MIN).
      assert.ok(!reach(wf, "Wait for Meta", "Read video status").has("Wait for Meta"), "no loop skips the status poll");
      assert.ok(!reach(wf, "Video kind", "Read video status").has("Video kind"), "no loop skips the status poll");
    });

    it("the video read sends the same started_at as the /feed confirm, and now", async () => {
      const wf = await load();
      const video = body(nodeOf(wf, "Read video node"), refs, reply);
      const feed = body(nodeOf(wf, "Read found post"), refs, reply);
      assert.equal(video.started_at, STARTED);
      assert.equal(feed.started_at, STARTED);
      assert.ok(!Number.isNaN(Date.parse(video.now)));
      assert.deepEqual([video.step, feed.step, feed.purpose], ["video_node", "feed", "confirm"]);
    });

    it("the post notice says how many seconds the confirmation took; the dry run has no such line", async () => {
      const wf = await load();
      const notice = nodeOf(wf, "Build notice");
      const posted = { "Pick launch": { chat_id: "9" }, "Check finish": { notice_vi: "✅ Đã đăng." }, "Video state": { started_at: STARTED }, "Real outcome": { confirmed_at: "2026-12-10T01:00:42.400Z" } };
      assert.equal(run(notice, posted)[0].json.text, "✅ Đã đăng.\nXác nhận bài sau 42 giây.");
      assert.equal(run(notice, { "Pick launch": { chat_id: "9" }, "Check finish": { notice_vi: "🧪 Chạy thử." } })[0].json.text, "🧪 Chạy thử.");
      const unknown = { ...posted, "Video state": { started_at: null } };
      assert.equal(run(notice, unknown)[0].json.text, "✅ Đã đăng.", "no start time: no line");
      const backwards = { ...posted, "Real outcome": { confirmed_at: "2026-12-10T00:59:00.000Z" } };
      assert.equal(run(notice, backwards)[0].json.text, "✅ Đã đăng.", "a confirmation before the post is not shown");
    });
  });

  it("the failure tail marks the rows host_bridge named and stops with the SKU tag", async () => {
    const wf = await load();
    const info = nodeOf(wf, "Failure info");
    const failure = { failed: true, message_vi: "Meta từ chối bài.", action_vi: "Gõ /retry GF393.", fail_actions: ["post", "video_upload"] };
    const out = run(info, { "Check plan": { keys } }, failure).map((i) => i.json);
    assert.deepEqual(out.map((i) => [i.mark, i.key]), [[true, keys.post], [true, keys.video_upload]]);
    assert.deepEqual(run(info, {}, { ...failure, fail_actions: ["post"] })[0].json, { message_vi: "Meta từ chối bài.", action_vi: "Gõ /retry GF393.", mark: false });
    // Only the row this run started: DRY_RUN rows (state done) and finished rows of the same key are never touched.
    const markFailed = nodeOf(wf, "Mark outbound failed");
    assert.equal(markFailed.parameters.matchType, "allConditions");
    assert.deepEqual(markFailed.parameters.filters.conditions, [
      { keyName: "idempotency_key", condition: "eq", keyValue: "={{ $json.key }}" },
      { keyName: "state", condition: "eq", keyValue: "started" },
    ]);
    const stop = nodeOf(wf, "Stop launch");
    assert.throws(() => run(stop, { "Pick launch": pick, "Failure info": out[0] }, {}), (error) => error.message === "[sku=GF393] Meta từ chối bài. Gõ /retry GF393.");
  });
});

describe("meta_page_post sub-workflow: one chunked-upload call per run; the Page token never leaves it (P5 Task 8)", () => {
  const GRAPH = "https://graph.facebook.com/v27.0/";
  const META = { httpHeaderAuth: { id: "nZkXMNY9ybDVniib", name: "meta_system_user" } };
  const BRIDGE = { httpHeaderAuth: { id: "bTxQuMBtuUO8EsYr", name: "host_bridge_secret" } };
  const C = "$('Check request').first().json";
  const AUTH = [{ name: "Authorization", value: "={{ 'OAuth ' + $('Get page token').first().json.body.access_token }}" }];
  // Built at run time, so no token-shaped string sits in the repo.
  const TOKEN = "EAA" + "FakePageToken".repeat(3);
  const OTHER = "EAA" + "SomeOtherToken".repeat(3);
  async function load() {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/meta_page_post.json", import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexecuted $('${name}')`);
    return { first: () => ({ json: refs[name] }), all: () => [{ json: refs[name] }] };
  };
  const input = (json) => ({ first: () => ({ json }), all: () => [{ json }] });
  const run = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(json));
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const clean = (value) => {
    const text = JSON.stringify(value);
    assert.ok(!text.includes(TOKEN) && !text.includes(OTHER), `no token in ${text}`);
    return value;
  };

  it("keeps no execution data of its own and reports to error_handler", async () => {
    const wf = await load();
    assert.equal(wf.name, "meta_page_post");
    assert.equal(wf.id, "UJweAeJjyhJTduDf", "keeps the id n8n gave it (launch_runner calls it by id)");
    assert.equal(wf.settings.saveDataSuccessExecution, "none");
    assert.equal(wf.settings.saveDataErrorExecution, "none");
    assert.equal(wf.settings.saveManualExecutions, false);
    assert.equal(wf.settings.saveExecutionProgress, false);
    assert.equal(wf.settings.errorWorkflow, "y6By28m847mwyJwJ");
    const trigger = nodeOf(wf, "When called");
    assert.equal(trigger.type, "n8n-nodes-base.executeWorkflowTrigger");
    assert.equal(trigger.parameters.inputSource, "passthrough");
  });

  it("video_cta: the Gửi tin nhắn button goes on the video with the Page token only in the Authorization header", async () => {
    const wf = await load();
    const check = nodeOf(wf, "Check request");
    assert.deepEqual(run(check, {}, { op: "video_cta", page_id: "615", video_id: 2202886183639873 }), [{ json: { ok: true, op: "video_cta", page_id: "615", video_id: "2202886183639873" } }]);
    const refused = run(check, {}, { op: "video_cta", page_id: "615", video_id: "615_1" })[0].json;
    assert.equal(refused.ok, false);
    assert.match(JSON.stringify(refused), /video_id/);
    const node = nodeOf(wf, "Set video button");
    assert.equal(node.parameters.method, "POST");
    assert.equal(node.parameters.url, "=https://graph.facebook.com/v27.0/{{ $('Check request').first().json.video_id }}");
    assert.match(node.parameters.jsonBody, /call_to_action: \{ type: "MESSAGE_PAGE", value: \{\} \}/);
    assert.ok(!JSON.stringify(node.parameters).includes("access_token\""), "the token goes in the header, not in the body");
    assert.match(JSON.stringify(node.parameters.headerParameters), /OAuth ' \+ \$\('Get page token'\)/);
    assert.equal(node.onError, "continueRegularOutput");
    assert.deepEqual(targets(wf, "Phase").at(-1), ["Set video button"]);
    assert.deepEqual(targets(wf, "Set video button"), [["Meta reply"]]);
  });

  it("reads the Page token with the System User credential and sends it only in the Authorization header of its Meta calls", async () => {
    const wf = await load();
    const http = wf.nodes.filter((n) => n.type === "n8n-nodes-base.httpRequest");
    assert.deepEqual(http.map((n) => n.name).sort(), ["Create welcome flow", "Finish upload", "Get feed", "Get page token", "Get post", "Get status", "Get video", "Get video post", "Get welcome flows", "Read chunk", "Send chunk", "Set video button", "Start upload"]);
    for (const node of http) assert.equal(node.onError, "continueRegularOutput", `${node.name} never throws (an n8n error could carry the request)`);
    assert.ok(!JSON.stringify(wf.nodes).includes("graph-video"), "graph-video.facebook.com is deprecated and not allowed by the credential");
    const get = nodeOf(wf, "Get page token");
    assert.equal(get.parameters.url, `=${GRAPH}{{ ${C}.page_id }}`);
    assert.deepEqual(get.parameters.queryParameters.parameters, [{ name: "fields", value: "access_token" }]);
    assert.deepEqual(get.credentials, META);
    for (const name of ["Start upload", "Send chunk", "Finish upload"]) {
      const node = nodeOf(wf, name);
      assert.equal(node.parameters.method, "POST", name);
      assert.equal(node.parameters.url, `=${GRAPH}{{ ${C}.page_id }}/videos`, name);
      assert.equal(node.credentials, undefined, name);
      assert.deepEqual(node.parameters.headerParameters.parameters, AUTH, name);
    }
    const start = nodeOf(wf, "Start upload");
    assert.equal(start.parameters.contentType, "form-urlencoded");
    assert.deepEqual(start.parameters.bodyParameters.parameters, [
      { name: "upload_phase", value: "start" },
      { name: "file_size", value: `={{ String(${C}.file_size) }}` },
    ]);
    const chunk = nodeOf(wf, "Send chunk");
    assert.equal(chunk.parameters.contentType, "multipart-form-data");
    assert.deepEqual(chunk.parameters.bodyParameters.parameters, [
      { name: "upload_phase", value: "transfer" },
      { name: "upload_session_id", value: `={{ ${C}.upload_session_id }}` },
      { name: "start_offset", value: `={{ String(${C}.start_offset) }}` },
      { parameterType: "formBinaryData", name: "video_file_chunk", inputDataFieldName: "data" },
    ]);
    const finish = nodeOf(wf, "Finish upload");
    assert.equal(finish.parameters.contentType, "form-urlencoded");
    assert.deepEqual(finish.parameters.bodyParameters.parameters, [
      { name: "upload_phase", value: "finish" },
      { name: "upload_session_id", value: `={{ ${C}.upload_session_id }}` },
      { name: "description", value: `={{ ${C}.description }}` },
      { name: "published", value: "true" },
    ]);
    const read = nodeOf(wf, "Read chunk");
    assert.equal(read.parameters.url, "http://host.docker.internal:8790/files/read-video");
    assert.deepEqual(read.credentials, BRIDGE);
    assert.equal(read.parameters.options.response.response.responseFormat, "file");
    assert.equal(read.parameters.options.response.response.outputPropertyName, "data");
    assert.equal(read.parameters.jsonBody, `={{ JSON.stringify({ sku: ${C}.sku, path: ${C}.path, offset: ${C}.start_offset, length: ${C}.length, sku_pattern: ${C}.sku_pattern }) }}`);
    for (const name of ["Get status", "Get feed", "Get video", "Get post", "Get welcome flows", "Get video post"]) {
      const node = nodeOf(wf, name);
      assert.equal(node.parameters.method, "GET", name);
      assert.equal(node.credentials, undefined, name);
      assert.deepEqual(node.parameters.headerParameters.parameters, AUTH, name);
    }
    assert.equal(nodeOf(wf, "Get status").parameters.url, `=${GRAPH}{{ ${C}.video_id }}`);
    assert.deepEqual(nodeOf(wf, "Get status").parameters.queryParameters.parameters, [{ name: "fields", value: "status" }]);
    assert.equal(nodeOf(wf, "Get feed").parameters.url, `=${GRAPH}{{ ${C}.page_id }}/{{ ${C}.edge }}?{{ ${C}.query }}`);
    assert.equal(nodeOf(wf, "Get video").parameters.url, `=${GRAPH}{{ ${C}.video_id }}`);
    assert.deepEqual(nodeOf(wf, "Get video").parameters.queryParameters.parameters, [{ name: "fields", value: "id,created_time,permalink_url" }]);
    // meta_ads (P6 Task 10): the post check (M4) and the saved message templates (M2) use the Page token too.
    assert.equal(nodeOf(wf, "Get post").parameters.url, `=${GRAPH}{{ ${C}.post_id }}`);
    assert.deepEqual(nodeOf(wf, "Get post").parameters.queryParameters.parameters, [{ name: "fields", value: "id,is_eligible_for_promotion,promotable_id,permalink_url" }]);
    assert.equal(nodeOf(wf, "Get welcome flows").parameters.url, `=${GRAPH}{{ ${C}.page_id }}/welcome_message_flows?{{ ${C}.query }}`);
    // meta_ads (P6 Task 11, Q2): the post id of a video, read on the video itself (the field ecom-flow reads), Page token.
    assert.equal(nodeOf(wf, "Get video post").parameters.url, `=${GRAPH}{{ ${C}.video_id }}`);
    assert.deepEqual(nodeOf(wf, "Get video post").parameters.queryParameters.parameters, [{ name: "fields", value: "id,post_id,permalink_url" }]);
    const create = nodeOf(wf, "Create welcome flow");
    assert.equal(create.parameters.method, "POST");
    assert.equal(create.parameters.url, `=${GRAPH}{{ ${C}.page_id }}/welcome_message_flows`);
    assert.equal(create.credentials, undefined);
    assert.deepEqual(create.parameters.headerParameters.parameters, AUTH);
    assert.equal(create.parameters.jsonBody, `={{ JSON.stringify(${C}.template) }}`);
    const readers = wf.nodes.filter((n) => JSON.stringify(n.parameters).includes("$('Get page token')")).map((n) => n.name).sort();
    assert.deepEqual(readers, ["Create welcome flow", "Finish upload", "Get feed", "Get post", "Get status", "Get video", "Get video post", "Get welcome flows", "Page post result", "Send chunk", "Set video button", "Start upload"]);
  });

  it("every path ends in Page post result, the only node whose output goes back to launch_runner", async () => {
    const wf = await load();
    const ends = wf.nodes.map((n) => n.name).filter((name) => targets(wf, name).flat().length === 0);
    assert.deepEqual(ends, ["Page post result"]);
    assert.deepEqual(targets(wf, "When called"), [["Check request"]]);
    assert.deepEqual(targets(wf, "Check request"), [["Request ok?"]]);
    assert.deepEqual(targets(wf, "Request ok?"), [["Get page token"], ["Page post result"]]);
    assert.deepEqual(targets(wf, "Get page token"), [["Check page token"]]);
    assert.deepEqual(targets(wf, "Check page token"), [["Token ok?"]]);
    assert.deepEqual(targets(wf, "Token ok?"), [["Phase"], ["Page post result"]]);
    assert.deepEqual(nodeOf(wf, "Phase").parameters.rules.values.map((r) => r.outputKey), ["start", "transfer", "finish", "video_status", "feed", "video", "promotable", "welcome_flows", "welcome_flow_create", "video_post", "video_cta"]);
    assert.deepEqual(targets(wf, "Phase"), [["Start upload"], ["Read chunk"], ["Finish upload"], ["Get status"], ["Get feed"], ["Get video"], ["Get post"], ["Get welcome flows"], ["Create welcome flow"], ["Get video post"], ["Set video button"]]);
    assert.deepEqual(targets(wf, "Read chunk"), [["Chunk ok?"]]);
    assert.deepEqual(targets(wf, "Chunk ok?"), [["Send chunk"], ["Chunk read failed"]]);
    for (const name of ["Start upload", "Send chunk", "Finish upload", "Get status", "Get feed", "Get video", "Get post", "Get welcome flows", "Create welcome flow", "Get video post"]) assert.deepEqual(targets(wf, name), [["Meta reply"]], name);
    assert.deepEqual(targets(wf, "Meta reply"), [["Page post result"]]);
    assert.deepEqual(targets(wf, "Chunk read failed"), [["Page post result"]]);
  });

  it("Check request passes on only the values of the asked phase, and refuses missing or odd ones", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Check request");
    assert.deepEqual(run(node, {}, { op: "start", page_id: 61594042516099, file_size: 44916599, access_token: TOKEN }), [{ json: { ok: true, op: "start", page_id: "61594042516099", file_size: 44916599 } }]);
    const chunk = run(node, {}, { op: "transfer", page_id: "615", upload_session_id: "4417", start_offset: 1048576, end_offset: 2097152, sku: "GF393", path: "video/clip.mp4", sku_pattern: "", extra: TOKEN });
    assert.deepEqual(chunk, [{ json: { ok: true, op: "transfer", page_id: "615", upload_session_id: "4417", start_offset: 1048576, length: 1048576, sku: "GF393", path: "video/clip.mp4" } }]);
    assert.equal(run(node, {}, { op: "transfer", page_id: "615", upload_session_id: "4417", start_offset: 0, end_offset: 9, sku: "GF393", path: "video/clip.mp4", sku_pattern: "^A$" })[0].json.sku_pattern, "^A$");
    assert.deepEqual(run(node, {}, { op: "finish", page_id: "615", upload_session_id: 4417, description: "ប្រកាស 🎉" }), [
      { json: { ok: true, op: "finish", page_id: "615", upload_session_id: "4417", description: "ប្រកាស 🎉" } },
    ]);
    assert.deepEqual(run(node, {}, { op: "video_status", page_id: "615", video_id: 2202886183639873 }), [{ json: { ok: true, op: "video_status", page_id: "615", video_id: "2202886183639873" } }]);
    assert.deepEqual(run(node, {}, { op: "feed", page_id: "615", limit: 25 }), [{ json: { ok: true, op: "feed", page_id: "615", edge: "feed", query: "fields=id,message,created_time,object_id,is_published&limit=25" } }]);
    assert.equal(run(node, {}, { op: "feed", edge: "video_reels", page_id: "615", since: 100, until: 200, limit: 100 })[0].json.query, "fields=id,description,updated_time&limit=100&since=100&until=200");
    assert.equal(run(node, {}, { op: "feed", edge: "videos", page_id: "615", since: 100, limit: 25 })[0].json.query, "fields=id,description,updated_time&limit=25");
    assert.match(run(node, {}, { op: "feed", edge: "me/accounts", page_id: "615", limit: 25 })[0].json.res.error.message, /edge/);
    assert.deepEqual(run(node, {}, { op: "video", page_id: "615", video_id: "220" }), [{ json: { ok: true, op: "video", page_id: "615", video_id: "220" } }]);
    // meta_ads (P6 Task 11): the video whose post id is read; digits only.
    assert.deepEqual(run(node, {}, { op: "video_post", page_id: "615", video_id: 2202886183639873, extra: TOKEN }), [{ json: { ok: true, op: "video_post", page_id: "615", video_id: "2202886183639873" } }]);
    assert.equal(run(node, {}, { op: "feed", page_id: "615", since: 100, until: 200, limit: 100 })[0].json.query, "fields=id,message,created_time,object_id,is_published&limit=100&since=100&until=200");
    const bad = (json) => run(node, {}, json)[0].json;
    assert.match(bad({ op: "video_status", page_id: "615", video_id: "me" }).res.error.message, /video_id/);
    assert.match(bad({ op: "video_post", page_id: "615", video_id: "615_1" }).res.error.message, /video_id/);
    assert.match(bad({ op: "feed", page_id: "615", since: "1&access_token=x", limit: 500 }).res.error.message, /limit, since/);
    assert.match(bad({ op: "post", page_id: "me/accounts" }).res.error.message, /op, page_id/);
    assert.match(bad({ op: "start", page_id: "615", file_size: 0 }).res.error.message, /file_size/);
    assert.match(bad({ op: "transfer", page_id: "615", upload_session_id: "x", start_offset: 5, end_offset: 5, sku: "", path: "" }).res.error.message, /upload_session_id, start_offset, end_offset, sku, path/);
    // meta_ads (P6 Task 10): the post of this page only, one page of templates with Meta's cursor, the template body of /logic/ad-plan.
    assert.deepEqual(run(node, {}, { op: "promotable", page_id: "615", post_id: "615_122136280593468083", access_token: TOKEN }), [{ json: { ok: true, op: "promotable", page_id: "615", post_id: "615_122136280593468083" } }]);
    for (const post_id of ["122136280593468083", "999_1", "615_1&fields=access_token", ""]) assert.match(bad({ op: "promotable", page_id: "615", post_id }).res.error.message, /post_id/, post_id);
    assert.deepEqual(run(node, {}, { op: "welcome_flows", page_id: "615" }), [{ json: { ok: true, op: "welcome_flows", page_id: "615", query: "fields=id,name&limit=100" } }]);
    assert.equal(run(node, {}, { op: "welcome_flows", page_id: "615", after: "QVFIUm9=" })[0].json.query, "fields=id,name&limit=100&after=QVFIUm9%3D");
    assert.match(bad({ op: "welcome_flows", page_id: "615", after: "x&access_token=y" }).res.error.message, /after/);
    const template = { name: "H0382", eligible_platforms: ["messenger"], welcome_message_flow: [{ message: { text: "សួស្តីបងៗ {{user_full_name}}!", quick_replies: [{ content_type: "text", title: "H0382", payload: "H0382" }] } }] };
    assert.deepEqual(run(node, {}, { op: "welcome_flow_create", page_id: "615", template: { ...template, extra: TOKEN } }), [{ json: { ok: true, op: "welcome_flow_create", page_id: "615", template } }]);
    for (const t of [null, { ...template, name: " " }, { ...template, welcome_message_flow: [] }, { ...template, eligible_platforms: "messenger" }]) assert.match(bad({ op: "welcome_flow_create", page_id: "615", template: t }).res.error.message, /template/);
    const refused = bad({ op: "finish", page_id: "615", upload_session_id: "4417", description: " " });
    assert.equal(refused.ok, false);
    assert.equal(refused.stage, "input");
    assert.match(refused.res.error.message, /description/);
  });

  it("Check page token says yes or no and never passes the token on", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Check page token");
    assert.deepEqual(run(node, {}, { statusCode: 200, body: { access_token: TOKEN, id: "1" }, headers: {} }), [{ json: { ok: true } }]);
    const no = clean(run(node, {}, { statusCode: 400, body: { error: { code: 190, message: "Error validating access token" } } })[0].json);
    assert.equal(no.ok, false);
    assert.equal(no.stage, "page_token");
    assert.equal(no.res.body.error.code, 190);
    const empty = run(node, {}, { statusCode: 200, body: { id: "1", access_token: "" } })[0].json;
    assert.deepEqual(empty, { ok: false, stage: "page_token", res: { statusCode: 200, body: null, error: null } });
  });

  it("a chunk goes to Meta only when host_bridge gave exactly the asked bytes at the asked offset", async () => {
    const wf = await load();
    const expr = nodeOf(wf, "Chunk ok?").parameters.conditions.conditions[0].leftValue.replace(/^=\{\{ /, "").replace(/ \}\}$/, "");
    const okFor = (json) => new Function("$", "$json", `return (${expr});`)(fake({ "Check request": { start_offset: 1048576, length: 1048576 } }), json);
    assert.equal(okFor({ statusCode: 200, headers: { "content-length": "1048576", "x-offset": "1048576" } }), true);
    assert.equal(okFor({ statusCode: 200, headers: { "content-length": "1000", "x-offset": "1048576" } }), false);
    assert.equal(okFor({ statusCode: 200, headers: { "content-length": "1048576", "x-offset": "0" } }), false);
    assert.equal(okFor({ statusCode: 404, headers: {} }), false);
    const failed = nodeOf(wf, "Chunk read failed");
    assert.deepEqual(run(failed, {}, { statusCode: 404 }), [{ json: { stage: "video_read", res: { statusCode: 404, body: null, error: { message: "host_bridge /files/read-video: HTTP 404" } } } }]);
    assert.match(run(failed, {}, { statusCode: 200 })[0].json.res.error.message, /độ dài hoặc vị trí/);
  });

  it("Page post result keeps the chunked-upload fields, cuts Meta and n8n errors down and hides any token", async () => {
    const wf = await load();
    const node = nodeOf(wf, "Page post result");
    const withToken = { "Get page token": { statusCode: 200, body: { access_token: TOKEN, id: "1" } } };
    const refused = {
      stage: "meta",
      res: {
        statusCode: 400,
        headers: { "www-authenticate": 'OAuth "Facebook Platform" "invalid_token"', "x-fb-debug": "abc" },
        body: {
          error: {
            message: `Invalid OAuth access token - Cannot parse access token: ${TOKEN}`,
            type: "OAuthException",
            code: 190,
            error_subcode: 463,
            fbtrace_id: "Axyz",
            error_data: { access_token: TOKEN },
          },
        },
      },
    };
    assert.deepEqual(clean(run(node, withToken, refused)), [
      { json: { stage: "meta", relay: { statusCode: 400, body: { error: { code: 190, error_subcode: 463, type: "OAuthException", message: "Invalid OAuth access token - Cannot parse access token: [hidden]" } } } } },
    ]);
    // 1363037: Meta names the range it wants in error_data; is_transient goes on too.
    const offsets = { stage: "meta", res: { statusCode: 400, body: { error: { code: 6001, error_subcode: 1363037, message: "x", is_transient: false, error_data: { start_offset: "2097152", end_offset: 3145728 } } } } };
    assert.deepEqual(run(node, withToken, offsets)[0].json.relay.body.error, { code: 6001, error_subcode: 1363037, type: null, message: "x", is_transient: false, error_data: { start_offset: "2097152", end_offset: "3145728" } });
    // An n8n HTTP error item (network, timeout) may hold the request: only its message goes back, with tokens hidden.
    const broken = {
      stage: "meta",
      res: {
        error: {
          name: "RequestError",
          message: `getaddrinfo ENOTFOUND graph.facebook.com?access_token=${OTHER} (Bearer ${OTHER}, OAuth ${TOKEN})`,
          options: { headers: { Authorization: `OAuth ${TOKEN}` } },
          cause: { config: { headers: { Authorization: `Bearer ${OTHER}` } } },
          stack: `Error: x\n at ${TOKEN}`,
        },
      },
    };
    assert.deepEqual(clean(run(node, withToken, broken)), [
      { json: { stage: "meta", relay: { statusCode: null, body: null, error: { message: "getaddrinfo ENOTFOUND graph.facebook.com?access_token=[hidden] (Bearer [hidden], OAuth [hidden])" } } } },
    ]);
    const started = { stage: "meta", res: { statusCode: 200, headers: { "x-app-usage": "{}" }, body: { upload_session_id: "4417", video_id: "9001", start_offset: "0", end_offset: "1048576", note: TOKEN } } };
    assert.deepEqual(clean(run(node, withToken, started)), [{ json: { stage: "meta", relay: { statusCode: 200, body: { upload_session_id: "4417", video_id: "9001", start_offset: "0", end_offset: "1048576" } } } }]);
    assert.deepEqual(run(node, withToken, { stage: "meta", res: { statusCode: 200, body: { success: true } } })[0].json.relay.body, { success: true });
    assert.equal(run(node, withToken, { stage: "meta", res: { statusCode: 200, body: { other: 1 } } })[0].json.relay.body, null);
    // video_status: the status object only; feed: the posts, with post texts kept long (lookup by text) and paging (token in its links) dropped.
    const status = { stage: "meta", res: { statusCode: 200, body: { id: "220", status: { video_status: "ready", processing_progress: 100, uploading_phase: { status: "complete" } } } } };
    assert.deepEqual(run(node, withToken, status)[0].json.relay.body, { id: "220", status: { video_status: "ready", processing_progress: 100 } });
    const longText = "ប្រកាស ".repeat(200);
    const feedReply = {
      stage: "meta",
      res: {
        statusCode: 200,
        body: {
          data: [{ id: "615_1", message: `${longText}${TOKEN}`, created_time: "2026-11-27T17:06:10+0000", object_id: "220", is_published: true, likes: 3 }, "junk"],
          paging: { next: `${GRAPH}615/feed?access_token=${TOKEN}&after=x` },
        },
      },
    };
    const feedBody = clean(run(node, withToken, feedReply))[0].json.relay.body;
    assert.deepEqual(Object.keys(feedBody), ["data"]);
    assert.deepEqual(feedBody.data, [{ id: "615_1", message: `${longText}[hidden]`, created_time: "2026-11-27T17:06:10+0000", object_id: "220", is_published: true, description: "", updated_time: null }]);
    const reels = run(node, withToken, { stage: "meta", res: { statusCode: 200, body: { data: [{ id: "220", description: "ប្រកាស", updated_time: "2026-11-27T17:07:00+0000" }] } } })[0].json.relay.body.data;
    assert.deepEqual(reels, [{ id: "220", message: "", created_time: null, object_id: null, is_published: null, description: "ប្រកាស", updated_time: "2026-11-27T17:07:00+0000" }]);
    const video = run(node, withToken, { stage: "meta", res: { statusCode: 200, body: { id: "220", created_time: "2026-11-27T04:12:30+0000", permalink_url: "/reel/220/", from: { id: "615" } } } })[0].json.relay.body;
    assert.deepEqual(video, { id: "220", created_time: "2026-11-27T04:12:30+0000", permalink_url: "/reel/220/" });
    // video_post (meta_ads, P6 Task 11): the post id of the video goes back too.
    const videoPost = run(node, withToken, { stage: "meta", res: { statusCode: 200, body: { id: "220", post_id: "615_122136280593468083", permalink_url: "/reel/220/", from: TOKEN } } })[0].json.relay.body;
    assert.deepEqual(clean(videoPost), { id: "220", permalink_url: "/reel/220/", post_id: "615_122136280593468083" });
    // Get page token never ran (or failed): an unknown token shape is still hidden.
    const noToken = { stage: "page_token", res: { statusCode: 401, body: { error: { code: 190, message: `Bad token ${OTHER}` } }, error: null } };
    assert.deepEqual(clean(run(node, {}, noToken)), [{ json: { stage: "page_token", relay: { statusCode: 401, body: { error: { code: 190, error_subcode: null, type: null, message: "Bad token [hidden]" } } } } }]);
    const refusedInput = { ok: false, stage: "input", res: { statusCode: null, body: null, error: { message: "meta_page_post nhận thiếu hoặc sai op" } } };
    assert.deepEqual(run(node, {}, refusedInput), [{ json: { stage: "input", relay: { statusCode: null, body: null, error: { message: "meta_page_post nhận thiếu hoặc sai op" } } } }]);
    const unread = { stage: "video_read", res: { statusCode: 404, body: null, error: { message: "host_bridge /files/read-video: HTTP 404" } } };
    assert.equal(run(node, {}, unread)[0].json.stage, "video_read");
    assert.equal(run(node, {}, { stage: "post", res: {} })[0].json.stage, "meta");
    // meta_ads (P6 Task 10): the eligibility of the post, the id of a new template, template names and only the cursor of the next page.
    const eligible = { stage: "meta", res: { statusCode: 200, body: { id: "615_1", is_eligible_for_promotion: false, promotable_id: "615_1", permalink_url: "https://x/1", from: TOKEN } } };
    assert.deepEqual(clean(run(node, withToken, eligible))[0].json.relay.body, { id: "615_1", permalink_url: "https://x/1", promotable_id: "615_1", is_eligible_for_promotion: false });
    assert.deepEqual(run(node, withToken, { stage: "meta", res: { statusCode: 200, body: { flow_id: "555" } } })[0].json.relay.body, { flow_id: "555" });
    const flows = {
      stage: "meta",
      res: { statusCode: 200, body: { data: [{ id: "9", name: `H0382 ${TOKEN}`, welcome_message: {} }], paging: { cursors: { before: "B", after: "QVFI" }, next: `${GRAPH}615/welcome_message_flows?access_token=${TOKEN}&after=QVFI` } } },
    };
    const flowBody = clean(run(node, { ...withToken, "Check request": { op: "welcome_flows" } }, flows))[0].json.relay.body;
    assert.deepEqual(flowBody.paging, { after: "QVFI", has_next: true });
    assert.equal(flowBody.data[0].name, "H0382 [hidden]");
    assert.equal(flowBody.data[0].id, "9");
    const lastFlows = run(node, { ...withToken, "Check request": { op: "welcome_flows" } }, { stage: "meta", res: { statusCode: 200, body: { data: [], paging: { cursors: { after: "Z" } } } } })[0].json.relay.body;
    assert.deepEqual(lastFlows, { data: [], paging: { after: "Z", has_next: false } });
    const long = run(node, withToken, { stage: "meta", res: { statusCode: 500, body: { error: { code: 2, message: "x".repeat(2000) } } } })[0].json;
    assert.ok(long.relay.body.error.message.length <= 500);
  });
});

describe("tasks rows of the default flow and /retry, /status per task (TSK-1, Task 5)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const runEach = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { item: { json } });

  it("task_track reads the SKU's rows, asks host_bridge (/logic/task-track) and inserts or updates each row it returns", async () => {
    const wf = await load("task_track");
    const columns = (await import("node:fs")).readFileSync(new URL("../../data_tables/tasks.json", import.meta.url), "utf8");
    const tableColumns = JSON.parse(columns).columns.map((c) => c.name);
    assert.ok(wf.id, "the id stays in the file (push.mjs would create a duplicate)");
    assert.equal(wf.settings.errorWorkflow, (await load("error_handler")).id);
    assert.equal(nodeOf(wf, "When called").parameters.inputSource, "passthrough");
    assert.deepEqual(targets(wf, "When called"), [["Load settings"]]);
    assert.deepEqual(targets(wf, "Load settings"), [["Load tasks"]]);
    assert.deepEqual(targets(wf, "Load tasks"), [["Task track"]]);
    // Task 7: the rows are written first, then the queued image sets host_bridge started (Split starts); Task 8: then the posts.
    assert.deepEqual(targets(wf, "Task track"), [["Split writes", "Split starts", "Split post starts", "Split post run starts"]], "Task 10: post runs");
    assert.deepEqual(targets(wf, "Split writes"), [["New task?"]]);
    assert.deepEqual(targets(wf, "New task?"), [["Insert task row"], ["Update task row"]]);
    const loadTasks = nodeOf(wf, "Load tasks");
    assert.equal(loadTasks.parameters.dataTableId.value, "hvJiJtuO6frMvqkg");
    assert.equal(loadTasks.executeOnce, true);
    assert.equal(loadTasks.alwaysOutputData, true, "a SKU without rows still reaches host_bridge");
    assert.deepEqual(loadTasks.parameters.filters.conditions, [{ keyName: "sku", condition: "eq", keyValue: "={{ String($('When called').first().json.sku ?? '').toUpperCase() }}" }]);

    const http = nodeOf(wf, "Task track");
    assert.equal(http.parameters.url, "http://host.docker.internal:8790/logic/task-track");
    assert.equal(http.credentials.httpHeaderAuth.name, "host_bridge_secret");
    assert.equal(http.executeOnce, true);
    const expr = http.parameters.jsonBody.replace(/^=\{\{ JSON\.stringify\(/, "").replace(/\) \}\}$/, "");
    const body = (called) =>
      new Function("$", `return (${expr});`)(fake({ "When called": called, "Load settings": [{ key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" }], "Load tasks": [{}, { task_id: "GF393-images-01", sku: "GF393", id: 4 }] }));
    const skuRow = { sku: "gf393", status: "images_review", image_round: 2, id: 7 };
    const fromRow = body(skuRow);
    assert.equal(fromRow.sku, "GF393");
    assert.deepEqual(fromRow.rows, [{ task_id: "GF393-images-01", sku: "GF393", id: 4 }], "the empty item of an empty table is dropped");
    assert.deepEqual(fromRow.sku_row, skuRow);
    assert.equal(fromRow.changes, null);
    assert.equal(fromRow.sku_pattern, "^[A-Z][A-Z0-9]{2,15}$");
    assert.ok(!Number.isNaN(Date.parse(fromRow.now)));
    const changes = [{ type: "post", status: "done", step: "launching" }];
    const fromChanges = body({ sku: "GF393", changes });
    assert.deepEqual([fromChanges.sku_row, fromChanges.changes], [null, changes]);

    const split = nodeOf(wf, "Split writes");
    const row = { task_id: "GF393-images-01", sku: "GF393", status: "waiting" };
    assert.deepEqual(runAll(split, {}, [{ statusCode: 200, body: { ok: true, writes: [{ op: "update", task_id: "GF393-images-01", row }] } }]), [{ json: { op: "update", ...row } }]);
    assert.deepEqual(runAll(split, {}, [{ statusCode: 200, body: { ok: true, writes: [] } }]), []);
    // A bookkeeping failure alerts (error_handler) but never carries [sku=...]: it must not block the SKU.
    assert.throws(() => runAll(split, {}, [{ statusCode: 404, body: { error: { message_vi: "Không có route" } } }]), (e) => /task-track: Không có route/.test(e.message) && !e.message.includes("[sku="));
    assert.throws(() => runAll(split, {}, [{ statusCode: 200, body: { ok: false, error: { code: "TASK_STATUS_INVALID", message_vi: "Sai trạng thái." } } }]), (e) => /Sai trạng thái/.test(e.message) && !e.message.includes("[sku="));

    const insert = nodeOf(wf, "Insert task row").parameters;
    assert.equal(insert.operation, "insert");
    assert.deepEqual(Object.keys(insert.columns.value), tableColumns);
    for (const column of tableColumns) assert.equal(insert.columns.value[column], `={{ $json.${column} }}`);
    const update = nodeOf(wf, "Update task row").parameters;
    assert.equal(update.operation, "update");
    assert.deepEqual(update.filters.conditions, [{ keyName: "task_id", condition: "eq", keyValue: "={{ $json.task_id }}" }], "every duplicate row of the task is updated");
    assert.deepEqual(Object.keys(update.columns.value), tableColumns.filter((c) => c !== "task_id"));
  });

  // Each default-flow node that writes skus.status gets a side branch to Track task (or to a node that shapes explicit changes).
  // n8n execution order v1 runs the topmost child branch first: the side branch must sit above the main next node, otherwise it
  // would run only after the rest of the workflow (an approval can wait hours).
  const HOOKS = {
    image_generation: { "Mark SKU images": "Track task", "Mark SKU images_review": "Track task", "Block SKU max rounds": "Track task", "Mark SKU content": "Track task" },
    content_writing: { "Mark SKU content round": "Track task", "Mark SKU content_review": "Track task", "Mark SKU translating": "Track task", "Block SKU max content rounds": "Track task" },
    khmer_translation: { "Mark SKU waiting_video": "Track task" },
    video_watch: { "Mark SKU ready": "Track task", "Mark SKU scheduled": "Track task" },
    launch_runner: { "Mark SKU launching": "Post task change" },
    error_handler: { "Block SKU": "Track task" },
    approval_watchdog: { "Block SKU": "Track task" },
    telegram_poller: {},
  };
  it("every default-flow step and every block writes the task through task_track, first and without stopping the flow", async () => {
    const taskTrackId = (await load("task_track")).id;
    for (const [name, hooks] of Object.entries(HOOKS)) {
      const wf = await load(name);
      const track = nodeOf(wf, "Track task");
      assert.equal(track.type, "n8n-nodes-base.executeWorkflow", name);
      assert.deepEqual(track.parameters, { workflowId: { __rl: true, mode: "id", value: taskTrackId }, mode: "each", options: { waitForSubWorkflow: true } }, name);
      assert.equal(track.onError, "continueRegularOutput", `${name}: a bookkeeping failure must not stop the flow`);
      assert.deepEqual(targets(wf, "Track task"), [], name);
      for (const [hook, side] of Object.entries(hooks)) {
        const children = targets(wf, hook)[0];
        assert.ok(children.includes(side), `${name}: ${hook} → ${side}`);
        const y = nodeOf(wf, side).position[1];
        for (const other of children.filter((c) => c !== side)) assert.ok(y < nodeOf(wf, other).position[1], `${name}: ${side} sits above ${other}`);
        if (side !== "Track task") assert.deepEqual(targets(wf, side), [["Track task"]], `${name}: ${side} → Track task`);
      }
    }
  });

  it("a launch ends the post task only when host_bridge says it was the last slot", async () => {
    const launch = await load("launch_runner");
    const post = nodeOf(launch, "Post task change");
    const change = (finish) => runAll(post, { "Pick launch": { sku: "GF393", fanpage: "steelman" }, "Check finish": finish }, [{}])[0].json;
    assert.deepEqual(change({ sku_status: "launching", post_done: true }), { sku: "GF393", changes: [{ type: "post", status: "done", step: "launching" }] });
    assert.deepEqual(change({ sku_status: "launching", post_done: false }).changes[0], { type: "post", status: "running", step: "launching" });
    assert.deepEqual(change({ sku_status: "scheduled" }).changes[0], { type: "post", status: "running", step: "scheduled" }, "a dry run (or an old host_bridge) never ends it");
  });

  it("telegram_poller reads each table once per poll: a read node runs once per input item, so a chain multiplies the rows", async () => {
    // 2026-12-09: Load settings (35 rows) -> Load skus ran 35 times (420 rows) -> Load approvals ran 420 times (32,760 rows),
    // 5 s of reads against the 9 s executionTimeout; the poll was cancelled after sending and before saving the offset.
    const wf = await load("telegram_poller");
    const reads = wf.nodes.filter((n) => n.type === "n8n-nodes-base.dataTable" && n.parameters.operation === "get" && n.parameters.returnAll === true);
    assert.deepEqual(reads.map((n) => n.name).sort(), ["Load approvals", "Load scenes", "Load settings", "Load skus", "Load slots", "Load tasks"]);
    for (const node of reads.filter((n) => n.name !== "Load settings")) {
      assert.equal(node.executeOnce, true, `${node.name} reads its table once per poll, whatever the number of rows before it`);
    }
  });

  it("telegram_poller sends the SKU's tasks rows to /logic/route-command; the SKU is the first word of the argument", async () => {
    const wf = await load("telegram_poller");
    assert.deepEqual(targets(wf, "Load approvals"), [["Load slots"]]);
    assert.deepEqual(targets(wf, "Load slots"), [["Load tasks"]]);
    assert.deepEqual(targets(wf, "Load tasks"), [["Menu request"]], "Menu request reads the tasks too (MNU, Task 10)");
    const loadTasks = nodeOf(wf, "Load tasks");
    assert.equal(loadTasks.parameters.dataTableId.value, "hvJiJtuO6frMvqkg");
    assert.equal(loadTasks.alwaysOutputData, true, "an empty tasks table must not stop the poller");
    assert.equal(loadTasks.executeOnce, true, "read once per poll, whatever the number of approvals rows");
    const route = nodeOf(wf, "Route updates");
    const out = new Function("$", "$input", route.parameters.jsCode)(
      (name) => {
        if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }, { json: { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" } }] };
        if (name === "Load skus") return { all: () => [{ json: { sku: "H0372", status: "blocked" } }] };
        if (name === "Load tasks") return { all: () => [{ json: {} }, { json: { task_id: "H0372-images-01", sku: "H0372", status: "blocked" } }, { json: { task_id: "GF393-post-01", sku: "GF393" } }] };
        if (name === "Telegram update") return forwardedUpdate({ update_id: 5, message: { chat: { id: 7 }, text: "/retry h0372 images 01" } });
        return { all: () => [] };
      },
      noInput,
    );
    assert.deepEqual(out[0].json.sku_row, { sku: "H0372", status: "blocked" });
    assert.deepEqual(out[0].json.task_rows, [{ task_id: "H0372-images-01", sku: "H0372", status: "blocked" }]);
    assert.equal(out[0].json.arg, "h0372 images 01");
    const template = nodeOf(wf, "Route command").parameters.jsonBody;
    assert.match(template, /sku_row: \$json\.sku_row, task_rows: \$json\.task_rows \?\? \[\], /);
    // /retry also sends the SKU's slots and meta_dry_run (retry of a posting step needs a waiting slot).
    const body = (json) =>
      JSON.parse(
        new Function("$json", "$", `return (${template.replace(/^=\{\{|\}\}$/g, "")});`)(json, (name) => ({
          all: () =>
            name === "Load slots"
              ? [{ json: {} }, { json: { sku: "H0372", state: "dry_run" } }, { json: { sku: "GF393", state: "reserved" } }]
              : [{ json: { key: "meta_dry_run", value: "true" } }],
        })),
      );
    const retry = body(out[0].json);
    assert.deepEqual([retry.slot_rows, retry.meta_dry_run], [[{ sku: "H0372", state: "dry_run" }], "true"]);
    const other = body({ ...out[0].json, command: "status" });
    assert.equal("slot_rows" in other || "meta_dry_run" in other, false);
  });

  it("kind retry_task writes the restored task status, then goes on through the legacy retry of its step or replies", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.equal(keys.at(-1), "retry_task");
    const outs = targets(wf, "Route kind");
    assert.deepEqual(outs[keys.indexOf("retry_task")], ["Retried task change", "Route retry task"]);
    assert.deepEqual(outs[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    assert.ok(nodeOf(wf, "Retried task change").position[1] < nodeOf(wf, "Route retry task").position[1], "the task row is written before the retry starts");
    assert.deepEqual(targets(wf, "Retried task change"), [["Track task"]]);
    assert.deepEqual(targets(wf, "Route retry task"), [["Retry task next"]]);
    // Task 8: posts NN >= 02 (retry_post, retry_post_translation) after the image sets of Task 7.
    // Task 10: post runs NN >= 02 stopped at the choice (retry_post_run_ask) start post_request again.
    assert.deepEqual(nodeOf(wf, "Retry task next").parameters.rules.values.map((r) => r.outputKey), ["retry_images", "retry_content", "retry_translation", "retry_launch", "retry_image_set", "retry_post", "retry_post_translation", "retry_post_run_ask"]);
    assert.equal(nodeOf(wf, "Retry task next").parameters.options.fallbackOutput, "extra");
    assert.deepEqual(targets(wf, "Retry task next"), [["Reset SKU for retry"], ["Reset SKU for content retry"], ["Reset SKU for translation retry"], ["Reset SKU for launch retry"], ["Build image set retry input"], ["Build post retry input"], ["Build post translation retry input"], ["Start post request"], ["Host bridge health"]]);

    const item = { update_id: 5, chat_id: "7", kind: "retry_task", sku: "GF393", task_id: "GF393-post-01", type: "post", run_no: 1, step: "launching", start_round: null, restore_status: "running" };
    const change = nodeOf(wf, "Retried task change");
    assert.deepEqual(runAll(change, {}, [{ ...item, track: true, next: { kind: "retry_launch", sku: "GF393", restore_status: "launching" } }, { ...item, track: false }]), [
      { json: { sku: "GF393", changes: [{ type: "post", run_no: 1, status: "running", step: "launching" }] } },
    ]);
    assert.deepEqual(runAll(change, {}, [{ ...item, type: "images", step: "images_review", start_round: 3, restore_status: "queued", track: true }])[0].json.changes, [
      { type: "images", run_no: 1, status: "queued", step: "images_review", round: 3 },
    ]);
    const next = nodeOf(wf, "Route retry task");
    assert.equal(next.parameters.mode, "runOnceForEachItem");
    assert.deepEqual(runEach(next, {}, { ...item, next: { kind: "retry_launch", sku: "GF393", restore_status: "launching" } }).json, { update_id: 5, chat_id: "7", kind: "retry_launch", sku: "GF393", restore_status: "launching" });
    assert.equal(runEach(next, {}, item).json.kind, "reply", "an older host_bridge without next still ends with a reply");
  });

  it("Build reply shows the task summary for /status and the per-task /retry answers", async () => {
    const wf = await load("telegram_poller");
    const reply = nodeOf(wf, "Build reply");
    const run = (route, skus = [{ sku: "GF393", name: "Túi", status: "launching", image_round: 3, content_round: 1 }]) =>
      new Function("$", "$input", reply.parameters.jsCode)(
        (name) => {
          if (name === "Merge command route") return { item: { json: { chat_id: "7", ...route } } };
          if (name === "Load settings") return { all: () => [{ json: { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" } }] };
          if (name === "Load skus") return { all: () => skus.map((json) => ({ json })) };
          return { all: () => [] };
        },
        { item: { json: {} } },
      ).json.text;
    assert.equal(run({ command: "status", arg: "gf393", text_vi: "GF393: 1 task (1 đang chạy)\n• Lượt đăng 01: đang chạy\nLuồng chính: launching" }), "GF393 · Túi\nGF393: 1 task (1 đang chạy)\n• Lượt đăng 01: đang chạy\nLuồng chính: launching\nVòng ảnh: 3 · vòng bài: 1");
    assert.match(run({ command: "status", arg: "GF393" }), /^GF393 · Túi\nTrạng thái: launching\nVòng ảnh: 3\nLỗi gần nhất: không$/, "an older host_bridge (no text_vi): the old lines");
    assert.equal(run({ command: "status", arg: "XX999" }), "Không thấy SKU XX999.");
    assert.equal(run({ kind: "retry_task", command: undefined, next: { kind: "reply", command: "retry_task_queued", text_vi: "Bộ ảnh 01 của GF393 xếp hàng <sau>." } }), "Bộ ảnh 01 của GF393 xếp hàng &lt;sau&gt;.");
    assert.equal(run({ command: "retry_choose", text_vi: "GF393 có 2 task đang kẹt. Gõ một trong các lệnh:\n/retry GF393 images\n/retry GF393 post" }), "GF393 có 2 task đang kẹt. Gõ một trong các lệnh:\n/retry GF393 images\n/retry GF393 post");
    assert.equal(run({ command: "retry_task_not_blocked", arg: "GF393", type: "images", run_no: 2, current_status: "waiting" }), "Task images 02 của GF393 đang ở trạng thái waiting, chỉ /retry khi đang blocked.");
    assert.equal(run({ command: "retry_task_not_blocked", arg: "GF393", type: "post", run_no: null, current_status: null }), "SKU GF393 không có task post đang blocked.");
    assert.equal(run({ command: "retry_type_bad", arg: "GF393", type: "ads", types: ["images", "write", "post"] }), 'Không có loại task "ads". Dùng: /retry GF393 images|write|post [NN].');
    assert.match(run({ command: "retry_bad", arg: "x" }), /images\|write\|post \[NN\]/);
  });
});

describe("image set NN >= 02 on demand: /images SKU [idea] (IMG-3, TSK-1, Task 7)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const runEach = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { item: { json } });
  const bodyOf = (node, refs) => new Function("$", `return (${node.parameters.jsonBody.replace(/^=\{\{ JSON\.stringify\(/, "").replace(/\) \}\}$/, "")});`)(fake(refs));

  const set2 = { sku: "GF393", set: 2, set_no: "02", is_main_set: false, images_dir: "02_images/set_02", approved_dir: "02_images/set_02/approved", task_id: "GF393-images-02", idea: "bãi biển", set_label: " · bộ ảnh 02", approval_stage: "images_set_02", chat_id: "7" };
  const set1 = { sku: "GF393", set: 1, set_no: "01", is_main_set: true, images_dir: "02_images", approved_dir: "02_images/approved", task_id: null, idea: "", set_label: "", approval_stage: "images", chat_id: "7" };

  it("image_generation takes the set folder from /logic/version-paths; set NN needs its task id; set 01 keeps skus.image_round", async () => {
    const wf = await load("image_generation");
    assert.deepEqual(targets(wf, "Load skus"), [["Resolve set paths"]]);
    assert.deepEqual(targets(wf, "Resolve set paths"), [["Resolve image settings"]]);
    assert.match(nodeOf(wf, "Resolve set paths").parameters.url, /\/logic\/version-paths$/);
    assert.deepEqual(bodyOf(nodeOf(wf, "Resolve set paths"), { "When called": { sku: "GF393", start_round: 1 } }), {});
    assert.deepEqual(bodyOf(nodeOf(wf, "Resolve set paths"), { "When called": { sku: "GF393", set: "2" } }), { set: 2 });
    const validate = nodeOf(wf, "Validate input and settings");
    const run = (input, paths) =>
      runAll(
        validate,
        {
          "When called": input,
          "Load settings": [{ key: "telegram_chat_id", value: "7" }],
          "Load skus": [{ sku: "GF393", image_round: 3 }],
          "Resolve set paths": { statusCode: 200, body: paths },
        },
        [{ statusCode: 200, body: { ok: true, settings: { images_per_set: 6, max_image_rounds: 10, quick_reply_images: 6, start_round: 2 } } }],
      )[0].json;
    const main = run({ sku: "gf393" }, { set: 1, images_dir: "02_images", approved_dir: "02_images/approved" });
    assert.deepEqual([main.set, main.is_main_set, main.images_dir, main.sku_row_image_round, main.set_label, main.approval_stage, main.task_id], [1, true, "02_images", 3, "", "images", null]);
    const extra = run({ sku: "GF393", set: 2, task_id: "GF393-images-02", idea: "biển" }, { set: 2, images_dir: "02_images/set_02", approved_dir: "02_images/set_02/approved" });
    assert.deepEqual(
      [extra.set, extra.is_main_set, extra.images_dir, extra.sku_row_image_round, extra.set_label, extra.approval_stage, extra.task_id, extra.idea],
      [2, false, "02_images/set_02", 2, " · bộ ảnh 02", "images_set_02", "GF393-images-02", "biển"],
    );
    assert.throws(() => run({ sku: "GF393", set: 2 }, { set: 2, images_dir: "02_images/set_02", approved_dir: "x" }), /\[sku=GF393\] Thiếu task_id cho bộ ảnh 02/);
  });

  it("every skus write of image_generation is behind a set 01 gate; set NN writes task images NN instead and goes on the same way", async () => {
    const wf = await load("image_generation");
    const gates = {
      "Main set? (round)": ["Mark SKU images", "Extra set running", "Prepare progress notice"],
      "Main set? (review)": ["Mark SKU images_review", "Extra set waiting", "Send album to Telegram"],
      "Main set? (max rounds)": ["Block SKU max rounds", "Extra set blocked", "Send manual fallback notice"],
      "Main set? (done)": ["Mark SKU content", "Extra set done", "Send set ready notice"],
    };
    for (const [gate, [mark, side, next]] of Object.entries(gates)) {
      assert.equal(nodeOf(wf, gate).parameters.conditions.conditions[0].leftValue, "={{ $('Validate input and settings').first().json.is_main_set }}");
      assert.deepEqual(targets(wf, gate), [[mark], [side, next]], gate);
      assert.deepEqual(targets(wf, side), [["Track task"]]);
      assert.ok(nodeOf(wf, side).position[1] < nodeOf(wf, next).position[1], `${side} sits above ${next}`);
      const into = Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t.node === mark)).map(([name]) => name);
      assert.deepEqual(into, [gate], `${mark} is only reached through ${gate}`);
    }
    assert.ok(!targets(wf, "Main set? (done)")[1].includes("Prepare content_writing input"), "set NN never starts content writing");
    const refs = { "Validate input and settings": set2, "Round loop state": { round: 3 }, "Verify image_round output": { round: 3 }, "Build manual fallback alert": { last_error: "Đã tới trần" } };
    assert.deepEqual(runAll(nodeOf(wf, "Extra set running"), refs, [{}])[0].json, { sku: "GF393", changes: [{ type: "images", run_no: 2, status: "running", step: "images", round: 3 }] });
    assert.deepEqual(runAll(nodeOf(wf, "Extra set waiting"), refs, [{}])[0].json.changes, [{ type: "images", run_no: 2, status: "waiting", step: "images_review", round: 3 }]);
    assert.deepEqual(runAll(nodeOf(wf, "Extra set blocked"), refs, [{}])[0].json.changes, [{ type: "images", run_no: 2, status: "blocked", step: "images_review", last_error: "Đã tới trần" }]);
    assert.deepEqual(runAll(nodeOf(wf, "Extra set done"), refs, [{}])[0].json.changes, [{ type: "images", run_no: 2, status: "done", step: "images_review" }]);
    // An expired review blocks task NN (approval_watchdog does not block the SKU for images_set_NN); set 01 is unchanged.
    assert.deepEqual(targets(wf, "Stop on expired"), [["Extra set? (expired)"]]);
    assert.deepEqual(targets(wf, "Extra set? (expired)"), [["Extra set expired"]]);
    assert.deepEqual(runAll(nodeOf(wf, "Extra set expired"), { ...refs, "Unpack approval answer": { ap: { round: 4 } } }, [{}])[0].json.changes, [
      { type: "images", run_no: 2, status: "blocked", step: "images_review", round: 4, last_error: "Hết hạn duyệt bộ ảnh 02 vòng 4." },
    ]);
  });

  it("image_generation sends the set to image_round and to the files and Flow routes, and names the set in its messages", async () => {
    const wf = await load("image_generation");
    const ref = { "Validate input and settings": set2 };
    const input = runAll(nodeOf(wf, "Prepare image_round input"), { ...ref, "Round loop state": { sku: "GF393", round: 1 } }, [{}])[0].json;
    assert.deepEqual(input, { sku: "GF393", round: 1, set: 2, images_dir: "02_images/set_02", task_id: "GF393-images-02", idea: "bãi biển" });
    assert.deepEqual(runAll(nodeOf(wf, "Prepare image_round input"), { "Validate input and settings": set1, "Round loop state": { sku: "GF393", round: 1 } }, [{}])[0].json, { sku: "GF393", round: 1 });
    assert.match(nodeOf(wf, "Approve round").parameters.jsonBody, /set: \$\('Validate input and settings'\)\.first\(\)\.json\.set/);
    assert.match(nodeOf(wf, "Check approved folder").parameters.jsonBody, /\$json\.set > 1 \? \{ set: \$json\.set \}/);
    assert.match(nodeOf(wf, "Read prev feedback").parameters.jsonBody, /images_dir \+ '\/round_'/);
    assert.equal(nodeOf(wf, "Insert redo row").parameters.columns.value.stage, "={{ $('Validate input and settings').first().json.approval_stage }}");
    const prompt = runAll(
      nodeOf(wf, "Build approval prompt"),
      { "Approval loop state": { sku: "GF393", round: 2, max_image_rounds: 10, images_per_set: 1, round_result: {}, set_label: " · bộ ảnh 02", approval_stage: "images_set_02" } },
      [{ body: { note_vi: null } }],
    )[0].json;
    assert.equal(prompt.stage, "images_set_02");
    assert.match(prompt.text, /^🖼 SKU GF393 · bộ ảnh 02 · Duyệt ảnh vòng 2\/10/);
    const done = nodeOf(wf, "Approved done");
    const approved = { sku: "GF393", chat_id: "7", quick_reply_images: 6, approved_names: ["image_1.jpg"], from_check_approved: false };
    const ok = runAll(done, ref, [approved])[0].json;
    assert.equal(ok.outcome, "ok");
    assert.match(ok.notice_text, /Bộ ảnh 02 của SKU GF393 đã duyệt \(1 ảnh trong 02_images\\set_02\\approved\\\)/);
    assert.doesNotMatch(ok.notice_text, /2K|content/);
    const notice = runAll(nodeOf(wf, "Build manual fallback alert"), ref, [{ exhausted_info: { sku: "GF393", chat_id: "7", images_per_set: 6, max_image_rounds: 10 } }])[0].json.notice_text;
    assert.match(notice, /GF393 · bộ ảnh 02 đã tới trần/);
    assert.match(notice, /02_images\\set_02\\approved\\ rồi gõ \/retry GF393 images 02$/);
  });

  it("image_generation no longer upscales: an approval goes straight to Approved done, and the review note gets the image sizes (NOUP-3, NOUP-4)", async () => {
    const wf = await load("image_generation");
    assert.deepEqual(
      wf.nodes.filter((n) => /upscale/i.test(n.name) || /\/flow\/upscale/.test(JSON.stringify(n.parameters))).map((n) => n.name),
      [],
      "no node asks Flow for 2K",
    );
    assert.deepEqual(targets(wf, "Verify approve round"), [["Approved done"]]);
    assert.deepEqual(targets(wf, "Prepare approved from check"), [["Approved done"]]);
    // KQT-11 (Task 9): the set gate is reached through the task-alive gate (a cancelled task writes nothing).
    assert.deepEqual(targets(wf, "Approved done"), [["Load tasks (done)"]]);
    assert.deepEqual(targets(wf, "Task alive? (done)"), [["Main set? (done)"]]);
    assert.deepEqual(targets(wf, "If approved ready")[0], ["Prepare approved from check"]);
    const main = runAll(nodeOf(wf, "Approved done"), { "Validate input and settings": set1 }, [{ sku: "GF393", chat_id: "7", quick_reply_images: 6, approved_names: ["a.png", "b.png"], from_check_approved: false }])[0].json;
    assert.deepEqual(main, { outcome: "ok", sku: "GF393", chat_id: "7", notice_text: "✅ Bộ ảnh SKU GF393 đã duyệt (2 ảnh trong approved/, dùng 2 ảnh đầu cho mẫu /GF393). Trạng thái: content." });
    const manual = runAll(nodeOf(wf, "Approved done"), { "Validate input and settings": set1 }, [{ sku: "GF393", chat_id: "7", quick_reply_images: 6, approved_names: ["a.png"], from_check_approved: true }])[0].json;
    assert.match(manual.notice_text, /Đã nhận đủ 1 ảnh làm tay trong approved\/ của SKU GF393/);
    for (const name of ["Send content ready notice", "Send set ready notice"]) assert.match(nodeOf(wf, name).parameters.text, /\$\('Approved done'\)/);
    // The review note: sizes are read from the round's files, then passed on; unreadable sizes are left out.
    assert.deepEqual(targets(wf, "Approval loop state"), [["Image sizes"]]);
    assert.deepEqual(targets(wf, "Image sizes"), [["Round note"]]);
    assert.match(nodeOf(wf, "Image sizes").parameters.url, /\/files\/image-sizes$/);
    const loop = { round: 2, max_image_rounds: 10 };
    const body = (response) => JSON.parse(new Function("$", "$json", `return ${nodeOf(wf, "Round note").parameters.jsonBody.slice(3, -2)}`)((name) => (name === "Approval loop state" ? { first: () => ({ json: loop }) } : undefined), response));
    assert.deepEqual(body({ statusCode: 200, body: { images: [{ index: 1, width: 2048, height: 2048 }, { index: 2, width: null, height: null }, { index: 3, width: 1024, height: 1024 }] } }), {
      round: 2,
      max_image_rounds: 10,
      images: [{ index: 1, width: 2048, height: 2048 }, { index: 3, width: 1024, height: 1024 }],
      // WMK-7: no watermark result on this round state, so none is flagged.
      watermarks: [],
    });
    assert.deepEqual(body({ statusCode: 500, body: {} }).images, []);
  });

  it("errors of a set NN carry [task=SKU-images-NN] after the SKU tag; set 01 errors are unchanged", async () => {
    for (const name of ["image_generation", "image_round", "image_score_batch"]) {
      const wf = await load(name);
      for (const node of wf.nodes.filter((n) => n.parameters?.jsCode?.includes("'[sku='"))) {
        assert.ok(node.parameters.jsCode.startsWith("const TASK_TAG = "), `${name}/${node.name}`);
        assert.doesNotMatch(node.parameters.jsCode, /'\[sku=' \+ [\w.]+ \+ '\] '(?! \+ TASK_TAG)/, `${name}/${node.name}`);
      }
    }
    const round = await load("image_round");
    const verify = nodeOf(round, "Verify Flow enqueue");
    const fail = (called) => {
      try {
        runAll(verify, { "When called": called, "Build Flow job": { sku: "GF393", round: 1 } }, [{ statusCode: 500, error: { message: "down" } }]);
      } catch (error) {
        return error.message;
      }
      return "";
    };
    assert.match(fail({ sku: "GF393", set: 2, task_id: "GF393-images-02" }), /^\[sku=GF393\] \[task=GF393-images-02\] POST \/flow\/jobs lỗi HTTP 500/);
    assert.match(fail({ sku: "GF393" }), /^\[sku=GF393\] POST \/flow\/jobs lỗi HTTP 500/);
  });

  it("image_round writes set NN in its folder, plans fresh scenes from the idea and leaves the skus row to set 01", async () => {
    const wf = await load("image_round");
    const validate = nodeOf(wf, "Validate input and config");
    const sop = { statusCode: 200, body: { text: "x" } };
    const runValidate = (called) =>
      runAll(validate, { "When called": called, "Read image rules": sop, "Read script prompt": sop, "Read score prompt": sop, "Load skus": [{ sku: "GF393" }], "Load settings": [{}] }, [{ statusCode: 200, body: { ok: true, config: { sku: "GF393", round: 1 } } }])[0].json;
    assert.deepEqual([runValidate({ sku: "GF393" }).set, runValidate({ sku: "GF393" }).images_dir], [1, "02_images"]);
    const extra = runValidate({ sku: "GF393", set: 2, images_dir: "02_images/set_02", task_id: "GF393-images-02", idea: "biển" });
    assert.deepEqual([extra.set, extra.images_dir, extra.task_id, extra.idea], [2, "02_images/set_02", "GF393-images-02", "biển"]);
    assert.throws(() => runValidate({ sku: "GF393", set: 2 }), /thiếu images_dir/);

    assert.deepEqual(targets(wf, "Verify prepare round"), [["Extra set?"]]);
    assert.deepEqual(targets(wf, "Extra set?"), [["Read used scenes"], ["Pick candidate scenes"]]);
    assert.deepEqual(targets(wf, "Read used scenes"), [["Plan set scenes body"]]);
    assert.deepEqual(targets(wf, "Plan set scenes body"), [["Plan set scenes"]]);
    assert.deepEqual(targets(wf, "Plan set scenes"), [["Build script Gemini request"]]);
    assert.deepEqual(targets(wf, "Pick candidate scenes"), [["Build script Gemini request"]]);
    assert.match(nodeOf(wf, "Read used scenes").parameters.url, /\/files\/image-set-inputs$/);
    assert.match(nodeOf(wf, "Plan set scenes").parameters.url, /\/logic\/plan-image-set$/);
    const ctx = { sku: "GF393", set: 2, round: 1, category: "bag", idea: "biển", sku_row: { scene_ids: '["cafe"]' }, pick_scenes_body: { scenes: [{ scene_id: "a" }], explore_ratio: 0.2 } };
    const plan = runAll(nodeOf(wf, "Plan set scenes body"), { "Build round context": ctx }, [{ statusCode: 200, body: { used_scene_ids: ["street", "cafe"] } }])[0].json.plan_body;
    // IMG-6: the scripts' order first (longest ago first), then what skus.scene_ids still holds; the current set and the scenes per set go along.
    assert.deepEqual(plan, { sku: "GF393", category: "bag", scenes: [{ scene_id: "a" }], used_scene_ids: ["street", "cafe"], used_by_set: [], current_set: 2, idea: "biển", explore_ratio: 0.2, seed: "GF393-s2-r1" });
    assert.throws(() => runAll(nodeOf(wf, "Plan set scenes body"), { "Build round context": ctx }, [{ statusCode: 404, body: { error: { code: "SKU_NOT_FOUND", message_vi: "Không thấy" } } }]), /\[sku=GF393\].*SKU_NOT_FOUND/);

    const build = nodeOf(wf, "Build script Gemini request");
    const context = { sku: "GF393", keep: [], feedback_text: "", shots_to_make: [1], raw_scenes: [], recent_scene_ids: [], script_prompt: "F={{feedback}}", sanitized_brief: {}, image_rules: "" };
    const script = (hint, round = 1) => runAll(build, { "Build round context": { ...context, round } }, [{ statusCode: 200, body: { scene_ids: ["a"], ...(hint ? { hint } : {}) } }])[0].json.prompt_base;
    assert.equal(script(null), "F=None (first round).");
    assert.equal(script("Reviewer's idea: biển"), "F=Reviewer's idea: biển");
    assert.match(script("Reviewer's idea: biển", 2), /^F=Reviewer's idea: biển Full redo of the set/);

    assert.deepEqual(targets(wf, "Update scene stats"), [["Collapse scene stats"]]); // IMG-5: one item per scene, collapsed to one before the SKU row
    assert.deepEqual(targets(wf, "Skip scene stats"), [["Collapse scene stats"]]);
    assert.deepEqual(targets(wf, "Collapse scene stats"), [["Main set? (sku row)"]]);
    assert.deepEqual(targets(wf, "Main set? (sku row)"), [["Update SKU row"], ["Match round files"]]);
    assert.deepEqual(targets(wf, "Update SKU row"), [["Match round files"]]);

    const job = (set) =>
      runAll(
        nodeOf(wf, "Build Flow job"),
        { "Build round context": { sku: "GF393", round: 1, set, reference_files: ["01_analysis/reference/a.jpg"] }, "Prepare script write": { script: { shots: [{ shot_no: 1, prompt_en: "p" }] } }, "Load settings": [{ key: "image_aspect_ratio", value: "1:1" }], "Pick Flow model": { statusCode: 200, body: { ok: true, model: "Nano Banana 3" } }, },
        [{}],
      )[0].json;
    assert.equal(job(2).flow_job_body.set, 2);
    assert.match(job(2).flow_job_id, /^GF393-s02-r1-\d+$/);
    assert.ok(!("set" in job(1).flow_job_body));
    assert.match(job(1).flow_job_id, /^GF393-r1-\d+$/);
    for (const name of ["Prepare script write", "Prepare write scores"]) {
      assert.match(nodeOf(wf, name).parameters.jsCode, /path: ctx\.images_dir \+ '\/round_'/);
    }
    assert.match(nodeOf(wf, "Read prev script").parameters.jsonBody, /images_dir \+ '\/round_'/);
    assert.match(nodeOf(wf, "Decide Flow poll").parameters.jsonBody, /set > 1 \? \{ set:/);
  });

  it("task_track starts the image sets host_bridge started and tells Bắp Đại Ca when one comes from the queue", async () => {
    const wf = await load("task_track");
    const gen = await load("image_generation");
    assert.ok(nodeOf(wf, "Split writes").position[1] < nodeOf(wf, "Split starts").position[1], "rows are written before the sets start");
    assert.deepEqual(targets(wf, "Split starts"), [["From queue?", "Start image set"]]);
    assert.deepEqual(targets(wf, "From queue?"), [["Send queue start notice"]]);
    const start = nodeOf(wf, "Start image set");
    assert.deepEqual(start.parameters, { workflowId: { __rl: true, mode: "id", value: gen.id }, options: { waitForSubWorkflow: false }, mode: "each" });
    const split = nodeOf(wf, "Split starts");
    const item = { task_id: "GF393-images-02", sku: "GF393", type: "images", run_no: 2, set: 2, idea: "", start_round: 1, from_queue: true, message_vi: "Bắt đầu" };
    assert.deepEqual(runAll(split, { "Task track": { statusCode: 200, body: { ok: true, writes: [], starts: [item, { ...item, type: "write" }] } } }, [{}]), [{ json: item }]);
    assert.deepEqual(runAll(split, { "Task track": { statusCode: 500 } }, [{}]), []);
    assert.deepEqual(runAll(split, { "Task track": { statusCode: 200, body: { ok: true, writes: [] } } }, [{}]), [], "an older host_bridge without starts");
  });

  it("error_handler blocks the task named by [task=...], never the SKU row; approval_watchdog never blocks the SKU for a set NN", async () => {
    const wf = await load("error_handler");
    const alert = nodeOf(wf, "Build alert");
    const run = (message) =>
      new Function("$", "$getWorkflowStaticData", alert.parameters.jsCode)(
        fake({
          "Load settings": [{ key: "telegram_chat_id", value: "7" }],
          "Load skus": [{ sku: "GF393", status: "launching" }],
          "Error Trigger": { workflow: { name: "image_round" }, execution: { id: "1", lastNodeExecuted: "Verify Flow enqueue", error: { message } } },
        }),
        () => ({}),
      )[0].json;
    const tagged = run('[sku=GF393] [task=GF393-images-02] {"code":"X","message_vi":"Flow lỗi"}');
    assert.equal(tagged.block, false);
    assert.equal(tagged.notify, true);
    assert.deepEqual(tagged.task_changes, [{ type: "images", run_no: 2, status: "blocked", step: "", last_error: "Flow lỗi" }]);
    assert.match(tagged.text, /Gõ \/retry GF393 images 02 sau khi sửa\.$/);
    const plain = run("[sku=GF393] Lỗi");
    assert.deepEqual([plain.block, plain.task_changes], [true, null]);
    assert.equal(run("[sku=GF393] [task=AB123-images-02] Lỗi").task_changes, null, "a tag of another SKU is ignored");
    // ADS-1 (P6 Task 10): meta_ads tags every run of its ads task, 01 included; the SKU row is never blocked by it.
    const ads = run('[sku=GF393] [task=GF393-ads-01] {"code":"ADS_CREATE_REFUSED","message_vi":"Meta từ chối tạo camp"}');
    assert.equal(ads.block, false);
    assert.deepEqual(ads.task_changes, [{ type: "ads", run_no: 1, status: "blocked", step: "", last_error: "Meta từ chối tạo camp" }]);
    assert.match(ads.text, /Gõ \/retry GF393 ads 01 sau khi sửa\.$/);
    assert.deepEqual(targets(wf, "Should block task"), [["Blocked task change"]]);
    assert.deepEqual(targets(wf, "Blocked task change"), [["Track task"]]);
    assert.deepEqual(runAll(nodeOf(wf, "Blocked task change"), {}, [tagged])[0].json, { sku: "GF393", changes: tagged.task_changes });

    const watchdog = await load("approval_watchdog");
    const plan = nodeOf(watchdog, "Plan");
    const old = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
    const out = runAll(
      plan,
      {
        "Load settings": [{ key: "approval_remind_hours", value: "4" }, { key: "approval_expire_hours", value: "48" }, { key: "telegram_chat_id", value: "7" }],
        "Load skus": [{ sku: "GF393", status: "launching" }],
        "Load approvals": [
          { approval_id: "a1", sku: "GF393", stage: "images_set_02", state: "waiting", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/1" },
          { approval_id: "a2", sku: "GF393", stage: "images", state: "waiting", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/2" },
        ],
      },
      [{}],
    ).map((i) => i.json);
    assert.equal(out[0].block, false);
    assert.match(out[0].text, /GF393 · bộ ảnh 02\nGõ \/retry GF393 images 02 để làm lại\./);
    assert.equal(out[1].block, true, "set 01 is unchanged");
  });

  it("telegram_poller: /images goes through host_bridge, opens the task through task_track and replies; one /images per SKU per poll", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.equal(keys.at(-1), "retry_task");
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("images")], ["Image set command"]);
    assert.deepEqual(targets(wf, "Route kind")[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    const chain = [
      ["Image set command", "Image set inputs"],
      ["Image set inputs", "Load scenes"],
      ["Load scenes", "Image set start body"],
      ["Image set start body", "Image set start"],
      ["Image set start", "Image set outcome"],
      ["Open image task?", "Track image task"],
    ];
    for (const [from, to] of chain) assert.deepEqual(targets(wf, from), [[to]], from);
    assert.deepEqual(targets(wf, "Image set outcome"), [["Open image task?", "Send image set reply"]]);
    assert.ok(nodeOf(wf, "Open image task?").position[1] < nodeOf(wf, "Send image set reply").position[1], "the task row is written before the reply");
    assert.equal(nodeOf(wf, "Track image task").parameters.workflowId.value, (await load("task_track")).id);
    assert.equal(nodeOf(wf, "Track image task").parameters.options.waitForSubWorkflow, true);
    assert.match(nodeOf(wf, "Image set inputs").parameters.url, /\/files\/image-set-inputs$/);
    assert.match(nodeOf(wf, "Image set start").parameters.url, /\/logic\/image-set-start$/);
    assert.equal(nodeOf(wf, "Load scenes").parameters.dataTableId.value, "lmzGBaWTG5rIyLIg");
    assert.equal(nodeOf(wf, "Load scenes").executeOnce, true);
    assert.deepEqual(targets(wf, "Send image set reply"), []);

    const skuRow = { sku: "GF393", status: "launching", category: "bag" };
    const command = runAll(
      nodeOf(wf, "Image set command"),
      { "Route updates": [{ update_id: 5, sku_pattern: "^[A-Z]+$", sku_row: skuRow, task_rows: [{ task_id: "GF393-images-01" }] }, { update_id: 6, sku_row: skuRow, task_rows: [] }] },
      [
        { update_id: 5, chat_id: "7", kind: "images", sku: "GF393", idea: "biển" },
        { update_id: 6, chat_id: "7", kind: "images", sku: "GF393", idea: "" },
      ],
    ).map((i) => i.json);
    assert.deepEqual(command[0], { update_id: 5, chat_id: "7", sku: "GF393", idea: "biển", duplicate: false, sku_pattern: "^[A-Z]+$", sku_row: skuRow, task_rows: [{ task_id: "GF393-images-01" }] });
    assert.equal(command[1].duplicate, true);

    const body = runAll(
      nodeOf(wf, "Image set start body"),
      { "Image set command": command, "Image set inputs": [{ statusCode: 200, body: { source_images: 3, used_scene_ids: ["a"] } }, { statusCode: 404 }], "Load scenes": [{}, { scene_id: "a" }] },
      [{}],
    ).map((i) => i.json);
    assert.deepEqual(
      { ...body[0].start_body, now: "x" },
      { sku: "GF393", idea: "biển", sku_row: skuRow, source_images: 3, used_scene_ids: ["a"], scenes: [{ scene_id: "a" }], task_rows: [{ task_id: "GF393-images-01" }], now: "x", sku_pattern: "^[A-Z]+$" },
    );
    assert.deepEqual([body[1].error_vi, body[1].start_body.source_images], ["", 0]);

    const change = { type: "images", run_no: 2, status: "queued", step: "images", round: 0, input: { set: 2, idea: "biển" } };
    const outcome = runAll(nodeOf(wf, "Image set outcome"), { "Image set start body": body }, [
      { statusCode: 200, body: { ok: true, message_vi: "Bắt đầu bộ ảnh 02 của GF393.", idea: "biển", change } },
      { statusCode: 200, body: { ok: true, message_vi: "x", change } },
    ]).map((i) => i.json);
    assert.deepEqual(outcome[0], { update_id: 5, chat_id: "7", sku: "GF393", text: "Bắt đầu bộ ảnh 02 của GF393.\nÝ tưởng: biển", changes: [change] });
    assert.equal(outcome[1].changes, null, "the second /images of the SKU in one poll opens nothing");
    assert.match(outcome[1].text, /Đang xử lý lệnh \/images GF393/);
    const refused = runAll(nodeOf(wf, "Image set outcome"), { "Image set start body": [body[0]] }, [
      { statusCode: 200, body: { ok: false, error: { message_vi: "SKU GF393 chưa có ảnh gốc trong 00_source.", action_vi: "Bỏ ảnh <vào>." } } },
    ])[0].json;
    assert.deepEqual([refused.changes, refused.text], [null, "SKU GF393 chưa có ảnh gốc trong 00_source.\nBỏ ảnh &lt;vào&gt;."]);
    const down = runAll(nodeOf(wf, "Image set outcome"), { "Image set start body": [body[0]] }, [{ statusCode: 404, body: { error: { message_vi: "Không có route" } } }])[0].json;
    assert.match(down.text, /Không mở được bộ ảnh mới cho GF393: Không có route/);

    const reply = (route) => new Function("$", "$input", nodeOf(wf, "Build reply").parameters.jsCode)(() => ({ item: { json: route }, first: () => ({ json: route }), all: () => [] }), { item: { json: {} } })?.json?.text;
    assert.match(String(reply({ command: "images_bad", arg: "", chat_id: "1", known: true })), /Dùng: \/images A0123 \[ý tưởng\]/);
    assert.match(String(reply({ command: "zzz", arg: "", chat_id: "1", known: false })), /\/images A0123/);
  });

  it("telegram_poller: Lấy prompt of a set NN asks for that set; a text answers the approval whose Góp ý was pressed last", async () => {
    const wf = await load("telegram_poller");
    const route = nodeOf(wf, "Route updates");
    const run = (approvals, update) =>
      new Function("$", "$input", route.parameters.jsCode)(
        (name) => {
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
          if (name === "Load approvals") return { all: () => approvals.map((json) => ({ json })) };
          if (name === "Telegram update") return forwardedUpdate(update);
          return { all: () => [] };
        },
        noInput,
      ).map((i) => i.json);
    const url = (n) => `http://n8n:5678/webhook-waiting/${n}?signature=s`;
    // Lấy prompt of set 02 → action prompt with set 2, set 01 has no set; Góp ý of set 02 → "GF393 · bộ ảnh 02: …" and
    // awaiting_text:fb:<update_id>: decided by /logic/route-callback (host_bridge/test/telegram-callback.test.ts). Here: the
    // merged prompt item reaches Get prompts with its set.
    const merged = (item) =>
      new Function("$", "$input", nodeOf(wf, "Merge callback route").parameters.jsCode)(() => ({ item: { json: { update_id: 3, chat_id: "7", query: { id: "q" } } } }), { item: { json: { statusCode: 200, body: { item } } } }).json;
    const promptBody = (routeKind) => JSON.parse(new Function("$", `return (${nodeOf(wf, "Get prompts").parameters.jsonBody.slice(3, -2)});`)(() => ({ item: { json: routeKind } })));
    const set2 = merged({ action: "prompt", sku: "GF393", image_no: null, set: 2, chat_id: "7", callback_query_id: "q", buttons: [] });
    assert.deepEqual(promptBody(set2), { sku: "GF393", image_no: null, set: 2 });
    const main = merged({ action: "prompt", sku: "GF393", image_no: null, chat_id: "7", callback_query_id: "q", buttons: [] });
    assert.deepEqual(promptBody(main), { sku: "GF393", image_no: null });

    // Set 02's Góp ý was pressed after set 01's, although set 01's approval is newer: the text goes to set 02.
    const both = [
      { approval_id: "set1", sku: "GF393", stage: "images", state: "awaiting_text:fb:20", created_at: "2026-12-02T10:00:00Z", resume_url: url(1) },
      { approval_id: "set2", sku: "GF393", stage: "images_set_02", state: "awaiting_text:fb:21", created_at: "2026-12-02T09:00:00Z", resume_url: url(2) },
    ];
    const text = (update_id) => ({ update_id, message: { chat: { id: 7 }, text: "2: méo tay" } });
    const answer = run(both, text(30))[0];
    assert.deepEqual([answer.kind, answer.approval_id, answer.choice, answer.text], ["text_answer", "set2", "fb", "2: méo tay"]);
    // Rows written before Task 7 (no update id) still rank by creation time. The next text comes in its own execution, after
    // Mark answered (text) wrote the first row (host_bridge waits for the webhook answer, TGL-5): it goes to the other row.
    const legacy = [{ ...both[0], state: "awaiting_text:fb" }, { ...both[1], state: "awaiting_text:edit" }];
    assert.deepEqual(run(legacy, text(30)).map((i) => [i.approval_id, i.choice]), [["set1", "fb"]]);
    assert.deepEqual(run([{ ...legacy[0], state: "answered" }, legacy[1]], text(31)).map((i) => [i.approval_id, i.choice]), [["set2", "edit"]]);
  });

  it("telegram_poller: /retry SKU images NN of a set NN restarts image_generation at the task's round without touching the skus row", async () => {
    const wf = await load("telegram_poller");
    assert.deepEqual(targets(wf, "Build image set retry input"), [["Start image set (retry)"]]);
    assert.deepEqual(targets(wf, "Start image set (retry)"), [["Send image set retry notice"]]);
    assert.deepEqual(targets(wf, "Send image set retry notice"), []);
    const start = nodeOf(wf, "Start image set (retry)");
    assert.deepEqual(start.parameters, { workflowId: { __rl: true, mode: "id", value: (await load("image_generation")).id }, options: { waitForSubWorkflow: false }, mode: "each" });
    const built = runEach(nodeOf(wf, "Build image set retry input"), {}, { update_id: 5, chat_id: "7", kind: "retry_image_set", sku: "gf393", set: 2, task_id: "GF393-images-02", idea: "biển", start_round: 3 }).json;
    assert.deepEqual(built, { sku: "GF393", set: 2, task_id: "GF393-images-02", idea: "biển", start_round: 3, chat_id: "7", notice_text: "🔄 Đang chạy lại bộ ảnh 02 của SKU GF393 từ vòng 3..." });
    const item = { update_id: 5, chat_id: "7", kind: "retry_task", sku: "GF393", type: "images", run_no: 2, step: "images_review", start_round: 3, restore_status: "running", track: true };
    assert.deepEqual(runAll(nodeOf(wf, "Retried task change"), {}, [item])[0].json, { sku: "GF393", changes: [{ type: "images", run_no: 2, status: "running", step: "images_review", round: 3 }] });
  });
});

describe("new post NN >= 02 on demand: /write SKU [idea] (TXT-3, TSK-1, Task 8)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const runEach = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { item: { json } });
  const bodyOf = (node, refs, json = {}) => JSON.parse(new Function("$", "$json", `return (${node.parameters.jsonBody.slice(3, -2)});`)(fake(refs), json));
  const exprOf = (value, refs) => new Function("$", `return (${value.slice(3, -2)});`)(fake(refs));
  const ok = (body) => ({ statusCode: 200, body });

  const postRun = { post: 2, post_no: "02", post_dir: "03_content/post_02", post_label: " · bài 02", approval_stage: "content_post_02", task_id: "GF393-write-02", idea: "quà tặng" };
  const cfg2 = { sku: "GF393", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", chat_id: "7", round: 2, max_content_rounds: 3, post_run: postRun };
  const cfg1 = { sku: "GF393", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", chat_id: "7", round: 2, max_content_rounds: 3 };
  const drafts = [
    { type: "feature", text_vi: "Bài một", opening_line: "Một" },
    { type: "pain_solution", text_vi: "Bài hai", opening_line: "Hai" },
    { type: "offer_message", text_vi: "Bài ba", opening_line: "Ba" },
  ];
  const build = { sku: "GF393", text_model: "m", types: drafts.map((d) => d.type), type_labels_vi: { feature: "tính năng", pain_solution: "nỗi đau", offer_message: "ưu đãi" }, brief_json: "{}" };

  it("content_writing reads the SKU's tasks rows and sends post, idea and rows to check-content-input only for a post NN", async () => {
    const wf = await load("content_writing");
    assert.deepEqual(targets(wf, "Load skus"), [["Load tasks"]]);
    assert.deepEqual(targets(wf, "Load tasks"), [["Read fanpages"]]);
    const loadTasks = nodeOf(wf, "Load tasks");
    assert.equal(loadTasks.parameters.dataTableId.value, "hvJiJtuO6frMvqkg");
    assert.equal(loadTasks.alwaysOutputData, true);
    const refs = (called) => ({
      "Load settings": [{ key: "telegram_chat_id", value: "7" }],
      "When called": called,
      "Load skus": [{ sku: "GF393", status: "launching" }],
      "Load tasks": [{}, { task_id: "GF393-write-02", sku: "GF393", status: "running" }],
      "Read brief": ok({ content: {} }),
      "Read fanpages": ok({ text: "{}" }),
    });
    const extra = bodyOf(nodeOf(wf, "Check content input"), refs({ sku: "GF393", post: 2, task_id: "GF393-write-02", idea: "quà tặng", start_round: 1 }));
    assert.deepEqual([extra.post, extra.idea, extra.task_rows], [2, "quà tặng", [{ task_id: "GF393-write-02", sku: "GF393", status: "running" }]]);
    const main = bodyOf(nodeOf(wf, "Check content input"), refs({ sku: "GF393", start_round: 1 }));
    assert.ok(!("post" in main) && !("task_rows" in main) && !("idea" in main), "post 01 sends what it sent before");
  });

  it("errors of a post NN carry [task=SKU-write-NN] after the SKU tag, host_bridge refusals included; post 01 errors are unchanged", async () => {
    for (const name of ["content_writing", "khmer_translation"]) {
      const wf = await load(name);
      for (const node of wf.nodes.filter((n) => n.parameters?.jsCode?.includes("'[sku='"))) {
        assert.ok(node.parameters.jsCode.startsWith("const TASK_TAG = "), `${name}/${node.name}`);
        assert.doesNotMatch(node.parameters.jsCode, /'\[sku=' \+ [\w.]+ \+ '\] '(?! \+ TASK_TAG)/, `${name}/${node.name}`);
      }
      const validate = nodeOf(wf, "Validate input and config");
      const fail = (called, body) => {
        try {
          runAll(validate, { "When called": called }, [ok(body)]);
        } catch (error) {
          return error.message;
        }
        return "";
      };
      const tagged = { ok: false, error: { message_vi: "[sku=GF393] Thiếu fanpage.", action_vi: "Sửa." } };
      assert.equal(fail({ sku: "GF393", post: 2, task_id: "GF393-write-02" }, tagged), "[sku=GF393] [task=GF393-write-02] Thiếu fanpage. Sửa.", name);
      assert.equal(fail({ sku: "GF393" }, tagged), "[sku=GF393] Thiếu fanpage. Sửa.", name);
      const stale = { ok: false, error: { code: "POST_TASK_NOT_RUNNING", message_vi: "Bài 02 của SKU GF393 đang ở trạng thái done.", action_vi: "" } };
      assert.equal(fail({ sku: "GF393", post: 2, task_id: "GF393-write-02" }, stale), "Bài 02 của SKU GF393 đang ở trạng thái done.", `${name}: a stale run blocks nothing`);
    }
  });

  it("every skus write of content_writing is behind a post 01 gate; post NN writes task write NN instead and goes on the same way", async () => {
    const wf = await load("content_writing");
    const gates = {
      "Main post? (round)": ["Mark SKU content round", "Extra post running", "Load feedback"],
      "Main post? (review)": ["Mark SKU content_review", "Extra post waiting", "Build draft messages"],
      "Main post? (translating)": ["Mark SKU translating", "Extra post translating", "Send content done notice"],
      "Main post? (max rounds)": ["Block SKU max content rounds", "Extra post blocked", "Send content fallback notice"],
    };
    for (const [gate, [mark, side, next]] of Object.entries(gates)) {
      assert.equal(nodeOf(wf, gate).parameters.conditions.conditions[0].leftValue, "={{ !$('Validate input and config').first().json.post_run }}");
      assert.deepEqual(targets(wf, gate), [[mark], [side, next]], gate);
      assert.deepEqual(targets(wf, side), [["Track task"]]);
      assert.ok(nodeOf(wf, side).position[1] < nodeOf(wf, next).position[1], `${side} sits above ${next}`);
      const into = Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t.node === mark)).map(([name]) => name);
      assert.deepEqual(into, [gate], `${mark} is only reached through ${gate}`);
    }
    const refs = { "Validate input and config": cfg2, "Round loop state": { round: 3 }, "Build content fallback alert": { last_error: "Quá 3 vòng" } };
    assert.deepEqual(runAll(nodeOf(wf, "Extra post running"), refs, [{}])[0].json, { sku: "GF393", changes: [{ type: "write", run_no: 2, status: "running", step: "content", round: 3 }] });
    assert.deepEqual(runAll(nodeOf(wf, "Extra post waiting"), refs, [{}])[0].json.changes, [{ type: "write", run_no: 2, status: "waiting", step: "content_review", round: 3 }]);
    // The post's source and frame warnings stay on the task input, so /retry write NN keeps a post of Bắp Đại Ca a user post.
    const translated = { post_source: "user", user_warnings: ["Bài có 301 ký tự."], post_run: { post: 2, idea: "quà tặng" } };
    assert.deepEqual(runAll(nodeOf(wf, "Extra post translating"), refs, [translated])[0].json.changes, [{ type: "write", run_no: 2, status: "running", step: "translating", round: 3, input: { post: 2, idea: "quà tặng", post_source: "user", user_warnings: ["Bài có 301 ký tự."] } }]);
    assert.deepEqual(runAll(nodeOf(wf, "Extra post translating"), refs, [{ post_run: { post: 2, idea: "" } }])[0].json.changes[0].input, { post: 2, idea: "", post_source: "ai", user_warnings: [] });
    assert.deepEqual(runAll(nodeOf(wf, "Extra post blocked"), refs, [{}])[0].json.changes, [{ type: "write", run_no: 2, status: "blocked", step: "content_review", last_error: "Quá 3 vòng" }]);
    // An expired review blocks task NN (approval_watchdog does not block the SKU for content_post_NN); post 01 is unchanged.
    assert.deepEqual(targets(wf, "Stop on expired"), [["Extra post? (expired)"]]);
    assert.deepEqual(targets(wf, "Extra post? (expired)"), [["Extra post expired"]]);
    assert.equal(exprOf(nodeOf(wf, "Extra post? (expired)").parameters.conditions.conditions[0].leftValue, { "Validate input and config": cfg1 }), false);
    assert.deepEqual(runAll(nodeOf(wf, "Extra post expired"), refs, [{}])[0].json.changes, [{ type: "write", run_no: 2, status: "blocked", step: "content_review", round: 3, last_error: "Hết hạn duyệt bài 02 vòng 3." }]);
  });

  it("content_writing writes post NN in 03_content/post_NN, on its own stage, and names the post in its messages", async () => {
    const wf = await load("content_writing");
    const st = { ...cfg2, brief: {}, fanpages: ["golden_home"], opening_history_days: 60, promo: null, restock: false, quick_reply_variables: {} };
    assert.equal(exprOf(nodeOf(wf, "Load feedback").parameters.filters.conditions[1].keyValue, { "Round loop state": st }), "content_post_02");
    assert.equal(exprOf(nodeOf(wf, "Load feedback").parameters.filters.conditions[1].keyValue, { "Round loop state": cfg1 }), "content");
    assert.equal(exprOf(nodeOf(wf, "Insert content feedback").parameters.columns.value.stage, { "Round loop state": st }), "content_post_02");
    assert.equal(bodyOf(nodeOf(wf, "Pick post types"), { "Round loop state": st }).seed, "GF393:p02:2", "post 02 does not repeat the types of post 01");
    const context = bodyOf(nodeOf(wf, "Drafts context"), { "Round loop state": st, "Load post history": [], "Load feedback": [] }, ok({ types: build.types }));
    assert.deepEqual([context.post, context.idea], [2, "quà tặng"]);
    const prep = runAll(nodeOf(wf, "Prepare drafts write"), { "Round loop state": st, "Build drafts Gemini request": build }, [{ drafts }])[0].json;
    assert.equal(prep.write_body.path, "03_content/post_02/round_2/drafts.json");
    assert.throws(() => runAll(nodeOf(wf, "Verify drafts written"), { "Prepare drafts write": prep }, [{ statusCode: 500 }]), /Không ghi được 03_content\/post_02\/round_2\/drafts\.json/);
    const messages = runAll(nodeOf(wf, "Build draft messages"), { "Round loop state": st, "Build drafts Gemini request": build, "Verify drafts written": { drafts } }, [{}]);
    assert.match(messages[0].json.text, /^📝 SKU GF393 · bài 02 · vòng 2\/3 · Bài 1/);
    const prompt = runAll(nodeOf(wf, "Build approval prompt"), { "Round loop state": st, "Build drafts Gemini request": build, "Verify drafts written": { drafts } }, [{}])[0].json;
    assert.equal(prompt.stage, "content_post_02");
    assert.match(prompt.text, /^📝 SKU GF393 · bài 02 · vòng 2\/3 · Bài 3/);
    const chosen = runAll(nodeOf(wf, "Prepare chosen post"), { "Round loop state": st, "Verify drafts written": { drafts } }, [{ choice: "d2" }])[0].json;
    assert.equal(chosen.write_body.path, "03_content/post_02/post_vi.txt");
    const writes = runAll(nodeOf(wf, "Prepare quick reply writes"), { "Round loop state": st }, [{ ai_payload: { intro_vi: "a", offer_vi: "b" } }])[0].json;
    assert.deepEqual([writes.intro_body.path, writes.offer_body.path], ["03_content/post_02/quick_reply_1_vi.txt", "03_content/post_02/quick_reply_2_vi.txt"]);
    const verifyRefs = (first) => ({ "Round loop state": st, "Prepare chosen post": chosen, "Build drafts Gemini request": build, "Write quick_reply_1_vi.txt": first });
    const done = runAll(nodeOf(wf, "Verify quick replies written"), verifyRefs({ statusCode: 200 }), [{ statusCode: 200 }])[0].json;
    assert.match(done.notice_text, /^✅ SKU GF393 · bài 02: đã chọn Bài 2/);
    assert.match(done.notice_text, /03_content\/post_02\/post_vi\.txt/);
    assert.doesNotMatch(done.notice_text, /Trạng thái: translating/);
    assert.deepEqual(done.post_run, postRun);
    assert.throws(() => runAll(nodeOf(wf, "Verify quick replies written"), verifyRefs({ statusCode: 500 }), [{ statusCode: 200 }]), /Không ghi được 03_content\/post_02\/quick_reply_1_vi\.txt/);
    const khmer = runAll(nodeOf(wf, "Prepare khmer_translation input"), { "Verify quick replies written": done }, [{}])[0].json;
    assert.deepEqual(khmer, { sku: "GF393", post: 2, task_id: "GF393-write-02", post_source: "ai", user_warnings: [] });
    const rounds = runAll(nodeOf(wf, "Check content rounds left"), { "Round loop state": st, "Unpack draft choice": { answer_text: "vui hơn" } }, [ok({ has_more: false, next_round: 4 })])[0].json;
    const alert = runAll(nodeOf(wf, "Build content fallback alert"), {}, [rounds])[0].json;
    assert.match(alert.notice_text, /^⛔ SKU GF393 · bài 02 đã dùng hết 3 vòng/);
    assert.match(alert.notice_text, /Gõ \/retry GF393 write 02 để AI viết thêm/);
  });

  it("Sửa on post NN (TXT-4): the blocked notice and the done notice name the post; the pasted post goes to its folder and its task", async () => {
    const wf = await load("content_writing");
    const st = { ...cfg2, brief: {}, fanpages: ["golden_home"], opening_history_days: 60, promo: null, restock: false, quick_reply_variables: {} };
    const blocked = runAll(nodeOf(wf, "Inspect user post check"), { "Round loop state": st }, [ok({ ok: false, errors: [{ code: "LINK_IN_POST", message_vi: "Bài có link.", action_vi: "Bỏ link." }] })])[0].json;
    const notice = runAll(nodeOf(wf, "Build user post blocked notice"), { "Round loop state": st }, [blocked])[0].json;
    assert.match(notice.notice_text, /^⚠️ SKU GF393 · bài 02: bài Bắp Đại Ca dán chưa dùng được\.\n- Bài có link\. Bỏ link\.\nBài sẽ được hỏi lại ngay bên dưới\.$/);
    assert.equal(notice.chat_id, "7");
    assert.throws(() => runAll(nodeOf(wf, "Inspect user post check"), { "Round loop state": st, "When called": { sku: "GF393", post: 2, task_id: "GF393-write-02" } }, [{ statusCode: 502 }]), /^Error: \[sku=GF393\] \[task=GF393-write-02\] Lỗi gọi \/logic\/check-user-post: HTTP 502/);
    const accepted = runAll(nodeOf(wf, "Inspect user post check"), { "Round loop state": st }, [ok({ ok: true, text_vi: "Bài dán", opening_line: "Bài dán", warnings: [] })])[0].json;
    const chosen = runAll(nodeOf(wf, "Prepare chosen post"), { "Round loop state": st, "Verify drafts written": { drafts } }, [accepted])[0].json;
    assert.deepEqual(chosen.write_body, { sku: "GF393", path: "03_content/post_02/post_vi.txt", content: "Bài dán", sku_pattern: st.sku_pattern });
    const done = runAll(nodeOf(wf, "Verify quick replies written"), { "Round loop state": st, "Prepare chosen post": chosen, "Build drafts Gemini request": build, "Write quick_reply_1_vi.txt": { statusCode: 200 } }, [{ statusCode: 200 }])[0].json;
    assert.match(done.notice_text, /^✅ SKU GF393 · bài 02: đã nhận bài Bắp Đại Ca sửa và viết xong 2 tin mẫu trả lời\.\nĐã lưu 03_content\/post_02\/post_vi\.txt/);
    const khmer = runAll(nodeOf(wf, "Prepare khmer_translation input"), { "Verify quick replies written": done }, [{}])[0].json;
    assert.deepEqual(khmer, { sku: "GF393", post: 2, task_id: "GF393-write-02", post_source: "user", user_warnings: [] });
  });

  it("khmer_translation translates post NN on its task, writes its folder, ends its task and never starts the video watch", async () => {
    const wf = await load("khmer_translation");
    assert.deepEqual(targets(wf, "Load skus"), [["Load tasks"]]);
    assert.deepEqual(targets(wf, "Load tasks"), [["Read fanpages"]]);
    const refs = (called) => ({
      "Load settings": [{ key: "telegram_chat_id", value: "7" }],
      "When called": called,
      "Load skus": [{ sku: "GF393", status: "launching" }],
      "Load tasks": [{ task_id: "GF393-write-02", sku: "GF393", status: "running" }],
      "Read brief": ok({ content: {} }),
      "Read fanpages": ok({ text: "{}" }),
    });
    const extra = bodyOf(nodeOf(wf, "Check Khmer input"), refs({ sku: "GF393", post: 2, task_id: "GF393-write-02" }));
    assert.deepEqual([extra.post, extra.task_rows.length], [2, 1]);
    assert.ok(!("post" in bodyOf(nodeOf(wf, "Check Khmer input"), refs({ sku: "GF393" }))));
    const st = { sku: "GF393", sku_pattern: "x", chat_id: "7", text_model: "m", price: 29, fanpages: [{ fanpage: "golden_home" }], post_run: postRun };
    const collect = runAll(nodeOf(wf, "Collect Khmer checks"), { "Collect Vietnamese texts": st, "Prepare Khmer check": [{ fanpage: "golden_home", fill: {}, append: {} }] }, [ok({ ok: true })])[0].json;
    assert.equal(collect.results_body.post, 2);
    // TXT-4 (amend 2026-12-11): the operator's own post and its frame warnings travel to /logic/khmer-results and the done notice.
    assert.equal(collect.results_body.post_source, "ai");
    assert.deepEqual(collect.results_body.user_warnings, []);
    const userCall = { sku: "GF393", post: 2, post_source: "user", user_warnings: ["Bài có 301 ký tự, vượt tối đa 280 ký tự."] };
    const collectUser = runAll(nodeOf(wf, "Collect Khmer checks"), { "Collect Vietnamese texts": st, "Prepare Khmer check": [{ fanpage: "golden_home", fill: {}, append: {} }], "When called": userCall }, [ok({ ok: true })])[0].json;
    assert.equal(collectUser.results_body.post_source, "user");
    assert.deepEqual(collectUser.results_body.user_warnings, userCall.user_warnings);
    const noticeUser = runAll(nodeOf(wf, "Verify Khmer files written"), { "Collect Vietnamese texts": st, "Require Khmer checks pass": [{ path: "03_content/post_02/post_km.txt" }], "When called": userCall }, [ok({})])[0].json.notice_text;
    assert.match(noticeUser, /Bài do Bắp Đại Ca sửa, cảnh báo khung bài/);
    assert.match(noticeUser, /301 ký tự/);
    const noticeClean = runAll(nodeOf(wf, "Verify Khmer files written"), { "Collect Vietnamese texts": st, "Require Khmer checks pass": [{ path: "03_content/post_02/post_km.txt" }], "When called": { ...userCall, user_warnings: [] } }, [ok({})])[0].json.notice_text;
    assert.match(noticeClean, /không có cảnh báo khung bài/);
    const require = nodeOf(wf, "Require Khmer checks pass");
    const failed = ok({ ok: false, message_vi: "[sku=GF393] Bản dịch Khmer không qua kiểm tra KM-2.", action_vi: "/retry GF393 write 02" });
    assert.throws(() => runAll(require, { "Collect Vietnamese texts": st, "When called": { sku: "GF393", post: 2, task_id: "GF393-write-02" } }, [failed]), /^Error: \[sku=GF393\] \[task=GF393-write-02\] Bản dịch Khmer/);
    assert.throws(() => runAll(require, { "Collect Vietnamese texts": st, "When called": { sku: "GF393" } }, [failed]), /^Error: \[sku=GF393\] Bản dịch Khmer/);
    const verify = runAll(nodeOf(wf, "Verify Khmer files written"), { "Collect Vietnamese texts": st, "Require Khmer checks pass": [{ path: "03_content/post_02/post_km.txt" }] }, [ok({})])[0].json;
    assert.match(verify.notice_text, /^✅ SKU GF393 · bài 02: đã dịch Khmer/);
    assert.match(verify.notice_text, /Bài 02 không tự đăng: dùng lệnh \/post để đăng\./);
    assert.doesNotMatch(verify.notice_text, /waiting_video/);
    assert.deepEqual(targets(wf, "Main post? (done)"), [["Mark SKU waiting_video"], ["Extra post done", "Send post done notice"]]);
    assert.deepEqual(targets(wf, "Extra post done"), [["Track task"]]);
    assert.deepEqual(targets(wf, "Send post done notice"), [], "post NN never starts the video watch nor posting");
    assert.ok(nodeOf(wf, "Extra post done").position[1] < nodeOf(wf, "Send post done notice").position[1]);
    assert.deepEqual(runAll(nodeOf(wf, "Extra post done"), { "Validate input and config": { sku: "GF393", post_run: postRun } }, [{}])[0].json, {
      sku: "GF393",
      changes: [{ type: "write", run_no: 2, status: "done", step: "translating" }],
    });
  });

  it("task_track starts the posts host_bridge started: the drafts, or the translation after a retry there", async () => {
    const wf = await load("task_track");
    assert.deepEqual(targets(wf, "Split post starts"), [["From queue?", "Translate post?"]]);
    assert.deepEqual(targets(wf, "Translate post?"), [["Start post translation"], ["Start post writing"]]);
    assert.ok(nodeOf(wf, "Split writes").position[1] < nodeOf(wf, "Split post starts").position[1], "rows are written before the posts start");
    assert.equal(nodeOf(wf, "Start post writing").parameters.workflowId.value, (await load("content_writing")).id);
    assert.equal(nodeOf(wf, "Start post translation").parameters.workflowId.value, (await load("khmer_translation")).id);
    for (const name of ["Start post writing", "Start post translation"]) assert.equal(nodeOf(wf, name).parameters.options.waitForSubWorkflow, false);
    const item = { task_id: "GF393-write-02", sku: "GF393", type: "write", run_no: 2, post: 2, idea: "", start_round: 1, step: "content", from_queue: false, message_vi: "Bắt đầu" };
    const split = nodeOf(wf, "Split post starts");
    assert.deepEqual(runAll(split, { "Task track": ok({ ok: true, writes: [], starts: [item, { ...item, type: "images" }] }) }, [{}]), [{ json: item }]);
    assert.deepEqual(runAll(split, { "Task track": { statusCode: 500 } }, [{}]), []);
    const translate = nodeOf(wf, "Translate post?").parameters.conditions.conditions[0].leftValue;
    assert.equal(new Function("$json", `return (${translate.slice(3, -2)});`)({ step: "translating" }), true);
    assert.equal(new Function("$json", `return (${translate.slice(3, -2)});`)({ step: "content_review" }), false);
  });

  it("approval_watchdog never blocks the SKU for an expired post NN review and tells how to retry it", async () => {
    const watchdog = await load("approval_watchdog");
    const old = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
    const recent = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
    const out = runAll(
      nodeOf(watchdog, "Plan"),
      {
        "Load settings": [{ key: "approval_remind_hours", value: "4" }, { key: "approval_expire_hours", value: "48" }, { key: "telegram_chat_id", value: "7" }],
        "Load skus": [{ sku: "GF393", status: "launching" }],
        "Load approvals": [
          { approval_id: "a1", sku: "GF393", stage: "content_post_02", state: "waiting", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/1" },
          { approval_id: "a2", sku: "GF393", stage: "content_post_03", state: "waiting", created_at: recent, resume_url: "http://n8n:5678/webhook-waiting/2" },
          { approval_id: "a3", sku: "GF393", stage: "content", state: "waiting", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/3" },
        ],
      },
      [{}],
    ).map((i) => i.json);
    assert.equal(out[0].block, false);
    assert.match(out[0].text, /GF393 · bài 02\nGõ \/retry GF393 write 02 để làm lại\./);
    assert.match(out[1].text, /Nhắc: GF393 · bài 03 đang chờ duyệt/);
    assert.equal(out[2].block, true, "post 01 is unchanged");
  });

  it("telegram_poller: /write goes through host_bridge, opens the task through task_track and replies; one /write per SKU per poll", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.equal(keys.at(-1), "retry_task");
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("write")], ["Post command"]);
    for (const [from, to] of [
      ["Post command", "Read post brief"],
      ["Read post brief", "Post start body"],
      ["Post start body", "Post start"],
      ["Post start", "Post outcome"],
      ["Open post task?", "Track post task"],
    ]) {
      assert.deepEqual(targets(wf, from), [[to]], from);
    }
    assert.deepEqual(targets(wf, "Post outcome"), [["Open post task?", "Send post reply"]]);
    assert.ok(nodeOf(wf, "Open post task?").position[1] < nodeOf(wf, "Send post reply").position[1], "the task row is written before the reply");
    assert.equal(nodeOf(wf, "Track post task").parameters.workflowId.value, (await load("task_track")).id);
    assert.match(nodeOf(wf, "Post start").parameters.url, /\/logic\/post-start$/);

    const skuRow = { sku: "GF393", status: "launching" };
    const command = runAll(nodeOf(wf, "Post command"), { "Route updates": [{ update_id: 5, sku_pattern: "^[A-Z0-9]+$", sku_row: skuRow, task_rows: [{ task_id: "GF393-write-01" }] }] }, [
      { update_id: 5, chat_id: "7", kind: "write", sku: "GF393", idea: "quà tặng" },
      { update_id: 6, chat_id: "7", kind: "write", sku: "GF393", idea: "" },
    ]).map((i) => i.json);
    assert.deepEqual(command[0], { update_id: 5, chat_id: "7", sku: "GF393", idea: "quà tặng", duplicate: false, sku_pattern: "^[A-Z0-9]+$", sku_row: skuRow, task_rows: [{ task_id: "GF393-write-01" }] });
    assert.equal(command[1].duplicate, true);
    assert.deepEqual(bodyOf(nodeOf(wf, "Read post brief"), {}, command[0]), { sku: "GF393", path: "01_analysis/brief.json", sku_pattern: "^[A-Z0-9]+$" });
    const body = runAll(nodeOf(wf, "Post start body"), { "Post command": [command[0], command[0], command[0]] }, [ok({ content: { name: {} } }), { statusCode: 404, body: { error: { code: "SKU_FILE_NOT_FOUND" } } }, { error: { message: "ECONNREFUSED" } }]).map((i) => i.json);
    assert.deepEqual({ ...body[0].start_body, now: "x" }, { sku: "GF393", idea: "quà tặng", sku_row: skuRow, has_brief: true, task_rows: [{ task_id: "GF393-write-01" }], now: "x", sku_pattern: "^[A-Z0-9]+$" });
    assert.deepEqual([body[1].error_vi, body[1].start_body.has_brief], ["", false]);
    assert.match(body[2].error_vi, /Không đọc được brief\.json của SKU GF393: ECONNREFUSED/);

    const change = { type: "write", run_no: 2, status: "queued", step: "content", round: 0, input: { post: 2, idea: "quà tặng" } };
    const outcome = runAll(nodeOf(wf, "Post outcome"), { "Post start body": [body[0], { ...body[0], duplicate: true }] }, [
      ok({ ok: true, message_vi: "Bắt đầu bài 02 của GF393.", idea: "quà tặng", change }),
      ok({ ok: true, message_vi: "x", change }),
    ]).map((i) => i.json);
    assert.deepEqual(outcome[0], { update_id: 5, chat_id: "7", sku: "GF393", text: "Bắt đầu bài 02 của GF393.\nÝ tưởng: quà tặng", changes: [change] });
    assert.equal(outcome[1].changes, null);
    assert.match(outcome[1].text, /Đang xử lý lệnh \/write GF393/);
    const refused = runAll(nodeOf(wf, "Post outcome"), { "Post start body": [body[0]] }, [ok({ ok: false, error: { message_vi: "SKU GF393 chưa có brief.", action_vi: "Xác nhận <lại>." } })])[0].json;
    assert.deepEqual([refused.changes, refused.text], [null, "SKU GF393 chưa có brief.\nXác nhận &lt;lại&gt;."]);

    const reply = (route) => new Function("$", "$input", nodeOf(wf, "Build reply").parameters.jsCode)(() => ({ item: { json: route }, first: () => ({ json: route }), all: () => [] }), { item: { json: {} } })?.json?.text;
    assert.match(String(reply({ command: "write_bad", arg: "", chat_id: "1", known: true })), /Dùng: \/write A0123 \[ý tưởng\]/);
    assert.match(String(reply({ command: "zzz", arg: "", chat_id: "1", known: false })), /\/write A0123 \[ý tưởng\]/);
  });

  it("telegram_poller: Viết lại on a post NN asks the rewrite note naming the post; the text goes to the review pressed last", async () => {
    const wf = await load("telegram_poller");
    const route = nodeOf(wf, "Route updates");
    const run = (approvals, update) =>
      new Function("$", "$input", route.parameters.jsCode)(
        (name) => {
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
          if (name === "Load approvals") return { all: () => approvals.map((json) => ({ json })) };
          if (name === "Telegram update") return forwardedUpdate(update);
          return { all: () => [] };
        },
        noInput,
      ).map((i) => i.json);
    const url = (n) => `http://n8n:5678/webhook-waiting/${n}?signature=s`;
    // The Viết lại question naming post 02 ("GF393 · bài 02: Gõ góp ý cho lần viết lại", awaiting_text:fb:<update_id>) and
    // post 01's unchanged question come from /logic/route-callback (host_bridge/test/telegram-callback.test.ts, TGL-6).
    const press = (id, choice, update_id) => ({ update_id, callback_query: { id: "q", data: `a:${id}:${choice}`, message: { chat: { id: 7 }, message_id: 9, text: "t", reply_markup: { inline_keyboard: [] } } } });
    const p2 = { approval_id: "p2", sku: "GF393", stage: "content_post_02", state: "waiting", resume_url: url(1) };
    const ask = run([p2], press("p2", "fb", 8))[0];
    assert.deepEqual([ask.kind, ask.update_id, ask.approvals], ["callback_raw", 8, [p2]]);
    const both = [
      { approval_id: "p1", sku: "GF393", stage: "content", state: "awaiting_text:fb:21", created_at: "2026-12-02T09:00:00Z", resume_url: url(1) },
      { approval_id: "p2", sku: "GF393", stage: "content_post_02", state: "awaiting_text:fb:20", created_at: "2026-12-02T10:00:00Z", resume_url: url(2) },
    ];
    const answer = run(both, { update_id: 30, message: { chat: { id: 7 }, text: "vui hơn" } })[0];
    assert.deepEqual([answer.kind, answer.approval_id], ["text_answer", "p1"], "post 01's Viết lại was pressed after post 02's");
  });

  it("telegram_poller: /retry SKU write NN restarts content_writing or khmer_translation of post NN without touching the skus row", async () => {
    const wf = await load("telegram_poller");
    assert.deepEqual(targets(wf, "Build post retry input"), [["Start post writing (retry)"]]);
    assert.deepEqual(targets(wf, "Start post writing (retry)"), [["Send post retry notice"]]);
    assert.deepEqual(targets(wf, "Send post retry notice"), []);
    assert.deepEqual(targets(wf, "Build post translation retry input"), [["Start post translation (retry)"]]);
    assert.deepEqual(targets(wf, "Start post translation (retry)"), [["Send post translation retry notice"]]);
    assert.deepEqual(targets(wf, "Send post translation retry notice"), []);
    assert.deepEqual(nodeOf(wf, "Start post writing (retry)").parameters, { workflowId: { __rl: true, mode: "id", value: (await load("content_writing")).id }, options: { waitForSubWorkflow: false }, mode: "each" });
    assert.deepEqual(nodeOf(wf, "Start post translation (retry)").parameters, { workflowId: { __rl: true, mode: "id", value: (await load("khmer_translation")).id }, options: { waitForSubWorkflow: false }, mode: "each" });
    const base = { update_id: 5, chat_id: " 7 ", sku: "gf393", post: 2, task_id: "GF393-write-02" };
    assert.deepEqual(runEach(nodeOf(wf, "Build post retry input"), {}, { ...base, kind: "retry_post", idea: "quà tặng", start_round: 3 }).json, {
      sku: "GF393",
      post: 2,
      task_id: "GF393-write-02",
      idea: "quà tặng",
      start_round: 3,
      chat_id: "7",
      notice_text: "🔄 Đang viết lại bài 02 của SKU GF393 từ vòng 3...",
    });
    assert.deepEqual(runEach(nodeOf(wf, "Build post translation retry input"), {}, { ...base, kind: "retry_post_translation", post_source: "user", user_warnings: ["Bài có 301 ký tự."] }).json, {
      sku: "GF393",
      post: 2,
      task_id: "GF393-write-02",
      post_source: "user",
      user_warnings: ["Bài có 301 ký tự."],
      chat_id: "7",
      notice_text: "🔄 Đang dịch Khmer lại bài 02 của SKU GF393...",
    });
    assert.deepEqual(runEach(nodeOf(wf, "Build post translation retry input"), {}, { ...base, kind: "retry_post_translation" }).json, {
      sku: "GF393",
      post: 2,
      task_id: "GF393-write-02",
      post_source: "ai",
      user_warnings: [],
      chat_id: "7",
      notice_text: "🔄 Đang dịch Khmer lại bài 02 của SKU GF393...",
    });
  });
});

describe("post again or post a new post on demand: /post SKU [fanpage] (LCH-2, TSK-1, Task 10)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  // The n8n expression may read `$execution.id` (Launch target sends it for the launch lock).
  const bodyOf = (node, refs, json = {}) => JSON.parse(new Function("$", "$json", "$execution", `return (${node.parameters.jsonBody.slice(3, -2)});`)(fake(refs), json, { id: "777" }));
  const ok = (body) => ({ statusCode: 200, body });
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";

  const runInput = { sku: "GF393", fanpage: null, post_run: null, chat_id: "7", sku_pattern: PATTERN, dry_run: true, opening_days: Number.NaN };
  const change = { type: "post", run_no: 2, status: "waiting", step: "post_choice", input: { post_run: 2, fanpages: "steelman" } };
  const candidates = [
    { post: 1, post_no: "01", checks_path: "03_content/checks.json", post_vi_path: "03_content/post_vi.txt" },
    { post: 2, post_no: "02", checks_path: "03_content/post_02/checks.json", post_vi_path: "03_content/post_02/post_vi.txt" },
  ];
  const start = { kind: "go", sku: "GF393", post_run: 2, run_no: "02", task_id: "GF393-post-02", fanpages: ["steelman"], queued: false, candidates, message_vi: "Bắt đầu lượt đăng 02 của GF393.", changes: [change] };
  const choices = {
    ok: true,
    post_buttons: [{ label: "Bài 01 · Túi đeo chéo", choice: "p1" }, { label: "Bài 02 · Quà tặng", choice: "p2" }],
    videos: [{ name: "GF393_04.mp4", path: "video/GF393_04.mp4", bytes: 5 }, { name: "GF393_05.mp4", path: "video/GF393_05.mp4", bytes: 6 }],
    video_buttons: [{ label: "GF393_04.mp4", choice: "v1" }, { label: "GF393_05.mp4", choice: "v2" }],
    text_vi: "📣 Đăng lại / đăng bài mới · SKU GF393",
  };
  const base = { "Start outcome": start, "Run input": runInput };

  it("post_request: one run from /post (or a /retry at the choice) to the reserved slots, wired like the other sub-workflows", async () => {
    const wf = await load("post_request");
    assert.equal(wf.name, "post_request");
    assert.equal(wf.settings.errorWorkflow, "y6By28m847mwyJwJ");
    assert.equal(wf.settings.executionOrder, "v1");
    const chain = [
      "When called", "Load settings", "Run input", "Load skus", "Load tasks", "Read fanpages", "Run start", "Start outcome", "Start kind",
    ];
    for (let i = 0; i < chain.length - 1; i++) assert.deepEqual(targets(wf, chain[i]), [[chain[i + 1]]], chain[i]);
    assert.deepEqual(targets(wf, "Start kind"), [["Escape reply"], ["Open run task"]], "a refusal only replies; the run's waiting row is written before any question");
    for (const [from, to] of [
      ["Open run task", "Split candidates"], ["Split candidates", "Read candidate checks"], ["Read candidate checks", "Read candidate post"], ["Read candidate post", "List videos"],
      ["List videos", "Choices"], ["Choices", "Choices outcome"], ["Ask post", "Unpack post"], ["Ask video", "Unpack video"],
      ["Reload tasks", "Load history"], ["Load history", "Run check"], ["Run check", "Check outcome"], ["Reload slots", "Plan slots"], ["Plan slots", "Slots to reserve"],
      ["Insert slots", "Run task change"], ["Run task change", "Write run task"], ["Write run task", "Build scheduled notice"], ["Build scheduled notice", "Escape reply"], ["Escape reply", "Send reply"],
    ]) {
      assert.deepEqual(targets(wf, from), [[to]], from);
    }
    // Every stop writes the task first (task_track), then replies.
    assert.deepEqual(targets(wf, "Choices kind"), [["Close run task", "Escape reply"], ["Ask post"]]);
    assert.deepEqual(targets(wf, "Post kind"), [["Close run task", "Escape reply"], ["Ask video"]]);
    // SCH-2: no time question; the chosen video goes straight to the check.
    assert.deepEqual(targets(wf, "Video kind"), [["Close run task", "Escape reply"], ["Reload tasks"]]);
    for (const gone of ["Ask mode", "Unpack mode", "Mode kind"]) assert.equal(wf.nodes.some((n) => n.name === gone), false, gone);
    assert.deepEqual(targets(wf, "Check kind"), [["Close run task", "Escape reply"], ["Escape reply"], ["Reload slots"]]);
    assert.deepEqual(targets(wf, "Need insert"), [["Insert slots"], ["Run task change"]]);
    const approval = (await load("request_approval")).id;
    const track = (await load("task_track")).id;
    for (const name of ["Ask post", "Ask video"]) assert.deepEqual(nodeOf(wf, name).parameters.workflowId.value, approval, name);
    for (const name of ["Open run task", "Close run task", "Write run task"]) {
      assert.equal(nodeOf(wf, name).parameters.workflowId.value, track, name);
      assert.equal(nodeOf(wf, name).parameters.options.waitForSubWorkflow, true, name);
    }
    for (const [name, route] of [["Run start", "/logic/post-run-start"], ["Choices", "/logic/post-run-choices"], ["Run check", "/logic/post-run-check"], ["Plan slots", "/logic/plan-slots"]]) {
      assert.ok(nodeOf(wf, name).parameters.url.endsWith(route), name);
    }
    // Slots of the run carry its run, post and video (blank = run 01 everywhere else).
    assert.deepEqual(nodeOf(wf, "Insert slots").parameters.columns.value, {
      slot_at: "={{ $json.slot_at }}", sku: "={{ $json.sku }}", fanpage: "={{ $json.fanpage }}", state: "reserved",
      run_no: "={{ $json.run_no }}", post: "={{ $json.post }}", video_file: "={{ $json.video_file }}",
    });
    // No business rule in the Code nodes: no run counting, no lane, no opening-line or video checks (decision 0008).
    for (const node of wf.nodes.filter((n) => n.type === "n8n-nodes-base.code")) {
      assert.doesNotMatch(node.parameters.jsCode, /opening_line|60 ngày|\.mp4|\.mov|bytes|LANE|max\(/i, node.name);
    }
  });

  it("a task_track call with nodes after it always outputs an item (task_track itself ends with 0 items; GF393 /post 2026-12-03)", async () => {
    const { readdirSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const names = readdirSync(fileURLToPath(new URL("../../workflows/", import.meta.url))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    const track = (await load("task_track")).id;
    const continued = [];
    for (const name of names) {
      const wf = await load(name);
      for (const node of wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow" && n.parameters.workflowId?.value === track)) {
        if (targets(wf, node.name).flat().length === 0) continue;
        continued.push(`${name}/${node.name}`);
        assert.equal(node.alwaysOutputData, true, `${name}/${node.name}`);
      }
    }
    // KQT (Task 8): /cancel replies after task_track closed the task (Track cancel task → Cancel task reply).
    assert.deepEqual(continued.sort(), ["ads_request/Write ads task", "launch_runner/Track camp task", "meta_ads/Track blocked task", "meta_ads/Track done task", "post_request/Open run task", "post_request/Write run task", "telegram_poller/Track cancel task"]);
  });

  it("safe host_bridge calls retry a dropped connection; Flow, Telegram, Gemini and Meta calls do not (Task 12)", async () => {
    const retry = (wf, name) => {
      const node = nodeOf(wf, name);
      return [node.retryOnFail ?? false, node.maxTries ?? null, node.waitBetweenTries ?? null];
    };
    const round = await load("image_round");
    assert.deepEqual(retry(round, "Validate merged scores"), [true, 3, 1500]);
    const runner = await load("launch_runner");
    assert.deepEqual(retry(runner, "Launch target"), [true, 3, 1500]);
    const poller = await load("telegram_poller");
    // TGL-3: the poller no longer calls /telegram/get-updates; its Telegram relay call (send-message) still never retries.
    assert.equal(poller.nodes.some((n) => String(n.parameters.url ?? "").endsWith("/telegram/get-updates")), false);
    assert.deepEqual(retry(poller, "Send prompt (relay)"), [false, null, null]);
  });

  it("a finished SKU is spelled 'failed' as in the skus enum, never 'fail' (approval_watchdog, error_handler)", async () => {
    for (const name of ["approval_watchdog", "error_handler"]) {
      for (const node of (await load(name)).nodes.filter((n) => n.type === "n8n-nodes-base.code")) {
        assert.doesNotMatch(node.parameters.jsCode, /'fail'/, `${name}/${node.name}`);
      }
    }
  });

  it("no expression mixes a variable index with ?. (n8n 3.2.2 rewrites a[k]?.b and a[k].b?.c to a.k; GF393 /post 2026-12-03)", async () => {
    const { readdirSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const names = readdirSync(fileURLToPath(new URL("../../workflows/", import.meta.url))).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    const broken = /\[[A-Za-z_$][\w$]*\][\w$.[\]]*\?\.|\?\.[\w$.]*\[[A-Za-z_$][\w$]*\]/;
    const strings = (value, out = []) => {
      if (typeof value === "string") out.push(value);
      else if (value && typeof value === "object") for (const item of Object.values(value)) strings(item, out);
      return out;
    };
    const found = [];
    for (const name of names) {
      for (const node of (await load(name)).nodes.filter((n) => n.type !== "n8n-nodes-base.code")) {
        for (const text of strings(node.parameters).filter((s) => s.startsWith("="))) {
          if (broken.test(text)) found.push(`${name}/${node.name}: ${text.match(broken)[0]}`);
        }
      }
    }
    assert.deepEqual(found, []);
  });

  it("post_request: Run input and Run start send the SKU, the fanpage, the tasks rows and, for a /retry, the run", async () => {
    const wf = await load("post_request");
    const settings = [{ key: "telegram_chat_id", value: " 7 " }, { key: "sku_pattern", value: PATTERN }, { key: "meta_dry_run", value: "true" }, { key: "opening_history_days", value: "60" }];
    const input = runAll(nodeOf(wf, "Run input"), { "When called": { sku: " gf393 ", fanpage: "SteelMan" }, "Load settings": settings }, [{}])[0].json;
    assert.deepEqual(input, { sku: "GF393", fanpage: "steelman", post_run: null, chat_id: "7", sku_pattern: PATTERN, dry_run: true, opening_days: 60 });
    const retry = runAll(nodeOf(wf, "Run input"), { "When called": { sku: "GF393", post_run: 2 }, "Load settings": [{ key: "meta_dry_run", value: "false" }] }, [{}])[0].json;
    assert.deepEqual([retry.post_run, retry.fanpage, retry.dry_run], [2, null, false]);
    const refs = {
      "Run input": input,
      "Read fanpages": ok({ text: "{}" }),
      "Load skus": [{ sku: "GF393", fanpages: '["steelman"]' }],
      "Load tasks": [{ task_id: "GF393-post-01", status: "done" }, {}],
    };
    const body = bodyOf(nodeOf(wf, "Run start"), refs);
    assert.deepEqual({ ...body, now: "x" }, { sku: "GF393", fanpage: "steelman", sku_row: { sku: "GF393", fanpages: '["steelman"]' }, task_rows: [{ task_id: "GF393-post-01", status: "done" }], fanpages_json_text: "{}", now: "x", sku_pattern: PATTERN });
    assert.equal(bodyOf(nodeOf(wf, "Run start"), { ...refs, "Run input": retry, "Read fanpages": { statusCode: 404 } }).post_run, 2);
    assert.equal(bodyOf(nodeOf(wf, "Run start"), { ...refs, "Read fanpages": { statusCode: 404 } }).fanpages_json_text, null);
  });

  it("post_request: a refusal before the run's row is only a reply; otherwise the waiting row goes to task_track", async () => {
    const wf = await load("post_request");
    const node = nodeOf(wf, "Start outcome");
    const refs = { "Run input": runInput };
    assert.deepEqual(runAll(node, refs, [ok({ ok: false, error: { message_vi: "Fanpage koko không thuộc SKU GF393.", action_vi: "Dùng steelman." } })])[0].json, {
      kind: "reply", chat_id: "7", text: "Fanpage koko không thuộc SKU GF393.\nDùng steelman.",
    });
    assert.match(runAll(node, refs, [{ error: { message: "ECONNREFUSED" } }])[0].json.text, /Không mở được lượt đăng cho SKU GF393: ECONNREFUSED/);
    assert.match(runAll(node, refs, [ok({ ok: true, sku: "GF393", post_run: 2 })])[0].json.text, /khởi động lại host_bridge/, "an old host_bridge without change opens nothing");
    const go = runAll(node, refs, [ok({ ok: true, sku: "GF393", post_run: 2, task_id: "GF393-post-02", fanpages: ["steelman"], queued: false, ahead: [], candidates, change, message_vi: "Bắt đầu lượt đăng 02 của GF393." })])[0].json;
    assert.deepEqual(go, start);
  });

  it("post_request: the post question lists the ready posts; a refused choice cancels the run with the reason; failures carry the task tag", async () => {
    const wf = await load("post_request");
    const refs = {
      ...base,
      "Split candidates": candidates,
      "Read candidate checks": [ok({ content: { ok: true } }), { statusCode: 404 }],
      "Read candidate post": [ok({ text: "Túi đeo chéo\nThân" }), ok({ text: "Quà tặng" })],
      "List videos": ok({ sku: "GF393", video: choices.videos, source: [] }),
    };
    assert.deepEqual(bodyOf(nodeOf(wf, "Choices"), refs), {
      sku: "GF393",
      fanpages: ["steelman"],
      posts: [{ post: 1, checks: { ok: true }, post_vi: "Túi đeo chéo\nThân" }, { post: 2, checks: null, post_vi: "Quà tặng" }],
      videos: { sku: "GF393", video: choices.videos, source: [] },
    });
    assert.deepEqual(bodyOf(nodeOf(wf, "Read candidate checks"), refs, candidates[1]), { sku: "GF393", path: "03_content/post_02/checks.json", sku_pattern: PATTERN });
    const node = nodeOf(wf, "Choices outcome");
    const ask = runAll(node, refs, [ok(choices)])[0].json;
    assert.deepEqual([ask.kind, ask.stage, ask.buttons], ["ask", "post_run_02", choices.post_buttons]);
    assert.match(ask.text, /1\/2 · Chọn bài \(lượt đăng 02\)/);
    const refused = runAll(node, refs, [ok({ ok: false, error: { code: "POST_VIDEO_NONE", message_vi: "SKU GF393 chưa có video.", action_vi: "Bỏ video vào." } })])[0].json;
    assert.deepEqual(refused, { kind: "stop", sku: "GF393", chat_id: "7", text: "SKU GF393 chưa có video.\nBỏ video vào.", changes: [{ type: "post", run_no: 2, status: "cancelled", step: "post_choice", last_error: "SKU GF393 chưa có video." }] });
    assert.throws(() => runAll(node, refs, [{ statusCode: 502 }]), (error) => error.message.startsWith("[sku=GF393] [task=GF393-post-02] Lỗi gọi /logic/post-run-choices"));
  });

  it("post_request: post, video and mode come from the buttons; expired buttons block the run quietly (approval_watchdog tells), odd answers say so", async () => {
    const wf = await load("post_request");
    const refs = { ...base, Choices: ok(choices), "Unpack post": { post: 2, label: "Bài 02 · Quà tặng" } };
    const post = runAll(nodeOf(wf, "Unpack post"), refs, [{ choice: "p2" }])[0].json;
    assert.deepEqual([post.kind, post.post, post.stage, post.buttons], ["next", 2, "post_run_02", choices.video_buttons]);
    assert.match(post.text, /lượt đăng 02 · Bài 02 · Quà tặng\n2\/2 · Chọn video/);
    const video = runAll(nodeOf(wf, "Unpack video"), refs, [{ choice: "v2" }])[0].json;
    assert.deepEqual(video, { kind: "next", video_file: "video/GF393_05.mp4", video_name: "GF393_05.mp4" });
    for (const name of ["Unpack post", "Unpack video"]) {
      const expired = runAll(nodeOf(wf, name), refs, [{ choice: "expired" }])[0].json;
      assert.deepEqual([expired.kind, expired.text, expired.changes[0].status, expired.changes[0].step, expired.changes[0].run_no], ["stop", "", "blocked", "post_choice", 2], name);
      const odd = runAll(nodeOf(wf, name), refs, [{ choice: "zz" }])[0].json;
      assert.match(odd.text, /Gõ \/retry GF393 post 02/, name);
    }
  });

  it("post_request: the check gets the chosen post's files, the history and fresh tasks rows; its warnings reach the notice", async () => {
    const wf = await load("post_request");
    const refs = {
      ...base,
      "Unpack post": { post: 2 },
      "Unpack video": { video_file: "video/GF393_05.mp4" },
      "Split candidates": candidates,
      "Read candidate checks": [ok({ content: { ok: 1 } }), ok({ content: { ok: 2 } })],
      "Read candidate post": [ok({ text: "Một" }), ok({ text: "Hai" })],
      "List videos": ok({ video: choices.videos }),
      "Load history": [{ fanpage: "steelman", sku: "X1", opening_line: "Hai", post_id: "1", posted_at: "2026-11-27T03:05:00.000Z" }, {}],
      "Reload tasks": [{ task_id: "GF393-post-02", status: "waiting" }],
    };
    const body = bodyOf(nodeOf(wf, "Run check"), refs);
    assert.deepEqual({ ...body, now: "x" }, {
      sku: "GF393", post_run: 2, post: 2, video_file: "video/GF393_05.mp4", fanpages: ["steelman"], checks: { ok: 2 }, post_vi: "Hai",
      videos: { video: choices.videos }, dry_run: true,
      history: [{ fanpage: "steelman", sku: "X1", opening_line: "Hai", post_id: "1", posted_at: "2026-11-27T03:05:00.000Z" }],
      now: "x", task_rows: [{ task_id: "GF393-post-02", status: "waiting" }], sku_pattern: PATTERN,
    });
    assert.equal(bodyOf(nodeOf(wf, "Run check"), { ...refs, "Run input": { ...runInput, opening_days: 30 } }).days, 30);

    const node = nodeOf(wf, "Check outcome");
    const slot = { run_no: 2, post: 2, video_file: "video/GF393_05.mp4" };
    const checked = { ok: true, sku: "GF393", post_run: 2, mode: "now", fanpages: ["steelman"], queued: true, slot, change: { type: "post", run_no: 2, status: "queued", step: "scheduled" }, warnings_vi: ["Câu mở đầu đã dùng trên steelman (cảnh báo)."], message_vi: "SKU GF393, lượt đăng 02 (Bài 02) xếp hàng sau: GF393-post-01." };
    const plan = runAll(node, refs, [ok(checked)])[0].json;
    assert.deepEqual(plan, { kind: "plan", ...checked });
    const taken = runAll(node, refs, [ok({ ok: false, error: { code: "POST_RUN_TAKEN", message_vi: "Đã xong.", action_vi: "Gõ /post." } })])[0].json;
    assert.deepEqual(taken, { kind: "reply", chat_id: "7", text: "Đã xong.\nGõ /post." }, "a run ended elsewhere is left as it is");
    const notReady = runAll(node, refs, [ok({ ok: false, error: { code: "POST_NOT_READY", message_vi: "Bài 02 chưa dịch.", action_vi: "Chờ." } })])[0].json;
    assert.deepEqual([notReady.kind, notReady.changes[0].status], ["stop", "cancelled"]);
    assert.throws(() => runAll(node, refs, [{ error: { message: "timeout" } }]), /^Error: \[sku=GF393\] \[task=GF393-post-02\] Lỗi gọi \/logic\/post-run-check: timeout/);

    const slotRows = [{ id: 7, slot_at: "2026-11-27T03:00:00.000Z", sku: "GF393", fanpage: "steelman", state: "used", used_at: "2026-11-27T04:36:00.000Z", run_no: null, post: null, video_file: null }, {}];
    const planBody = bodyOf(nodeOf(wf, "Plan slots"), { "Check outcome": plan, "Reload slots": slotRows, "Load settings": [{ key: "interval_min", value: "15" }] });
    assert.deepEqual({ ...planBody, now: "x" }, {
      mode: "now", sku: "GF393", fanpages: ["steelman"], now: "x",
      slots: [{ slot_at: "2026-11-27T03:00:00.000Z", sku: "GF393", fanpage: "steelman", state: "used", used_at: "2026-11-27T04:36:00.000Z", run_no: null, post: null, video_file: null, kind: null }],
      settings: { interval_min: "15" }, run_no: 2, post: 2, video_file: "video/GF393_05.mp4",
    });
    const reserve = nodeOf(wf, "Slots to reserve");
    const planned = { ok: true, message_vi: "Đăng ngay: 10:15 ngày 3/12 (steelman)", slots: [{ sku: "GF393", fanpage: "steelman", slot_at: "2026-12-03T10:15:00+07:00", already_reserved: false, ...slot }, { sku: "GF393", fanpage: "koko", already_reserved: true, ...slot }] };
    assert.deepEqual(runAll(reserve, refs, [ok(planned)]).map((i) => i.json), [
      { write: true, slot_at: "2026-12-03T10:15:00+07:00", sku: "GF393", fanpage: "steelman", state: "reserved", run_no: 2, post: 2, video_file: "video/GF393_05.mp4", message_vi: planned.message_vi },
    ]);
    assert.throws(() => runAll(reserve, refs, [ok({ ok: false, error: { message_vi: "Sai giờ." } })]), /^Error: \[sku=GF393\] \[task=GF393-post-02\] Sai giờ\./);
    assert.deepEqual(runAll(nodeOf(wf, "Run task change"), { "Check outcome": plan }, [{}]), [{ json: { sku: "GF393", changes: [checked.change] } }]);

    const notice = runAll(nodeOf(wf, "Build scheduled notice"), { "Check outcome": plan, "Run input": runInput, "Slots to reserve": { message_vi: planned.message_vi } }, [{}])[0].json;
    assert.equal(notice.chat_id, "7");
    assert.match(notice.text, /^🗓 SKU GF393, lượt đăng 02/);
    assert.match(notice.text, /Đăng ngay: 10:15/);
    assert.match(notice.text, /⏳ Lượt đăng này xếp hàng/);
    assert.match(notice.text, /⚠️ Câu mở đầu đã dùng trên steelman \(cảnh báo\)\./);
    assert.match(notice.text, /🧪 Đang chạy thử .*dry_run_\*_run_02\.json/);
    const real = runAll(nodeOf(wf, "Build scheduled notice"), { "Check outcome": { ...plan, queued: false, warnings_vi: [] }, "Run input": { ...runInput, dry_run: false }, "Slots to reserve": { message_vi: "x" } }, [{}])[0].json;
    assert.doesNotMatch(real.text, /⏳|⚠️|🧪/);

    assert.deepEqual(runAll(nodeOf(wf, "Escape reply"), {}, [{ chat_id: "7", text: "" }, { chat_id: "7", text: "a <b> & c" }]), [{ json: { chat_id: "7", text: "a &lt;b&gt; &amp; c" } }]);
  });

  it("launch_runner: posts the slot's run, post and video; marks the slot by id; run NN moves its task, never skus.status", async () => {
    const wf = await load("launch_runner");
    assert.deepEqual(targets(wf, "Load skus"), [["Load tasks"]]);
    assert.deepEqual(targets(wf, "Load tasks"), [["Launch target"]]);
    const slotRow = { id: 5, slot_at: "2026-12-03T10:15:00.000Z", sku: "GF393", fanpage: "steelman", state: "reserved", used_at: null, run_no: 2, post: 2, video_file: "video/GF393_05.mp4" };
    const target = bodyOf(nodeOf(wf, "Launch target"), { "Load settings": [{ key: "meta_dry_run", value: "true" }], "Load slots": [slotRow, {}], "Load skus": [{ sku: "GF393", status: "launching", video_file: "v" }], "Load tasks": [{ task_id: "GF393-post-02", status: "running" }, {}] });
    assert.deepEqual(target.slots, [{ id: 5, slot_at: "2026-12-03T10:15:00.000Z", sku: "GF393", fanpage: "steelman", state: "reserved", used_at: null, run_no: 2, post: 2, video_file: "video/GF393_05.mp4", kind: null }]);
    assert.deepEqual(target.tasks, [{ task_id: "GF393-post-02", status: "running" }]);

    const pickNode = nodeOf(wf, "Pick launch");
    assert.throws(() => runAll(pickNode, {}, [ok({ ok: false, sku: "GF393", task_id: "GF393-post-02", error: { message_vi: "Thiếu video." } })]), (error) => error.message === "[sku=GF393] [task=GF393-post-02] Thiếu video.");
    const pick = { sku: "GF393", fanpage: "steelman", slot_id: 5, slot_at: "2026-12-03T10:15:00+07:00", run_at: "2026-12-03T10:15:00+07:00", late: false, late_minutes: 0, warning_vi: null, dry_run: true, chat_id: "7", sku_pattern: PATTERN, video_file: "video/GF393_05.mp4", run_no: 2, post: 2, task_id: "GF393-post-02", checks_path: "03_content/post_02/checks.json" };
    assert.equal(bodyOf(nodeOf(wf, "Read checks"), { "Pick launch": pick }).path, "03_content/post_02/checks.json");
    assert.equal(bodyOf(nodeOf(wf, "Read checks"), { "Pick launch": { ...pick, checks_path: undefined } }).path, "03_content/checks.json", "an older host_bridge: post 01");
    const inputs = bodyOf(nodeOf(wf, "Launch inputs"), { "Pick launch": pick, "Read fanpages": ok({ text: "{}" }), "Read checks": ok({ content: {} }), "List videos": ok({ video: [] }) });
    assert.equal(inputs.post, 2);
    const checkInputs = { failed: false, page_id: "1", page_name: "SteelMan", post_path: "03_content/post_02/post_km.txt", post_vi_path: "03_content/post_02/post_vi.txt", video: {}, warnings_vi: [] };
    assert.equal(runAll(nodeOf(wf, "Check inputs"), { "Pick launch": pick }, [ok({ ok: true, ...checkInputs })])[0].json.post_vi_path, "03_content/post_02/post_vi.txt");
    assert.equal(bodyOf(nodeOf(wf, "Read post vi"), { "Pick launch": pick, "Check inputs": checkInputs }).path, "03_content/post_02/post_vi.txt");
    const planBody = bodyOf(nodeOf(wf, "Launch plan"), { "Pick launch": pick, "Check inputs": checkInputs, "Check texts": { post_km: "x" }, "Load outbound": [] });
    assert.deepEqual([planBody.run_no, planBody.post], [2, 2]);
    const finishBody = bodyOf(nodeOf(wf, "Finish plan"), { "Pick launch": pick, "Check inputs": checkInputs, "Check texts": { post_vi: "Hai" }, "Load history": [], "Load slots": [slotRow] }, { dry_run_path: "04_launch/x.json" });
    assert.deepEqual([finishBody.run_no, finishBody.post, finishBody.target.slots[0].run_no], [2, 2, 2]);
    assert.deepEqual(nodeOf(wf, "Mark slot used").parameters.filters.conditions, [{ keyName: "id", condition: "eq", keyValue: "={{ $('Pick launch').first().json.slot_id }}" }]);

    const post = nodeOf(wf, "Post task change");
    const change = (target, finish) => runAll(post, { "Pick launch": target, "Check finish": finish }, [{}])[0].json;
    assert.deepEqual(change(pick, { post_done: true, sku_status: "blocked", update_sku: false }), { sku: "GF393", changes: [{ type: "post", run_no: 2, status: "done", step: "launching" }] });
    assert.deepEqual(change(pick, { post_done: false, sku_status: "launching", update_sku: false }).changes[0], { type: "post", run_no: 2, status: "running", step: "launching" });
    assert.deepEqual(change({ ...pick, run_no: 1, task_id: null }, { post_done: true, sku_status: "launching" }), { sku: "GF393", changes: [{ type: "post", status: "done", step: "launching" }] }, "run 01 is unchanged");
    const update = nodeOf(wf, "Update SKU?").parameters.conditions.conditions[0].leftValue.slice(3, -2);
    assert.equal(new Function("$", `return (${update});`)(fake({ "Check finish": { update_sku: false } })), false);
    assert.equal(new Function("$", `return (${update});`)(fake({ "Check finish": { update_sku: true } })), true);
    assert.equal(new Function("$", `return (${update});`)(fake({ "Check finish": {} })), true, "an older host_bridge (no update_sku) still writes run 01's status");

    const stop = nodeOf(wf, "Stop launch");
    const failure = { message_vi: "Meta từ chối.", action_vi: "Gõ /retry GF393 post 02." };
    assert.throws(() => runAll(stop, { "Pick launch": pick, "Failure info": failure }, [{}]), (error) => error.message === "[sku=GF393] [task=GF393-post-02] Meta từ chối. Gõ /retry GF393 post 02.");
    assert.throws(() => runAll(stop, { "Pick launch": { ...pick, task_id: null }, "Failure info": failure }, [{}]), (error) => error.message === "[sku=GF393] Meta từ chối. Gõ /retry GF393 post 02.");
  });

  it("video_watch sends the run columns of every slot, so a run NN slot on a fanpage never counts as run 01's", async () => {
    const wf = await load("video_watch");
    for (const name of ["Plan slots", "Schedule choice"]) {
      assert.match(nodeOf(wf, name).parameters.jsonBody, /run_no: r\.run_no \?\? null, post: r\.post \?\? null, video_file: r\.video_file \?\? null/, name);
    }
    assert.ok(!nodeOf(wf, "Plan slots").parameters.jsonBody.includes("run_no: t."), "video_watch reserves run 01 (no run in the body)");
  });

  it("every schedule_slots reader sends the slot kind, so a camp slot never counts in the post queue (ADS-1, P6 Task 6)", async () => {
    const readers = [["video_watch", "Plan slots", "Reload slots"], ["video_watch", "Schedule choice", "Load slots"], ["post_request", "Plan slots", "Reload slots"], ["launch_runner", "Launch target", "Load slots"]];
    const row = { id: 3, slot_at: "2026-12-04T00:05:00.000Z", sku: "GF393", fanpage: "steelman", state: "reserved", used_at: null, run_no: 1, post: 1, video_file: null, kind: "ads" };
    const refs = {
      "Pick target": { sku: "GF393", name: "Túi", fanpages: ["steelman"] },
      "Unpack schedule choice": { mode: "now" },
      "Read brief": { body: { content: {} } },
      "Mark SKU ready": { video_file: "video/a.mp4" },
      "Check outcome": { mode: "now", sku: "GF393", fanpages: ["steelman"], slot: { run_no: 2, post: 2, video_file: "video/b.mp4" } },
      "Load settings": [],
      "Load skus": [],
      "Load tasks": [],
    };
    for (const [name, node, source] of readers) {
      const wf = await load(name);
      const body = bodyOf(nodeOf(wf, node), { ...refs, [source]: [row, { ...row, id: 4, kind: undefined }] });
      assert.deepEqual(body.slots.map((slot) => slot.kind), ["ads", null], `${name} / ${node}`);
    }
    const runner = await load("launch_runner");
    const pick = { sku: "GF393", fanpage: "steelman", slot_at: "2026-12-04T00:05:00+07:00", run_at: "2026-12-04T00:05:00+07:00", late: false, late_minutes: 0, dry_run: true };
    const finish = bodyOf(nodeOf(runner, "Finish plan"), { "Pick launch": pick, "Check inputs": { page_name: "SteelMan" }, "Check texts": { post_vi: "x" }, "Load history": [], "Load slots": [row] }, { dry_run_path: "04_launch/x.json" });
    assert.deepEqual(finish.target.slots.map((slot) => slot.kind), ["ads"], "launch-finish must not count a camp slot as a post still to go");
  });

  it("task_track tells Bắp Đại Ca when a queued post run starts; launch_runner posts its slots from then on", async () => {
    const wf = await load("task_track");
    assert.deepEqual(targets(wf, "Split post run starts"), [["From queue?"]]);
    const item = { task_id: "GF393-post-03", sku: "GF393", type: "post", run_no: 3, idea: "", start_round: 1, from_queue: true, message_vi: "Bắt đầu lượt đăng 03 của GF393 (tới lượt trong hàng chờ)." };
    const split = nodeOf(wf, "Split post run starts");
    assert.deepEqual(runAll(split, { "Task track": ok({ ok: true, writes: [], starts: [item, { ...item, type: "write" }] }) }, [{}]), [{ json: item }]);
    assert.deepEqual(runAll(split, { "Task track": { statusCode: 500 } }, [{}]), []);
  });

  it("approval_watchdog never blocks the SKU for an expired post run choice and tells how to retry it", async () => {
    const watchdog = await load("approval_watchdog");
    const old = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
    const out = runAll(
      nodeOf(watchdog, "Plan"),
      {
        "Load settings": [{ key: "approval_remind_hours", value: "4" }, { key: "approval_expire_hours", value: "48" }, { key: "telegram_chat_id", value: "7" }],
        "Load skus": [{ sku: "GF393", status: "launching" }],
        "Load approvals": [{ approval_id: "a1", sku: "GF393", stage: "post_run_02", state: "waiting", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/1" }],
      },
      [{}],
    ).map((i) => i.json);
    assert.equal(out[0].block, false);
    assert.match(out[0].text, /GF393 · lượt đăng 02\nGõ \/retry GF393 post 02 để làm lại\./);
  });

  it("telegram_poller: /post starts post_request without waiting (one per SKU per poll); /retry at the choice starts it for run NN", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.equal(keys.at(-1), "retry_task");
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("post")], ["Post run command"]);
    assert.deepEqual(targets(wf, "Post run command"), [["Post run duplicate?"]]);
    assert.deepEqual(targets(wf, "Post run duplicate?"), [["Send post run reply"], ["Start post request"]]);
    assert.deepEqual(targets(wf, "Send post run reply"), []);
    assert.deepEqual(targets(wf, "Start post request"), []);
    const retryKeys = nodeOf(wf, "Retry task next").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(targets(wf, "Retry task next")[retryKeys.indexOf("retry_post_run_ask")], ["Start post request"]);
    assert.deepEqual(nodeOf(wf, "Start post request").parameters, { workflowId: { __rl: true, mode: "id", value: (await load("post_request")).id }, options: { waitForSubWorkflow: false }, mode: "each" });

    const command = runAll(nodeOf(wf, "Post run command"), {}, [
      { update_id: 5, chat_id: "7", kind: "post", sku: "GF393", fanpage: "steelman" },
      { update_id: 6, chat_id: "7", kind: "post", sku: "GF393", fanpage: null },
      { update_id: 6, chat_id: "7", kind: "post", sku: "H0372" },
    ]).map((i) => i.json);
    assert.deepEqual(command[0], { update_id: 5, chat_id: "7", sku: "GF393", fanpage: "steelman", duplicate: false, text: "" });
    assert.equal(command[1].duplicate, true);
    assert.match(command[1].text, /Đang xử lý lệnh \/post GF393/);
    assert.deepEqual([command[2].duplicate, command[2].fanpage], [false, null]);

    const reply = (route) => new Function("$", "$input", nodeOf(wf, "Build reply").parameters.jsCode)(() => ({ item: { json: route }, first: () => ({ json: route }), all: () => [] }), { item: { json: {} } })?.json?.text;
    assert.match(String(reply({ command: "post_bad", arg: "", chat_id: "1", known: true })), /Dùng: \/post A0123 \[fanpage\]/);
    assert.match(String(reply({ command: "zzz", arg: "", chat_id: "1", known: false })), /\/post A0123 \[fanpage\]/);
    const resumed = { kind: "retry_task", next: { kind: "reply", command: "retry_post_run", arg: "GF393", text_vi: "🔄 Lượt đăng 02 của GF393 chạy lại từ bước launching: launch_runner (mỗi phút) đăng tiếp." }, chat_id: "1" };
    assert.match(String(reply(resumed)), /Lượt đăng 02 của GF393 chạy lại/);
  });
});

describe("the last prompt message repeats the approval keyboard (TSK-2, piece B)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const routeUpdates = (wf, approvals, update) =>
    new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
      (name) => {
        if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
        if (name === "Load approvals") return { all: () => approvals.map((json) => ({ json })) };
        if (name === "Telegram update") return forwardedUpdate(update);
        return { all: () => [] };
      },
      noInput,
    ).map((i) => i.json);
  const url = (n) => `http://n8n:5678/webhook-waiting/${n}?signature=s`;
  const keyboard = [
    [{ text: "Duyệt", callback_data: "a:img00001:ok" }, { text: "Góp ý", callback_data: "a:img00001:fb" }, { text: "Docs", url: "https://example.com" }],
    [{ text: "Lấy prompt", callback_data: "a:img00001:prompt" }],
    [{ text: "Web", url: "https://example.com" }],
  ];

  it("Lấy prompt carries the pressed message's keyboard to host_bridge, whose buttons reach Build prompt replies", async () => {
    // host_bridge keeps the callback rows and drops link buttons (host_bridge/test/telegram-callback.test.ts, TGL-6).
    const wf = await load("telegram_poller");
    const press = { update_id: 3, callback_query: { id: "q", data: "a:img00001:prompt", message: { chat: { id: 7 }, message_id: 9, text: "t", reply_markup: { inline_keyboard: keyboard } } } };
    const [item] = routeUpdates(wf, [{ approval_id: "img00001", sku: "H0372", stage: "images", state: "waiting", resume_url: url(1) }], press);
    assert.equal(item.kind, "callback_raw");
    assert.deepEqual(item.query.message.reply_markup, { inline_keyboard: keyboard }, "the whole keyboard goes, as Telegram sent it");
    const buttons = [[{ text: "Duyệt", callback_data: "a:img00001:ok" }, { text: "Góp ý", callback_data: "a:img00001:fb" }], [{ text: "Lấy prompt", callback_data: "a:img00001:prompt" }]];
    const merged = new Function("$", "$input", nodeOf(wf, "Merge callback route").parameters.jsCode)(
      () => ({ item: { json: item } }),
      { item: { json: { statusCode: 200, body: { item: { action: "prompt", sku: "H0372", image_no: null, chat_id: "7", callback_query_id: "q", buttons } } } } },
    ).json;
    assert.deepEqual([merged.kind, merged.buttons], ["prompt", buttons]);
    const replies = new Function("$", "$input", nodeOf(wf, "Build prompt replies").parameters.jsCode)(() => ({ itemMatching: () => ({ json: merged }) }), { all: () => [{ json: { statusCode: 200, body: { ok: true, messages: ["a"] } } }] });
    assert.deepEqual(replies[0].json, { chat_id: "7", text: "a", buttons });
  });

  it("a typed /prompt sends the SKU's approvals rows to /logic/route-command (only /prompt does)", async () => {
    const wf = await load("telegram_poller");
    const approvals = [
      { approval_id: "img00001", sku: "H0372", stage: "images", state: "waiting", created_at: "2026-12-02T10:00:00Z", resume_url: url(1), telegram_message_id: 9 },
      { approval_id: "gf000001", sku: "GF393", stage: "images", state: "waiting", created_at: "2026-12-02T10:00:00Z", resume_url: url(2) },
    ];
    const text = (update_id, value) => ({ update_id, message: { chat: { id: 7 }, text: value } });
    const [prompt] = routeUpdates(wf, approvals, text(5, "/prompt h0372 2"));
    const [status] = routeUpdates(wf, approvals, text(6, "/status H0372"));
    assert.deepEqual(prompt.approval_rows, [{ approval_id: "img00001", sku: "H0372", stage: "images", state: "waiting", created_at: "2026-12-02T10:00:00Z" }]);
    assert.ok(!("approval_rows" in status));
    const body = (json) => JSON.parse(new Function("$json", `return (${nodeOf(wf, "Route command").parameters.jsonBody.slice(3, -2)});`)(json));
    assert.deepEqual(body({ ...prompt }).approval_rows, prompt.approval_rows);
    assert.ok(!("approval_rows" in body({ ...status })));
  });

  it("Build prompt replies sends one message per text; only the last one carries the keyboard", async () => {
    const wf = await load("telegram_poller");
    const node = nodeOf(wf, "Build prompt replies");
    assert.notEqual(node.parameters.mode, "runOnceForEachItem");
    const routes = [{ chat_id: "7", buttons: [[{ text: "Duyệt", callback_data: "a:img00001:ok" }]] }, { chat_id: "7" }];
    const run = (responses) =>
      new Function("$", "$input", node.parameters.jsCode)(
        (name) => {
          assert.equal(name, "Route kind");
          return { itemMatching: (index) => ({ json: routes[index] }) };
        },
        { all: () => responses.map((json) => ({ json })) },
      );
    const out = run([
      { statusCode: 200, body: { ok: true, messages: ["a <b>", "c"] } },
      { statusCode: 200, body: { ok: false, message_vi: "chưa có prompt" } },
    ]);
    assert.deepEqual(
      out.map((i) => [i.json, i.pairedItem]),
      [
        [{ chat_id: "7", text: "a &lt;b&gt;", buttons: [] }, { item: 0 }],
        [{ chat_id: "7", text: "c", buttons: routes[0].buttons }, { item: 0 }],
        [{ chat_id: "7", text: "chưa có prompt", buttons: [] }, { item: 1 }],
      ],
    );
    const err = run([{ statusCode: 404, body: { error: { message_vi: "Không thấy thư mục SKU X." } } }]);
    assert.deepEqual(err[0].json.text, "Không thấy thư mục SKU X.");
  });

  it("prompts go one by one through POST /telegram/send-message; a failed relay (old host_bridge) falls back to a plain message", async () => {
    const wf = await load("telegram_poller");
    assert.deepEqual(targets(wf, "Get prompts"), [["Build prompt replies"]]);
    assert.deepEqual(targets(wf, "Build prompt replies"), [["Send prompt (relay)"]]);
    assert.deepEqual(targets(wf, "Send prompt (relay)"), [["Prompt relayed?"]]);
    assert.deepEqual(targets(wf, "Prompt relayed?"), [[], ["Send prompt"]]);
    assert.deepEqual(targets(wf, "Send prompt"), []);
    assert.ok(!wf.nodes.some((n) => n.name === "Split prompt replies"));
    const relay = nodeOf(wf, "Send prompt (relay)");
    assert.match(relay.parameters.url, /^http:\/\/host\.docker\.internal:8790\/telegram\/send-message$/);
    assert.equal(relay.credentials.httpHeaderAuth.name, "host_bridge_secret");
    assert.deepEqual(relay.parameters.options.response, { response: { fullResponse: true, neverError: true } });
    // One request at a time, spaced, so the parts arrive in order (the HTTP node fires its requests without waiting).
    assert.equal(relay.parameters.options.batching.batch.batchSize, 1);
    assert.ok(relay.parameters.options.batching.batch.batchInterval >= 500);
    const body = (json) => JSON.parse(new Function("$json", `return (${relay.parameters.jsonBody.slice(3, -2)});`)(json));
    assert.deepEqual(body({ chat_id: "7", text: "a", buttons: [[{ text: "Duyệt", callback_data: "a:x:ok" }]] }), { chat_id: "7", text: "a", parse_mode: "HTML", buttons: [[{ text: "Duyệt", callback_data: "a:x:ok" }]] });
    assert.deepEqual(body({ chat_id: "7", text: "a", buttons: [] }), { chat_id: "7", text: "a", parse_mode: "HTML" });
    assert.match(JSON.stringify(nodeOf(wf, "Prompt relayed?").parameters), /statusCode/);
    assert.equal(nodeOf(wf, "Send prompt").parameters.chatId, "={{ $('Build prompt replies').item.json.chat_id }}");
    assert.equal(nodeOf(wf, "Send prompt").parameters.text, "={{ $('Build prompt replies').item.json.text }}");
  });

  it("a button pressed on a long prompt message: the whole text goes to host_bridge, which cuts the edited text", async () => {
    // The 4096-character cut and the escaping are proven in host_bridge/test/telegram-callback.test.ts (TGL-6).
    const wf = await load("telegram_poller");
    const approvals = [{ approval_id: "img00001", sku: "H0372", stage: "images", state: "waiting", resume_url: url(1) }];
    const press = (text) => ({ update_id: 3, callback_query: { id: "q", data: "a:img00001:ok", message: { chat: { id: 7 }, message_id: 10, text, reply_markup: { inline_keyboard: keyboard } } } });
    const [item] = routeUpdates(wf, approvals, press("p".repeat(4090)));
    assert.equal(item.query.message.text, "p".repeat(4090));
    for (const name of ["Remove keyboard (resume)", "Remove keyboard (ask)"]) {
      const edit = nodeOf(wf, name).parameters;
      assert.deepEqual([edit.text, edit.replyMarkup, edit.additionalFields.parse_mode], ["={{ $('Merge callback route').item.json.edited_text }}", "none", "HTML"], name);
    }
  });
});

describe("Huỷ on every review: ask once, then close the task (TSK-2, piece C)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) =>
    new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })), item: { json: items[0] } });
  const one = (result) => (Array.isArray(result) ? result[0] : result).json;
  const url = (n) => `http://n8n:5678/webhook-waiting/${n}?signature=s`;

  it("request_approval adds Huỷ as the last button when the caller asks (up to 9 buttons + Huỷ); cancel choices are its own", async () => {
    const wf = await load("request_approval");
    const node = nodeOf(wf, "Build approval");
    const settings = [{ key: "telegram_chat_id", value: "7" }, { key: "approval_expire_hours", value: "48" }];
    const build = (input) => one(runAll(node, { "When called": input, "Load settings": settings }, [{}]));
    const buttons = (n) => Array.from({ length: n }, (_, i) => ({ label: `B${i}`, choice: `b${i}` }));
    const plain = build({ sku: "H0372", stage: "images", text: "t", buttons: buttons(4) });
    assert.equal(plain.buttons.length, 4);
    const withCancel = build({ sku: "H0372", stage: "images", text: "t", buttons: buttons(4), cancellable: true });
    assert.equal(withCancel.buttons.length, 5);
    assert.deepEqual(withCancel.buttons.at(-1), { text: "Huỷ", callback_data: `a:${withCancel.approval_id}:cancel` });
    const full = build({ sku: "H0372", stage: "post_run_02", text: "t", buttons: buttons(9), cancellable: true });
    assert.equal(full.button_count, "10");
    assert.throws(() => build({ sku: "H0372", stage: "x", text: "t", buttons: buttons(10), cancellable: true }), /at most 9 buttons/);
    assert.throws(() => build({ sku: "H0372", stage: "x", text: "t", buttons: buttons(10) }), /at most 9 buttons/);
    for (const choice of ["cancel", "cancelok", "cancelno"]) {
      assert.throws(() => build({ sku: "H0372", stage: "x", text: "t", buttons: [{ label: "X", choice }] }), /reserved/);
    }
    const keys = nodeOf(wf, "Button count").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(keys, ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);
    assert.deepEqual(targets(wf, "Button count")[9], ["Send message (10)"]);
    assert.deepEqual(targets(wf, "Send message (10)"), [["Resume address"]]);
    const send10 = nodeOf(wf, "Send message (10)").parameters;
    assert.deepEqual(send10.inlineKeyboard.rows.map((r) => r.row.buttons.length), [3, 3, 3, 1]);
    assert.deepEqual(
      send10.inlineKeyboard.rows.flatMap((r) => r.row.buttons.map((b) => b.additionalFields.callback_data)),
      Array.from({ length: 10 }, (_, i) => `={{ $json.buttons[${i}].callback_data }}`),
    );
    assert.deepEqual(nodeOf(wf, "Send message (10)").credentials, nodeOf(wf, "Send message (9)").credentials);
  });

  it("image reviews, post choices and every /post question ask request_approval for Huỷ", async () => {
    const image = nodeOf(await load("image_generation"), "Build approval prompt").parameters.jsCode;
    assert.match(image, /cancellable: true/);
    const content = nodeOf(await load("content_writing"), "Build approval prompt").parameters.jsCode;
    assert.match(content, /cancellable: true/);
    const post = await load("post_request");
    // SCH-2: the two /post questions (post, video); the video answer no longer asks a time.
    for (const name of ["Choices outcome", "Unpack post"]) {
      assert.match(nodeOf(post, name).parameters.jsCode, /buttons: [^,]+, cancellable: true/, name);
    }
    // Reviews without Huỷ: the INT-2 info review (after the folder moved) and the video / schedule questions of the default flow.
    // The /intake dialog before the folder moves (stage intake_info, INT-3, P6 Task 18) has Huỷ on every question.
    const intake = await load("sku_intake");
    assert.doesNotMatch(nodeOf(intake, "Format proposal").parameters.jsCode, /cancellable/);
    assert.deepEqual(intake.nodes.filter((n) => /cancellable/.test(JSON.stringify(n.parameters))).map((n) => n.name), ["Intake question"]);
    assert.match(nodeOf(intake, "Intake question").parameters.jsCode, /stage: 'intake_info', text, buttons: .+, cancellable: true \}/);
    assert.doesNotMatch(JSON.stringify((await load("video_watch")).nodes), /cancellable/);
  });

  it("image_generation and content_writing stop quietly on cancel (telegram_poller already closed the task)", async () => {
    const image = await load("image_generation");
    const imageKeys = nodeOf(image, "Route approval choice").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(imageKeys, ["ok", "fb", "redo", "expired", "cancel"]);
    assert.deepEqual(targets(image, "Route approval choice")[4], ["Stop on cancel"]);
    assert.equal(nodeOf(image, "Stop on cancel").type, "n8n-nodes-base.noOp");
    assert.deepEqual(targets(image, "Stop on cancel"), []);
    const content = await load("content_writing");
    const contentKeys = nodeOf(content, "Route draft choice").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(contentKeys, ["d1", "d2", "d3", "fb", "expired", "cancel", "edit"]);
    assert.deepEqual(targets(content, "Route draft choice").slice(4), [["Stop on expired"], ["Stop on cancel"], ["Build user post check"], ["Reject unknown choice"]]);
    assert.equal(nodeOf(content, "Stop on cancel").type, "n8n-nodes-base.noOp");
    assert.deepEqual(targets(content, "Stop on cancel"), []);
  });

  it("post_request: cancel at any question ends the run as cancelled without a reply (the confirm message says it)", async () => {
    const wf = await load("post_request");
    const start = { kind: "go", sku: "GF393", post_run: 2, run_no: "02", task_id: "GF393-post-02" };
    const refs = { "Start outcome": start, "Run input": { chat_id: "7" }, Choices: { body: { post_buttons: [], video_buttons: [], videos: [] } }, "Unpack post": { label: "Bài 01" } };
    for (const name of ["Unpack post", "Unpack video"]) {
      const out = one(runAll(nodeOf(wf, name), refs, [{ choice: "cancel" }]));
      assert.deepEqual(out, { kind: "stop", sku: "GF393", chat_id: "7", text: "", changes: [{ type: "post", run_no: 2, status: "cancelled", step: "post_choice", last_error: "Bắp Đại Ca bấm Huỷ lượt đăng 02." }] }, name);
    }
  });

  const routeUpdates = (wf, approvals, update, skus = []) =>
    new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
      (name) => {
        if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
        if (name === "Load approvals") return { all: () => approvals.map((json) => ({ json })) };
        if (name === "Load skus") return { all: () => skus.map((json) => ({ json })) };
        if (name === "Telegram update") return forwardedUpdate(update);
        return { all: () => [] };
      },
      noInput,
    ).map((i) => i.json);
  const press = (id, choice, update_id, message = {}) => ({ update_id, callback_query: { id: `q${update_id}`, data: `a:${id}:${choice}`, message: { chat: { id: 7 }, message_id: 40 + update_id, text: "t", ...message } } });

  it("telegram_poller: Huỷ, Quay lại and Huỷ hẳn go to /logic/route-callback with the approval row and every skus row", async () => {
    // What each press means (one confirm on the same approval, no new_state; Quay lại edits the confirm; Huỷ hẳn carries the
    // SKU row and the local resume_url; a second Huỷ hẳn is stale "Đã xử lý") is proven in host_bridge/test/telegram-callback.test.ts.
    const wf = await load("telegram_poller");
    const row = { approval_id: "img1", sku: "H0372", stage: "images", state: "waiting", resume_url: url(5) };
    const skus = [{ sku: "H0372", status: "images_review" }];
    for (const [choice, update_id] of [["cancel", 3], ["cancelno", 7], ["cancelok", 8]]) {
      const [item] = routeUpdates(wf, [row], press("img1", choice, update_id, { text: "Chắc chắn huỷ bộ ảnh 01 của H0372?" }), skus);
      assert.deepEqual(
        [item.kind, item.query.data, item.query.message.message_id, item.query.message.text, item.approvals, item.skus],
        ["callback_raw", `a:img1:${choice}`, 40 + update_id, "Chắc chắn huỷ bộ ảnh 01 của H0372?", [row], skus],
        choice,
      );
    }
    // TGL-5: the second Huỷ hẳn reaches n8n only after Mark answered (cancel) wrote the row, and carries that state.
    assert.equal(nodeOf(wf, "Mark answered (cancel)").parameters.columns.value.state, "={{ $json.error ? 'resume_failed' : 'answered' }}");
    assert.equal(routeUpdates(wf, [{ ...row, state: "answered" }], press("img1", "cancelok", 9), skus)[0].approvals[0].state, "answered");
  });

  it("telegram_poller: the callback switch routes the confirm, the way back and the cancel", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Callback action").parameters.rules.values.map((r) => r.outputKey);
    assert.deepEqual(keys, ["stale", "resume", "ask", "cancel_ask", "cancel_back", "cancel"]);
    const out = targets(wf, "Callback action");
    assert.deepEqual(out.slice(3, 6), [["Ask cancel confirm"], ["Close cancel confirm (back)"], ["Approval cancel plan"]]);
    const ask = nodeOf(wf, "Ask cancel confirm").parameters;
    assert.equal(ask.text, "={{ $('Merge callback route').item.json.confirm_text }}");
    assert.deepEqual(
      ask.inlineKeyboard.rows[0].row.buttons.map((b) => [b.text, b.additionalFields.callback_data]),
      [["Huỷ hẳn", "={{ $('Merge callback route').item.json.confirm_ok }}"], ["Quay lại", "={{ $('Merge callback route').item.json.confirm_no }}"]],
    );
    assert.deepEqual(targets(wf, "Ask cancel confirm"), [["Respond (approval written)"]]);
    assert.deepEqual(targets(wf, "Close cancel confirm (back)"), [["Respond (approval written)"]]);
    assert.equal(nodeOf(wf, "Close cancel confirm (back)").parameters.replyMarkup, "none");

    const plan = nodeOf(wf, "Approval cancel plan").parameters;
    assert.match(plan.url, /\/logic\/approval-cancel$/);
    const src = { sku: "H0372", stage: "images", sku_row: { sku: "H0372", status: "images_review" }, sku_pattern: "^[A-Z]+$" };
    // The press reaches it through Callback action, which passes the Merge callback route item on unchanged.
    const body = JSON.parse(new Function("$", "$json", `return (${plan.jsonBody.slice(3, -2)});`)(fake({}), { ...src, approval_id: "img1", chat_id: "7" }));
    assert.deepEqual(body, src);
    assert.deepEqual(targets(wf, "Approval cancel plan"), [["Cancel outcome"]]);
    assert.deepEqual(targets(wf, "Cancel outcome"), [["Cancel planned?"]]);
    // Side branches first (task, main flow), then the confirm message, the resume and the approvals row.
    // KQT (Task 8): a failure of a typed /cancel … confirm is told in the chat; only a press edits its confirm question.
    assert.deepEqual(targets(wf, "Cancel planned?"), [["Track cancelled task", "Main flow stops?", "Close cancel confirm"], ["Cancel failed from command?"]]);
    assert.deepEqual(targets(wf, "Cancel failed from command?"), [["Cancel reply (command)"], ["Close cancel confirm (failed)"]]);
    const y = (name) => nodeOf(wf, name).position[1];
    assert.ok(y("Track cancelled task") < y("Main flow stops?") && y("Main flow stops?") < y("Close cancel confirm"));
    assert.deepEqual(nodeOf(wf, "Track cancelled task").parameters.workflowId.value, (await load("task_track")).id);
    assert.deepEqual(targets(wf, "Main flow stops?"), [["Stop SKU main flow"]]);
    const stop = nodeOf(wf, "Stop SKU main flow").parameters;
    assert.deepEqual(stop.filters.conditions.map((c) => [c.keyName, c.keyValue]), [["sku", "={{ $json.sku }}"], ["status", "={{ $json.sku_update.expect_status }}"]]);
    assert.deepEqual(stop.columns.value, { status: "={{ $json.sku_update.status }}", last_error: "={{ $json.sku_update.last_error }}" });
    assert.deepEqual(targets(wf, "Close cancel confirm"), [["Resume cancelled approval"]]);
    assert.deepEqual(targets(wf, "Resume cancelled approval"), [["Mark answered (cancel)"]]);
    assert.match(nodeOf(wf, "Resume cancelled approval").parameters.jsonBody, /choice: 'cancel'/);
    assert.deepEqual(targets(wf, "Mark answered (cancel)"), [["Cancel done from command?"]]);
    assert.deepEqual(targets(wf, "Cancel done from command?"), [["Cancel reply (command)"], ["Respond (approval written)"]]);
    assert.deepEqual(targets(wf, "Close cancel confirm (failed)"), [["Respond (approval written)"]]);
    for (const name of ["Ask cancel confirm", "Close cancel confirm (back)", "Approval cancel plan", "Track cancelled task", "Stop SKU main flow", "Close cancel confirm", "Resume cancelled approval", "Close cancel confirm (failed)"]) {
      assert.equal(nodeOf(wf, name).onError, "continueRegularOutput", name);
    }
  });

  it("telegram_poller: Cancel outcome passes host_bridge's plan on, or says the cancel failed and the review still waits", async () => {
    const wf = await load("telegram_poller");
    const node = nodeOf(wf, "Cancel outcome");
    assert.equal(node.parameters.mode, "runOnceForEachItem");
    const src = { approval_id: "img1", sku: "H0372", chat_id: "7", message_id: 48, resume_url: url(5) };
    // A press: Cancel approval command (the typed /cancel … confirm, KQT) did not run.
    const run = (res) => new Function("$", "$input", node.parameters.jsCode)(fake({ "Merge callback route": src, "Cancel approval command": {} }), { item: { json: res } }).json;
    const plan = { ok: true, sku: "H0372", changes: [{ type: "images", run_no: 1, status: "cancelled", step: "images_review" }], sku_update: { expect_status: "images_review", status: "cancelled", last_error: "x" }, notice_vi: "🛑 Đã huỷ bộ ảnh 01 của H0372 <x>." };
    assert.deepEqual(run({ statusCode: 200, body: plan }), {
      ok: true,
      approval_id: "img1",
      sku: "H0372",
      changes: plan.changes,
      sku_update: plan.sku_update,
      chat_id: "7",
      message_id: 48,
      resume_url: src.resume_url,
      edited_text: "🛑 Đã huỷ bộ ảnh 01 của H0372 &lt;x&gt;.",
    });
    const refused = run({ statusCode: 200, body: { ok: false, error: { message_vi: "Lượt duyệt không có nút Huỷ." } } });
    assert.equal(refused.ok, false);
    assert.match(refused.edited_text, /Không huỷ được: Lượt duyệt không có nút Huỷ\.[\s\S]*vẫn chờ/);
    assert.match(run({ statusCode: 404, body: {} }).edited_text, /HTTP 404/);
  });

  it("a cancelled SKU is closed: approval_watchdog and error_handler never block it", async () => {
    assert.match(nodeOf(await load("approval_watchdog"), "Plan").parameters.jsCode, /\['blocked', 'win', 'failed', 'cleaned', 'cancelled'\]/);
    assert.match(nodeOf(await load("error_handler"), "Build alert").parameters.jsCode, /const BLOCKING_SKIP = \['blocked', 'win', 'failed', 'cleaned', 'cancelled'\];/);
  });
});

describe("meta_ads sub-workflow: post check, message template and camp of one ads task (ADS-1, P6 Task 10)", () => {
  const GRAPH = "https://graph.facebook.com/v27.0/";
  const BRIDGE = { httpHeaderAuth: { id: "bTxQuMBtuUO8EsYr", name: "host_bridge_secret" } };
  const META = { httpHeaderAuth: { id: "nZkXMNY9ybDVniib", name: "meta_system_user" } };
  // Built at run time, so no token-shaped string sits in the repo.
  const TOKEN = "EAA" + "FakeSystemToken".repeat(3);
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const input = (items) => {
    const list = Array.isArray(items) ? items : [items];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const run = (node, refs, items = {}) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(items));
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const urlOf = (node) => String(node.parameters.url ?? "");
  const isMeta = (node) => node.type === "n8n-nodes-base.httpRequest" && urlOf(node).includes("graph.facebook.com");
  const ok = (body) => ({ statusCode: 200, body });
  const ads = { sku: "H0382", fanpage: "steelman", run_no: 1, task_id: "H0382-ads-01", post_id: "122136280593468083", video_id: "", video_file: "video/01.mp4", dry_run: false, chat_id: "7", sku_pattern: "", now: "2026-12-03T03:00:00.000Z", failed: false };
  const plan = {
    ok: true,
    ad_account: "act_2002",
    page_id: "1001",
    names: { campaign: "H0382 | SM | Mess", adset: "H0382 | SM | 031226 | 01", ad: "H0382 | SM | 031226 | 01", message_template: "H0382" },
    budget_vnd: 222222,
    campaign: { name: "H0382 | SM | Mess", objective: "OUTCOME_ENGAGEMENT", status: "ACTIVE", special_ad_categories: [] },
    adset: { name: "H0382 | SM | 031226 | 01", status: "ACTIVE", daily_budget: 222222, targeting: {} },
    creative: { name: "H0382 | SM | 031226 | 01", object_story_id: "1001_122136280593468083", page_welcome_message: "{}" },
    ad: { name: "H0382 | SM | 031226 | 01", status: "ACTIVE" },
    message_template: { name: "H0382", eligible_platforms: ["messenger"], welcome_message_flow: [{ message: { text: "x", quick_replies: [] } }] },
    post_lookup: null,
  };
  // The body Plan request sent to /logic/ad-plan (Post id result, Create request and Dry records build on it).
  const planBody = { sku: "H0382", page: { page_code: "SM", facebook_page_id: "1001", ad_account_id: "2002" }, post_id: "122136280593468083", video_file: "video/01.mp4", now: "2026-12-03T03:00:00.000Z", brief: {}, settings: {} };
  const reach = (wf, from, skip = () => false) => {
    const seen = new Set();
    const queue = [...from];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      (wf.connections[name]?.main ?? []).forEach((out, index) => {
        if (!skip(name, index)) queue.push(...out.map((t) => t.node));
      });
    }
    return seen;
  };

  it("is a sub-workflow with an id, reports to error_handler and saves no execution data (System User token in its HTTP errors)", async () => {
    const wf = await load("meta_ads");
    assert.equal(wf.name, "meta_ads");
    assert.match(wf.id, /^[A-Za-z0-9]{16}$/, "the id stays in the file (push.mjs creates the workflow and writes n8n's id back)");
    const others = ["approval_watchdog", "bridge_health_check", "content_writing", "error_handler", "image_generation", "image_round", "khmer_translation", "launch_runner", "meta_page_post", "post_request", "request_approval", "sku_intake", "task_track", "telegram_poller", "video_watch"];
    for (const other of others) assert.notEqual((await load(other)).id, wf.id, other);
    assert.equal(wf.settings.errorWorkflow, (await load("error_handler")).id);
    assert.equal(wf.settings.executionOrder, "v1");
    assert.equal(wf.settings.saveDataSuccessExecution, "none");
    assert.equal(wf.settings.saveDataErrorExecution, "none");
    assert.equal(wf.settings.saveManualExecutions, false);
    assert.equal(wf.settings.saveExecutionProgress, false);
    assert.equal(nodeOf(wf, "When called").type, "n8n-nodes-base.executeWorkflowTrigger");
    assert.equal(nodeOf(wf, "When called").parameters.inputSource, "passthrough");
    assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, "node ids are unique");
    assert.equal(new Set(wf.nodes.map((n) => n.name)).size, wf.nodes.length, "node names are unique");
    for (const [from, c] of Object.entries(wf.connections)) {
      nodeOf(wf, from);
      for (const t of c.main.flat()) nodeOf(wf, t.node);
    }
    assert.ok(!wf.nodes.some((n) => n.type === "n8n-nodes-base.executeCommand"));
  });

  it("calls Meta only from the real branch: the Page token stays in meta_page_post, camps go with the System User credential", async () => {
    const wf = await load("meta_ads");
    const text = JSON.stringify(wf.nodes);
    // No node reads or builds a token: no Page token node, no Authorization header, no access_token parameter
    // (the reply nodes only name access_token in the pattern that hides it).
    assert.ok(!text.includes("Get page token"), "no Page token in meta_ads");
    assert.ok(!wf.nodes.some((n) => n.parameters.sendHeaders || n.parameters.headerParameters), "no hand-made header");
    assert.ok(!wf.nodes.some((n) => /access_token/.test(JSON.stringify(n.parameters.queryParameters ?? {}) + urlOf(n) + String(n.parameters.jsonBody ?? ""))));
    const URLS = {
      "List campaigns": `=${GRAPH}{{ $json.ad_account }}/campaigns?{{ $json.query }}`,
      "Create campaign": `=${GRAPH}{{ $json.ad_account }}/campaigns`,
      "List adsets": `=${GRAPH}{{ $json.parent_id }}/adsets?{{ $json.query }}`,
      "Create adset": `=${GRAPH}{{ $json.ad_account }}/adsets`,
      "List ads": `=${GRAPH}{{ $json.parent_id }}/ads?{{ $json.query }}`,
      "Create creative": `=${GRAPH}{{ $json.ad_account }}/adcreatives`,
      "Create ad": `=${GRAPH}{{ $json.ad_account }}/ads`,
    };
    assert.deepEqual(wf.nodes.filter(isMeta).map((n) => n.name).sort(), Object.keys(URLS).sort());
    for (const node of wf.nodes.filter(isMeta)) {
      assert.deepEqual(node.credentials, META, node.name);
      assert.equal(node.onError, "continueRegularOutput", node.name);
      assert.ok(!node.retryOnFail, `${node.name} is never sent twice by n8n`);
      assert.equal(urlOf(node), URLS[node.name], node.name);
      assert.equal(node.parameters.method, node.name.startsWith("List") ? "GET" : "POST", node.name);
      if (node.name.startsWith("Create")) assert.equal(node.parameters.jsonBody, "={{ JSON.stringify($json.body) }}", node.name);
    }
    const pagePost = (await load("meta_page_post")).id;
    const taskTrack = (await load("task_track")).id;
    const subs = wf.nodes.filter((n) => n.type === "n8n-nodes-base.executeWorkflow");
    assert.deepEqual(subs.filter((n) => n.parameters.workflowId.value === pagePost).map((n) => n.name).sort(), ["Check post on page", "Create template on page", "Find post id on page", "Set post button", "Templates on page"]);
    assert.deepEqual(subs.filter((n) => n.parameters.workflowId.value === taskTrack).map((n) => n.name).sort(), ["Track blocked task", "Track done task"]);
    assert.equal(subs.length, 7);
    for (const node of subs) {
      assert.equal(node.parameters.options.waitForSubWorkflow, true, node.name);
      assert.equal(node.onError, "continueRegularOutput", node.name);
      assert.equal(node.alwaysOutputData, true, node.name);
    }
    for (const node of wf.nodes.filter((n) => n.type === "n8n-nodes-base.httpRequest" && urlOf(n).startsWith("http://host.docker.internal:8790/"))) {
      assert.deepEqual(node.credentials, BRIDGE, node.name);
      assert.equal(node.onError, "continueRegularOutput", node.name);
    }
    // Every rule is a host_bridge route; the settings table is only read (no node turns meta_dry_run or anything else).
    const routes = wf.nodes.filter((n) => urlOf(n).startsWith("http://host.docker.internal:8790/")).map((n) => urlOf(n).replace("http://host.docker.internal:8790", ""));
    assert.deepEqual([...new Set(routes)].sort(), ["/files/read-json", "/files/read-sop", "/files/write-json", "/logic/ad-dry-run", "/logic/ad-meta-reply", "/logic/ad-plan", "/logic/ad-step", "/logic/ads-finish"]);
    for (const node of wf.nodes.filter((n) => n.type === "n8n-nodes-base.dataTable")) {
      if (node.parameters.dataTableId.value === "ypqrUvm6vQ2RuXtF") assert.equal(node.parameters.operation, "get", node.name);
      else if (node.parameters.dataTableId.value === "3fue6piiRntYFHx5") assert.ok(["Load sku", "Mark SKU live"].includes(node.name), `${node.name}: only the SKU row is read and set live`);
      else assert.equal(node.parameters.dataTableId.value, "eo7xGuILjX3x10oM", `${node.name} writes outbound_actions only`);
    }
    const codes = wf.nodes.filter((n) => n.type === "n8n-nodes-base.code").map((n) => n.parameters.jsCode).join("\n");
    assert.ok(!/LEAD_GENERATION|optimization_goal|objective/.test(codes), "no Code node chooses an objective");
  });

  it("a dry run reaches no Meta node and no meta_page_post call, and ends in Ads result", async () => {
    const wf = await load("meta_ads");
    assert.deepEqual(targets(wf, "Dry run?"), [["Load outbound (dry)"], ["Post check request"]]);
    assert.equal(nodeOf(wf, "Dry run?").parameters.conditions.conditions[0].leftValue, "={{ $('Ads input').first().json.dry_run === true }}");
    const seen = reach(wf, targets(wf, "Dry run?")[0]);
    assert.ok(seen.has("Write dry run") && seen.has("Ads result") && seen.has("Stop ads") && seen.has("Send ads notice") && seen.has("Track done task"));
    const pagePost = (await load("meta_page_post")).id;
    assert.deepEqual([...seen].filter((name) => isMeta(nodeOf(wf, name)) || nodeOf(wf, name).parameters.workflowId?.value === pagePost), []);
    assert.ok(!seen.has("Ad plan") && !seen.has("Post id request"), "a dry run never reads the post id on Meta");
    // v1 order: the dry records branch sits higher than the finish chain, so Ads result runs last and is what the caller gets.
    assert.deepEqual(targets(wf, "Dry write failed?"), [["Failure info"], ["Dry writes", "Load sku"]]);
    assert.ok(nodeOf(wf, "Dry writes").position[1] < nodeOf(wf, "Load sku").position[1]);
    assert.deepEqual(targets(wf, "Dry write kind"), [["Insert dry record"], ["Update dry record"]]);
    assert.deepEqual(targets(wf, "Steps left?"), [["Load outbound"], ["Load sku"]]);
  });

  it("Ads input takes the task, reads meta_dry_run (anything but false is a dry run) and blocks a task without a post id", async () => {
    const wf = await load("meta_ads");
    const node = nodeOf(wf, "Ads input");
    const settings = [{ key: "meta_dry_run", value: "true" }, { key: "telegram_chat_id", value: "7" }, { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" }];
    const out = run(node, { "When called": { sku: "h0382", fanpage: "SteelMan", run_no: 2, post_id: " 122136280593468083 ", video_file: "video/01.mp4" }, "Load settings": settings })[0].json;
    assert.deepEqual({ ...out, now: "t" }, { sku: "H0382", fanpage: "steelman", run_no: 2, task_id: "H0382-ads-02", post_id: "122136280593468083", video_id: "", video_file: "video/01.mp4", dry_run: true, chat_id: "7", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", now: "t", failed: false });
    // Q2 (Task 11): the video id post_history keeps for a Reel is enough to start; its post id is read later.
    const reel = run(node, { "When called": { sku: "H0382", fanpage: "steelman", run_no: 1, video_id: " 2202886183639873 ", video_file: "video/01.mp4" }, "Load settings": [] })[0].json;
    assert.deepEqual([reel.failed, reel.post_id, reel.video_id], [false, "", "2202886183639873"]);
    const dryOf = (value) => run(node, { "When called": { sku: "H0382", fanpage: "steelman", run_no: 1, post_id: "1" }, "Load settings": [{ key: "meta_dry_run", value }] })[0].json.dry_run;
    assert.deepEqual([dryOf("false"), dryOf(" FALSE "), dryOf("true"), dryOf(""), dryOf(undefined), dryOf("no")], [false, false, true, true, true, true]);
    const noPost = run(node, { "When called": { sku: "H0382", fanpage: "steelman", run_no: 1, video_file: "video/01.mp4" }, "Load settings": [] })[0].json;
    assert.equal(noPost.failed, true);
    assert.equal(noPost.step, "input");
    assert.match(noPost.message_vi, /chưa có ID bài viết hay mã video/);
    assert.match(noPost.action_vi, /không đoán và không chọn bài khác/);
    const noRun = run(node, { "When called": { sku: "H0382", fanpage: "steelman", run_no: 0, post_id: "1" }, "Load settings": [] })[0].json;
    assert.deepEqual([noRun.failed, noRun.task_id], [true, ""]);
    assert.match(noRun.message_vi, /run_no/);
  });

  it("Plan request sends the fanpage entry, the brief values and the settings to /logic/ad-plan; unreadable files stop before Meta", async () => {
    const wf = await load("meta_ads");
    const node = nodeOf(wf, "Plan request");
    const fanpages = JSON.stringify({ steelman: { page_code: "SM", facebook_page_id: "1001", ad_account_id: "2002", pancake_page_id: "x" } });
    const brief = { age_min: { value: 13, source: "ai" }, age_max: { value: 14, source: "ai" }, gender: { value: "female", source: "ai" }, ad_age_min: { value: 25, source: "user" }, ad_gender: { value: "male", source: "user" }, price: { value: 9 } };
    const settings = [{ key: "budget_vnd_default", value: "222222" }, { key: "budget_vnd_cap", value: "300000" }, { key: "age_min_default", value: "18" }, { key: "age_max_default", value: "40" }, { key: "launch_lock", value: "x" }];
    const refs = { "Ads input": ads, "Load settings": settings, "Read fanpages": ok({ text: fanpages }), "Read brief": ok({ content: brief }) };
    assert.deepEqual(run(node, refs)[0].json, {
      failed: false,
      body: {
        sku: "H0382",
        page: { page_code: "SM", facebook_page_id: "1001", ad_account_id: "2002" },
        post_id: "122136280593468083",
        video_file: "video/01.mp4",
        now: ads.now,
        // P6 Task 12: only a dry run plans on post_id DRY_RUN (a post that was only dry-run).
        dry_run: false,
        // INT-3: the ad targeting keys of product_info; the brief age (AI, the product user) never goes; gender only greets.
        brief: { gender: "female", ad_age_min: 25, ad_age_max: null, ad_gender: "male" },
        settings: { age_min_default: "18", age_max_default: "40", budget_vnd_default: "222222", budget_vnd_cap: "300000" },
      },
    });
    const byVideo = run(node, { ...refs, "Ads input": { ...ads, post_id: "", video_id: "2202886183639873" } })[0].json.body;
    assert.deepEqual([byVideo.post_id, byVideo.video_id], [undefined, "2202886183639873"]);
    assert.match(run(node, { ...refs, "Read fanpages": { statusCode: 404 } })[0].json.message_vi, /fanpages\.json/);
    assert.match(run(node, { ...refs, "Read fanpages": ok({ text: "{" }) })[0].json.message_vi, /fanpages\.json/);
    assert.match(run(node, { ...refs, "Ads input": { ...ads, fanpage: "koko" } })[0].json.message_vi, /koko không có/);
    const noBrief = run(node, { ...refs, "Read brief": { statusCode: 404 } })[0].json;
    assert.deepEqual([noBrief.failed, noBrief.step], [true, "plan"]);
    assert.match(noBrief.message_vi, /brief\.json/);
    assert.deepEqual(targets(wf, "Plan request failed?"), [["Failure info"], ["Ad plan"]]);
    assert.deepEqual(targets(wf, "Plan failed?"), [["Failure info"], ["Need post id?"]]);
    assert.equal(nodeOf(wf, "Ad plan").parameters.jsonBody, "={{ JSON.stringify($json.body) }}");
  });

  it("Check plan turns a refused plan (budget cap, post id, page) into a failure at step plan", async () => {
    const wf = await load("meta_ads");
    const node = nodeOf(wf, "Check plan");
    assert.deepEqual(run(node, {}, ok(plan))[0].json, { failed: false, plan });
    const refused = run(node, {}, ok({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING", message_vi: "Chưa có trần.", action_vi: "Đặt trần." } }))[0].json;
    assert.deepEqual(refused, { failed: true, step: "plan", message_vi: "Chưa có trần.", action_vi: "Đặt trần." });
    assert.match(run(node, {}, { statusCode: 502 })[0].json.message_vi, /\/logic\/ad-plan: HTTP 502/);
  });

  it("dry run: one ad-step call per camp step with dry_run true; any answer but dry_run or skip stops; the file and the rows follow host_bridge", async () => {
    const wf = await load("meta_ads");
    const rows = [{ id: 4, idempotency_key: "H0382:steelman:campaign", state: "failed" }, {}];
    const requests = run(nodeOf(wf, "Dry step requests"), { "Ads input": { ...ads, run_no: 2 }, "Check plan": { plan }, "Load outbound (dry)": rows });
    assert.deepEqual(requests.map((r) => [r.json.body.action, r.json.body.name, r.json.body.dry_run, r.json.body.rows.length, r.json.body.run]), [
      ["message_template", "H0382", true, 1, undefined],
      ["campaign", "H0382 | SM | Mess", true, 1, undefined],
      ["adset", "H0382 | SM | 031226 | 01", true, 1, 2],
      ["ad", "H0382 | SM | 031226 | 01", true, 1, 2],
    ]);
    assert.ok(!("found" in requests[0].json.body) && !("run" in requests[0].json.body));
    const answer = (over) => ok({ ok: true, action: "campaign", key: "H0382:steelman:campaign", name: "H0382 | SM | Mess", decision: "dry_run", external_id: "DRY_RUN", row: { id: 4 }, record: { idempotency_key: "H0382:steelman:campaign", state: "done", external_id: "DRY_RUN" }, dry_run: true, ...over });
    const records = run(nodeOf(wf, "Dry records"), { "Plan request": { body: planBody } }, [answer({ action: "message_template", key: "H0382:steelman:message_template", name: "H0382", row: null }), answer({})])[0].json;
    assert.equal(records.failed, false);
    assert.deepEqual(records.steps.map((s) => [s.action, s.decision, s.row_id]), [["message_template", "dry_run", null], ["campaign", "dry_run", 4]]);
    // Task 11: the creative of the file names the template id this dry run gave (DRY_RUN here).
    assert.deepEqual(records.plan_body, { ...planBody, template_id: "DRY_RUN" });
    assert.deepEqual(targets(wf, "Dry failed?"), [["Failure info"], ["Dry template plan"]]);
    assert.equal(nodeOf(wf, "Dry template plan").parameters.jsonBody, "={{ JSON.stringify($json.plan_body) }}");
    assert.equal(urlOf(nodeOf(wf, "Dry template plan")), "http://host.docker.internal:8790/logic/ad-plan");
    assert.deepEqual(run(nodeOf(wf, "Check dry plan"), {}, ok(plan))[0].json, { failed: false, plan });
    assert.deepEqual(run(nodeOf(wf, "Check dry plan"), {}, ok({ ok: false, error: { message_vi: "Trần trống." } }))[0].json.step, "dry_run");
    assert.deepEqual(targets(wf, "Dry plan failed?"), [["Failure info"], ["Dry run file"]]);
    for (const decision of ["create", "lookup", "reuse"]) {
      const stop = run(nodeOf(wf, "Dry records"), { "Plan request": { body: planBody } }, [answer({ decision })])[0].json;
      assert.equal(stop.failed, true, decision);
      assert.match(stop.message_vi, /không gửi gì cho Meta/);
    }
    assert.equal(run(nodeOf(wf, "Dry records"), { "Plan request": { body: planBody } }, [answer({}), { statusCode: 500 }])[0].json.failed, true);
    const expr = nodeOf(wf, "Dry run file").parameters.jsonBody.replace(/^=\{\{ JSON\.stringify\(/, "").replace(/\) \}\}$/, "");
    const sent = new Function("$", `return (${expr});`)(fake({ "Ads input": ads, "Dry records": records, "Check dry plan": { plan } }));
    assert.deepEqual(Object.keys(sent).sort(), ["fanpage", "now", "plan", "run", "sku", "steps"]);
    assert.deepEqual(sent.steps[1], { action: "campaign", key: "H0382:steelman:campaign", decision: "dry_run", name: "H0382 | SM | Mess", external_id: "DRY_RUN" });
    assert.equal(nodeOf(wf, "Write dry run").parameters.url, "http://host.docker.internal:8790/files/write-json");
    assert.ok(!nodeOf(wf, "Write dry run").retryOnFail);
    const writes = run(nodeOf(wf, "Dry writes"), { "Dry records": records });
    assert.deepEqual(writes.map((w) => [w.json.op, w.json.row_id, w.json.state, w.json.external_id]), [["insert", null, "done", "DRY_RUN"], ["update", 4, "done", "DRY_RUN"]]);
    assert.deepEqual(run(nodeOf(wf, "Dry writes"), { "Dry records": { steps: [{ ...records.steps[0], record: null }] } }), [{ json: { op: "none" } }]);
    assert.deepEqual(nodeOf(wf, "Update dry record").parameters.filters.conditions, [{ keyName: "id", condition: "eq", keyValue: "={{ $json.row_id }}" }]);
  });

  it("real run: the same post is checked until host_bridge says go, waits 60 s in memory, or blocks; never another post", async () => {
    const wf = await load("meta_ads");
    assert.deepEqual(run(nodeOf(wf, "Post check request"), { "Check plan": { plan } }), [{ json: { op: "promotable", page_id: "1001", post_id: "1001_122136280593468083" } }]);
    assert.deepEqual(targets(wf, "Post check request"), [["Check post on page"]]);
    assert.deepEqual(targets(wf, "Check post on page"), [["Post check reply"]]);
    assert.deepEqual(targets(wf, "Post check reply"), [["Read post check"]]);
    assert.match(nodeOf(wf, "Read post check").parameters.jsonBody, /op: 'post_check', attempt: \$runIndex \+ 1, stage: \$json\.stage, relay: \$json\.relay/);
    assert.deepEqual(targets(wf, "Post check kind"), [["Button request"], ["Wait for post"], ["Failure info"]]);
    assert.deepEqual(targets(wf, "Wait for post"), [["Post check request"]]);
    assert.equal(nodeOf(wf, "Wait for post").parameters.amount, "={{ $json.wait_seconds }}");
    const result = nodeOf(wf, "Post check result");
    assert.equal(run(result, {}, ok({ ok: true, next: "go", attempt: 1 }))[0].json.kind, "go");
    assert.deepEqual(run(result, {}, ok({ ok: true, next: "wait", attempt: 2, wait_seconds: 60, message_vi: "m" }))[0].json, { failed: false, kind: "wait", wait_seconds: 60, message_vi: "m" });
    const blocked = run(result, {}, ok({ ok: false, error: { code: "ADS_POST_NOT_PROMOTABLE", message_vi: "Bài chưa quảng cáo được.", action_vi: "Mở bài." } }))[0].json;
    assert.deepEqual([blocked.kind, blocked.step, blocked.message_vi], ["failed", "check_post", "Bài chưa quảng cáo được."]);
    const reply = nodeOf(wf, "Post check reply");
    assert.deepEqual(run(reply, {}, { stage: "meta", relay: { statusCode: 200, body: { id: "1" } } }), [{ json: { stage: "meta", relay: { statusCode: 200, body: { id: "1" } } } }]);
    assert.deepEqual(run(reply, {}, {})[0].json.relay.error, { message: "meta_page_post không trả kết quả" });
  });

  it("the step loop: message_template then campaign; host_bridge decides lookup, reuse, create or skip; done ends in Ads result", async () => {
    const wf = await load("meta_ads");
    const state = nodeOf(wf, "Step state");
    assert.deepEqual(run(state, { "Check plan": { plan } }, { kind: "go" })[0].json, { done: false, state: { index: 0, ids: {} }, action: "message_template", name: "H0382", found: null });
    const second = run(state, { "Check plan": { plan } }, { state: { index: 1, ids: { message_template: "55" } } })[0].json;
    assert.deepEqual([second.action, second.name], ["campaign", "H0382 | SM | Mess"]);
    const found = [{ id: "c1", name: "H0382 | SM | Mess", effective_status: "ACTIVE" }];
    assert.deepEqual(run(state, { "Check plan": { plan } }, { next: "done", found, state: { index: 1, ids: {} } })[0].json.found, found);
    const third = run(state, { "Check plan": { plan } }, { state: { index: 2, ids: { campaign: "c1" } } })[0].json;
    assert.deepEqual([third.action, third.name], ["adset", "H0382 | SM | 031226 | 01"]);
    assert.deepEqual(run(state, { "Check plan": { plan } }, { state: { index: 3, ids: {} } })[0].json.action, "ad");
    assert.deepEqual(run(state, { "Check plan": { plan } }, { state: { index: 4, ids: { campaign: "c1" } } })[0].json, { done: true, state: { index: 4, ids: { campaign: "c1" } } });

    const request = run(nodeOf(wf, "Step request"), { "Ads input": ads, "Step state": { action: "campaign", name: "H0382 | SM | Mess", found }, "Load outbound": [{ id: 1, idempotency_key: "k" }, {}] })[0].json;
    assert.deepEqual(request, { sku: "H0382", fanpage: "steelman", action: "campaign", name: "H0382 | SM | Mess", rows: [{ id: 1, idempotency_key: "k" }], dry_run: false, found });
    for (const action of ["adset", "ad"]) {
      const perRun = run(nodeOf(wf, "Step request"), { "Ads input": { ...ads, run_no: 3 }, "Step state": { action, name: "H0382 | SM | 031226 | 01", found: null }, "Load outbound": [] })[0].json;
      assert.equal(perRun.run, 3, action);
    }

    const check = nodeOf(wf, "Check step");
    const step = { action: "campaign", found: null };
    const answer = (over) => ok({ ok: true, action: "campaign", key: "H0382:steelman:campaign", name: "H0382 | SM | Mess", external_id: null, row: null, record: null, dry_run: false, message_vi: "m", ...over });
    assert.equal(run(check, { "Step state": step }, answer({ decision: "lookup" }))[0].json.route, "lookup");
    const reuse = run(check, { "Step state": step }, answer({ decision: "reuse", external_id: "c1", row: { id: 9 }, record: { idempotency_key: "H0382:steelman:campaign", state: "done", external_id: "c1" } }))[0].json;
    assert.deepEqual([reuse.route, reuse.row_id, reuse.record.state, reuse.record.external_id], ["record", 9, "done", "c1"]);
    const create = run(check, { "Step state": step }, answer({ decision: "create", record: { idempotency_key: "H0382:steelman:campaign", state: "started", external_id: "" } }))[0].json;
    assert.deepEqual([create.route, create.row_id, create.record.state], ["create", null, "started"]);
    assert.equal(run(check, { "Step state": step }, answer({ decision: "skip", external_id: "c1" }))[0].json.route, "next");
    assert.equal(run(check, { "Step state": step }, answer({ decision: "skip", external_id: "c1", record: { state: "done" } }))[0].json.route, "record");
    for (const odd of [answer({ decision: "dry_run" }), answer({ decision: "create", dry_run: true }), ok({ ok: false, error: { message_vi: "Hai camp cùng tên.", action_vi: "Giữ một." } }), { statusCode: 500 }]) {
      const out = run(check, { "Step state": step }, odd)[0].json;
      assert.deepEqual([out.route, out.failed, out.step], ["failed", true, "campaign"]);
    }
    assert.equal(run(check, { "Step state": { action: "campaign", found } }, answer({ decision: "lookup" }))[0].json.route, "failed", "no second lookup once the list was read");
    assert.deepEqual(targets(wf, "Step kind"), [["Lookup request"], ["Record exists?"], ["Started row exists?"], ["Step done"], ["Failure info"]]);
    assert.deepEqual(targets(wf, "Record exists?"), [["Update record"], ["Insert record"]]);
    assert.deepEqual(targets(wf, "Started row exists?"), [["Update started"], ["Insert started"]]);
    assert.deepEqual(targets(wf, "Insert started"), [["Create request"]]);
    assert.deepEqual(targets(wf, "Update started"), [["Create request"]]);
    assert.deepEqual(targets(wf, "Create failed?"), [["Failure info"], ["Mark created"]]);
    assert.deepEqual(nodeOf(wf, "Mark created").parameters.filters.conditions, [{ keyName: "idempotency_key", condition: "eq", keyValue: "={{ $('Check step').first().json.key }}" }, { keyName: "state", condition: "eq", keyValue: "started" }]);
    assert.deepEqual(nodeOf(wf, "Mark created").parameters.columns.value, { state: "done", external_id: "={{ $('Create result').first().json.external_id }}", updated_at: "={{ new Date().toISOString() }}" });

    const done = nodeOf(wf, "Step done");
    const stateRef = { state: { index: 1, ids: { message_template: "55" } } };
    assert.deepEqual(run(done, { "Check step": { route: "create", action: "campaign" }, "Step state": stateRef, "Create result": { external_id: "c9" } })[0].json, { state: { index: 2, ids: { message_template: "55", campaign: "c9" } } });
    assert.deepEqual(run(done, { "Check step": { route: "record", action: "campaign", external_id: "c1" }, "Step state": stateRef })[0].json.state.ids.campaign, "c1");
    assert.deepEqual(targets(wf, "Step done"), [["Step state"]]);
  });

  it("lookup reads every page: welcome flows through meta_page_post, camps with archived and deleted ones; the paging links never go on", async () => {
    const wf = await load("meta_ads");
    const lookup = nodeOf(wf, "Lookup request");
    const template = run(lookup, { "Step state": { action: "message_template" }, "Check plan": { plan } }, { route: "lookup" })[0].json;
    assert.deepEqual(template, { action: "message_template", after: null, found_before: [], page_before: 0, op: "welcome_flows", page_id: "1001" });
    const camp = run(lookup, { "Step state": { action: "campaign" }, "Check plan": { plan } }, { next: "more", after: "QVFI", page: 1, found: [{ id: "c1" }] })[0].json;
    assert.equal(camp.ad_account, "act_2002");
    assert.deepEqual([camp.found_before, camp.page_before, camp.after], [[{ id: "c1" }], 1, "QVFI"]);
    const query = new URLSearchParams(camp.query);
    assert.equal(query.get("fields"), "id,name,effective_status");
    assert.equal(query.get("limit"), "100");
    assert.equal(query.get("after"), "QVFI");
    const statuses = JSON.parse(query.get("effective_status"));
    assert.ok(statuses.includes("ARCHIVED") && statuses.includes("ACTIVE") && statuses.includes("PAUSED"));
    // Meta refuses DELETED on this edge (real run 2026-12-10: #100/1815001 "Không thể yêu cầu các đối tượng đã xóa").
    assert.ok(!statuses.includes("DELETED"));
    assert.deepEqual(targets(wf, "Lookup target"), [["Templates on page"], ["List campaigns"], ["List adsets"], ["List ads"], ["Failure info"]]);
    assert.equal(nodeOf(wf, "List campaigns").parameters.url, `=${GRAPH}{{ $json.ad_account }}/campaigns?{{ $json.query }}`);
    assert.deepEqual(targets(wf, "Templates reply"), [["Read lookup"]]);
    assert.deepEqual(targets(wf, "Campaigns reply"), [["Read lookup"]]);
    assert.match(nodeOf(wf, "Read lookup").parameters.jsonBody, /op: 'list', action: \$\('Lookup request'\)\.first\(\)\.json\.action, page: \$\('Lookup request'\)\.first\(\)\.json\.page_before, found: \$\('Lookup request'\)\.first\(\)\.json\.found_before/);
    assert.deepEqual(targets(wf, "Lookup kind"), [["Lookup request"], ["Step state"], ["Failure info"]]);
    const result = nodeOf(wf, "Lookup result");
    const more = run(result, { "Step state": { action: "campaign", state: { index: 1, ids: {} } } }, ok({ ok: true, next: "more", after: "Q", page: 1, found: [{ id: "c1" }] }))[0].json;
    assert.deepEqual(more, { failed: false, next: "more", after: "Q", page: 1, found: [{ id: "c1" }], state: { index: 1, ids: {} } });
    const failed = run(result, { "Step state": { action: "campaign" } }, ok({ ok: false, error: { message_vi: "Không đọc được." } }))[0].json;
    assert.deepEqual([failed.next, failed.step], ["failed", "campaign"]);

    const reply = nodeOf(wf, "Campaigns reply");
    const page = {
      statusCode: 200,
      headers: { authorization: `Bearer ${TOKEN}` },
      body: { data: [{ id: "c1", name: "H0382 | SM | Mess", effective_status: "ARCHIVED", objective: "x" }], paging: { cursors: { before: "B", after: "QVFI" }, next: `${GRAPH}act_2002/campaigns?access_token=${TOKEN}&after=QVFI` } },
    };
    assert.deepEqual(run(reply, {}, page)[0].json, { stage: "meta", relay: { statusCode: 200, body: { data: [{ id: "c1", name: "H0382 | SM | Mess", effective_status: "ARCHIVED" }], paging: { after: "QVFI", has_next: true } } } });
    const broken = run(reply, {}, { error: { message: `connect ETIMEDOUT (Bearer ${TOKEN})`, options: { headers: { Authorization: `Bearer ${TOKEN}` } } } })[0].json;
    assert.ok(!JSON.stringify(broken).includes(TOKEN));
    assert.deepEqual(broken.relay, { statusCode: null, body: null, error: { message: "connect ETIMEDOUT (Bearer [hidden])" } });
    const refused = run(reply, {}, { statusCode: 400, body: { error: { code: 100, error_subcode: 33, type: "OAuthException", message: "Bad", fbtrace_id: "x" } } })[0].json;
    assert.deepEqual(refused.relay.body, { error: { code: 100, error_subcode: 33, type: "OAuthException", message: "Bad" } });
    assert.deepEqual(run(nodeOf(wf, "Campaign create reply"), {}, ok({ id: "120200" }))[0].json.relay.body, { id: "120200" });
  });

  it("create: the body comes from /logic/ad-plan; the template goes through meta_page_post, the camp to /act_<id>/campaigns", async () => {
    const wf = await load("meta_ads");
    const create = nodeOf(wf, "Create request");
    const stateRef = { state: { index: 0, ids: {} } };
    assert.deepEqual(run(create, { "Check step": { action: "message_template" }, "Check plan": { plan }, "Step state": stateRef })[0].json, { action: "message_template", op: "welcome_flow_create", page_id: "1001", template: plan.message_template });
    assert.deepEqual(run(create, { "Check step": { action: "campaign" }, "Check plan": { plan }, "Step state": stateRef })[0].json, { action: "campaign", ad_account: "act_2002", body: plan.campaign });
    assert.deepEqual(targets(wf, "Create target"), [["Create template on page"], ["Create campaign"], ["Create adset"], ["Creative plan"], ["Failure info"]]);
    assert.deepEqual(targets(wf, "Template create reply"), [["Read create"]]);
    assert.deepEqual(targets(wf, "Campaign create reply"), [["Read create"]]);
    const result = nodeOf(wf, "Create result");
    assert.deepEqual(run(result, { "Check step": { action: "campaign" } }, ok({ ok: true, external_id: "c9" }))[0].json, { failed: false, external_id: "c9" });
    const unclear = run(result, { "Check step": { action: "campaign" } }, ok({ ok: false, error: { code: "ADS_CREATE_UNCLEAR", message_vi: "Không rõ.", action_vi: "/retry tra tên." } }))[0].json;
    assert.deepEqual(unclear, { failed: true, step: "campaign", message_vi: "Không rõ.", action_vi: "/retry tra tên." });
  });

  it("button: the post gets its Gửi tin nhắn button before any camp step, and a failure stops the ads task", async () => {
    const wf = await load("meta_ads");
    const request = nodeOf(wf, "Button request");
    const plan = { page_id: 1001, post_lookup: { video_id: "2202886183639873" } };
    assert.deepEqual(run(request, { "Check plan": { plan } }), [{ json: { op: "video_cta", page_id: "1001", video_id: "2202886183639873" } }]);
    assert.deepEqual(run(request, { "Check plan": { plan: { page_id: 1001, post_lookup: null } } }), [{ json: { button_skip: true } }]);
    const result = nodeOf(wf, "Button result");
    assert.deepEqual(run(result, {}, { stage: "meta", relay: { statusCode: 200, body: { success: true } } }), [{ json: { failed: false } }]);
    const bad = run(result, {}, { stage: "meta", relay: { statusCode: 400, body: { error: { code: 100, message: "x" } } } })[0].json;
    assert.deepEqual([bad.failed, bad.step], [true, "button"]);
    assert.match(bad.message_vi, /#100/);
    assert.equal(run(result, {}, { stage: "meta", relay: { statusCode: 200, body: { success: false } } })[0].json.failed, true);
    assert.equal(run(result, {}, { stage: "meta", relay: { statusCode: null, body: null, error: { message: "đứt mạng" } } })[0].json.failed, true);
    assert.deepEqual(targets(wf, "Button request"), [["Button needed?"]]);
    assert.deepEqual(targets(wf, "Button needed?"), [["Set post button"], ["Step state"]]);
    assert.deepEqual(targets(wf, "Set post button"), [["Button result"]]);
    assert.deepEqual(targets(wf, "Button result"), [["Button failed?"]]);
    assert.deepEqual(targets(wf, "Button failed?"), [["Failure info"], ["Step state"]]);
    const pagePost = (await load("meta_page_post")).id;
    const sub = nodeOf(wf, "Set post button");
    assert.equal(sub.parameters.workflowId.value, pagePost);
    assert.equal(sub.onError, "continueRegularOutput");
  });

  it("any failure blocks task ads NN at its step through task_track, then stops with the tags error_handler reads", async () => {
    const wf = await load("meta_ads");
    const into = Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t.node === "Failure info")).map(([name]) => name).sort();
    assert.deepEqual(into, [
      "Button failed?",
      "Create failed?",
      "Create target",
      "Creative failed?",
      "Creative plan failed?",
      "Dry failed?",
      "Dry file failed?",
      "Dry plan failed?",
      "Dry write failed?",
      "Finish failed?",
      "Input failed?",
      "Lookup kind",
      "Lookup target",
      "Plan failed?",
      "Plan request failed?",
      "Post check kind",
      "Post id failed?",
      "Step kind",
    ]);
    const info = run(nodeOf(wf, "Failure info"), { "Ads input": ads }, { failed: true, step: "campaign", message_vi: "Meta từ chối tạo camp.", action_vi: "Sửa rồi /retry." })[0].json;
    assert.deepEqual(info, { sku: "H0382", run_no: 1, task_id: "H0382-ads-01", step: "campaign", message_vi: "Meta từ chối tạo camp.", action_vi: "Sửa rồi /retry." });
    assert.deepEqual(targets(wf, "Failure info"), [["Has task?"]]);
    assert.deepEqual(targets(wf, "Has task?"), [["Blocked task change"], ["Stop ads"]]);
    assert.deepEqual(targets(wf, "Blocked task change"), [["Track blocked task"]]);
    assert.deepEqual(targets(wf, "Track blocked task"), [["Stop ads"]]);
    assert.deepEqual(run(nodeOf(wf, "Blocked task change"), { "Failure info": info })[0].json, { sku: "H0382", changes: [{ type: "ads", run_no: 1, status: "blocked", step: "campaign", last_error: "Meta từ chối tạo camp. Sửa rồi /retry." }] });
    assert.throws(() => run(nodeOf(wf, "Stop ads"), { "Failure info": info }), (error) => error.message === "[sku=H0382] [task=H0382-ads-01] Meta từ chối tạo camp. Sửa rồi /retry.");
    assert.throws(() => run(nodeOf(wf, "Stop ads"), { "Failure info": { ...info, task_id: "" } }), (error) => error.message === "Meta từ chối tạo camp. Sửa rồi /retry.", "no tag: the SKU row is never blocked");
    // error_handler blocks the ads task named by the tag, never the SKU.
    assert.match(nodeOf(await load("error_handler"), "Build alert").parameters.jsCode, /\(images\|write\|post\|ads\)/);
  });

  it("Ads result gives the caller the names, the ids of every step, the dry-run file, the SKU status and the notice", async () => {
    const wf = await load("meta_ads");
    const node = nodeOf(wf, "Ads result");
    const ids = { message_template: "55", campaign: "c9", adset: "s1", ad: "a1" };
    const finish = { sku_status: "live", notice_vi: "✅ Đã tạo quảng cáo" };
    const real = run(node, { "Ads input": ads, "Check plan": { plan }, "Finish request": { ids, dry_run_path: null }, "Check finish": finish }, {})[0].json;
    assert.deepEqual(real, { ok: true, sku: "H0382", fanpage: "steelman", run_no: 1, task_id: "H0382-ads-01", dry_run: false, names: plan.names, budget_vnd: 222222, ad_account: "act_2002", page_id: "1001", object_story_id: "1001_122136280593468083", ids, dry_run_path: null, sku_status: "live", notice_vi: "✅ Đã tạo quảng cáo" });
    const dryIds = { message_template: "DRY_RUN", campaign: "DRY_RUN", adset: "DRY_RUN", ad: "DRY_RUN" };
    const dry = run(node, { "Ads input": { ...ads, dry_run: true }, "Check plan": { plan }, "Finish request": { ids: dryIds, dry_run_path: "04_launch/dry_run_x_ads_01.json" }, "Check finish": { ...finish, sku_status: "launching" } }, {})[0].json;
    assert.deepEqual([dry.dry_run, dry.ids, dry.dry_run_path, dry.sku_status], [true, dryIds, "04_launch/dry_run_x_ads_01.json", "launching"]);
    assert.deepEqual(targets(wf, "Send ads notice"), [["Ads result"]]);
    assert.deepEqual(targets(wf, "Ads result"), []);
  });
});

describe("meta_ads: ad set, creative and ad, post id of a video, task done and SKU live (ADS-1, P6 Task 11)", () => {
  const GRAPH = "https://graph.facebook.com/v27.0/";
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const input = (items) => {
    const list = Array.isArray(items) ? items : [items];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const run = (node, refs, items = {}) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(items));
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const urlOf = (node) => String(node.parameters.url ?? "");
  const isMeta = (node) => node.type === "n8n-nodes-base.httpRequest" && urlOf(node).includes("graph.facebook.com");
  const ok = (body) => ({ statusCode: 200, body });
  const expr = (node) => node.parameters.conditions.conditions[0].leftValue.replace(/^=\{\{ /, "").replace(/ \}\}$/, "");
  const ads = { sku: "H0382", fanpage: "steelman", run_no: 1, task_id: "H0382-ads-01", post_id: "", video_id: "2202886183639873", video_file: "video/01.mp4", dry_run: false, chat_id: "7", sku_pattern: "", now: "2026-12-03T03:00:00.000Z", failed: false };
  const names = { campaign: "H0382 | SM | Mess", adset: "H0382 | SM | 031226 | 01", ad: "H0382 | SM | 031226 | 01", message_template: "H0382" };
  const plan = {
    ok: true,
    ad_account: "act_2002",
    page_id: "1001",
    names,
    budget_vnd: 222222,
    campaign: { name: names.campaign },
    adset: { name: names.adset, status: "ACTIVE", daily_budget: 222222, targeting: { age_min: 18 } },
    creative: { name: names.ad, object_story_id: "1001_122136280593468083", page_welcome_message: "{\"template_id\":\"55\"}" },
    ad: { name: names.ad, status: "ACTIVE" },
    message_template: { name: "H0382" },
    post_lookup: null,
  };
  const planBody = { sku: "H0382", page: { page_code: "SM", facebook_page_id: "1001", ad_account_id: "2002" }, video_id: "2202886183639873", video_file: "video/01.mp4", now: ads.now, brief: {}, settings: {} };
  const reach = (wf, from, skip = () => false) => {
    const seen = new Set();
    const queue = [...from];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      (wf.connections[name]?.main ?? []).forEach((out, index) => {
        if (!skip(name, index)) queue.push(...out.map((t) => t.node));
      });
    }
    return seen;
  };

  it("an empty or exceeded budget cap stops at the plan: no Meta node and no meta_page_post call can run before it", async () => {
    const wf = await load("meta_ads");
    const pagePost = (await load("meta_page_post")).id;
    // Cut the way on from Plan failed? (false = the plan passed): nothing that talks to Meta is reachable without it.
    const seen = reach(wf, ["When called"], (name, index) => name === "Plan failed?" && index === 1);
    assert.ok(seen.has("Ad plan") && seen.has("Stop ads"));
    assert.deepEqual([...seen].filter((name) => isMeta(nodeOf(wf, name)) || nodeOf(wf, name).parameters.workflowId?.value === pagePost), []);
    // host_bridge's refusal (checkBudget inside /logic/ad-plan) becomes a failure at step plan.
    const refused = run(nodeOf(wf, "Check plan"), {}, ok({ ok: false, error: { code: "ADS_BUDGET_OVER_CAP", message_vi: "Ngân sách 222.222 ₫ mỗi ngày vượt trần 100.000 ₫.", action_vi: "Giảm budget_vnd_default." } }))[0].json;
    assert.deepEqual(refused, { failed: true, step: "plan", message_vi: "Ngân sách 222.222 ₫ mỗi ngày vượt trần 100.000 ₫.", action_vi: "Giảm budget_vnd_default." });
    assert.deepEqual(targets(wf, "Plan failed?"), [["Failure info"], ["Need post id?"]]);
    // The creative plan (with the template id) is checked again, and its refusal stops before the creative.
    const creative = run(nodeOf(wf, "Creative request"), { "Check step": { action: "ad", name: names.ad } }, ok({ ok: false, error: { code: "ADS_BUDGET_CAP_MISSING", message_vi: "Chưa có trần.", action_vi: "Đặt trần." } }))[0].json;
    assert.deepEqual([creative.failed, creative.step], [true, "ad"]);
    assert.deepEqual(targets(wf, "Creative plan failed?"), [["Failure info"], ["Create creative"]]);
  });

  it("Q2: a real run with only the video id reads its post id through meta_page_post, then plans again with it; a dry run never does", async () => {
    const wf = await load("meta_ads");
    const need = (dry_run, post_lookup) => new Function("$", "$json", `return (${expr(nodeOf(wf, "Need post id?"))});`)(fake({ "Ads input": { dry_run } }), { plan: { ...plan, post_lookup } });
    assert.deepEqual([need(false, { video_id: "220" }), need(false, null), need(true, { video_id: "220" })], [true, false, false]);
    assert.deepEqual(targets(wf, "Need post id?"), [["Post id request"], ["Dry run?"]]);
    const lookupPlan = { ...plan, creative: { ...plan.creative, object_story_id: null }, post_lookup: { video_id: "2202886183639873" } };
    assert.deepEqual(run(nodeOf(wf, "Post id request"), { "Check plan": { plan: lookupPlan } }), [{ json: { op: "video_post", page_id: "1001", video_id: "2202886183639873" } }]);
    assert.equal(nodeOf(wf, "Find post id on page").parameters.workflowId.value, (await load("meta_page_post")).id);
    assert.deepEqual(targets(wf, "Post id request"), [["Find post id on page"]]);
    assert.deepEqual(targets(wf, "Find post id on page"), [["Post id reply"]]);
    assert.deepEqual(targets(wf, "Post id reply"), [["Read post id"]]);
    assert.equal(
      nodeOf(wf, "Read post id").parameters.jsonBody,
      "={{ JSON.stringify({ op: 'post_id', page_id: $('Post id request').first().json.page_id, video_id: $('Post id request').first().json.video_id, stage: $json.stage, relay: $json.relay }) }}",
    );
    const result = nodeOf(wf, "Post id result");
    const found = run(result, { "Plan request": { body: planBody } }, ok({ ok: true, op: "post_id", post_id: "1001_122136280593468083", source: "post_id" }))[0].json;
    assert.equal(found.failed, false);
    assert.deepEqual(found.body, { ...Object.fromEntries(Object.entries(planBody).filter(([key]) => key !== "video_id")), post_id: "1001_122136280593468083" });
    const missing = run(result, { "Plan request": { body: planBody } }, ok({ ok: false, error: { code: "ADS_POST_ID_NOT_FOUND", message_vi: "Meta không cho biết ID bài.", action_vi: "Không đoán." } }))[0].json;
    assert.deepEqual(missing, { failed: true, step: "post_id", message_vi: "Meta không cho biết ID bài.", action_vi: "Không đoán." });
    assert.equal(run(result, { "Plan request": { body: planBody } }, { statusCode: 500 })[0].json.step, "post_id");
    // Found: back to Ad plan with the post id (the second plan has no lookup, so Need post id? goes on to Dry run?).
    assert.deepEqual(targets(wf, "Post id failed?"), [["Failure info"], ["Ad plan"]]);
    assert.equal(nodeOf(wf, "Ad plan").parameters.jsonBody, "={{ JSON.stringify($json.body) }}");
  });

  it("the ad set is created in this run's camp; the ad set and ad lookups read under their parent, every page", async () => {
    const wf = await load("meta_ads");
    const create = nodeOf(wf, "Create request");
    const ids = { message_template: "55", campaign: "120200", adset: "120300" };
    const adset = run(create, { "Check step": { action: "adset" }, "Check plan": { plan }, "Step state": { state: { index: 2, ids } } })[0].json;
    assert.deepEqual(adset, { action: "adset", ad_account: "act_2002", body: { ...plan.adset, campaign_id: "120200" } });
    const noCamp = run(create, { "Check step": { action: "adset" }, "Check plan": { plan }, "Step state": { state: { index: 2, ids: { campaign: "DRY_RUN" } } } })[0].json;
    assert.deepEqual([noCamp.action, noCamp.failed, noCamp.step], ["failed", true, "adset"]);
    assert.deepEqual(targets(wf, "Create adset"), [["Adset create reply"]]);
    assert.deepEqual(targets(wf, "Adset create reply"), [["Read create"]]);
    const lookup = nodeOf(wf, "Lookup request");
    const adsetLookup = run(lookup, { "Step state": { action: "adset", state: { index: 2, ids } }, "Check plan": { plan } }, { route: "lookup" })[0].json;
    assert.deepEqual(adsetLookup, { action: "adset", after: null, found_before: [], page_before: 0, parent_id: "120200", query: "fields=id,name,effective_status&limit=100" });
    const adLookup = run(lookup, { "Step state": { action: "ad", state: { index: 3, ids } }, "Check plan": { plan } }, { next: "more", after: "QVFI", page: 1, found: [{ id: "x" }] })[0].json;
    assert.deepEqual([adLookup.parent_id, adLookup.query, adLookup.page_before], ["120300", "fields=id,name,effective_status&limit=100&after=QVFI", 1]);
    const noParent = run(lookup, { "Step state": { action: "ad", state: { index: 3, ids: {} } }, "Check plan": { plan } }, { route: "lookup" })[0].json;
    assert.deepEqual([noParent.action, noParent.failed, noParent.step], ["failed", true, "ad"]);
    assert.equal(urlOf(nodeOf(wf, "List adsets")), `=${GRAPH}{{ $json.parent_id }}/adsets?{{ $json.query }}`);
    assert.equal(urlOf(nodeOf(wf, "List ads")), `=${GRAPH}{{ $json.parent_id }}/ads?{{ $json.query }}`);
    assert.deepEqual(targets(wf, "Adsets reply"), [["Read lookup"]]);
    assert.deepEqual(targets(wf, "Ads reply"), [["Read lookup"]]);
    assert.equal(nodeOf(wf, "Adsets reply").parameters.jsCode, nodeOf(wf, "Campaigns reply").parameters.jsCode, "the same cut-down reply (no paging link, no token)");
  });

  it("the ad: plan again with the template id, the creative from the post (C6, C7), then the ad in this run's ad set (C8); the creative has no row of its own", async () => {
    const wf = await load("meta_ads");
    const ids = { message_template: "55", campaign: "120200", adset: "120300" };
    const ad = run(nodeOf(wf, "Create request"), { "Check step": { action: "ad" }, "Check plan": { plan }, "Step state": { state: { index: 3, ids } }, "Plan request": { body: planBody } })[0].json;
    assert.equal(ad.action, "ad");
    assert.equal("video_id" in ad.body, false);
    assert.deepEqual(ad.body, { ...Object.fromEntries(Object.entries(planBody).filter(([key]) => key !== "video_id")), post_id: "1001_122136280593468083", template_id: "55" });
    const noTemplate = run(nodeOf(wf, "Create request"), { "Check step": { action: "ad" }, "Check plan": { plan }, "Step state": { state: { index: 3, ids: { adset: "1" } } }, "Plan request": { body: planBody } })[0].json;
    assert.deepEqual([noTemplate.action, noTemplate.step], ["failed", "ad"]);
    assert.match(noTemplate.message_vi, /message_template/);
    assert.equal(nodeOf(wf, "Creative plan").parameters.jsonBody, "={{ JSON.stringify($json.body) }}");
    assert.equal(urlOf(nodeOf(wf, "Creative plan")), "http://host.docker.internal:8790/logic/ad-plan");
    const creative = nodeOf(wf, "Creative request");
    assert.deepEqual(run(creative, { "Check step": { action: "ad", name: names.ad } }, ok(plan))[0].json, { failed: false, ad_account: "act_2002", body: plan.creative, ad: plan.ad });
    for (const odd of [{ ...plan, names: { ...names, ad: "other" } }, { ...plan, creative: { ...plan.creative, object_story_id: null } }]) {
      const out = run(creative, { "Check step": { action: "ad", name: names.ad } }, ok(odd))[0].json;
      assert.deepEqual([out.failed, out.step], [true, "ad"]);
    }
    assert.deepEqual(targets(wf, "Create creative"), [["Creative create reply"]]);
    assert.deepEqual(targets(wf, "Creative create reply"), [["Read creative"]]);
    assert.equal(nodeOf(wf, "Read creative").parameters.jsonBody, "={{ JSON.stringify({ op: 'create', action: 'creative', stage: $json.stage, relay: $json.relay }) }}");
    const result = nodeOf(wf, "Creative result");
    assert.deepEqual(run(result, {}, ok({ ok: true, op: "create", external_id: "777" }))[0].json, { failed: false, creative_id: "777" });
    const refused = run(result, {}, ok({ ok: false, error: { code: "ADS_CREATE_REFUSED", message_vi: "Meta từ chối.", action_vi: "Sửa." } }))[0].json;
    assert.deepEqual(refused, { failed: true, step: "ad", message_vi: "Meta từ chối.", action_vi: "Sửa." });
    assert.deepEqual(targets(wf, "Creative failed?"), [["Failure info"], ["Ad request"]]);
    const adRequest = run(nodeOf(wf, "Ad request"), { "Creative request": { ad_account: "act_2002", ad: plan.ad }, "Step state": { state: { index: 3, ids } }, "Creative result": { creative_id: "777" } })[0].json;
    assert.deepEqual(adRequest, { action: "ad", ad_account: "act_2002", body: { name: names.ad, status: "ACTIVE", adset_id: "120300", creative: { creative_id: "777" } } });
    assert.deepEqual(targets(wf, "Ad request"), [["Create ad"]]);
    assert.deepEqual(targets(wf, "Create ad"), [["Ad create reply"]]);
    // The ad's own reply goes through Read create: the `ad` row (started before the creative) gets done + the ad id.
    assert.deepEqual(targets(wf, "Ad create reply"), [["Read create"]]);
    const done = run(nodeOf(wf, "Step done"), { "Check step": { route: "create", action: "ad" }, "Step state": { state: { index: 3, ids } }, "Create result": { external_id: "120400" } })[0].json;
    assert.deepEqual(done, { state: { index: 4, ids: { ...ids, ad: "120400" } } });
    // The creative is reached only after the ad row is written started (Started row exists? → Update/Insert started → Create request).
    const beforeCreative = reach(wf, ["Step kind"], (name, index) => name === "Step kind" && index !== 2);
    assert.ok(beforeCreative.has("Insert started") && beforeCreative.has("Create creative"));
    assert.deepEqual(targets(wf, "Insert started"), [["Create request"]]);
  });

  it("the end: ads-finish decides; task ads done through task_track, SKU live filtered by the status read, then the Telegram notice", async () => {
    const wf = await load("meta_ads");
    const plan2 = { ...plan };
    const request = nodeOf(wf, "Finish request");
    const ids = { message_template: "55", campaign: "120200", adset: "120300", ad: "120400" };
    const skuRows = [{ sku: "H0382", status: "launching", launched_at: null }];
    const real = run(request, { "Ads input": ads, "Check plan": { plan: plan2 }, "Load sku": skuRows, "Step state": { done: true, state: { index: 4, ids } } })[0].json;
    assert.deepEqual(real.ids, ids);
    assert.equal(real.dry_run_path, null);
    assert.deepEqual({ ...real.body, now: "t" }, { sku: "H0382", fanpage: "steelman", run: 1, dry_run: false, now: "t", names, budget_vnd: 222222, ids, sku_row: { status: "launching", launched_at: null } });
    const steps = ["message_template", "campaign", "adset", "ad"].map((action) => ({ action, external_id: "DRY_RUN" }));
    const dry = run(request, { "Ads input": { ...ads, dry_run: true }, "Check plan": { plan: plan2 }, "Load sku": [{}], "Dry records": { steps }, "Dry written": { dry_run_path: "04_launch/d.json" } })[0].json;
    assert.deepEqual([dry.body.dry_run, dry.body.dry_run_path, dry.body.sku_row, dry.ids.ad], [true, "04_launch/d.json", null, "DRY_RUN"]);
    const when = run(request, { "Ads input": ads, "Check plan": { plan: plan2 }, "Load sku": [{ sku: "H0382", status: "live", launched_at: "2026-12-01T00:05:00+07:00" }], "Step state": { state: { ids } } })[0].json;
    assert.equal(when.body.sku_row.launched_at, "2026-11-30T17:05:00.000Z");
    assert.equal(nodeOf(wf, "Load sku").parameters.dataTableId.value, "3fue6piiRntYFHx5");
    assert.deepEqual(nodeOf(wf, "Load sku").parameters.filters.conditions, [{ keyName: "sku", condition: "eq", keyValue: "={{ $('Ads input').first().json.sku }}" }]);
    assert.equal(urlOf(nodeOf(wf, "Ads finish")), "http://host.docker.internal:8790/logic/ads-finish");

    const check = nodeOf(wf, "Check finish");
    const answer = { ok: true, task_change: { type: "ads", run_no: 1, status: "done", step: "ad", last_error: "" }, update_sku: true, sku_status_before: "launching", sku_status: "live", launched_at: "2026-12-03T10:00:00+07:00", notice_vi: "✅ Đã tạo quảng cáo" };
    const checked = run(check, {}, ok(answer))[0].json;
    assert.deepEqual(checked, { failed: false, ...Object.fromEntries(Object.entries(answer).filter(([key]) => key !== "ok")) });
    const refused = run(check, {}, ok({ ok: false, error: { code: "ADS_FINISH_IDS_MISSING", message_vi: "Thiếu mã.", action_vi: "/retry" } }))[0].json;
    assert.deepEqual([refused.failed, refused.step], [true, "finish"]);
    assert.deepEqual(targets(wf, "Finish failed?"), [["Failure info"], ["Done task change"]]);
    assert.deepEqual(run(nodeOf(wf, "Done task change"), { "Ads input": ads, "Check finish": checked })[0].json, { sku: "H0382", changes: [answer.task_change] });
    const track = nodeOf(wf, "Track done task");
    assert.equal(track.parameters.workflowId.value, (await load("task_track")).id);
    assert.equal(track.alwaysOutputData, true);
    assert.equal(track.onError, "continueRegularOutput");
    assert.deepEqual(targets(wf, "Track done task"), [["Update SKU?"]]);
    const update = (value) => new Function("$", `return (${expr(nodeOf(wf, "Update SKU?"))});`)(fake({ "Check finish": { update_sku: value } }));
    assert.deepEqual([update(true), update(false), update(undefined)], [true, false, false]);
    assert.deepEqual(targets(wf, "Update SKU?"), [["Mark SKU live"], ["Send ads notice"]]);
    assert.deepEqual(targets(wf, "Mark SKU live"), [["Send ads notice"]]);
    const live = nodeOf(wf, "Mark SKU live");
    assert.equal(live.parameters.operation, "update");
    assert.deepEqual(live.parameters.filters.conditions, [
      { keyName: "sku", condition: "eq", keyValue: "={{ $('Ads input').first().json.sku }}" },
      { keyName: "status", condition: "eq", keyValue: "={{ $('Check finish').first().json.sku_status_before }}" },
    ]);
    assert.deepEqual(live.parameters.columns.value, { status: "={{ $('Check finish').first().json.sku_status }}", launched_at: "={{ $('Check finish').first().json.launched_at }}" });
    const notice = nodeOf(wf, "Send ads notice");
    assert.equal(notice.type, "n8n-nodes-base.telegram");
    assert.equal(notice.credentials?.telegramApi?.name, "telegram_bot");
    assert.equal(notice.parameters.chatId, "={{ $('Ads input').first().json.chat_id }}");
    assert.equal(notice.parameters.text, "={{ $('Check finish').first().json.notice_vi }}");
    assert.equal(notice.parameters.additionalFields.parse_mode, undefined, "plain text: names hold |");
    assert.equal(notice.onError, "continueRegularOutput");
    // Both branches end in the same finish chain; a real run reaches it only when every step is done.
    assert.deepEqual(targets(wf, "Steps left?"), [["Load outbound"], ["Load sku"]]);
    assert.deepEqual(targets(wf, "Dry write failed?")[1], ["Dry writes", "Load sku"]);
  });

  it("no branch switches the objective, picks another post or turns into a dry run; dry_run comes from settings only", async () => {
    const wf = await load("meta_ads");
    const codeNodes = wf.nodes.filter((n) => n.type === "n8n-nodes-base.code");
    // Comment lines left out: only what the code does counts.
    const bare = (node) => node.parameters.jsCode.replace(/^\s*\/\/.*$/gm, "");
    for (const node of codeNodes) {
      assert.doesNotMatch(bare(node), /LEAD_GENERATION|optimization_goal|objective/, `${node.name}: no Code node chooses an objective`);
      assert.doesNotMatch(bare(node), /\bdry_run\s*=(?!=)/, `${node.name}: no Code node switches to a dry run`);
      assert.doesNotMatch(bare(node), /\/posts\b|is_eligible_for_promotion/, `${node.name}: no Code node lists the page's posts to pick one`);
    }
    // dry_run: true goes to host_bridge only on the dry branch (after Dry run? said so).
    assert.deepEqual(codeNodes.filter((n) => /dry_run:\s*true/.test(bare(n))).map((n) => n.name), ["Dry step requests"]);
    const flagReaders = wf.nodes.filter((n) => JSON.stringify(n.parameters).includes("meta_dry_run")).map((n) => n.name);
    assert.deepEqual(flagReaders, ["Ads input"]);
  });
});

describe("launch_runner runs camp slots and queues the camp of run 01 (ADS-1, P6 Task 12)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const runAll = (node, refs, items = [{}]) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const bodyOf = (node, refs, json = {}) => JSON.parse(new Function("$", "$json", `return (${node.parameters.jsonBody.slice(3, -2)});`)(fake(refs), json));
  const expr = (value, refs, json = {}) => new Function("$", "$json", `return (${value.slice(3, -2)});`)(fake(refs), json);
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const reach = (wf, start) => {
    const seen = new Set();
    const queue = [start];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    return seen;
  };
  const ok = (body) => ({ statusCode: 200, body });
  const camp = { kind: "ads", sku: "GF393", fanpage: "steelman", slot_id: 31, slot_state: "reserved", slot_at: "2026-12-05T00:05:00+07:00", run_at: "2026-12-05T00:08:00+07:00", late: true, late_minutes: 3, warning_vi: "x", dry_run: true, chat_id: "77", sku_pattern: "", video_file: "video/clip.mp4", run_no: 2, post: 1, task_id: "GF393-ads-02" };

  it("a camp slot goes to its own branch after the lock; a post slot keeps the post branch, and neither reaches the other", async () => {
    const wf = await load("launch_runner");
    assert.deepEqual(targets(wf, "Take lock"), [["Camp slot?"]]);
    assert.deepEqual(targets(wf, "Camp slot?"), [["Load camp history"], ["Read fanpages"]]);
    const cond = nodeOf(wf, "Camp slot?").parameters.conditions.conditions[0].leftValue;
    assert.equal(expr(cond, { "Pick launch": camp }), true);
    assert.equal(expr(cond, { "Pick launch": { ...camp, kind: "post" } }), false);
    assert.equal(expr(cond, { "Pick launch": { ...camp, kind: undefined } }), false, "an older host_bridge (no kind) only has post slots");
    const campPath = reach(wf, "Load camp history");
    for (const name of ["Read fanpages", "Launch step", "Mark slot used", "Camp request"]) assert.ok(!campPath.has(name), name);
    assert.ok(campPath.has("Run meta_ads") && campPath.has("Mark camp slot") && campPath.has("Stop camp"));
    assert.ok(!reach(wf, "Read fanpages").has("Run meta_ads"), "a post run never calls meta_ads");
  });

  it("the post of the camp comes from host_bridge (camp-post-ref with the SKU's tasks and post_history); a refusal blocks task ads NN", async () => {
    const wf = await load("launch_runner");
    assert.ok(nodeOf(wf, "Camp post ref").parameters.url.endsWith("/logic/camp-post-ref"));
    const body = bodyOf(nodeOf(wf, "Camp post ref"), {
      "Pick launch": camp,
      "Load tasks": [{ task_id: "GF393-ads-02", sku: "GF393", status: "running" }, { task_id: "H013-ads-01", sku: "H013" }, {}],
      "Load camp history": [{ sku: "GF393", fanpage: "steelman", post_id: 2202886183639873, opening_line: "x" }, {}],
    });
    assert.deepEqual(body, { sku: "GF393", fanpage: "steelman", run_no: 2, dry_run: true, tasks: [{ task_id: "GF393-ads-02", sku: "GF393", status: "running" }], history: [{ sku: "GF393", fanpage: "steelman", post_id: "2202886183639873" }] });
    assert.deepEqual(nodeOf(wf, "Load camp history").parameters.filters.conditions, [{ keyName: "sku", condition: "eq", keyValue: "={{ $('Pick launch').first().json.sku }}" }]);
    assert.equal(nodeOf(wf, "Load camp history").alwaysOutputData, true, "no post at all still reaches the rule (and its refusal)");
    const check = nodeOf(wf, "Check camp post");
    assert.deepEqual(runAll(check, { "Pick launch": camp }, [ok({ ok: true, task_id: "GF393-ads-02", post_id: null, video_id: "2202886183639873" })])[0].json, { failed: false, sku: "GF393", fanpage: "steelman", run_no: 2, video_file: "video/clip.mp4", video_id: "2202886183639873" });
    assert.deepEqual(runAll(check, { "Pick launch": camp }, [ok({ ok: true, task_id: "GF393-ads-02", post_id: "1_2", video_id: null })])[0].json.post_id, "1_2");
    assert.deepEqual(runAll(check, { "Pick launch": camp }, [ok({ ok: false, error: { message_vi: "Chưa có bài thật.", action_vi: "Gõ /ads GF393." } })])[0].json, { failed: true, message_vi: "Chưa có bài thật.", action_vi: "Gõ /ads GF393." });
    assert.equal(runAll(check, { "Pick launch": camp }, [{ statusCode: 500 }])[0].json.failed, true);
    assert.deepEqual(targets(wf, "Camp post failed?"), [["Camp failure"], ["Run meta_ads"]]);
  });

  it("meta_ads runs as a waited sub-workflow; any failure keeps the slot reserved, releases the lock and stops with the ads task tag", async () => {
    const wf = await load("launch_runner");
    const metaAds = await load("meta_ads");
    const call = nodeOf(wf, "Run meta_ads");
    assert.deepEqual(call.parameters, { workflowId: { __rl: true, mode: "id", value: metaAds.id }, options: { waitForSubWorkflow: true } });
    assert.equal(call.onError, "continueRegularOutput");
    assert.equal(call.alwaysOutputData, true);
    const result = nodeOf(wf, "Camp result");
    assert.deepEqual(runAll(result, {}, [{ ok: true, dry_run: true, notice_vi: "x" }])[0].json, { failed: false, dry_run: true });
    assert.deepEqual(runAll(result, {}, [{ ok: true, dry_run: false }])[0].json, { failed: false, dry_run: false });
    assert.match(runAll(result, {}, [{ error: { message: "[sku=GF393] [task=GF393-ads-02] Trần trống." } }])[0].json.message_vi, /Trần trống/);
    assert.equal(runAll(result, {}, [{}])[0].json.failed, true, "no answer is a failure");
    assert.deepEqual(targets(wf, "Camp failed?"), [["Camp failure"], ["Camp finish"]]);
    assert.deepEqual(targets(wf, "Camp finish failed?"), [["Camp failure"], ["Mark camp slot"]]);
    assert.deepEqual(targets(wf, "Camp failure"), [["Release lock (camp failed)"]]);
    assert.deepEqual(targets(wf, "Release lock (camp failed)"), [["Stop camp"]]);
    assert.equal(nodeOf(wf, "Release lock (camp failed)").parameters.columns.value.value, "");
    assert.throws(
      () => runAll(nodeOf(wf, "Stop camp"), { "Pick launch": camp, "Camp failure": { message_vi: "Chưa có bài thật.", action_vi: "Gõ /ads GF393." } }),
      (error) => error.message === "[sku=GF393] [task=GF393-ads-02] Chưa có bài thật. Gõ /ads GF393.",
    );
    assert.ok(!reach(wf, "Camp failure").has("Mark camp slot"), "a failed camp never marks its slot");
  });

  it("after meta_ads: camp-finish decides the slot state (meta_ads's own dry_run), the slot row is marked by id, a late camp warns", async () => {
    const wf = await load("launch_runner");
    const finish = bodyOf(nodeOf(wf, "Camp finish"), { "Pick launch": camp }, { failed: false, dry_run: true });
    assert.deepEqual(finish, { sku: "GF393", fanpage: "steelman", run_no: 2, dry_run: true, target: { slot_at: camp.slot_at, run_at: camp.run_at, late: true, late_minutes: 3 } });
    const check = nodeOf(wf, "Check camp finish");
    assert.deepEqual(runAll(check, { "Pick launch": camp }, [ok({ ok: true, slot: { state: "dry_run", used_at: camp.run_at }, notice_vi: null })])[0].json, { failed: false, slot: { state: "dry_run", used_at: camp.run_at }, notice_vi: null });
    assert.match(runAll(check, { "Pick launch": camp }, [{ statusCode: 502 }])[0].json.action_vi, /retry GF393 ads 02/);
    const mark = nodeOf(wf, "Mark camp slot");
    assert.deepEqual(mark.parameters.filters.conditions, [{ keyName: "id", condition: "eq", keyValue: "={{ $('Pick launch').first().json.slot_id }}" }]);
    assert.deepEqual(mark.parameters.columns.value, { state: "={{ $('Check camp finish').first().json.slot.state }}", used_at: "={{ $('Check camp finish').first().json.slot.used_at }}" });
    assert.deepEqual(targets(wf, "Mark camp slot"), [["Check camp slot mark"]]);
    assert.equal(nodeOf(wf, "Release lock (camp)").parameters.columns.value.value, "");
    assert.deepEqual(targets(wf, "Release lock (camp)"), [["Camp notice"]]);
    const notice = nodeOf(wf, "Camp notice");
    assert.deepEqual(runAll(notice, { "Pick launch": camp, "Check camp finish": { notice_vi: null } }), []);
    assert.deepEqual(runAll(notice, { "Pick launch": camp, "Check camp finish": { notice_vi: "⚠️ trễ" } }), [{ json: { chat_id: "77", text: "⚠️ trễ" } }]);
  });

  it("after the post: camp-after-post gets run, dry run, schedule_mode, the real post id, every slot and the SKU's tasks", async () => {
    const wf = await load("launch_runner");
    const post = { ...camp, kind: "post", run_no: 1, task_id: null, dry_run: false };
    const refs = {
      "Pick launch": post,
      "Real outcome": { post_id: "1_2" },
      "Load settings": [{ key: "interval_min", value: "3" }],
      "Load skus": [{ sku: "GF393", schedule_mode: "tomorrow" }, { sku: "H013", schedule_mode: "now" }],
      "Load slots": [{ id: 4, slot_at: "2026-12-04T17:05:00.000Z", sku: "H013", fanpage: "koko", state: "reserved", used_at: null, kind: "ads", run_no: 1 }, {}],
      "Load tasks": [{ task_id: "GF393-ads-01", sku: "GF393" }, { task_id: "H013-ads-01", sku: "H013" }],
    };
    const { body } = runAll(nodeOf(wf, "Camp request"), refs)[0].json;
    assert.deepEqual({ ...body, now: "x" }, {
      sku: "GF393",
      fanpage: "steelman",
      run_no: 1,
      dry_run: false,
      now: "x",
      schedule_mode: "tomorrow",
      post_id: "1_2",
      video_file: "video/clip.mp4",
      settings: { interval_min: "3" },
      slots: [{ id: 4, slot_at: "2026-12-04T17:05:00.000Z", sku: "H013", fanpage: "koko", state: "reserved", used_at: null, run_no: 1, post: null, video_file: null, kind: "ads" }],
      tasks: [{ task_id: "GF393-ads-01", sku: "GF393" }],
    });
    const { "Real outcome": _real, ...dryRefs } = refs;
    assert.equal(runAll(nodeOf(wf, "Camp request"), { ...dryRefs, "Pick launch": { ...post, dry_run: true } })[0].json.body.post_id, null, "a dry run has no post id (Real outcome never ran)");
    assert.ok(nodeOf(wf, "Camp after post").parameters.url.endsWith("/logic/camp-after-post"));
    assert.equal(nodeOf(wf, "Camp after post").parameters.jsonBody, "={{ JSON.stringify($json.body) }}");
  });

  it("the camp decision is written as host_bridge says (released slots, new camp slot, ads task through task_track); a refusal only warns", async () => {
    const wf = await load("launch_runner");
    const post = { ...camp, kind: "post", run_no: 1 };
    const check = nodeOf(wf, "Check camp");
    const decision = { ok: true, action: "reopen", task_id: "GF393-ads-01", run_no: 1, changes: [{ type: "ads", run_no: 1, status: "running", step: "scheduled", input: {} }], slot: { sku: "GF393", fanpage: "steelman", kind: "ads", slot_at: "2026-12-05T00:05:00+07:00", state: "reserved", run_no: 1, post: 1, video_file: "video/clip.mp4" }, release_slot_ids: [31], camp_schedule: "tomorrow", notice_vi: "📣 x" };
    assert.deepEqual(runAll(check, { "Pick launch": post }, [ok(decision)])[0].json, decision);
    const refused = runAll(check, { "Pick launch": post }, [ok({ ok: false, error: { message_vi: "Lỗi lịch.", action_vi: "Sửa settings." } })])[0].json;
    assert.deepEqual([refused.action, refused.changes, refused.slot, refused.release_slot_ids], ["none", [], null, []]);
    assert.match(refused.notice_vi, /^⚠️ Không giữ được ô camp của GF393 trên steelman: Lỗi lịch\. Sửa settings\.$/);
    assert.match(runAll(check, { "Pick launch": post }, [{ statusCode: 500 }])[0].json.notice_vi, /\/ads GF393/);
    assert.deepEqual(targets(wf, "Check camp"), [["Release camp slot?"]]);
    assert.deepEqual(targets(wf, "Release camp slot?"), [["Released slots"], ["Insert camp slot?"]]);
    assert.deepEqual(runAll(nodeOf(wf, "Released slots"), { "Check camp": decision }), [{ json: { id: 31 } }]);
    assert.deepEqual(nodeOf(wf, "Release camp slot").parameters.columns.value, { state: "released" });
    assert.deepEqual(nodeOf(wf, "Release camp slot").parameters.filters.conditions, [{ keyName: "id", condition: "eq", keyValue: "={{ $json.id }}" }]);
    assert.deepEqual(targets(wf, "Release camp slot"), [["Insert camp slot?"]]);
    for (const name of ["Insert camp slot?", "Camp task?", "Camp queued"]) assert.equal(nodeOf(wf, name).executeOnce, true, `${name} runs once whatever came in`);
    assert.deepEqual(targets(wf, "Insert camp slot?"), [["Insert camp slot"], ["Camp task?"]]);
    const columns = nodeOf(wf, "Insert camp slot").parameters.columns.value;
    assert.deepEqual(Object.keys(columns).sort(), ["fanpage", "kind", "post", "run_no", "sku", "slot_at", "state", "video_file"]);
    assert.deepEqual(Object.fromEntries(Object.entries(columns).map(([key, value]) => [key, expr(value, { "Check camp": decision })])), decision.slot);
    assert.deepEqual(targets(wf, "Camp task?"), [["Camp task change"], ["Camp queued"]]);
    assert.deepEqual(runAll(nodeOf(wf, "Camp task change"), { "Pick launch": post, "Check camp": decision }), [{ json: { sku: "GF393", changes: decision.changes } }]);
    const track = nodeOf(wf, "Track camp task");
    assert.deepEqual(track.parameters.workflowId.value, (await load("task_track")).id);
    assert.equal(track.parameters.options.waitForSubWorkflow, true);
    assert.equal(track.onError, "continueRegularOutput");
    assert.deepEqual(targets(wf, "Track camp task"), [["Camp queued"]]);
    const notice = runAll(nodeOf(wf, "Build notice"), { "Pick launch": post, "Check finish": { notice_vi: "✅ Đã đăng." }, "Check camp": decision })[0].json;
    assert.deepEqual(notice, { chat_id: "77", text: "✅ Đã đăng.\n📣 x" });
    assert.equal(runAll(nodeOf(wf, "Build notice"), { "Pick launch": post, "Check finish": { notice_vi: "✅ Đã đăng." } })[0].json.text, "✅ Đã đăng.");
    // No camp rule in the Code nodes: no schedule, no run counting, no post-id parsing (decision 0008).
    for (const name of ["Camp request", "Check camp", "Check camp post", "Camp result", "Check camp finish"]) {
      assert.doesNotMatch(nodeOf(wf, name).parameters.jsCode, /0:05|00:05|interval|padStart\(2, '0'\) \+ '-|split\('_'\)|\/\^\\d/, name);
    }
  });

  it("meta_ads tells ad-plan its dry run; task_track announces a queued ads task that starts", async () => {
    const metaAds = await load("meta_ads");
    assert.match(nodeOf(metaAds, "Plan request").parameters.jsCode, /dry_run: a\.dry_run === true,/);
    const track = await load("task_track");
    const item = { task_id: "GF393-ads-02", sku: "GF393", type: "ads", run_no: 2, idea: "", start_round: 1, from_queue: true, message_vi: "Bắt đầu quảng cáo 02 của GF393 (tới lượt trong hàng chờ)." };
    assert.deepEqual(runAll(nodeOf(track, "Split post run starts"), { "Task track": ok({ ok: true, writes: [], starts: [item, { ...item, type: "images" }] }) }), [{ json: item }]);
  });
});

describe("/ads SKU: a posted post and the camp schedule, then task ads NN with its camp slot (ADS-2, P6 Task 14)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) =>
    new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })), item: { json: items[0] } }).map((i) => i.json);
  const bodyOf = (node, refs) => JSON.parse(new Function("$", `return (${node.parameters.jsonBody.slice(3, -2)});`)(fake(refs)));
  const ok = (body) => ({ statusCode: 200, body });
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
  const input = { sku: "GF393", chat_id: "7", sku_pattern: PATTERN, dry_run: true };
  const posts = [
    { choice: "a1", fanpage: "koko", post_id: "2202886183639873", video_file: "video/GF393_05.mp4", posted_at: "2026-12-02T10:01:00+07:00", dry_run: false, label: "koko · 10:01 ngày 2/12 · GF393_05" },
    { choice: "a2", fanpage: "steelman", post_id: "", video_file: "video/GF393_07.mp4", posted_at: "2026-12-03T14:00:00+07:00", dry_run: true, label: "steelman · 14:00 ngày 3/12 · GF393_07 · chạy thử" },
  ];
  const choices = {
    ok: true,
    sku: "GF393",
    posts,
    post_buttons: posts.map((p) => ({ label: p.label, choice: p.choice })),
    camp_buttons: [{ label: "Camp chạy ngay", choice: "now" }, { label: "Camp 0:05 ngày mai", choice: "next" }],
    text_vi: "📣 Quảng cáo bài đã đăng · SKU GF393\nChọn bài, rồi lịch camp.",
    stage: "ads_choice",
  };
  const slot = { sku: "GF393", fanpage: "koko", kind: "ads", slot_at: "2026-12-03T15:03:00+07:00", state: "reserved", run_no: 2, post: 1, video_file: "video/GF393_05.mp4" };
  const change = { type: "ads", run_no: 2, status: "queued", step: "scheduled", input: { fanpage: "koko", post_id: "2202886183639873", video: "video/GF393_05.mp4", camp_schedule: "now" } };
  const started = {
    ok: true, fanpage: "koko", camp_schedule: "now", plan_mode: "now", queued: true, task: { task_id: "GF393-ads-02" }, changes: [change], slot, release_slot_ids: [7],
    message_vi: "Quảng cáo 02 của GF393 xếp hàng sau: quảng cáo 01. Bài: koko · 10:01 ngày 2/12 · GF393_05. Camp chạy ngay: ô camp 15:03 ngày 3/12.",
  };

  it("ads_request: one sub-workflow from /ads to the slot then the task, wired like the others (error_handler, ids, routes)", async () => {
    const wf = await load("ads_request");
    assert.equal(wf.name, "ads_request");
    assert.match(wf.id, /^[A-Za-z0-9]{16}$/, "the id stays in the file (push.mjs creates the workflow and writes n8n's id back)");
    assert.equal(wf.settings.errorWorkflow, (await load("error_handler")).id);
    assert.equal(wf.settings.executionOrder, "v1");
    const chain = ["When called", "Load settings", "Ads input", "Load skus", "Load history", "Load slots", "Choices", "Choices outcome", "Choices kind"];
    for (let i = 0; i < chain.length - 1; i++) assert.deepEqual(targets(wf, chain[i]), [[chain[i + 1]]], chain[i]);
    // A refusal before both answers is only a reply; Huỷ, expiry and odd answers stop before anything is written.
    assert.deepEqual(targets(wf, "Choices kind"), [["Escape reply"], ["Ask post"]]);
    assert.deepEqual(targets(wf, "Post kind"), [["Escape reply"], ["Ask camp"]]);
    assert.deepEqual(targets(wf, "Camp kind"), [["Escape reply"], ["Reload tasks"]]);
    assert.deepEqual(targets(wf, "Start kind"), [["Escape reply"], ["Release orphan slots?"]]);
    for (const [from, to] of [
      ["Ask post", "Unpack post"], ["Unpack post", "Post kind"], ["Ask camp", "Unpack camp"], ["Unpack camp", "Camp kind"],
      ["Reload tasks", "Reload slots"], ["Reload slots", "Ads start"], ["Ads start", "Start outcome"], ["Start outcome", "Start kind"],
      ["Orphan slots", "Release orphan slot"], ["Release orphan slot", "Insert camp slot"],
      ["Insert camp slot", "Ads task change"], ["Ads task change", "Write ads task"], ["Write ads task", "Build notice"], ["Build notice", "Escape reply"], ["Escape reply", "Send reply"],
    ]) {
      assert.deepEqual(targets(wf, from), [[to]], from);
    }
    // The camp slot is written before the task: a running ads task never waits without its slot.
    assert.deepEqual(targets(wf, "Release orphan slots?"), [["Orphan slots"], ["Insert camp slot"]]);
    assert.equal(nodeOf(wf, "Insert camp slot").executeOnce, true, "one slot even after several orphan releases");
    const approval = (await load("request_approval")).id;
    const track = (await load("task_track")).id;
    for (const name of ["Ask post", "Ask camp"]) {
      assert.equal(nodeOf(wf, name).parameters.workflowId.value, approval, name);
      assert.equal(nodeOf(wf, name).parameters.options.waitForSubWorkflow, true, name);
    }
    assert.equal(nodeOf(wf, "Write ads task").parameters.workflowId.value, track);
    assert.equal(nodeOf(wf, "Write ads task").alwaysOutputData, true);
    for (const [name, route] of [["Choices", "/logic/ads-choices"], ["Ads start", "/logic/ads-start"]]) {
      assert.equal(nodeOf(wf, name).parameters.url, `http://host.docker.internal:8790${route}`, name);
      assert.deepEqual([nodeOf(wf, name).retryOnFail, nodeOf(wf, name).maxTries, nodeOf(wf, name).waitBetweenTries], [true, 3, 1500], name);
    }
    const table = (name) => nodeOf(wf, name).parameters.dataTableId.value;
    assert.deepEqual(["Load history", "Load slots", "Reload slots", "Reload tasks", "Insert camp slot", "Release orphan slot"].map(table), [
      "CRLeZ3sOLoi8b19Y", "TQBMGpleXYmO6VY6", "TQBMGpleXYmO6VY6", "hvJiJtuO6frMvqkg", "TQBMGpleXYmO6VY6", "TQBMGpleXYmO6VY6",
    ]);
    const ref = (field) => `={{ $('Start outcome').first().json.slot.${field} }}`;
    assert.deepEqual(nodeOf(wf, "Insert camp slot").parameters.columns.value, {
      slot_at: ref("slot_at"), sku: ref("sku"), fanpage: ref("fanpage"), state: ref("state"), kind: ref("kind"), run_no: ref("run_no"), post: ref("post"), video_file: ref("video_file"),
    });
    assert.deepEqual(nodeOf(wf, "Release orphan slot").parameters.columns.value, { state: "released" });
    // ADS-2: skus.status never changes; no Meta call here (launch_runner runs meta_ads at the slot); no rule in the Code nodes.
    const skusTable = "3fue6piiRntYFHx5";
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.dataTable")) {
      assert.ok(!(n.parameters.dataTableId.value === skusTable && n.parameters.operation !== "get"), `${n.name} never writes skus`);
    }
    const metaAds = (await load("meta_ads")).id;
    assert.equal(wf.nodes.some((n) => /graph\.facebook\.com/.test(String(n.parameters.url ?? "")) || n.parameters.workflowId?.value === metaAds), false);
    for (const n of wf.nodes.filter((x) => x.type === "n8n-nodes-base.code")) {
      // A '[sku=' tag built here would let error_handler block the SKU row (comments may name it).
      assert.doesNotMatch(n.parameters.jsCode, /'\[sku=|interval_min|start_time|planSlots|0:05|Date\.parse|LANE|max\(/, n.name);
    }
  });

  it("ads_request: Ads input reads meta_dry_run like the other workflows (anything but false is a dry run)", async () => {
    const wf = await load("ads_request");
    const settings = (value) => [{ key: "telegram_chat_id", value: " 7 " }, { key: "sku_pattern", value: PATTERN }, ...(value === undefined ? [] : [{ key: "meta_dry_run", value }])];
    const run = (value) => runAll(nodeOf(wf, "Ads input"), { "When called": { sku: " gf393 " }, "Load settings": settings(value) }, [{}])[0];
    assert.deepEqual(run("false"), { sku: "GF393", chat_id: "7", sku_pattern: PATTERN, dry_run: false });
    for (const value of ["true", "", undefined, "TRUE", "no"]) assert.equal(run(value).dry_run, true, String(value));
    assert.equal(run(" False ").dry_run, false);
  });

  it("ads_request: Choices sends the SKU's post_history, every slot, the SKU video and the dry run to /logic/ads-choices", async () => {
    const wf = await load("ads_request");
    const body = bodyOf(nodeOf(wf, "Choices"), {
      "Ads input": input,
      "Load skus": [{ sku: "GF393", video_file: "video/GF393_01.mp4" }],
      "Load history": [{ sku: "GF393", fanpage: "steelman", post_id: 1001, posted_at: "2026-12-01T00:06:00+07:00" }, { sku: "GF393", fanpage: "koko", post_id: null }],
      "Load slots": [{ id: 4, slot_at: "2026-12-01T00:05:00+07:00", sku: "GF393", fanpage: "steelman", state: "used", used_at: "2026-12-01T00:05:00+07:00" }, { slot_at: null }],
    });
    assert.deepEqual(body, {
      sku: "GF393",
      history: [{ sku: "GF393", fanpage: "steelman", post_id: "1001", posted_at: "2026-11-30T17:06:00.000Z" }],
      slots: [{ slot_at: "2026-11-30T17:05:00.000Z", sku: "GF393", fanpage: "steelman", state: "used", used_at: "2026-11-30T17:05:00.000Z", run_no: null, post: null, video_file: null, kind: null }],
      sku_video_file: "video/GF393_01.mp4",
      dry_run: true,
      sku_pattern: PATTERN,
    });
  });

  it("ads_request: before both answers a refusal or a failed call is only a reply, never a [sku=] error (the SKU row is never blocked)", async () => {
    const wf = await load("ads_request");
    const node = nodeOf(wf, "Choices outcome");
    const refs = { "Ads input": input };
    assert.deepEqual(runAll(node, refs, [ok({ ok: false, error: { code: "ADS_NO_POSTS", message_vi: "SKU GF393 chưa có bài đã đăng nào để chạy quảng cáo.", action_vi: "Đăng bài trước rồi gõ lại /ads GF393." } })]), [
      { kind: "reply", chat_id: "7", text: "SKU GF393 chưa có bài đã đăng nào để chạy quảng cáo.\nĐăng bài trước rồi gõ lại /ads GF393." },
    ]);
    assert.match(runAll(node, refs, [{ error: { message: "ECONNREFUSED" } }])[0].text, /Không mở được \/ads cho SKU GF393: ECONNREFUSED/);
    assert.match(runAll(node, refs, [ok({ ...choices, stage: undefined })])[0].text, /khởi động lại host_bridge/);
    const ask = runAll(node, refs, [ok(choices)])[0];
    assert.deepEqual([ask.kind, ask.sku, ask.stage, ask.buttons, ask.cancellable], ["ask", "GF393", "ads_choice", choices.post_buttons, true]);
    assert.match(ask.text, /1\/2 · Chọn bài/);
    const start = nodeOf(wf, "Start outcome");
    assert.deepEqual(runAll(start, refs, [ok({ ok: false, error: { message_vi: "Lịch camp \"later\" không có.", action_vi: "Bấm Camp chạy ngay." } })]), [{ kind: "reply", chat_id: "7", text: "Lịch camp \"later\" không có.\nBấm Camp chạy ngay." }]);
    assert.match(runAll(start, refs, [{ statusCode: 502 }])[0].text, /Chưa tạo task, chưa giữ ô camp/);
    assert.match(runAll(start, refs, [ok({ ok: true, task: { task_id: "GF393-ads-01" } })])[0].text, /bản cũ/, "an old host_bridge (no slot) opens nothing");
    assert.deepEqual(runAll(start, refs, [ok(started)])[0], {
      kind: "go", sku: "GF393", task_id: "GF393-ads-02", queued: true, slot, release_slot_ids: [7], changes: [change], message_vi: started.message_vi,
    });
  });

  it("ads_request: Huỷ hẳn and expired buttons end quietly at each question (no task yet); an odd answer says so; the post leads to the camp question", async () => {
    const wf = await load("ads_request");
    const refs = { "Ads input": input, Choices: ok(choices) };
    for (const name of ["Unpack post", "Unpack camp"]) {
      for (const choice of ["cancel", "expired"]) assert.deepEqual(runAll(nodeOf(wf, name), refs, [{ choice }]), [{ kind: "stop", chat_id: "7", text: "" }], `${name} ${choice}`);
    }
    assert.match(runAll(nodeOf(wf, "Unpack post"), refs, [{ choice: "a9" }])[0].text, /không có trong các bài của \/ads GF393/);
    const next = runAll(nodeOf(wf, "Unpack post"), refs, [{ choice: "a2" }])[0];
    assert.deepEqual([next.kind, next.choice, next.stage, next.buttons, next.cancellable], ["next", "a2", "ads_choice", choices.camp_buttons, true]);
    assert.match(next.text, /chạy thử\n2\/2 · Lịch camp:/);
    // The camp choice itself is checked by /logic/ads-start (CAMP_SCHEDULE_INVALID), not here.
    assert.deepEqual(runAll(nodeOf(wf, "Unpack camp"), refs, [{ choice: "next" }]), [{ kind: "next", camp_choice: "next" }]);
  });

  it("ads_request: Ads start sends both answers, the posts kept from ads-choices, fresh tasks, every slot with its id and the settings", async () => {
    const wf = await load("ads_request");
    const body = bodyOf(nodeOf(wf, "Ads start"), {
      "Ads input": input,
      Choices: ok(choices),
      "Unpack post": { choice: "a1" },
      "Unpack camp": { camp_choice: "now" },
      "Reload tasks": [{ task_id: "GF393-ads-01", status: "running" }, {}],
      "Reload slots": [{ id: 7, slot_at: "2026-12-03T15:00:00+07:00", sku: "GF393", fanpage: "steelman", state: "reserved", kind: "ads", run_no: 2, post: 1, video_file: "video/x.mp4" }],
      "Load settings": [{ key: "interval_min", value: "3" }, { key: "meta_dry_run", value: "true" }],
    });
    assert.equal(typeof body.now, "string");
    assert.deepEqual({ ...body, now: "x" }, {
      sku: "GF393", posts, choice: "a1", camp_choice: "now", tasks: [{ task_id: "GF393-ads-01", status: "running" }],
      slots: [{ id: 7, slot_at: "2026-12-03T08:00:00.000Z", sku: "GF393", fanpage: "steelman", state: "reserved", used_at: null, run_no: 2, post: 1, video_file: "video/x.mp4", kind: "ads" }],
      settings: { interval_min: "3", meta_dry_run: "true" }, now: "x", dry_run: true, sku_pattern: PATTERN,
    });
  });

  it("ads_request: orphan slots are released by id, the task change goes to task_track, the notice says queued and dry run", async () => {
    const wf = await load("ads_request");
    const go = runAll(nodeOf(wf, "Start outcome"), { "Ads input": input }, [ok(started)])[0];
    assert.deepEqual(runAll(nodeOf(wf, "Orphan slots"), { "Start outcome": go }, [{}]), [{ id: 7 }]);
    assert.equal(nodeOf(wf, "Release orphan slots?").parameters.conditions.conditions[0].leftValue, "={{ ($json.release_slot_ids ?? []).length > 0 }}");
    assert.deepEqual(runAll(nodeOf(wf, "Ads task change"), { "Start outcome": go }, [{}]), [{ sku: "GF393", changes: [change] }]);
    const notice = runAll(nodeOf(wf, "Build notice"), { "Start outcome": go, "Ads input": input }, [{}])[0];
    assert.equal(notice.chat_id, "7");
    assert.match(notice.text, /^📣 Quảng cáo 02 của GF393 xếp hàng sau: quảng cáo 01\..*Camp chạy ngay: ô camp 15:03 ngày 3\/12\./);
    assert.match(notice.text, /⏳ Quảng cáo này xếp hàng/);
    assert.match(notice.text, /🧪 Đang chạy thử \(meta_dry_run = true\): tới ô camp chỉ ghi file 04_launch\/dry_run_\*_ads_02\.json, không gửi gì lên Meta\./);
    const real = runAll(nodeOf(wf, "Build notice"), { "Start outcome": { ...go, queued: false }, "Ads input": { ...input, dry_run: false } }, [{}])[0];
    assert.doesNotMatch(real.text, /⏳|🧪/);
  });

  it("telegram_poller: /ads starts ads_request without waiting (one per SKU per poll); usage reply and command list name /ads", async () => {
    const wf = await load("telegram_poller");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.equal(keys.at(-1), "retry_task");
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("ads")], ["Ads command"]);
    assert.deepEqual(targets(wf, "Route kind")[keys.length], [], "a noop answered the webhook before Route kind and ends there");
    assert.deepEqual(targets(wf, "Ads command"), [["Ads duplicate?"]]);
    assert.deepEqual(targets(wf, "Ads duplicate?"), [["Send ads reply"], ["Start ads request"]]);
    assert.deepEqual(targets(wf, "Send ads reply"), []);
    assert.deepEqual(targets(wf, "Start ads request"), []);
    assert.deepEqual(nodeOf(wf, "Start ads request").parameters, { workflowId: { __rl: true, mode: "id", value: (await load("ads_request")).id }, options: { waitForSubWorkflow: false }, mode: "each" });

    const command = runAll(nodeOf(wf, "Ads command"), {}, [
      { update_id: 5, chat_id: "7", kind: "ads", sku: "GF393" },
      { update_id: 6, chat_id: "7", kind: "ads", sku: "GF393" },
      { update_id: 6, chat_id: "7", kind: "ads", sku: "H0372" },
    ]);
    assert.deepEqual(command[0], { update_id: 5, chat_id: "7", sku: "GF393", duplicate: false, text: "" });
    assert.equal(command[1].duplicate, true);
    assert.match(command[1].text, /Đang xử lý lệnh \/ads GF393/);
    assert.equal(command[2].duplicate, false);

    const reply = (route) => new Function("$", "$input", nodeOf(wf, "Build reply").parameters.jsCode)(() => ({ item: { json: route }, first: () => ({ json: route }), all: () => [] }), { item: { json: {} } })?.json?.text;
    assert.match(String(reply({ command: "ads_bad", arg: "", chat_id: "1", known: true })), /Dùng: \/ads A0123/);
    assert.match(String(reply({ command: "zzz", arg: "", chat_id: "1", known: false })), /\/ads A0123/);
  });

  it("telegram_poller: Huỷ on a /ads question asks once and names the dialogue; Huỷ hẳn goes to host_bridge like any review", async () => {
    const wf = await load("telegram_poller");
    const row = { approval_id: "ads1", sku: "GF393", stage: "ads_choice", state: "waiting", resume_url: "http://n8n:5678/webhook-waiting/1?signature=s" };
    const run = (update) =>
      new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
        (name) => {
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
          if (name === "Load approvals") return { all: () => [{ json: row }] };
          if (name === "Telegram update") return forwardedUpdate(update);
          return { all: () => [] };
        },
        noInput,
      ).map((i) => i.json);
    const press = (choice, update_id) => ({ update_id, callback_query: { id: `q${update_id}`, data: `a:ads1:${choice}`, message: { chat: { id: 7 }, message_id: 9, text: "t" } } });
    // The confirm naming /ads and Huỷ hẳn with stage ads_choice come from /logic/route-callback (host_bridge/test/telegram-callback.test.ts);
    // the cancel plan of stage ads_choice is /logic/approval-cancel's, reached through the same Approval cancel plan node.
    for (const [choice, update_id] of [["cancel", 3], ["cancelok", 4]]) {
      const [item] = run(press(choice, update_id));
      assert.deepEqual([item.kind, item.query.data, item.approvals], ["callback_raw", `a:ads1:${choice}`, [row]], choice);
    }
  });

  it("approval_watchdog: an expired /ads question never blocks the SKU and says how to ask again", async () => {
    const watchdog = await load("approval_watchdog");
    const old = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
    const recent = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
    const out = runAll(
      nodeOf(watchdog, "Plan"),
      {
        "Load settings": [{ key: "approval_remind_hours", value: "4" }, { key: "approval_expire_hours", value: "48" }, { key: "telegram_chat_id", value: "7" }],
        "Load skus": [{ sku: "GF393", status: "live" }],
        "Load approvals": [
          { approval_id: "a1", sku: "GF393", stage: "ads_choice", state: "waiting", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/1" },
          { approval_id: "a2", sku: "GF393", stage: "ads_choice", state: "waiting", created_at: recent, resume_url: "http://n8n:5678/webhook-waiting/2" },
        ],
      },
      [{}],
    );
    assert.deepEqual([out[0].action, out[0].block], ["expire", false]);
    assert.match(out[0].text, /GF393 · \/ads \(chọn bài, lịch camp\)\nChưa mở quảng cáo nào\. Gõ \/ads GF393 để chọn lại\./);
    assert.match(out[1].text, /Nhắc: GF393 · \/ads đang chờ duyệt 5 giờ/);
  });
});

describe("a broken video file never gets a slot or an upload (LCH-1, P6 Task 15)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const run = (node, refs, json) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json }), all: () => [{ json }] });
  const bodyOf = (node, refs, json = {}) => JSON.parse(new Function("$", "$json", `return (${node.parameters.jsonBody.slice(3, -2)});`)(fake(refs), json));
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const into = (wf, name) => Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t.node === name)).map(([from]) => from);
  const reach = (wf, start) => {
    const seen = new Set();
    const queue = [...start];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    return seen;
  };
  const ok = (body) => ({ statusCode: 200, body });
  const CHECK_URL = "http://host.docker.internal:8790/files/check-video";
  const broken = {
    sku: "GF393",
    path: "video/GF393_03.mp4",
    name: "GF393_03.mp4",
    ok: false,
    checked: true,
    reason: "MOOV_MISSING",
    message_vi: "File video GF393_03.mp4 hỏng (thiếu moov), không thể đăng.",
    action_vi: "Xuất lại video rồi bỏ vào thư mục video.",
  };
  const good = { sku: "GF393", path: "video/clip.mp4", name: "clip.mp4", ok: true, checked: true };

  it("video_watch: the automatic choice and the button answer both go through the check before Mark SKU ready", async () => {
    const wf = await load("video_watch");
    assert.deepEqual(targets(wf, "Video kind"), [["Escape notice"], ["Video buttons"], ["Check video file"]]);
    assert.deepEqual(targets(wf, "Chosen kind"), [["Escape notice"], ["Check video file"]]);
    assert.deepEqual(into(wf, "Check video file").sort(), ["Chosen kind", "Video kind"]);
    assert.deepEqual(targets(wf, "Check video file"), [["Video file check"]]);
    assert.deepEqual(targets(wf, "Video file check"), [["Video file kind"]]);
    assert.deepEqual(nodeOf(wf, "Video file kind").parameters.rules.values.map((r) => r.outputKey), ["use", "broken"]);
    assert.deepEqual(targets(wf, "Video file kind"), [["Mark SKU ready"], ["Save video error"]]);
    // Mark SKU ready (and so the schedule question and the slots) is reached only through the use output of the check.
    assert.deepEqual(into(wf, "Mark SKU ready"), ["Video file kind"]);
    const http = nodeOf(wf, "Check video file");
    assert.equal(http.parameters.url, CHECK_URL);
    assert.deepEqual([http.retryOnFail, http.maxTries, http.waitBetweenTries], [true, 3, 1500]);
    assert.deepEqual(http.parameters.options.response.response, { fullResponse: true, neverError: true });
    const t = { sku: "GF393", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$" };
    assert.deepEqual(bodyOf(http, { "Pick target": t }, { kind: "use", file: { name: "a.mp4", path: "00_source/a.mp4", bytes: 9 } }), { sku: "GF393", path: "00_source/a.mp4", sku_pattern: t.sku_pattern });
  });

  it("video_watch: the broken branch never reaches Mark SKU ready, the slots or the schedule question, and ends in the notice", async () => {
    const wf = await load("video_watch");
    const seen = reach(wf, targets(wf, "Video file kind")[1]);
    for (const name of ["Mark SKU ready", "Track task", "Read brief", "Load slots", "Schedule choice", "Ask schedule", "Reload slots", "Plan slots", "Insert slots", "Mark SKU scheduled"]) {
      assert.ok(!seen.has(name), `${name} is not reachable from a broken file`);
    }
    assert.deepEqual(targets(wf, "Save video error"), [["Broken video notice"]]);
    assert.deepEqual(targets(wf, "Broken video notice"), [["Escape notice"]]);
    assert.ok(seen.has("Send notice"));
    // Only last_error is written, on the row of the SKU in the status it was read in: the status itself never changes.
    const save = nodeOf(wf, "Save video error");
    assert.equal(save.parameters.operation, "update");
    assert.deepEqual(save.parameters.columns.value, { last_error: "={{ $json.last_error }}" });
    assert.deepEqual(save.parameters.filters.conditions, [
      { keyName: "sku", condition: "eq", keyValue: "={{ $('Pick target').first().json.sku }}" },
      { keyName: "status", condition: "eq", keyValue: "={{ $json.status }}" },
    ]);
    assert.equal(save.alwaysOutputData, true, "the notice still runs when the row changed meanwhile");
  });

  it("video_watch Video file check: a good file goes on, a broken one is told once to quiet runs and always to /video or a button", async () => {
    const wf = await load("video_watch");
    const node = nodeOf(wf, "Video file check");
    const target = { sku: "GF393", chat_id: "77", quiet: true };
    const skus = [{ sku: "GF393", status: "waiting_video", last_error: "" }];
    const refs = (over = {}) => ({ "Pick target": target, "Load skus": skus, ...over });
    assert.deepEqual(run(node, refs(), ok(good))[0].json, { kind: "use", file: { name: "clip.mp4", path: "video/clip.mp4" } });
    const first = run(node, refs(), ok(broken))[0].json;
    assert.equal(first.kind, "broken");
    assert.equal(first.notify, true, "a quiet run tells a new broken file");
    assert.equal(first.status, "waiting_video");
    assert.equal(first.last_error, `[video_watch] ${broken.message_vi}`);
    assert.ok(first.text.includes(broken.message_vi) && first.text.includes(broken.action_vi), first.text);
    assert.match(first.text, /^⚠️ SKU GF393: .*Chưa xếp giờ đăng.*\/video GF393\.$/);
    const seenRow = [{ ...skus[0], last_error: first.last_error }];
    assert.equal(run(node, refs({ "Load skus": seenRow }), ok(broken))[0].json.notify, false, "the next quiet run stays silent");
    assert.equal(run(node, refs({ "Load skus": seenRow, "Pick target": { ...target, quiet: false } }), ok(broken))[0].json.notify, true, "/video always answers");
    assert.equal(run(node, refs({ "Load skus": seenRow, "Unpack video choice": { kind: "use", file: {} } }), ok(broken))[0].json.notify, true, "a button answer always hears back");
    assert.equal(run(node, refs({ "Load skus": seenRow }), ok({ ...broken, message_vi: "File video khac.mp4 hỏng (thiếu moov), không thể đăng." }))[0].json.notify, true, "another broken file is new");
    // host_bridge down: the same tagged error as every host_bridge call of video_watch (error_handler alerts).
    assert.throws(() => run(node, refs(), { statusCode: 502 }), /\[sku=GF393\] Lỗi gọi \/files\/check-video: HTTP 502/);
    assert.throws(() => run(node, refs(), { error: { message: "ECONNREFUSED" } }), /\[sku=GF393\] Lỗi gọi \/files\/check-video: ECONNREFUSED/);
    const notice = nodeOf(wf, "Broken video notice");
    assert.deepEqual(run(notice, { "Video file check": first }, {})[0].json, { chat_id: "77", text: first.text });
    assert.deepEqual(run(notice, { "Video file check": { ...first, notify: false } }, {}), []);
  });

  it("launch_runner: the upload (from the plan or after a lookup miss) is reached only through the video check", async () => {
    const wf = await load("launch_runner");
    const steps = targets(wf, "Launch step");
    assert.deepEqual(steps[1], ["Check video file"], "upload output");
    assert.deepEqual(targets(wf, "Feed kind")[1], ["Check video file"], "lookup miss: upload first");
    assert.deepEqual(targets(wf, "Check video file"), [["Video file check"]]);
    assert.deepEqual(targets(wf, "Video file check"), [["Video file failed?"]]);
    assert.deepEqual(targets(wf, "Video file failed?"), [["Failure info"], ["Upload needs record?"]]);
    assert.deepEqual(into(wf, "Upload needs record?"), ["Video file failed?"]);
    assert.equal(nodeOf(wf, "Video file failed?").parameters.conditions.conditions[0].leftValue, "={{ $json.failed }}");
    // Cut the pass output: no upload node is then reachable from the trigger.
    const cut = structuredClone(wf);
    cut.connections["Video file failed?"].main[1] = [];
    const seen = reach(cut, ["Every minute"]);
    // (Send chunk stays reachable through resume: a session that started was checked before its start.)
    for (const name of ["Upload needs record?", "Save upload record", "Start request", "Start on page", "Upload started", "First chunk"]) assert.ok(!seen.has(name), `${name} needs the check`);
    // The failure output goes down the usual tail: lock released, stop with the SKU tag.
    const fail = reach(wf, targets(wf, "Video file failed?")[0]);
    for (const name of ["Release lock (failed)", "Stop launch"]) assert.ok(fail.has(name), name);
    for (const name of ["Upload needs record?", "Start request", "Mark slot used"]) assert.ok(!fail.has(name), name);
    // Camp slots (Task 12) upload nothing and never check a video; the dry run, resume, post and lookup steps do not either.
    assert.ok(!reach(wf, ["Load camp history"]).has("Check video file"), "camp branch");
    for (const start of [steps[0], steps[2], steps[3], steps[5]]) assert.ok(!reach(wf, start).has("Check video file"), start.join());
  });

  it("launch_runner Video file check: a broken file or a host_bridge failure is a failure item with no outbound row to mark", async () => {
    const wf = await load("launch_runner");
    const http = nodeOf(wf, "Check video file");
    assert.equal(http.parameters.url, CHECK_URL);
    assert.deepEqual([http.retryOnFail, http.maxTries, http.waitBetweenTries, http.onError], [true, 3, 1500, "continueRegularOutput"]);
    const pick = { sku: "GF393", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", video_file: "video/clip.mp4" };
    const checkInputs = { video: { name: "clip.mp4", path: "video/clip.mp4", bytes: 5 } };
    assert.deepEqual(bodyOf(http, { "Pick launch": pick, "Check inputs": checkInputs }), { sku: "GF393", path: "video/clip.mp4", sku_pattern: pick.sku_pattern });
    const node = nodeOf(wf, "Video file check");
    const refs = { "Pick launch": pick };
    assert.deepEqual(run(node, refs, ok(good))[0].json, { failed: false });
    assert.deepEqual(run(node, refs, ok({ ...good, path: "video/a.mov", name: "a.mov", checked: false }))[0].json, { failed: false }, ".mov is not checked");
    const bad = run(node, refs, ok(broken))[0].json;
    assert.deepEqual(bad, { failed: true, message_vi: broken.message_vi, action_vi: "Xuất lại video, lưu đè đúng tên video/GF393_03.mp4 trong thư mục SKU.", fail_actions: [] });
    const down = run(node, refs, { statusCode: 502 })[0].json;
    assert.equal(down.failed, true);
    assert.match(down.message_vi, /Lỗi gọi host_bridge \/files\/check-video: HTTP 502/);
    assert.match(down.action_vi, /\/retry GF393/);
    // Failure info marks nothing (no row of the upload exists yet), then Stop launch throws the tagged message.
    const info = run(nodeOf(wf, "Failure info"), { "Check plan": { keys: { video_upload: "GF393:steelman:video_upload:01" } } }, bad);
    assert.deepEqual(info.map((i) => i.json), [{ message_vi: broken.message_vi, action_vi: bad.action_vi, mark: false }]);
    assert.throws(() => run(nodeOf(wf, "Stop launch"), { "Pick launch": pick, "Failure info": info[0].json }, {}), /^Error: \[sku=GF393\] File video GF393_03\.mp4 hỏng/);
  });
});

describe("/intake asks the product facts before the folder moves (INT-1, INT-3, P6 Task 18)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items = [{}]) =>
    new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) }).map((i) => i.json);
  const one = (node, refs, json) => runAll(node, refs, [json])[0];
  const bodyOf = (node, json) => JSON.parse(new Function("$json", `return (${node.parameters.jsonBody.slice(3, -2)});`)(json));
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const into = (wf, name) => Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t.node === name)).map(([from]) => from);
  /** Nodes reachable from `start`; `cut` lists nodes, or edges "from>to", taken out first. */
  const reach = (wf, start, cut = []) => {
    const seen = new Set();
    const queue = [...start];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name) || cut.includes(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out.filter((to) => !cut.includes(`${name}>${to}`)));
    }
    return seen;
  };
  const ok = (body) => ({ statusCode: 200, body });
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
  const KEYS = ["golden_home", "homehub", "steelman", "koko"];
  const base = { sku: "H0414", sku_pattern: PATTERN, chat_id: "7", fanpage_keys: KEYS, reuse_existing_sku: false };
  const settings = [{ key: "age_min_default", value: "18" }, { key: "age_max_default", value: "45" }, { key: "telegram_chat_id", value: "7" }];
  const dialog = { sku: "H0414", sku_pattern: PATTERN, chat_id: "7", fanpage_keys: KEYS, settings: { age_min_default: "18", age_max_default: "45" }, info_text: null, answers: {}, edit: null, notice_vi: "" };
  const cancel = { label: "Huỷ", choice: "cancel" };
  const fanpageQuestion = (keys = KEYS) => ({
    ok: true,
    sku: "H0414",
    done: false,
    question: { field: "fanpages", text_vi: "🗂️ Nhập SKU H0414\nChọn fanpage đăng bài.", buttons: [...keys.map((k) => ({ label: k, choice: `f:${k}` })), { label: "Nhiều trang", choice: "f:*" }, cancel], text_reply: false },
  });
  const priceQuestion = { ok: true, sku: "H0414", done: false, question: { field: "sell_price_usd", text_vi: "🗂️ Nhập SKU H0414\nGõ giá bán bằng USD.", buttons: [cancel], text_reply: true } };
  const promoQuestion = { ok: true, sku: "H0414", done: false, question: { field: "promo", text_vi: "🗂️ Nhập SKU H0414\nKhuyến mãi.", buttons: [{ label: "Không có", choice: "promo:none" }, cancel], text_reply: true } };
  const ageQuestion = { ok: true, sku: "H0414", done: false, question: { field: "ad_age", text_vi: "🗂️ Nhập SKU H0414\nTuổi quảng cáo.", buttons: [{ label: "18–45", choice: "age:default" }, { label: "Sửa", choice: "age:edit" }, cancel], text_reply: false } };
  const values = { fanpages: ["steelman", "koko"], sell_price_usd: 17, promo: "", ad_age_min: 18, ad_age_max: 45, ad_gender: "all" };
  const summary = {
    ok: true,
    sku: "H0414",
    done: true,
    values,
    summary_vi: "📋 Thông tin nhập SKU H0414\n• Fanpage: steelman, koko",
    buttons: [
      { label: "Xác nhận", choice: "confirm" },
      { label: "Sửa fanpage", choice: "edit:fanpages" },
      { label: "Sửa giá", choice: "edit:sell_price_usd" },
      { label: "Sửa KM", choice: "edit:promo" },
      { label: "Sửa tuổi", choice: "edit:ad_age" },
      { label: "Sửa giới tính", choice: "edit:ad_gender" },
      cancel,
    ],
  };
  const DIALOG = [
    "Read inbox info", "Dialog start", "Dialog start kind", "Intake dialog step", "Next intake question", "Intake question", "Intake question kind",
    "Prepare intake approval", "Ask intake info", "Unpack intake answer", "Intake answer kind", "Check intake answer", "Apply intake answer", "Intake answer applied",
    "Reread inbox info", "Check reread inbox", "Reread kind", "Build intake file", "Check intake file", "Intake file kind", "Write inbox info",
    "Check inbox info written", "Inbox info written kind", "Escape intake reply", "Send intake reply",
  ];
  const ask = (wf, response, d = dialog) => one(nodeOf(wf, "Intake question"), { "Intake dialog step": { dialog: d } }, response);

  it("sku_intake: a fresh /intake runs the dialog before Intake folder; the retry of an existing SKU still skips it", async () => {
    const wf = await load("sku_intake");
    assert.deepEqual(targets(wf, "If retry existing SKU"), [["Check existing brief"], ["Read inbox info"]]);
    // The only way into the folder move is the dialog's last step, after the file is written.
    assert.deepEqual(into(wf, "Intake folder"), ["Inbox info written kind"]);
    assert.deepEqual(targets(wf, "Inbox info written kind"), [["Escape intake reply"], ["Intake folder"]]);
    assert.deepEqual(into(wf, "Insert SKU row"), ["Verify intake"]);
    const fresh = targets(wf, "If retry existing SKU")[1];
    for (const gate of ["Ask intake info", "Write inbox info", "Build intake file", "Reread inbox info"]) {
      const seen = reach(wf, fresh, [gate]);
      assert.equal(seen.has("Intake folder") || seen.has("Insert SKU row"), false, `no path around ${gate}`);
    }
    // The intake chain after the folder move is unchanged.
    for (const [from, to] of [
      ["Intake folder", "Verify intake"], ["Verify intake", "Insert SKU row"], ["Insert SKU row", "Prepare info check"], ["Prepare info check", "Check product info text"],
      ["Check product info text", "Parse product info"], ["Verify product info", "Mark analyzing"], ["Mark analyzing", "Send analyzing notice"],
    ]) {
      assert.deepEqual(targets(wf, from), [[to]], from);
    }
    for (const [from, to] of [
      ["Read inbox info", [["Dialog start"]]],
      ["Dialog start", [["Dialog start kind"]]],
      ["Dialog start kind", [["Escape intake reply"], ["Intake dialog step"]]],
      ["Intake dialog step", [["Next intake question"]]],
      ["Next intake question", [["Intake question"]]],
      ["Intake question", [["Intake question kind"]]],
      ["Intake question kind", [["Escape intake reply"], ["Prepare intake approval"]]],
      ["Prepare intake approval", [["Ask intake info"]]],
      ["Ask intake info", [["Unpack intake answer"]]],
      ["Unpack intake answer", [["Intake answer kind"]]],
      ["Check intake answer", [["Apply intake answer"]]],
      ["Apply intake answer", [["Intake answer applied"]]],
      ["Intake answer applied", [["Escape intake reply"], ["Intake dialog step"]]],
      ["Reread inbox info", [["Check reread inbox"]]],
      ["Check reread inbox", [["Reread kind"]]],
      ["Reread kind", [["Escape intake reply"], ["Build intake file"]]],
      ["Build intake file", [["Check intake file"]]],
      ["Check intake file", [["Intake file kind"]]],
      ["Intake file kind", [["Escape intake reply"], ["Write inbox info"]]],
      ["Write inbox info", [["Check inbox info written"]]],
      ["Check inbox info written", [["Inbox info written kind"]]],
      ["Escape intake reply", [["Send intake reply"]]],
    ]) {
      assert.deepEqual(targets(wf, from), to, from);
    }
    assert.deepEqual(nodeOf(wf, "Intake answer kind").parameters.rules.values.map((r) => r.outputKey), ["reply", "confirm", "edit", "answer"]);
    assert.deepEqual(targets(wf, "Intake answer kind"), [["Escape intake reply"], ["Reread inbox info"], ["Intake dialog step"], ["Check intake answer"]]);
  });

  it("sku_intake: Huỷ, expiry and a Sửa never reach Intake folder or Insert SKU row; only Xác nhận does, through the file write", async () => {
    const wf = await load("sku_intake");
    const [replyOut, confirmOut, editOut, answerOut] = targets(wf, "Intake answer kind");
    // Huỷ hẳn and expired come back as an empty reply: the reply branch ends at Telegram.
    assert.deepEqual([...reach(wf, replyOut)], ["Escape intake reply", "Send intake reply"]);
    // A Sửa (and every answer) goes back to the question loop: the next stop is request_approval again, never the folder.
    for (const out of [editOut, answerOut]) {
      const seen = reach(wf, out, ["Ask intake info"]);
      assert.equal(seen.has("Intake folder") || seen.has("Insert SKU row") || seen.has("Write inbox info"), false, String(out));
    }
    // Xác nhận writes product_info.txt first, then reaches the unchanged intake chain.
    const confirmed = reach(wf, confirmOut);
    assert.ok(confirmed.has("Write inbox info") && confirmed.has("Intake folder") && confirmed.has("Insert SKU row"));
    assert.equal(reach(wf, confirmOut, ["Write inbox info"]).has("Intake folder"), false, "the folder moves only after the write");
    // Without the confirm edge the dialog can never move the folder.
    assert.equal(reach(wf, ["Read inbox info"], ["Intake answer kind>Reread inbox info"]).has("Intake folder"), false);
  });

  it("sku_intake: dialog nodes call the Task 17 routes, ask through request_approval, never throw a [sku=] error nor write a table", async () => {
    const wf = await load("sku_intake");
    const approval = (await load("request_approval")).id;
    assert.deepEqual([nodeOf(wf, "Ask intake info").parameters.workflowId.value, nodeOf(wf, "Ask intake info").parameters.options.waitForSubWorkflow], [approval, true]);
    for (const [name, route, retried] of [
      ["Read inbox info", "/files/read-inbox-info", true],
      ["Reread inbox info", "/files/read-inbox-info", true],
      ["Next intake question", "/logic/intake-info-next", true],
      ["Check intake answer", "/logic/intake-info-answer", true],
      ["Build intake file", "/logic/intake-info-file", true],
      ["Write inbox info", "/files/write-inbox-info", false],
    ]) {
      const n = nodeOf(wf, name);
      assert.equal(n.parameters.url, `http://host.docker.internal:8790${route}`, name);
      assert.deepEqual(n.parameters.options.response.response, { fullResponse: true, neverError: true }, name);
      assert.equal(n.onError, "continueRegularOutput", name);
      assert.equal(n.retryOnFail === true, retried, name);
    }
    assert.equal(wf.settings.errorWorkflow, (await load("error_handler")).id);
    for (const name of DIALOG) {
      const n = nodeOf(wf, name);
      assert.notEqual(n.type, "n8n-nodes-base.dataTable", `${name} writes no table`);
      if (n.type === "n8n-nodes-base.code") {
        assert.doesNotMatch(n.parameters.jsCode, /'\[sku=|throw /, `${name}: no row exists yet, a failure is only a reply`);
        const code = n.parameters.jsCode.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
        assert.doesNotMatch(code, /parseFloat|Number\(|\b18\b|\b45\b|\b65\b/, `${name}: no rule or number here (decision 0008)`);
      }
    }
    assert.deepEqual(nodeOf(wf, "Send intake reply").credentials, { telegramApi: { name: "telegram_bot" } });
    assert.deepEqual(bodyOf(nodeOf(wf, "Read inbox info"), base), { sku: "H0414", sku_pattern: PATTERN });
    assert.deepEqual(bodyOf(nodeOf(wf, "Next intake question"), { dialog: { ...dialog, edit: "promo" } }), {
      sku: "H0414", info_text: null, fanpage_keys: KEYS, settings: dialog.settings, answers: {}, edit: "promo", sku_pattern: PATTERN,
    });
    assert.deepEqual(bodyOf(nodeOf(wf, "Check intake answer"), { dialog, answer: { field: "sell_price_usd", choice: null, text: "17" } }), {
      sku: "H0414", field: "sell_price_usd", choice: null, text: "17", fanpage_keys: KEYS, answers: {},
    });
    assert.deepEqual(bodyOf(nodeOf(wf, "Build intake file"), { dialog: { ...dialog, info_text: "x: 1", answers: values } }), {
      sku: "H0414", info_text: "x: 1", answers: values, fanpage_keys: KEYS, settings: dialog.settings, sku_pattern: PATTERN,
    });
    assert.deepEqual(bodyOf(nodeOf(wf, "Write inbox info"), { kind: "write", sku: "H0414", sku_pattern: PATTERN, chat_id: "7", text: "fanpages: koko\n" }), {
      sku: "H0414", text: "fanpages: koko\n", sku_pattern: PATTERN,
    });
  });

  it("sku_intake: Dialog start refuses like /files/intake (SKU folder exists, no inbox folder) with a reply, else opens the dialog", async () => {
    const wf = await load("sku_intake");
    const start = (res, loaded = settings) => one(nodeOf(wf, "Dialog start"), { "Check input and SOP": base, "Load settings": loaded }, res);
    assert.deepEqual(start(ok({ sku: "H0414", inbox_exists: true, sku_exists: false, text: "fanpages: koko\n" })), { kind: "ask", dialog: { ...dialog, info_text: "fanpages: koko\n" } });
    assert.equal(start(ok({ sku: "H0414", inbox_exists: true, sku_exists: false, text: null })).dialog.info_text, null);
    assert.deepEqual(start(ok({ sku: "H0414", inbox_exists: true, sku_exists: true, text: null })), {
      kind: "reply",
      chat_id: "7",
      text: "SKU H0414 đã có thư mục trong sku, host_bridge không ghi đè.\nDùng mã SKU khác, hoặc xóa thư mục cũ bằng tay nếu chắc chắn không cần.",
    });
    assert.deepEqual(start(ok({ sku: "H0414", inbox_exists: false, sku_exists: false, text: null })), {
      kind: "reply",
      chat_id: "7",
      text: "Không có thư mục inbox\\H0414.\nBỏ ảnh, video của SKU vào D:\\camflow\\inbox\\H0414\\ rồi gõ lại /intake H0414.",
    });
    assert.match(start({ error: { message: "ECONNREFUSED" } }).text, /^Không đọc được inbox\\H0414\\product_info\.txt: ECONNREFUSED\. Chưa hỏi gì, chưa chuyển gì/);
    // Settings without the age defaults: host_bridge says so (INTAKE_SETTINGS_AGE_INVALID); nothing is guessed here.
    assert.deepEqual(start(ok({ inbox_exists: true, sku_exists: false, text: null }), []).dialog.settings, {});
    assert.deepEqual(runAll(nodeOf(wf, "Intake dialog step"), {}, [{ kind: "edit", dialog, extra: 1 }]), [{ dialog }]);
  });

  it("sku_intake: Intake question turns host_bridge buttons into request_approval tokens, adds the typed-answer button and Huỷ", async () => {
    const wf = await load("sku_intake");
    const fan = ask(wf, ok(fanpageQuestion()));
    assert.deepEqual(fan.approval_request, {
      sku: "H0414",
      stage: "intake_info",
      text: "🗂️ Nhập SKU H0414\nChọn fanpage đăng bài.",
      buttons: [
        { label: "golden_home", choice: "b0" },
        { label: "homehub", choice: "b1" },
        { label: "steelman", choice: "b2" },
        { label: "koko", choice: "b3" },
        { label: "Nhiều trang", choice: "many" },
      ],
      cancellable: true,
    });
    assert.deepEqual(
      fan.dialog.step.map.map((m) => [m.token, m.choice, m.typed]),
      [["b0", "f:golden_home", false], ["b1", "f:homehub", false], ["b2", "f:steelman", false], ["b3", "f:koko", false], ["many", "f:*", true]],
    );
    assert.deepEqual([fan.kind, fan.dialog.step.done, fan.dialog.step.field], ["ask", false, "fanpages"]);
    const price = ask(wf, ok(priceQuestion));
    assert.deepEqual(price.approval_request.buttons, [{ label: "Gõ giá", choice: "price" }]);
    assert.equal(price.approval_request.cancellable, true);
    // A text typed without the button is not read by telegram_poller, so the question says to press it first.
    assert.equal(price.approval_request.text, "🗂️ Nhập SKU H0414\nGõ giá bán bằng USD.\n👉 Bấm \"Gõ giá\" rồi gõ câu trả lời.");
    assert.doesNotMatch(fan.approval_request.text, /👉/);
    assert.deepEqual(ask(wf, ok(promoQuestion)).approval_request.buttons, [{ label: "Không có", choice: "b0" }, { label: "Gõ khuyến mãi", choice: "promo" }]);
    assert.deepEqual(ask(wf, ok(ageQuestion)).approval_request.buttons, [{ label: "18–45", choice: "b0" }, { label: "Sửa", choice: "agetext" }]);
    // Every token fits request_approval's choice pattern and its button count (9 + Huỷ).
    for (const q of [fanpageQuestion(), priceQuestion, promoQuestion, ageQuestion, summary]) {
      const buttons = ask(wf, ok(q)).approval_request.buttons;
      assert.ok(buttons.length >= 1 && buttons.length <= 9);
      for (const b of buttons) assert.match(b.choice, /^[a-z0-9]{1,16}$/);
    }
    // More fanpages than buttons: only "Nhiều trang" stays and the text says to type the keys.
    const many = ask(wf, ok(fanpageQuestion(Array.from({ length: 9 }, (_, i) => `page${i}`))));
    assert.deepEqual(many.approval_request.buttons, [{ label: "Nhiều trang", choice: "many" }]);
    assert.match(many.approval_request.text, /bấm "Nhiều trang" rồi gõ khóa/);
    assert.equal(ask(wf, ok(fanpageQuestion(Array.from({ length: 8 }, (_, i) => `page${i}`)))).approval_request.buttons.length, 9);
    // A wrong answer before: host_bridge's reason leads the same question, once.
    const again = ask(wf, ok(priceQuestion), { ...dialog, notice_vi: "Giá \"abc\" không phải số dương.\nGõ giá bán bằng USD." });
    assert.match(again.approval_request.text, /^⚠️ Giá "abc" không phải số dương\.\nGõ giá bán bằng USD\.\n\n🗂️ Nhập SKU H0414/);
    assert.equal(again.dialog.notice_vi, "");
    // Refusals and failed calls are replies (no row yet).
    assert.deepEqual(ask(wf, ok({ ok: false, error: { message_vi: "Tuổi quảng cáo mặc định không hợp lệ.", action_vi: "Sửa settings." } })), {
      kind: "reply",
      chat_id: "7",
      text: "Tuổi quảng cáo mặc định không hợp lệ.\nSửa settings.\nThư mục vẫn ở inbox, chưa tạo SKU.",
    });
    assert.match(ask(wf, { statusCode: 400, body: { error: { message_vi: "Thân sai." } } }).text, /^Không hỏi tiếp được khi nhập H0414: Thân sai\./);
    assert.deepEqual(runAll(nodeOf(wf, "Prepare intake approval"), {}, [fan]), [fan.approval_request]);
  });

  it("sku_intake: an already-complete file goes straight to the summary (Xác nhận, five Sửa, Huỷ)", async () => {
    const wf = await load("sku_intake");
    // Dialog start → loop entry → /logic/intake-info-next → Intake question: no other question node sits in between.
    assert.deepEqual(targets(wf, "Dialog start kind")[1], ["Intake dialog step"]);
    const sum = ask(wf, ok(summary), { ...dialog, info_text: "fanpages: steelman, koko\nsell_price_usd: 17\n" });
    assert.equal(sum.approval_request.text, summary.summary_vi);
    assert.deepEqual(sum.approval_request.buttons.map((b) => b.label), ["Xác nhận", "Sửa fanpage", "Sửa giá", "Sửa KM", "Sửa tuổi", "Sửa giới tính"]);
    assert.equal(sum.approval_request.cancellable, true, "Huỷ is request_approval's own last button");
    assert.deepEqual([sum.dialog.step.done, sum.dialog.step.field, sum.dialog.step.values], [true, null, values]);
  });

  it("sku_intake: Unpack intake answer ends quietly on Huỷ hẳn or expiry, confirms, edits one item, or passes the answer on", async () => {
    const wf = await load("sku_intake");
    const unpack = (q, answer) => one(nodeOf(wf, "Unpack intake answer"), { "Intake question": q }, answer);
    const fan = ask(wf, ok(fanpageQuestion()));
    const sum = ask(wf, ok(summary));
    for (const choice of ["cancel", "expired"]) {
      assert.deepEqual(unpack(fan, { choice, text: "" }), { kind: "reply", chat_id: "7", text: "" }, choice);
      assert.deepEqual(unpack(sum, { choice, text: "" }), { kind: "reply", chat_id: "7", text: "" }, choice);
    }
    assert.deepEqual(unpack(sum, { choice: "b0", text: "" }), { kind: "confirm", dialog: { ...sum.dialog, step: null, values } });
    assert.deepEqual(unpack(sum, { choice: "b2", text: "" }), { kind: "edit", dialog: { ...sum.dialog, step: null, edit: "sell_price_usd" } });
    assert.equal(unpack(sum, { choice: "b4", text: "" }).dialog.edit, "ad_age");
    assert.deepEqual(unpack(fan, { choice: "b3", text: "" }), { kind: "answer", dialog: { ...fan.dialog, step: null }, answer: { field: "fanpages", choice: "f:koko", text: null } });
    // A typed answer: telegram_poller asked for the text after the button, so it goes as text without the button's choice.
    assert.deepEqual(unpack(fan, { choice: "many", text: "steelman, koko" }).answer, { field: "fanpages", choice: null, text: "steelman, koko" });
    assert.deepEqual(unpack(ask(wf, ok(priceQuestion)), { choice: "price", text: "19,5" }).answer, { field: "sell_price_usd", choice: null, text: "19,5" });
    assert.deepEqual(unpack(ask(wf, ok(promoQuestion)), { choice: "b0", text: "" }).answer, { field: "promo", choice: "promo:none", text: null });
    assert.deepEqual(unpack(ask(wf, ok(ageQuestion)), { choice: "agetext", text: "25-40" }).answer, { field: "ad_age", choice: null, text: "25-40" });
    assert.match(unpack(fan, { choice: "b9", text: "" }).text, /^Câu trả lời "b9" không có trong câu hỏi nhập H0414\. Thư mục vẫn ở inbox, chưa tạo SKU: gõ lại \/intake H0414\.$/);
  });

  it("sku_intake: Apply intake answer asks the same question again on a wrong answer, else goes on (summary after a Sửa)", async () => {
    const wf = await load("sku_intake");
    const fromSummary = {
      kind: "answer",
      dialog: { ...dialog, answers: { fanpages: ["koko"], sell_price_usd: 17 }, edit: "sell_price_usd" },
      answer: { field: "sell_price_usd", choice: null, text: "abc" },
    };
    const apply = (res) => one(nodeOf(wf, "Apply intake answer"), { "Unpack intake answer": fromSummary }, res);
    const wrong = apply(ok({ ok: false, error: { code: "PRICE_INVALID", message_vi: "Giá \"abc\" không phải số dương.", action_vi: "Gõ giá bán bằng USD." } }));
    assert.deepEqual(wrong, { kind: "next", dialog: { ...fromSummary.dialog, edit: "sell_price_usd", notice_vi: "Giá \"abc\" không phải số dương.\nGõ giá bán bằng USD." } });
    assert.equal(apply({ statusCode: 400, body: { error: { code: "BODY_INVALID", message_vi: "text: quá dài", action_vi: "Gõ ngắn hơn." } } }).dialog.notice_vi, "text: quá dài\nGõ ngắn hơn.");
    const right = apply(ok({ ok: true, answers: { fanpages: ["koko"], sell_price_usd: 19.5 }, awaiting_text: false }));
    assert.deepEqual(right, { kind: "next", dialog: { ...fromSummary.dialog, answers: { fanpages: ["koko"], sell_price_usd: 19.5 }, edit: null, notice_vi: "" } });
    assert.equal(apply(ok({ ok: true, answers: {}, awaiting_text: true })).dialog.edit, "sell_price_usd");
    for (const res of [{ error: { message: "ECONNREFUSED" } }, { statusCode: 500 }]) {
      const out = apply(res);
      assert.equal(out.kind, "reply");
      assert.match(out.text, /^Không đọc được câu trả lời khi nhập H0414: .*Thư mục vẫn ở inbox, chưa tạo SKU/);
    }
  });

  it("sku_intake: Xác nhận reads the inbox again, writes exactly the confirmed values, then hands over to Intake folder", async () => {
    const wf = await load("sku_intake");
    const confirm = { kind: "confirm", dialog: { ...dialog, answers: { fanpages: ["koko"] }, values } };
    const reread = (res) => one(nodeOf(wf, "Check reread inbox"), { "Unpack intake answer": confirm }, res);
    assert.deepEqual(reread(ok({ inbox_exists: true, sku_exists: false, text: "name: Bình\n" })), { kind: "file", dialog: { ...confirm.dialog, info_text: "name: Bình\n", answers: values } });
    assert.match(reread(ok({ inbox_exists: false, sku_exists: false, text: null })).text, /^Không có thư mục inbox\\H0414\./);
    assert.match(reread(ok({ inbox_exists: true, sku_exists: true, text: null })).text, /đã có thư mục trong sku/);
    assert.match(reread({ statusCode: 502 }).text, /Chưa ghi, chưa chuyển gì/);
    const fileOf = (res) => one(nodeOf(wf, "Check intake file"), { "Check reread inbox": reread(ok({ inbox_exists: true, sku_exists: false, text: null })) }, res);
    assert.deepEqual(fileOf(ok({ ok: true, sku: "H0414", text: "fanpages: steelman, koko\n", values })), { kind: "write", sku: "H0414", sku_pattern: PATTERN, chat_id: "7", text: "fanpages: steelman, koko\n" });
    assert.deepEqual(fileOf(ok({ ok: false, error: { message_vi: "Còn thiếu mục fanpages.", action_vi: "Trả lời câu hỏi còn lại." } })), {
      kind: "reply",
      chat_id: "7",
      text: "Còn thiếu mục fanpages.\nTrả lời câu hỏi còn lại.\nChưa ghi, chưa chuyển gì.",
    });
    const write = { kind: "write", sku: "H0414", sku_pattern: PATTERN, chat_id: "7", text: "x" };
    const written = (res) => one(nodeOf(wf, "Check inbox info written"), { "Check intake file": write, "Check input and SOP": base }, res);
    assert.deepEqual(written(ok({ sku: "H0414", path: "product_info.txt", bytes: 1 })), { kind: "go", sku: "H0414", sku_pattern: PATTERN });
    assert.deepEqual(written({ statusCode: 404, body: { error: { code: "INBOX_NOT_FOUND", message_vi: "Không có thư mục inbox\\H0414: không ghi product_info.txt.", action_vi: "Bỏ ảnh vào inbox." } } }), {
      kind: "reply",
      chat_id: "7",
      text: "Không có thư mục inbox\\H0414: không ghi product_info.txt.\nBỏ ảnh vào inbox.\nChưa chuyển thư mục, chưa tạo SKU.",
    });
    assert.match(written({ error: { message: "socket hang up" } }).text, /^Không ghi được inbox\\H0414\\product_info\.txt \(socket hang up\)\.\nChưa chuyển thư mục/);
    // Intake folder takes the go item exactly as it took Check input and SOP before.
    assert.equal(nodeOf(wf, "Intake folder").parameters.jsonBody, "={{ JSON.stringify({ sku: $json.sku, sku_pattern: $json.sku_pattern }) }}");
    assert.deepEqual(runAll(nodeOf(wf, "Escape intake reply"), {}, [{ chat_id: "7", text: "" }, { chat_id: "7", text: "a < b" }]), [{ chat_id: "7", text: "a &lt; b" }]);
  });

  it("request_approval takes every intake question as built (tokens, Huỷ last, up to 9 buttons + Huỷ)", async () => {
    const wf = await load("sku_intake");
    const approval = await load("request_approval");
    const loaded = [{ key: "telegram_chat_id", value: "7" }, { key: "approval_expire_hours", value: "48" }];
    const build = (request) => one(nodeOf(approval, "Build approval"), { "When called": request, "Load settings": loaded }, {});
    for (const q of [fanpageQuestion(Array.from({ length: 8 }, (_, i) => `page${i}`)), priceQuestion, promoQuestion, ageQuestion, summary]) {
      const built = build(ask(wf, ok(q)).approval_request);
      assert.equal(built.stage, "intake_info");
      assert.equal(built.buttons.at(-1).callback_data, `a:${built.approval_id}:cancel`);
    }
  });

  it("telegram_poller: the typed-answer buttons ask for the text, which resumes the same question; Huỷ names the dialog; /intake carries the approvals", async () => {
    const wf = await load("telegram_poller");
    const row = { approval_id: "in000001", sku: "H0414", stage: "intake_info", state: "waiting", resume_url: "http://n8n:5678/webhook-waiting/1?signature=s" };
    const run = (update, rows = [row]) =>
      new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
        (name) => {
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
          if (name === "Load approvals") return { all: () => rows.map((json) => ({ json })) };
          if (name === "Telegram update") return forwardedUpdate(update);
          return { all: () => [] };
        },
        noInput,
      ).map((i) => i.json);
    const press = (choice, update_id, label = choice) => ({
      update_id,
      callback_query: { id: `q${update_id}`, data: `a:in000001:${choice}`, message: { chat: { id: 7 }, message_id: 9, text: "t", reply_markup: { inline_keyboard: [[{ text: label, callback_data: `a:in000001:${choice}` }]] } } },
    });
    const text = (body, update_id) => ({ update_id, message: { chat: { id: 7 }, text: body } });
    // The questions of price / promo / many / agetext ("H0414 · nhập SKU: Gõ …", awaiting_text:<token>:<update_id>), the plain
    // button that resumes at once and the Huỷ confirm naming the dialog come from /logic/route-callback
    // (host_bridge/test/telegram-callback.test.ts, TGL-6). Here: the presses reach it, and the typed answer resumes the question.
    for (const token of ["price", "promo", "many", "agetext", "b2", "cancel", "cancelok"]) {
      const [pressed] = run(press(token, 3));
      assert.deepEqual([pressed.kind, pressed.query.data, pressed.approvals], ["callback_raw", `a:in000001:${token}`, [row]], token);
    }
    for (const token of ["price", "promo", "many", "agetext"]) {
      // The text arrives in the next execution, after Mark awaiting text wrote new_state (TGL-5).
      const [answered] = run(text("19.5", 4), [{ ...row, state: `awaiting_text:${token}:3` }]);
      assert.deepEqual([answered.kind, answered.approval_id, answered.choice, answered.text, answered.resume_url], ["text_answer", "in000001", token, "19.5", "http://localhost:5678/webhook-waiting/1?signature=s"], token);
    }
    // /intake sends the SKU's approvals to /logic/route-command (host_bridge answers intake_waiting while the dialog is open).
    const [command] = run(text("/intake h0414", 5));
    assert.deepEqual([command.kind, command.command, command.arg], ["command", "intake", "h0414"]);
    assert.deepEqual(command.approval_rows, [{ approval_id: "in000001", sku: "H0414", stage: "intake_info", state: "waiting", created_at: undefined }]);
    assert.deepEqual(run(text("/intake h0414", 5), [{ ...row, sku: "GM300" }])[0].approval_rows, []);
    // TGL-3: each update is its own execution; the same-poll guard for two /intake of one SKU is gone with the batch.
    assert.doesNotMatch(nodeOf(wf, "Route updates").parameters.jsCode, /intakeStarted|startingDialog/);
    // Route command passes them on, and host_bridge's text_vi is the reply.
    assert.match(nodeOf(wf, "Route command").parameters.jsonBody, /approval_rows: \$json\.approval_rows/);
    const reply = new Function("$", "$input", nodeOf(wf, "Build reply").parameters.jsCode)(
      (name) =>
        name === "Merge command route"
          ? { item: { json: { kind: "reply", command: "intake_waiting", arg: "H0414", chat_id: "7", text_vi: "SKU H0414 đang chờ trả lời câu hỏi nhập SKU." } } }
          : { all: () => [] },
      { item: { json: {} } },
    ).json;
    assert.deepEqual(reply, { chat_id: "7", text: "SKU H0414 đang chờ trả lời câu hỏi nhập SKU." });
  });

  it("approval_watchdog: an expired /intake question never blocks a SKU and says how to start again", async () => {
    const watchdog = await load("approval_watchdog");
    const old = new Date(Date.now() - 50 * 3600 * 1000).toISOString();
    const recent = new Date(Date.now() - 5 * 3600 * 1000).toISOString();
    const out = runAll(
      nodeOf(watchdog, "Plan"),
      {
        "Load settings": [{ key: "approval_remind_hours", value: "4" }, { key: "approval_expire_hours", value: "48" }, { key: "telegram_chat_id", value: "7" }],
        // Even a stray skus row with the same code is never blocked by the dialog.
        "Load skus": [{ sku: "H0414", status: "images_review" }],
        "Load approvals": [
          { approval_id: "a1", sku: "H0414", stage: "intake_info", state: "awaiting_text:price:3", created_at: old, resume_url: "http://n8n:5678/webhook-waiting/1" },
          { approval_id: "a2", sku: "GM300", stage: "intake_info", state: "waiting", created_at: recent, resume_url: "http://n8n:5678/webhook-waiting/2" },
        ],
      },
      [{}],
    );
    assert.deepEqual([out[0].action, out[0].block, out[0].resume_url], ["expire", false, "http://localhost:5678/webhook-waiting/1"]);
    assert.equal(out[0].text, "⏰ Hết hạn: H0414 · nhập SKU (/intake)\nThư mục vẫn ở inbox, chưa tạo SKU. Gõ /intake H0414 để nhập lại.");
    assert.equal(out[1].text, "⏰ Nhắc: GM300 · /intake đang chờ duyệt 5 giờ.");
  });
});

describe("error_handler still blocks the SKU, the task and the lock when the Telegram alert fails (diagnose 2026-12-09)", () => {
  it("Send alert continues on error, so a Telegram 502 never stops the branches that block and release", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/error_handler.json", import.meta.url)), "utf8"));
    const send = wf.nodes.find((n) => n.name === "Send alert");
    assert.equal(send.onError, "continueRegularOutput");
  });
});

describe("pancake_quick_reply sub-workflow: the /SKU quick reply of the first post on a fanpage (PCK-1, P7 Task 4)", () => {
  const BRIDGE = { httpHeaderAuth: { id: "bTxQuMBtuUO8EsYr", name: "host_bridge_secret" } };
  const PANCAKE = { httpQueryAuth: { id: "wJbWHafVb89MeTE6", name: "pancake_access" } };
  const PANCAKE_API = "=https://pages.fm/api/v1/pages/";
  const OUTBOUND_TABLE = "eo7xGuILjX3x10oM";
  const SETTINGS_TABLE = "ypqrUvm6vQ2RuXtF";
  // Built at run time, so no token-shaped string sits in the repo.
  const TOKEN = "pk" + "FakePancakeToken".repeat(3);
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  async function loadText(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8");
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const input = (items) => {
    const list = Array.isArray(items) ? items : [items];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const runRaw = (node, refs, items = {}) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), input(items));
  const run = (node, refs, items = {}) => runRaw(node, refs, items)[0].json;
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const urlOf = (node) => String(node.parameters.url ?? "");
  const isPancake = (node) => node.type === "n8n-nodes-base.httpRequest" && urlOf(node).includes("pages.fm");
  const isBridge = (node) => node.type === "n8n-nodes-base.httpRequest" && urlOf(node).startsWith("http://host.docker.internal:8790/");
  const routeOf = (node) => urlOf(node).replace("http://host.docker.internal:8790", "");
  // Nodes reachable from `from`, never entering a node of `blocked` (a path that must go through it is cut there).
  const reach = (wf, from, blocked = []) => {
    const seen = new Set();
    const queue = from.filter((name) => !blocked.includes(name));
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of wf.connections[name]?.main ?? []) for (const t of out) if (!blocked.includes(t.node)) queue.push(t.node);
    }
    return seen;
  };
  const ok = (body) => ({ statusCode: 200, body });
  const photos = ["01.png", "02.png", "03.png", "04.png", "05.png", "06.png"];
  const pin = { sku: "H0382", fanpage: "steelman", run_no: 1, dry_run: false, quick_reply_images: "6", sku_pattern: "", timezone: "Asia/Phnom_Penh", now: "2026-12-09T03:04:05.000Z", failed: false };
  const decision = (action, decisionName, extra = {}) => ({
    ok: true,
    key: `H0382:steelman:${action}`,
    run: null,
    decision: decisionName,
    external_id: null,
    row: null,
    record: null,
    dry_run: false,
    message_vi: "",
    ...extra,
  });
  const record = (action, state, external_id) => ({ idempotency_key: `H0382:steelman:${action}`, sku: "H0382", fanpage: "steelman", action, state, external_id });
  const plan = (photosDecision, replyDecision) => ({
    ok: true,
    run: true,
    shortcut: "H0382",
    tag: "TEST",
    photos,
    parts: [
      { kind: "images", count: 6 },
      { kind: "text", text: "intro km" },
      { kind: "text", text: "offer km" },
    ],
    photos_decision: photosDecision,
    quick_reply_decision: replyDecision,
  });
  const dryPlan = plan(
    decision("pancake_photos", "create", { external_id: "DRY_RUN", record: record("pancake_photos", "done", "DRY_RUN"), dry_run: true }),
    decision("pancake_quick_reply", "create", { external_id: "DRY_RUN", record: record("pancake_quick_reply", "done", "DRY_RUN"), dry_run: true }),
  );
  const realPlan = plan(
    decision("pancake_photos", "create", { record: record("pancake_photos", "started", "") }),
    decision("pancake_quick_reply", "create", { record: record("pancake_quick_reply", "started", "") }),
  );
  const asset = (n) => ({ id: `a${n}`, content_id: `c${n}`, fb_id: null, url: `https://content.pancake.vn/${n}.png`, preview_url: `https://content.pancake.vn/${n}.png`, image_data: { width: 1, height: 1 }, mime_type: "image/png", name: `0${n}.png` });

  it("is a sub-workflow with an id, reports to error_handler and saves no execution data (Pancake answers and settings)", async () => {
    const wf = await load("pancake_quick_reply");
    assert.equal(wf.name, "pancake_quick_reply");
    assert.match(wf.id, /^[A-Za-z0-9]{16}$/, "the id stays in the file (push.mjs creates the workflow and writes n8n's id back)");
    const others = ["error_handler", "launch_runner", "meta_ads", "meta_page_post", "task_track", "telegram_poller"];
    for (const other of others) assert.notEqual((await load(other)).id, wf.id, other);
    assert.equal(wf.settings.errorWorkflow, (await load("error_handler")).id);
    assert.equal(wf.settings.errorWorkflow, (await load("meta_ads")).settings.errorWorkflow);
    assert.equal(wf.settings.executionOrder, "v1");
    assert.equal(wf.settings.saveDataSuccessExecution, "none");
    assert.equal(wf.settings.saveDataErrorExecution, "none");
    assert.equal(wf.settings.saveManualExecutions, false);
    assert.equal(wf.settings.saveExecutionProgress, false);
    assert.equal(nodeOf(wf, "When called").type, "n8n-nodes-base.executeWorkflowTrigger");
    assert.equal(nodeOf(wf, "When called").parameters.inputSource, "passthrough");
    assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, "node ids are unique");
    assert.equal(new Set(wf.nodes.map((n) => n.name)).size, wf.nodes.length, "node names are unique");
    for (const [from, c] of Object.entries(wf.connections)) {
      nodeOf(wf, from);
      for (const t of c.main.flat()) nodeOf(wf, t.node);
    }
    assert.ok(!wf.nodes.some((n) => n.type === "n8n-nodes-base.executeCommand"), "no Execute Command node");
    assert.deepEqual(validateWorkflowText(await loadText("pancake_quick_reply"), "pancake_quick_reply.json"), [], "validator: Code parses, retry rules, no token-like string");
  });

  it("calls Pancake with the pancake_access credential only, never twice, and keeps the answer for host_bridge", async () => {
    const wf = await load("pancake_quick_reply");
    const URLS = {
      "Find shortcut": ["GET", `${PANCAKE_API}{{ $('Real decide').first().json.page_id }}/settings`],
      "Upload photo": ["POST", `${PANCAKE_API}{{ $('Real decide').first().json.page_id }}/contents`],
      "Refind shortcut": ["GET", `${PANCAKE_API}{{ $('Real decide').first().json.page_id }}/settings`],
      "Save template": ["POST", `${PANCAKE_API}{{ $('Real decide').first().json.page_id }}/settings`],
    };
    assert.deepEqual(wf.nodes.filter(isPancake).map((n) => n.name).sort(), Object.keys(URLS).sort());
    for (const node of wf.nodes.filter(isPancake)) {
      assert.deepEqual([node.parameters.method, urlOf(node)], URLS[node.name], node.name);
      assert.equal(node.parameters.authentication, "genericCredentialType", node.name);
      assert.equal(node.parameters.genericAuthType, "httpQueryAuth", node.name);
      assert.deepEqual(node.credentials, PANCAKE, node.name);
      assert.ok(!node.retryOnFail, `${node.name} is never sent twice by n8n`);
      assert.equal(node.onError, "continueRegularOutput", node.name);
      assert.deepEqual(node.parameters.options.response.response, { fullResponse: true, neverError: true }, node.name);
      assert.ok(!node.parameters.sendQuery && !node.parameters.sendHeaders, `${node.name}: the token comes from the credential only`);
    }
    // P4: one file per call, multipart field `file`; P5: multipart `changes` + `current_settings_key`; P7: no tag call.
    const upload = nodeOf(wf, "Upload photo").parameters;
    assert.equal(upload.contentType, "multipart-form-data");
    assert.deepEqual(upload.bodyParameters.parameters, [{ parameterType: "formBinaryData", name: "file", inputDataFieldName: "file" }]);
    const save = nodeOf(wf, "Save template").parameters;
    assert.equal(save.contentType, "multipart-form-data");
    assert.deepEqual(save.bodyParameters.parameters, [
      { name: "changes", value: "={{ $json.changes }}" },
      { name: "current_settings_key", value: "={{ $json.current_settings_key }}" },
    ]);
    assert.ok(!/type_id/.test(JSON.stringify(wf.nodes.filter((n) => n.type !== "n8n-nodes-base.code"))), "type_id only travels inside Code nodes (the TEST topic id read by find), never as a fixed value in a node parameter");
    const refind = nodeOf(wf, "Check refind");
    assert.equal(run(refind, {}, { statusCode: 200, body: { ok: true, op: "find", decision: "create", current_settings_key: "k", quick_replies: [], type_id: "t-9" } }).type_id, "t-9");
    assert.equal(run(refind, {}, { statusCode: 200, body: { ok: true, op: "find", decision: "create", current_settings_key: "k", quick_replies: [] } }).type_id, null);
    for (const node of wf.nodes.filter(isBridge)) {
      assert.deepEqual(node.credentials, BRIDGE, node.name);
      assert.equal(node.onError, "continueRegularOutput", node.name);
    }
    assert.deepEqual([...new Set(wf.nodes.filter(isBridge).map(routeOf))].sort(), [
      "/files/check-approved",
      "/files/read-images",
      "/files/read-json",
      "/files/read-sop",
      "/files/read-text",
      "/files/write-json",
      "/logic/pancake-plan",
      "/logic/pancake-reply",
    ]);
    for (const node of wf.nodes.filter((n) => n.type === "n8n-nodes-base.dataTable")) {
      if (node.parameters.dataTableId.value === SETTINGS_TABLE) assert.equal(node.parameters.operation, "get", `${node.name}: settings are only read (pancake_dry_run is never switched)`);
      else assert.equal(node.parameters.dataTableId.value, OUTBOUND_TABLE, `${node.name} writes outbound_actions only`);
    }
    // No token in any parameter outside the Code nodes (they only name access_token in the pattern that hides it).
    for (const node of wf.nodes.filter((n) => n.type !== "n8n-nodes-base.code")) {
      assert.doesNotMatch(JSON.stringify(node.parameters), /access_token|token=/i, node.name);
    }
  });

  it("a dry run reaches no Pancake node, writes the dry-run file and the DRY_RUN rows, and ends in Dry result", async () => {
    const wf = await load("pancake_quick_reply");
    assert.deepEqual(targets(wf, "Plan route"), [["Failure result"], ["Skipped result"], ["Dry decide"], ["Real decide"]]);
    const seen = reach(wf, ["Dry decide"]);
    assert.deepEqual([...seen].filter((name) => isPancake(nodeOf(wf, name))), [], "no pages.fm call on the dry-run branch");
    for (const name of ["Write dry run", "Insert dry photos", "Update dry photos", "Insert dry reply", "Update dry reply", "Dry result", "Failure result"]) assert.ok(seen.has(name), name);
    assert.equal(routeOf(nodeOf(wf, "Write dry run")), "/files/write-json");
    assert.ok(!nodeOf(wf, "Write dry run").retryOnFail, "a file write is not retried");
    assert.deepEqual(targets(wf, "Dry route"), [["Failure result"], ["Write dry run"], ["Dry photos write"]]);
    assert.deepEqual(targets(wf, "Dry written failed?"), [["Failure result"], ["Dry photos write"]]);
    assert.deepEqual(targets(wf, "Dry photos op"), [["Insert dry photos"], ["Update dry photos"], ["Dry reply write"]]);
    assert.deepEqual(targets(wf, "Dry reply op"), [["Insert dry reply"], ["Update dry reply"], ["Dry result"]]);
    for (const name of ["Insert dry photos", "Insert dry reply"]) assert.equal(nodeOf(wf, name).parameters.operation, "insert", name);
    for (const name of ["Update dry photos", "Update dry reply"]) {
      assert.equal(nodeOf(wf, name).parameters.operation, "update", name);
      assert.deepEqual(nodeOf(wf, name).parameters.filters.conditions, [{ keyName: "id", condition: "eq", keyValue: "={{ $json.row_id }}" }], name);
    }
  });

  it("Pancake input reads pancake_dry_run (anything but false is a dry run); the caller can only force a dry run", async () => {
    const wf = await load("pancake_quick_reply");
    const node = nodeOf(wf, "Pancake input");
    const settings = (value) => [{ key: "pancake_dry_run", value }, { key: "quick_reply_images", value: "6" }, { key: "sku_pattern", value: "^[A-Z][A-Z0-9]{2,15}$" }, { key: "timezone", value: "Asia/Phnom_Penh" }];
    const out = run(node, { "When called": { sku: " h0382 ", fanpage: "SteelMan", run_no: 1 }, "Load settings": settings("false") });
    assert.deepEqual({ ...out, now: "t" }, { sku: "H0382", fanpage: "steelman", run_no: 1, dry_run: false, quick_reply_images: "6", sku_pattern: "^[A-Z][A-Z0-9]{2,15}$", timezone: "Asia/Phnom_Penh", now: "t", failed: false });
    const dryOf = (value, forced) => run(node, { "When called": { sku: "H0382", fanpage: "steelman", run_no: 1, ...(forced === undefined ? {} : { dry_run: forced }) }, "Load settings": settings(value) }).dry_run;
    assert.deepEqual([dryOf("false"), dryOf(" FALSE "), dryOf("true"), dryOf(""), dryOf(undefined), dryOf("no")], [false, false, true, true, true, true]);
    assert.deepEqual([dryOf("false", true), dryOf("false", "true"), dryOf("true", false), dryOf("true", "false"), dryOf("false", false)], [true, true, true, true, false]);
    const bad = run(node, { "When called": { sku: "H0382", fanpage: "", run_no: 0 }, "Load settings": [] });
    assert.deepEqual([bad.failed, bad.stage], [true, "input"]);
    assert.match(bad.message_vi, /fanpage/);
    assert.match(bad.message_vi, /run_no/);
  });

  it("Text paths take the Khmer quick reply files of the fanpage from 03_content/checks.json (one or several fanpages)", async () => {
    const wf = await load("pancake_quick_reply");
    const node = nodeOf(wf, "Text paths");
    const single = { ok: true, layout: "single", fanpages: [{ fanpage: "steelman", ok: true, files: ["03_content/post_km.txt", "03_content/quick_reply_1_km.txt", "03_content/quick_reply_2_km.txt"] }] };
    assert.deepEqual(run(node, { "Pancake input": pin, "Read checks": ok({ content: single }) }), { intro_path: "03_content/quick_reply_1_km.txt", offer_path: "03_content/quick_reply_2_km.txt", note_vi: "" });
    const several = {
      ok: true,
      layout: "per_fanpage",
      fanpages: [
        { fanpage: "koko", ok: true, files: ["03_content/koko/post_km.txt", "03_content/koko/quick_reply_1_km.txt", "03_content/koko/quick_reply_2_km.txt"] },
        { fanpage: "steelman", ok: true, files: ["03_content/steelman/post_km.txt", "03_content/steelman/quick_reply_1_km.txt", "03_content/steelman/quick_reply_2_km.txt"] },
      ],
    };
    assert.deepEqual(run(node, { "Pancake input": pin, "Read checks": ok({ content: several }) }), { intro_path: "03_content/steelman/quick_reply_1_km.txt", offer_path: "03_content/steelman/quick_reply_2_km.txt", note_vi: "" });
    const failed = { ok: false, fanpages: [{ fanpage: "steelman", ok: false, files: [] }] };
    const none = run(node, { "Pancake input": pin, "Read checks": ok({ content: failed }) });
    assert.deepEqual([none.intro_path, none.offer_path], ["", ""]);
    assert.match(none.note_vi, /checks\.json/);
    assert.match(run(node, { "Pancake input": pin, "Read checks": { statusCode: 404, body: { error: { message_vi: "Không thấy file" } } } }).note_vi, /checks\.json/);
  });

  it("Plan request sends the approved image names, the final Khmer texts and the outbound rows to /logic/pancake-plan", async () => {
    const wf = await load("pancake_quick_reply");
    const node = nodeOf(wf, "Plan request");
    const fanpages = JSON.stringify({ steelman: { page_code: "SM", facebook_page_id: "1001", pancake_page_id: "1331313046712550" } });
    const rows = [{ id: 7, idempotency_key: "H0382:steelman:pancake_photos", state: "done", external_id: "DRY_RUN" }, {}];
    const refs = {
      "Pancake input": pin,
      "Read fanpages": ok({ text: fanpages }),
      "Text paths": { intro_path: "03_content/quick_reply_1_km.txt", offer_path: "03_content/quick_reply_2_km.txt", note_vi: "" },
      "Read intro": ok({ text: "intro km\n" }),
      "Read offer": ok({ text: "offer km" }),
      "List approved": ok({ approved_names: photos, files: photos.map((p) => `02_images/approved/${p}`) }),
      "Load outbound": rows,
    };
    assert.deepEqual(run(node, refs), {
      failed: false,
      page_id: "1331313046712550",
      note_vi: "",
      body: { sku: "H0382", fanpage: "steelman", run_no: 1, images: photos, quick_reply_images: "6", intro_km: "intro km\n", offer_km: "offer km", rows: [rows[0]], dry_run: false },
    });
    // An unreadable text or image list goes on empty: host_bridge decides (not the first run → skipped; else a clear error).
    const missing = run(node, { ...refs, "Read intro": { statusCode: 404, body: { error: { message_vi: "Không thấy file" } } }, "List approved": { error: { message: "ECONNREFUSED" } } });
    assert.deepEqual([missing.failed, missing.body.intro_km, missing.body.images], [false, "", []]);
    assert.match(missing.note_vi, /quick_reply_1_km|02_images/);
    assert.equal(run(node, { ...refs, "Pancake input": { ...pin, sku_pattern: "^X" } }).body.sku_pattern, "^X");
    const noPage = run(node, { ...refs, "Read fanpages": ok({ text: JSON.stringify({ koko: {} }) }) });
    assert.deepEqual([noPage.failed, noPage.stage], [true, "plan"]);
    assert.match(noPage.message_vi, /steelman/);
    assert.equal(run(node, { ...refs, "Read fanpages": { statusCode: 500 } }).failed, true);
  });

  it("Check plan routes a refusal, a later post run, a dry run and a real run", async () => {
    const wf = await load("pancake_quick_reply");
    const node = nodeOf(wf, "Check plan");
    const refs = { "Pancake input": pin, "Plan request": { note_vi: "" } };
    assert.deepEqual(run(node, refs, ok(realPlan)), { failed: false, route: "real", plan: realPlan });
    assert.equal(run(node, { ...refs, "Pancake input": { ...pin, dry_run: true } }, ok(dryPlan)).route, "dry");
    const later = run(node, refs, ok({ ok: true, run: false, reason: "not_first_run", message_vi: "Lượt đăng 2: mẫu Pancake đã tạo ở lượt 01, không làm lại." }));
    assert.deepEqual([later.route, later.message_vi], ["skipped", "Lượt đăng 2: mẫu Pancake đã tạo ở lượt 01, không làm lại."]);
    const refused = run(node, { ...refs, "Plan request": { note_vi: "không đọc được 03_content/quick_reply_1_km.txt" } }, ok({ ok: false, error: { code: "PANCAKE_TEXT_MISSING", message_vi: "Thiếu văn bản intro_km.", action_vi: "Chạy lại." } }));
    assert.deepEqual([refused.failed, refused.route, refused.stage, refused.error_code], [true, "failed", "plan", "PANCAKE_TEXT_MISSING"]);
    assert.match(refused.message_vi, /Thiếu văn bản intro_km\..*quick_reply_1_km/);
    const down = run(node, refs, { error: { message: "ECONNREFUSED" } });
    assert.deepEqual([down.failed, down.route], [true, "failed"]);
    assert.match(down.message_vi, /host_bridge/);
  });

  it("Dry decide writes one file per new dry run, nothing again for the same slot, and never looks Pancake up", async () => {
    const wf = await load("pancake_quick_reply");
    const node = nodeOf(wf, "Dry decide");
    const refs = { "Pancake input": { ...pin, dry_run: true }, "Check plan": { plan: dryPlan }, "Plan request": { page_id: "1331313046712550", note_vi: "" } };
    const out = run(node, refs);
    assert.equal(out.route, "file");
    // 2026-12-09T03:04:05Z is 10:04:05 in Asia/Phnom_Penh (settings.timezone).
    assert.equal(out.path, "04_launch/dry_run_20261209_100405_pancake.json");
    assert.equal(out.content.shortcut, "H0382");
    assert.equal(out.content.tag, "TEST");
    assert.deepEqual(out.content.photos, photos);
    assert.deepEqual(out.content.parts, dryPlan.parts);
    assert.equal(out.content.pancake_page_id, "1331313046712550");
    assert.deepEqual(out.content.steps.map((s) => [s.action, s.decision, s.external_id]), [["pancake_photos", "create", "DRY_RUN"], ["pancake_quick_reply", "create", "DRY_RUN"]]);
    assert.match(JSON.stringify(out.content), /đặt mã thẻ này của trang/);
    assert.doesNotMatch(JSON.stringify(out.content), /access_token|type_id/);
    const again = run(node, {
      ...refs,
      "Check plan": { plan: plan(decision("pancake_photos", "skip", { external_id: "DRY_RUN", row: { id: 1 } }), decision("pancake_quick_reply", "skip", { external_id: "DRY_RUN", row: { id: 2 } })) },
    });
    assert.deepEqual([again.route, again.path], ["records", null]);
    const stuck = run(node, { ...refs, "Check plan": { plan: plan(decision("pancake_photos", "lookup", { row: { id: 1, state: "started" } }), dryPlan.quick_reply_decision) } });
    assert.deepEqual([stuck.failed, stuck.route, stuck.stage], [true, "failed", "dry_run"]);
    assert.match(stuck.message_vi, /không gửi gì cho Pancake/);
    const noPage = run(node, { ...refs, "Plan request": { page_id: "", note_vi: "" } });
    assert.equal(noPage.route, "file");
    assert.match(noPage.content.warnings_vi.join(" "), /pancake_page_id/);
  });

  it("the dry-run rows are host_bridge's records (DRY_RUN, done): insert a new row, update the row it came from", async () => {
    const wf = await load("pancake_quick_reply");
    const refs = { "Check plan": { plan: dryPlan } };
    const photosRow = run(nodeOf(wf, "Dry photos write"), refs);
    assert.deepEqual({ ...photosRow, created_at: "t", updated_at: "t" }, { op: "insert", row_id: null, ...record("pancake_photos", "done", "DRY_RUN"), payload_summary: "chạy thử · /H0382 · 6 ảnh", created_at: "t", updated_at: "t" });
    const failedBefore = plan(dryPlan.photos_decision, { ...dryPlan.quick_reply_decision, row: { id: 9, state: "failed" } });
    const replyRow = run(nodeOf(wf, "Dry reply write"), { "Check plan": { plan: failedBefore } });
    assert.deepEqual([replyRow.op, replyRow.row_id, replyRow.state, replyRow.external_id], ["update", 9, "done", "DRY_RUN"]);
    const skipped = plan(decision("pancake_photos", "skip", { external_id: "DRY_RUN" }), decision("pancake_quick_reply", "skip", { external_id: "DRY_RUN" }));
    assert.deepEqual(run(nodeOf(wf, "Dry photos write"), { "Check plan": { plan: skipped } }), { op: "none" });
    const result = run(nodeOf(wf, "Dry result"), { "Pancake input": { ...pin, dry_run: true }, "Dry decide": { route: "file", path: "04_launch/dry_run_20261209_100405_pancake.json", content: { warnings_vi: [] } } });
    assert.deepEqual([result.ok, result.stage, result.dry_run, result.dry_run_path], [true, "dry_run", true, "04_launch/dry_run_20261209_100405_pancake.json"]);
    assert.match(result.message_vi, /chạy thử/);
    assert.match(result.message_vi, /đặt thẻ TEST của trang/);
    const same = run(nodeOf(wf, "Dry result"), { "Pancake input": { ...pin, dry_run: true }, "Dry decide": { route: "records", path: null, content: null } });
    assert.equal(same.dry_run_path, null);
    assert.match(same.message_vi, /không ghi thêm/);
  });

  it("the real run reads the shortcut first, writes started before each call and done after, and re-reads before the save", async () => {
    const wf = await load("pancake_quick_reply");
    assert.deepEqual(targets(wf, "Real route"), [["Failure result"], ["Done repair write"], ["Find shortcut"]]);
    const all = reach(wf, ["Real decide"]);
    for (const name of ["Find shortcut", "Upload photo", "Refind shortcut", "Save template", "Mark photos done", "Mark reply done", "Done result"]) assert.ok(all.has(name), name);
    const cut = (blocked) => reach(wf, ["Real decide"], blocked);
    // The shortcut is read before any upload or settings write (rule 2 of data_tables: look the outside up first).
    for (const name of ["Upload photo", "Refind shortcut", "Save template"]) assert.ok(!cut(["Find shortcut"]).has(name), `${name} only after Find shortcut`);
    // pancake_photos started is written (or already there) before any upload; done only after the uploads.
    assert.ok(!cut(["Photos write"]).has("Upload photo"));
    assert.deepEqual(targets(wf, "Photos op"), [["Insert photos started"], ["Update photos row"], ["Photos next"]]);
    // pancake_photos done only past the upload loop, which Photo request leaves after the last file (tested below).
    assert.ok(!cut(["Photo request"]).has("Mark photos done"), "pancake_photos done only after the upload loop");
    assert.ok(reach(wf, ["Upload photo"]).has("Photo request"), "each upload goes back to Photo request for the next file");
    assert.ok(!cut(["Save assets"]).has("Mark photos done"), "the uploaded assets are kept before the row is done (a /retry builds from them)");
    // The settings are read again right before the build, pancake_quick_reply started is written before the save.
    assert.ok(!cut(["Refind shortcut"]).has("Build template") && !cut(["Refind shortcut"]).has("Save template"));
    assert.ok(!cut(["Reply write"]).has("Save template"));
    assert.deepEqual(targets(wf, "Reply op"), [["Insert reply started"], ["Update reply row"], ["Build request"]]);
    assert.ok(!cut(["Save template"]).has("Mark reply done"), "pancake_quick_reply done only after Pancake saved");
    assert.ok(!cut(["Read save"]).has("Mark reply done"), "Pancake's answer is read by host_bridge before done");
    // A failed upload stops before the settings are written (no partial template).
    assert.deepEqual(targets(wf, "Upload failed?"), [["Failure result"], ["Photo request"]]);
    assert.deepEqual(targets(wf, "Photos left?"), [["Read photo"], ["Save assets"]]);
    for (const name of ["Mark photos done", "Mark reply done", "Mark reply found"]) {
      const node = nodeOf(wf, name);
      assert.equal(node.parameters.operation, "update", name);
      assert.deepEqual(node.parameters.filters.conditions.map((c) => [c.keyName, c.keyValue]).slice(1), [["state", "started"]], name);
      assert.equal(node.parameters.columns.value.state, "done", name);
    }
    for (const name of ["Insert photos started", "Insert reply started"]) assert.equal(nodeOf(wf, name).parameters.operation, "insert", name);
  });

  it("a shortcut that already exists stops: nothing uploaded, nothing written to Pancake, rows untouched (unless ours was cut off)", async () => {
    const wf = await load("pancake_quick_reply");
    assert.deepEqual(targets(wf, "Find route"), [["Failure result"], ["Exists result"], ["Mark reply found"], ["Photos write"]]);
    assert.deepEqual(targets(wf, "Refind route"), [["Failure result"], ["Exists result"], ["Reply write"]]);
    assert.deepEqual(targets(wf, "Mark reply found"), [["Exists result"]]);
    const after = reach(wf, ["Exists result", "Mark reply found"]);
    for (const name of after) assert.ok(!isPancake(nodeOf(wf, name)), `${name} is no Pancake call`);
    assert.ok(!after.has("Photos write") && !after.has("Reply write"));
    const node = nodeOf(wf, "Check find");
    const refs = { "Check plan": { plan: realPlan } };
    const exists = run(node, refs, ok({ ok: true, op: "find", decision: "stop", existing_id: "q1", message_vi: "Phím tắt /H0382 đã có trên Pancake (không biết do ai tạo): dừng, không ghi đè." }));
    assert.deepEqual([exists.route, exists.existing_id], ["exists", "q1"]);
    const lookup = plan(realPlan.photos_decision, decision("pancake_quick_reply", "lookup", { row: { id: 3, state: "started" } }));
    assert.equal(run(node, { "Check plan": { plan: lookup } }, ok({ ok: true, op: "find", decision: "stop", existing_id: "q1", message_vi: "x" })).route, "found");
    assert.equal(run(node, refs, ok({ ok: true, op: "find", decision: "create", current_settings_key: "k", quick_replies: [] })).route, "create");
    const bad = run(node, refs, ok({ ok: false, error: { code: "PANCAKE_SETTINGS_INVALID", message_vi: "Không đọc được cài đặt.", action_vi: "Kiểm credential." } }));
    assert.deepEqual([bad.route, bad.stage, bad.error_code], ["failed", "find", "PANCAKE_SETTINGS_INVALID"]);
    const result = run(nodeOf(wf, "Exists result"), { "Pancake input": pin, "Check find": exists }, exists);
    assert.deepEqual([result.ok, result.stage, result.existing_id], [true, "exists", "q1"]);
    assert.match(result.message_vi, /^⚠️ /);
    assert.match(result.message_vi, /không ghi đè/);
    const fromRow = run(nodeOf(wf, "Exists result"), { "Pancake input": pin, "Check find": exists }, { id: 3, state: "done" });
    assert.equal(fromRow.stage, "exists");
    const refind = run(nodeOf(wf, "Check refind"), refs, ok({ ok: true, op: "find", decision: "stop", existing_id: "q2", message_vi: "Phím tắt /H0382 đã có trên Pancake (không biết do ai tạo): dừng, không ghi đè." }));
    assert.equal(refind.route, "exists");
    const fresh = run(nodeOf(wf, "Check refind"), refs, ok({ ok: true, op: "find", decision: "create", current_settings_key: "k2", quick_replies: [{ id: "x", shortcut: "OTHER" }] }));
    assert.deepEqual(fresh, { failed: false, route: "create", current_settings_key: "k2", quick_replies: [{ id: "x", shortcut: "OTHER" }], type_id: null });
  });

  it("Real decide needs the Pancake Page id of fanpages.json and skips a template already done", async () => {
    const wf = await load("pancake_quick_reply");
    const node = nodeOf(wf, "Real decide");
    const refs = { "Pancake input": pin, "Check plan": { plan: realPlan }, "Plan request": { page_id: "1331313046712550" } };
    assert.deepEqual(run(node, refs), { failed: false, route: "find", page_id: "1331313046712550", assets_path: "04_launch/pancake_assets_steelman.json" });
    const empty = run(node, { ...refs, "Plan request": { page_id: "" } });
    assert.deepEqual([empty.failed, empty.route, empty.stage], [true, "failed", "plan"]);
    assert.match(empty.message_vi, /pancake_page_id/);
    assert.match(empty.action_vi, /không phải mã Facebook/);
    assert.equal(run(node, { ...refs, "Plan request": { page_id: "1/../x" } }).failed, true);
    const done = plan(realPlan.photos_decision, decision("pancake_quick_reply", "skip", { external_id: "q9", row: { id: 4, state: "started", external_id: "q9" }, record: record("pancake_quick_reply", "done", "q9") }));
    assert.equal(run(node, { ...refs, "Check plan": { plan: done } }).route, "done");
    const repair = run(nodeOf(wf, "Done repair write"), { "Check plan": { plan: done } });
    assert.deepEqual([repair.op, repair.row_id, repair.state, repair.external_id], ["update", 4, "done", "q9"]);
    const result = run(nodeOf(wf, "Already done result"), { "Pancake input": pin, "Check plan": { plan: done } });
    assert.deepEqual([result.ok, result.stage, result.template_id], [true, "already_done", "q9"]);
  });

  it("photos: started before the uploads (or the kept assets of a finished upload), one call per file, a failure names the file", async () => {
    const wf = await load("pancake_quick_reply");
    const write = nodeOf(wf, "Photos write");
    const fresh = run(write, { "Check plan": { plan: realPlan } });
    assert.deepEqual([fresh.op, fresh.next, fresh.state, fresh.external_id], ["insert", "upload", "started", ""]);
    const retried = plan(decision("pancake_photos", "create", { row: { id: 5, state: "failed" }, record: record("pancake_photos", "started", "") }), realPlan.quick_reply_decision);
    assert.deepEqual([run(write, { "Check plan": { plan: retried } }).op, run(write, { "Check plan": { plan: retried } }).row_id], ["update", 5]);
    const cut = plan(decision("pancake_photos", "lookup", { row: { id: 5, state: "started" } }), realPlan.quick_reply_decision);
    assert.deepEqual([run(write, { "Check plan": { plan: cut } }).op, run(write, { "Check plan": { plan: cut } }).next], ["none", "upload"]);
    const done = plan(decision("pancake_photos", "skip", { external_id: "a1,a2" }), realPlan.quick_reply_decision);
    assert.deepEqual([run(write, { "Check plan": { plan: done } }).op, run(write, { "Check plan": { plan: done } }).next], ["none", "saved"]);
    assert.equal(nodeOf(wf, "Photos next").parameters.conditions.conditions[0].leftValue, "={{ $('Photos write').first().json.next === 'upload' }}");
    assert.deepEqual(targets(wf, "Photos next"), [["Photo request"], ["Read saved assets"]]);

    const request = nodeOf(wf, "Photo request");
    const listed = ok({ approved_names: photos, files: photos.map((p) => `02_images/approved/${p}`) });
    const first = run(request, { "Check plan": { plan: realPlan }, "List approved": listed }, { id: 1 });
    assert.deepEqual(first, { done: false, state: { index: 0, assets: [] }, file: "01.png", path: "02_images/approved/01.png" });
    const last = run(request, { "Check plan": { plan: realPlan }, "List approved": listed }, { state: { index: 6, assets: [1, 2, 3, 4, 5, 6].map(asset) } });
    assert.deepEqual([last.done, last.photo_ids, last.assets.length], [true, "a1,a2,a3,a4,a5,a6", 6]);

    const file = runRaw(nodeOf(wf, "Photo file"), { "Photo request": first }, ok({ sku: "H0382", images: [{ path: "02_images/approved/01.png", mime_type: "image/png", bytes: 3, data_base64: "AAAA" }] }))[0];
    assert.deepEqual(file.json, { failed: false, file: "01.png", state: { index: 0, assets: [] } });
    assert.deepEqual(file.binary, { file: { data: "AAAA", mimeType: "image/png", fileName: "01.png" } });
    const unread = run(nodeOf(wf, "Photo file"), { "Photo request": first }, { statusCode: 404, body: { error: { message_vi: "Không thấy ảnh" } } });
    assert.deepEqual([unread.failed, unread.stage], [true, "upload"]);
    assert.match(unread.message_vi, /01\.png/);

    const check = nodeOf(wf, "Check upload");
    const next = run(check, { "Photo request": first }, ok({ ok: true, op: "upload", asset: asset(1) }));
    assert.deepEqual(next, { failed: false, state: { index: 1, assets: [asset(1)] } });
    const refused = run(check, { "Photo request": first }, ok({ ok: false, error: { code: "PANCAKE_UPLOAD_FAILED", message_vi: "Không tải được 01.png lên kho ảnh Pancake: quota.", action_vi: "Kiểm file." } }));
    assert.deepEqual([refused.failed, refused.stage, refused.error_code], [true, "upload", "PANCAKE_UPLOAD_FAILED"]);
    assert.match(refused.message_vi, /01\.png/);

    const saved = nodeOf(wf, "Check saved assets");
    const kept = { sku: "H0382", fanpage: "steelman", assets: [asset(1), asset(2)], photo_ids: "a1,a2" };
    assert.deepEqual(run(saved, { "Check plan": { plan: done } }, ok({ content: kept })), { failed: false, assets: kept.assets });
    const other = run(saved, { "Check plan": { plan: done } }, ok({ content: { ...kept, photo_ids: "a1,a3" } }));
    assert.deepEqual([other.failed, other.stage], [true, "photos"]);
    assert.match(run(saved, { "Check plan": { plan: done } }, { statusCode: 400, body: { error: { message_vi: "Không thấy file" } } }).message_vi, /pancake_assets|a1,a2/);
  });

  it("the template is built by host_bridge from the fresh settings, saved by Pancake, and its id is the row's external_id", async () => {
    const wf = await load("pancake_quick_reply");
    const build = nodeOf(wf, "Build request");
    const refs = {
      "Check plan": { plan: realPlan },
      "Check refind": { current_settings_key: "k2", quick_replies: [{ id: "x", shortcut: "OTHER" }] },
      "Photos write": { next: "upload" },
      "Photo request": { done: true, assets: [asset(1), asset(2)] },
    };
    const out = run(build, refs);
    assert.match(out.body.new_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual({ ...out.body, new_id: "u" }, { op: "build", shortcut: "H0382", intro_km: "intro km", offer_km: "offer km", assets: [asset(1), asset(2)], quick_replies: [{ id: "x", shortcut: "OTHER" }], current_settings_key: "k2", type_id: null, new_id: "u" });
    const fromFile = run(build, { ...refs, "Photos write": { next: "saved" }, "Check saved assets": { assets: [asset(3)] } });
    assert.deepEqual(fromFile.body.assets, [asset(3)]);
    const built = run(nodeOf(wf, "Check build"), { "Build request": out }, ok({ ok: true, op: "build", quick_replies: [], changes: '{"quick_replies":[]}', current_settings_key: "k2" }));
    assert.deepEqual(built, { failed: false, changes: '{"quick_replies":[]}', current_settings_key: "k2" });
    const saved = run(nodeOf(wf, "Check save"), {}, ok({ ok: true, op: "save", saved: true }));
    assert.deepEqual(saved, { failed: false });
    const refused = run(nodeOf(wf, "Check save"), {}, ok({ ok: false, error: { code: "PANCAKE_SAVE_REFUSED", message_vi: "Pancake không lưu mẫu trả lời nhanh (stale key).", action_vi: "Kiểm trên Pancake." } }));
    assert.deepEqual([refused.failed, refused.stage, refused.error_code], [true, "save", "PANCAKE_SAVE_REFUSED"]);
    assert.equal(nodeOf(wf, "Mark reply done").parameters.columns.value.external_id, "={{ $('Build request').first().json.body.new_id }}");
    assert.equal(nodeOf(wf, "Mark photos done").parameters.columns.value.external_id, "={{ $('Photo request').first().json.photo_ids }}");
    const result = run(nodeOf(wf, "Done result"), { "Pancake input": pin, "Check plan": { plan: realPlan }, "Build request": out, "Photos write": { next: "upload" }, "Photo request": { photo_ids: "a1,a2" } });
    assert.deepEqual([result.ok, result.stage, result.dry_run, result.template_id, result.photo_ids], [true, "created", false, out.body.new_id, "a1,a2"]);
    assert.match(result.message_vi, /Trang chưa có thẻ TEST: nhớ gắn thẻ bằng tay/);
    const tagged = run(nodeOf(wf, "Done result"), { "Pancake input": pin, "Check plan": { plan: realPlan }, "Build request": { body: { ...out.body, type_id: "t-9" } }, "Photos write": { next: "upload" }, "Photo request": { photo_ids: "a1,a2" } });
    assert.match(tagged.message_vi, /Đã gắn thẻ TEST\./);
    assert.doesNotMatch(tagged.message_vi, /bằng tay/);
  });

  it("Pancake answers reach host_bridge cut down to what it reads; no token or URL ever reaches a message", async () => {
    const wf = await load("pancake_quick_reply");
    const leak = `https://pages.fm/api/v1/pages/1/settings?access_token=${TOKEN}`;
    const find = run(nodeOf(wf, "Find reply"), {}, { statusCode: 200, headers: { "set-cookie": "x" }, body: { success: true, settings: { current_settings_key: "k", quick_replies: [{ id: "q", shortcut: "A1" }], page_access_token: TOKEN, other: 1 } } });
    assert.deepEqual(find, { response: { statusCode: 200, body: { success: true, settings: { current_settings_key: "k", quick_replies: [{ id: "q", shortcut: "A1" }] } } } });
    for (const name of ["Find reply", "Refind reply"]) {
      const withTypes = run(nodeOf(wf, name), {}, { statusCode: 200, body: { success: true, settings: { current_settings_key: "k", quick_replies: [], quick_reply_types: [{ id: "t-9", text: "TEST" }], page_access_token: TOKEN } } });
      assert.deepEqual(withTypes.response.body.settings, { current_settings_key: "k", quick_replies: [], quick_reply_types: [{ id: "t-9", text: "TEST" }] }, name);
    }
    const lost = run(nodeOf(wf, "Find reply"), {}, { error: { message: `getaddrinfo ENOTFOUND ${leak}`, code: "ENOTFOUND" } });
    assert.equal(lost.response.statusCode, null);
    assert.doesNotMatch(JSON.stringify(lost), new RegExp(TOKEN));
    assert.doesNotMatch(JSON.stringify(lost), /access_token=|https?:\/\//);
    const echoed = run(nodeOf(wf, "Save reply"), {}, { statusCode: 400, body: { success: false, message: `bad request ${leak}` } });
    assert.doesNotMatch(JSON.stringify(echoed), new RegExp(TOKEN));
    assert.equal(echoed.response.body.success, false);
    const up = run(nodeOf(wf, "Upload reply"), { "Photo file": { file: "01.png" } }, { statusCode: 200, body: { id: "a1", content_id: "c1", content_url: "//content.pancake.vn/1.png", image_data: { width: 1 }, mime_type: "image/png", name: "01.png", extra: TOKEN } });
    assert.equal(up.file, "01.png");
    assert.deepEqual(up.response.body, { id: "a1", content_id: "c1", content_url: "//content.pancake.vn/1.png", image_data: { width: 1 }, mime_type: "image/png", name: "01.png" });
    const failure = run(nodeOf(wf, "Failure result"), { "Pancake input": pin }, { failed: true, stage: "save", message_vi: `Pancake không lưu mẫu (${leak}).`, action_vi: `Thử lại ${leak}`, error_code: "PANCAKE_SAVE_REFUSED" });
    assert.deepEqual([failure.ok, failure.stage, failure.error_code, failure.sku, failure.fanpage, failure.run_no], [false, "save", "PANCAKE_SAVE_REFUSED", "H0382", "steelman", 1]);
    assert.doesNotMatch(failure.message_vi + failure.action_vi, new RegExp(TOKEN));
    assert.doesNotMatch(failure.message_vi + failure.action_vi, /access_token|pages\.fm/);
    for (const node of wf.nodes.filter((n) => n.type === "n8n-nodes-base.code")) assert.doesNotMatch(node.parameters.jsCode, /\bthrow\b/, `${node.name}: the caller (launch_runner) decides; nothing is thrown here`);
  });
});

describe("launch_runner runs pancake_quick_reply after the first post (PCK-1, P7 Task 5)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })) };
  };
  const runAll = (node, refs, items = [{}]) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const run = (node, refs, item) => runAll(node, refs, [item])[0].json;
  const expr = (value, refs, json = {}) => new Function("$", "$json", `return (${value.slice(3, -2)});`)(fake(refs), json);
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  // Nodes reachable from `from`, never entering a node of `blocked` (a path that must go through it is cut there).
  const reach = (wf, from, blocked = []) => {
    const seen = new Set();
    const queue = from.filter((name) => !blocked.includes(name));
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of wf.connections[name]?.main ?? []) for (const t of out) if (!blocked.includes(t.node)) queue.push(t.node);
    }
    return seen;
  };
  const post = { kind: "post", sku: "H0382", fanpage: "steelman", slot_id: 12, run_no: 1, post: 1, task_id: null, dry_run: false, chat_id: "77" };
  const answer = (stage, extra = {}) => ({ ok: true, stage, sku: "H0382", fanpage: "steelman", run_no: 1, dry_run: stage === "dry_run", message_vi: "", ...extra });

  it("Run pancake_quick_reply is a waited sub-workflow call whose failure still goes on (the lock is released)", async () => {
    const wf = await load("launch_runner");
    const sub = await load("pancake_quick_reply");
    assert.equal(sub.id, "4OA6hihfD4R2NbQd");
    const call = nodeOf(wf, "Run pancake_quick_reply");
    assert.equal(call.type, "n8n-nodes-base.executeWorkflow");
    assert.equal(call.typeVersion, 1.1);
    assert.deepEqual(call.parameters, { workflowId: { __rl: true, mode: "id", value: sub.id }, options: { waitForSubWorkflow: true } });
    assert.equal(call.onError, "continueRegularOutput");
    assert.equal(call.alwaysOutputData, true);
    assert.deepEqual(targets(wf, "Pancake request"), [["Run pancake_quick_reply"]]);
    assert.deepEqual(targets(wf, "Run pancake_quick_reply"), [["Check pancake"]]);
    assert.deepEqual(targets(wf, "Check pancake"), [["Pancake failed?"]]);
    assert.deepEqual(targets(wf, "Pancake failed?"), [["Failure info"], ["Mark slot used"]]);
  });

  it("button: the post just made gets its Gửi tin nhắn button, and a failure only warns (the post is up, meta_ads stops before any ad)", async () => {
    const wf = await load("launch_runner");
    const gate = nodeOf(wf, "Button post?").parameters.conditions.conditions[0].leftValue;
    assert.match(gate, /kind !== 'ads'/);
    assert.match(gate, /history_row/);
    // The expression itself, run: a numeric video id passes, a dry run, an ads task or a missing id does not.
    const open = (pick, finish) => new Function("$", "return " + gate.replace(/^=\{\{/, "").replace(/\}\}$/, ""))((name) => ({ first: () => ({ json: name === "Pick launch" ? pick : finish }) }));
    const post = { kind: "post", dry_run: false };
    assert.equal(open(post, { history_row: { post_id: "2202886183639873" } }), true);
    assert.equal(open({ ...post, dry_run: true }, { history_row: { post_id: "2202886183639873" } }), false);
    assert.equal(open({ ...post, kind: "ads" }, { history_row: { post_id: "2202886183639873" } }), false);
    assert.equal(open(post, { history_row: { post_id: "" } }), false);
    assert.equal(open(post, { history_row: { post_id: "abc" } }), false);
    assert.equal(open(post, {}), false);
    const input = run(nodeOf(wf, "Button input"), { "Check inputs": { page_id: 1001 }, "Check finish": { history_row: { post_id: "2202886183639873" } } });
    assert.deepEqual(input, { op: "video_cta", page_id: "1001", video_id: "2202886183639873" });
    const check = nodeOf(wf, "Check button");
    assert.deepEqual(run(check, {}, { stage: "meta", relay: { statusCode: 200, body: { success: true } } }), { notice_vi: null });
    const warn = run(check, {}, { stage: "meta", relay: { statusCode: 400, body: { error: { code: 10, message: "no permission" } } } });
    assert.equal(warn.failed, undefined);
    assert.match(warn.notice_vi, /^⚠️ Chưa gắn được nút "Gửi tin nhắn".*#10/);
    assert.match(run(check, {}, { relay: { statusCode: null, body: null, error: { message: "đứt mạng" } } }).notice_vi, /đứt mạng/);
    const pagePost = (await load("meta_page_post")).id;
    const sub = nodeOf(wf, "Set page button");
    assert.equal(sub.parameters.workflowId.value, pagePost);
    assert.equal(sub.onError, "continueRegularOutput");
    const notice = run(nodeOf(wf, "Build notice"), { "Pick launch": { chat_id: "9" }, "Check finish": { notice_vi: "Đã đăng." }, "Check button": { notice_vi: "⚠️ nút" } });
    assert.equal(notice.text, ["Đã đăng.", "⚠️ nút"].join("\n"));
  });

  it("sits after post_history and before the slot is marked: every way from Check finish to Mark slot used passes Pancake run?", async () => {
    const wf = await load("launch_runner");
    // Changed from History row? → [Save post history | Mark slot used] and Save post history → Mark slot used (P7 Task 5).
    assert.deepEqual(targets(wf, "History row?"), [["Save post history"], ["Button post?"]]);
    assert.deepEqual(targets(wf, "Save post history"), [["Button post?"]]);
    assert.deepEqual(targets(wf, "Button post?"), [["Button input"], ["Pancake run?"]]);
    assert.deepEqual(targets(wf, "Button input"), [["Set page button"]]);
    assert.deepEqual(targets(wf, "Set page button"), [["Check button"]]);
    assert.deepEqual(targets(wf, "Check button"), [["Pancake run?"]]);
    assert.deepEqual(targets(wf, "Pancake run?"), [["Pancake request"], ["Mark slot used"]]);
    const into = Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t.node === "Mark slot used")).map(([name]) => name).sort();
    assert.deepEqual(into, ["Pancake failed?", "Pancake run?"]);
    assert.equal(reach(wf, ["Check finish"], ["Pancake run?"]).has("Mark slot used"), false, "the slot is never marked before the Pancake gate");
    assert.ok(reach(wf, ["Save post history"]).has("Run pancake_quick_reply"));
    for (const name of ["Mark slot used", "Check slot mark", "Update SKU?", "Mark SKU launching", "Camp request", "Release lock", "Build notice"]) {
      assert.equal(reach(wf, [name]).has("Run pancake_quick_reply"), false, `${name} comes after Pancake`);
    }
  });

  it("only a post slot of run 01 goes to Pancake; a camp slot never reaches it and run NN >= 02 skips it", async () => {
    const wf = await load("launch_runner");
    const cond = nodeOf(wf, "Pancake run?").parameters.conditions.conditions;
    assert.equal(cond.length, 1);
    const gate = (target) => expr(cond[0].leftValue, { "Pick launch": target });
    assert.equal(gate(post), true);
    assert.equal(gate({ ...post, run_no: "1" }), true);
    assert.equal(gate({ ...post, kind: undefined }), true, "a post slot of an older host_bridge has no kind");
    assert.equal(gate({ ...post, run_no: 2, task_id: "H0382-post-02" }), false);
    assert.equal(gate({ ...post, run_no: 12 }), false);
    assert.equal(gate({ ...post, kind: "ads" }), false);
    assert.equal(gate({ ...post, kind: "ads", run_no: 2 }), false);
    const campPath = reach(wf, targets(wf, "Camp slot?")[0]);
    assert.ok(campPath.has("Run meta_ads"));
    for (const name of ["Pancake run?", "Pancake request", "Run pancake_quick_reply", "Check pancake"]) assert.equal(campPath.has(name), false, name);
  });

  it("Pancake request sends sku, fanpage, run_no and a dry run that only forces Pancake's dry run", async () => {
    const wf = await load("launch_runner");
    const request = nodeOf(wf, "Pancake request");
    assert.deepEqual(run(request, { "Pick launch": post }, {}), { sku: "H0382", fanpage: "steelman", run_no: 1, dry_run: false });
    assert.deepEqual(run(request, { "Pick launch": { ...post, dry_run: true, run_no: "1" } }, {}), { sku: "H0382", fanpage: "steelman", run_no: 1, dry_run: true });
    assert.equal(run(request, { "Pick launch": { ...post, dry_run: undefined } }, {}).dry_run, false, "an unknown launch dry run leaves Pancake to pancake_dry_run");
  });

  it("Check pancake keeps the post on created, dry run, already done, skipped and an existing shortcut, with the notice line", async () => {
    const wf = await load("launch_runner");
    const check = nodeOf(wf, "Check pancake");
    const refs = { "Pick launch": post };
    const created = run(check, refs, answer("created", { message_vi: "Pancake /H0382 (steelman): đã tạo mẫu trả lời nhanh (6 ảnh, 3 phần). Nhớ gắn thẻ TEST bằng tay trên Pancake." }));
    assert.deepEqual(created, { failed: false, stage: "created", notice_vi: "Pancake /H0382 (steelman): đã tạo mẫu trả lời nhanh (6 ảnh, 3 phần). Nhớ gắn thẻ TEST bằng tay trên Pancake." });
    assert.equal(run(check, refs, answer("created")).notice_vi, "Pancake /H0382: đã tạo mẫu.");
    const dry = run(check, { "Pick launch": { ...post, dry_run: true } }, answer("dry_run", { message_vi: "Pancake /H0382 (steelman): chạy thử, đã ghi 04_launch/dry_run_x_pancake.json." }));
    assert.deepEqual(dry, { failed: false, stage: "dry_run", notice_vi: "Pancake /H0382 (steelman): chạy thử, đã ghi 04_launch/dry_run_x_pancake.json." });
    assert.equal(run(check, refs, answer("dry_run")).notice_vi, "Pancake /H0382: chạy thử.");
    assert.equal(run(check, refs, answer("already_done", { message_vi: "Pancake /H0382 (steelman): mẫu đã tạo ở lần trước (mã t1), không làm lại." })).notice_vi, "Pancake /H0382 (steelman): mẫu đã tạo ở lần trước (mã t1), không làm lại.");
    assert.equal(run(check, refs, answer("already_done")).notice_vi, "Pancake /H0382: đã có.");
    assert.deepEqual(run(check, refs, answer("skipped", { message_vi: "Lượt 02 không làm mẫu." })), { failed: false, stage: "skipped", notice_vi: null });
    // The shortcut is already on Pancake: the post is still done, the notice warns (never overwritten).
    const exists = run(check, refs, answer("exists", { message_vi: "⚠️ Pancake steelman: Phím tắt /H0382 đã có trên Pancake: dừng, không ghi đè." }));
    assert.deepEqual(exists, { failed: false, stage: "exists", notice_vi: "⚠️ Pancake steelman: Phím tắt /H0382 đã có trên Pancake: dừng, không ghi đè." });
    assert.equal(run(check, refs, answer("exists", { message_vi: "Phím tắt đã có." })).notice_vi, "⚠️ Phím tắt đã có.");
    assert.equal(run(check, refs, answer("exists")).notice_vi, "⚠️ Pancake /H0382: đã có mẫu, không ghi đè.");
  });

  it("a Pancake failure, an error of the call, no answer or an unknown stage go to the failure tail with /retry and no new post", async () => {
    const wf = await load("launch_runner");
    const check = nodeOf(wf, "Check pancake");
    const refs = { "Pick launch": post };
    const failed = run(check, refs, { ok: false, stage: "upload", sku: "H0382", fanpage: "steelman", run_no: 1, dry_run: false, error_code: "PANCAKE_UPLOAD_FAILED", message_vi: "Pancake từ chối ảnh 03.png.", action_vi: "Kiểm ảnh 03.png." });
    assert.equal(failed.failed, true);
    assert.deepEqual(failed.fail_actions, [], "the launch rows (video_upload, post) are done: nothing is marked failed");
    assert.match(failed.message_vi, /đã đăng lên steelman/);
    assert.match(failed.message_vi, /Pancake \/H0382/);
    assert.match(failed.message_vi, /Pancake từ chối ảnh 03\.png\./);
    assert.match(failed.action_vi, /^Kiểm ảnh 03\.png\. /);
    assert.match(failed.action_vi, /\/retry H0382/);
    assert.match(failed.action_vi, /không đăng lại bài/);
    for (const item of [{ error: { message: "Workflow does not exist." } }, { error: "Timeout" }, {}, undefined, answer("strange")]) {
      const out = run(check, refs, item);
      assert.equal(out.failed, true, JSON.stringify(item));
      assert.match(out.action_vi, /\/retry H0382/);
    }
    assert.match(run(check, refs, { error: { message: "Workflow does not exist." } }).message_vi, /Workflow does not exist\./);
    assert.match(run(check, refs, {}).message_vi, /không trả kết quả/);
    const dry = run(check, { "Pick launch": { ...post, dry_run: true } }, { ok: false, message_vi: "Lỗi ghi file." });
    assert.match(dry.message_vi, /chạy thử/);
    assert.match(dry.action_vi, /\/retry H0382/);
    // The tail releases the lock and stops with the SKU tag (run 01 has no task): error_handler blocks the SKU, so the slot that
    // stays reserved is not picked every minute; /retry gives the old status back and launch-plan skips the done post.
    assert.ok(reach(wf, ["Failure info"]).has("Release lock (failed)"));
    assert.equal(reach(wf, ["Failure info"]).has("Mark slot used"), false);
    assert.equal(nodeOf(wf, "Release lock (failed)").parameters.columns.value.value, "");
    assert.throws(
      () => runAll(nodeOf(wf, "Stop launch"), { "Pick launch": post, "Failure info": failed }),
      (error) => error.message.startsWith("[sku=H0382] ") && !error.message.includes("[task=") && /\/retry H0382/.test(error.message) && /Pancake/.test(error.message),
    );
  });

  it("the post notice carries the Pancake line before the camp line; no line when Pancake did not run", async () => {
    const wf = await load("launch_runner");
    const notice = nodeOf(wf, "Build notice");
    const finish = { notice_vi: "✅ Đã đăng." };
    assert.deepEqual(run(notice, { "Pick launch": post, "Check finish": finish, "Check pancake": { notice_vi: "⚠️ Pancake steelman: đã có." }, "Check camp": { notice_vi: "📣 camp" } }, {}), { chat_id: "77", text: "✅ Đã đăng.\n⚠️ Pancake steelman: đã có.\n📣 camp" });
    assert.equal(run(notice, { "Pick launch": post, "Check finish": finish, "Check pancake": { notice_vi: null } }, {}).text, "✅ Đã đăng.");
    assert.equal(run(notice, { "Pick launch": { ...post, run_no: 2 }, "Check finish": finish }, {}).text, "✅ Đã đăng.");
  });
});

describe("sku_intake reports the videos moved at intake (VIN-9)", () => {
  async function node(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const wf = JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/sku_intake.json", import.meta.url)), "utf8"));
    return wf.nodes.find((n) => n.name === name);
  }
  const parsed = { statusCode: 200, body: { fields: { fanpages: ["koko"], sell_price_usd: 9 } } };

  it("Verify intake carries videos_note_vi from host_bridge, null when absent", async () => {
    const n = await node("Verify intake");
    const run = (body) =>
      new Function("$", "$input", n.parameters.jsCode)(() => ({ first: () => ({ json: { sku: "GM300" } }) }), { first: () => ({ json: { statusCode: 200, body: { sku: "GM300", source_files: [], ...body } } }) });
    assert.equal(run({ videos_note_vi: "Đã chuyển 1 video sang video" })[0].json.videos_note_vi, "Đã chuyển 1 video sang video");
    assert.equal(run({})[0].json.videos_note_vi, null);
  });

  it("the Telegram notice adds the note on its own line, escaped, and is unchanged without it", async () => {
    const n = await node("Verify product info");
    const run = (ctx) => new Function("$", "$input", n.parameters.jsCode)(() => ({ first: () => ({ json: ctx }) }), { first: () => ({ json: parsed }) })[0].json.ack_text;
    const plain = run({ sku: "GM300", is_retry: false });
    assert.equal(plain, "⏳ Đã nhận GM300 (koko, $9) — AI đang phân tích ảnh sản phẩm...");
    assert.equal(run({ sku: "GM300", is_retry: false, videos_note_vi: null }), plain);
    const withNote = run({ sku: "GM300", is_retry: false, videos_note_vi: "Đã chuyển 1 video sang video; bỏ qua 1: a<b>.mp4 (sai tên)" });
    assert.equal(withNote, `${plain}\n🎞 Đã chuyển 1 video sang video; bỏ qua 1: a&lt;b&gt;.mp4 (sai tên)`);
  });
});

describe("image_round cleans the Flow watermark right after the round's images arrive (WMK-6, WMK-12, Task 9)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  async function loadText(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8");
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  /** Fake `$`: an array value is every item of that node, anything else is its single item; an unknown name fails the test. */
  const fake = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = Array.isArray(refs[name]) ? refs[name] : [refs[name]];
    return { first: () => ({ json: list[0] }), all: () => list.map((json) => ({ json })), item: { json: list[0] } };
  };
  const runAll = (node, refs, items) => new Function("$", "$input", node.parameters.jsCode)(fake(refs), { first: () => ({ json: items[0] }), all: () => items.map((json) => ({ json })) });
  const bodyOf = (node, refs, json) => JSON.parse(new Function("$", "$json", `return (${node.parameters.jsonBody.slice(3, -2)});`)(fake(refs), json));
  const errorOf = (fn) => {
    try {
      fn();
    } catch (error) {
      return error.message;
    }
    return "";
  };
  /** Nodes reachable from `start` without passing through `blocked`. */
  const reachable = (wf, start, blocked) => {
    const seen = new Set();
    const queue = [start];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name) || name === blocked) continue;
      seen.add(name);
      for (const out of wf.connections[name]?.main ?? []) for (const t of out ?? []) queue.push(t.node);
    }
    return seen;
  };

  const ctx = { sku: "H0422", round: 2, sku_pattern: "p", watermark_removal_enabled: true };
  const generated = { 2: "02_images/round_2/image_S2.png", 5: "02_images/round_2/image_S5.png" };
  const kept = ["02_images/round_2/image_S1.png", "02_images/round_2/image_S3.png", "02_images/round_2/image_S4.png", "02_images/round_2/image_S6.png"];
  const sent = { sku: "H0422", files: [generated[2], generated[5], ...kept], enabled: true, sku_pattern: "p" };
  const result = (file, outcome, extra = {}) => ({ file, width: 2048, height: 2048, kind: "sparkle", outcome, ms: 900, ...extra });

  it("the clean step sits right after Flow is done and before Match round files; no image reader is reachable without it", async () => {
    const wf = await load("image_round");
    assert.deepEqual(targets(wf, "If flow done")[0], ["Save flow done"]);
    assert.deepEqual(targets(wf, "Save flow done"), [["Build clean watermarks body"]]);
    assert.deepEqual(targets(wf, "Build clean watermarks body"), [["Clean watermarks"]]);
    assert.deepEqual(targets(wf, "Clean watermarks"), [["Check clean watermarks"]]);
    assert.deepEqual(targets(wf, "Check clean watermarks"), [["Expand scene stats"]]); // IMG-5: one item per scene, then If scene row exists
    // Nothing that reads, orders, scores or returns the round's images can be reached from the trigger around the check.
    const around = reachable(wf, "When called", "Check clean watermarks");
    for (const reader of ["Match round files", "Collect round images", "Read scoring image sizes", "Score batch", "Build round output"]) {
      assert.ok(!around.has(reader), `${reader} is reachable without Check clean watermarks`);
      assert.ok(reachable(wf, "Check clean watermarks", null).has(reader), `${reader} follows Check clean watermarks`);
    }
    // ...and the clean step itself only runs once Flow is done.
    assert.ok(!reachable(wf, "When called", "Save flow done").has("Clean watermarks"));
  });

  it("Clean watermarks calls host_bridge like the other bridge nodes and retries a dropped connection (safe to repeat)", async () => {
    const wf = await load("image_round");
    const n = nodeOf(wf, "Clean watermarks");
    assert.equal(n.type, "n8n-nodes-base.httpRequest");
    assert.equal(n.parameters.method, "POST");
    assert.match(n.parameters.url, /^http:\/\/host\.docker\.internal:8790\/files\/clean-watermarks$/);
    assert.equal(n.parameters.genericAuthType, "httpHeaderAuth");
    assert.equal(n.credentials.httpHeaderAuth.name, "host_bridge_secret");
    assert.deepEqual(n.parameters.options.response.response, { fullResponse: true, neverError: true });
    assert.ok(n.parameters.options.timeout >= 60000, "20 images at up to 2 s each fit in the timeout");
    assert.deepEqual([n.retryOnFail, n.maxTries, n.waitBetweenTries], [true, 3, 1500]);
    assert.equal(n.executeOnce, true);
    assert.deepEqual(bodyOf(n, {}, { clean_watermarks_body: sent }), sent);
  });

  it("Build clean watermarks body sends the round's new and kept images once, with the switch from settings", async () => {
    const wf = await load("image_round");
    const n = nodeOf(wf, "Build clean watermarks body");
    assert.ok(n.parameters.jsCode.startsWith("const TASK_TAG = "));
    const refs = (over = {}) => ({
      "When called": { sku: "H0422" },
      "Build round context": ctx,
      "Save flow done": { done: true, generated_by_shot: generated },
      "Verify prepare round": { kept_files: kept },
      ...over,
    });
    assert.deepEqual(runAll(n, refs(), [{}])[0].json.clean_watermarks_body, sent);
    // Switch off: the body says so (host_bridge then flags instead of cleaning).
    assert.equal(runAll(n, refs({ "Build round context": { ...ctx, watermark_removal_enabled: false } }), [{}])[0].json.clean_watermarks_body.enabled, false);
    assert.equal(runAll(n, refs({ "Build round context": { ...ctx, watermark_removal_enabled: undefined } }), [{}])[0].json.clean_watermarks_body.enabled, false);
    // Round 1: no kept images; backslashes and duplicates are folded.
    const round1 = runAll(n, refs({ "Save flow done": { generated_by_shot: { 1: "02_images\\round_1\\image_S1.png", 2: null } }, "Verify prepare round": { kept_files: ["02_images/round_1/image_S1.png"] } }), [{}]);
    assert.deepEqual(round1[0].json.clean_watermarks_body.files, ["02_images/round_1/image_S1.png"]);
    // No image at all: stop with the tags rather than send an empty list.
    assert.match(
      errorOf(() => runAll(n, refs({ "When called": { sku: "H0422", task_id: "H0422-images-02" }, "Save flow done": { generated_by_shot: {} }, "Verify prepare round": { kept_files: [] } }), [{}])),
      /^\[sku=H0422\] \[task=H0422-images-02\] .*dấu Flow/,
    );
  });

  it("Check clean watermarks pairs each sent file with its outcome and stops the round, tagged, when the call fails", async () => {
    const wf = await load("image_round");
    const n = nodeOf(wf, "Check clean watermarks");
    assert.ok(n.parameters.jsCode.startsWith("const TASK_TAG = "));
    const refs = (called = { sku: "H0422" }) => ({ "When called": called, "Build round context": ctx, "Build clean watermarks body": { clean_watermarks_body: sent } });
    const images = sent.files.map((file, i) => (i === 1 ? result(file, "uncertain") : i === 2 ? result(file, "ai_pill_detected", { kind: "ai_pill" }) : result(file, "removed")));
    const out = runAll(n, refs(), [{ statusCode: 200, body: { sku: "H0422", images } }]);
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].json.watermark_images, sent.files.map((file, i) => ({ file, outcome: i === 1 ? "uncertain" : i === 2 ? "ai_pill_detected" : "removed" })));
    // The switch off: the reason travels on to the review note.
    const disabled = runAll(n, refs(), [{ statusCode: 200, body: { images: sent.files.map((file) => result(file, "uncertain", { reason: "disabled" })) } }]);
    assert.deepEqual(disabled[0].json.watermark_images[0], { file: sent.files[0], outcome: "uncertain", reason: "disabled" });
    // Failures are never skipped quietly: network, HTTP, host_bridge error, ok=false, missing or short answer.
    const tagged = refs({ sku: "H0422", task_id: "H0422-images-02" });
    assert.match(errorOf(() => runAll(n, tagged, [{ statusCode: 500, error: { message: "socket hang up" } }])), /^\[sku=H0422\] \[task=H0422-images-02\] .*clean-watermarks.*socket hang up/);
    assert.match(errorOf(() => runAll(n, refs(), [{ statusCode: 502, body: {} }])), /^\[sku=H0422\] .*clean-watermarks.*HTTP 502/);
    const coded = errorOf(() => runAll(n, refs(), [{ statusCode: 404, body: { error: { code: "SKU_FILE_NOT_FOUND", message_vi: "Không thấy ảnh \"image_S2.png\"", action_vi: "Kiểm thư mục vòng." } } }]));
    assert.match(coded, /^\[sku=H0422\] \{/);
    const parsed = JSON.parse(coded.slice("[sku=H0422] ".length));
    assert.equal(parsed.code, "SKU_FILE_NOT_FOUND");
    assert.match(parsed.message_vi, /dấu Flow.*Không thấy ảnh 'image_S2\.png'/);
    assert.equal(parsed.action_vi, "Kiểm thư mục vòng.");
    assert.match(errorOf(() => runAll(n, refs(), [{ statusCode: 200, body: { ok: false, images } }])), /^\[sku=H0422\] .*clean-watermarks/);
    assert.match(errorOf(() => runAll(n, refs(), [{ statusCode: 200, body: { images: images.slice(0, 3) } }])), /^\[sku=H0422\] .*3.*6/);
    assert.match(errorOf(() => runAll(n, refs(), [{ statusCode: 200, body: { images: images.map((img, i) => (i === 4 ? { ...img, outcome: "" } : img)) } }])), /^\[sku=H0422\] .*image_S4\.png/);
  });

  it("Validate input and config turns the switch on only for settings.watermark_removal = on; missing or anything else is off", async () => {
    const wf = await load("image_round");
    const n = nodeOf(wf, "Validate input and config");
    const sop = { statusCode: 200, body: { text: "x" } };
    const enabledFor = (rows) =>
      runAll(
        n,
        { "When called": { sku: "GF393" }, "Read image rules": sop, "Read script prompt": sop, "Read score prompt": sop, "Load skus": [{ sku: "GF393" }], "Load settings": rows },
        [{ statusCode: 200, body: { ok: true, config: { sku: "GF393", round: 1 } } }],
      )[0].json.watermark_removal_enabled;
    const row = (value) => [{ key: "images_per_set", value: "6" }, { key: "watermark_removal", value }];
    assert.equal(enabledFor(row("on")), true);
    assert.equal(enabledFor(row(" ON ")), true);
    assert.equal(enabledFor(row("off")), false);
    assert.equal(enabledFor(row("")), false);
    assert.equal(enabledFor(row("true")), false);
    assert.equal(enabledFor(row("yes")), false);
    assert.equal(enabledFor([{ key: "images_per_set", value: "6" }]), false);
    // An empty settings table still gives Load settings one empty item (alwaysOutputData).
    assert.equal(enabledFor([{}]), false);
  });

  it("Collect round images numbers each round image's outcome 1..N in review order, and stops if an image skipped the clean step", async () => {
    const wf = await load("image_round");
    const n = nodeOf(wf, "Collect round images");
    const ordered = ["02_images/round_2/image_S1.png", generated[2], "02_images/round_2/image_S3.png", "02_images/round_2/image_S4.png", generated[5], "02_images/round_2/image_S6.png"];
    const cleaned = sent.files.map((file) => ({ file, outcome: file === generated[5] ? "uncertain" : "removed" }));
    const refs = (images, called = { sku: "H0422" }) => ({ "When called": called, "Build round context": ctx, "Check clean watermarks": { watermark_images: images } });
    const matched = { statusCode: 200, body: { ok: true, ordered_round_files: ordered, all_image_paths: ["r.jpg", ...ordered], max_total_bytes: 1 } };
    const out = runAll(n, refs(cleaned), [matched])[0].json;
    assert.deepEqual(out.watermarks, ordered.map((file, i) => ({ index: i + 1, outcome: file === generated[5] ? "uncertain" : "removed" })));
    const withReason = runAll(n, refs(cleaned.map((c) => ({ ...c, outcome: "uncertain", reason: "disabled" }))), [matched])[0].json;
    assert.deepEqual(withReason.watermarks[0], { index: 1, outcome: "uncertain", reason: "disabled" });
    assert.match(
      errorOf(() => runAll(n, refs(cleaned.filter((c) => c.file !== generated[5]), { sku: "H0422", task_id: "H0422-images-02" }), [matched])),
      /^\[sku=H0422\] \[task=H0422-images-02\] .*image_S5\.png/,
    );
  });

  it("Build round output returns the watermarks next to the round files", async () => {
    const wf = await load("image_round");
    const n = nodeOf(wf, "Build round output");
    const watermarks = [{ index: 1, outcome: "removed" }, { index: 2, outcome: "uncertain", reason: "disabled" }];
    const out = runAll(
      n,
      {
        "When called": { sku: "H0422" },
        "Build round context": { sku: "H0422", round: 2, shots_to_make: [2] },
        "Prepare script write": { scene_id: "s1", scene_description_vi: "bàn", script: { story_vi: "x" } },
        "Collect round images": { ordered_round_files: ["a.png", "b.png"], watermarks },
        "Prepare write scores": { scores: { images: [] } },
      },
      [{ statusCode: 200, body: {} }],
    )[0].json;
    assert.deepEqual(out.round_files, ["a.png", "b.png"]);
    assert.deepEqual(out.watermarks, watermarks);
  });

  it("image_generation passes the round's watermarks to /logic/round-note; an older round result without them sends []", async () => {
    const wf = await load("image_generation");
    const n = nodeOf(wf, "Round note");
    const watermarks = [{ index: 2, outcome: "uncertain" }, { index: 5, outcome: "ai_pill_detected" }];
    const loop = (roundResult) => ({ "Approval loop state": { round: 2, max_image_rounds: 10, round_result: roundResult } });
    const sizes = { statusCode: 200, body: { images: [] } };
    assert.deepEqual(bodyOf(n, loop({ round_files: [], watermarks }), sizes).watermarks, watermarks);
    assert.deepEqual(bodyOf(n, loop({ round_files: [] }), sizes).watermarks, []);
    assert.deepEqual(bodyOf(n, loop(undefined), sizes).watermarks, []);
  });

  it("every $('…') reference and connection in image_round and image_generation names a node that exists; both files validate", async () => {
    for (const name of ["image_round", "image_generation"]) {
      const text = await loadText(name);
      assert.deepEqual(validateWorkflowText(text, `${name}.json`), [], name);
      const wf = JSON.parse(text);
      const names = new Set(wf.nodes.map((n) => n.name));
      for (const node of wf.nodes) {
        for (const match of JSON.stringify(node.parameters).matchAll(/\$\('([^']+)'\)/g)) {
          assert.ok(names.has(match[1]), `${name}/${node.name} → $('${match[1]}')`);
        }
      }
      for (const [from, conn] of Object.entries(wf.connections)) {
        assert.ok(names.has(from), `${name}: ${from}`);
        for (const out of conn.main) for (const t of out ?? []) assert.ok(names.has(t.node), `${name}: ${from} → ${t.node}`);
      }
    }
  });
});

describe("telegram_poller writes the sku verdict and cancels any unfinished task (KQT-2, 3, 8, 9, 10; Task 8)", () => {
  async function load(name = "telegram_poller") {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => (out ?? []).map((t) => t.node));
  const keysOf = (wf) => nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
  const outOf = (wf, kind) => targets(wf, "Route kind")[keysOf(wf).indexOf(kind)];
  const expr = (value) => value.replace(/^=\{\{|\}\}$/g, "");
  /** $('…') of the nodes a Code node or an expression reads; `{ isExecuted: false }` is a node that did not run. */
  const refsOf = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    if (refs[name]?.isExecuted === false) return refs[name];
    const list = (Array.isArray(refs[name]) ? refs[name] : [refs[name]]).map((json) => ({ json }));
    return { isExecuted: true, first: () => list[0], all: () => list, item: list[0] };
  };
  const runCode = (wf, name, refs, items) => {
    const list = items.map((json) => ({ json }));
    const input = { first: () => list[0], all: () => list, item: list[0] };
    const out = new Function("$", "$input", "$json", nodeOf(wf, name).parameters.jsCode)(refsOf(refs), input, list[0]?.json);
    return (Array.isArray(out) ? out : [out]).map((i) => i.json);
  };
  const condOf = (wf, name, refs = {}) => (json) => new Function("$json", "$", `return (${expr(nodeOf(wf, name).parameters.conditions.conditions[0].leftValue)});`)(json, refsOf(refs));
  const value = (template, json, refs = {}) => new Function("$json", "$", `return (${expr(template)});`)(json, refsOf(refs));
  const reach = (wf, starts) => {
    const seen = new Set();
    const queue = [...starts];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    return seen;
  };
  const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
  const LOCAL = "http://localhost:5678/webhook-waiting/5?signature=s";
  const SKUS_TABLE = "3fue6piiRntYFHx5";
  const SLOTS_TABLE = "TQBMGpleXYmO6VY6";
  const APPROVALS_TABLE = "fgKZBRokJTUgb23H";
  // H0807-post-01 (running, two reserved slots, the video question still open, SKU at launching): closed here.
  const TASK = {
    update_id: 21,
    chat_id: "7",
    kind: "cancel_task",
    sku: "H0807",
    task_id: "H0807-post-01",
    type: "post",
    run_no: 1,
    changes: [{ type: "post", run_no: 1, status: "cancelled", step: "launching", last_error: "Bắp Đại Ca huỷ bằng /cancel ở bước launching." }],
    release_slot_ids: [31, 32],
    close_approval_ids: ["vid00807"],
    sku_update: { expect_status: "launching", status: "cancelled", last_error: "Bắp Đại Ca huỷ luồng chính ở bước launching bằng /cancel (KQT)." },
    text_vi: "🛑 Đã huỷ lượt đăng 01 của H0807: task đóng hẳn <không làm bước sau>.",
  };
  // A task whose image review is still open: the Huỷ hẳn of that review.
  const REVIEW = { update_id: 22, chat_id: "7", kind: "cancel_approval", sku: "H0316", approval_id: "img00316", stage: "images", resume_url: LOCAL, message_id: 88, type: "images", run_no: 1, release_slot_ids: [] };

  it("Route kind sends verdict, messages, cancel_approval and cancel_task to their branches; retry_task stays last, the fallback ends", async () => {
    const wf = await load();
    const rules = nodeOf(wf, "Route kind").parameters.rules.values;
    const keys = keysOf(wf);
    for (const kind of ["verdict", "messages", "cancel_approval", "cancel_task"]) {
      const rule = rules[keys.indexOf(kind)];
      assert.ok(rule, kind);
      assert.deepEqual([rule.conditions.conditions[0].leftValue, rule.conditions.conditions[0].rightValue], ["={{ $json.kind }}", kind]);
    }
    assert.equal(new Set(rules.map((r) => r.conditions.conditions[0].id)).size, rules.length, "condition ids stay unique");
    assert.equal(keys.at(-1), "retry_task");
    assert.deepEqual(outOf(wf, "verdict"), ["Save verdict"]);
    assert.deepEqual(outOf(wf, "messages"), ["Menu messages"]);
    assert.deepEqual(outOf(wf, "cancel_approval"), ["Release slots?"]);
    assert.deepEqual(outOf(wf, "cancel_task"), ["Release slots?"]);
    assert.deepEqual(outOf(wf, "retry_task"), ["Retried task change", "Route retry task"]);
    assert.equal(targets(wf, "Route kind").length, keys.length + 1);
    assert.deepEqual(targets(wf, "Route kind")[keys.length], [], "a noop answered the webhook before Route kind and ends there");
  });

  it("/cancel reaches /logic/route-command with the SKU's tasks, open approvals, slots (with id), launch_lock, meta_dry_run and skus row", async () => {
    const wf = await load();
    const approvals = [
      { approval_id: "img00807", sku: "H0807", stage: "images", state: "answered", created_at: "2026-12-10T08:00:00Z", resume_url: "http://n8n:5678/webhook-waiting/1?signature=s", telegram_message_id: 70 },
      { approval_id: "vid00807", sku: "H0807", stage: "video_choice", state: "waiting", created_at: "2026-12-11T08:00:00Z", resume_url: "http://n8n:5678/webhook-waiting/2?signature=s", telegram_message_id: 71 },
      { approval_id: "pst00807", sku: "H0807", stage: "content", state: "awaiting_text:fb:30", created_at: "2026-12-11T09:00:00Z", resume_url: "http://n8n:5678/webhook-waiting/3?signature=s", telegram_message_id: 72 },
      { approval_id: "img00316", sku: "H0316", stage: "images", state: "waiting", created_at: "2026-12-11T08:00:00Z", resume_url: "http://n8n:5678/webhook-waiting/4?signature=s", telegram_message_id: 73 },
    ];
    const skus = [{ sku: "H0807", status: "launching" }, { sku: "H0316", status: "blocked" }];
    const tasks = [{ task_id: "H0807-post-01", sku: "H0807", type: "post", run_no: 1, status: "running" }, { task_id: "H0316-images-01", sku: "H0316", type: "images", run_no: 1, status: "waiting" }];
    const route = (text) =>
      new Function("$", "$input", nodeOf(wf, "Route updates").parameters.jsCode)(
        (name) => {
          if (name === "Telegram update") return forwardedUpdate({ update_id: 21, message: { chat: { id: 7 }, text } });
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }, { json: { key: "sku_pattern", value: PATTERN } }] };
          if (name === "Load approvals") return { all: () => approvals.map((json) => ({ json })) };
          if (name === "Load skus") return { all: () => skus.map((json) => ({ json })) };
          if (name === "Load tasks") return { all: () => tasks.map((json) => ({ json })) };
          if (name === "Menu route") return { isExecuted: false };
          return { all: () => [] };
        },
        noInput,
      )[0].json;
    const cancel = route("/cancel h0807 post 01 confirm");
    assert.deepEqual([cancel.kind, cancel.command, cancel.arg], ["command", "cancel", "h0807 post 01 confirm"]);
    assert.deepEqual(cancel.sku_row, skus[0]);
    assert.deepEqual(cancel.task_rows, [tasks[0]]);
    // Only rows that can still be open (planTaskCancel reads open ones), with what the Huỷ hẳn of a review needs.
    assert.deepEqual(cancel.approval_rows, [approvals[1], approvals[2]]);
    const settings = [{ key: "meta_dry_run", value: "false" }, { key: "launch_lock", value: "981|2026-12-17T10:05:00.000Z" }, { key: "telegram_chat_id", value: "7" }];
    const slots = [
      { id: 31, sku: "H0807", kind: "post", run_no: 1, state: "reserved", slot_at: "2026-12-17T03:00:00.000Z" },
      { id: 32, sku: "h0807", kind: "post", run_no: 1, state: "reserved", slot_at: "2026-12-17T03:15:00.000Z" },
      { id: 40, sku: "H0316", kind: "post", run_no: 1, state: "reserved", slot_at: "2026-12-17T03:30:00.000Z" },
    ];
    const template = nodeOf(wf, "Route command").parameters.jsonBody;
    const body = (json) =>
      JSON.parse(
        new Function("$json", "$", `return (${expr(template)});`)(json, (name) => ({
          all: () => (name === "Load slots" ? slots : name === "Load settings" ? settings : []).map((row) => ({ json: row })),
        })),
      );
    const sent = body(cancel);
    assert.deepEqual(sent, {
      command: "cancel",
      arg: "h0807 post 01 confirm",
      sku_pattern: PATTERN,
      approval_rows: cancel.approval_rows,
      sku_row: skus[0],
      task_rows: [tasks[0]],
      slot_rows: [slots[0], slots[1]],
      meta_dry_run: "false",
      launch_lock: "981|2026-12-17T10:05:00.000Z",
    });
    assert.ok(!("now" in sent), "host_bridge fills now");
    // No launch_lock without the setting: an empty one reads as free.
    assert.equal(JSON.parse(new Function("$json", "$", `return (${expr(template)});`)(cancel, () => ({ all: () => [] }))).launch_lock, "");
    // /retry keeps its body; the verdict commands send none of the cancel rows.
    const retry = body(route("/retry h0807 post 01"));
    assert.ok(!("launch_lock" in retry) && !("approval_rows" in retry) && "slot_rows" in retry);
    for (const text of ["/win h0807", "/fail H0807 khách chê màu 2 lần", "/testing H0807"]) {
      const item = route(text);
      const verdict = body(item);
      assert.deepEqual(verdict.sku_row, skus[0], text);
      for (const key of ["slot_rows", "launch_lock", "approval_rows", "meta_dry_run"]) assert.ok(!(key in verdict), `${text}: ${key}`);
    }
    assert.equal(route("/fail H0807 khách chê màu 2 lần").arg, "H0807 khách chê màu 2 lần");
  });

  it("Build reply shows verdict_bad and cancel_refused through its generic text_vi line, escaped", async () => {
    const wf = await load();
    const reply = (route) =>
      new Function("$", "$input", nodeOf(wf, "Build reply").parameters.jsCode)(
        (name) => (name === "Merge command route" ? { item: { json: route } } : { all: () => [] }),
        { item: { json: {} } },
      ).json;
    const refused = { update_id: 3, chat_id: "7", kind: "reply", command: "cancel_refused", arg: "H0807 post", reason: "bad_syntax", text_vi: "Dùng: /cancel H0807 <images|write|post|ads> <NN>", supported: true, known: true };
    assert.deepEqual(reply(refused), { chat_id: "7", text: "Dùng: /cancel H0807 &lt;images|write|post|ads&gt; &lt;NN&gt;" });
    const posting = { ...refused, reason: "posting", text_vi: "⏳ Lượt đăng 01 của H0807 đang đăng thật: chờ xong rồi huỷ." };
    assert.equal(reply(posting).text, posting.text_vi);
    const bad = { update_id: 4, chat_id: "7", kind: "reply", command: "verdict_bad", arg: "", text_vi: "Dùng: /fail A0123 <lý do>", supported: true, known: true };
    assert.deepEqual(reply(bad), { chat_id: "7", text: "Dùng: /fail A0123 &lt;lý do&gt;" });
    assert.equal(reply({ ...bad, text_vi: "Không có SKU H9999." }).text, "Không có SKU H9999.");
  });

  it("verdict: Save verdict writes verdict, verdict_reason and verdict_at on the skus row of the SKU, then the reply", async () => {
    const wf = await load();
    const save = nodeOf(wf, "Save verdict");
    assert.equal(save.type, "n8n-nodes-base.dataTable");
    assert.equal(save.parameters.operation, "update");
    assert.equal(save.parameters.dataTableId.value, SKUS_TABLE);
    assert.equal(save.parameters.dataTableId.value, nodeOf(wf, "Load skus").parameters.dataTableId.value);
    assert.deepEqual(save.parameters.filters.conditions, [{ keyName: "sku", condition: "eq", keyValue: "={{ $json.sku }}" }]);
    assert.deepEqual(Object.keys(save.parameters.columns.value).sort(), ["verdict", "verdict_at", "verdict_reason"], "never status, tasks, slots or camps");
    const plan = { update_id: 5, chat_id: "7", kind: "verdict", sku: "H0807", update: { verdict: "", verdict_reason: "", verdict_at: null }, text_vi: "🧪 H0807: đưa về Đang test." };
    const columns = Object.fromEntries(Object.entries(save.parameters.columns.value).map(([key, template]) => [key, value(template, plan)]));
    assert.deepEqual(columns, plan.update, "/testing clears all three");
    assert.equal(value(save.parameters.filters.conditions[0].keyValue, plan), "H0807");
    assert.equal(save.alwaysOutputData, true, "an update that matched no row still reaches the reply");
    assert.equal(save.onError, "continueRegularOutput", "a failed write is told, not lost");
    assert.deepEqual(targets(wf, "Save verdict"), [["Verdict outcome"]]);
    assert.deepEqual(targets(wf, "Verdict outcome"), [["Send reply"]]);

    const failed = { ...plan, update: { verdict: "failed", verdict_reason: "khách <chê> màu", verdict_at: "2026-12-17T03:00:00.000Z" }, text_vi: "❌ H0807: đã ghi Fail. Lý do: khách <chê> màu" };
    const outcome = (rows) => runCode(wf, "Verdict outcome", { "Merge command route": failed }, rows);
    assert.deepEqual(outcome([{ id: 4, sku: "H0807", verdict: "failed" }]), [{ chat_id: "7", text: "❌ H0807: đã ghi Fail. Lý do: khách &lt;chê&gt; màu" }]);
    const none = outcome([{}]);
    assert.equal(none.length, 1);
    assert.match(none[0].text, /^⚠️ Chưa ghi được kết quả của H0807: .*0 dòng/);
    assert.doesNotMatch(none[0].text, /đã ghi Fail/);
    const broken = outcome([{ error: "Data table not found" }]);
    assert.match(broken[0].text, /^⚠️ Chưa ghi được kết quả của H0807: lỗi ghi bảng skus \(Data table not found\)/);
  });

  it("messages: /fail without a reason (ForceReply) and /cancel before Huỷ hẳn go out through Menu messages", async () => {
    const wf = await load();
    const ask = { text: "❌ Lý do fail · H0807", force_reply: {} };
    const confirm = { text: "Chắc chắn huỷ lượt đăng 01 của H0807?", buttons: [[{ text: "Huỷ hẳn", callback_data: "m:cxly:post:H0807:01" }, { text: "Quay lại", callback_data: "m:cxln" }]] };
    const out = runCode(wf, "Menu messages", {}, [{ update_id: 6, chat_id: "7", kind: "messages", messages: [ask, confirm] }]);
    assert.deepEqual(out, [
      { chat_id: "7", send_body: { chat_id: "7", text: ask.text, force_reply: {} }, not_found_text: null },
      { chat_id: "7", send_body: { chat_id: "7", text: confirm.text, buttons: confirm.buttons }, not_found_text: null },
    ]);
  });

  it("cancel: the reserved slots of the run are released first, by id and only while still reserved", async () => {
    const wf = await load();
    const releases = condOf(wf, "Release slots?");
    assert.equal(releases(TASK), true);
    for (const plan of [REVIEW, { ...TASK, release_slot_ids: undefined }]) assert.equal(releases(plan), false);
    assert.deepEqual(targets(wf, "Release slots?"), [["Slots to release"], ["Cancel by review?"]]);
    assert.deepEqual(runCode(wf, "Slots to release", {}, [TASK]), [{ slot_id: 31 }, { slot_id: 32 }]);
    assert.deepEqual(targets(wf, "Slots to release"), [["Release slot"]]);
    const release = nodeOf(wf, "Release slot");
    assert.equal(release.type, "n8n-nodes-base.dataTable");
    assert.equal(release.parameters.operation, "update");
    assert.equal(release.parameters.dataTableId.value, SLOTS_TABLE);
    assert.equal(release.parameters.dataTableId.value, nodeOf(wf, "Load slots").parameters.dataTableId.value);
    assert.deepEqual(release.parameters.filters.conditions, [
      { keyName: "id", condition: "eq", keyValue: "={{ $json.slot_id }}" },
      { keyName: "state", condition: "eq", keyValue: "reserved" },
    ]);
    assert.equal(release.parameters.matchType, "allConditions");
    assert.deepEqual(release.parameters.columns.value, { state: "released" });
    assert.equal(release.alwaysOutputData, true);
    assert.equal(release.onError, "continueRegularOutput");
    assert.deepEqual(targets(wf, "Release slot"), [["Slots released"]]);
    assert.deepEqual(targets(wf, "Slots released"), [["Slots released?"]]);
    assert.deepEqual(targets(wf, "Slots released?"), [["Cancel by review?"], ["Send reply"]]);

    const checked = (rows) => runCode(wf, "Slots released", { "Merge command route": TASK }, rows);
    const ok = checked([{ id: 31, state: "released" }, { id: 32, state: "released" }]);
    assert.deepEqual(ok, [{ ...TASK, slots_ok: true }]);
    assert.equal(condOf(wf, "Slots released?")(ok[0]), true);
    // A slot launch_runner took meanwhile (0 rows for it), or a write error: nothing else is written, /cancel again finishes.
    for (const rows of [[{ id: 31, state: "released" }], [{}], [{ error: "Data table not found" }]]) {
      const [stop] = checked(rows);
      assert.equal(stop.slots_ok, false, JSON.stringify(rows));
      assert.equal(condOf(wf, "Slots released?")(stop), false);
      assert.equal(stop.chat_id, "7");
      assert.match(stop.text, /^⚠️ Chưa huỷ: .*Task chưa đóng\. Gõ lại \/cancel H0807 post 01 sau ít phút\.$/);
      assert.match(stop.text, rows.length === 1 && rows[0].id === 31 ? /id 32\)/ : /id 31, 32\)/);
    }
    assert.match(checked([{ error: "Data table not found" }])[0].text, /lỗi ghi schedule_slots: Data table not found/);
  });

  it("cancel: an open review goes the existing Huỷ hẳn branch with the fields it reads; any other task is closed here", async () => {
    const wf = await load();
    assert.deepEqual(targets(wf, "Cancel by review?"), [["Cancel approval command"], ["Close questions?"]]);
    assert.equal(condOf(wf, "Cancel by review?")(REVIEW), true);
    assert.equal(condOf(wf, "Cancel by review?")({ ...TASK, slots_ok: true }), false);
    const command = nodeOf(wf, "Cancel approval command");
    assert.equal(command.parameters.mode, "runOnceForEachItem");
    const skuRow = { sku: "H0316", status: "images_review" };
    const [src] = runCode(wf, "Cancel approval command", { "Route updates": { kind: "command", sku_row: skuRow, sku_pattern: PATTERN } }, [REVIEW]);
    assert.deepEqual(src, {
      update_id: 22,
      chat_id: "7",
      kind: "callback",
      action: "cancel",
      approval_id: "img00316",
      sku: "H0316",
      stage: "images",
      resume_url: LOCAL,
      message_id: 88,
      sku_row: skuRow,
      sku_pattern: PATTERN,
      from_command: true,
      released: 0,
    });
    assert.deepEqual(targets(wf, "Cancel approval command"), [["Approval cancel plan"]]);
    // The same /logic/approval-cancel body as a press of Huỷ hẳn on that review.
    assert.deepEqual(JSON.parse(value(nodeOf(wf, "Approval cancel plan").parameters.jsonBody, src)), { sku: "H0316", stage: "images", sku_row: skuRow, sku_pattern: PATTERN });

    const outcome = (refs, res) => runCode(wf, "Cancel outcome", refs, [res])[0];
    const plan = { ok: true, sku: "H0316", changes: [{ type: "images", run_no: 1, status: "cancelled", step: "images_review" }], sku_update: null, notice_vi: "🛑 Đã huỷ bộ ảnh 01 của H0316." };
    const byCommand = outcome({ "Cancel approval command": src }, { statusCode: 200, body: plan });
    assert.deepEqual(byCommand, {
      ok: true,
      approval_id: "img00316",
      sku: "H0316",
      changes: plan.changes,
      sku_update: null,
      chat_id: "7",
      message_id: 88,
      resume_url: LOCAL,
      edited_text: "🛑 Đã huỷ bộ ảnh 01 của H0316.",
      from_command: true,
      released: 0,
    });
    const refused = outcome({ "Cancel approval command": src }, { statusCode: 502, body: null });
    assert.deepEqual([refused.ok, refused.from_command], [false, true]);
    // A press never carries from_command: its branch answers the webhook and edits its confirm question as before.
    const pressed = outcome({ "Cancel approval command": { isExecuted: false }, "Merge callback route": { approval_id: "img1", sku: "H0372", chat_id: "7", message_id: 48, resume_url: LOCAL } }, { statusCode: 200, body: plan });
    assert.ok(!("from_command" in pressed));
    assert.equal(condOf(wf, "Cancel failed from command?")({ ...refused }), true);
    assert.equal(condOf(wf, "Cancel failed from command?")({ ...pressed, ok: false }), false);
    assert.equal(condOf(wf, "Cancel done from command?", { "Cancel outcome": byCommand })({}), true);
    assert.equal(condOf(wf, "Cancel done from command?", { "Cancel outcome": pressed })({}), false);
  });

  it("cancel by review: the command path replies in the chat, never edits the review on a failure, and never answers the webhook twice", async () => {
    const wf = await load();
    assert.deepEqual(targets(wf, "Cancel failed from command?"), [["Cancel reply (command)"], ["Close cancel confirm (failed)"]]);
    assert.deepEqual(targets(wf, "Cancel done from command?"), [["Cancel reply (command)"], ["Respond (approval written)"]]);
    assert.deepEqual(targets(wf, "Cancel reply (command)"), [["Send reply"]]);
    const reply = (out) => runCode(wf, "Cancel reply (command)", { "Cancel outcome": out }, [{}]);
    const done = { ok: true, chat_id: "7", edited_text: "🛑 Đã huỷ lượt đăng 02 của H0807 &lt;x&gt;.", from_command: true, released: 2 };
    assert.deepEqual(reply(done), [{ chat_id: "7", text: "🛑 Đã huỷ lượt đăng 02 của H0807 &lt;x&gt;.\nNhả 2 ô giờ đã giữ của lượt này: không đăng, không tạo camp từ các ô đó." }]);
    assert.deepEqual(reply({ ...done, released: 0 }), [{ chat_id: "7", text: done.edited_text }]);
    const failed = { ok: false, chat_id: "7", edited_text: "⚠️ Không huỷ được: host_bridge không trả lời (HTTP 502)\nLượt duyệt vẫn chờ.", from_command: true, released: 2 };
    assert.deepEqual(reply(failed), [{ chat_id: "7", text: failed.edited_text }]);
    // The command path can reach the webhook answer only through these two checks (the press side).
    const commandSide = reach(wf, ["Cancel reply (command)"]);
    assert.ok(!commandSide.has("Respond (approval written)") && !commandSide.has("Respond (received)"));
  });

  it("cancel_task: open questions, then the main flow, then the task through task_track; never an empty change list", async () => {
    const wf = await load();
    const questions = condOf(wf, "Close questions?");
    assert.equal(questions(TASK), true);
    assert.equal(questions({ ...TASK, close_approval_ids: [] }), false);
    assert.deepEqual(targets(wf, "Close questions?"), [["Questions to close"], ["Main flow stops (cancel)?"]]);
    assert.deepEqual(runCode(wf, "Questions to close", {}, [TASK]), [{ approval_id: "vid00807" }]);
    assert.deepEqual(targets(wf, "Questions to close"), [["Close question"]]);
    const close = nodeOf(wf, "Close question");
    assert.equal(close.parameters.operation, "update");
    assert.equal(close.parameters.dataTableId.value, APPROVALS_TABLE);
    assert.equal(close.parameters.dataTableId.value, nodeOf(wf, "Mark answered (cancel)").parameters.dataTableId.value);
    assert.deepEqual(close.parameters.filters.conditions, [{ keyName: "approval_id", condition: "eq", keyValue: "={{ $json.approval_id }}" }]);
    assert.deepEqual(close.parameters.columns.value, { state: "answered" }, "closed, never resumed");
    assert.equal(close.alwaysOutputData, true);
    assert.deepEqual(targets(wf, "Close question"), [["Main flow stops (cancel)?"]]);

    const stops = nodeOf(wf, "Main flow stops (cancel)?");
    assert.equal(stops.executeOnce, true, "one SKU write, however many questions were closed");
    assert.equal(condOf(wf, "Main flow stops (cancel)?", { "Merge command route": TASK })({ id: 9 }), true);
    assert.equal(condOf(wf, "Main flow stops (cancel)?", { "Merge command route": { ...TASK, sku_update: null } })({ id: 9 }), false);
    assert.deepEqual(targets(wf, "Main flow stops (cancel)?"), [["Stop main flow (cancel)"], ["Cancel task change"]]);
    const stop = nodeOf(wf, "Stop main flow (cancel)");
    assert.equal(stop.parameters.operation, "update");
    assert.equal(stop.parameters.dataTableId.value, SKUS_TABLE);
    const refs = { "Merge command route": TASK };
    assert.deepEqual(stop.parameters.filters.conditions.map((c) => [c.keyName, c.condition, value(c.keyValue, {}, refs)]), [["sku", "eq", "H0807"], ["status", "eq", "launching"]]);
    assert.deepEqual(Object.fromEntries(Object.entries(stop.parameters.columns.value).map(([k, v]) => [k, value(v, {}, refs)])), { status: "cancelled", last_error: TASK.sku_update.last_error });
    assert.equal(stop.alwaysOutputData, true, "a SKU that moved on meanwhile still closes the task");
    assert.equal(stop.executeOnce, true);
    assert.deepEqual(targets(wf, "Stop main flow (cancel)"), [["Cancel task change"]]);

    const change = nodeOf(wf, "Cancel task change");
    assert.equal(change.parameters.mode ?? "runOnceForAllItems", "runOnceForAllItems");
    assert.deepEqual(runCode(wf, "Cancel task change", refs, [{ id: 1 }, { id: 2 }]), [{ sku: "H0807", changes: TASK.changes }]);
    assert.deepEqual(targets(wf, "Cancel task change"), [["Task to close?"]]);
    // An empty list would make task_track derive the change from the item as if it were a skus row.
    const closes = condOf(wf, "Task to close?");
    assert.equal(closes({ sku: "H0807", changes: TASK.changes }), true);
    for (const changes of [[], null, undefined]) assert.equal(closes({ sku: "H0807", changes }), false);
    assert.deepEqual(runCode(wf, "Cancel task change", { "Merge command route": { ...TASK, changes: undefined } }, [{}]), [{ sku: "H0807", changes: [] }]);
    assert.deepEqual(targets(wf, "Task to close?"), [["Track cancel task"], ["Cancel task reply"]]);
    const track = nodeOf(wf, "Track cancel task");
    assert.equal(track.type, "n8n-nodes-base.executeWorkflow");
    assert.equal(track.parameters.workflowId.value, (await load("task_track")).id);
    assert.equal(track.parameters.mode, "each");
    assert.equal(track.parameters.options.waitForSubWorkflow, true);
    assert.equal(track.onError, "continueRegularOutput");
    assert.equal(track.alwaysOutputData, true, "the reply is sent whatever task_track returns");
    assert.deepEqual(targets(wf, "Track cancel task"), [["Cancel task reply"]]);
    assert.deepEqual(targets(wf, "Cancel task reply"), [["Send reply"]]);
    const reply = (rows) => runCode(wf, "Cancel task reply", refs, rows);
    assert.deepEqual(reply([{}]), [{ chat_id: "7", text: "🛑 Đã huỷ lượt đăng 01 của H0807: task đóng hẳn &lt;không làm bước sau&gt;." }]);
    const [broken] = reply([{ error: "task_track: lỗi gọi /logic/task-track: HTTP 502" }]);
    assert.match(broken.text, /^⚠️ Chưa đóng được task: task_track lỗi \(task_track: lỗi gọi \/logic\/task-track: HTTP 502\)\..* Gõ lại \/cancel H0807 post 01 để đóng task\.$/);
  });

  it("cancel_task writes in an order a rerun can finish: slots, questions and main flow before the task, never after it", async () => {
    const wf = await load();
    const writes = ["Release slot", "Close question", "Stop main flow (cancel)"];
    const afterTask = reach(wf, targets(wf, "Track cancel task").flat());
    for (const name of writes) {
      assert.ok(reach(wf, [name]).has("Track cancel task"), `${name} comes before the task closes`);
      assert.ok(!afterTask.has(name), `${name} never runs after the task closed`);
    }
    // Writes that fail stop the run before the task closes (no onError): /cancel again re-reads and finishes (spec section 5).
    for (const name of ["Close question", "Stop main flow (cancel)"]) assert.equal(nodeOf(wf, name).onError, undefined, name);
    // Nothing on the cancel_task side resumes a waiting execution or reaches the webhook answer.
    const side = reach(wf, ["Close questions?"]);
    for (const name of ["Resume cancelled approval", "Resume approval", "Respond (approval written)", "Respond (received)"]) assert.ok(!side.has(name), name);
  });

  it("the new nodes read only nodes that exist, and the workflow still validates", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const text = readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8");
    assert.deepEqual(validateWorkflowText(text, "telegram_poller.json"), []);
    const wf = JSON.parse(text);
    assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, "node ids stay unique");
    const names = new Set(wf.nodes.map((n) => n.name));
    for (const [from, conn] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), from);
      for (const out of conn.main) for (const t of out ?? []) assert.ok(names.has(t.node), `${from} → ${t.node}`);
    }
  });
});

describe("a task cancelled while its images or post are being made asks for no review and writes no status (KQT-11, Task 9)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => (out ?? []).map((t) => t.node));
  const into = (wf, name) => Object.entries(wf.connections).filter(([, c]) => c.main.flat().some((t) => t?.node === name)).map(([from]) => from);
  const expr = (value) => value.replace(/^=\{\{|\}\}$/g, "");
  const refsOf = (refs) => (name) => {
    if (!(name in refs)) throw new Error(`unexpected $('${name}')`);
    const list = (Array.isArray(refs[name]) ? refs[name] : [refs[name]]).map((json) => ({ json, pairedItem: { item: 0 } }));
    return { isExecuted: true, first: () => list[0], all: () => list, item: list[0] };
  };
  const runCode = (wf, name, refs, json) => {
    const list = [{ json }];
    const out = new Function("$", "$input", "$json", nodeOf(wf, name).parameters.jsCode)(refsOf(refs), { first: () => list[0], all: () => list, item: list[0] }, json);
    return (Array.isArray(out) ? out : [out]).map((i) => i.json);
  };
  const value = (template, refs) => new Function("$json", "$", `return (${expr(template)});`)({}, refsOf(refs));
  /** Nodes reachable from `starts`, never passing through `cut`. */
  const reach = (wf, starts, cut = new Set()) => {
    const seen = new Set();
    const queue = [...starts];
    while (queue.length > 0) {
      const name = queue.shift();
      if (seen.has(name) || cut.has(name)) continue;
      seen.add(name);
      for (const out of targets(wf, name)) queue.push(...out);
    }
    return seen;
  };
  const SKUS_TABLE = "3fue6piiRntYFHx5";
  const TASKS_TABLE = "hvJiJtuO6frMvqkg";
  const ROUTE = "http://host.docker.internal:8790/logic/task-alive";

  const set1 = { sku: "H0316", set: 1, is_main_set: true, task_id: null };
  const set2 = { sku: "H0316", set: 2, is_main_set: false, task_id: "H0316-images-02" };
  const post1 = { sku: "H0807", round: 1 };
  const post3 = { sku: "H0807", round: 1, post_run: { post: 3, approval_stage: "content_post_03" } };
  /** Each gate: the node it follows, the Main set?/Main post? check it guards, the config node and the type. */
  const WORKFLOWS = {
    image_generation: {
      config: "Validate input and settings",
      type: "images",
      main: set1,
      extra: set2,
      gates: {
        round: ["Round loop state", "Main set? (round)"],
        review: ["Verify image_round output", "Main set? (review)"],
        done: ["Approved done", "Main set? (done)"],
        "max rounds": ["Build manual fallback alert", "Main set? (max rounds)"],
        // A feedback it could not read asks the same review again: the review is asked only for a live task.
        "re-ask": ["Keep approval on fb syntax error", "Approval loop state"],
      },
    },
    content_writing: {
      config: "Validate input and config",
      type: "write",
      main: post1,
      extra: post3,
      gates: {
        round: ["Round loop state", "Main post? (round)"],
        review: ["Verify drafts written", "Main post? (review)"],
        translating: ["Verify quick replies written", "Main post? (translating)"],
        "max rounds": ["Build content fallback alert", "Main post? (max rounds)"],
        // A pasted post it could not use (Sửa): the refusal and the same draft choice again, only for a live task.
        "re-ask": ["Build user post blocked notice", "Send user post blocked notice"],
      },
    },
    khmer_translation: {
      config: "Validate input and config",
      type: "write",
      main: post1,
      extra: post3,
      gates: { done: ["Verify Khmer files written", "Main post? (done)"] },
    },
  };
  const gateNames = (label) => [`Load tasks (${label})`, `Task alive (${label})`, `Task alive? (${label})`];

  /** The review loop entry also follows the first review (album sent): only the step checks have a single way in. */
  const SHARED_ENTRY = new Set(["Approval loop state"]);

  it("every Main set? / Main post? check and every re-ask is reached only through its gate: fresh tasks read, /logic/task-alive, then the go-on check", async () => {
    for (const [name, spec] of Object.entries(WORKFLOWS)) {
      const wf = await load(name);
      for (const [label, [source, check]] of Object.entries(spec.gates)) {
        const [loadTasks, alive, goOn] = gateNames(label);
        assert.deepEqual(targets(wf, source), [[loadTasks]], `${name}: ${source} → ${loadTasks}`);
        assert.deepEqual(targets(wf, loadTasks), [[alive]], `${name}: ${loadTasks}`);
        assert.deepEqual(targets(wf, alive), [[goOn]], `${name}: ${alive}`);
        assert.deepEqual(targets(wf, goOn), [[check]], `${name}: ${goOn}`);
        if (SHARED_ENTRY.has(check)) {
          assert.deepEqual(into(wf, check).sort(), [goOn, "Verify album sent"].sort(), `${name}: ${check}`);
          assert.ok(reach(wf, ["Task alive? (review)"]).has("Verify album sent"), "the first review passed the review gate");
        } else {
          assert.deepEqual(into(wf, check), [goOn], `${name}: ${check} is only reached through ${goOn}`);
        }
        assert.deepEqual(into(wf, loadTasks), [source], `${name}: ${loadTasks}`);
      }
    }
  });

  it("with every gate closed, nothing that writes skus or tasks, asks for a review, sends to Telegram or starts the next workflow is reachable", async () => {
    for (const [name, spec] of Object.entries(WORKFLOWS)) {
      const wf = await load(name);
      const cut = new Set(Object.keys(spec.gates).map((label) => `Task alive? (${label})`));
      const open = reach(wf, ["When called"], cut);
      const writers = wf.nodes.filter(
        (n) =>
          (n.type === "n8n-nodes-base.dataTable" && n.parameters.operation !== "get" && [SKUS_TABLE, TASKS_TABLE].includes(n.parameters.dataTableId?.value)) ||
          n.type === "n8n-nodes-base.executeWorkflow" ||
          n.type === "n8n-nodes-base.telegram" ||
          /\/telegram\//.test(n.parameters.url ?? ""),
      );
      assert.ok(writers.length > 0, name);
      const leaks = writers.map((n) => n.name).filter((n) => open.has(n));
      assert.deepEqual(leaks, [], `${name}: reachable without a gate`);
    }
  });

  it("Load tasks (…) reads the SKU's tasks again right before the check, once, and goes on with no row", async () => {
    for (const [name, spec] of Object.entries(WORKFLOWS)) {
      const wf = await load(name);
      for (const label of Object.keys(spec.gates)) {
        const node = nodeOf(wf, `Load tasks (${label})`);
        assert.equal(node.type, "n8n-nodes-base.dataTable");
        assert.equal(node.parameters.operation, "get");
        assert.equal(node.parameters.dataTableId.value, TASKS_TABLE);
        assert.equal(node.parameters.returnAll, true);
        assert.equal(node.alwaysOutputData, true, `${name} ${label}: an old SKU without rows still reaches the check`);
        assert.equal(node.executeOnce, true);
        const [filter] = node.parameters.filters.conditions;
        assert.equal(node.parameters.filters.conditions.length, 1);
        assert.deepEqual([filter.keyName, filter.condition], ["sku", "eq"]);
        assert.equal(value(filter.keyValue, { [spec.config]: spec.main }), spec.main.sku);
      }
    }
  });

  it("Task alive (…) posts sku, type, run and the fresh rows to host_bridge, with retries, and hands any answer to the check", async () => {
    const rows = [{ task_id: "H0316-images-02", sku: "H0316", type: "images", run_no: 2, status: "cancelled", id: 4 }];
    for (const [name, spec] of Object.entries(WORKFLOWS)) {
      const wf = await load(name);
      for (const label of Object.keys(spec.gates)) {
        const node = nodeOf(wf, `Task alive (${label})`);
        assert.equal(node.type, "n8n-nodes-base.httpRequest");
        assert.equal(node.parameters.method, "POST");
        assert.equal(node.parameters.url, ROUTE);
        assert.equal(node.credentials?.httpHeaderAuth?.name, "host_bridge_secret");
        assert.deepEqual(node.parameters.options.response.response, { fullResponse: true, neverError: true });
        assert.equal(node.retryOnFail, true);
        assert.equal(node.maxTries, 3);
        assert.equal(node.executeOnce, true);
        assert.equal(node.onError, undefined);
        const body = (cfg) => JSON.parse(value(node.parameters.jsonBody, { [spec.config]: cfg, [`Load tasks (${label})`]: rows }));
        const mainRun = name === "image_generation" ? 1 : null;
        const extraRun = name === "image_generation" ? 2 : 3;
        assert.deepEqual(body(spec.main), { sku: spec.main.sku, type: spec.type, run_no: mainRun, rows }, `${name} ${label}`);
        assert.deepEqual(body(spec.extra), { sku: spec.extra.sku, type: spec.type, run_no: extraRun, rows }, `${name} ${label}`);
      }
    }
  });

  it("Task alive? (…) goes on with the items it was given when alive, stops quietly when cancelled, and throws tagged when unsure", async () => {
    for (const [name, spec] of Object.entries(WORKFLOWS)) {
      const wf = await load(name);
      for (const [label, [source]] of Object.entries(spec.gates)) {
        const gate = `Task alive? (${label})`;
        const items = [{ sku: spec.main.sku, round: 2, marker: label }];
        const refs = (cfg, taskId) => ({ [spec.config]: cfg, [source]: items, "When called": { sku: cfg.sku, ...(taskId ? { task_id: taskId } : {}) } });
        assert.deepEqual(runCode(wf, gate, refs(spec.main), { statusCode: 200, body: { alive: true } }), items, `${name} ${label}: alive`);
        assert.deepEqual(runCode(wf, gate, refs(spec.main), { statusCode: 200, body: { alive: false } }), [], `${name} ${label}: cancelled`);
        // A failed or unreadable check never asks for a review: error_handler blocks a live task (never a cancelled one) with /retry.
        for (const res of [{ statusCode: 502, body: null }, { error: { message: "ECONNREFUSED" } }, { statusCode: 200, body: {} }, { statusCode: 400, body: { error: { message_vi: "Thân sai" } } }]) {
          assert.throws(() => runCode(wf, gate, refs(spec.main), res), new RegExp(`^Error: \\[sku=${spec.main.sku}\\] Lỗi gọi /logic/task-alive`), `${name} ${label}`);
        }
        const taskId = name === "image_generation" ? "H0316-images-02" : "H0807-write-03";
        assert.throws(() => runCode(wf, gate, refs(spec.extra, taskId), { statusCode: 502 }), new RegExp(`^Error: \\[sku=${spec.extra.sku}\\] \\[task=${taskId}\\] Lỗi gọi`), `${name} ${label}: NN`);
        assert.ok(nodeOf(wf, gate).parameters.jsCode.split("\n").length < 20, gate);
      }
    }
  });

  it("the review is asked only after the review gate: album, drafts and request_approval all sit behind it", async () => {
    const image = await load("image_generation");
    const afterReview = reach(image, ["Task alive? (review)"]);
    for (const name of ["Mark SKU images_review", "Extra set waiting", "Send album to Telegram", "Ask image approval"]) assert.ok(afterReview.has(name), name);
    const content = await load("content_writing");
    const afterDrafts = reach(content, ["Task alive? (review)"]);
    for (const name of ["Mark SKU content_review", "Extra post waiting", "Send draft messages", "Ask draft choice"]) assert.ok(afterDrafts.has(name), name);
    // After an approval, the next status (content, translating, waiting_video) and the next workflow sit behind a gate too.
    assert.ok(reach(image, ["Task alive? (done)"]).has("Start content writing"));
    assert.ok(reach(content, ["Task alive? (translating)"]).has("Start khmer translation"));
    assert.ok(reach(await load("khmer_translation"), ["Task alive? (done)"]).has("Start video watch"));
    // A new round is not started for a cancelled task: no Flow or Gemini call between rounds.
    assert.ok(reach(image, ["Task alive? (round)"]).has("Call image_round"));
    assert.ok(reach(content, ["Task alive? (round)"]).has("Call Gemini drafts (try 1)"));
  });

  it("a failure of a cancelled task's run never blocks a cancelled SKU; a task tag only asks task_track, which leaves a cancelled task alone", async () => {
    const handler = await load("error_handler");
    const alert = (message, status) =>
      new Function("$", "$getWorkflowStaticData", nodeOf(handler, "Build alert").parameters.jsCode)(
        (name) => {
          if (name === "Error Trigger") return { first: () => ({ json: { workflow: { name: "image_generation" }, execution: { id: "77", lastNodeExecuted: "Task alive? (review)", error: { message } } } }) };
          if (name === "Load settings") return { all: () => [{ json: { key: "telegram_chat_id", value: "7" } }] };
          return { all: () => [{ json: { sku: "H0316", status } }] };
        },
        () => ({}),
      )[0].json;
    // Run 01 cancelled by /cancel: skus.status is cancelled, so Should block stays closed.
    const main = alert("[sku=H0316] Lỗi gọi /logic/task-alive: HTTP 502.", "cancelled");
    assert.deepEqual([main.block, main.task_changes], [false, null]);
    assert.equal(nodeOf(handler, "Should block").parameters.conditions.conditions[0].leftValue, "={{ $json.block }}");
    // Run NN: only the task is named; task_track (trackTasks) writes nothing for a cancelled task (host_bridge test).
    const extra = alert("[sku=H0316] [task=H0316-images-02] Lỗi gọi /logic/task-alive: HTTP 502.", "content");
    assert.equal(extra.block, false);
    assert.deepEqual(extra.task_changes, [{ type: "images", run_no: 2, status: "blocked", step: "", last_error: "Lỗi gọi /logic/task-alive: HTTP 502." }]);
    assert.deepEqual(targets(handler, "Blocked task change"), [["Track task"]]);
    assert.equal(nodeOf(handler, "Track task").parameters.workflowId.value, (await load("task_track")).id);
    // approval_watchdog only expires open reviews: a /cancel closes the task's review first, and a cancelled SKU is never blocked.
    assert.match(nodeOf(await load("approval_watchdog"), "Plan").parameters.jsCode, /'cancelled'\]\.includes\(skuRow\.status\)/);
  });

  it("the changed workflows still validate and every connection names a node", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    for (const name of Object.keys(WORKFLOWS)) {
      const text = readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8");
      assert.deepEqual(validateWorkflowText(text, `${name}.json`), [], name);
      const wf = JSON.parse(text);
      assert.equal(new Set(wf.nodes.map((n) => n.id)).size, wf.nodes.length, `${name}: node ids stay unique`);
      assert.equal(new Set(wf.nodes.map((n) => n.name)).size, wf.nodes.length, `${name}: node names stay unique`);
      const names = new Set(wf.nodes.map((n) => n.name));
      for (const [from, conn] of Object.entries(wf.connections)) {
        assert.ok(names.has(from), from);
        for (const out of conn.main) for (const t of out ?? []) assert.ok(names.has(t.node), `${name}: ${from} → ${t.node}`);
      }
    }
  });
});

describe("image_round carries the scale anchor from the brief to Flow and the scorer (ANC-3, ANC-4, ANC-5, ANC-7, ANC-8)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const ANCHOR = "01_analysis/reference/anchor.jpg";

  it("Resolve round context sends settings.scale_anchor and Build round context returns the anchor, the prompt limit and the facts line", async () => {
    const wf = await load("image_round");
    assert.match(nodeOf(wf, "Resolve round context").parameters.jsonBody, /scale_anchor: cfg\.scale_anchor/);
    const cfg = { sku: "A0123", round: 1, keep: [], images_per_set: 6, sku_pattern: "p", sku_row: {} };
    const rc = { category: "bag", reference_files: ["r1.jpg", "r2.jpg"], scale_anchor_file: ANCHOR, prompt_max_chars: 263, image_facts_text: "Chiều dài 20cm", sanitized_brief: {}, fragile_details_text: "không có", recent_scene_ids: [], pick_scenes_body: {} };
    const run = (context) => new Function("$", "$input", nodeOf(wf, "Build round context").parameters.jsCode)(
      (name) => (name === "Validate input and config" ? { first: () => ({ json: cfg }) } : name === "Read brief" ? { first: () => ({ json: { statusCode: 200, body: { content: { x: 1 } } } }) } : { all: () => [] }),
      { first: () => ({ json: { statusCode: 200, body: { ok: true, context, carry: {} } } }) },
    )[0].json;
    const withAnchor = run(rc);
    assert.equal(withAnchor.scale_anchor_file, ANCHOR);
    assert.equal(withAnchor.prompt_max_chars, 263);
    assert.equal(withAnchor.image_facts_text, "Chiều dài 20cm");
    assert.deepEqual(withAnchor.score_reference_files, ["r1.jpg", "r2.jpg", ANCHOR]);
    const without = run({ ...rc, scale_anchor_file: null, prompt_max_chars: 360 });
    assert.equal(without.scale_anchor_file, null);
    assert.deepEqual(without.score_reference_files, ["r1.jpg", "r2.jpg"]);
  });

  it("the script prompt gets image_facts_text and prompt_max_chars, and the script is validated with scale_anchor", async () => {
    const wf = await load("image_round");
    const code = nodeOf(wf, "Build script Gemini request").parameters.jsCode;
    assert.match(code, /'\{\{image_facts_text\}\}': ctx\.image_facts_text/);
    assert.match(code, /'\{\{prompt_max_chars\}\}': String\(ctx\.prompt_max_chars\)/);
    for (const name of ["Validate script (try 1)", "Validate script (try 2)"]) {
      assert.match(nodeOf(wf, name).parameters.jsonBody, /scale_anchor: \$\('Build round context'\)\.first\(\)\.json\.scale_anchor_file !== null/, name);
    }
  });

  it("Build Flow job → Anchor shots (/logic/anchor-shots) → Apply anchor shots → Enqueue Flow job", async () => {
    const wf = await load("image_round");
    assert.deepEqual(targets(wf, "Build Flow job"), [["Anchor shots"]]);
    assert.deepEqual(targets(wf, "Anchor shots"), [["Apply anchor shots"]]);
    assert.deepEqual(targets(wf, "Apply anchor shots"), [["Enqueue Flow job"]]);
    const call = nodeOf(wf, "Anchor shots");
    assert.match(call.parameters.url, /:8790\/logic\/anchor-shots$/);
    assert.match(call.parameters.jsonBody, /scale_anchor_file: \$\('Build round context'\)\.first\(\)\.json\.scale_anchor_file/);
    assert.match(call.parameters.jsonBody, /shots: \$json\.flow_job_body\.shots/);
    assert.equal(call.credentials.httpHeaderAuth.name, "host_bridge_secret");
  });

  it("Apply anchor shots swaps the shots in the job body and stops with the host_bridge message when a line is too long", async () => {
    const wf = await load("image_round");
    const run = (response) => new Function("$", "$input", nodeOf(wf, "Apply anchor shots").parameters.jsCode)(
      (name) => ({ first: () => ({ json: name === "Build Flow job" ? { sku: "A0123", round: 1, flow_job_id: "j", flow_job_body: { jobId: "j", shots: [{ shotId: "S1" }] } } : {} }) }),
      { first: () => ({ json: response }) },
    )[0].json;
    const out = run({ statusCode: 200, body: { ok: true, shots: [{ shotId: "S1", referenceImages: ["a", ANCHOR] }] } });
    assert.deepEqual(out.flow_job_body.shots, [{ shotId: "S1", referenceImages: ["a", ANCHOR] }]);
    assert.equal(out.flow_job_body.jobId, "j");
    assert.equal(out.flow_job_id, "j");
    assert.throws(() => run({ statusCode: 200, body: { ok: false, error: { message_vi: "Cảnh S2 quá dài.", action_vi: "Chạy lại." } } }), /\[sku=A0123\] Cảnh S2 quá dài\. Chạy lại\./);
    assert.throws(() => run({ statusCode: 500, body: {} }), /anchor-shots/);
  });

  it("the scorer reads the anchor with the references and tells image_score_batch which reference is the scale reference", async () => {
    const wf = await load("image_round");
    const sub = await load("image_score_batch");
    assert.match(nodeOf(wf, "Match round files").parameters.jsonBody, /reference_files: \$\('Build round context'\)\.first\(\)\.json\.score_reference_files/);
    assert.match(nodeOf(wf, "Build score batches body").parameters.jsCode, /ctx\.score_reference_files\.length/);
    const split = nodeOf(wf, "Split score batches").parameters.jsCode;
    assert.match(split, /'\{\{image_facts_text\}\}': ctx\.image_facts_text/);
    assert.match(split, /\.\.\.ctx\.score_reference_files, \.\.\.imageNos/);
    assert.match(split, /scale_anchor: ctx\.scale_anchor_file !== null/);
    const build = nodeOf(sub, "Build score Gemini request").parameters.jsCode;
    const batch = (anchor) => ({ sku: "A0123", round: 1, vision_model: "m", expected_shots: [1], prompt_base: "P", reference_count: 3, scale_anchor: anchor, read_images_body: { paths: ["r1", "r2", "anchor", "g1"] } });
    const images = ["r1", "r2", "anchor", "g1"].map((p) => ({ sku_path: p, mime_type: "image/jpeg", data_base64: "AAA" }));
    const texts = (anchor) => new Function("$", "$input", build)(() => ({ first: () => ({ json: batch(anchor) }) }), { first: () => ({ json: { statusCode: 200, body: { images } } }) })[0].json.image_parts.filter((p) => p.text).map((p) => p.text);
    const withAnchor = texts(true);
    assert.match(withAnchor[0], /^Reference product image 1 \(r1\)/);
    assert.match(withAnchor[2], /^Scale reference \(a person with the real product, anchor\)/);
    assert.match(withAnchor[3], /^Generated image to score/);
    assert.ok(texts(false).every((t) => !/Scale reference/.test(t)));
  });
});

describe("image rounds pick the Flow model per SKU and tell the review which model made each image (FMS-2, FMS-7)", () => {
  async function load(name) {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    return JSON.parse(readFileSync(fileURLToPath(new URL(`../../workflows/${name}.json`, import.meta.url)), "utf8"));
  }
  const nodeOf = (wf, name) => {
    const found = wf.nodes.find((n) => n.name === name);
    assert.ok(found, `node ${name} exists`);
    return found;
  };
  const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => out.map((t) => t.node));
  const settingsRows = (settings) => Object.entries(settings).map(([key, value]) => ({ json: { key, value } }));
  /** Evaluates an n8n expression body (`={{ ... }}`) with the given `$` and `$json`. */
  const evalExpression = (text, $, $json) => new Function("$", "$json", `return (${text.replace(/^=\{\{/, "").replace(/\}\}$/, "")})`)($, $json);

  it("Verify script written → Pick Flow model (/logic/pick-flow-model, retried) → Build Flow job", async () => {
    const wf = await load("image_round");
    assert.deepEqual(targets(wf, "Verify script written"), [["Pick Flow model"]]);
    assert.deepEqual(targets(wf, "Pick Flow model"), [["Build Flow job"]]);
    const pick = nodeOf(wf, "Pick Flow model");
    assert.match(pick.parameters.url, /:8790\/logic\/pick-flow-model$/);
    assert.equal(pick.retryOnFail, true);
    assert.equal(pick.credentials.httpHeaderAuth.name, "host_bridge_secret");
    const body = JSON.parse(
      evalExpression(
        pick.parameters.jsonBody,
        (name) => ({ all: () => (name === "Load settings" ? settingsRows({ flow_model: "Nano Banana 3", flow_model_small: "Nano Banana 2.1" }) : []), first: () => ({ json: name === "Read brief" ? { body: { content: { size_sensitive: { value: true, source: "ai" } } } } : {} }) }),
        {},
      ),
    );
    assert.deepEqual(body, { settings: { flow_model: "Nano Banana 3", flow_model_small: "Nano Banana 2.1" }, brief: { size_sensitive: { value: true, source: "ai" } } });
  });

  it("Build Flow job takes the model and the fallback from the picker's answer, and none when the answer has no fallback", async () => {
    const wf = await load("image_round");
    const node = nodeOf(wf, "Build Flow job");
    const run = (response, ctxExtra = {}) => {
      const refs = {
        "Build round context": { sku: "H0399", round: 1, set: 1, reference_files: ["r.jpg"], flow_model: "Nano Banana 3", flow_send_interval_ms: 6000, flow_project_switch_rest_ms: 60000, flow_restart_browser_on_project_switch: true, flow_mode: "agent", flow_agent_batch_size: 3, ...ctxExtra },
        "Prepare script write": { script: { shots: [{ shot_no: 1, prompt_en: "p1" }] } },
        "Load settings": settingsRows({ image_aspect_ratio: "1:1" }),
        "Pick Flow model": response,
      };
      const $ = (name) => ({ first: () => ({ json: refs[name] }), all: () => (Array.isArray(refs[name]) ? refs[name] : [{ json: refs[name] }]) });
      return new Function("$", "$input", node.parameters.jsCode)($, [{}])[0].json.flow_job_body.defaults;
    };
    const both = run({ statusCode: 200, body: { ok: true, model: "Nano Banana 2.1", fallback_model: "Nano Banana 3" } });
    assert.equal(both.model, "Nano Banana 2.1");
    assert.equal(both.fallbackModel, "Nano Banana 3");
    const single = run({ statusCode: 200, body: { ok: true, model: "Nano Banana 3" } });
    assert.equal(single.model, "Nano Banana 3");
    assert.equal("fallbackModel" in single, false);
    assert.throws(() => run({ statusCode: 200, body: { ok: false, error: { code: "FLOW_MODEL_MISSING", message_vi: "Thiếu settings.flow_model.", action_vi: "Điền." } } }), /\[sku=H0399\] Thiếu settings\.flow_model\. Điền\./);
    assert.throws(() => run({ statusCode: 500, body: {} }), /pick-flow-model/);
    // Direct Canvas jobs never needed a model: a missing one stays missing instead of stopping the job.
    const direct = run({ statusCode: 200, body: { ok: false, error: { code: "FLOW_MODEL_MISSING", message_vi: "x", action_vi: "y" } } }, { flow_mode: "direct", flow_model: "" });
    assert.equal("model" in direct, false);
  });

  it("Build round output hands the review the model of each image of this round, the main model, the SKU's start model and the flag", async () => {
    const wf = await load("image_round");
    const node = nodeOf(wf, "Build round output");
    const refs = {
      "Build round context": { sku: "H0399", round: 1, shots_to_make: [1, 2], flow_model: "Nano Banana 3" },
      "Prepare script write": { scene_id: "s", scene_description_vi: "d", script: { story_vi: "c" } },
      "Collect round images": { ordered_round_files: ["a", "b"], watermarks: [] },
      "Prepare write scores": { scores: { images: [] } },
      "Pick Flow model": { statusCode: 200, body: { ok: true, model: "Nano Banana 2.1", fallback_model: "Nano Banana 3" } },
      "Read brief": { body: { content: { size_sensitive: { value: true, source: "user" } } } },
      "Save flow done": { models_by_shot: { 1: { model: "Nano Banana 2.1", reason: "preferred" } } },
    };
    const $ = (name) => ({ first: () => ({ json: refs[name] }) });
    const out = new Function("$", "$input", node.parameters.jsCode)($, { first: () => ({ json: { statusCode: 200 } }) })[0].json;
    assert.deepEqual(out.model_info, { main_model: "Nano Banana 3", preferred_model: "Nano Banana 2.1", size_sensitive: true, models_by_shot: { 1: { model: "Nano Banana 2.1", reason: "preferred" } } });
    // An older SKU without the flag and a poll without models still work.
    refs["Read brief"] = { body: { content: {} } };
    refs["Save flow done"] = {};
    const old = new Function("$", "$input", node.parameters.jsCode)($, { first: () => ({ json: { statusCode: 200 } }) })[0].json;
    assert.deepEqual(old.model_info, { main_model: "Nano Banana 3", preferred_model: "Nano Banana 2.1", size_sensitive: false, models_by_shot: {} });
  });

  it("the review note request (image_generation) carries the models and the flag from the round result", async () => {
    const wf = await load("image_generation");
    const note = nodeOf(wf, "Round note");
    const loop = {
      round: 1,
      max_image_rounds: 10,
      round_result: { watermarks: [], model_info: { main_model: "Nano Banana 3", preferred_model: "Nano Banana 2.1", size_sensitive: true, models_by_shot: { 2: { model: "Nano Banana 2.1", reason: "preferred" } } } },
    };
    const body = JSON.parse(
      evalExpression(note.parameters.jsonBody, () => ({ first: () => ({ json: loop }) }), { statusCode: 200, body: { images: [{ index: 1, width: 1024, height: 1024 }, { index: 2, width: 1024, height: 1024 }] } }),
    );
    assert.equal(body.main_model, "Nano Banana 3");
    assert.equal(body.preferred_model, "Nano Banana 2.1");
    assert.equal(body.size_sensitive, true);
    assert.deepEqual(body.images, [{ index: 1, width: 1024, height: 1024 }, { index: 2, width: 1024, height: 1024, model: "Nano Banana 2.1", model_reason: "preferred" }]);
    // A round result of an older run (no model_info) sends what it sent before.
    loop.round_result = { watermarks: [] };
    const old = JSON.parse(evalExpression(note.parameters.jsonBody, () => ({ first: () => ({ json: loop }) }), { statusCode: 200, body: { images: [{ index: 1, width: 2048, height: 2048 }] } }));
    assert.deepEqual(old.images, [{ index: 1, width: 2048, height: 2048 }]);
    assert.equal("main_model" in old, false);
  });
});

describe("n8n expression engine pitfalls (FMS-9 live run)", () => {
  it("no workflow expression uses ?.[call(...)]: n8n evaluates it to undefined (\"JSON Body is not valid JSON\")", () => {
    const dir = new URL("../../workflows/", import.meta.url);
    const bad = [];
    for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
      const text = readFileSync(new URL(file, dir), "utf8");
      if (/\?\.\[[^\]"']*\(/.test(text)) bad.push(file);
    }
    assert.deepEqual(bad, []);
  });
});

describe("scorer colour variants", () => {
  it("image_round fills {{product_colors}} of score_images.md from the round context", () => {
    const wf = JSON.parse(readFileSync(new URL("../../workflows/image_round.json", import.meta.url), "utf8"));
    const code = wf.nodes.find((n) => n.name === "Split score batches").parameters.jsCode;
    assert.match(code, /'\{\{product_colors\}\}': ctx\.product_colors_text/);
    const build = wf.nodes.find((n) => n.name === "Build round context").parameters.jsCode;
    assert.match(build, /product_colors_text: rc\.product_colors_text/);
    const prompt = readFileSync(new URL("../../../sop/prompts/score_images.md", import.meta.url), "utf8");
    assert.match(prompt, /\{\{product_colors\}\}/);
  });
});

