/**
 * Failures of the 2K upscale (FLW-8), each with a Vietnamese cause and next step. `clickAttempted` says whether the
 * "2K Upscaled" item was clicked (Flow may have spent quota); nothing is ever retried automatically.
 */
import { approvedDir, FIRST_VERSION } from "../../files/versions.js";

export enum FlowUpscaleErrorCode {
  /** Body, file name or media id malformed. */
  INVALID = "FLOW_UPSCALE_INVALID",
  FILE_NOT_FOUND = "FLOW_UPSCALE_FILE_NOT_FOUND",
  /** No job manifest of this SKU holds an image with the same bytes, so its Flow media id is unknown. */
  SOURCE_UNKNOWN = "FLOW_UPSCALE_SOURCE_UNKNOWN",
  SOURCE_AMBIGUOUS = "FLOW_UPSCALE_SOURCE_AMBIGUOUS",
  PROJECT_UNKNOWN = "FLOW_UPSCALE_PROJECT_UNKNOWN",
  PROJECT_TAINTED = "FLOW_UPSCALE_PROJECT_TAINTED",
  UNUSUAL_ACTIVITY = "FLOW_UPSCALE_UNUSUAL_ACTIVITY",
  GRID_NOT_LOADED = "FLOW_UPSCALE_GRID_NOT_LOADED",
  IMAGE_NOT_FOUND = "FLOW_UPSCALE_IMAGE_NOT_FOUND",
  DETAIL_NOT_OPENED = "FLOW_UPSCALE_DETAIL_NOT_OPENED",
  TWO_K_OPTION_MISSING = "FLOW_UPSCALE_TWO_K_OPTION_MISSING",
  CLICK_FAILED = "FLOW_UPSCALE_CLICK_FAILED",
  RESULT_TIMEOUT = "FLOW_UPSCALE_RESULT_TIMEOUT",
  RESULT_UNREADABLE = "FLOW_UPSCALE_RESULT_UNREADABLE",
  TOO_SMALL = "FLOW_UPSCALE_TOO_SMALL",
  WRITE_FAILED = "FLOW_UPSCALE_WRITE_FAILED",
  /** An unexpected failure while driving the page. */
  UI_FAILED = "FLOW_UPSCALE_UI_FAILED",
}

/** Per-file outcome of a request; also attached to a failure so finished files are not lost. */
export interface UpscaleFileResult {
  /** The file name as sent, relative to the set's `approved\` (`02_images\approved\` for set 01). */
  file: string;
  /** `skipped_fresh`: a 2K file newer than the approved file already existed, so Flow was not touched. */
  status: "upscaled" | "skipped_fresh";
  /** Relative to the SKU folder, with `/`. */
  path: string;
  width: number | null;
  height: number | null;
}

export class FlowUpscaleError extends Error {
  constructor(
    readonly code: FlowUpscaleErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
    readonly clickAttempted = false,
    /** Files finished before this failure (same request). */
    readonly results: readonly UpscaleFileResult[] = [],
    /** The approved file this failure is about, when known. */
    readonly file: string | null = null,
  ) {
    super(code);
    this.name = "FlowUpscaleError";
  }

  /** The same failure, tied to a file and the results finished before it. */
  inRequest(file: string, results: readonly UpscaleFileResult[]): FlowUpscaleError {
    return new FlowUpscaleError(this.code, this.message_vi, this.action_vi, this.clickAttempted, results, file);
  }
}

const CHECK_CHROME = "Mở cửa sổ Chrome của module Flow xem trang đang hiện gì";
const NO_CLICK = "Chưa bấm mục 2K nên chưa tốn hạn mức.";
const CLICKED =
  "Đã bấm mục 2K đúng một lần; Flow có thể đã tính hạn mức. host_bridge không tự bấm lại: Bắp Đại Ca kiểm trên Flow rồi mới gửi lại yêu cầu.";
const UPDATE_SELECTORS = "nếu Flow đổi giao diện, cập nhật selector tương ứng trong host_bridge/src/flow/driver/selectors.ts";
const seconds = (ms: number): number => Math.round(ms / 1000);

