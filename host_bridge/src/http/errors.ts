import type { ServerResponse } from "node:http";
import { PathErrorCode, PathGuardError } from "../files/paths.js";
import { FilesError, FilesErrorCode } from "../files/errors.js";
import { FlowBrowserError, FlowBrowserErrorCode } from "../flow/browser/errors.js";
import { FlowGuardError } from "../flow/guard/state-file.js";
import { FlowPausedError, toReasonView } from "../flow/queue.js";
import { FlowRunnerError, FlowRunnerErrorCode } from "../flow/runner-types.js";
import { FlowUpscaleError, FlowUpscaleErrorCode } from "../flow/upscale/errors.js";
import { GeminiError, GeminiErrorCode } from "../gemini/client.js";
import { TelegramError, type TelegramErrorCode } from "../telegram/client.js";

export enum HttpStatus {
  Ok = 200,
  Accepted = 202,
  BadRequest = 400,
  Unauthorized = 401,
  Forbidden = 403,
  NotFound = 404,
  Conflict = 409,
  UnprocessableEntity = 422,
  TooManyRequests = 429,
  InternalError = 500,
  BadGateway = 502,
  ServiceUnavailable = 503,
}

/** Error codes returned in `error.code`. Always SNAKE_CASE (see docs/contracts/host_bridge_api.md). */
export enum ErrorCode {
  Unauthorized = "UNAUTHORIZED",
  NotFound = "NOT_FOUND",
  PathInvalid = "PATH_INVALID",
  SkuInvalid = "SKU_INVALID",
  InternalError = "INTERNAL_ERROR",
  ChromeNotFound = "CHROME_NOT_FOUND",
  ChromeConnectFailed = "CHROME_CONNECT_FAILED",
  ChromeCloseTimeout = "CHROME_CLOSE_TIMEOUT",
  CdpPortInvalid = "CDP_PORT_INVALID",
  ProfileDirInvalid = "PROFILE_DIR_INVALID",
  FlowUnreachable = "FLOW_UNREACHABLE",
  FlowUnavailable = "FLOW_UNAVAILABLE",
  BodyInvalid = "BODY_INVALID",
  BodyTooLarge = "BODY_TOO_LARGE",
  FlowJobInvalid = "FLOW_JOB_INVALID",
  FlowJobIdInvalid = "FLOW_JOB_ID_INVALID",
  FlowPaused = "FLOW_PAUSED",
  FlowBusy = "FLOW_BUSY",
  FlowJobNotFound = "FLOW_JOB_NOT_FOUND",
  FlowJobConflict = "FLOW_JOB_CONFLICT",
  FlowJobStateCorrupt = "FLOW_JOB_STATE_CORRUPT",
  FlowJobStateWriteFailed = "FLOW_JOB_STATE_WRITE_FAILED",
  FlowStateError = "FLOW_STATE_ERROR",
  InboxNotFound = "INBOX_NOT_FOUND",
  SkuExists = "SKU_EXISTS",
  SkuNotFound = "SKU_NOT_FOUND",
  IntakeFailed = "INTAKE_FAILED",
  IntakeCopyMismatch = "INTAKE_COPY_MISMATCH",
  ExtensionNotAllowed = "EXTENSION_NOT_ALLOWED",
  WriteForbidden = "WRITE_FORBIDDEN",
  WriteFailed = "WRITE_FAILED",
  SopNotFound = "SOP_NOT_FOUND",
  SkuFileNotFound = "SKU_FILE_NOT_FOUND",
  JsonCorrupt = "JSON_CORRUPT",
  SourceImagesInsufficient = "SOURCE_IMAGES_INSUFFICIENT",
  RoundNotFound = "ROUND_NOT_FOUND",
  RoundIncomplete = "ROUND_INCOMPLETE",
  RoundInvalid = "ROUND_INVALID",
  VideoPathInvalid = "VIDEO_PATH_INVALID",
  VideoOffsetInvalid = "VIDEO_OFFSET_INVALID",
  VideoLengthInvalid = "VIDEO_LENGTH_INVALID",
  TelegramUnavailable = "TELEGRAM_UNAVAILABLE",
  TelegramInboxRunning = "TELEGRAM_INBOX_RUNNING",
  GeminiUnavailable = "GEMINI_UNAVAILABLE",
}

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

export interface ErrorBody {
  /** Some codes add fields: `issues` (FLOW_JOB_INVALID), `reason` (FLOW_PAUSED). */
  error: { code: string; message_vi: string; action_vi: string } & Record<string, unknown>;
}

