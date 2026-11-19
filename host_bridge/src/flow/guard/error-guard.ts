/**
 * ErrorGuard: the single place that turns a Flow failure into a decision (spec 6 step 4, 10.2,
 * 10.3; trap B3: every Flow feature goes through this one guard).
 *
 *   unusual activity (RPC kind or DOM banner) ⇒ trip + taint the Project + forget its chips
 *   quota, authentication (RPC or login page)  ⇒ trip
 *   safety, unclassified fatal, driver errors   ⇒ fail the shot only
 *   unclassified non-fatal, any RPC before Send ⇒ ignore
 *
 * A trip never marks the shot `error`: it goes back to `pending` and the job pauses until Bắp Đại
 * Ca's `/resume_flow`. Decisions are made on classified kinds and status/reason codes only, never
 * on free-text substrings (trap B7). Every decision carries `message_vi` / `action_vi` (FR-12)
 * and the verbatim raw frame for the logs.
 */
import { RpcErrorKind, type RpcErrorResult } from "../network/errors.js";
import { ShotStatus } from "../store/manifest.js";
import { BreakerTripKind, type BreakerTripKindValue, type CircuitBreaker } from "./breaker.js";
import { FlowGuardError } from "./state-file.js";
import { canonicalProjectUrl, projectIdOf, TaintReasonKind, type TaintReasonKindValue, type TaintStore } from "./taint.js";

export const GuardAction = {
  TRIP: "trip",
  FAIL_SHOT: "fail_shot",
  IGNORE: "ignore",
} as const;

export type GuardActionValue = (typeof GuardAction)[keyof typeof GuardAction];

export const GuardReasonKind = {
  UNUSUAL_ACTIVITY: "unusual_activity",
  QUOTA: "quota",
  AUTHENTICATION: "authentication",
  SAFETY: "safety",
  /** Unclassified RPC error (fatal on ogiZ0b only; WuwhI is an event-log packet). */
  GENERIC: "generic",
  /** RPC error that arrived before Send (history loading): ignored, spec 5.5. */
  BEFORE_SEND: "before_send",
  /** Page driver failure with its own Vietnamese guidance. */
  DRIVER: "driver",
  UNEXPECTED: "unexpected",
} as const;

export type GuardReasonKindValue = (typeof GuardReasonKind)[keyof typeof GuardReasonKind];

/** Codes written to `manifest.json` shot errors and logs. Driver errors keep their own code. */
export const GuardErrorCode = {
  UNUSUAL_ACTIVITY: "FLOW_UNUSUAL_ACTIVITY",
  QUOTA: "FLOW_QUOTA",
  AUTHENTICATION: "FLOW_AUTH_REQUIRED",
  SAFETY: "FLOW_SAFETY_FILTER",
  RPC_ERROR: "FLOW_RPC_ERROR",
  RPC_BEFORE_SEND: "FLOW_RPC_BEFORE_SEND",
  UNEXPECTED: "FLOW_UNEXPECTED_ERROR",
} as const;

/** Conditions the driver/runner observes on the page rather than in the network. */
export const FlowSignalKind = {
  /** `detectUnusualActivityBanner()` returned true. */
  UNUSUAL_ACTIVITY_BANNER: "unusual_activity_banner",
  /** The tab landed on the Google login page (see `signalFromPageUrl`). */
  SESSION_EXPIRED: "session_expired",
} as const;

export type FlowSignal =
  | { signal: typeof FlowSignalKind.UNUSUAL_ACTIVITY_BANNER }
  | { signal: typeof FlowSignalKind.SESSION_EXPIRED; url?: string };

/** gRPC status UNAUTHENTICATED. PERMISSION_DENIED (7) alone is not trusted: it may be a per-resource refusal. */
export const RPC_STATUS_UNAUTHENTICATED = 16;
const REASON_CODE_SHAPE = /^[A-Z][A-Z0-9_]*$/;
export const AUTH_REASON_PATTERN = /(?:^|_)(?:UNAUTHENTICATED|PERMISSION_DENIED)(?:_|$)/;
export const GOOGLE_LOGIN_HOST = "accounts.google.com";
const HTTPS = "https:";

export interface GuardContext {
  shotId: string;
  /** Project the shot ran in (any form; it is canonicalized before tainting), or null if none yet. */
  projectUrl: string | null;
  /** Passed back in `onTaint` so the runner can call `driver.forgetProject(projectKey)`. */
  projectKey?: string | null;
  /** The driver's flag: true from just before the Send click (trap B9). */
  generationSubmitted: boolean;
}

