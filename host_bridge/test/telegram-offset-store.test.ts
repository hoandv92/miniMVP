import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOffsetStore, TELEGRAM_OFFSET_FILE_NAME, telegramOffsetFilePath } from "../src/telegram/offset-store.js";

let dataRoot: string;

beforeEach(async () => {
  dataRoot = await mkdtemp(join(tmpdir(), "camflow-offset-"));
});

afterEach(async () => {
  await rm(dataRoot, { recursive: true, force: true });
});

function offsetFile(): string {
  return join(dataRoot, "logs", TELEGRAM_OFFSET_FILE_NAME);
}

async function seed(content: string): Promise<void> {
  await mkdir(dirname(offsetFile()), { recursive: true });
  await writeFile(offsetFile(), content, "utf8");
}

describe("telegram offset store", () => {
  it("writes then reads back the same offset, creating the logs folder", async () => {
    const store = createOffsetStore({ dataRoot });
    await store.write(812345678);
    expect(await store.read()).toBe(812345678);

    const saved = JSON.parse(await readFile(offsetFile(), "utf8")) as { offset: unknown; updated_at: unknown };
    expect(saved.offset).toBe(812345678);
    expect(typeof saved.updated_at).toBe("string");
    expect(Number.isNaN(Date.parse(saved.updated_at as string))).toBe(false);
  });

  it("stamps updated_at from the injected clock", async () => {
    const at = new Date("2026-12-10T03:04:05.000Z");
    const store = createOffsetStore({ dataRoot, now: () => at });
    await store.write(7);
    const saved = JSON.parse(await readFile(offsetFile(), "utf8")) as { updated_at: string };
    expect(saved.updated_at).toBe(at.toISOString());
  });

  it("accepts offset 0", async () => {
    const store = createOffsetStore({ dataRoot });
    await store.write(0);
    expect(await store.read()).toBe(0);
  });

  it("returns null when the file is missing (and the logs folder too)", async () => {
    expect(await createOffsetStore({ dataRoot }).read()).toBeNull();
  });

  it("returns null when the data root itself does not exist", async () => {
    expect(await createOffsetStore({ dataRoot: join(dataRoot, "missing") }).read()).toBeNull();
  });

  it.each([
    ["corrupt JSON", "{ offset: 12"],
    ["empty file", ""],
    ["JSON null", "null"],
    ["JSON array", "[12]"],
    ["missing offset", '{"updated_at":"2026-12-10T00:00:00Z"}'],
    ["string offset", '{"offset":"12"}'],
    ["negative offset", '{"offset":-1}'],
    ["fractional offset", '{"offset":1.5}'],
    ["unsafe integer", '{"offset":1e300}'],
  ])("returns null for %s, never throws", async (_label, content) => {
    await seed(content);
    await expect(createOffsetStore({ dataRoot }).read()).resolves.toBeNull();
  });

  it("returns null when the offset path is a folder, not a file", async () => {
    await mkdir(offsetFile(), { recursive: true });
    await expect(createOffsetStore({ dataRoot }).read()).resolves.toBeNull();
  });

  it("reads a file written with a UTF-8 BOM", async () => {
    await seed('﻿{"offset":44,"updated_at":"2026-12-10T00:00:00Z"}');
    expect(await createOffsetStore({ dataRoot }).read()).toBe(44);
  });

  it("keeps the offset file strictly inside the data root, under logs", () => {
    const path = telegramOffsetFilePath(dataRoot);
    const rel = relative(dataRoot, path);
    expect(isAbsolute(path)).toBe(true);
    expect(rel.startsWith("..")).toBe(false);
    expect(isAbsolute(rel)).toBe(false);
    expect(path).toBe(offsetFile());
  });

  it("resolves a relative data root to an absolute path inside it", () => {
    const path = telegramOffsetFilePath("camflow-relative-root");
    expect(isAbsolute(path)).toBe(true);
    expect(relative(join(process.cwd(), "camflow-relative-root"), path)).toBe(join("logs", TELEGRAM_OFFSET_FILE_NAME));
  });

  it("refuses an empty data root instead of writing next to the process", () => {
    expect(() => createOffsetStore({ dataRoot: "" })).toThrow();
  });

  it("overwrites atomically: later writes win and no temp file is left behind", async () => {
    const store = createOffsetStore({ dataRoot });
    await store.write(100);
    await store.write(101);
    expect(await store.read()).toBe(101);
    expect(await readdir(join(dataRoot, "logs"))).toEqual([TELEGRAM_OFFSET_FILE_NAME]);
  });

  it("applies concurrent writes in call order (the last call wins)", async () => {
    const store = createOffsetStore({ dataRoot });
    await Promise.all([store.write(1), store.write(2), store.write(3), store.write(4)]);
    expect(await store.read()).toBe(4);
    expect(await readdir(join(dataRoot, "logs"))).toEqual([TELEGRAM_OFFSET_FILE_NAME]);
  });

  it("replaces a corrupt file on the next write", async () => {
    await seed("garbage");
    const store = createOffsetStore({ dataRoot });
    await store.write(9);
    expect(await store.read()).toBe(9);
  });

  it.each([[-1], [1.5], [Number.NaN], [Number.POSITIVE_INFINITY], [Number.MAX_SAFE_INTEGER + 2]])("rejects an invalid offset %s and keeps the old value", async (bad) => {
    const store = createOffsetStore({ dataRoot });
    await store.write(5);
    await expect(store.write(bad)).rejects.toThrow(RangeError);
    expect(await store.read()).toBe(5);
  });

  it("a failed write does not block the writes queued after it", async () => {
    const store = createOffsetStore({ dataRoot });
    const failing = store.write(-1);
    const next = store.write(6);
    await expect(failing).rejects.toThrow(RangeError);
    await next;
    expect(await store.read()).toBe(6);
  });
});
