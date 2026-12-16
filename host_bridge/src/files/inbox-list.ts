/** Folders waiting in `inbox` (MNU-6): the SKUs the menu offers to take in. Read only. */
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { DataArea, isValidSku } from "./paths.js";

const ERROR_CODE_MISSING = "ENOENT";

/** Direct sub-folder names of `inbox` that match the SKU pattern once upper-cased (as `/intake` does), sorted. */
export async function listInboxSkus(dataRoot: string, pattern?: RegExp): Promise<string[]> {
  let entries: Dirent[];
  try {
    entries = await readdir(join(dataRoot, DataArea.Inbox), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === ERROR_CODE_MISSING) return [];
    throw error;
  }
  const skus = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name.toUpperCase());
  return [...new Set(skus.filter((sku) => isValidSku(sku, pattern)))].sort();
}
