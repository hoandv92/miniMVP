import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { rename as realRename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type AtomicFs,
  type Manifest,
  ManifestError,
  ManifestErrorCode,
  ManifestStore,
  newManifest,
  ShotStatus,
  writeFileAtomic,
} from "../../src/flow/store/manifest.js";

const FIXED_NOW = new Date("2026-11-18T03:00:00.000Z");
const now = () => FIXED_NOW;
const noSleep = async () => undefined;

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "camflow-manifest-"));
  file = join(dir, "manifest.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function onDisk(): Manifest {
  return JSON.parse(readFileSync(file, "utf8")) as Manifest;
}

function leftovers(): string[] {
  return readdirSync(dir).filter((name) => name !== "manifest.json");
}

async function seeded(fs?: Partial<AtomicFs>): Promise<ManifestStore> {
  const store = new ManifestStore(file, { now, sleep: noSleep, fs });
  await store.save(newManifest("job-1", ["S1", "S2", "S3"], FIXED_NOW));
  return store;
}

describe("newManifest", () => {
  it("starts every shot as pending with empty results", () => {
    const manifest = newManifest("job-1", ["S1", "S2"], FIXED_NOW);
    expect(manifest.jobId).toBe("job-1");
    expect(manifest.shots).toEqual([
      { shotId: "S1", status: ShotStatus.PENDING, files: [], flowMediaIds: [], seeds: [], durationMs: null, attempts: 0 },
      { shotId: "S2", status: ShotStatus.PENDING, files: [], flowMediaIds: [], seeds: [], durationMs: null, attempts: 0 },
    ]);
  });
});

describe("ManifestStore: save and load", () => {
  it("round-trips through disk and leaves no temp file", async () => {
    const store = await seeded();
    expect(onDisk().shots).toHaveLength(3);
    expect(leftovers()).toEqual([]);
    const again = new ManifestStore(file, { now });
    expect(await again.load()).toEqual(store.snapshot());
  });

  it("returns null when there is no manifest yet", async () => {
    expect(await new ManifestStore(file).load()).toBeNull();
  });

  it("refuses a corrupt manifest with a Vietnamese explanation", async () => {
    writeFileSync(file, '{"jobId": "job-1", "shots": [', "utf8");
    const error = await new ManifestStore(file).load().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ManifestError);
    expect((error as ManifestError).code).toBe(ManifestErrorCode.CORRUPT);
    expect((error as ManifestError).message_vi).toMatch(/manifest/);
    expect((error as ManifestError).action_vi.length).toBeGreaterThan(0);
  });

  it("refuses a manifest with the wrong shape", async () => {
    writeFileSync(file, JSON.stringify({ jobId: "job-1", shots: [{ shotId: "S1", status: "exploded" }] }), "utf8");
    await expect(new ManifestStore(file).load()).rejects.toMatchObject({ code: ManifestErrorCode.CORRUPT });
  });
});