/** An error that already knows its HTTP status and Vietnamese explanation. */
export class ApiError extends Error {
  constructor(
    readonly status: HttpStatus,
    readonly code: ErrorCode | FlowUpscaleErrorCode | TelegramErrorCode | GeminiErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
    /** Extra fields of `error` beyond code / message_vi / action_vi. */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = "ApiError";
  }

  toBody(): ErrorBody {
    return { error: { ...this.extra, code: this.code, message_vi: this.message_vi, action_vi: this.action_vi } };
  }
}

const PATH_ERROR_MAPPING: Record<PathErrorCode, { status: HttpStatus; code: ErrorCode }> = {
  [PathErrorCode.PathInvalid]: { status: HttpStatus.BadRequest, code: ErrorCode.PathInvalid },
  [PathErrorCode.SkuInvalid]: { status: HttpStatus.UnprocessableEntity, code: ErrorCode.SkuInvalid },
};

/** files/* refusals (docs/contracts/host_bridge_api.md). */
const FILES_ERROR_MAPPING: Record<FilesErrorCode, { status: HttpStatus; code: ErrorCode }> = {
  [FilesErrorCode.InboxNotFound]: { status: HttpStatus.NotFound, code: ErrorCode.InboxNotFound },
  [FilesErrorCode.SkuExists]: { status: HttpStatus.Conflict, code: ErrorCode.SkuExists },
  [FilesErrorCode.SkuNotFound]: { status: HttpStatus.NotFound, code: ErrorCode.SkuNotFound },
  [FilesErrorCode.IntakeFailed]: { status: HttpStatus.InternalError, code: ErrorCode.IntakeFailed },
  [FilesErrorCode.CopyMismatch]: { status: HttpStatus.InternalError, code: ErrorCode.IntakeCopyMismatch },
  [FilesErrorCode.ExtensionNotAllowed]: { status: HttpStatus.BadRequest, code: ErrorCode.ExtensionNotAllowed },
  [FilesErrorCode.WriteForbidden]: { status: HttpStatus.Forbidden, code: ErrorCode.WriteForbidden },
  [FilesErrorCode.WriteFailed]: { status: HttpStatus.InternalError, code: ErrorCode.WriteFailed },
  [FilesErrorCode.SopNotFound]: { status: HttpStatus.NotFound, code: ErrorCode.SopNotFound },
  [FilesErrorCode.SkuFileNotFound]: { status: HttpStatus.NotFound, code: ErrorCode.SkuFileNotFound },
  [FilesErrorCode.JsonCorrupt]: { status: HttpStatus.InternalError, code: ErrorCode.JsonCorrupt },
  [FilesErrorCode.SourceImagesInsufficient]: { status: HttpStatus.UnprocessableEntity, code: ErrorCode.SourceImagesInsufficient },
  [FilesErrorCode.RoundNotFound]: { status: HttpStatus.NotFound, code: ErrorCode.RoundNotFound },
  [FilesErrorCode.RoundIncomplete]: { status: HttpStatus.UnprocessableEntity, code: ErrorCode.RoundIncomplete },
  [FilesErrorCode.RoundInvalid]: { status: HttpStatus.UnprocessableEntity, code: ErrorCode.RoundInvalid },
  [FilesErrorCode.VideoPathInvalid]: { status: HttpStatus.BadRequest, code: ErrorCode.VideoPathInvalid },
  [FilesErrorCode.VideoOffsetInvalid]: { status: HttpStatus.BadRequest, code: ErrorCode.VideoOffsetInvalid },
  [FilesErrorCode.VideoLengthInvalid]: { status: HttpStatus.BadRequest, code: ErrorCode.VideoLengthInvalid },
};

/** Chrome problems are 503 (the dependency is not ready); a bad CDP port or profile dir is a configuration 500. */
const FLOW_BROWSER_ERROR_MAPPING: Record<FlowBrowserErrorCode, { status: HttpStatus; code: ErrorCode }> = {
  [FlowBrowserErrorCode.ChromeNotFound]: { status: HttpStatus.ServiceUnavailable, code: ErrorCode.ChromeNotFound },
  [FlowBrowserErrorCode.ChromeConnectFailed]: {
    status: HttpStatus.ServiceUnavailable,
    code: ErrorCode.ChromeConnectFailed,
  },
  [FlowBrowserErrorCode.ChromeCloseTimeout]: { status: HttpStatus.ServiceUnavailable, code: ErrorCode.ChromeCloseTimeout },
  [FlowBrowserErrorCode.FlowUnreachable]: { status: HttpStatus.ServiceUnavailable, code: ErrorCode.FlowUnreachable },
  [FlowBrowserErrorCode.CdpPortInvalid]: { status: HttpStatus.InternalError, code: ErrorCode.CdpPortInvalid },
  [FlowBrowserErrorCode.ProfileDirInvalid]: { status: HttpStatus.InternalError, code: ErrorCode.ProfileDirInvalid },
};