export interface GuardDecision {
  action: GuardActionValue;
  reasonKind: GuardReasonKindValue;
  shotId: string;
  /** What the runner writes for this shot: `pending` on a trip, `error` on fail_shot, null = unchanged. */
  shotStatus: typeof ShotStatus.PENDING | typeof ShotStatus.ERROR | null;
  code: string;
  message_vi: string;
  action_vi: string;
  /** Verbatim error frame / signal / error object, for the operator log. */
  raw: unknown;
  /** Canonical URL tainted by this decision (also when it was already tainted), else null. */
  taintedProjectUrl: string | null;
  /** True only when this decision moved the breaker from closed to open. */
  breakerOpened: boolean;
  /** Side effects that partly failed (disk write, missing Project URL); the decision still stands. */
  warnings_vi: string[];
}

export interface TaintEvent {
  projectUrl: string;
  projectId: string;
  projectKey: string | null;
}

export interface GuardCounters {
  trips: number;
  taintedProjects: number;
  failedShots: number;
  ignored: number;
}

export interface ErrorGuardOptions {
  breaker: CircuitBreaker;
  taint: TaintStore;
  /** Runs after an unusual-activity taint (even a repeat); wire to `driver.forgetProject(projectKey)`. */
  onTaint?: (event: TaintEvent) => void;
}

interface Verdict {
  action: GuardActionValue;
  reasonKind: GuardReasonKindValue;
  code: string;
  message_vi: string;
  action_vi: string;
  raw: unknown;
  trip?: BreakerTripKindValue;
  taint?: TaintReasonKindValue;
}

const BANNER_GUIDANCE = {
  message_vi: "Trang Flow hiện thông báo «We noticed some unusual activity». Đã dừng để bảo vệ tài khoản.",
  action_vi:
    "Mở cửa sổ Chrome của module Flow, kiểm tài khoản Google; Project này đã vào sổ đen, lần sau module tự tạo Project mới. Chạy tiếp bằng /resume_flow.",
};

const AUTH_GUIDANCE = {
  message_vi: "Phiên đăng nhập Google của module Flow đã hết hạn hoặc không còn quyền. Đã dừng để không gửi tiếp.",
  action_vi:
    "Dùng /login_flow để mở cửa sổ Chrome của module và tự đăng nhập lại Google, rồi chạy tiếp bằng /resume_flow.",
};

const BEFORE_SEND_GUIDANCE = {
  message_vi: "Flow trả lỗi trước khi bấm Send (thường do tải lịch sử Project); bỏ qua, không ảnh hưởng cảnh này.",
  action_vi: "Chưa cần làm gì; nhật ký Flow giữ nguyên văn khung lỗi nếu cần xem.",
};

/** True for a Google sign-in page: exactly `https://accounts.google.com/…`. */
export function isGoogleLoginUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === HTTPS && parsed.hostname === GOOGLE_LOGIN_HOST;
  } catch {
    return false;
  }
}

/** For the runner: the tab's URL after navigation ⇒ a session-expired signal, or null. */
export function signalFromPageUrl(url: string): FlowSignal | null {
  return isGoogleLoginUrl(url) ? { signal: FlowSignalKind.SESSION_EXPIRED, url } : null;
}

/** Authentication failure by status code 16 or a reason code token; free text never counts. */
export function isAuthenticationFailure(error: RpcErrorResult): boolean {
  if (error.code === RPC_STATUS_UNAUTHENTICATED) {
    return true;
  }
  return error.reasons.some((reason) => REASON_CODE_SHAPE.test(reason) && AUTH_REASON_PATTERN.test(reason));
}

const RPC_KINDS: ReadonlySet<string> = new Set(Object.values(RpcErrorKind));

function isRpcErrorResult(value: unknown): value is RpcErrorResult {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Partial<RpcErrorResult>;
  return (
    typeof candidate.kind === "string" &&
    RPC_KINDS.has(candidate.kind) &&
    typeof candidate.rpcid === "string" &&
    typeof candidate.fatal === "boolean" &&
    Array.isArray(candidate.reasons)
  );
}

function isFlowSignal(value: unknown): value is FlowSignal {
  const signal = (value as { signal?: unknown } | null)?.signal;
  return signal === FlowSignalKind.UNUSUAL_ACTIVITY_BANNER || signal === FlowSignalKind.SESSION_EXPIRED;
}