describe("ManifestStore: updateShot (trap B2)", () => {
  it("changes only the named shot", async () => {
    const store = await seeded();
    await store.updateShot("S1", { status: ShotStatus.COMPLETED, files: ["02_images/round_1/image_S1.png"], attempts: 1 });
    const before = onDisk();
    const updated = await store.updateShot("S2", {
      status: ShotStatus.ERROR,
      error: { code: "FLOW_IMAGES_TIMEOUT", message_vi: "Chưa nhận được ảnh sau 90 giây.", action_vi: "Kiểm tra cửa sổ Chrome." },
      attempts: 1,
    });
    const after = onDisk();
    expect(updated.status).toBe(ShotStatus.ERROR);
    expect(after.shots[0]).toEqual(before.shots[0]);
    expect(after.shots[2]).toEqual(before.shots[2]);
    expect(after.shots[0]?.status).toBe(ShotStatus.COMPLETED);
    expect(after.shots[1]?.error?.code).toBe("FLOW_IMAGES_TIMEOUT");
  });

  it("accepts a function patch for read-modify-write", async () => {
    const store = await seeded();
    await store.updateShot("S1", (shot) => ({ attempts: shot.attempts + 1, status: ShotStatus.RUNNING }));
    await store.updateShot("S1", (shot) => ({ attempts: shot.attempts + 1 }));
    expect(onDisk().shots[0]).toMatchObject({ attempts: 2, status: ShotStatus.RUNNING });
  });

  it("drops a stale error when the shot completes", async () => {
    const store = await seeded();
    await store.updateShot("S1", { status: ShotStatus.ERROR, error: { code: "X", message_vi: "lỗi", action_vi: "làm lại" } });
    await store.updateShot("S1", { status: ShotStatus.RUNNING });
    await store.updateShot("S1", { status: ShotStatus.COMPLETED });
    expect(onDisk().shots[0]?.error).toBeUndefined();
  });

  it("never turns a completed shot into error", async () => {
    const store = await seeded();
    await store.updateShot("S1", { status: ShotStatus.COMPLETED });
    await expect(
      store.updateShot("S1", { status: ShotStatus.ERROR, error: { code: "X", message_vi: "lỗi", action_vi: "làm lại" } }),
    ).rejects.toMatchObject({ code: ManifestErrorCode.COMPLETED_SHOT_LOCKED });
    expect(onDisk().shots[0]?.status).toBe(ShotStatus.COMPLETED);
  });

  it("refuses an unknown shot and an attempt to rename a shot", async () => {
    const store = await seeded();
    await expect(store.updateShot("NOPE", { status: ShotStatus.RUNNING })).rejects.toMatchObject({
      code: ManifestErrorCode.SHOT_UNKNOWN,
    });
    await store.updateShot("S1", { shotId: "S9" } as never);
    expect(onDisk().shots.map((shot) => shot.shotId)).toEqual(["S1", "S2", "S3"]);
  });

  it("refuses updates before anything was loaded or saved", async () => {
    await expect(new ManifestStore(file).updateShot("S1", { attempts: 1 })).rejects.toMatchObject({
      code: ManifestErrorCode.NOT_LOADED,
    });
  });

  it("does not let callers mutate the stored state through returned objects", async () => {
    const store = await seeded();
    const shot = await store.updateShot("S1", { files: ["a.png"] });
    shot.files.push("evil.png");
    const snapshot = store.snapshot();
    snapshot?.shots[0]?.files.push("evil2.png");
    expect(store.snapshot()?.shots[0]?.files).toEqual(["a.png"]);
  });
});

