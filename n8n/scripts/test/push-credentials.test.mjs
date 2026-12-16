// push.mjs: a credential written by name only (telegram_bot) must reach n8n with the id of a credential that exists there.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveCredentialIds } from "../lib/workflows.mjs";

const node = (name, credentials) => ({ name, credentials });
const workflow = (...nodes) => ({ name: "wf", nodes });
const telegram = (name, id) => ({ telegramApi: id ? { id, name } : { name } });

describe("resolveCredentialIds", () => {
  it("takes the id of the only live credential of the type, whatever its name, and reports it", () => {
    const file = workflow(node("Send", telegram("telegram_bot")));
    const live = [workflow(node("A", telegram("Telegram account", "T1")), node("B", telegram("Telegram account", "T1")))];
    const result = resolveCredentialIds(file, live);
    assert.deepEqual(result.workflow.nodes[0].credentials.telegramApi, { id: "T1", name: "Telegram account" });
    assert.deepEqual(result.mapped, [{ type: "telegramApi", name: "telegram_bot", id: "T1", live_name: "Telegram account", nodes: 1 }]);
    assert.deepEqual(result.problems, []);
    assert.equal("id" in file.nodes[0].credentials.telegramApi, false, "the input is not changed");
  });

  it("prefers the live credential with the same name when the type has several", () => {
    const live = [workflow(node("A", telegram("other", "T1")), node("B", telegram("telegram_bot", "T2")))];
    const result = resolveCredentialIds(workflow(node("Send", telegram("telegram_bot"))), live);
    assert.equal(result.workflow.nodes[0].credentials.telegramApi.id, "T2");
  });

  it("refuses to guess between several credentials of the type when none has the name", () => {
    const live = [workflow(node("A", telegram("one", "T1")), node("B", telegram("two", "T2")))];
    const result = resolveCredentialIds(workflow(node("Send", telegram("telegram_bot"))), live);
    assert.deepEqual(result.mapped, []);
    assert.equal(result.problems.length, 1);
    assert.equal(result.problems[0].code, "CREDENTIAL_AMBIGUOUS");
  });

  it("leaves references with an id alone, and name-only ones when n8n has no workflow using the type (new install)", () => {
    const file = workflow(node("Send", telegram("telegram_bot")), node("Http", { httpHeaderAuth: { id: "H1", name: "secret" } }), node("Code"));
    const result = resolveCredentialIds(file, [workflow(node("A", { httpHeaderAuth: { id: "H9", name: "secret" } }))]);
    assert.deepEqual(result.workflow, file);
    assert.deepEqual([result.mapped, result.problems], [[], []]);
  });
});
