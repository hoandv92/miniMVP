/**
 * Which Flow image models are out of quota, and until when (spec FMS-4). Flow limits a model per 24 hours ("you have 0
 * Nano Banana 3 images left ... resets in about 19 hours"); a job that learns it records the model here so the next jobs
 * go straight to the fallback instead of waiting 150 seconds per batch, and the model comes back by itself at the
 * recorded time. State file `<dataRoot>\flow\quota.json`, written atomically. A missing or corrupt file blocks nothing.
 */
import { z } from "zod";
import {
  FlowGuardError,
  FlowGuardErrorCode,
  flowStatePath,
  JsonStateFile,
  STATE_SCHEMA_VERSION,
  type StateFileOptions,
  type StateRead,
  type StateWarning,
} from "./state-file.js";

export const QUOTA_FILE_NAME = "quota.json";
/** Added to Flow's "resets in about N hours" (it rounds), so a job never starts a minute too early. */
export const QUOTA_SAFETY_MARGIN_MS = 10 * 60_000;
/** Wait recorded when Flow's sentence has no hours. */
export const DEFAULT_QUOTA_WAIT_MINUTES = 60;
const MS_PER_HOUR = 3_600_000;
const MS_PER_MINUTE = 60_000;

export const QuotaChoiceReason = { PREFERRED: "preferred", FALLBACK_QUOTA: "fallback_quota", ALL_EXHAUSTED: "all_exhausted" } as const;

export type QuotaChoice =
  | { model: string; reason: typeof QuotaChoiceReason.PREFERRED }
  | { model: string; reason: typeof QuotaChoiceReason.FALLBACK_QUOTA; preferred_until: string }
  | { model: string; reason: typeof QuotaChoiceReason.ALL_EXHAUSTED; earliest_until?: string };

const fileSchema = z.object({
  schemaVersion: z.number().int(),
  models: z.record(z.string(), z.object({ until: z.string(), noted_at: z.string() })),
});
type QuotaFile = z.infer<typeof fileSchema>;

export function quotaFilePath(dataRoot: string): string {
  return flowStatePath(dataRoot, QUOTA_FILE_NAME);
}

/** Model names are compared without case and with single spaces, as Flow's menu text and the settings may differ. */
const keyOf = (model: string): string => model.trim().replace(/\s+/g, " ").toLowerCase();

export class QuotaStore {
  private readonly file: JsonStateFile<QuotaFile>;
  private readonly now: () => Date;
  private marks = new Map<string, { until: number; noted_at: string }>();
  /** Things the operator should know that did not stop the module. */
  readonly warnings: StateWarning[] = [];

  constructor(filePath: string, options: StateFileOptions = {}) {
    this.file = new JsonStateFile(filePath, fileSchema, options);
    this.now = this.file.now;
  }

  /** Reads the file once (at start); a missing or corrupt file leaves every model usable. */
  async load(): Promise<void> {
    const unreadable = (cause: unknown) =>
      new FlowGuardError(FlowGuardErrorCode.STATE_UNREADABLE, "Không đọc được quota.json của module Flow.", "Kiểm quyền đọc thư mục dữ liệu Flow; module chạy tiếp như chưa có hạn mức nào hết.", { cause });
    let read: StateRead<QuotaFile>;
    try {
      read = await this.file.read(unreadable);
    } catch (error) {
      this.warn("FLOW_QUOTA_STATE_UNREADABLE", (error as FlowGuardError).message_vi, (error as FlowGuardError).action_vi);
      return;
    }
    if (read.status === "corrupt") {
      this.warn("FLOW_QUOTA_STATE_CORRUPT", "quota.json hỏng, đã giữ bản sao bên cạnh và coi như chưa model nào hết hạn mức.", "Nếu Nano Banana 3 đang hết hạn mức thật, lần chạy tới sẽ ghi lại.");
      return;
    }
    if (read.status === "ok") {
      this.marks = new Map(Object.entries(read.data.models).map(([key, value]) => [key, { until: Date.parse(value.until), noted_at: value.noted_at }]));
    }
  }

  isExhausted(model: string): boolean {
    const mark = this.marks.get(keyOf(model));
    return mark !== undefined && Number.isFinite(mark.until) && this.now().getTime() < mark.until;
  }

  /** Records that `model` is out, for `resetsInHours` (null: the default wait) plus the safety margin; never shortens a longer wait. */
  async markExhausted(model: string, resetsInHours: number | null): Promise<Date> {
    const now = this.now().getTime();
    const wait = resetsInHours === null ? DEFAULT_QUOTA_WAIT_MINUTES * MS_PER_MINUTE : resetsInHours * MS_PER_HOUR;
    const key = keyOf(model);
    const existing = this.marks.get(key);
    const until = Math.max(now + wait + QUOTA_SAFETY_MARGIN_MS, existing !== undefined && existing.until > now ? existing.until : 0);
    this.marks.set(key, { until, noted_at: new Date(now).toISOString() });
    this.dropExpired(now);
    await this.file.update(
      () => ({
        schemaVersion: STATE_SCHEMA_VERSION,
        models: Object.fromEntries([...this.marks].map(([name, value]) => [name, { until: new Date(value.until).toISOString(), noted_at: value.noted_at }])),
      }),
      (cause) => new FlowGuardError(FlowGuardErrorCode.WRITE_FAILED, "Không ghi được quota.json của module Flow.", "Kiểm ổ đĩa dữ liệu; hạn mức vẫn được nhớ trong bộ nhớ tới khi khởi động lại.", { cause }),
    );
    return new Date(until);
  }

  /** The model a job should start on: the preferred one while it has quota, else the fallback, else the preferred (all out). */
  chooseModel(preferred: string, fallback: string | undefined): QuotaChoice {
    if (!this.isExhausted(preferred)) {
      return { model: preferred, reason: QuotaChoiceReason.PREFERRED };
    }
    if (fallback !== undefined && !this.isExhausted(fallback)) {
      return { model: fallback, reason: QuotaChoiceReason.FALLBACK_QUOTA, preferred_until: this.untilIso(preferred) ?? "" };
    }
    const untils = [preferred, ...(fallback === undefined ? [] : [fallback])].map((model) => this.untilIso(model)).filter((value): value is string => value !== null).sort();
    return { model: preferred, reason: QuotaChoiceReason.ALL_EXHAUSTED, ...(untils[0] === undefined ? {} : { earliest_until: untils[0] }) };
  }

  private untilIso(model: string): string | null {
    const mark = this.marks.get(keyOf(model));
    return mark === undefined ? null : new Date(mark.until).toISOString();
  }

  private dropExpired(now: number): void {
    for (const [key, mark] of this.marks) {
      if (!(mark.until > now)) this.marks.delete(key);
    }
  }

  private warn(code: string, message_vi: string, action_vi: string): void {
    this.warnings.push({ code, message_vi, action_vi, at: this.now().toISOString() });
  }
}
