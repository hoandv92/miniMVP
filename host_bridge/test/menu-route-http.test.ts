import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createServer } from "../src/server.js";

const SECRET = "s".repeat(32);
let root: string;
let server: ReturnType<typeof createServer>;
let url: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "menu-http-"));
  mkdirSync(join(root, "inbox", "GF393"), { recursive: true });
  server = createServer({ secret: SECRET, dataRoot: root });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/logic/menu-route`;
});
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

const post = (body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json", "X-Bridge-Secret": SECRET }, body: JSON.stringify(body) });

describe("POST /logic/menu-route", () => {
  it("reads the inbox for the Nhập SKU button", async () => {
    const response = await post({ update: { message: { text: "📥 Nhập SKU" } }, tasks: [], approvals: [], skus: [], settings: {} });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ kind: "menu", messages: [{ buttons: [[{ callback_data: "m:intake:GF393" }]] }] });
  });

  it("refuses a body of the wrong shape", async () => {
    expect((await post({ update: {} })).status).toBe(400);
  });
});