/** Errors that already explain themselves in Vietnamese (FlowDriverError, FlowBrowserError, …). */
function isGuidedError(value: unknown): value is Error & { code: string; message_vi: string; action_vi: string } {
  if (!(value instanceof Error)) {
    return false;
  }
  const { code, message_vi, action_vi } = value as Error & Record<string, unknown>;
  return typeof code === "string" && typeof message_vi === "string" && message_vi !== "" && typeof action_vi === "string" && action_vi !== "";
}

function describeUnknown(error: unknown): string {
  if (error instanceof Error) {
    return error.name;
  }
  return error === null ? "null" : typeof error;
}

function judgeRpc(error: RpcErrorResult, ctx: GuardContext): Verdict {
  const base = { raw: error.raw, message_vi: error.message_vi, action_vi: error.action_vi };
  if (ctx.generationSubmitted !== true) {
    return { ...base, ...BEFORE_SEND_GUIDANCE, action: GuardAction.IGNORE, reasonKind: GuardReasonKind.BEFORE_SEND, code: GuardErrorCode.RPC_BEFORE_SEND };
  }
  switch (error.kind) {
    case RpcErrorKind.UNUSUAL_ACTIVITY:
      return {
        ...base,
        action: GuardAction.TRIP,
        reasonKind: GuardReasonKind.UNUSUAL_ACTIVITY,
        code: GuardErrorCode.UNUSUAL_ACTIVITY,
        trip: BreakerTripKind.UNUSUAL_ACTIVITY,
        taint: TaintReasonKind.UNUSUAL_ACTIVITY,
      };
    case RpcErrorKind.QUOTA:
      return { ...base, action: GuardAction.TRIP, reasonKind: GuardReasonKind.QUOTA, code: GuardErrorCode.QUOTA, trip: BreakerTripKind.QUOTA };
    case RpcErrorKind.SAFETY:
      return { ...base, action: GuardAction.FAIL_SHOT, reasonKind: GuardReasonKind.SAFETY, code: GuardErrorCode.SAFETY };
    default:
      if (isAuthenticationFailure(error)) {
        return {
          ...base,
          ...AUTH_GUIDANCE,
          action: GuardAction.TRIP,
          reasonKind: GuardReasonKind.AUTHENTICATION,
          code: GuardErrorCode.AUTHENTICATION,
          trip: BreakerTripKind.AUTHENTICATION,
        };
      }
      return {
        ...base,
        action: error.fatal ? GuardAction.FAIL_SHOT : GuardAction.IGNORE,
        reasonKind: GuardReasonKind.GENERIC,
        code: GuardErrorCode.RPC_ERROR,
      };
  }
}

function judgeSignal(signal: FlowSignal): Verdict {
  if (signal.signal === FlowSignalKind.UNUSUAL_ACTIVITY_BANNER) {
    return {
      ...BANNER_GUIDANCE,
      raw: signal,
      action: GuardAction.TRIP,
      reasonKind: GuardReasonKind.UNUSUAL_ACTIVITY,
      code: GuardErrorCode.UNUSUAL_ACTIVITY,
      trip: BreakerTripKind.UNUSUAL_ACTIVITY,
      taint: TaintReasonKind.UNUSUAL_ACTIVITY_BANNER,
    };
  }
  return {
    ...AUTH_GUIDANCE,
    raw: signal,
    action: GuardAction.TRIP,
    reasonKind: GuardReasonKind.AUTHENTICATION,
    code: GuardErrorCode.AUTHENTICATION,
    trip: BreakerTripKind.AUTHENTICATION,
  };
}

function judge(input: unknown, ctx: GuardContext): Verdict {
  if (isFlowSignal(input)) {
    return judgeSignal(input);
  }
  if (isRpcErrorResult(input)) {
    return judgeRpc(input, ctx);
  }
  if (isGuidedError(input)) {
    return {
      action: GuardAction.FAIL_SHOT,
      reasonKind: GuardReasonKind.DRIVER,
      code: input.code,
      message_vi: input.message_vi,
      action_vi: input.action_vi,
      raw: input,
    };
  }
  return {
    action: GuardAction.FAIL_SHOT,
    reasonKind: GuardReasonKind.UNEXPECTED,
    code: GuardErrorCode.UNEXPECTED,
    message_vi: `Cảnh ${ctx.shotId} gặp lỗi không lường trước trong module Flow (${describeUnknown(input)}); cảnh này đã dừng.`,
    action_vi: "Xem nguyên văn lỗi (trường raw) trong nhật ký Flow, rồi chạy lại cảnh này; nếu lặp lại, báo MeoHuHong.",
    raw: input,
  };
}

