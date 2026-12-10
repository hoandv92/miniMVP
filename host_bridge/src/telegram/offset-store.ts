/**
 * Telegram getUpdates offset kept by host_bridge (TGL-2, ADR 0014).
 * The file lives at `<CAMFLOW_DATA_ROOT>\logs\telegram_offset.json` as `{"offset": n, "updated_at": iso}`.
 * Reading never throws: a missing or unreadable file means "no offset yet" (Telegram then resends the
 * unconfirmed updates, which every handler already tolerates). Writes are atomic (temp file + rename).
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { LOG_DIR_NAME } from "../http/log.js";

export const TELEGRAM_OFFSET_FILE_NAME = "telegram_offset.json";

const TEMP_SUFFIX = ".tmp";
/** Windows may briefly refuse a rename while another process (antivirus, indexer) holds the target. */
const RENAME_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const RENAME_MAX_ATTEMPTS = 3;
const RENAME_RETRY_DELAY_MS = 20;
const UTF8_BOM = "﻿";

export interface OffsetStore {
  /** The saved offset, or null when the file is missing, unreadable or invalid. Never rejects. */
  read(): Promise<number | null>;
  /** Saves `offset` atomically. Writes are applied in call order. Rejects with RangeError on an invalid offset. */
  write(offset: number): Promise<void>;
}

export interface OffsetStoreOptions {
  dataRoot: string;
  now?: () => Date;
}

interface OffsetFile {
  offset: number;
  updated_at: string;
}

function isValidOffset(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** True when `child` is strictly inside `parent` (same rule as the files path guard). */
function isStrictlyInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** Absolute path of the offset file; throws if `dataRoot` is empty or the result would leave it. */
export function telegramOffsetFilePath(dataRoot: string): string {
  if (typeof dataRoot !== "string" || dataRoot.trim() === "") {
    throw new Error("telegram offset store: dataRoot is empty.");
  }
  const root = resolve(dataRoot);
  const target = resolve(root, LOG_DIR_NAME, TELEGRAM_OFFSET_FILE_NAME);
  if (!isStrictlyInside(root, target)) {
    throw new Error("telegram offset store: offset file would resolve outside dataRoot.");
  }
  return target;
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code ?? "";
      if (attempt >= RENAME_MAX_ATTEMPTS || !RENAME_RETRY_CODES.has(code)) {
        throw error;
      }
      await delay(RENAME_RETRY_DELAY_MS);
    }
  }
}

export function createOffsetStore(options: OffsetStoreOptions): OffsetStore {
  const filePath = telegramOffsetFilePath(options.dataRoot);
  const now = options.now ?? (() => new Date());
  // Serialises writes so that a later call can never be overwritten by an earlier, slower one.
  let queue: Promise<void> = Promise.resolve();

  async function save(offset: number): Promise<void> {
    if (!isValidOffset(offset)) {
      throw new RangeError("telegram offset must be a non-negative safe integer.");
    }
    const content: OffsetFile = { offset, updated_at: now().toISOString() };
    const tempPath = `${filePath}.${process.pid}.${randomUUID()}${TEMP_SUFFIX}`;
    await mkdir(dirname(filePath), { recursive: true });
    try {
      await writeFile(tempPath, `${JSON.stringify(content)}\n`, "utf8");
      await renameWithRetry(tempPath, filePath);
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  return {
    async read() {
      try {
        const raw = await readFile(filePath, "utf8");
        const parsed = JSON.parse(raw.startsWith(UTF8_BOM) ? raw.slice(UTF8_BOM.length) : raw) as unknown;
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return null;
        }
        const offset = (parsed as { offset?: unknown }).offset;
        return isValidOffset(offset) ? offset : null;
      } catch {
        return null;
      }
    },
    write(offset) {
      const result = queue.then(() => save(offset));
      queue = result.catch(() => undefined);
      return result;
    },
  };
}