/** Runner / queue refusals (docs/contracts/host_bridge_api.md, flow/*). */
const FLOW_RUNNER_ERROR_MAPPING: Record<FlowRunnerErrorCode, { status: HttpStatus; code: ErrorCode }> = {
  [FlowRunnerErrorCode.JOB_INVALID]: { status: HttpStatus.UnprocessableEntity, code: ErrorCode.FlowJobInvalid },
  [FlowRunnerErrorCode.PAUSED]: { status: HttpStatus.Conflict, code: ErrorCode.FlowPaused },
  [FlowRunnerErrorCode.BUSY]: { status: HttpStatus.Conflict, code: ErrorCode.FlowBusy },
  [FlowRunnerErrorCode.JOB_NOT_FOUND]: { status: HttpStatus.NotFound, code: ErrorCode.FlowJobNotFound },
  [FlowRunnerErrorCode.JOB_CONFLICT]: { status: HttpStatus.Conflict, code: ErrorCode.FlowJobConflict },
  [FlowRunnerErrorCode.JOB_STATE_CORRUPT]: { status: HttpStatus.InternalError, code: ErrorCode.FlowJobStateCorrupt },
  [FlowRunnerErrorCode.JOB_STATE_WRITE_FAILED]: { status: HttpStatus.InternalError, code: ErrorCode.FlowJobStateWriteFailed },
};

/** 2K upscale (FLW-8): refusals before Flow is touched are 4xx; a failure while driving Flow's page is 502. */
const FLOW_UPSCALE_STATUS: Record<FlowUpscaleErrorCode, HttpStatus> = {
  [FlowUpscaleErrorCode.INVALID]: HttpStatus.UnprocessableEntity,
  [FlowUpscaleErrorCode.FILE_NOT_FOUND]: HttpStatus.NotFound,
  [FlowUpscaleErrorCode.SOURCE_UNKNOWN]: HttpStatus.UnprocessableEntity,
  [FlowUpscaleErrorCode.SOURCE_AMBIGUOUS]: HttpStatus.UnprocessableEntity,
  [FlowUpscaleErrorCode.PROJECT_UNKNOWN]: HttpStatus.UnprocessableEntity,
  [FlowUpscaleErrorCode.PROJECT_TAINTED]: HttpStatus.Conflict,
  [FlowUpscaleErrorCode.UNUSUAL_ACTIVITY]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.GRID_NOT_LOADED]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.IMAGE_NOT_FOUND]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.DETAIL_NOT_OPENED]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.TWO_K_OPTION_MISSING]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.CLICK_FAILED]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.RESULT_TIMEOUT]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.RESULT_UNREADABLE]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.TOO_SMALL]: HttpStatus.BadGateway,
  [FlowUpscaleErrorCode.WRITE_FAILED]: HttpStatus.InternalError,
  [FlowUpscaleErrorCode.UI_FAILED]: HttpStatus.BadGateway,
};

function fromFlowUpscaleError(error: FlowUpscaleError): ApiError {
  return new ApiError(FLOW_UPSCALE_STATUS[error.code], error.code, error.message_vi, error.action_vi, {
    click_attempted: error.clickAttempted,
    file: error.file,
    results: error.results,
  });
}

function fromFlowRunnerError(error: FlowRunnerError): ApiError {
  const { status, code } = FLOW_RUNNER_ERROR_MAPPING[error.code];
  const extra: Record<string, unknown> = {};
  if (error.code === FlowRunnerErrorCode.JOB_INVALID) {
    extra.issues = error.issues.map((issue) => ({ code: issue.code, message_vi: issue.message_vi, action_vi: issue.action_vi }));
  }
  if (error instanceof FlowPausedError) {
    extra.reason = toReasonView(error.reason);
  }
  return new ApiError(status, code, error.message_vi, error.action_vi, extra);
}

export function flowUnavailableError(): ApiError {
  return new ApiError(
    HttpStatus.ServiceUnavailable,
    ErrorCode.FlowUnavailable,
    "host_bridge đang chạy mà chưa bật module Flow, nên không mở được Chrome.",
    "Khởi động lại host_bridge bằng lệnh chuẩn (npm start) để nó dựng phiên Chrome từ CHROME_PROFILE_DIR và CHROME_CDP_PORT.",
  );
}

export function telegramInboxRunningError(): ApiError {
  return new ApiError(
    HttpStatus.Conflict,
    ErrorCode.TelegramInboxRunning,
    "Vòng nhận Telegram của host_bridge đang chạy; gọi getUpdates thêm sẽ gây lỗi 409 hoặc làm mất tin chưa chuyển sang n8n.",
    "Đừng gọi /telegram/get-updates. Muốn dùng lại cách cũ, khởi động host_bridge với cờ --no-telegram-inbox (xem docs/runbook/telegram.md).",
  );
}