const SHOT_STATUS_BY_ACTION: Record<GuardActionValue, GuardDecision["shotStatus"]> = {
  [GuardAction.TRIP]: ShotStatus.PENDING,
  [GuardAction.FAIL_SHOT]: ShotStatus.ERROR,
  [GuardAction.IGNORE]: null,
};

function warningOf(error: unknown, fallback_vi: string): string {
  return error instanceof FlowGuardError ? `${error.message_vi} ${error.action_vi}` : fallback_vi;
}

export class ErrorGuard {
  private readonly counts: GuardCounters = { trips: 0, taintedProjects: 0, failedShots: 0, ignored: 0 };

  constructor(private readonly options: ErrorGuardOptions) {}

  /**
   * Decides what a failure means for the shot, the job and the account, and applies the side
   * effects (breaker, taint list). Never throws: persistence problems become `warnings_vi`.
   */
  async handle(input: RpcErrorResult | FlowSignal | unknown, ctx: GuardContext): Promise<GuardDecision> {
    const verdict = judge(input, ctx);
    const decision: GuardDecision = {
      action: verdict.action,
      reasonKind: verdict.reasonKind,
      shotId: ctx.shotId,
      shotStatus: SHOT_STATUS_BY_ACTION[verdict.action],
      code: verdict.code,
      message_vi: verdict.message_vi,
      action_vi: verdict.action_vi,
      raw: verdict.raw,
      taintedProjectUrl: null,
      breakerOpened: false,
      warnings_vi: [],
    };
    if (verdict.trip !== undefined) {
      await this.trip(verdict, verdict.trip, decision);
    }
    if (verdict.taint !== undefined) {
      await this.taint(verdict.taint, ctx, decision);
    }
    this.count(decision.action);
    return decision;
  }

  counters(): GuardCounters {
    return { ...this.counts };
  }

  private async trip(verdict: Verdict, kind: BreakerTripKindValue, decision: GuardDecision): Promise<void> {
    const { breaker } = this.options;
    const wasOpen = breaker.isOpen();
    try {
      const outcome = await breaker.trip({
        kind,
        reason: verdict.code,
        message_vi: verdict.message_vi,
        action_vi: verdict.action_vi,
        raw: verdict.raw,
      });
      decision.breakerOpened = outcome.opened;
    } catch (error) {
      // The breaker is open in memory even when the write failed.
      decision.breakerOpened = !wasOpen && breaker.isOpen();
      decision.warnings_vi.push(warningOf(error, "Không lưu được trạng thái cầu dao Flow xuống đĩa; cầu dao vẫn mở trong lần chạy này."));
    }
  }

  private async taint(reason: TaintReasonKindValue, ctx: GuardContext, decision: GuardDecision): Promise<void> {
    const projectUrl = ctx.projectUrl === null ? null : canonicalProjectUrl(ctx.projectUrl);
    const projectId = ctx.projectUrl === null ? null : projectIdOf(ctx.projectUrl);
    if (projectUrl === null || projectId === null) {
      decision.warnings_vi.push(
        "Không biết URL Project đang dùng nên chưa ghi được vào sổ đen; cầu dao vẫn mở. Kiểm cửa sổ Chrome của module trước khi chạy tiếp.",
      );
      return;
    }
    const { taint } = this.options;
    const already = taint.isTainted(projectUrl);
    try {
      await taint.add(projectUrl, reason);
    } catch (error) {
      decision.warnings_vi.push(warningOf(error, "Không lưu được sổ đen Project Flow xuống đĩa; Project vẫn bị cấm trong lần chạy này."));
    }
    decision.taintedProjectUrl = projectUrl;
    if (!already) {
      this.counts.taintedProjects += 1;
    }
    try {
      this.options.onTaint?.({ projectUrl, projectId, projectKey: ctx.projectKey ?? null });
    } catch (error) {
      decision.warnings_vi.push(
        `Không xóa được trí nhớ ảnh tham chiếu của Project bị gắn cờ (${describeUnknown(error)}); module vẫn sẽ mở Project mới.`,
      );
    }
  }

  private count(action: GuardActionValue): void {
    if (action === GuardAction.TRIP) {
      this.counts.trips += 1;
    } else if (action === GuardAction.FAIL_SHOT) {
      this.counts.failedShots += 1;
    } else {
      this.counts.ignored += 1;
    }
  }
}
