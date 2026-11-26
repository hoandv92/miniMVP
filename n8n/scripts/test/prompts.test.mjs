// Prompt files: the workflows replace every `{{name}}` in a prompt, so the header comment must not hold any, or the brief and
// the SOP are inserted twice (the drafts prompt doubled to 14k characters and Google refused it with 503 when busy).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const DIR = new URL("../../../sop/prompts/", import.meta.url);

test("prompt header comments name their variables without {{ }}", () => {
  const files = readdirSync(DIR).filter((name) => name.endsWith(".md"));
  assert.ok(files.length > 0);
  for (const name of files) {
    const text = readFileSync(new URL(name, DIR), "utf-8");
    const comment = text.startsWith("<!--") ? text.slice(0, text.indexOf("-->")) : "";
    assert.ok(!comment.includes("{{"), `${name}: the header comment holds a {{variable}}`);
  }
});
