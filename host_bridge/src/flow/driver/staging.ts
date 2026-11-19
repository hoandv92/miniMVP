import * as nodeFs from "node:fs/promises";
import { basename, join } from "node:path";
import { FLOW_STATE_DIR } from "../guard/state-file.js";
import { type AtomicFs, writeFileAtomic } from "../store/manifest.js";

/**
 * Staging of reference images for upload. The older tool that ran without flags handed Flow's file chooser a real
 * file path (`setFiles([absolutePath])`), so we do the same instead of an in-memory payload: each reference is copied
 * once under its content-hashed name (trap B6) into `<dataRoot>\flow\uploads\`, and that path is set.
 *
 * Same hash ⇒ same name ⇒ the staged file is reused. Nothing in the folder is ever deleted here.
 */

export const UPLOADS_DIR_NAME = "uploads";

/** Copies `bytes` to a file named `name` and returns its absolute path. */
export type StageFile = (name: string, bytes: Uint8Array) => Promise<string>;

export interface StagerFs extends AtomicFs {
  stat(path: string): Promise<{ size: number; isFile(): boolean }>;
}

export function flowUploadsDir(dataRoot: string): string {
  return join(dataRoot, FLOW_STATE_DIR, UPLOADS_DIR_NAME);
}

/** A bare file name only: the content-hashed names never carry a folder, so anything else is a programming error. */
function assertBareName(name: string): void {
  if (name === "" || name === "." || name === ".." || basename(name) !== name || name.includes("/") || name.includes("\\")) {
    throw new RangeError(`stageFile needs a bare file name, got ${JSON.stringify(name)}`);
  }
}

async function existingSize(fs: Pick<StagerFs, "stat">, path: string): Promise<number | null> {
  try {
    const stats = await fs.stat(path);
    return stats.isFile() ? stats.size : null;
  } catch {
    return null;
  }
}

/**
 * Production stager over `dir`. A file already staged under the name with the same size is reused as is
 * (the name carries the content hash); otherwise it is written atomically, so a crash never leaves half a file.
 */
export function createFileStager(dir: string, fs: Partial<StagerFs> = {}): StageFile {
  const stat = fs.stat ?? ((path: string) => nodeFs.stat(path));
  return async (name, bytes) => {
    assertBareName(name);
    const target = join(dir, name);
    if ((await existingSize({ stat }, target)) === bytes.byteLength) {
      return target;
    }
    await writeFileAtomic(target, bytes, { fs });
    return target;
  };
}
