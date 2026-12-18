import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type FilesError, FilesErrorCode } from "../src/files/errors.js";
import { readImageSetInputs } from "../src/files/rounds.js";
import type { RequestLogger } from "../src/http/log.js";
import { createServer } from "../src/server.js";

/** What `/images SKU` needs from the SKU folder (IMG-3, Task 7): the source photos and every scene any set already used. */
const SECRET = "s".repeat(40);
const AUTH = { "X-Bridge-Secret": SECRET, "content-type": "application/json" };
const silentLogger: RequestLogger = { write: async () => undefined };
const SKU = "R0001";

describe("readImageSetInputs and POST /files/image-set-inputs", () => {
  let root: string;
  let server: Server;
  let base: string;
  const skuPath = (...parts: string[]) => join(root, "sku", SKU, ...parts);
  const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: "POST", headers: AUTH, body: JSON.stringify(body) });
  const writeScript = (parts: string[], content: string) => {
    mkdirSync(skuPath(...parts), { recursive: true });
    writeFileSync(skuPath(...parts, "script.json"), content);
  };

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "camflow-set-inputs-"));
    mkdirSync(join(root, "inbox", SKU), { recursive: true });
    mkdirSync(join(root, "sku"), { recursive: true });
    writeFileSync(join(root, "inbox", SKU, "a.jpg"), Buffer.alloc(6_000, 1));
    writeFileSync(join(root, "inbox", SKU, "b.png"), Buffer.alloc(6_000, 2));
    writeFileSync(join(root, "inbox", SKU, "product_info.txt"), "name: tÃºi");
    server = createServer({ secret: SECRET, dataRoot: root, sopRoot: join(root, "sop"), logger: silentLogger });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    expect((await post("/files/intake", { sku: SKU })).status).toBe(200);
  });
  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(root, { recursive: true, force: true });
  });

  it("counts the source photos and lists the scenes of every round of every set, set 01 first, without repeats", async () => {
    writeScript(["02_images", "round_2"], JSON.stringify({ scene_id: "street" }));
    writeScript(["02_images", "round_1"], JSON.stringify({ scene_id: "cafe" }));
    writeScript(["02_images", "round_3"], JSON.stringify({ scene_id: "cafe" }));
    writeScript(["02_images", "set_02", "round_1"], JSON.stringify({ scene_id: "beach" }));
    writeScript(["02_images", "set_03", "round_1"], "{ not json");
    writeScript(["02_images", "set_03", "round_2"], JSON.stringify({ story_vi: "no scene" }));
    writeScript(["02_images", "set_x", "round_1"], JSON.stringify({ scene_id: "ignored" }));
    writeScript(["02_images", "approved"], JSON.stringify({ scene_id: "ignored_too" }));
    const expected = {
      sku: SKU,
      source_images: 2,
      used_scene_ids: ["cafe", "street", "beach"],
      used_by_set: [
        { set: 1, scene_ids: ["cafe", "street"] },
        { set: 2, scene_ids: ["beach"] },
      ],
    };
    expect(await readImageSetInputs(root, SKU)).toEqual(expected);
    expect(await (await post("/files/image-set-inputs", { sku: SKU })).json()).toEqual(expected);
  });

  it("counts the scene of every shot too (IMG-5), and lists the scenes of each set in the order they were first used", async () => {
    writeScript(["02_images", "set_02", "round_1"], JSON.stringify({ scene_id: "cafe", shots: [{ scene_id: "cafe" }, { scene_id: "lobby" }, { scene_id: "pool" }, { shot_no: 4 }] }));
    writeScript(["02_images", "set_02", "round_2"], JSON.stringify({ scene_id: "lobby", shots: [{ scene_id: "garden" }] }));
    const inputs = await readImageSetInputs(root, SKU);
    expect(inputs.used_scene_ids).toEqual(["cafe", "lobby", "pool", "garden"]);
    expect(inputs.used_by_set).toEqual([{ set: 2, scene_ids: ["cafe", "lobby", "pool", "garden"] }]);
  });

  it("a SKU without any image set has no used scene; an empty 00_source has no source photo", async () => {
    expect(await readImageSetInputs(root, SKU)).toEqual({ sku: SKU, source_images: 2, used_scene_ids: [], used_by_set: [] });
    rmSync(skuPath("00_source"), { recursive: true, force: true });
    expect(await readImageSetInputs(root, SKU)).toEqual({ sku: SKU, source_images: 0, used_scene_ids: [], used_by_set: [] });
  });

  it("a SKU folder that does not exist is SKU_NOT_FOUND; a bad body is 400", async () => {
    const error = await readImageSetInputs(root, "Z9999").catch((e: unknown) => e);
    expect((error as FilesError).code).toBe(FilesErrorCode.SkuNotFound);
    expect((await post("/files/image-set-inputs", { sku: "Z9999" })).status).toBe(404);
    expect((await post("/files/image-set-inputs", { sku: SKU, set: 2 })).status).toBe(400);
  });
});