export const upscaleErrors = {
  invalid: (message_vi: string, action_vi: string) => new FlowUpscaleError(FlowUpscaleErrorCode.INVALID, message_vi, action_vi),
  /** `dir`: the set's approved folder with `/` (default set 01); shown with `\` as on Windows. */
  fileNotFound: (file: string, dir = approvedDir(FIRST_VERSION)) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.FILE_NOT_FOUND,
      `Không có file ${JSON.stringify(file)} trong thư mục ${dir.split("/").join("\\")} của SKU.`,
      "Duyệt bộ ảnh (POST /files/approve-round) trước, rồi gửi đúng tên file trong approved.",
    ),
  sourceUnknown: (file: string) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.SOURCE_UNKNOWN,
      `Không tìm được ảnh Flow gốc của ${file}: không manifest job nào của SKU này có ảnh trùng nội dung (thư mục round đã bị dọn, hoặc ảnh không do module Flow tạo).`,
      "Chỉ nâng 2K được ảnh do module Flow tạo và còn thư mục round_* gốc; nếu đã dọn, báo Bắp Đại Ca quyết định.",
    ),
  sourceAmbiguous: (file: string, count: number) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.SOURCE_AMBIGUOUS,
      `Ảnh ${file} trùng nội dung với ${count} ảnh Flow khác nhau trong manifest; không đoán ảnh nào để nâng 2K.`,
      "Báo MeoHuHong kèm tên file; không có gì được gửi sang Flow.",
    ),
  projectUnknown: (projectKey: string) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.PROJECT_UNKNOWN,
      `Không biết Project Flow của khóa ${JSON.stringify(projectKey)} (thiếu trong projects.json), nên không mở được ảnh gốc.`,
      "Kiểm file flow\\projects.json; không có gì được gửi sang Flow.",
    ),
  projectTainted: (projectUrl: string) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.PROJECT_TAINTED,
      `Project ${projectUrl} đang trong sổ đen của module Flow, nên không mở lại để nâng 2K.`,
      "Bắp Đại Ca quyết định: tự tải 2K bằng tay trên Flow nếu cần. Không có gì được gửi sang Flow.",
    ),
  unusualActivity: () =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.UNUSUAL_ACTIVITY,
      'Trang Flow đang hiện thông báo "We noticed some unusual activity"; dừng trước khi bấm bất cứ gì.',
      `${CHECK_CHROME}, chờ Flow hết gắn cờ rồi mới gửi lại. ${NO_CLICK}`,
    ),
  gridNotLoaded: (projectUrl: string, timeoutMs: number) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.GRID_NOT_LOADED,
      `Mở Project ${projectUrl} nhưng không thấy ô ảnh nào sau ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}, kiểm mạng và đăng nhập Google; ${UPDATE_SELECTORS} ("tileImage"). ${NO_CLICK}`,
    ),
  imageNotFound: (mediaId: string, projectUrl: string) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.IMAGE_NOT_FOUND,
      `Không thấy ảnh Flow ${mediaId} trong Project ${projectUrl} (đã cuộn hết lưới ảnh).`,
      `Ảnh có thể đã bị xóa khỏi Flow hoặc nằm ở Project khác; ${CHECK_CHROME.toLowerCase()}. ${NO_CLICK}`,
    ),
  detailNotOpened: (timeoutMs: number) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.DETAIL_NOT_OPENED,
      `Đã bấm ô ảnh nhưng Flow không mở khung chi tiết ảnh (có nút "Download media") trong ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}; ${UPDATE_SELECTORS} ("downloadMediaButton"). ${NO_CLICK}`,
    ),
  twoKOptionMissing: (timeoutMs: number) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.TWO_K_OPTION_MISSING,
      `Menu "Download media" không có mục "2K / Upscaled" sau ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}; ${UPDATE_SELECTORS} ("downloadSizeItem"). ${NO_CLICK}`,
    ),
  controlMissing: (controlVi: string, clickAttempted: boolean) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.CLICK_FAILED,
      `Không bấm được ${controlVi} trên Flow.`,
      `${CHECK_CHROME}, đóng thứ đang che (nếu có). ${clickAttempted ? CLICKED : NO_CLICK}`,
      clickAttempted,
    ),
  resultTimeout: (timeoutMs: number) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.RESULT_TIMEOUT,
      `Đã bấm "2K" nhưng Flow không trả file tải về trong ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME} (có thông báo lỗi hay hộp thoại lưu file không). ${CLICKED}`,
      true,
    ),
  resultUnreadable: (detail = "") =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.RESULT_UNREADABLE,
      `File Flow trả về sau khi bấm 2K không phải ảnh JPEG, PNG hay WEBP đọc được${detail === "" ? "" : ` (${detail})`}; file được giữ lại để kiểm tra, không dùng.`,
      `${CHECK_CHROME}. ${CLICKED}`,
      true,
    ),
  tooSmall: (width: number, height: number, minLongSide: number) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.TOO_SMALL,
      `Ảnh Flow trả về sau khi bấm 2K chỉ ${width}×${height} px, cạnh dài dưới ${minLongSide} px; đã bỏ file đó.`,
      `${CHECK_CHROME}: mục bấm có đúng "2K / Upscaled" không. ${CLICKED}`,
      true,
    ),
  writeFailed: (path: string) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.WRITE_FAILED,
      `Không ghi được ảnh 2K vào ${path}.`,
      `Kiểm ổ đĩa còn chỗ và thư mục SKU không bị khóa. ${CLICKED}`,
      true,
    ),
  uiFailed: (clickAttempted: boolean) =>
    new FlowUpscaleError(
      FlowUpscaleErrorCode.UI_FAILED,
      "Thao tác trên trang Flow gặp lỗi không lường trước khi nâng 2K.",
      `${CHECK_CHROME}, xem nhật ký host_bridge. ${clickAttempted ? CLICKED : NO_CLICK}`,
      clickAttempted,
    ),
} as const;
