import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as nodeFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileStager, flowUploadsDir } from "../../src/flow/driver/staging.js";
import { hashedReferenceName } from "../../src/flow/images/ref-names.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "flow-staging-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const BYTES = Buffer.from("pixels-of-a-reference");
const NAME = hashedReferenceName("ref_1.jpg", BYTES);

describe("flowUploadsDir", () => {
  it("is <dataRoot>/flow/uploads", () => {
    expect(flowUploadsDir(root)).toBe(join(root, "flow", "uploads"));
  });
});

describe("createFileStager", () => {
  it("writes the bytes under the given name inside the folder (created when missing) and returns the absolute path", async () => {
    const dir = flowUploadsDir(root);
    const stage = createFileStager(dir);

    const path = await stage(NAME, BYTES);

    expect(path).toBe(join(dir, NAME));
    expect(readFileSync(path).equals(BYTES)).toBe(true);
    // Atomic write: no temp file is left next to it.
    expect(readdirSync(dir)).toEqual([NAME]);
  });

  it("reuses a file already staged under the same (content-hashed) name without writing again", async () => {
    const dir = flowUploadsDir(root);
    let writes = 0;
    const stage = createFileStager(dir, {
      writeFile: async (path, data, options) => {
        writes += 1;
        await nodeFs.writeFile(path, data, options);
      },
    });

    const first = await stage(NAME, BYTES);
    const second = await stage(NAME, BYTES);

    expect(second).toBe(first);
    expect(writes).toBe(1);
  });

  it("rewrites a staged file whose size does not match (e.g. truncated by an old crash)", async () => {
    const dir = flowUploadsDir(root);
    const stage = createFileStager(dir);
    await stage(NAME, BYTES);
    writeFileSync(join(dir, NAME), "short");

    await stage(NAME, BYTES);

    expect(readFileSync(join(dir, NAME)).equals(BYTES)).toBe(true);
  });

  it("leaves other files in the folder alone", async () => {
    const dir = flowUploadsDir(root);
    const stage = createFileStager(dir);
    await stage(NAME, BYTES);
    writeFileSync(join(dir, "other-123456789abc.png"), "x");

    await stage(hashedReferenceName("ref_2.png", Buffer.from("b")), Buffer.from("b"));

    expect(readdirSync(dir).sort()).toHaveLength(3);
  });

  it.each(["", ".", "..", "../x.jpg", "a/b.jpg", "a\\b.jpg"])("refuses a name that is not a bare file name: %j", async (name) => {
    const stage = createFileStager(flowUploadsDir(root));
    await expect(stage(name, BYTES)).rejects.toBeInstanceOf(RangeError);
  });

  it("a write failure propagates (the driver turns it into REFERENCE_STAGING_FAILED)", async () => {
    const stage = createFileStager(flowUploadsDir(root), {
      writeFile: async () => {
        throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      },
    });
    await expect(stage(NAME, BYTES)).rejects.toThrow(/ENOSPC/);
  });
});
