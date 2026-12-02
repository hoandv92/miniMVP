import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

/** Routes that work on an image set take an optional `set` (default 1); set 1 answers exactly as before (IMG-3). */
const SECRET = "s".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };
const SKU = "R0001";

describe("files routes with an image set", () => {
  let root: string;
  let server: Server;
  let base: string;
  const skuPath = (...parts: string[]) => join(root, "sku", SKU, ...parts);
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: AUTH, body: JSON.stringify(body) });
  const seedRound = (parts: string[], tag: string) => {
    mkdirSync(skuPath(...parts), { recursive: true });
    for (let i = 1; i <= 6; i++) writeFileSync(skuPath(...parts, `image_S${i}.jpg`), `${tag}-${i}`);
  };
  const script = (tag: string) => ({ shots: [1, 2].map((shot_no) => ({ shot_no, purpose_vi: "p", prompt_en: `p${shot_no} ${tag}` })) });

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "camflow-files-sets-"));
    mkdirSync(join(root, "inbox", SKU), { recursive: true });
    mkdirSync(join(root, "sku"), { recursive: true });
    writeFileSync(join(root, "inbox", SKU, "a.jpg"), Buffer.alloc(6_000, 1));
    server = createServer({ secret: SECRET, dataRoot: root, sopRoot: join(root, "sop"), logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await post("/files/intake", { sku: SKU })).status).toBe(200);
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  it("set 1 answers exactly like a body without set", async () => {
    seedRound(["02_images", "round_1"], "set1");
    const without = await (await post("/files/approve-round", { sku: SKU, round: 1 })).json();
    const withSet = await (await post("/files/approve-round", { sku: SKU, round: 1, set: 1 })).json();
    expect(withSet).toEqual(without);
    expect(await (await post("/files/check-approved", { sku: SKU, set: 1 })).json()).toEqual(await (await post("/files/check-approved", { sku: SKU })).json());
    expect(await (await post("/files/prepare-round", { sku: SKU, round: 2, keep: [1], set: 1 })).json()).toEqual({ sku: SKU, round: 2, files: ["02_images/round_2/image_S1.jpg"] });
  });

  it("prepare, approve and check set 02 under 02_images/set_02 without touching set 01", async () => {
    seedRound(["02_images", "round_1"], "set1");
    await post("/files/approve-round", { sku: SKU, round: 1 });

    expect(await (await post("/files/prepare-round", { sku: SKU, round: 1, set: 2 })).json()).toEqual({ sku: SKU, round: 1, files: [] });
    seedRound(["02_images", "set_02", "round_1"], "set2");
    const approved = (await (await post("/files/approve-round", { sku: SKU, round: 1, set: 2 })).json()) as { files: string[] };
    expect(approved.files[0]).toBe("02_images/set_02/approved/image_1.jpg");
    expect(readFileSync(skuPath("02_images", "approved", "image_1.jpg"), "utf8")).toBe("set1-1");
    const check = (await (await post("/files/check-approved", { sku: SKU, set: 2 })).json()) as { ready: boolean; files: string[] };
    expect(check.ready).toBe(true);
    expect(check.files[0]).toBe("02_images/set_02/approved/image_1.jpg");
  });

  it("image-prompts reads the requested set (default set 01)", async () => {
    mkdirSync(skuPath("02_images", "round_1"), { recursive: true });
    writeFileSync(skuPath("02_images", "round_1", "script.json"), JSON.stringify(script("set1")));
    const set1 = (await (await post("/files/image-prompts", { sku: SKU })).json()) as { ok: boolean; messages: string[] };
    expect(set1.messages.join(" ")).toContain("p1 set1");
    expect(await (await post("/files/image-prompts", { sku: SKU, set: 2 })).json()).toMatchObject({ ok: false });

    mkdirSync(skuPath("02_images", "set_02", "round_1"), { recursive: true });
    writeFileSync(skuPath("02_images", "set_02", "round_1", "script.json"), JSON.stringify(script("set2")));
    const set2 = (await (await post("/files/image-prompts", { sku: SKU, set: 2 })).json()) as { ok: boolean; messages: string[] };
    expect(set2.ok).toBe(true);
    expect(set2.messages.join(" ")).toContain("p1 set2");
    expect(set2.messages.join(" ")).not.toContain("set1");
    const again1 = (await (await post("/files/image-prompts", { sku: SKU, set: 1 })).json()) as { messages: string[] };
    expect(again1.messages.join(" ")).not.toContain("set2");
  });

  it("refuses a set outside 1..99 or not a whole number with 400", async () => {
    for (const set of [0, 100, 2.5, "02"]) {
      expect((await post("/files/prepare-round", { sku: SKU, round: 1, set })).status).toBe(400);
      expect((await post("/files/approve-round", { sku: SKU, round: 1, set })).status).toBe(400);
      expect((await post("/files/check-approved", { sku: SKU, set })).status).toBe(400);
      expect((await post("/files/image-prompts", { sku: SKU, set })).status).toBe(400);
    }
  });
});
