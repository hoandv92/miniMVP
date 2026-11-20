import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

const SECRET = "q".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };

describe("files routes", () => {
  let root: string;
  let server: Server;
  let base: string;

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "camflow-files-routes-"));
    mkdirSync(join(root, "inbox", "R0001"), { recursive: true });
    mkdirSync(join(root, "sku"), { recursive: true });
    writeFileSync(join(root, "inbox", "R0001", "a.jpg"), "x");
    writeFileSync(join(root, "inbox", "R0001", "product_info.txt"), "fanpages: koko\nsell_price_usd: 5\n");
    server = createServer({ secret: SECRET, dataRoot: root, logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  const post = (path: string, body: unknown, headers: Record<string, string> = AUTH) => fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  const errorOf = async (res: Response) => ((await res.json()) as { error: { code: string; message_vi: string; action_vi: string } }).error;

  it("intake answers 200 with the files, then 409 for the same SKU and 404 for a missing inbox folder", async () => {
    const ok = await post("/files/intake", { sku: "R0001" });
    expect(ok.status).toBe(200);
    const json = (await ok.json()) as { sku: string; source_files: { path: string }[]; product_info_text: string };
    expect(json.sku).toBe("R0001");
    expect(json.source_files.map((f) => f.path)).toEqual(["a.jpg", "product_info.txt"]);
    expect(json.product_info_text).toContain("fanpages");
    expect(existsSync(join(root, "sku", "R0001", "00_source", "a.jpg"))).toBe(true);

    const again = await post("/files/intake", { sku: "R0001" });
    expect(again.status).toBe(409);
    expect((await errorOf(again)).code).toBe("SKU_EXISTS");

    const missing = await post("/files/intake", { sku: "R0002" });
    expect(missing.status).toBe(404);
    expect((await errorOf(missing)).code).toBe("INBOX_NOT_FOUND");
  });

  it("intake answers 422 for a malformed SKU and 400 for a wrong body or a broken sku_pattern", async () => {
    const bad = await post("/files/intake", { sku: "r1" });
    expect(bad.status).toBe(422);
    expect((await errorOf(bad)).code).toBe("SKU_INVALID");
    expect((await post("/files/intake", { sku: 5 })).status).toBe(400);
    expect((await post("/files/intake", { sku: "R0001", sku_pattern: "(" })).status).toBe(400);
  });

  it("write-json and write-text write inside the SKU folder; 403 for 00_source, 400 for a bad extension or path", async () => {
    await post("/files/intake", { sku: "R0001" });
    const json = await post("/files/write-json", { sku: "R0001", path: "01_analysis/brief.json", content: { a: 1 } });
    expect(json.status).toBe(200);
    expect(existsSync(join(root, "sku", "R0001", "01_analysis", "brief.json"))).toBe(true);
    expect((await post("/files/write-text", { sku: "R0001", path: "03_content/post.txt", content: "xin chào" })).status).toBe(200);
    const forbidden = await post("/files/write-text", { sku: "R0001", path: "00_source/x.txt", content: "x" });
    expect(forbidden.status).toBe(403);
    expect((await errorOf(forbidden)).code).toBe("WRITE_FORBIDDEN");
    expect((await post("/files/write-text", { sku: "R0001", path: "a.exe", content: "x" })).status).toBe(400);
    expect((await post("/files/write-text", { sku: "R0001", path: "../x.txt", content: "x" })).status).toBe(400);
    expect((await post("/files/write-text", { sku: "R0001", path: "a.txt", content: 5 })).status).toBe(400);
    expect((await post("/files/write-json", { sku: "R0009", path: "a.json", content: {} })).status).toBe(404);
  });

  it("answers 401 without the secret", async () => {
    expect((await post("/files/intake", { sku: "R0001" }, { "content-type": "application/json" })).status).toBe(401);
  });
});
