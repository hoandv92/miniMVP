// MNU (docs/specs/2026-12-16-telegram-menu.md, plan Task 10): the menu wired into telegram_poller. POST /logic/menu-route
// sees a text message or an m: button of the owner chat before Route updates shapes the item; its answer is kept (pass),
// rewritten into a typed command, or sent as menu messages through POST /telegram/send-message.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { validateWorkflowText } from "../lib/workflows.mjs";

const load = () => JSON.parse(readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8"));
const nodeOf = (wf, name) => {
  const found = wf.nodes.find((n) => n.name === name);
  assert.ok(found, `node ${name} exists`);
  return found;
};
const targets = (wf, name) => (wf.connections[name]?.main ?? []).map((out) => (out ?? []).map((t) => t.node));
const rowsOf = (rows) => ({ all: () => rows.map((json) => ({ json })), first: () => ({ json: rows[0] }) });
const expr = (value) => value.slice(3, -2);
const PATTERN = "^[A-Z][A-Z0-9]{2,15}$";
const SETTINGS = [
  { key: "telegram_chat_id", value: "7" },
  { key: "sku_pattern", value: PATTERN },
  { key: "board_page_size", value: "15" },
];
const RESUME = "http://n8n:5678/webhook-waiting/5?signature=s";
const LOCAL_RESUME = "http://localhost:5678/webhook-waiting/5?signature=s";
const AWAITING = { approval_id: "img1", sku: "H0422", stage: "images", state: "awaiting_text:fb:20", created_at: "2026-12-16T09:00:00Z", resume_url: RESUME, telegram_message_id: 40 };
const SKU_ROW = { sku: "H0422", status: "images_review" };
const TASK_ROW = { task_id: "H0422-images-01", sku: "H0422", type: "images", run_no: 1, status: "blocked" };

/** The data a node reads with $('…'): the loaded tables, the forwarded update and (when it ran) the Menu route answer. */
const refs = ({ update, settings = SETTINGS, approvals = [], skus = [SKU_ROW], tasks = [TASK_ROW], menu } = {}) => (name) => {
  if (name === "Telegram update") return { first: () => ({ json: { headers: {}, body: update } }) };
  if (name === "Load settings") return rowsOf(settings);
  if (name === "Load approvals") return rowsOf(approvals);
  if (name === "Load skus") return rowsOf(skus);
  if (name === "Load tasks") return rowsOf(tasks);
  if (name === "Menu route") return menu === undefined ? { isExecuted: false } : { isExecuted: true, first: () => ({ json: menu }) };
  return { isExecuted: false, all: () => [] };
};
const noInput = {
  first: () => {
    throw new Error("the node reads the update from the Telegram update webhook");
  },
  all: () => {
    throw new Error("the node reads the update from the Telegram update webhook");
  },
};
const runCode = (wf, name, options) => new Function("$", "$input", nodeOf(wf, name).parameters.jsCode)(refs(options), noInput).map((i) => i.json);
const menuRequest = (wf, options) => runCode(wf, "Menu request", options);
const routeUpdates = (wf, options) => runCode(wf, "Route updates", options);

const text = (value, extra = {}) => ({ update_id: 11, message: { message_id: 50, chat: { id: 7 }, text: value, ...extra } });
const press = (data, extra = {}) => ({
  update_id: 12,
  callback_query: {
    id: "q12",
    data,
    message: { message_id: 60, chat: { id: 7 }, text: "📦 Sản phẩm", reply_markup: { inline_keyboard: [[{ text: "H0422", callback_data: data }]] } },
    ...extra,
  },
});
const answered = (body) => ({ statusCode: 200, body });
const BOARD = { text: "📋 Bảng việc\n⏳ Chờ duyệt: 1", buttons: [[{ text: "Mở", callback_data: "m:open:img1" }]] };

describe("telegram_poller sends menu updates to POST /logic/menu-route first (MNU, Task 10)", () => {
  it("Load tasks → Menu request → Menu update? → Menu route → Route updates; other updates skip Menu route", () => {
    const wf = load();
    assert.deepEqual(targets(wf, "Load tasks"), [["Menu request"]]);
    assert.deepEqual(targets(wf, "Menu request"), [["Menu update?"]]);
    assert.deepEqual(targets(wf, "Menu update?"), [["Menu route"], ["Route updates"]]);
    assert.deepEqual(targets(wf, "Menu route"), [["Route updates"]]);
    const request = nodeOf(wf, "Menu request");
    assert.equal(request.type, "n8n-nodes-base.code");
    assert.equal(request.parameters.mode, "runOnceForAllItems", "one item per execution, whatever the number of tasks rows");
    const condition = nodeOf(wf, "Menu update?").parameters.conditions.conditions;
    assert.deepEqual(condition.map((c) => [c.leftValue, c.operator.type, c.operator.operation]), [["={{ $json.ask === true }}", "boolean", "true"]]);
  });

  it("Menu route calls POST /logic/menu-route like Route callback (8 s, 3 tries), and an error falls through to Route updates", () => {
    const wf = load();
    const http = nodeOf(wf, "Menu route");
    const callback = nodeOf(wf, "Route callback");
    assert.equal(http.type, "n8n-nodes-base.httpRequest");
    assert.deepEqual([http.parameters.method, http.parameters.url], ["POST", "http://host.docker.internal:8790/logic/menu-route"]);
    assert.deepEqual([http.parameters.authentication, http.parameters.genericAuthType], [callback.parameters.authentication, callback.parameters.genericAuthType]);
    assert.deepEqual(http.credentials, callback.credentials);
    assert.deepEqual([http.retryOnFail, http.maxTries, http.waitBetweenTries], [true, 3, 1500]);
    assert.equal(http.parameters.options.timeout, 8000);
    assert.deepEqual(http.parameters.options.response, { response: { fullResponse: true, neverError: true } });
    assert.equal(http.onError, "continueRegularOutput", "a failed menu route must not stop slash commands or approval answers");
    const body = { update: { update_id: 1 }, tasks: [], approvals: [], skus: [], settings: {} };
    assert.deepEqual(JSON.parse(new Function("$json", `return (${expr(http.parameters.jsonBody)});`)({ ask: true, body })), body);
  });

  it("Menu request asks for a text message or an m: button of telegram_chat_id, with the raw update and all rows", () => {
    const wf = load();
    const approvals = [AWAITING, { approval_id: "" }];
    const update = text("📋 Bảng việc");
    const [out] = menuRequest(wf, { update, approvals, skus: [SKU_ROW, { sku: "" }], tasks: [{}, TASK_ROW] });
    assert.deepEqual(out, {
      ask: true,
      body: {
        update,
        tasks: [TASK_ROW],
        approvals: [AWAITING],
        skus: [SKU_ROW],
        settings: { telegram_chat_id: "7", sku_pattern: PATTERN, board_page_size: "15" },
        sku_pattern: PATTERN,
      },
    });
    for (const asked of [text("/status h0422"), text("/menu"), text("bãi biển", { reply_to_message: { message_id: 3, text: "🖼 Ý tưởng ảnh mới · H0422" } }), press("m:board")]) {
      assert.equal(menuRequest(wf, { update: asked })[0].ask, true, JSON.stringify(asked));
    }
    const skipped = [
      press("a:img1:ok"),
      press("junk"),
      { update_id: 13, message: { chat: { id: 7 }, caption: "GF393", video: { file_id: "F1" } } },
      text("   "),
      { update_id: 14, message: { chat: { id: 8 }, text: "📋 Bảng việc" } },
      { update_id: 15, callback_query: { id: "q", data: "m:board", message: { chat: { id: 8 } } } },
      { update_id: 16, edited_message: { chat: { id: 7 }, text: "📋 Bảng việc" } },
    ];
    for (const update of [...skipped, undefined, null, [], "x"]) {
      assert.deepEqual(menuRequest(wf, { update }), [{ ask: false }], JSON.stringify(update));
    }
    assert.deepEqual(menuRequest(wf, { update: text("/menu"), settings: [] }), [{ ask: false }], "no telegram_chat_id: nothing is allowed");
    const noPattern = menuRequest(wf, { update: text("/menu"), settings: [{ key: "telegram_chat_id", value: "7" }] })[0].body;
    assert.equal("sku_pattern" in noPattern, false, "host_bridge uses its default pattern");
  });
  it("Menu request sends only approvals that can still be open: closed rows would grow past the route limits (2000 rows, 1 MB)", () => {
    const wf = load();
    const row = (id, state) => ({ approval_id: id, sku: "H0422", stage: "images", state });
    const open = [row("a1", "waiting"), row("a2", "awaiting_text:fb:123"), row("a3", "awaiting_text:edit")];
    const closed = [row("c1", "expired"), row("c2", "resume_failed"), ...Array.from({ length: 2500 }, (_, i) => row(`d${i}`, "answered"))];
    const [out] = menuRequest(wf, { update: text("📋 Bảng việc"), approvals: [...closed, ...open] });
    assert.deepEqual(out.body.approvals, open);
  });
});

describe("telegram_poller gives the menu keyboard back after an answer to a menu question", () => {
  it("Route updates → Keyboard back? → Send keyboard back → After keyboard back → Menu pressed?", () => {
    const wf = load();
    assert.deepEqual(targets(wf, "Route updates"), [["Keyboard back?"]]);
    assert.deepEqual(targets(wf, "Keyboard back?"), [["Send keyboard back"], ["Menu pressed?"]]);
    assert.deepEqual(targets(wf, "Send keyboard back"), [["After keyboard back"]]);
    assert.deepEqual(targets(wf, "After keyboard back"), [["Menu pressed?"]]);
    const send = nodeOf(wf, "Send keyboard back");
    assert.equal(send.parameters.url, "http://host.docker.internal:8790/telegram/send-message");
    assert.equal(send.onError, "continueRegularOutput", "a failed send never stops the command");
  });

  it("Route updates puts the send body on the command item only when the menu route asked for it", () => {
    const wf = load();
    const update = text("bãi biển", { reply_to_message: { message_id: 3, text: "🖼 Ý tưởng ảnh mới · H0422" } });
    const keyboard_back = { text: "✅ Đã nhận ý tưởng.", reply_keyboard: [["📋 Bảng việc"]] };
    const [item] = routeUpdates(wf, { update, menu: answered({ kind: "command", text: "/images H0422 bãi biển", keyboard_back }) });
    assert.equal(item.kind, "command");
    assert.deepEqual(item.keyboard_back, { chat_id: "7", ...keyboard_back });
    const [plain] = routeUpdates(wf, { update, menu: answered({ kind: "command", text: "/images H0422 bãi biển" }) });
    assert.equal("keyboard_back" in plain, false);
  });
});

describe("Route updates keeps, rewrites or replaces the update by the menu route answer (MNU-2, MNU-10)", () => {
  it("menu: a menu label never answers the awaiting_text approval; the item carries the messages", () => {
    const wf = load();
    const menu = answered({ kind: "menu", messages: [BOARD] });
    assert.deepEqual(routeUpdates(wf, { update: text("📋 Bảng việc"), approvals: [AWAITING], menu }), [{ update_id: 11, kind: "menu", chat_id: "7", messages: [BOARD] }]);
    // The same text after a pass answers the approval (the old flow is unchanged).
    const [after] = routeUpdates(wf, { update: text("2,4: tay méo"), approvals: [AWAITING], menu: answered({ kind: "pass" }) });
    assert.deepEqual(after, { update_id: 11, kind: "text_answer", approval_id: "img1", choice: "fb", resume_url: LOCAL_RESUME, text: "2,4: tay méo" });
  });

  it("menu from a pressed m: button carries pressed (the keyboard is removed before anything runs)", () => {
    const wf = load();
    const pressed = { message_id: 60, text: "📦 Sản phẩm\nĐã chọn: H0422" };
    const card = { text: "H0422 · thẻ", buttons: [[{ text: "Ảnh mới", callback_data: "m:act:images:H0422" }]] };
    const [item] = routeUpdates(wf, { update: press("m:sku:product:H0422"), menu: answered({ kind: "menu", messages: [card], pressed }) });
    assert.deepEqual(item, { update_id: 12, kind: "menu", chat_id: "7", messages: [card], pressed });
    for (const bad of [{ message_id: 0, text: "x" }, { message_id: "60", text: "x" }, { message_id: 60, text: "" }, { message_id: 60 }, null]) {
      const [out] = routeUpdates(wf, { update: press("m:sku:product:H0422"), menu: answered({ kind: "menu", messages: [card], pressed: bad }) });
      assert.equal("pressed" in out, false, JSON.stringify(bad));
    }
  });

  it("command: an m: button runs the typed command on the command path, never /logic/route-callback", () => {
    const wf = load();
    const pressed = { message_id: 60, text: "📋 Bảng việc\nĐã chọn: Chạy lại" };
    const [retry] = routeUpdates(wf, { update: press("m:retry:H0422:images:01"), menu: answered({ kind: "command", text: "/retry H0422 images 01", pressed }) });
    assert.deepEqual(retry, {
      update_id: 12,
      kind: "command",
      chat_id: "7",
      command: "retry",
      arg: "H0422 images 01",
      sku_pattern: PATTERN,
      sku_row: SKU_ROW,
      task_rows: [TASK_ROW],
      pressed,
    });
    // /intake from the inbox list gets the SKU's approvals rows, as a typed /intake does (INT-3).
    const intakeRow = { approval_id: "in1", sku: "H0500", stage: "intake_info", state: "waiting", created_at: "2026-12-16T08:00:00Z", resume_url: RESUME };
    const [intake] = routeUpdates(wf, { update: press("m:intake:H0500"), approvals: [intakeRow], menu: answered({ kind: "command", text: "/intake H0500" }) });
    assert.equal(intake.kind, "command");
    assert.deepEqual([intake.command, intake.arg, intake.sku_row], ["intake", "H0500", null]);
    assert.deepEqual(intake.approval_rows, [{ approval_id: "in1", sku: "H0500", stage: "intake_info", state: "waiting", created_at: "2026-12-16T08:00:00Z" }]);
    assert.equal("pressed" in intake, false);
  });

  it("command (KQT): Huỷ hẳn of the cancel list runs /cancel … confirm with the SKU's open approvals; verdict buttons and the fail reason run /win, /fail", () => {
    const wf = load();
    const pressed = { message_id: 60, text: "Chắc chắn huỷ bộ ảnh 01 của H0422?\nĐã chọn: Huỷ hẳn" };
    const closed = { ...AWAITING, approval_id: "img0", state: "answered" };
    const [cancel] = routeUpdates(wf, { update: press("m:cxly:images:H0422:01"), approvals: [AWAITING, closed], menu: answered({ kind: "command", text: "/cancel H0422 images 01 confirm", pressed }) });
    assert.deepEqual([cancel.kind, cancel.command, cancel.arg, cancel.sku_row, cancel.task_rows, cancel.pressed], ["command", "cancel", "H0422 images 01 confirm", SKU_ROW, [TASK_ROW], pressed]);
    // The open review with what its Huỷ hẳn needs (message and resume_url); closed rows stay out.
    assert.deepEqual(cancel.approval_rows, [AWAITING]);
    const [win] = routeUpdates(wf, { update: press("m:act:win:H0422"), menu: answered({ kind: "command", text: "/win H0422", pressed }) });
    assert.deepEqual([win.command, win.arg, win.sku_row, "approval_rows" in win], ["win", "H0422", SKU_ROW, false]);
    // A reply to "❌ Lý do fail · H0422" is the reason, never the answer of the awaiting_text review.
    const back = { text: "Menu đã mở.", reply_keyboard: [["📋 Bảng việc"]] };
    const update = text("khách chê màu", { reply_to_message: { message_id: 3, text: "❌ Lý do fail · H0422" } });
    const [fail] = routeUpdates(wf, { update, approvals: [AWAITING], menu: answered({ kind: "command", text: "/fail H0422 khách chê màu", keyboard_back: back }) });
    assert.deepEqual([fail.kind, fail.command, fail.arg, fail.sku_row], ["command", "fail", "H0422 khách chê màu", SKU_ROW]);
    assert.deepEqual(fail.keyboard_back, { chat_id: "7", ...back });
  });

  it("command: a reply to the idea question runs /images SKU idea, and is not the awaiting_text answer (MNU-8)", () => {
    const wf = load();
    const update = text("bãi biển", { reply_to_message: { message_id: 3, text: "🖼 Ý tưởng ảnh mới · H0422" } });
    const items = routeUpdates(wf, { update, approvals: [AWAITING], menu: answered({ kind: "command", text: "/images H0422 bãi biển" }) });
    assert.deepEqual(items, [{ update_id: 11, kind: "command", chat_id: "7", command: "images", arg: "H0422 bãi biển", sku_pattern: PATTERN, sku_row: SKU_ROW, task_rows: [TASK_ROW] }]);
  });

  it("pass: slash commands, approval buttons, videos and plain text keep today's items", () => {
    const wf = load();
    const pass = answered({ kind: "pass" });
    const [status] = routeUpdates(wf, { update: text("/status h0422"), menu: pass });
    assert.deepEqual([status.kind, status.command, status.arg], ["command", "status", "h0422"]);
    assert.equal("pressed" in status, false);
    // Not asked (Menu route did not run): an approval button is still a callback_raw item.
    const [approval] = routeUpdates(wf, { update: press("a:img1:ok"), approvals: [{ ...AWAITING, state: "waiting" }] });
    assert.equal(approval.kind, "callback_raw");
    const [plain] = routeUpdates(wf, { update: text("xin chào"), menu: pass });
    assert.deepEqual(plain, { update_id: 11, kind: "noop" });
  });

  it("an m: button the menu route does not know is a short notice, not a callback_raw item", () => {
    const wf = load();
    const [item] = routeUpdates(wf, { update: press("m:zzz"), menu: answered({ kind: "pass" }) });
    assert.deepEqual(item, { update_id: 12, kind: "menu", chat_id: "7", messages: [{ text: "⚠️ Nút menu không dùng được. Gõ /menu để mở lại." }] });
  });

  it("a failed menu route keeps the old flow and tells a short Vietnamese notice where nothing else would answer", () => {
    const wf = load();
    const failures = [
      { statusCode: 502, body: null },
      { error: { message: "timeout" } },
      { statusCode: 400, body: { error: { code: "BODY_INVALID", message_vi: "Thân yêu cầu sai dạng (tasks: quá 2000 dòng)." } } },
      answered({}),
      answered({ kind: "menu", messages: [] }),
      answered({ kind: "menu", messages: [{ text: "" }] }),
      answered({ kind: "command", text: "images H0422" }),
      answered({ kind: "zzz" }),
    ];
    for (const menu of failures) {
      const label = JSON.stringify(menu);
      const [command] = routeUpdates(wf, { update: text("/status h0422"), menu });
      assert.deepEqual([command.kind, command.command], ["command", "status"], `slash commands still work: ${label}`);
      const [answer] = routeUpdates(wf, { update: text("2,4: tay méo"), approvals: [AWAITING], menu });
      assert.equal(answer.kind, "text_answer", `the awaiting approval is still answered: ${label}`);
      for (const update of [text("📋 Bảng việc"), press("m:board"), text("/menu"), text("/start")]) {
        const [notice] = routeUpdates(wf, { update, menu });
        assert.equal(notice.kind, "menu", `${label} ${JSON.stringify(update)}`);
        assert.equal(notice.messages.length, 1);
        assert.match(notice.messages[0].text, /^⚠️ Menu chưa dùng được: .+\nGõ lệnh trực tiếp \(ví dụ \/status A0123\) hoặc thử lại sau ít phút\.$/);
        assert.equal("pressed" in notice, false);
      }
    }
    const [reason] = routeUpdates(wf, { update: text("📋 Bảng việc"), menu: failures[2] });
    assert.match(reason.messages[0].text, /^⚠️ Menu chưa dùng được: Thân yêu cầu sai dạng \(tasks: quá 2000 dòng\)\.\n/);
    const [http] = routeUpdates(wf, { update: text("📋 Bảng việc"), menu: failures[0] });
    assert.match(http.messages[0].text, /host_bridge không trả lời đúng \(HTTP 502\)/);
    // An approval button never goes to the menu route: a failure there cannot touch it.
    const [approval] = routeUpdates(wf, { update: press("a:img1:ok"), approvals: [{ ...AWAITING, state: "waiting" }] });
    assert.equal(approval.kind, "callback_raw");
  });

  it("a foreign chat stays a noop whatever the menu route said", () => {
    const wf = load();
    const update = { update_id: 14, message: { chat: { id: 8 }, text: "📋 Bảng việc" } };
    assert.deepEqual(routeUpdates(wf, { update, menu: answered({ kind: "menu", messages: [BOARD] }) }), [{ update_id: 14, kind: "noop" }]);
  });
});

describe("telegram_poller removes the pressed menu keyboard first and sends menu messages through the relay (MNU-4, MNU-10)", () => {
  it("Route updates → Menu pressed? → Remove keyboard (menu) → After menu press → Is callback?; without pressed straight on", () => {
    const wf = load();
    assert.deepEqual(targets(wf, "Route updates"), [["Keyboard back?"]]);
    assert.deepEqual(targets(wf, "Menu pressed?"), [["Remove keyboard (menu)"], ["Is callback?"]]);
    assert.deepEqual(targets(wf, "Remove keyboard (menu)"), [["After menu press"]]);
    assert.deepEqual(targets(wf, "After menu press"), [["Is callback?"]]);
    const left = nodeOf(wf, "Menu pressed?").parameters.conditions.conditions[0].leftValue;
    const isPressed = (json) => new Function("$json", `return (${expr(left)});`)(json);
    assert.equal(isPressed({ kind: "command", pressed: { message_id: 60, text: "x" } }), true);
    for (const json of [{ kind: "command" }, { kind: "callback_raw" }, { kind: "menu", pressed: null }]) assert.equal(isPressed(json), false, JSON.stringify(json));
  });

  it("Remove keyboard (menu) edits the pressed message as plain text with no keyboard; a failed edit does not block", () => {
    const wf = load();
    const edit = nodeOf(wf, "Remove keyboard (menu)");
    const resume = nodeOf(wf, "Remove keyboard (resume)");
    assert.equal(edit.type, resume.type);
    assert.equal(edit.typeVersion, resume.typeVersion);
    assert.deepEqual(edit.credentials, resume.credentials);
    assert.equal(edit.onError, "continueRegularOutput");
    const { chatId, messageId, text: editText, ...rest } = edit.parameters;
    assert.deepEqual(rest, { resource: "message", operation: "editMessageText", replyMarkup: "none", additionalFields: {} }, "no parse_mode: menu texts are plain");
    assert.deepEqual([chatId, messageId, editText], ["={{ $json.chat_id }}", "={{ $json.pressed.message_id }}", "={{ $json.pressed.text }}"]);
    const after = nodeOf(wf, "After menu press");
    assert.equal(after.parameters.mode, "runOnceForEachItem");
    const item = { update_id: 12, kind: "command", command: "retry" };
    const out = new Function("$", "$input", after.parameters.jsCode)(
      (name) => {
        assert.equal(name, "Route updates");
        return { item: { json: item } };
      },
      { item: { json: { ok: false, error: "Bad Request: message is not modified" } } },
    );
    assert.deepEqual(out, { json: item }, "the Telegram answer is dropped, the update item goes on");
  });

  it("a menu item answers the webhook first, then Route kind sends it: Menu messages → Send menu message → Menu reply gone?", () => {
    const wf = load();
    const left = nodeOf(wf, "Approval update?").parameters.conditions.conditions[0].leftValue;
    assert.equal(new Function("$json", `return (${expr(left)});`)({ kind: "menu" }), false, "menu answers the webhook at once (Respond (received))");
    const keys = nodeOf(wf, "Route kind").parameters.rules.values.map((r) => r.outputKey);
    assert.ok(keys.includes("menu"));
    assert.deepEqual(targets(wf, "Route kind")[keys.indexOf("menu")], ["Menu messages"]);
    assert.deepEqual(targets(wf, "Route kind").at(-1), [], "the fallback output still ends");
    assert.deepEqual(targets(wf, "Menu messages"), [["Send menu message"]]);
    assert.deepEqual(targets(wf, "Send menu message"), [["Menu reply gone?"]]);
    assert.deepEqual(targets(wf, "Menu reply gone?"), [["Send menu fallback"], []]);
    assert.deepEqual(targets(wf, "Send menu fallback"), []);
  });

  it("Menu messages shapes one POST /telegram/send-message body per message, in order", () => {
    const wf = load();
    const node = nodeOf(wf, "Menu messages");
    assert.equal(node.parameters.mode ?? "runOnceForAllItems", "runOnceForAllItems");
    const open = { text: "⬆️ Tin duyệt của H0422", reply_to_message_id: 40, not_found_text: "⚠️ Tin duyệt gốc không còn, gõ /status H0422." };
    const keyboard = { text: "Menu đã mở.", reply_keyboard: [["📋 Bảng việc"]] };
    const idea = { text: "🖼 Ý tưởng ảnh mới · H0422", force_reply: {} };
    const items = [{ json: { update_id: 12, kind: "menu", chat_id: "7", messages: [open, keyboard, idea, BOARD] } }];
    const out = new Function("$", "$input", node.parameters.jsCode)(() => {
      throw new Error("Menu messages reads only its input");
    }, { all: () => items });
    assert.deepEqual(out, [
      { json: { chat_id: "7", send_body: { chat_id: "7", text: open.text, reply_to_message_id: 40 }, not_found_text: open.not_found_text }, pairedItem: { item: 0 } },
      { json: { chat_id: "7", send_body: { chat_id: "7", text: keyboard.text, reply_keyboard: keyboard.reply_keyboard }, not_found_text: null }, pairedItem: { item: 0 } },
      { json: { chat_id: "7", send_body: { chat_id: "7", text: idea.text, force_reply: {} }, not_found_text: null }, pairedItem: { item: 0 } },
      { json: { chat_id: "7", send_body: { chat_id: "7", text: BOARD.text, buttons: BOARD.buttons }, not_found_text: null }, pairedItem: { item: 0 } },
    ]);
  });

  it("Send menu message and Send menu fallback call the relay once each (no retry: sending is not safe to repeat)", () => {
    const wf = load();
    const prompt = nodeOf(wf, "Send prompt (relay)");
    for (const name of ["Send menu message", "Send menu fallback"]) {
      const http = nodeOf(wf, name);
      assert.equal(http.type, "n8n-nodes-base.httpRequest", name);
      assert.deepEqual([http.parameters.method, http.parameters.url], ["POST", "http://host.docker.internal:8790/telegram/send-message"], name);
      assert.deepEqual(http.credentials, prompt.credentials, name);
      assert.equal(http.retryOnFail, undefined, name);
      assert.deepEqual(http.parameters.options.response, { response: { fullResponse: true, neverError: true } }, name);
    }
    assert.deepEqual(nodeOf(wf, "Send menu message").parameters.options.batching, prompt.parameters.options.batching, "messages keep their order");
    const body = { chat_id: "7", text: "x", buttons: [[{ text: "a", callback_data: "m:board" }]] };
    const sent = nodeOf(wf, "Send menu message").parameters.jsonBody;
    assert.deepEqual(JSON.parse(new Function("$json", `return (${expr(sent)});`)({ send_body: body })), body);
    const fallback = nodeOf(wf, "Send menu fallback").parameters.jsonBody;
    const message = { chat_id: "7", not_found_text: "⚠️ Tin duyệt gốc không còn, gõ /status H0422." };
    assert.deepEqual(JSON.parse(new Function("$", `return (${expr(fallback)});`)(() => ({ item: { json: message } }))), { chat_id: "7", text: message.not_found_text });
  });

  it("Menu reply gone? sends not_found_text only when the replied message is gone (TELEGRAM_MESSAGE_NOT_FOUND)", () => {
    const wf = load();
    const left = nodeOf(wf, "Menu reply gone?").parameters.conditions.conditions[0].leftValue;
    const gone = (res, notFound) => new Function("$", "$json", `return (${expr(left)});`)(() => ({ item: { json: { not_found_text: notFound } } }), res);
    const missing = { statusCode: 502, body: { error: { code: "TELEGRAM_MESSAGE_NOT_FOUND", message_vi: "x" } } };
    assert.equal(gone(missing, "⚠️ Tin duyệt gốc không còn, gõ /status H0422."), true);
    assert.equal(gone(missing, null), false);
    assert.equal(gone({ statusCode: 200, body: { ok: true, message_id: 3 } }, "x"), false);
    assert.equal(gone({ statusCode: 503, body: { error: { code: "TELEGRAM_UNAVAILABLE" } } }, "x"), false);
    assert.equal(gone({ error: { message: "ECONNREFUSED" } }, "x"), false);
  });

  it("every $('…') reference names a node that exists, and the file validates", () => {
    const text = readFileSync(fileURLToPath(new URL("../../workflows/telegram_poller.json", import.meta.url)), "utf8");
    assert.deepEqual(validateWorkflowText(text, "telegram_poller.json"), []);
    const wf = JSON.parse(text);
    const names = new Set(wf.nodes.map((n) => n.name));
    for (const node of wf.nodes) {
      for (const match of JSON.stringify(node.parameters).matchAll(/\$\('([^']+)'\)/g)) {
        assert.ok(names.has(match[1]), `${node.name} → $('${match[1]}')`);
      }
    }
  });
});
