import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

const SECRET = "q".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };

describe("logic routes", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    server = createServer({ secret: SECRET, dataRoot: "unused", logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const post = (path: string, body: unknown, headers: Record<string, string> = AUTH) => fetch(`${base}${path}`, { method: "POST", headers, body: JSON.stringify(body) });

  it("parse-feedback returns items and redo, image_count defaults to 6", async () => {
    const res = await post("/logic/parse-feedback", { text: "2,4: tay méo; 4: sai màu nắp" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { items: unknown[]; redo: number[]; errors: unknown[] };
    expect(json.redo).toEqual([2, 4]);
    expect(json.items).toHaveLength(3);
    expect(json.errors).toEqual([]);
  });

  it("parse-feedback reports an out-of-range image with 200 and errors", async () => {
    const res = await post("/logic/parse-feedback", { text: "7: sai", image_count: 6 });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { errors: { code: string }[] };
    expect(json.errors[0]?.code).toBe("IMAGE_NO_OUT_OF_RANGE");
  });

  it("parse-edits accepts colors and refuses sell_price_usd with a Vietnamese message", async () => {
    const ok = (await (await post("/logic/parse-edits", { text: "colors: đen, bạc" })).json()) as { edits: Record<string, string> };
    expect(ok.edits).toEqual({ colors: "đen, bạc" });
    const bad = (await (await post("/logic/parse-edits", { text: "sell_price_usd: 10" })).json()) as { errors: { code: string; message_vi: string }[] };
    expect(bad.errors[0]?.code).toBe("KEY_LOCKED");
    expect(bad.errors[0]?.message_vi).toContain("sell_price_usd");
  });

  it("answers 400 BODY_INVALID for a wrong body shape", async () => {
    const res = await post("/logic/parse-edits", { text: 5 });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("BODY_INVALID");
  });

  it("parse-product-info returns fields, and errors (200) for a file without a price", async () => {
    const ok = (await (await post("/logic/parse-product-info", { text: "fanpages: koko\nsell_price_usd: 29", fanpage_keys: ["koko"] })).json()) as { fields: Record<string, unknown>; errors: unknown[] };
    expect(ok.errors).toEqual([]);
    expect(ok.fields).toEqual({ fanpages: ["koko"], sell_price_usd: 29 });
    const res = await post("/logic/parse-product-info", { text: "fanpages: koko" });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { errors: { code: string }[] }).errors[0]?.code).toBe("PRICE_MISSING");
  });

  it("parse-product-info answers 400 for a wrong body shape", async () => {
    const res = await post("/logic/parse-product-info", { text: "x", fanpage_keys: "koko" });
    expect(res.status).toBe(400);
  });

  it("answers 401 without the secret", async () => {
    const res = await post("/logic/parse-edits", { text: "a: b" }, { "content-type": "application/json" });
    expect(res.status).toBe(401);
  });
});