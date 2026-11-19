/**
 * Flow circuit breaker (spec 10.2, 11; FR-09). `closed` lets jobs run; `open` pauses the whole
 * Flow module. It opens on unusual activity, quota and authentication failures and NEVER closes
 * by itself: no timer, no retry, not on restart. Only `resume()` closes it, and only Bắp Đại Ca's
 * `/resume_flow` (POST /flow/resume, Task 10) may call that.
 *
 * The state lives in `<dataRoot>\flow\breaker.json` (atomic writes), so a restart keeps it open.
 * Anything doubtful fails safe: a corrupt or unreadable file means OPEN.
 */
import { z } from "zod";
import {
  FlowGuardError,
  FlowGuardErrorCode,
  flowStatePath,
  JsonStateFile,
  STATE_SCHEMA_VERSION,
  type StateFileOptions,
  type StateWarning,
  toJsonSafe,
} from "./state-file.js";

export const BREAKER_FILE_NAME = "breaker.json";
/** Later trips kept while open, newest last; older ones are dropped (the first trip is always kept). */
export const MAX_RECORDED_LATER_TRIPS = 20;

export const BreakerState = {
  CLOSED: "closed",
  OPEN: "open",
} as const;

export type BreakerStateValue = (typeof BreakerState)[keyof typeof BreakerState];

export const BreakerTripKind = {
  UNUSUAL_ACTIVITY: "unusual_activity",
  QUOTA: "quota",
  AUTHENTICATION: "authentication",
  /** breaker.json was corrupt or unreadable: opened to be safe. */
  STATE_UNREADABLE: "state_unreadable",
} as const;

export type BreakerTripKindValue = (typeof BreakerTripKind)[keyof typeof BreakerTripKind];

/** `flow.state` as `/health` reports it (docs/contracts/host_bridge_api.md). The runner adds `running`. */
export const FlowHealthState = {
  IDLE: "idle",
  PAUSED: "paused",
} as const;

export type FlowHealthStateValue = (typeof FlowHealthState)[keyof typeof FlowHealthState];

export interface BreakerTrip {
  kind: BreakerTripKindValue;
  /** Machine code of the cause, e.g. `FLOW_QUOTA`. */
  reason: string;
  message_vi: string;
  action_vi: string;
  /** Verbatim error frame (JSON-safe copy) for the operator. */
  raw: unknown;
  at: string;
}

export interface BreakerTripInput extends Omit<BreakerTrip, "at" | "raw"> {
  raw?: unknown;
  at?: string;
}

export interface BreakerSnapshot {
  state: FlowHealthStateValue;
  reason_vi: string | null;
  action_vi: string | null;
}

export interface TripOutcome {
  /** True only for the trip that moved the breaker from closed to open. */
  opened: boolean;
  trip: BreakerTrip;
}

export interface ResumeResult {
  trip: BreakerTrip;
  laterTrips: BreakerTrip[];
}

const tripSchema = z.object({
  kind: z.enum([
    BreakerTripKind.UNUSUAL_ACTIVITY,
    BreakerTripKind.QUOTA,
    BreakerTripKind.AUTHENTICATION,
    BreakerTripKind.STATE_UNREADABLE,
  ]),
  reason: z.string(),
  message_vi: z.string().min(1),
  action_vi: z.string().min(1),
  raw: z.unknown(),
  at: z.string(),
});

const fileSchema = z
  .object({
    schemaVersion: z.number().int(),
    state: z.enum([BreakerState.CLOSED, BreakerState.OPEN]),
    trip: tripSchema.nullable(),
    laterTrips: z.array(tripSchema),
  })
  .refine((file) => file.state === BreakerState.CLOSED || file.trip !== null, {
    message: "open breaker without a trip",
  });

type BreakerFile = z.infer<typeof fileSchema>;

interface OpenState {
  trip: BreakerTrip;
  laterTrips: BreakerTrip[];
}

