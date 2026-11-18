import type { ServerResponse } from "node:http";
import { PathErrorCode, PathGuardError } from "../files/paths.js";
import { FlowBrowserError, FlowBrowserErrorCode } from "../flow/browser/errors.js";

export enum HttpStatus {
  Ok = 200,
  BadRequest = 400,
  Unauthorized = 401,
  NotFound = 404,
  UnprocessableEntity = 422,
  InternalError = 500,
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
  CdpPortInvalid = "CDP_PORT_INVALID",
  ProfileDirInvalid = "PROFILE_DIR_INVALID",
  FlowUnreachable = "FLOW_UNREACHABLE",
  FlowUnavailable = "FLOW_UNAVAILABLE",
}

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";

export interface ErrorBody {
  error: { code: string; message_vi: string; action_vi: string };
}

/** An error that already knows its HTTP status and Vietnamese explanation. */
export class ApiError extends Error {
  constructor(
    readonly status: HttpStatus,
    readonly code: ErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "ApiError";
  }

  toBody(): ErrorBody {
    return { error: { code: this.code, message_vi: this.message_vi, action_vi: this.action_vi } };
  }
}

const PATH_ERROR_MAPPING: Record<PathErrorCode, { status: HttpStatus; code: ErrorCode }> = {
  [PathErrorCode.PathInvalid]: { status: HttpStatus.BadRequest, code: ErrorCode.PathInvalid },
  [PathErrorCode.SkuInvalid]: { status: HttpStatus.UnprocessableEntity, code: ErrorCode.SkuInvalid },
};

/** Chrome problems are 503 (the dependency is not ready); a bad CDP port or profile dir is a configuration 500. */
const FLOW_BROWSER_ERROR_MAPPING: Record<FlowBrowserErrorCode, { status: HttpStatus; code: ErrorCode }> = {
  [FlowBrowserErrorCode.ChromeNotFound]: { status: HttpStatus.ServiceUnavailable, code: ErrorCode.ChromeNotFound },
  [FlowBrowserErrorCode.ChromeConnectFailed]: {
    status: HttpStatus.ServiceUnavailable,
    code: ErrorCode.ChromeConnectFailed,
  },
  [FlowBrowserErrorCode.FlowUnreachable]: { status: HttpStatus.ServiceUnavailable, code: ErrorCode.FlowUnreachable },
  [FlowBrowserErrorCode.CdpPortInvalid]: { status: HttpStatus.InternalError, code: ErrorCode.CdpPortInvalid },
  [FlowBrowserErrorCode.ProfileDirInvalid]: { status: HttpStatus.InternalError, code: ErrorCode.ProfileDirInvalid },
};

export function flowUnavailableError(): ApiError {
  return new ApiError(
    HttpStatus.ServiceUnavailable,
    ErrorCode.FlowUnavailable,
    "host_bridge đang chạy mà chưa bật module Flow, nên không mở được Chrome.",
    "Khởi động lại host_bridge bằng lệnh chuẩn (npm start) để nó dựng phiên Chrome từ CHROME_PROFILE_DIR và CHROME_CDP_PORT.",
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
  if (error instanceof FlowBrowserError) {
    const { status, code } = FLOW_BROWSER_ERROR_MAPPING[error.code];
    return new ApiError(status, code, error.message_vi, error.action_vi);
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
