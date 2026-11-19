/** Failures of the Flow page driver, each with a Vietnamese cause and next step (Flow spec 3.2, FR-12). */
export enum FlowDriverErrorCode {
  ProjectNavigationTimeout = "PROJECT_NAVIGATION_TIMEOUT",
  EditorNotFound = "EDITOR_NOT_FOUND",
  UiControlMissing = "UI_CONTROL_MISSING",
  ReferenceUnreadable = "REFERENCE_UNREADABLE",
  ReferenceStagingFailed = "REFERENCE_STAGING_FAILED",
  FileChooserTimeout = "FILE_CHOOSER_TIMEOUT",
  UploadTimeout = "UPLOAD_TIMEOUT",
  AssetNotFoundAfterUpload = "ASSET_NOT_FOUND_AFTER_UPLOAD",
  PromptNotCleared = "PROMPT_NOT_CLEARED",
  ChipNotAdded = "CHIP_NOT_ADDED",
  ChipsMissingBeforeSend = "CHIPS_MISSING_BEFORE_SEND",
  SendButtonMissing = "SEND_BUTTON_MISSING",
  SendButtonDisabled = "SEND_BUTTON_DISABLED",
  SendClickFailed = "SEND_CLICK_FAILED",
}

export class FlowDriverError extends Error {
  constructor(
    readonly code: FlowDriverErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "FlowDriverError";
  }
}

const CHECK_CHROME = "Mở cửa sổ Chrome của module Flow xem trang đang hiện gì";
const seconds = (ms: number): number => Math.round(ms / 1000);

export const driverErrors = {
  projectNavigation: (url: string, timeoutMs: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.ProjectNavigationTimeout,
      `Không mở được Project Flow ${url} trong ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}, kiểm mạng và đăng nhập Google, rồi chạy lại cảnh. Chưa có gì được gửi sang Flow.`,
    ),
  editorNotFound: (timeoutMs?: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.EditorNotFound,
      timeoutMs === undefined
        ? "Không thấy ô soạn thảo prompt của Flow."
        : `Không thấy ô soạn thảo prompt của Flow sau ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}; nếu Flow đổi giao diện, cập nhật selector "editor" trong host_bridge/src/flow/driver/selectors.ts.`,
    ),
  uiControlMissing: (controlVi: string, timeoutMs: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.UiControlMissing,
      `Không bấm được ${controlVi} trên Flow sau ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}; nếu Flow đổi giao diện, cập nhật selector tương ứng trong host_bridge/src/flow/driver/selectors.ts.`,
    ),
  referenceUnreadable: (path: string) =>
    new FlowDriverError(
      FlowDriverErrorCode.ReferenceUnreadable,
      `Không đọc được ảnh tham chiếu ${path}.`,
      "Kiểm file ảnh còn trong thư mục SKU và không bị chương trình khác khóa, rồi chạy lại cảnh. Chưa có gì được gửi sang Flow.",
    ),
  referenceStagingFailed: (fileName: string) =>
    new FlowDriverError(
      FlowDriverErrorCode.ReferenceStagingFailed,
      `Không chép được ảnh tham chiếu ${fileName} vào thư mục tải lên của module Flow (thư mục uploads trong thư mục flow của dữ liệu).`,
      "Kiểm ổ đĩa còn chỗ trống và thư mục dữ liệu không bị khóa hay chỉ đọc, rồi chạy lại cảnh. Chưa bấm Send.",
    ),
  fileChooserTimeout: (timeoutMs: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.FileChooserTimeout,
      `Bấm "Upload media" nhưng Flow không mở hộp chọn file trong ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}, đóng hộp thoại đang che (nếu có), rồi chạy lại cảnh.`,
    ),
  uploadTimeout: (what: string, timeoutMs: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.UploadTimeout,
      `Tải ${what} lên Flow chưa xong sau ${seconds(timeoutMs)} giây.`,
      `Kiểm mạng và ${CHECK_CHROME.toLowerCase()}, rồi chạy lại cảnh. Chưa bấm Send.`,
    ),
  assetNotFoundAfterUpload: (fileName: string) =>
    new FlowDriverError(
      FlowDriverErrorCode.AssetNotFoundAfterUpload,
      `Đã tải ảnh ${fileName} lên nhưng không thấy nó trong kho ảnh của Project.`,
      `${CHECK_CHROME}; nếu kho ảnh không hiện tên file, báo để cập nhật cách tìm ảnh trong selectors.ts. Chưa bấm Send.`,
    ),
  promptNotCleared: (leftover: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.PromptNotCleared,
      `Ô prompt còn ${leftover} ảnh tham chiếu cũ (ví dụ sót lại từ lần chạy bị dừng) mà nút "Clear prompt" không xóa được.`,
      `${CHECK_CHROME}, tự xóa các ảnh còn trên ô prompt, rồi chạy lại cảnh. Chưa bấm Send.`,
    ),
  chipNotAdded: (fileName: string, expected: number, actual: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.ChipNotAdded,
      `Đã bấm ảnh ${fileName} trong kho ảnh Project nhưng ô prompt có ${actual} ảnh tham chiếu, cần ${expected}.`,
      `${CHECK_CHROME}: ảnh có được thêm vào ô prompt không; nếu Flow đổi cách thêm ảnh, cập nhật selector "promptChip" hoặc "assetByName" trong host_bridge/src/flow/driver/selectors.ts, rồi chạy lại cảnh. Chưa bấm Send.`,
    ),
  chipsMissingBeforeSend: (expected: number, actual: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.ChipsMissingBeforeSend,
      `Ô soạn thảo có ${actual} ảnh tham chiếu, cần ${expected}. Đã dừng trước khi bấm Send để không tạo ảnh sai.`,
      "Chạy lại cảnh; lần sau module sẽ xóa prompt và đính lại đủ ảnh.",
    ),
  sendButtonMissing: (timeoutMs: number) =>
    new FlowDriverError(
      FlowDriverErrorCode.SendButtonMissing,
      `Không thấy nút Send của Flow sau ${seconds(timeoutMs)} giây.`,
      `${CHECK_CHROME}; nếu Flow đổi giao diện, cập nhật selector "sendButton" trong selectors.ts.`,
    ),
  sendButtonDisabled: () =>
    new FlowDriverError(
      FlowDriverErrorCode.SendButtonDisabled,
      "Nút Send của Flow vẫn bị khóa sau khi đã dán prompt.",
      `${CHECK_CHROME}: prompt có được dán vào ô soạn thảo không, rồi chạy lại cảnh.`,
    ),
  sendClickFailed: () =>
    new FlowDriverError(
      FlowDriverErrorCode.SendClickFailed,
      "Không bấm được nút Send của Flow.",
      `${CHECK_CHROME}, đóng thứ đang che nút Send (nếu có), rồi chạy lại cảnh.`,
    ),
} as const;