export function breakerFilePath(dataRoot: string): string {
  return flowStatePath(dataRoot, BREAKER_FILE_NAME);
}

const RESUME_ACTION_VI =
  "Mở cửa sổ Chrome của module Flow, kiểm tài khoản Google và trang đang hiện, rồi chạy tiếp bằng /resume_flow.";

const breakerErrors = {
  notLoaded: () =>
    new FlowGuardError(
      FlowGuardErrorCode.NOT_LOADED,
      "Cầu dao của module Flow chưa được nạp nên chưa biết có được chạy hay không.",
      "Đây là lỗi lập trình trong host_bridge: gọi CircuitBreaker.load() trước khi chạy job.",
    ),
  unreadable: (path: string, cause: unknown) =>
    new FlowGuardError(
      FlowGuardErrorCode.STATE_UNREADABLE,
      `Không đọc được trạng thái cầu dao Flow (${path}).`,
      RESUME_ACTION_VI,
      { cause },
    ),
  writeFailed: (path: string, cause: unknown) =>
    new FlowGuardError(
      FlowGuardErrorCode.WRITE_FAILED,
      `Không ghi được trạng thái cầu dao Flow vào ${path}; cầu dao vẫn giữ trạng thái cũ trong lần chạy này.`,
      "Kiểm ổ đĩa còn chỗ và thư mục flow không bị khóa, rồi thử lại.",
      { cause },
    ),
};

function unreadableTrip(at: string, detail_vi: string, copyPath: string | null): BreakerTrip {
  return {
    kind: BreakerTripKind.STATE_UNREADABLE,
    reason: "FLOW_BREAKER_STATE_UNREADABLE",
    message_vi: `Không đọc được trạng thái cầu dao Flow (${detail_vi}); module coi như cầu dao đang mở để an toàn.`,
    action_vi: `${RESUME_ACTION_VI}${copyPath === null ? "" : ` Bản file lỗi được giữ ở ${copyPath}.`}`,
    raw: { copyPath },
    at,
  };
}

export class CircuitBreaker {
  private readonly file: JsonStateFile<BreakerFile>;
  private loadedOnce = false;
  private open: OpenState | null = null;
  private readonly warningList: StateWarning[] = [];
  private readonly listeners = new Set<(trip: BreakerTrip) => void>();

  constructor(
    readonly filePath: string,
    options: StateFileOptions = {},
  ) {
    this.file = new JsonStateFile(filePath, fileSchema, options);
  }

  /** Reads the persisted state. Corrupt or unreadable ⇒ open (fail safe), with a warning. */
  async load(): Promise<void> {
    const at = this.file.now().toISOString();
    let failSafe: BreakerTrip | null = null;
    try {
      const read = await this.file.read((cause) => breakerErrors.unreadable(this.filePath, cause));
      if (read.status === "missing") {
        this.open = null;
      } else if (read.status === "ok") {
        this.open = read.data.state === BreakerState.OPEN && read.data.trip !== null
          ? { trip: read.data.trip as BreakerTrip, laterTrips: read.data.laterTrips as BreakerTrip[] }
          : null;
      } else {
        failSafe = unreadableTrip(at, "file breaker.json bị hỏng", read.copyPath);
      }
    } catch {
      failSafe = unreadableTrip(at, "file breaker.json bị khóa hoặc không truy cập được", null);
    }
    this.loadedOnce = true;
    if (failSafe !== null) {
      this.open = { trip: failSafe, laterTrips: [] };
      this.warn({ code: failSafe.reason, message_vi: failSafe.message_vi, action_vi: failSafe.action_vi });
      // Persist the open state so the next start reads a valid file that is still open.
      await this.persist().catch((error: unknown) => this.warnFrom(error));
    }
  }

  isOpen(): boolean {
    this.assertLoaded();
    return this.open !== null;
  }