describe("ManifestStore: serialized writes", () => {
  it("applies concurrent updates one after another without losing any", async () => {
    const store = await seeded();
    const updates: Promise<unknown>[] = [];
    for (let index = 0; index < 20; index += 1) {
      updates.push(store.updateShot("S1", (shot) => ({ attempts: shot.attempts + 1 })));
      updates.push(store.updateShot(index % 2 === 0 ? "S2" : "S3", (shot) => ({ seeds: [...shot.seeds, index] })));
    }
    await Promise.all(updates);
    const manifest = onDisk();
    expect(manifest.shots[0]?.attempts).toBe(20);
    expect(manifest.shots[1]?.seeds).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
    expect(manifest.shots[2]?.seeds).toEqual([1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
    expect(leftovers()).toEqual([]);
  });

  it("keeps going after one write fails", async () => {
    let failNext = false;
    const store = await seeded({
      rename: async (from, to) => {
        if (failNext) {
          failNext = false;
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        }
        await realRename(from, to);
      },
    });
    failNext = true;
    const failed = store.updateShot("S1", { attempts: 1 });
    const next = store.updateShot("S2", { attempts: 1 });
    await expect(failed).rejects.toMatchObject({ code: ManifestErrorCode.WRITE_FAILED });
    await next;
    // The failed update never reached disk or memory; the next one did.
    expect(onDisk().shots.map((shot) => shot.attempts)).toEqual([0, 1, 0]);
    expect(store.snapshot()?.shots.map((shot) => shot.attempts)).toEqual([0, 1, 0]);
  });
});

describe("ManifestStore: crash safety (FR-11)", () => {
  it("keeps the previous manifest intact when the rename fails, and removes its temp file", async () => {
    const store = await seeded({
      rename: async () => {
        throw Object.assign(new Error("simulated crash"), { code: "EIO" });
      },
    }).catch(() => null);
    expect(store).toBeNull(); // the very first save cannot succeed with this fs

    const good = await seeded();
    const previous = readFileSync(file, "utf8");
    const broken = new ManifestStore(file, {
      now,
      sleep: noSleep,
      fs: {
        rename: async () => {
          throw Object.assign(new Error("simulated crash"), { code: "EIO" });
        },
      },
    });
    await broken.load();
    await expect(broken.updateShot("S1", { status: ShotStatus.COMPLETED })).rejects.toBeInstanceOf(ManifestError);
    expect(readFileSync(file, "utf8")).toBe(previous);
    expect(leftovers()).toEqual([]);
    expect(good.snapshot()?.shots[0]?.status).toBe(ShotStatus.PENDING);
  });

  it("ignores and cleans a temp file left by a process killed after writing it", async () => {
    await seeded();
    const previous = readFileSync(file, "utf8");
    // Process killed between "temp written" and "rename": temp exists, rename never ran, no cleanup.
    const killed = new ManifestStore(file, {
      now,
      sleep: noSleep,
      fs: {
        rename: async () => {
          throw Object.assign(new Error("killed"), { code: "EKILLED" });
        },
        rm: async () => undefined,
      },
    });
    await killed.load();
    await expect(killed.updateShot("S1", { status: ShotStatus.COMPLETED })).rejects.toBeInstanceOf(ManifestError);
    expect(leftovers()).toHaveLength(1);
    expect(leftovers()[0]).toMatch(/^manifest\.json\..*\.tmp$/);
    expect(readFileSync(file, "utf8")).toBe(previous);

    // Restart: the leftover is ignored and removed; the last good manifest is what loads.
    const restarted = new ManifestStore(file, { now });
    const loaded = await restarted.load();
    expect(loaded?.shots[0]?.status).toBe(ShotStatus.PENDING);
    expect(leftovers()).toEqual([]);
  });

  it("does not touch unrelated files in the folder while cleaning", async () => {
    await seeded();
    writeFileSync(join(dir, "other.json.123.tmp"), "x");
    writeFileSync(join(dir, "manifest.json.bak"), "x");
    await new ManifestStore(file).load();
    expect(leftovers().sort()).toEqual(["manifest.json.bak", "other.json.123.tmp"]);
  });

  it("retries a rename blocked for a moment by Windows (EPERM), then succeeds", async () => {
    let blocked = 2;
    const store = await seeded({
      rename: async (from, to) => {
        if (blocked > 0) {
          blocked -= 1;
          throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
        }
        await realRename(from, to);
      },
    });
    expect(blocked).toBe(0);
    expect(store.snapshot()?.jobId).toBe("job-1");
    expect(onDisk().jobId).toBe("job-1");
  });
});

describe("writeFileAtomic", () => {
  it("writes the full content under the final name only at the end", async () => {
    const target = join(dir, "data.bin");
    const seen: string[][] = [];
    await writeFileAtomic(target, Buffer.from("hello"), {
      fs: {
        rename: async (from, to) => {
          seen.push(readdirSync(dir));
          await realRename(from, to);
        },
      },
    });
    expect(seen[0]?.some((name) => name.startsWith("data.bin.") && name.endsWith(".tmp"))).toBe(true);
    expect(seen[0]).not.toContain("data.bin");
    expect(readFileSync(target, "utf8")).toBe("hello");
    expect(readdirSync(dir)).toEqual(["data.bin"]);
  });
});
