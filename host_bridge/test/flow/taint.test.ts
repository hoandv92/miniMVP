import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FlowGuardError, FlowGuardErrorCode } from "../../src/flow/guard/state-file.js";
import {
  canonicalProjectUrl,
  projectIdOf,
  TaintReasonKind,
  TaintStore,
  taintFilePath,
} from "../../src/flow/guard/taint.js";

const FIXED_NOW = new Date("2026-11-18T03:00:00.000Z");
const now = () => FIXED_NOW;
const noSleep = async () => undefined;

const PROJECT_A = "https://flow.google.com/project/abc-123";
const PROJECT_B = "https://flow.google.com/project/def-456";

let root: string;
let file: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "camflow-taint-"));
  file = taintFilePath(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function loaded(): Promise<TaintStore> {
  const store = new TaintStore(file, { now, sleep: noSleep });
  await store.load();
  return store;
}

function onDisk(): { entries: { url: string; projectId: string; reason_kind: string; at: string }[] } {
  return JSON.parse(readFileSync(file, "utf8"));
}

function writeRaw(text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, "utf8");
}

describe("taint file location", () => {
  it("lives at <dataRoot>/flow/taint.json", () => {
    expect(taintFilePath(root)).toBe(join(root, "flow", "taint.json"));
  });
});

describe("project URL normalization", () => {
  it.each([
    [PROJECT_A, "abc-123"],
    [`${PROJECT_A}/`, "abc-123"],
    [`${PROJECT_A}?tab=media#top`, "abc-123"],
    [`${PROJECT_A}/edit/scene/9`, "abc-123"],
    ["https://FLOW.google.com/project/abc-123", "abc-123"],
  ])("%s → project id %s", (url, id) => {
    expect(projectIdOf(url)).toBe(id);
    expect(canonicalProjectUrl(url)).toBe(PROJECT_A);
  });

  it.each([
    ["https://flow.google.com/"],
    ["https://flow.google.com/project/"],
    ["https://flow.google.com/project//x"],
    ["http://flow.google.com/project/abc-123"],
    ["https://evil.example.com/project/abc-123"],
    ["https://accounts.google.com/signin"],
    ["not a url"],
    [""],
  ])("%s is not a Project URL", (url) => {
    expect(projectIdOf(url)).toBeNull();
    expect(canonicalProjectUrl(url)).toBeNull();
  });
});

describe("TaintStore: add and match", () => {
  it("starts empty when no file exists, without a warning", async () => {
    const store = await loaded();
    expect(store.list()).toEqual([]);
    expect(store.warnings()).toEqual([]);
  });

  it("stores the canonical Project URL with id, reason and time", async () => {
    const store = await loaded();

    const entry = await store.add(`${PROJECT_A}/?x=1#y`, TaintReasonKind.UNUSUAL_ACTIVITY);

    const expected = {
      url: PROJECT_A,
      projectId: "abc-123",
      reason_kind: TaintReasonKind.UNUSUAL_ACTIVITY,
      at: FIXED_NOW.toISOString(),
    };
    expect(entry).toEqual(expected);
    expect(store.list()).toEqual([expected]);
    expect(onDisk().entries).toEqual([expected]);
  });

  it("matches the same Project with query, hash, trailing slash or sub-path", async () => {
    const store = await loaded();
    await store.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY);

    for (const url of [PROJECT_A, `${PROJECT_A}/`, `${PROJECT_A}?a=1`, `${PROJECT_A}#h`, `${PROJECT_A}/edit`]) {
      expect(store.isTainted(url)).toBe(true);
    }
    expect(store.isTainted(PROJECT_B)).toBe(false);
    expect(store.isTainted("https://flow.google.com/project/abc-1234")).toBe(false);
    expect(store.isTainted("https://flow.google.com/")).toBe(false);
  });

  it("ignores non-Project URLs gracefully: returns null and writes nothing", async () => {
    const store = await loaded();

    expect(await store.add("https://flow.google.com/", TaintReasonKind.UNUSUAL_ACTIVITY)).toBeNull();
    expect(await store.add("garbage", TaintReasonKind.UNUSUAL_ACTIVITY)).toBeNull();

    expect(store.list()).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it("keeps the first entry when the same Project is tainted again", async () => {
    let clock = FIXED_NOW;
    const store = new TaintStore(file, { now: () => clock, sleep: noSleep });
    await store.load();
    const first = await store.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY);

    clock = new Date("2026-11-19T00:00:00.000Z");
    const second = await store.add(`${PROJECT_A}/`, TaintReasonKind.UNUSUAL_ACTIVITY_BANNER);

    expect(second).toEqual(first);
    expect(store.list()).toHaveLength(1);
  });

  it("exposes a bound isTainted usable as a plain callback (FlowSession / driver)", async () => {
    const store = await loaded();
    await store.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY);
    const { isTainted } = store;

    expect(isTainted(`${PROJECT_A}?q=1`)).toBe(true);
    expect(["https://flow.google.com/project/zzz", PROJECT_A].filter(isTainted)).toEqual([PROJECT_A]);
  });

  it("has no API that removes a tainted Project (spec 10.3: permanent)", async () => {
    const store = await loaded();
    const methods = Object.getOwnPropertyNames(Object.getPrototypeOf(store));
    for (const forbidden of ["remove", "delete", "clear", "untaint", "reset"]) {
      expect(methods).not.toContain(forbidden);
      expect((store as unknown as Record<string, unknown>)[forbidden]).toBeUndefined();
    }
  });

  it("refuses use before load (wiring bug, never a silent empty list)", () => {
    const store = new TaintStore(file, { now, sleep: noSleep });
    expect(() => store.isTainted(PROJECT_A)).toThrow(FlowGuardError);
    expect(() => store.list()).toThrow(FlowGuardError);
  });
});