  /** The trip that opened the breaker (first trip wins), or null when closed. */
  reason(): BreakerTrip | null {
    this.assertLoaded();
    return this.open === null ? null : structuredClone(this.open.trip);
  }

  laterTrips(): BreakerTrip[] {
    this.assertLoaded();
    return this.open === null ? [] : structuredClone(this.open.laterTrips);
  }

  /**
   * Opens the breaker. Memory changes at once (no further Send can slip through while the disk
   * write runs); subscribers hear only the trip that opened it. When already open the trip is
   * recorded as a later trip and the original reason stays. A failed write throws
   * `FLOW_GUARD_WRITE_FAILED` but the breaker stays open in memory.
   */
  async trip(input: BreakerTripInput): Promise<TripOutcome> {
    this.assertLoaded();
    const trip: BreakerTrip = {
      kind: input.kind,
      reason: input.reason,
      message_vi: input.message_vi,
      action_vi: input.action_vi,
      raw: toJsonSafe(input.raw ?? null),
      at: input.at ?? this.file.now().toISOString(),
    };
    const opened = this.open === null;
    if (this.open === null) {
      this.open = { trip, laterTrips: [] };
    } else {
      this.open.laterTrips = [...this.open.laterTrips, trip].slice(-MAX_RECORDED_LATER_TRIPS);
    }
    if (opened) {
      this.notify(trip);
    }
    await this.persist();
    return { opened, trip: structuredClone(trip) };
  }

  /**
   * Closes the breaker and returns what was open (null when it was closed). Only for Bắp Đại Ca's
   * `/resume_flow`. When the closed state cannot be written the breaker stays open and this throws.
   */
  async resume(): Promise<ResumeResult | null> {
    this.assertLoaded();
    const was = this.open;
    if (was === null) {
      return null;
    }
    this.open = null;
    try {
      await this.persist();
    } catch (error) {
      // A trip that arrived during the write already reopened it; otherwise restore.
      if (this.open === null) {
        this.open = was;
      }
      throw error;
    }
    return structuredClone({ trip: was.trip, laterTrips: was.laterTrips });
  }

  /** For `GET /health` and `409 FLOW_PAUSED`. */
  snapshot(): BreakerSnapshot {
    this.assertLoaded();
    if (this.open === null) {
      return { state: FlowHealthState.IDLE, reason_vi: null, action_vi: null };
    }
    return { state: FlowHealthState.PAUSED, reason_vi: this.open.trip.message_vi, action_vi: this.open.trip.action_vi };
  }

  /** The runner subscribes to emit `job_paused`. Returns an unsubscribe function. */
  onTrip(listener: (trip: BreakerTrip) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  warnings(): StateWarning[] {
    return this.warningList.map((warning) => ({ ...warning }));
  }

  /** Writes whatever memory holds when the queued write runs, so the last write is the latest state. */
  private persist(): Promise<BreakerFile> {
    return this.file.update(
      () =>
        this.open === null
          ? { schemaVersion: STATE_SCHEMA_VERSION, state: BreakerState.CLOSED, trip: null, laterTrips: [] }
          : {
              schemaVersion: STATE_SCHEMA_VERSION,
              state: BreakerState.OPEN,
              trip: this.open.trip,
              laterTrips: this.open.laterTrips,
            },
      (cause) => breakerErrors.writeFailed(this.filePath, cause),
    );
  }

  private notify(trip: BreakerTrip): void {
    for (const listener of this.listeners) {
      try {
        listener(structuredClone(trip));
      } catch (error) {
        this.warn({
          code: "FLOW_BREAKER_LISTENER_FAILED",
          message_vi: `Một bộ nghe cầu dao Flow bị lỗi (${error instanceof Error ? error.name : typeof error}); cầu dao vẫn đang mở.`,
          action_vi: "Báo MeoHuHong kiểm phần phát sự kiện job_paused của runner.",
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

  private assertLoaded(): void {
    if (!this.loadedOnce) {
      throw breakerErrors.notLoaded();
    }
  }
}
