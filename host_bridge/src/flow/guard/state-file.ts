/**
 * Small persisted JSON state files of the Flow guard (`taint.json`, `breaker.json`) under
 * `<dataRoot>\flow\`. Writes reuse the manifest's atomic write and are serialized per file.
 * A corrupt file is never silently wiped: its text is copied to `<name>.corrupt-<timestamp>`.
 */
import * as nodeFs from "node:fs/promises";
import { join, resolve } from "node:path";
import type { z } from "zod";
import { sleep as realSleep } from "../timing.js";
import { type AtomicFs, writeFileAtomic } from "../store/manifest.js";

/** Folder under `CAMFLOW_DATA_ROOT` holding the Flow module's own state. */
export const FLOW_STATE_DIR = "flow";
export const STATE_SCHEMA_VERSION = 1;
const JSON_INDENT = 2;
const CORRUPT_SUFFIX = ".corrupt-";
/** `:` and `.` are not safe in Windows file names. */
const UNSAFE_STAMP_CHARS = /[:.]/g;

export function flowStatePath(dataRoot: string, fileName: string): string {
  return join(dataRoot, FLOW_STATE_DIR, fileName);
}

export enum FlowGuardErrorCode {
  NOT_LOADED = "FLOW_GUARD_NOT_LOADED",
  STATE_UNREADABLE = "FLOW_GUARD_STATE_UNREADABLE",
  WRITE_FAILED = "FLOW_GUARD_WRITE_FAILED",
}

export class FlowGuardError extends Error {
  constructor(
    readonly code: FlowGuardErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = "FlowGuardError";
  }
}

/** Something the operator should know that did not stop the module (logged later by the runner). */
export interface StateWarning {
  code: string;
  message_vi: string;
  action_vi: string;
  at: string;
}

export interface StateFileOptions {
  fs?: Partial<AtomicFs>;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export type StateRead<T> =
  | { status: "missing" }
  | { status: "ok"; data: T }
  /** `copyPath` is null when even the copy could not be written. */
  | { status: "corrupt"; text: string; copyPath: string | null };

export function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

/**
 * JSON-safe deep copy for state files and logs: cycles become `"[Circular]"`, bigint becomes a
 * string, Errors keep name and message, functions and symbols are dropped.
 */
export function toJsonSafe(value: unknown): unknown {
  const ancestors: unknown[] = [];
  const replacer = function (this: unknown, _key: string, current: unknown): unknown {
    if (typeof current === "bigint") {
      return current.toString();
    }
    if (current instanceof Error) {
      return { name: current.name, message: current.message };
    }
    if (typeof current !== "object" || current === null) {
      return current;
    }
    while (ancestors.length > 0 && ancestors.at(-1) !== this) {
      ancestors.pop();
    }
    if (ancestors.includes(current)) {
      return "[Circular]";
    }
    ancestors.push(current);
    return current;
  };
  const text = JSON.stringify(value, replacer);
  return text === undefined ? null : JSON.parse(text);
}

export class JsonStateFile<T> {
  private readonly fs: Partial<AtomicFs>;
  private readonly readFile: AtomicFs["readFile"];
  private readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
  private readonly queueKey: string;
  /** One write queue per file across every instance in this process, so two stores never interleave. */
  private static readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    readonly filePath: string,
    private readonly schema: z.ZodType<T>,
    options: StateFileOptions = {},
  ) {
    this.fs = options.fs ?? {};
    this.readFile = options.fs?.readFile ?? ((path, encoding) => nodeFs.readFile(path, encoding));
    this.sleep = options.sleep ?? realSleep;
    this.now = options.now ?? (() => new Date());
    const absolute = resolve(filePath);
    this.queueKey = process.platform === "win32" ? absolute.toLowerCase() : absolute;
  }

  /**
   * Reads and validates the file. A corrupt file is copied aside first. Any read failure other
   * than "file missing" throws `STATE_UNREADABLE`: the caller decides what fails safe.
   */
  read(unreadable: (cause: unknown) => FlowGuardError): Promise<StateRead<T>> {
    return this.enqueue(async () => {
      let text: string;
      try {
        text = await this.readFile(this.filePath, "utf8");
      } catch (error) {
        if (errorCode(error) === "ENOENT") {
          return { status: "missing" } as const;
        }
        throw unreadable(error);
      }
      const data = this.parse(text);
      if (data !== null) {
        return { status: "ok", data } as const;
      }
      return { status: "corrupt", text, copyPath: await this.keepCorruptCopy(text) } as const;
    });
  }

  /**
   * Computes the next content from the valid content on disk (null when missing or invalid) and
   * writes it atomically, after every earlier write of this file.
   */
  update(next: (onDisk: T | null) => T, writeFailed: (cause: unknown) => FlowGuardError): Promise<T> {
    return this.enqueue(async () => {
      let onDisk: T | null = null;
      try {
        onDisk = this.parse(await this.readFile(this.filePath, "utf8"));
      } catch {
        onDisk = null; // missing or unreadable: the caller's in-memory state is the truth
      }
      const data = next(onDisk);
      try {
        await writeFileAtomic(this.filePath, `${JSON.stringify(data, null, JSON_INDENT)}\n`, { fs: this.fs, sleep: this.sleep });
      } catch (error) {
        throw writeFailed(error);
      }
      return data;
    });
  }

  private parse(text: string): T | null {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    const result = this.schema.safeParse(parsed);
    return result.success ? result.data : null;
  }

  private async keepCorruptCopy(text: string): Promise<string | null> {
    const stamp = this.now().toISOString().replace(UNSAFE_STAMP_CHARS, "-");
    const copyPath = `${this.filePath}${CORRUPT_SUFFIX}${stamp}`;
    try {
      await writeFileAtomic(copyPath, text, { fs: this.fs, sleep: this.sleep });
      return copyPath;
    } catch {
      return null;
    }
  }

  /** Runs `task` after every earlier task on this file settled; one failure never blocks later ones. */
  private enqueue<R>(task: () => Promise<R>): Promise<R> {
    const previous = JsonStateFile.queues.get(this.queueKey) ?? Promise.resolve();
    const run = previous.then(task, task);
    const settled = run.catch(() => undefined);
    JsonStateFile.queues.set(this.queueKey, settled);
    void settled.then(() => {
      if (JsonStateFile.queues.get(this.queueKey) === settled) {
        JsonStateFile.queues.delete(this.queueKey);
      }
    });
    return run;
  }
}