export function telegramUnavailableError(): ApiError {
  return new ApiError(
    HttpStatus.ServiceUnavailable,
    ErrorCode.TelegramUnavailable,
    "host_bridge chưa có TELEGRAM_BOT_TOKEN nên không chuyển tiếp được tới Telegram.",
    "Điền TELEGRAM_BOT_TOKEN trong file môi trường (cùng token với credential telegram_bot của n8n) rồi khởi động lại host_bridge.",
  );
}

const GEMINI_ERROR_STATUS: Record<GeminiErrorCode, HttpStatus> = {
  [GeminiErrorCode.BadRequest]: HttpStatus.BadRequest,
  [GeminiErrorCode.ModelNotFound]: HttpStatus.NotFound,
  [GeminiErrorCode.KeyRejected]: HttpStatus.BadGateway,
  [GeminiErrorCode.KeysExhausted]: HttpStatus.TooManyRequests,
  [GeminiErrorCode.Overloaded]: HttpStatus.ServiceUnavailable,
  [GeminiErrorCode.BadResponse]: HttpStatus.BadGateway,
  [GeminiErrorCode.Upstream]: HttpStatus.BadGateway,
};

export function geminiUnavailableError(): ApiError {
  return new ApiError(
    HttpStatus.ServiceUnavailable,
    ErrorCode.GeminiUnavailable,
    "host_bridge chưa có GEMINI_API_KEYS trong .env nên không gọi được Gemini.",
    "Điền GEMINI_API_KEYS=AIza...,AIza... (các khóa từ Google AI Studio) vào file .env rồi khởi động lại host_bridge.",
  );
}

export function unauthorizedError(headerName: string): ApiError {
  return new ApiError(
    HttpStatus.Unauthorized,
    ErrorCode.Unauthorized,
    `Thiếu hoặc sai header ${headerName}, host_bridge từ chối yêu cầu và không làm gì.`,
    `Đặt header ${headerName} trong node HTTP Request của n8n bằng đúng giá trị HOST_BRIDGE_SECRET (lưu trong credential của n8n), rồi chạy lại.`,
  );
}

export function notFoundError(method: string, path: string): ApiError {
  return new ApiError(
    HttpStatus.NotFound,
    ErrorCode.NotFound,
    `Không có đường dẫn ${method} ${path} trên host_bridge.`,
    "Kiểm lại URL trong node HTTP Request của n8n theo docs/contracts/host_bridge_api.md.",
  );
}

export function internalError(): ApiError {
  return new ApiError(
    HttpStatus.InternalError,
    ErrorCode.InternalError,
    "host_bridge gặp lỗi không lường trước khi xử lý yêu cầu.",
    "Xem nhật ký host_bridge trong thư mục logs rồi báo MeoHuHong.",
  );
}

/** Maps any thrown value to an ApiError. Unknown errors never leak their message to the client. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) {
    return error;
  }
  if (error instanceof PathGuardError) {
    const { status, code } = PATH_ERROR_MAPPING[error.code];
    return new ApiError(status, code, error.message_vi, error.action_vi);
  }
  if (error instanceof FilesError) {
    const { status, code } = FILES_ERROR_MAPPING[error.code];
    return new ApiError(status, code, error.message_vi, error.action_vi);
  }
  if (error instanceof FlowBrowserError) {
    const { status, code } = FLOW_BROWSER_ERROR_MAPPING[error.code];
    return new ApiError(status, code, error.message_vi, error.action_vi);
  }
  if (error instanceof FlowRunnerError) {
    return fromFlowRunnerError(error);
  }
  if (error instanceof FlowUpscaleError) {
    return fromFlowUpscaleError(error);
  }
  if (error instanceof TelegramError) {
    // Telegram refused or was unreachable: the guided text is fixed and never holds the token.
    return new ApiError(HttpStatus.BadGateway, error.code, error.message_vi, error.action_vi);
  }
  if (error instanceof GeminiError) {
    return new ApiError(GEMINI_ERROR_STATUS[error.code], error.code, error.message_vi, error.action_vi);
  }
  if (error instanceof FlowGuardError) {
    // Flow state files (queue / breaker / taint / job.json): the guided message names the file, never a secret.
    return new ApiError(HttpStatus.InternalError, ErrorCode.FlowStateError, error.message_vi, error.action_vi, { cause_code: error.code });
  }
  return internalError();
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": JSON_CONTENT_TYPE });
  res.end(payload);
}

export function sendError(res: ServerResponse, error: ApiError): void {
  sendJson(res, error.status, error.toBody());
}
