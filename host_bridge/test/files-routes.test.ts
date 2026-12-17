import { existsSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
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
    mkdirSync(join(root, "sop", "prompts"), { recursive: true });
    writeFileSync(join(root, "sop", "prompts", "analyze_product.md"), "Prompt {{categories}}");
    writeFileSync(join(root, "inbox", "R0001", "a.jpg"), Buffer.alloc(6_000, 1));
    writeFileSync(join(root, "inbox", "R0001", "b.png"), Buffer.alloc(7_000, 2));
    writeFileSync(join(root, "inbox", "R0001", "product_info.txt"), "fanpages: koko\nsell_price_usd: 5\n");
    server = createServer({ secret: SECRET, dataRoot: root, sopRoot: join(root, "sop"), logger: silentLogger });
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
    expect(json.source_files.map((f) => f.path)).toEqual(["a.jpg", "b.png", "product_info.txt"]);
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

  it("list-videos lists the videos of video\\ and 00_source\\ (VID-1)", async () => {
    await post("/files/intake", { sku: "R0001" });
    mkdirSync(join(root, "sku", "R0001", "video"), { recursive: true });
    writeFileSync(join(root, "sku", "R0001", "video", "clip.mp4"), Buffer.alloc(5));
    const res = await post("/files/list-videos", { sku: "R0001" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ sku: "R0001", video: [{ name: "clip.mp4", path: "video/clip.mp4", bytes: 5 }], source: [] });
    expect((await post("/files/list-videos", { sku: "R0002" })).status).toBe(404);
    expect((await post("/files/list-videos", { sku: "../x" })).status).toBe(422);
  });

  it("read-inbox-info and write-inbox-info handle only inbox/<sku>/product_info.txt (INT-3)", async () => {
    expect(await (await post("/files/read-inbox-info", { sku: "R0001" })).json()).toEqual({ sku: "R0001", inbox_exists: true, sku_exists: false, text: "fanpages: koko\nsell_price_usd: 5\n" });
    const written = await post("/files/write-inbox-info", { sku: "R0001", text: "fanpages: koko\nsell_price_usd: 11\n" });
    expect(written.status).toBe(200);
    expect(await (await post("/files/read-inbox-info", { sku: "R0001" })).json()).toMatchObject({ text: "fanpages: koko\nsell_price_usd: 11\n" });
    expect((await post("/files/write-inbox-info", { sku: "R0009", text: "x" })).status).toBe(404);
    expect((await post("/files/write-inbox-info", { sku: "R0001", text: "" })).status).toBe(400);
    expect((await post("/files/write-inbox-info", { sku: "R0001", text: "x", path: "a.txt" })).status).toBe(400);
  });

  it("check-video answers ok for a valid mp4 and a message for a broken one (LCH-1, P6 Task 15)", async () => {
    await post("/files/intake", { sku: "R0001" });
    mkdirSync(join(root, "sku", "R0001", "video"), { recursive: true });
    const box = (type: string, payload: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, 8 + payload.length]), Buffer.from(type, "ascii"), payload]);
    writeFileSync(join(root, "sku", "R0001", "video", "good.mp4"), Buffer.concat([box("ftyp", Buffer.alloc(4)), box("moov", Buffer.alloc(4))]));
    writeFileSync(join(root, "sku", "R0001", "video", "GF393_03.mp4"), Buffer.concat([box("ftyp", Buffer.alloc(4)), box("mdat", Buffer.alloc(4))]));
    const good = await post("/files/check-video", { sku: "R0001", path: "video/good.mp4" });
    expect(good.status).toBe(200);
    expect(await good.json()).toMatchObject({ sku: "R0001", ok: true, checked: true });
    const broken = await post("/files/check-video", { sku: "R0001", path: "video/GF393_03.mp4" });
    expect(broken.status).toBe(200);
    expect(await broken.json()).toMatchObject({ ok: false, reason: "MOOV_MISSING", message_vi: expect.stringContaining("GF393_03.mp4") });
    expect((await post("/files/check-video", { sku: "R0001", path: "../x.mp4" })).status).toBe(400);
  });

  it("read-video streams a SKU video, whole or from an offset (LCH-1, P5 Task 7)", async () => {
    await post("/files/intake", { sku: "R0001" });
    mkdirSync(join(root, "sku", "R0001", "video"), { recursive: true });
    const bytes = Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256));
    writeFileSync(join(root, "sku", "R0001", "video", "clip.mp4"), bytes);
    const whole = await post("/files/read-video", { sku: "R0001", path: "video/clip.mp4" });
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-type")).toBe("video/mp4");
    expect(whole.headers.get("content-length")).toBe("300");
    expect(whole.headers.get("x-file-size")).toBe("300");
    expect(whole.headers.get("x-offset")).toBe("0");
    expect(Buffer.from(await whole.arrayBuffer()).equals(bytes)).toBe(true);
    const tail = await post("/files/read-video", { sku: "R0001", path: "video/clip.mp4", offset: 250 });
    expect(tail.status).toBe(200);
    expect(tail.headers.get("x-offset")).toBe("250");
    expect(Buffer.from(await tail.arrayBuffer()).equals(bytes.subarray(250))).toBe(true);
    const chunk = await post("/files/read-video", { sku: "R0001", path: "video/clip.mp4", offset: 100, length: 50 });
    expect(chunk.status).toBe(200);
    expect(chunk.headers.get("content-length")).toBe("50");
    expect(chunk.headers.get("x-file-size")).toBe("300");
    expect(chunk.headers.get("x-offset")).toBe("100");
    expect(Buffer.from(await chunk.arrayBuffer()).equals(bytes.subarray(100, 150))).toBe(true);
    const clipped = await post("/files/read-video", { sku: "R0001", path: "video/clip.mp4", offset: 280, length: 50 });
    expect(clipped.headers.get("content-length")).toBe("20");
    expect(Buffer.from(await clipped.arrayBuffer()).equals(bytes.subarray(280))).toBe(true);
    expect((await post("/files/read-video", { sku: "R0001", path: "video/clip.mp4", length: 0 })).status).toBe(400);
    expect((await post("/files/read-video", { sku: "R0001", path: "../x.mp4" })).status).toBe(400);
    expect((await post("/files/read-video", { sku: "R0001", path: "01_analysis/clip.mp4" })).status).toBe(400);
    expect((await post("/files/read-video", { sku: "R0001", path: "video/clip.txt" })).status).toBe(400);
    expect((await post("/files/read-video", { sku: "R0001", path: "video/clip.mp4", offset: 300 })).status).toBe(400);
    expect((await post("/files/read-video", { sku: "R0001", path: "video/none.mp4" })).status).toBe(404);
    expect((await post("/files/read-video", { sku: "R0001" })).status).toBe(400);
  });

  it("image-prompts sends the latest prompt of each image across rounds (IMG-4)", async () => {
    await post("/files/intake", { sku: "R0001" });
    expect(await (await post("/files/image-prompts", { sku: "R0001" })).json()).toMatchObject({ ok: false });
    const shots = (round: number, nos: number[]) => ({ shots: nos.map((shot_no) => ({ shot_no, purpose_vi: "p", prompt_en: `p${shot_no} r${round}` })) });
    for (const [round, nos] of [[1, [1, 2, 3]], [2, [2]]] as const) {
      mkdirSync(join(root, "sku", "R0001", "02_images", `round_${round}`), { recursive: true });
      writeFileSync(join(root, "sku", "R0001", "02_images", `round_${round}`, "script.json"), JSON.stringify(shots(round, [...nos])));
    }
    const all = (await (await post("/files/image-prompts", { sku: "R0001" })).json()) as { ok: boolean; messages: string[] };
    expect(all.ok).toBe(true);
    expect(all.messages.join(" ")).toContain("p2 r2");
    expect(all.messages.join(" ")).not.toContain("p2 r1");
    const one = (await (await post("/files/image-prompts", { sku: "R0001", image_no: 3 })).json()) as { ok: boolean; messages: string[] };
    expect(one.messages).toHaveLength(1);
    expect(one.messages[0]).toContain("p3 r1");
    expect(await (await post("/files/image-prompts", { sku: "R0001", image_no: 9 })).json()).toMatchObject({ ok: false });
    expect((await post("/files/image-prompts", { sku: "R0009" })).status).toBe(404);
  });

  it("read-sop, read-json, read-images and copy-references work end-to-end", async () => {
    const sop = await post("/files/read-sop", { path: "prompts/analyze_product.md" });
    expect(sop.status).toBe(200);
    expect(((await sop.json()) as { text: string }).text).toContain("Prompt");
    expect((await post("/files/read-sop", { path: "../x.md" })).status).toBe(400);
    expect((await post("/files/read-sop", { path: "missing.md" })).status).toBe(404);

    await post("/files/intake", { sku: "R0001" });
    await post("/files/write-json", { sku: "R0001", path: "01_analysis/brief.json", content: { ok: 1 } });
    const brief = await post("/files/read-json", { sku: "R0001", path: "01_analysis/brief.json" });
    expect(brief.status).toBe(200);
    expect(((await brief.json()) as { content: unknown }).content).toEqual({ ok: 1 });

    await post("/files/write-text", { sku: "R0001", path: "03_content/post_vi.txt", content: "Bài {PRICE}" });
    const post_vi = await post("/files/read-text", { sku: "R0001", path: "03_content/post_vi.txt" });
    expect(post_vi.status).toBe(200);
    expect(await post_vi.json()).toEqual({ sku: "R0001", path: "03_content/post_vi.txt", text: "Bài {PRICE}" });
    expect((await post("/files/read-text", { sku: "R0001", path: "03_content/missing.txt" })).status).toBe(404);
    expect((await post("/files/read-text", { sku: "R0001", path: "01_analysis/brief.json" })).status).toBe(400);
    expect((await post("/files/read-text", { sku: "R0001", path: "../x.txt" })).status).toBe(400);
    expect((await post("/files/read-text", { sku: "R0001" })).status).toBe(400);

    const imgs = await post("/files/read-images", { sku: "R0001", pick_source: true });
    expect(imgs.status).toBe(200);
    expect(((await imgs.json()) as { images: { path: string }[] }).images.map((i) => i.path)).toEqual(["a.jpg", "b.png"]);
    expect((await post("/files/read-images", { sku: "R0001" })).status).toBe(400);

    const refs = await post("/files/copy-references", { sku: "R0001", source_files: ["a.jpg", "b.png"] });
    expect(refs.status).toBe(200);
    expect(((await refs.json()) as { files: string[] }).files).toEqual(["01_analysis/reference/ref_1.jpg", "01_analysis/reference/ref_2.png"]);
    expect(existsSync(join(root, "sku", "R0001", "01_analysis", "reference", "ref_2.png"))).toBe(true);
    expect(((await (await post("/files/copy-references", { sku: "R0001", source_files: ["a.jpg", "b.png"] })).json()) as { anchor_file: unknown }).anchor_file).toBeNull();
    const anchored = await post("/files/copy-references", { sku: "R0001", source_files: ["a.jpg", "b.png"], anchor_file: "b.png" });
    expect(anchored.status).toBe(200);
    expect(((await anchored.json()) as { anchor_file: string }).anchor_file).toBe("01_analysis/reference/anchor.png");
    expect(existsSync(join(root, "sku", "R0001", "01_analysis", "reference", "anchor.png"))).toBe(true);
    expect((await post("/files/copy-references", { sku: "R0001", source_files: ["a.jpg", "b.png"], anchor_file: "missing.jpg" })).status).toBe(404);

    const prep1 = await post("/files/prepare-round", { sku: "R0001", round: 1, keep: [] });
    expect(prep1.status).toBe(200);
    for (let i = 1; i <= 6; i++) {
      writeFileSync(join(root, "sku", "R0001", "02_images", "round_1", `image_S${i}.jpg`), `b${i}`);
    }
    const prep2 = await post("/files/prepare-round", { sku: "R0001", round: 2, keep: [1, 3] });
    expect(prep2.status).toBe(200);
    expect(((await prep2.json()) as { files: string[] }).files).toHaveLength(2);

    const app = await post("/files/approve-round", { sku: "R0001", round: 1 });
    expect(app.status).toBe(200);
    expect(((await app.json()) as { approved_names: string[] }).approved_names).toHaveLength(6);
    const chk = await post("/files/check-approved", { sku: "R0001" });
    expect(((await chk.json()) as { ready: boolean }).ready).toBe(true);
  });

  it("answers 401 without the secret", async () => {
    expect((await post("/files/intake", { sku: "R0001" }, { "content-type": "application/json" })).status).toBe(401);
  });

  it("image-sizes answers the pixel size of a round's images and refuses a path outside the SKU (NOUP-3)", async () => {
    const png = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write("IHDR", 12, "ascii");
    png.writeUInt32BE(2048, 16);
    png.writeUInt32BE(2048, 20);
    mkdirSync(join(root, "sku", "R0002", "02_images", "round_1"), { recursive: true });
    writeFileSync(join(root, "sku", "R0002", "02_images", "round_1", "image_S1.png"), png);
    const ok = await post("/files/image-sizes", { sku: "R0002", files: ["02_images/round_1/image_S1.png", "02_images/round_1/gone.png"] });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      sku: "R0002",
      images: [
        { index: 1, file: "02_images/round_1/image_S1.png", width: 2048, height: 2048, bytes: 33 },
        { index: 2, file: "02_images/round_1/gone.png", width: null, height: null, bytes: null },
      ],
    });
    expect((await post("/files/image-sizes", { sku: "R0002", files: ["../R0003/x.png"] })).status).toBe(400);
    expect((await post("/files/image-sizes", { sku: "R0002", files: [] })).status).toBe(400);
    expect((await post("/files/image-sizes", { sku: "R0002", files: ["a.png"] }, { "content-type": "application/json" })).status).toBe(401);
  });

  it("clean-watermarks answers one result per image, keeps an unreadable file and refuses a path outside the SKU (WMK)", async () => {
    mkdirSync(join(root, "sku", "R0002", "02_images", "round_1"), { recursive: true });
    writeFileSync(join(root, "sku", "R0002", "02_images", "round_1", "image_S1.png"), "not a png");
    const ok = await post("/files/clean-watermarks", { sku: "R0002", files: ["02_images/round_1/image_S1.png"], enabled: true });
    expect(ok.status).toBe(200);
    const answer = (await ok.json()) as { sku: string; images: { file: string; outcome: string }[] };
    expect(answer.sku).toBe("R0002");
    expect(answer.images).toMatchObject([{ file: "02_images/round_1/image_S1.png", outcome: "unsupported_format" }]);
    expect(readFileSync(join(root, "sku", "R0002", "02_images", "round_1", "image_S1.png"), "utf8")).toBe("not a png");
    expect((await post("/files/clean-watermarks", { sku: "R0002", files: ["../R0003/x.png"], enabled: true })).status).toBe(400);
    expect((await post("/files/clean-watermarks", { sku: "R0002", files: ["a.png"] })).status).toBe(400);
    expect((await post("/files/clean-watermarks", { sku: "R0002", files: ["a.png"], enabled: true }, { "content-type": "application/json" })).status).toBe(401);
  });
});