describe("TaintStore: persistence", () => {
  it("survives a restart: a new store on the same file still taints the Project", async () => {
    const first = await loaded();
    await first.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY);

    const restarted = await loaded();

    expect(restarted.isTainted(`${PROJECT_A}/`)).toBe(true);
    expect(restarted.list().map((entry) => entry.projectId)).toEqual(["abc-123"]);
  });

  it("concurrent adds all land and the file stays valid JSON", async () => {
    const store = await loaded();
    const ids = Array.from({ length: 25 }, (_, index) => `p${index}`);

    await Promise.all(ids.map((id) => store.add(`https://flow.google.com/project/${id}`, TaintReasonKind.UNUSUAL_ACTIVITY)));

    expect(onDisk().entries.map((entry) => entry.projectId).sort()).toEqual([...ids].sort());
    expect(readdirSync(dirname(file)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  });

  it("two stores on the same file never drop each other's entries (append-only union)", async () => {
    const one = await loaded();
    const two = await loaded();

    await Promise.all([one.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY), two.add(PROJECT_B, TaintReasonKind.UNUSUAL_ACTIVITY)]);

    expect(onDisk().entries.map((entry) => entry.projectId).sort()).toEqual(["abc-123", "def-456"]);
  });

  it("keeps the taint in memory and reports a Vietnamese error when the write fails", async () => {
    const store = new TaintStore(file, {
      now,
      sleep: noSleep,
      fs: {
        writeFile: async () => {
          throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
        },
      },
    });
    await store.load();
    const listened: string[] = [];
    store.onTaint((entry) => listened.push(entry.url));

    const failure = await store.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FlowGuardError);
    expect((failure as FlowGuardError).code).toBe(FlowGuardErrorCode.WRITE_FAILED);
    expect((failure as FlowGuardError).message_vi).toMatch(/sổ đen/);
    expect(store.isTainted(PROJECT_A)).toBe(true);
    expect(listened).toEqual([PROJECT_A]);
  });
});

describe("TaintStore: corrupt file", () => {
  it("does not crash, keeps a .corrupt-<timestamp> copy and records a Vietnamese warning", async () => {
    const garbage = '{"entries": [ this is not json';
    writeRaw(garbage);

    const store = await loaded();

    const copies = readdirSync(dirname(file)).filter((name) => name.startsWith("taint.json.corrupt-"));
    expect(copies).toEqual(["taint.json.corrupt-2026-11-18T03-00-00-000Z"]);
    expect(readFileSync(join(dirname(file), copies[0] as string), "utf8")).toBe(garbage);
    expect(store.warnings()).toHaveLength(1);
    expect(store.warnings()[0]?.message_vi).toMatch(/sổ đen/i);
    expect(store.warnings()[0]?.action_vi.length).toBeGreaterThan(10);
  });

  it("salvages Project URLs still readable in a corrupt file (fail safe: more taint, never less)", async () => {
    writeRaw(`{"entries":[{"url":"${PROJECT_A}","projectId":"abc-123"},{"url":"${PROJECT_B}/" BROKEN`);

    const store = await loaded();

    expect(store.isTainted(PROJECT_A)).toBe(true);
    expect(store.isTainted(PROJECT_B)).toBe(true);
    expect(store.list().every((entry) => entry.reason_kind === TaintReasonKind.RECOVERED_FROM_CORRUPT_FILE)).toBe(true);
    // The repaired list is written back, so the next start reads a valid file.
    const restarted = await loaded();
    expect(restarted.warnings()).toEqual([]);
    expect(restarted.isTainted(PROJECT_B)).toBe(true);
  });

  it("treats valid JSON with the wrong shape as corrupt too", async () => {
    writeRaw(JSON.stringify({ entries: [{ url: 42 }] }));

    const store = await loaded();

    expect(store.list()).toEqual([]);
    expect(store.warnings()).toHaveLength(1);
  });

  it("refuses to start when the file exists but cannot be read (cannot prove what is tainted)", async () => {
    const store = new TaintStore(file, {
      now,
      sleep: noSleep,
      fs: {
        readFile: async () => {
          throw Object.assign(new Error("locked"), { code: "EBUSY" });
        },
      },
    });

    const failure = await store.load().catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(FlowGuardError);
    expect((failure as FlowGuardError).code).toBe(FlowGuardErrorCode.STATE_UNREADABLE);
    expect((failure as FlowGuardError).action_vi.length).toBeGreaterThan(10);
  });
});

describe("TaintStore: onTaint listeners", () => {
  it("fires once per newly tainted Project, not for repeats, and survives a throwing listener", async () => {
    const store = await loaded();
    const seen: string[] = [];
    store.onTaint(() => {
      throw new Error("listener bug");
    });
    const unsubscribe = store.onTaint((entry) => seen.push(entry.projectId));

    await store.add(PROJECT_A, TaintReasonKind.UNUSUAL_ACTIVITY);
    await store.add(`${PROJECT_A}/`, TaintReasonKind.UNUSUAL_ACTIVITY);
    unsubscribe();
    await store.add(PROJECT_B, TaintReasonKind.UNUSUAL_ACTIVITY);

    expect(seen).toEqual(["abc-123"]);
    expect(store.isTainted(PROJECT_B)).toBe(true);
  });
});
