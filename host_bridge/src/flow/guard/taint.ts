/**
 * Project taint list (Flow spec 10.3, FR-10). A Project that got the "unusual activity" flag is
 * broken for good, so its URL is recorded permanently in `<dataRoot>\flow\taint.json` and never
 * chosen again: not by tab selection (FlowSession), not by `openProject` (driver), not after a
 * restart. There is deliberately no API to remove an entry; an operator who is sure edits the file.
 *
 * Matching is by Project id, so `/project/X`, `/project/X/`, `/project/X?a=1` and `/project/X/edit`
 * are the same Project. The file is append-only: every write is the union of memory and disk.
 */
import { z } from "zod";
import { isFlowProjectUrl } from "../browser/tabs.js";
import {
  FlowGuardError,
  FlowGuardErrorCode,
  flowStatePath,
  JsonStateFile,
  STATE_SCHEMA_VERSION,
  type StateFileOptions,
  type StateWarning,
} from "./state-file.js";

export const TAINT_FILE_NAME = "taint.json";
export const FLOW_PROJECT_URL_PREFIX = "https://flow.google.com/project/";
const PROJECT_ID_SEGMENT = 2; // "", "project", "<id>"
/** Finds Project URLs in the text of a corrupt file, to keep as much of the list as possible. */
const SALVAGE_PROJECT_URL = /flow\.google\.com\/project\/([^\s"'\\/?#<>,\]}]+)/gi;

export const TaintReasonKind = {
  UNUSUAL_ACTIVITY: "unusual_activity",
  UNUSUAL_ACTIVITY_BANNER: "unusual_activity_banner",
  RECOVERED_FROM_CORRUPT_FILE: "recovered_from_corrupt_file",
} as const;

export type TaintReasonKindValue = (typeof TaintReasonKind)[keyof typeof TaintReasonKind];

export interface TaintEntry {
  /** Canonical Project URL: `https://flow.google.com/project/<id>`. */
  url: string;
  projectId: string;
  reason_kind: string;
  at: string;
}

const entrySchema = z.object({
  url: z.string().min(1),
  projectId: z.string().min(1),
  reason_kind: z.string().min(1),
  at: z.string(),
});

const fileSchema = z.object({
  schemaVersion: z.number().int(),
  entries: z.array(entrySchema),
});

type TaintFile = z.infer<typeof fileSchema>;

export function taintFilePath(dataRoot: string): string {
  return flowStatePath(dataRoot, TAINT_FILE_NAME);
}

/** The Project id of a Flow Project URL, or null for anything else (home page, other hosts, garbage). */
export function projectIdOf(url: string): string | null {
  if (typeof url !== "string" || !isFlowProjectUrl(url)) {
    return null;
  }
  const id = new URL(url).pathname.split("/")[PROJECT_ID_SEGMENT];
  return id === undefined || id === "" ? null : id;
}

export function canonicalProjectUrl(url: string): string | null {
  const id = projectIdOf(url);
  return id === null ? null : `${FLOW_PROJECT_URL_PREFIX}${id}`;
}

function salvage(text: string, at: string): TaintEntry[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(SALVAGE_PROJECT_URL)) {
    if (match[1] !== undefined) {
      ids.add(match[1]);
    }
  }
  return [...ids].map((projectId) => ({
    url: `${FLOW_PROJECT_URL_PREFIX}${projectId}`,
    projectId,
    reason_kind: TaintReasonKind.RECOVERED_FROM_CORRUPT_FILE,
    at,
  }));
}

const taintErrors = {
  notLoaded: () =>
    new FlowGuardError(
      FlowGuardErrorCode.NOT_LOADED,
      "Sổ đen Project của module Flow chưa được nạp nên chưa biết Project nào bị cấm.",
      "Đây là lỗi lập trình trong host_bridge: gọi TaintStore.load() trước khi chọn tab hay Project.",
    ),
  unreadable: (path: string, cause: unknown) =>
    new FlowGuardError(
      FlowGuardErrorCode.STATE_UNREADABLE,
      `Không đọc được sổ đen Project Flow (${path}); không chạy tiếp vì có thể chọn lại Project đã bị gắn cờ.`,
      "Kiểm file không bị chương trình khác khóa và ổ đĩa còn truy cập được, rồi khởi động lại host_bridge.",
      { cause },
    ),
  writeFailed: (path: string, cause: unknown) =>
    new FlowGuardError(
      FlowGuardErrorCode.WRITE_FAILED,
      `Không ghi được sổ đen Project Flow vào ${path}; Project vẫn bị cấm trong lần chạy này nhưng có thể mất sau khi khởi động lại.`,
      "Kiểm ổ đĩa còn chỗ và thư mục flow không bị khóa; trước khi khởi động lại host_bridge, báo MeoHuHong ghi lại URL Project trong nhật ký.",
      { cause },
    ),
};

export class TaintStore {
  private readonly file: JsonStateFile<TaintFile>;
  private entries: Map<string, TaintEntry> | null = null;
  private readonly warningList: StateWarning[] = [];
  private readonly listeners = new Set<(entry: TaintEntry) => void>();

  constructor(
    readonly filePath: string,
    options: StateFileOptions = {},
  ) {
    this.file = new JsonStateFile(filePath, fileSchema, options);
  }

  /**
   * Bound so it can be handed to `FlowSession` / `FlowPageDriver` as-is. True when the URL is a
   * Project whose id is in the list; non-Project URLs are never tainted.
   */
  readonly isTainted = (url: string): boolean => {
    const entries = this.loaded();
    const id = projectIdOf(url);
    return id !== null && entries.has(id);
  };

  /**
   * Reads the list. Missing file ⇒ empty. Corrupt file ⇒ a `.corrupt-<timestamp>` copy, every
   * Project URL still readable in it is kept, the repaired list is written back and a warning is
   * recorded. An unreadable file throws: without the list a flagged Project could be reopened.
   */
  async load(): Promise<TaintEntry[]> {
    const read = await this.file.read((cause) => taintErrors.unreadable(this.filePath, cause));
    const at = this.file.now().toISOString();
    let entries: TaintEntry[] = [];
    if (read.status === "ok") {
      entries = read.data.entries;
    } else if (read.status === "corrupt") {
      entries = salvage(read.text, at);
      this.warn({
        code: "FLOW_TAINT_FILE_CORRUPT",
        message_vi: `Sổ đen Project Flow (${this.filePath}) bị hỏng; đã giữ bản lỗi ở ${read.copyPath ?? "(không chép được)"} và khôi phục ${entries.length} Project đọc được.`,
        action_vi: "Mở bản lỗi xem còn URL Project nào bị gắn cờ mà chưa được khôi phục; nếu có, báo MeoHuHong thêm lại vào sổ đen.",
      });
    }
    this.entries = new Map(entries.map((entry) => [entry.projectId, entry]));
    if (read.status === "corrupt") {
      await this.persist().catch((error: unknown) => this.warnFrom(error));
    }
    return this.list();
  }

  /**
   * Taints the Project of `url` permanently. Returns the entry (the existing one when already
   * tainted: the first reason is kept) or null when `url` is not a Project URL. Memory changes
   * and listeners fire before the disk write, so a failed write still protects this run; the
   * write failure is then thrown as `FLOW_GUARD_WRITE_FAILED`.
   */
  async add(url: string, reason: TaintReasonKindValue): Promise<TaintEntry | null> {
    const entries = this.loaded();
    const projectId = projectIdOf(url);
    if (projectId === null) {
      return null;
    }
    const existing = entries.get(projectId);
    if (existing !== undefined) {
      return { ...existing };
    }
    const entry: TaintEntry = {
      url: `${FLOW_PROJECT_URL_PREFIX}${projectId}`,
      projectId,
      reason_kind: reason,
      at: this.file.now().toISOString(),
    };
    entries.set(projectId, entry);
    this.notify(entry);
    await this.persist();
    return { ...entry };
  }

  list(): TaintEntry[] {
    return [...this.loaded().values()].map((entry) => ({ ...entry }));
  }

  warnings(): StateWarning[] {
    return this.warningList.map((warning) => ({ ...warning }));
  }

  /** Called once per newly tainted Project, e.g. to drop the driver's chip memory (spec 10.3 step 1). */
  onTaint(listener: (entry: TaintEntry) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private async persist(): Promise<void> {
    await this.file.update(
      (onDisk) => {
        const union = new Map((onDisk?.entries ?? []).map((entry) => [entry.projectId, entry]));
        for (const entry of this.loaded().values()) {
          if (!union.has(entry.projectId)) {
            union.set(entry.projectId, entry);
          }
        }
        return { schemaVersion: STATE_SCHEMA_VERSION, entries: [...union.values()] };
      },
      (cause) => taintErrors.writeFailed(this.filePath, cause),
    );
  }

  private notify(entry: TaintEntry): void {
    for (const listener of this.listeners) {
      try {
        listener({ ...entry });
      } catch (error) {
        this.warn({
          code: "FLOW_TAINT_LISTENER_FAILED",
          message_vi: `Một bộ nghe sổ đen Project bị lỗi (${error instanceof Error ? error.name : typeof error}); Project vẫn đã vào sổ đen.`,
          action_vi: "Báo MeoHuHong kiểm phần dọn trí nhớ ảnh tham chiếu của driver.",
        });
      }
    }
  }

  private warn(warning: Omit<StateWarning, "at">): void {
    this.warningList.push({ ...warning, at: this.file.now().toISOString() });
  }

  private warnFrom(error: unknown): void {
    if (error instanceof FlowGuardError) {
      this.warn({ code: error.code, message_vi: error.message_vi, action_vi: error.action_vi });
    }
  }

  private loaded(): Map<string, TaintEntry> {
    if (this.entries === null) {
      throw taintErrors.notLoaded();
    }
    return this.entries;
  }
}
