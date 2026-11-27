/** Typed failure of a files/* operation; the HTTP layer maps it to a status (see http/errors.ts). */
export enum FilesErrorCode {
  InboxNotFound = "INBOX_NOT_FOUND",
  SkuExists = "SKU_EXISTS",
  SkuNotFound = "SKU_NOT_FOUND",
  IntakeFailed = "INTAKE_FAILED",
  CopyMismatch = "INTAKE_COPY_MISMATCH",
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
}

export class FilesError extends Error {
  constructor(
    readonly code: FilesErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "FilesError";
  }
}
